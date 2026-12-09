/**
 * 共享纯函数工具包（HPP 插件通用小工具）。
 *
 * 本文件**不带 export**：由 `scripts/build.mjs` 直接拼接进
 * `plugins/<id>.js` 产物（`plugin-kit.js` + `core.js` ⇒ 单文件、零 import / 零 require，
 * 满足 HPP 契约）。因此这里的标识符都处于产物模块的顶层作用域，
 * 由各源的 core.js 在插件工厂闭包内直接引用。
 *
 * 只放**与具体上游无关**的通用小工具；bilibili 专属的
 * `apiGet` / `httpError` / `upstreamError` / `QUALITY_LABEL` / `SECTIONS`
 * 等一律留在 `src/bilibili/core.js`。
 */

/** 非空字符串 → trim 后的字符串；否则 null。 */
const str = value => (typeof value === 'string' && value.trim() ? value.trim() : null);

/** 正有限数 → 向下取整的正整数；否则 0（用于计数 / 时长 / id 等字段）。 */
const int = value => {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? Math.floor(num) : 0;
};

/**
 * 图片字段常见 `http://`（以及协议相对 `//`），统一升为 https
 * （PPP 出口策略只放行 HTTPS）；非 https 一律返回 null。
 */
const httpsUrl = value => {
  const url = str(value);
  if (!url) return null;
  if (url.startsWith('//')) return 'https:' + url;
  if (/^http:\/\//i.test(url)) return 'https://' + url.slice(7);
  return /^https:\/\//i.test(url) ? url : null;
};

/** 距离 ctx.deadline 还剩多少毫秒；没有 deadline 视为无限。 */
const remainingMs = ctx => {
  if (!ctx || ctx.deadline === null || ctx.deadline === undefined) return Number.POSITIVE_INFINITY;
  return ctx.deadline - Date.now();
};

/**
 * 单次请求的超时预算：取 `maximum` 与剩余 deadline 的较小值；
 * deadline 已耗尽则抛 `TIMEOUT`（需要宿主的 PluginError 构造器，故显式传入 hg）。
 */
const timeoutMs = (hg, ctx, maximum) => {
  if (ctx.deadline === null || ctx.deadline === undefined) return maximum;
  const remaining = Math.floor(ctx.deadline - Date.now());
  if (remaining <= 0) throw new hg.PluginError('TIMEOUT', '调用已超时');
  return Math.min(maximum, remaining);
};

/** CANCELLED / TIMEOUT 属控制类错误，必须原样上抛，不得吞掉或重试。 */
const isControlError = error => !!error && (error.code === 'CANCELLED' || error.code === 'TIMEOUT');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * 91porna 内容源（HPP 1.0 插件）—— src/91porna/core.js
 *
 * 本文件与 src/shared/plugin-kit.js 由 scripts/build.mjs 拼接为单文件产物
 * plugins/91porna.vod.js（零 import / 零 require）。
 *
 * 两个分区、一个插件，itemId 带命名空间前缀（RFC3986 pchar，`:` 合法、不必编码）：
 *   · 短剧   `ai:<数字 id>`  ← https://91porna.com/ai[/page/N]
 *   · 短视频 `ms:<数字 id>`  ← https://91porna.com/melonshort/[/N]
 * 类型只看前缀，**绝不靠 id 形状猜**。
 *
 * 实测要点（全部来自真实抓取）：
 * ① 上游全是服务端渲染 HTML，没有 JSON API。列表页约 210–215KB。
 *    短剧卡是 `<a class="drama-card" href="/ai/<id>-<slug>" data-click_item_id="<id>">`，
 *    短视频卡是 `<article class="video-card" data-id="<id>">` + `<a href="/melonshort/video/<id>">`。
 *    页头/推荐位里还有大量同名 class 的装饰元素（整页 `drama-card` 字样 120 次），所以只认
 *    卡片锚点 / article 头，绝不按 class 字符串数条目。
 * ② 分页是路径式：短剧 `/ai/page/N`（82 页，83 = 404）、短视频 `/melonshort/N`（499 是末页，
 *    500 = 404）。超出末页上游回 **HTTP 404**，所以 404 当正常收尾，不当错误。
 *    拿到 200 页面但解析出 0 张卡 ⇒ UPSTREAM_CHANGED（绝不返回空列表）。
 * ③ 短剧详情 `/ai/<id>` 会 301 到带 slug 的地址（195KB 且没有播放地址）；选集页
 *    `/ai/<id>/episode-<n>`（97KB）内嵌 `<script id="ai-play-boot" type="application/json">`，
 *    `playlist[].play` 才是带 `auth_key` 的 HLS 地址。所以详情也取 episode-1（一次拿齐
 *    标题/封面/总集数/选集列表），播放在同一种页面上按 ep 匹配。
 * ④ 短视频详情/播放用 `/melonshort/embed/<id>`（34KB，比 196KB 的视频页省 6 倍），
 *    内嵌 `<script id="msv-bootstrap" type="application/json">` 的 `video_url` 带 auth_key。
 *    ⚠️ 视频页 ld+json 的 contentUrl **不带 auth_key，实测 403**，不许用。
 * ⑤ 播放链路是 HLS + AES-128，m3u8 / key / 分片全带 `Access-Control-Allow-Origin: *`。
 *    页面 `<script id="cdn-config" data-video_cdn_auth_key="x-cdn-auth"
 *    data-video_cdn_auth_value="…">` 定义了 CDN 头；当前 CDN 不强制，但仍然写进
 *    `streams[].headers`，防切 CDN 后挂。
 * ⑥ `auth_key` 有时效（宽松窗口，过期十几分钟仍可能 200）——**不可依赖**：
 *    播放地址永不缓存，每次现取。
 * ⑦ 列表快照可缓存（TTL 600s），只存条目，不存任何带签名的地址。
 * ⑧ 站点 HTML 页面**不带** `Access-Control-Allow-Origin`（实测只有 AC-Allow-Headers），
 *    浏览器模式必须经宿主代理取页面（与 pornhub 相同）。
 */
export const meta = {
  id: '91porna.vod',
  name: '91porna',
  version: '1.0.0',
  protocol: 1,
  kind: 'source',
  mature: true,
  defaultHeaders: {
    Referer: 'https://91porna.com/',
    'User-Agent':
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  },
  description:
    '91porna：AI 短剧（/ai）与短视频（/melonshort/）两区，子类与排序、搜索、选集、单集 HLS 播放。播放地址带 auth_key 时效，每次现取、不缓存。',
};

const BASE = 'https://91porna.com';
const DESKTOP_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const PAGE_HEADERS = { Referer: `${BASE}/`, 'User-Agent': DESKTOP_UA, Accept: 'text/html' };

const LIST_TIMEOUT_MS = 15000;
const LIST_MAX_BYTES = 2 * 1024 * 1024; // 列表页 210–215KB，留足余量
const EPISODE_MAX_BYTES = 1024 * 1024; // 选集页 97KB
const EMBED_MAX_BYTES = 512 * 1024; // 短视频 embed 34KB

const HOME_ITEM_LIMIT = 20;
/** 两个分区的请求必须串行且间隔 ≥150ms（上游限流）。 */
const PAGE_GAP_MS = 150;

const LIST_CACHE_TTL_SEC = 600;
const LIST_CACHE_KEY = '91porna:list:v1:';

/**
 * cdn-config 只出现在部分页面（短剧选集页有，短视频 embed 没有）。缺省时用站点当前下发
 * 的同一枚常量头值兜底——当前 CDN 不校验，带上只是防切 CDN 后挂。
 */
const CDN_AUTH_FALLBACK = { 'x-cdn-auth': '4aae16c3b20ec822f87518504478bb35' };

const SECTIONS = [
  { id: 'ai', title: 'AI短剧', kind: 'ai', path: '/ai' },
  { id: 'short', title: '短视频', kind: 'short', path: '/melonshort/' },
];

/**
 * 排序词表以客户端为准（LunaBox `SortKey` = new | hot | name）。排序是 UI 偏好、不是内容寻址，
 * 所以 listCatalog 对任何未知值都宽容回退（见 normalizeSort），绝不因 sort 击杀整页。
 */
const SORTS = [
  { id: 'new', label: '最新' },
  { id: 'hot', label: '最热' },
];

/** 子类全部来自实测导航（成人短剧/成人漫剧/AI魔改；素人自拍/高燃混剪/反差系列/网红达人/明星大瓜/原创自拍）。 */
const CATEGORIES = [
  { id: 'ai', label: 'AI短剧', kind: 'ai', path: '/ai' },
  { id: 'ai/chengren-duanju', label: '成人短剧', kind: 'ai', path: '/ai/chengren-duanju' },
  { id: 'ai/chengren-manju', label: '成人漫剧', kind: 'ai', path: '/ai/chengren-manju' },
  { id: 'ai/ai-mogai', label: 'AI魔改', kind: 'ai', path: '/ai/ai-mogai' },
  { id: 'ms', label: '短视频', kind: 'short', path: '/melonshort/' },
  { id: 'ms/amateur', label: '素人自拍', kind: 'short', path: '/melonshort/amateur' },
  { id: 'ms/hunjian', label: '高燃混剪', kind: 'short', path: '/melonshort/hunjian' },
  { id: 'ms/fancha', label: '反差系列', kind: 'short', path: '/melonshort/fancha' },
  { id: 'ms/wanghong', label: '网红达人', kind: 'short', path: '/melonshort/wanghong' },
  { id: 'ms/mingxing', label: '明星大瓜', kind: 'short', path: '/melonshort/mingxing' },
  { id: 'ms/zipai', label: '原创自拍', kind: 'short', path: '/melonshort/zipai' },
];

/**
 * HTTP 状态 → PluginError（规范 §3.4 的硬映射）。
 * 导出此函数是为了让离线测试能直接断言映射（宿主构造器通过 hg 传入）。
 */
export function statusToError(hg, status) {
  if (status === 401 || status === 403) {
    return new hg.PluginError('AUTH_REQUIRED', '91porna 拒绝访问（可能需要登录或通过风控）');
  }
  if (status === 404) return new hg.PluginError('NOT_FOUND', '内容不存在');
  if (status === 412 || status === 429) {
    return new hg.PluginError('RATE_LIMITED', '91porna 风控限流，请稍后重试');
  }
  return new hg.PluginError('UPSTREAM_ERROR', `91porna 返回 HTTP ${status}`);
}

export default hg => {
  /* ───────── HTML 小工具（本文件局部） ───────── */

  const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

  function decodeEntities(value) {
    return String(value).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, body) => {
      const lower = body.toLowerCase();
      try {
        if (lower.startsWith('#x')) return String.fromCodePoint(parseInt(lower.slice(2), 16));
        if (lower.startsWith('#')) return String.fromCodePoint(parseInt(lower.slice(1), 10));
      } catch {
        return match;
      }
      return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, lower)
        ? NAMED_ENTITIES[lower]
        : match;
    });
  }

  const attrOf = (html, name) => {
    const match = new RegExp(`\\b${name}="([^"]*)"`, 'i').exec(html);
    return match ? decodeEntities(match[1]) : null;
  };

  /** "00:38" / "1:02:03" → 秒。 */
  function parseDuration(value) {
    const text = str(value);
    if (!text) return 0;
    const parts = text.split(':').map(part => Number(part.trim()));
    if (!parts.length || parts.some(part => !Number.isFinite(part) || part < 0)) return 0;
    return Math.round(parts.reduce((total, part) => total * 60 + part, 0));
  }

  /** 页面里内嵌的 `<script id="…" type="application/json">` → 对象；缺失或坏 JSON 返回 null。 */
  function embeddedJson(html, id) {
    const re = new RegExp(`<script\\b[^>]*\\bid="${id}"[^>]*>([\\s\\S]*?)</script>`, 'i');
    const match = re.exec(html);
    if (!match) return null;
    try {
      const data = JSON.parse(match[1]);
      return data && typeof data === 'object' ? data : null;
    } catch {
      return null;
    }
  }

  /** cdn-config 的 `data-video_cdn_auth_key/value` → `{ [key]: value }`；缺失时用常量兜底。 */
  function cdnAuthHeaders(html) {
    const key = attrOf(html, 'data-video_cdn_auth_key');
    const value = attrOf(html, 'data-video_cdn_auth_value');
    if (key && value) return { [key]: value };
    return { ...CDN_AUTH_FALLBACK };
  }

  /* ───────── 分区 / 分类 ───────── */

  const sectionById = id => SECTIONS.find(section => section.id === id) || null;
  const categoryById = id => CATEGORIES.find(category => category.id === id) || null;

  /* ───────── 列表解析 ───────── */

  /**
   * 短剧列表：只认 `<a class="drama-card" …>` 卡片锚点（页头装饰元素不动），
   * 条目内取 data-click_item_id / href="/ai/<id>-slug" / title / data-src / 更新至 N 集。
   */
  function parseAiCards(html) {
    const items = [];
    const seen = new Set();
    const heads = [];
    const headRe = /<a\b[^>]*\bclass="drama-card"[^>]*>/gi;
    let head;
    while ((head = headRe.exec(html))) heads.push({ index: head.index, tag: head[0] });

    for (let i = 0; i < heads.length; i += 1) {
      const start = heads[i].index;
      const end = i + 1 < heads.length ? heads[i + 1].index : Math.min(html.length, start + 6000);
      const chunk = html.slice(start, end);
      const tag = heads[i].tag;

      const href = str(attrOf(tag, 'href'));
      const slugMatch = href ? /^\/ai\/(\d+)-/.exec(href) : null;
      const rawId = int(attrOf(tag, 'data-click_item_id')) || (slugMatch ? int(slugMatch[1]) : 0);
      if (!rawId) continue;
      const id = `ai:${rawId}`;
      if (seen.has(id)) continue;

      const imageTag = /<img\b[^>]*>/i.exec(chunk);
      const cover =
        httpsUrl(imageTag ? attrOf(imageTag[0], 'data-src') : null) ||
        httpsUrl(imageTag ? attrOf(imageTag[0], 'src') : null);

      const title =
        str(attrOf(tag, 'title')) ||
        (imageTag ? str(attrOf(imageTag[0], 'alt')) : null) ||
        (/\bdrama-card__info\b[\s\S]*?<h3\b[^>]*>([\s\S]*?)<\/h3>/i.exec(chunk) || [])[1] ||
        `AI短剧 ${rawId}`;

      const item = { id, title: String(decodeEntities(title)).trim(), type: 'video' };
      if (cover) item.cover = cover;

      const epsMatch = /drama-card__eps"[^>]*>[\s\S]{0,80}?更新至\s*(\d+)\s*集/.exec(chunk);
      if (epsMatch && int(epsMatch[1])) item.badge = `更新至 ${int(epsMatch[1])} 集`;

      seen.add(id);
      items.push(item);
    }
    return items;
  }

  /** 短视频列表：只认 `<article class="video-card" data-id=…>`。 */
  function parseShortCards(html) {
    const items = [];
    const seen = new Set();
    const heads = [];
    const headRe = /<article\b[^>]*\bclass="[^"]*\bvideo-card\b[^"]*"[^>]*>/gi;
    let head;
    while ((head = headRe.exec(html))) heads.push({ index: head.index, tag: head[0] });

    for (let i = 0; i < heads.length; i += 1) {
      const start = heads[i].index;
      const end = i + 1 < heads.length ? heads[i + 1].index : Math.min(html.length, start + 4000);
      const chunk = html.slice(start, end);
      const tag = heads[i].tag;

      const rawId = int(attrOf(tag, 'data-id'));
      const hrefMatch = /href="\/melonshort\/video\/(\d+)"/i.exec(chunk);
      const idNum = rawId || (hrefMatch ? int(hrefMatch[1]) : 0);
      if (!idNum) continue;
      const id = `ms:${idNum}`;
      if (seen.has(id)) continue;

      const anchor = /<a\b[^>]*class="video-card-link"[^>]*>/i.exec(chunk);
      const imageTag = /<img\b[^>]*>/i.exec(chunk);
      const cover =
        httpsUrl(imageTag ? attrOf(imageTag[0], 'data-src') : null) ||
        httpsUrl(imageTag ? attrOf(imageTag[0], 'src') : null);

      const title =
        (anchor ? str(attrOf(anchor[0], 'title')) : null) ||
        (imageTag ? str(attrOf(imageTag[0], 'alt')) : null) ||
        (/\bh3\b[^>]*class="[^"]*title[^"]*"[^>]*>([\s\S]*?)<\/h3>/i.exec(chunk) || [])[1] ||
        `短视频 ${idNum}`;

      const item = { id, title: String(decodeEntities(title)).trim(), type: 'video' };
      if (cover) item.cover = cover;

      const durationMatch = /badge-duration"[^>]*>([\s\S]*?)<\/span>/i.exec(chunk);
      const durationSec = durationMatch
        ? parseDuration((/(\d+(?::\d+){1,2})/.exec(durationMatch[1]) || [])[1])
        : 0;
      if (durationSec) item.durationSec = durationSec;

      seen.add(id);
      items.push(item);
    }
    return items;
  }

  const parseCards = (kind, html) => (kind === 'ai' ? parseAiCards(html) : parseShortCards(html));

  /**
   * 拼一页的地址（全部实测 200 / 末页 404）：
   *   · 短剧：`/ai[?sort=hot]` + `/page/N`（第 1 页不带 /page/1）；子类 `/ai/<子类>/page/N`
   *   · 短视频：`/melonshort/` + `<N>`；子类 `/melonshort/<子类>/<N>`
   */
  function pageUrl(kind, path, page, sort) {
    if (kind === 'ai') {
      const base = page > 1 ? `${path}/page/${page}` : path;
      return sort === 'hot' ? `${BASE}${base}?sort=hot` : `${BASE}${base}`;
    }
    const base = path.replace(/\/$/, '');
    const withPage = page > 1 ? `${base}/${page}` : `${base}/`;
    return sort === 'hot' ? `${BASE}${withPage}?sort=hot` : `${BASE}${withPage}`;
  }

  const textOf = response => (typeof response.data === 'string' ? response.data : '');

  async function fetchHtml(ctx, url, maximum, maxBytes, headers) {
    try {
      return await hg.http.fetch({
        url,
        headers,
        responseType: 'text',
        timeoutMs: timeoutMs(hg, ctx, maximum),
        signal: ctx.signal,
        retry: 0,
        maxBytes,
      });
    } catch (error) {
      if (error && typeof error.code === 'string') throw error;
      throw new hg.PluginError('NETWORK', `请求 91porna 失败：${(error && error.message) || error}`);
    }
  }

  /**
   * 拉一页列表。404 ⇒ { items: [], end: true }（末页，正常收尾）；
   * 200 但解析出 0 张卡 ⇒ UPSTREAM_CHANGED（绝不返回空列表）。
   */
  async function fetchListPage(ctx, kind, path, page, sort) {
    const response = await fetchHtml(
      ctx,
      pageUrl(kind, path, page, sort),
      LIST_TIMEOUT_MS,
      LIST_MAX_BYTES,
      PAGE_HEADERS,
    );
    if (response.status === 404) return { items: [], end: true };
    if (!response.ok) throw statusToError(hg, response.status);

    const items = parseCards(kind, textOf(response));
    if (!items.length) {
      throw new hg.PluginError('UPSTREAM_CHANGED', '91porna 列表页结构已变化（页面存在但解析出 0 条）');
    }
    return { items, end: false };
  }

  /* ───────── 列表快照缓存（只存条目，绝不存播放地址） ───────── */

  const cacheReady = () =>
    !!hg.storage && typeof hg.storage.get === 'function' && typeof hg.storage.set === 'function';

  async function cacheRead(key) {
    if (!cacheReady()) return null;
    try {
      const value = await hg.storage.get(key);
      return Array.isArray(value) && value.length ? value : null;
    } catch {
      return null;
    }
  }

  async function cacheWrite(key, items) {
    if (!cacheReady()) return;
    try {
      await hg.storage.set(key, items, { ttlSec: LIST_CACHE_TTL_SEC });
    } catch {
      /* 缓存写失败不影响本次结果 */
    }
  }

  /** 默认分区路径才缓存（子类 / 搜索页不强缓存，避免键空间膨胀）。 */
  const cacheable = path => path === '/ai' || path === '/melonshort/';

  async function loadPage(ctx, kind, path, page, sort) {
    if (!cacheable(path) || sort === 'hot') return fetchListPage(ctx, kind, path, page, sort);
    const key = `${LIST_CACHE_KEY}${kind}:${page}`;
    const cached = await cacheRead(key);
    if (cached) return { items: cached, end: false };
    const result = await fetchListPage(ctx, kind, path, page, sort);
    if (result.items.length) await cacheWrite(key, result.items);
    return result;
  }

  function pageOfCursor(cursor) {
    if (cursor === undefined || cursor === null || cursor === '') return 1;
    let parsed;
    try {
      parsed = typeof cursor === 'string' ? JSON.parse(cursor) : cursor;
    } catch {
      throw new hg.PluginError('INVALID_ARGUMENT', '无效的分页游标');
    }
    const page = int(parsed && parsed.page);
    if (!page) throw new hg.PluginError('INVALID_ARGUMENT', '无效的分页游标');
    return page;
  }

  const nextOf = (page, items, end) =>
    end || !items.length ? null : JSON.stringify({ page: page + 1 });

  /* ───────── 能力：home ───────── */

  async function getSections(params, ctx) {
    const sections = [];
    for (let i = 0; i < SECTIONS.length; i += 1) {
      if (i > 0) await sleep(PAGE_GAP_MS);
      const section = SECTIONS[i];
      const { items } = await loadPage(ctx, section.kind, section.path, 1, 'new');
      const slice = items.slice(0, HOME_ITEM_LIMIT);
      if (!slice.length) {
        throw new hg.PluginError('UPSTREAM_CHANGED', `91porna 分区 ${section.id} 没有可展示的条目`);
      }
      sections.push({ id: section.id, title: section.title, layout: 'row', items: slice, more: true });
    }
    return { items: sections, next: null };
  }

  async function listSection(params, ctx) {
    const sectionId = str(params && params.sectionId) || SECTIONS[0].id;
    const section = sectionById(sectionId);
    if (!section) throw new hg.PluginError('NOT_FOUND', '未知分区');
    const page = pageOfCursor(params && params.cursor);
    const { items, end } = await loadPage(ctx, section.kind, section.path, page, 'new');
    return { sectionId: section.id, items, next: nextOf(page, items, end) };
  }

  const home = { getSections, listSection };

  /* ───────── 能力：catalog ───────── */

  /** 同步返回裸数组（不包 {items}）。 */
  function getCategories() {
    return CATEGORIES.map(category => ({
      id: category.id,
      label: category.label,
      sorts: SORTS.map(sort => ({ id: sort.id, label: sort.label })),
    }));
  }

  /**
   * 排序归一：客户端词表是 new / hot / name，本源只认真实有效的两档。
   * 别名（newest / latest / popular / top / week）归一；`name` 或任何未知值（含乱值）
   * 一律回退 `new` —— 排序只是 UI 偏好，**绝不用 INVALID_ARGUMENT 击杀整页**。
   */
  function normalizeSort(value) {
    const raw = str(value);
    if (!raw) return 'new';
    const sort = raw.toLowerCase();
    if (sort === 'hot' || sort === 'popular' || sort === 'top' || sort === 'week') return 'hot';
    return 'new';
  }

  /**
   * 宿主 `runtime.catalog()` 把缺省 categoryId 镇定为 'all'（App 分类页首屏就不带 categoryId），
   * 所以缺省 / 'all' / '' 一律等同短剧主列表 'ai'（`/ai`，sort=hot 时 `/ai?sort=hot`）。
   * 注意**不要**在 getCategories 里插一个 'all' 项：App 的分类 tab 就是按 categories 渲染的，
   * 多一项会多一个语义重复的 tab。
   */
  async function listCatalog(params, ctx) {
    const requested = str(params && params.categoryId);
    const categoryId = !requested || requested === 'all' ? 'ai' : requested;
    const category = categoryById(categoryId);
    if (!category) throw new hg.PluginError('NOT_FOUND', `未知分类：${requested}`);
    const sort = normalizeSort(params && params.sort);
    const page = pageOfCursor(params && params.cursor);
    const { items, end } = await loadPage(ctx, category.kind, category.path, page, sort);
    return { categoryId: category.id, sort, items, next: nextOf(page, items, end) };
  }

  const catalog = { getCategories, list: listCatalog };

  /* ───────── 能力：search（单页、无分页） ───────── */

  async function search(params, ctx) {
    const query = str(params && params.query);
    if (!query) throw new hg.PluginError('INVALID_ARGUMENT', '搜索关键词不能为空');
    const url = `${BASE}/ai/search/${encodeURIComponent(query)}`;
    const response = await fetchHtml(ctx, url, LIST_TIMEOUT_MS, LIST_MAX_BYTES, PAGE_HEADERS);
    if (response.status === 404) throw new hg.PluginError('NOT_FOUND', '搜索页不存在');
    if (!response.ok) throw statusToError(hg, response.status);

    const html = textOf(response);
    const items = parseAiCards(html);
    if (!items.length) {
      // 上游会明说「共找到 N 个…结果」：N=0 是真空结果（正常返回空列表），
      // 连这句都没有才是页面结构变了。
      const totalMatch = /共找到\s*(\d+)\s*个/.exec(html);
      if (totalMatch && int(totalMatch[1]) === 0) return { items: [], next: null };
      throw new hg.PluginError('UPSTREAM_CHANGED', '91porna 搜索页结构已变化（没有解析出任何结果卡）');
    }
    return { items, next: null };
  }

  const searchApi = { search };

  /* ───────── 能力：media ───────── */

  /** `ai:<id>` / `ms:<id>` → { ns, num }；形状不符一律 INVALID_ARGUMENT。 */
  function parseItemId(value) {
    const text = str(value);
    const match = text ? /^(ai|ms):(\d+)$/.exec(text) : null;
    if (!match) {
      throw new hg.PluginError('INVALID_ARGUMENT', '无效的条目 id（需要 ai:<数字> 或 ms:<数字>）');
    }
    return { ns: match[1], num: match[2] };
  }

  /** 短剧选集页 → ai-play-boot；拿不到就 UPSTREAM_CHANGED。 */
  async function fetchPlaylist(ctx, num, episode = 1) {
    const response = await fetchHtml(
      ctx,
      `${BASE}/ai/${num}/episode-${episode}`,
      LIST_TIMEOUT_MS,
      EPISODE_MAX_BYTES,
      PAGE_HEADERS,
    );
    if (!response.ok) throw statusToError(hg, response.status);
    const html = textOf(response);
    const boot = embeddedJson(html, 'ai-play-boot');
    if (!boot || !Array.isArray(boot.playlist)) {
      throw new hg.PluginError('UPSTREAM_CHANGED', '91porna 选集页缺少 ai-play-boot 数据');
    }
    return { html, boot };
  }

  async function fetchEmbed(ctx, num) {
    const response = await fetchHtml(
      ctx,
      `${BASE}/melonshort/embed/${num}`,
      LIST_TIMEOUT_MS,
      EMBED_MAX_BYTES,
      PAGE_HEADERS,
    );
    if (!response.ok) throw statusToError(hg, response.status);
    const html = textOf(response);
    const boot = embeddedJson(html, 'msv-bootstrap');
    if (!boot) {
      throw new hg.PluginError('UPSTREAM_CHANGED', '91porna 短视频 embed 页缺少 msv-bootstrap 数据');
    }
    return { html, boot };
  }

  const titleSuffix = /\s*[-|]\s*91(?:短视频|视频|porn)[^]*$/i;

  async function getDetail(params, ctx) {
    const { ns, num } = parseItemId(params && params.id);

    if (ns === 'ai') {
      const { boot } = await fetchPlaylist(ctx, num, 1);
      const entries = boot.playlist
        .filter(entry => entry && int(entry.ep))
        .sort((a, b) => int(a.ep) - int(b.ep));
      const total = int(boot.total) || entries.length;
      const poster = httpsUrl(entries[0] && entries[0].poster);
      const detail = {
        id: `ai:${num}`,
        title: str(boot.title) || `AI短剧 ${num}`,
        type: 'video',
        episodeCount: entries.length,
        totalEpisodes: total,
        playlists: [
          {
            id: 'main',
            kind: 'main',
            label: '正片',
            episodes: entries.map(entry => ({
              id: String(int(entry.ep)),
              index: int(entry.ep),
              label: str(entry.title) || `第${int(entry.ep)}集`,
            })),
          },
        ],
      };
      if (poster) detail.cover = poster;
      return detail;
    }

    const { html, boot } = await fetchEmbed(ctx, num);
    const titleTag = /<title>([\s\S]*?)<\/title>/i.exec(html);
    const fallbackTitle = titleTag
      ? String(decodeEntities(titleTag[1])).replace(titleSuffix, '').trim()
      : '';
    const detail = {
      id: `ms:${num}`,
      title: str(boot.title) || fallbackTitle || `短视频 ${num}`,
      type: 'video',
      episodeCount: 1,
      totalEpisodes: 1,
      playlists: [
        { id: 'main', kind: 'main', label: '正片', episodes: [{ id: '1', index: 1, label: '正片' }] },
      ],
    };
    const cover = httpsUrl(boot.cover);
    if (cover) detail.cover = cover;
    const durationSec = int(boot.duration) || int(boot.duration_sec) || 0;
    if (durationSec) {
      detail.durationSec = durationSec;
      detail.playlists[0].episodes[0].durationSec = durationSec;
    }
    return detail;
  }

  /** 播放地址必须有 auth_key 签名（上游无签名地址实测 403）。 */
  const isSignedMedia = url => !!url && /[?&]auth_key=/.test(url);

  async function resolvePlayback(params, ctx) {
    const { ns, num } = parseItemId(params && params.mediaId);

    if (ns === 'ai') {
      const rawEpisode = str(params && params.episodeId);
      const episode = rawEpisode === null ? 1 : int(rawEpisode);
      if (!episode) throw new hg.PluginError('INVALID_ARGUMENT', '无效的剧集 id');
      const { html, boot } = await fetchPlaylist(ctx, num, episode);
      const entry = boot.playlist.find(item => item && int(item.ep) === episode);
      if (!entry) throw new hg.PluginError('NOT_FOUND', `第 ${episode} 集不存在`);
      const url = httpsUrl(entry.play);
      if (!isSignedMedia(url)) {
        throw new hg.PluginError('UPSTREAM_CHANGED', '91porna 选集页没有带 auth_key 的播放地址');
      }
      return {
        streams: [
          {
            url,
            kind: 'media',
            format: 'hls',
            codec: 'h264',
            label: '原始',
            headers: cdnAuthHeaders(html),
          },
        ],
      };
    }

    const { html, boot } = await fetchEmbed(ctx, num);
    let url = httpsUrl(boot.video_url);
    if (!isSignedMedia(url)) {
      const match = /https:\/\/[^\s"'<>\\]+\.m3u8\?[^\s"'<>\\]*auth_key=[^\s"'<>\\]+/i.exec(html);
      url = match ? httpsUrl(match[0]) : null;
    }
    if (!isSignedMedia(url)) {
      throw new hg.PluginError('UPSTREAM_CHANGED', '91porna 短视频 embed 页没有带 auth_key 的 m3u8 地址');
    }
    const out = {
      streams: [
        { url, kind: 'media', format: 'hls', codec: 'h264', label: '原始', headers: cdnAuthHeaders(html) },
      ],
    };
    const durationSec = int(boot.duration) || int(boot.duration_sec) || 0;
    if (durationSec) out.durationSec = durationSec;
    return out;
  }

  /* ───────── 能力：stats（v1.3 可选；独立熔断桶） ───────── */

  /**
   * 源级统计（规范 §5.15）。
   * - **总量**：AI 短剧列表页顶部「为你推荐 共 N 部」直读（`exact`）；
   * - **集数**：上游不按集汇总（每个条目自带「更新至 N 集」），`episodes` 恒 `null`；
   * - **日更**：列表卡片**没有日期字段**，无法按日期统计，`dailyNew` 恒 `null`
   *   （宁可空，不用快照差分去猜那些「重组排序」造成的假新增）；
   * - **预算**：1 个上游请求；失败按既有错误码上抛，由 Runtime 的 `stats` 独立桶处理。
   */
  async function getStats(_params, ctx) {
    const response = await fetchHtml(ctx, `${BASE}/ai`, LIST_TIMEOUT_MS, LIST_MAX_BYTES, PAGE_HEADERS);
    if (!response.ok) throw statusToError(hg, response.status);

    const match = /共\s*([\d,]+)\s*部/.exec(textOf(response));
    const parsed = match ? Number(match[1].replace(/,/g, '')) : NaN;
    const items = Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : null;

    const out = {
      asOf: new Date().toISOString(),
      items,
      episodes: null,
      dailyNew: null,
      confidence: {},
      scope: 'ai',
      note:
        '总量=AI 短剧页「共 N 部」直读；短视频区不计入、日更不统计（列表卡片无日期字段），故 dailyNew 为 null',
    };
    if (items !== null) out.confidence.items = 'exact';
    return out;
  }

  const stats = { get: getStats };

  const media = { getDetail, resolvePlayback };

  return { home, catalog, search: searchApi, media, stats };
};
