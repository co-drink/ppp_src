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
 * Pornhub 内容源（HPP 1.0 插件）—— src/pornhub/core.js
 *
 * 本文件与 src/shared/plugin-kit.js 由 scripts/build.mjs 拼接为单文件产物
 * plugins/pornhub.vod.js（零 import / 零 require）。
 *
 * 唯一列表 = Asian（https://www.pornhub.com/video?c=1），游标分页。
 * 它同时挂两个入口：home 的 1 区，以及 catalog 的单一分类 `all`（分类入口只暴露这一张
 * Asian 列表，供 App 分类页使用；两者共用同一套解析与同一份列表缓存）。
 *
 * 实测要点（全部来自真实抓取，不是猜的）：
 * ① 列表页约 1.4MB，整页有 34 个 `data-video-vkey`，其中 4 个来自页头下拉菜单
 *    （hottestMenuSection / recommMenuSection）——**必须先切出 `<ul id="videoCategory">`
 *    主网格再解析**，否则混入假条目。page1 主网格 30 条，page≥2 42 条。
 * ② 超出末页时上游返回 **HTTP 404**，而且那张 985KB 的 Page Not Found 里仍有 29 个
 *    无关 vkey。所以末页判定只能是：**没有 #videoCategory 容器 ⇒ next:null**；
 *    HTTP 404 同样当正常结束；只有「拿到容器却解析出 0 条」才是 UPSTREAM_CHANGED。
 * ③ 主网格里没有 `data-image`，封面取 `data-mediumthumb`，其次 `src`。
 * ④ `<var class="added">` 恒为 "56 years ago"，是无意义占位，直接丢弃。
 * ⑤ 详情用 /embed/<vkey>（45–50KB）足够：video_title / video_duration / image_url /
 *    video_unavailable_country 都在里面；embed 的 mediaDefinitions 只有 480P，
 *    **不能当播放源**。
 * ⑥ 播放必须打 view_video.php?viewkey=<vkey>（1.5–1.6MB）解析 flashvars_<n>。
 *    上游每次请求会随机下发两种签名形态（A/B，与 UA 无关）：
 *      · ev-h.* 主机 + validfrom/validto/ipa/hash —— 可播（200）；
 *      · hv-h.* 主机 + `?h=` 短签名 —— 本机实测恒 410。
 *    只抽到坏形态时**同一 UA 重取页面**（首次 + 最多 6 次重取，间隔 600ms），
 *    坏形态地址绝不交给用户（交出去点了播不出来）。
 *    上游还会**间歇返回空 body**（实测 8 个样本里 1 个 bytes=0）：空 body / 过短
 *    页面 / 无 flashvars 都是「这一次没拿到东西」，必须重取，不能当成上游结构
 *    永久变更当场硬失败（否则一次抖动就让用户看不到地址）。结构真变的判定留到
 *    重取预算耗尽之后，用 UPSTREAM_CHANGED + 诊断信息（次数 / 状态码 / 字节数）报告。
 * ⑦ 播放地址带 validfrom/validto/ipa/hash 签名，随时过期；**永不缓存地址**，
 *    列表缓存只存条目快照。
 */
export const meta = {
  id: 'pornhub.vod',
  name: 'Pornhub',
  version: '1.0.0',
  protocol: 1,
  kind: 'source',
  mature: true,
  defaultHeaders: {
    Referer: 'https://www.pornhub.com/',
    'User-Agent':
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  },
  description:
    'Pornhub Asian 单列表：分页浏览、视频详情、HLS 多档（最多 4 档：720P/1080P/480P/240P，随视频而变，按可用档位给全）。分类入口只暴露单一 Asian 列表（home 1 区与 catalog 的 all 是同一张 `/video?c=1`）。播放地址带时效，由插件每次现取，不提供搜索。',
};

const BASE = 'https://www.pornhub.com';
const LIST_PATH = '/video?c=1';
const DESKTOP_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const LIST_HEADERS = { Referer: `${BASE}/`, 'User-Agent': DESKTOP_UA, Accept: 'text/html' };

const LIST_TIMEOUT_MS = 15000;
const LIST_MAX_BYTES = 3 * 1024 * 1024; // 页面 1.4MB，留足余量
const EMBED_MAX_BYTES = 1024 * 1024;
const VIEW_MAX_BYTES = 4 * 1024 * 1024;
/**
 * 播放页「拿到了页面」的量级下限：真实页面 1.5–1.6MB，embed 也有 45–50KB。
 * 低于 20KB 基本是空响应 / 风控半页，只能当瞬时失败重取，不能拿它下结构变更的判断。
 * 注意这条只在**已经解析不出 HLS** 时用于归类失败，正常页面不受影响。
 */
const VIEW_MIN_BYTES = 20000;

const SECTION_ID = 'asian';
const SECTION_TITLE = 'Asian';
const HOME_ITEM_LIMIT = 20;

/**
 * catalog 能力：本源自始至终只有一张列表（`/video?c=1`），所以分类面只暴露**一个**
 * `all`（label 用 Asian）——它和 home 的 1 区是同一张列表、同一套解析与同一份缓存，
 * 只是给 App 的分类页换个入口。App 分类页首屏不带 categoryId（runtime 会补成 'all'）。
 * 排序不参与路由，声明直接用客户端词表的 `new`（一律出最新）。
 */
const CATEGORY_ID = 'all';
const CATEGORY_LABEL = 'Asian';
const CATEGORY_SORTS = [{ id: 'new', label: '最新' }];

const LIST_CACHE_KEY = 'pornhub:list:v1:';
const LIST_CACHE_TTL_SEC = 600; // ≤600s，只存条目快照

/* ───────── stats（v1.3 可选能力）的预算 ───────── */
/** 官方 webmasters JSON：每条带 `publish_date`，是唯一能「按日期数日更」的入口。 */
const STATS_HEADERS = {
  Referer: `${BASE}/`,
  'User-Agent': DESKTOP_UA,
  Accept: 'application/json',
};
const STATS_TIMEOUT_MS = 12000;
const STATS_MAX_BYTES = 1024 * 1024;
/** 最多翻 3 页（每页 30 条）：单次 ≤6 次上游请求的预算内还有余量。 */
const STATS_MAX_PAGES = 3;
/** 剩余预算低于该值就不再翻页（不拿 deadline 去赌下一次请求）。 */
const STATS_MIN_REQUEST_BUDGET_MS = 2500;
/** 取到坏形态（`?h=` 型）后重取页面的间隔；上游 A/B 轮流下发，隔一次往往就换了形态。 */
const VARIANT_RETRY_GAP_MS = 600;
/**
 * 首次取页之外最多再重取几次。坏形态（`hv-h` / `?h=`）实测占比 55–64%，每次取页
 * 独立掷硬币，4 次重取在坏相位下仍有 ~8–10% 失败率；取 6 时 p(全坏) ≈ 0.62^7 ≈ 3.5%。
 * 总耗时 ≈ 0.7s×7 + 600ms×6 ≈ 8.5s，仍在媒体清单声明的 15s 预算内。
 */
const VARIANT_RETRY_MAX = 6;

/** 画质偏好：720 优先，其次 1080 / 480 / 240。 */
const QUALITY_ORDER = [720, 1080, 480, 240];
const QUALITY_LABEL = { 240: '240P', 480: '480P', 720: '720P', 1080: '1080P' };

/** 这些状态码表示「地址签发 IP 不在当前网络」或签名过期。 */
const LOCK_STATUSES = new Set([410, 470, 471, 474]);

/**
 * HTTP 状态 → PluginError（规范 §3.4 的硬映射）。
 * 410/470/471/474 单列：它们的语义是播放地址失效 / 签发 IP 不一致。
 * 导出此函数是为了让离线测试能直接断言映射（宿主构造器通过 hg 传入）。
 */
export function statusToError(hg, status) {
  if (LOCK_STATUSES.has(status)) {
    return new hg.PluginError('CONTENT_LOCKED', '播放地址已过期，或签发 IP 与当前网络不一致');
  }
  if (status === 401 || status === 403) {
    return new hg.PluginError('AUTH_REQUIRED', 'Pornhub 拒绝访问（可能需要登录）');
  }
  if (status === 404) return new hg.PluginError('NOT_FOUND', '内容不存在');
  if (status === 412 || status === 429) {
    return new hg.PluginError('RATE_LIMITED', 'Pornhub 风控限流，请稍后重试');
  }
  return new hg.PluginError('UPSTREAM_ERROR', `Pornhub 返回 HTTP ${status}`);
}

export default hg => {
  /* ───────── HTML 小工具（本文件局部，不改 plugin-kit 语义） ───────── */

  const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

  /** 常见 HTML 实体解码（标题/属性里 &amp; &#39; 很常见）。 */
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

  /** 从 start（必须是 '{'）开始扫描到配对的 '}'，跳过字符串里的花括号。 */
  function braceBlock(text, start) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i += 1) {
      const ch = text[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) return text.slice(start, i + 1);
      }
    }
    return null;
  }

  /** 切出 `<ul id="videoCategory">…</ul>`：按 ul 标签层级配对，避开嵌套列表。 */
  function sliceVideoGrid(html) {
    const open = /<ul\b[^>]*\bid="videoCategory"[^>]*>/i.exec(html);
    if (!open) return null;
    const bodyStart = open.index + open[0].length;
    const tagRe = /<(\/?)ul\b[^>]*>/gi;
    tagRe.lastIndex = bodyStart;
    let depth = 1;
    let tag;
    while ((tag = tagRe.exec(html))) {
      if (tag[1] === '/') {
        depth -= 1;
        if (depth === 0) return html.slice(bodyStart, tag.index);
      } else {
        depth += 1;
      }
    }
    // 没找到闭合标签：把余下的内容当作网格，交给条目解析判断是否可信。
    return html.slice(bodyStart);
  }

  /** "343K" / "1.2M" / "1,234" / "2.3B" → 整数。 */
  function parseCount(value) {
    const text = str(value);
    if (!text) return 0;
    const match = /^([\d.,]+)\s*([kKmMbB])?$/.exec(text.replace(/\s+/g, ''));
    if (!match) return 0;
    const num = Number(match[1].replace(/,/g, ''));
    if (!Number.isFinite(num) || num <= 0) return 0;
    const unit = (match[2] || '').toLowerCase();
    const factor = unit === 'k' ? 1e3 : unit === 'm' ? 1e6 : unit === 'b' ? 1e9 : 1;
    return Math.round(num * factor);
  }

  /** "12:34" / "1:02:03" → 秒。 */
  function parseDuration(value) {
    const text = str(value);
    if (!text) return 0;
    const parts = text.split(':').map(part => Number(part.trim()));
    if (!parts.length || parts.some(part => !Number.isFinite(part) || part < 0)) return 0;
    return Math.round(parts.reduce((total, part) => total * 60 + part, 0));
  }

  const attrOf = (html, name) => {
    const match = new RegExp(`\\b${name}="([^"]*)"`, 'i').exec(html);
    return match ? decodeEntities(match[1]) : null;
  };

  /** 主网格 `<li data-video-vkey=…>` 块 → 条目。 */
  function parseGridItems(grid) {
    const heads = [];
    const headRe = /<li\b[^>]*\bdata-video-vkey="([^"]+)"[^>]*>/gi;
    let head;
    while ((head = headRe.exec(grid))) heads.push({ index: head.index, vkey: head[1] });

    const items = [];
    const seen = new Set();
    for (let i = 0; i < heads.length; i += 1) {
      const start = heads[i].index;
      const end = i + 1 < heads.length ? heads[i + 1].index : grid.length;
      // 上一块的结束标签属于下一块的开头，这里回退到最近的 </li>。
      const chunk = grid.slice(start, end);
      const vkey = str(heads[i].vkey);
      if (!vkey || !/^[0-9A-Za-z]{6,}$/.test(vkey) || seen.has(vkey)) continue;

      const imageTag = /<img\b[^>]*>/i.exec(chunk);
      const image = imageTag ? imageTag[0] : '';
      const cover =
        httpsUrl(attrOf(image, 'data-mediumthumb')) ||
        httpsUrl(attrOf(chunk, 'data-mediumthumb')) ||
        httpsUrl(attrOf(image, 'src')) ||
        httpsUrl(attrOf(chunk, 'src'));

      const title =
        str(attrOf(chunk, 'title')) ||
        str(attrOf(image, 'alt')) ||
        vkey;

      const item = { id: vkey, title, type: 'video' };
      if (cover) item.cover = cover;

      const durationMatch = /<var\b[^>]*class="duration"[^>]*>([^<]+)<\/var>/i.exec(chunk);
      const durationSec = durationMatch ? parseDuration(durationMatch[1]) : 0;
      if (durationSec) item.durationSec = durationSec;

      const viewsMatch = /class="views"[^>]*>\s*<var>([^<]+)<\/var>/i.exec(chunk);
      const plays = viewsMatch ? parseCount(viewsMatch[1]) : 0;
      if (plays) item.stats = { plays };

      seen.add(vkey);
      items.push(item);
    }
    return items;
  }

  /** `var flashvars_<n> = { … };`（详情页是 `var flashvars = {…}`）→ 对象。 */
  function parseFlashvars(html) {
    const head = /var\s+flashvars(?:_\d+)?\s*=\s*/.exec(html);
    if (!head) return { raw: null, data: null };
    const braceAt = html.indexOf('{', head.index + head[0].length);
    if (braceAt < 0) return { raw: null, data: null };
    const raw = braceBlock(html, braceAt);
    if (!raw) return { raw: null, data: null };
    const unescaped = raw.replace(/\\\//g, '/');
    try {
      const data = JSON.parse(unescaped);
      if (data && typeof data === 'object') return { raw, data };
    } catch {
      /* 落到正则兜底 */
    }
    return { raw, data: null };
  }

  /** JSON.parse 失败时的兜底：从 mediaDefinitions 文本里抽 videoUrl / quality / format。 */
  function fallbackMediaDefinitions(raw) {
    const out = [];
    const objectRe = /\{[^{}]*"videoUrl"[^{}]*\}/g;
    let match;
    while ((match = objectRe.exec(raw))) {
      const chunk = match[0];
      const urlMatch = /"videoUrl"\s*:\s*"([^"]+)"/.exec(chunk);
      if (!urlMatch) continue;
      const qualityMatch = /"quality"\s*:\s*"?(\d+)"?/.exec(chunk);
      const formatMatch = /"format"\s*:\s*"([^"]+)"/.exec(chunk);
      out.push({
        videoUrl: urlMatch[1].replace(/\\\//g, '/').replace(/\\u002F/gi, '/').replace(/\\"/g, '"'),
        quality: qualityMatch ? Number(qualityMatch[1]) : 0,
        format: formatMatch ? formatMatch[1].toLowerCase() : null,
      });
    }
    return out;
  }

  const textOf = response => (typeof response.data === 'string' ? response.data : '');

  /** 文本的 UTF-8 字节数（上游空 body 的诊断要用真实字节，不是字符数）。 */
  function byteLengthOf(text) {
    if (!text) return 0;
    try {
      if (typeof TextEncoder === 'function') return new TextEncoder().encode(text).length;
    } catch {
      /* 沙箱没有 TextEncoder 时退回字符数 */
    }
    return text.length;
  }

  /** 统一取 HTML：宿主 http.fetch + 预算 + 取消信号；HTTP 错误按 §3.4 映射。 */
  async function fetchHtml(ctx, url, maximum, maxBytes, headers) {
    let response;
    try {
      response = await hg.http.fetch({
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
      throw new hg.PluginError('NETWORK', `请求 Pornhub 失败：${(error && error.message) || error}`);
    }
    return response;
  }

  /* ───────── 列表：唯一入口 + 缓存 ───────── */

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

  /**
   * 拉一页主网格。返回 { items, end }：
   * - HTTP 404 → { items: [], end: true }（末页那张 Page Not Found 不是内容）；
   * - 没有 #videoCategory 容器 → { items: [], end: true }（任何状态码下都正常收尾）；
   * - 有容器但解析出 0 条 → UPSTREAM_CHANGED。
   */
  async function fetchListPage(ctx, page) {
    const url = page <= 1 ? `${BASE}${LIST_PATH}` : `${BASE}${LIST_PATH}&page=${page}`;
    const response = await fetchHtml(ctx, url, LIST_TIMEOUT_MS, LIST_MAX_BYTES, LIST_HEADERS);
    if (response.status === 404) return { items: [], end: true };
    if (!response.ok) throw statusToError(hg, response.status);

    const grid = sliceVideoGrid(textOf(response));
    // 注意用 === null：空网格（<ul id="videoCategory"></ul>）是 '' 而非 null，
    // 必须落到下面的「容器存在但 0 条 ⇒ UPSTREAM_CHANGED」，不能当成末页。
    if (grid === null) return { items: [], end: true };

    const items = parseGridItems(grid);
    if (!items.length) {
      throw new hg.PluginError('UPSTREAM_CHANGED', 'Pornhub 列表主网格结构已变化（容器存在但解析出 0 条）');
    }
    return { items, end: false };
  }

  /** 分页唯一入口：命中缓存不发请求；只缓存条目快照，绝不缓存播放地址。 */
  async function loadPage(ctx, page) {
    const key = `${LIST_CACHE_KEY}${page}`;
    const cached = await cacheRead(key);
    if (cached) return { items: cached, end: false };
    const result = await fetchListPage(ctx, page);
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

  /* ───────── 能力：home ───────── */

  async function getSections(params, ctx) {
    const { items } = await loadPage(ctx, 1);
    const slice = items.slice(0, HOME_ITEM_LIMIT);
    if (!slice.length) {
      throw new hg.PluginError('UPSTREAM_CHANGED', 'Pornhub 列表没有可展示的条目');
    }
    return {
      items: [{ id: SECTION_ID, title: SECTION_TITLE, layout: 'row', items: slice, more: true }],
      next: null,
    };
  }

  async function listSection(params, ctx) {
    const sectionId = str(params && params.sectionId) || SECTION_ID;
    if (sectionId !== SECTION_ID) throw new hg.PluginError('NOT_FOUND', '未知分区');
    const page = pageOfCursor(params && params.cursor);
    const { items, end } = await loadPage(ctx, page);
    // 无容器 / 404 ⇒ end：items 为空且 next:null，由调用方正常收尾。
    const next = end || !items.length ? null : JSON.stringify({ page: page + 1 });
    return { sectionId: SECTION_ID, items, next };
  }

  const home = { getSections, listSection };

  /* ───────── 能力：catalog（单一 Asian 分类） ───────── */

  /** 同步返回裸数组（PPP §5.9：不得用 {items} 包装）。只有一条 all。 */
  function getCategories() {
    return [
      {
        id: CATEGORY_ID,
        label: CATEGORY_LABEL,
        sorts: CATEGORY_SORTS.map(sort => ({ id: sort.id, label: sort.label })),
      },
    ];
  }

  /**
   * 分类列表 = 同一张 `/video?c=1` 列表（复用 loadPage 的解析、末页判定与缓存）。
   * `undefined` / `''` / `'all'` 都落到这条唯一列表；其它 id 一律 NOT_FOUND。
   */
  async function listCatalog(params, ctx) {
    const requested = str(params && params.categoryId);
    if (requested && requested !== CATEGORY_ID) {
      throw new hg.PluginError('NOT_FOUND', `未知分类：${requested}`);
    }
    const page = pageOfCursor(params && params.cursor);
    const { items, end } = await loadPage(ctx, page);
    // 无容器 / 404 ⇒ end：items 为空且 next:null，由调用方正常收尾（与 listSection 一致）。
    const next = end || !items.length ? null : JSON.stringify({ page: page + 1 });
    return { categoryId: CATEGORY_ID, sort: CATEGORY_SORTS[0].id, items, next };
  }

  const catalog = { getCategories, list: listCatalog };

  /* ───────── 能力：media ───────── */

  const vkeyOf = value => {
    const vkey = str(value);
    if (!vkey || !/^[0-9A-Za-z]{6,}$/.test(vkey)) {
      throw new hg.PluginError('INVALID_ARGUMENT', '无效的视频 id（需要 vkey）');
    }
    return vkey;
  };

  const isUnavailableCountry = value =>
    value === true || (typeof value === 'string' && value.trim().toLowerCase() === 'true');

  async function getDetail(params, ctx) {
    const vkey = vkeyOf(params && params.id);
    const response = await fetchHtml(
      ctx,
      `${BASE}/embed/${encodeURIComponent(vkey)}`,
      15000,
      EMBED_MAX_BYTES,
      LIST_HEADERS,
    );
    if (!response.ok) throw statusToError(hg, response.status);

    const html = textOf(response);
    const flash = parseFlashvars(html);
    const data = flash.data || {};

    const titleFromTag = /<title>([\s\S]*?)<\/title>/i.exec(html);
    const title =
      str(data.video_title) ||
      str(attrOf(html, 'data-video-title')) ||
      (titleFromTag ? str(decodeEntities(titleFromTag[1]).replace(/\s*-\s*Pornhub\.com\s*$/i, '')) : null) ||
      vkey;

    // 空串 / "false" 都视为未遮挡；只有明确的 true / "true" 才算地区限制。
    const blocked =
      isUnavailableCountry(data.video_unavailable_country) ||
      isUnavailableCountry(flash.raw && /"video_unavailable_country"\s*:\s*"?true"?/i.test(flash.raw));
    if (blocked) {
      throw new hg.PluginError('CONTENT_LOCKED', '播放地址已过期，或签发 IP 与当前网络不一致');
    }

    const durationSec = int(data.video_duration) || parseDuration(str(data.video_duration));
    const cover = httpsUrl(data.image_url) || httpsUrl(attrOf(html, 'src'));

    const detail = { id: vkey, title, type: 'video' };
    if (cover) detail.cover = cover;
    if (durationSec) detail.durationSec = durationSec;
    detail.episodeCount = 1;
    detail.totalEpisodes = 1;
    const episode = { id: '1', index: 1, label: '正片' };
    if (durationSec) episode.durationSec = durationSec;
    detail.playlists = [{ id: 'main', kind: 'main', label: '正片', episodes: [episode] }];
    return detail;
  }

  /** 把 mediaDefinitions 收敛成 HLS 流：只留 hls，按 720→1080→480→240 排序。 */
  function streamsOf(definitions, headers) {
    const byQuality = new Map();
    for (const entry of definitions) {
      if (!entry || typeof entry !== 'object') continue;
      const url = httpsUrl(entry.videoUrl);
      if (!url) continue;
      const format = str(entry.format) ? entry.format.toLowerCase() : '';
      const looksHls = /\.m3u8(\?|$)/i.test(url);
      if (format !== 'hls' && !(format === '' && looksHls)) continue;
      const quality = int(entry.quality);
      if (!quality || byQuality.has(quality)) continue;
      byQuality.set(quality, url);
    }
    const qualities = [...byQuality.keys()].sort((a, b) => {
      const ia = QUALITY_ORDER.indexOf(a);
      const ib = QUALITY_ORDER.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    });
    return qualities.map(quality => ({
      url: byQuality.get(quality),
      kind: 'media',
      format: 'hls',
      codec: 'h264',
      label: QUALITY_LABEL[quality] || `${quality}P`,
      // 分片 CDN 对无 UA 的请求回 404（实测），播放器必须带上取地址时的 UA/Referer。
      headers: { ...headers },
    }));
  }

  /**
   * 播放变体形态判定（上游 A/B 两套签名，与 UA 无关，全部来自真实实测）：
   *   · ev-h.* 主机 或 带 validfrom/validto/ipa/hash 签名 → 可播（实测 200）；
   *   · hv-h.* 主机 或 `?h=` 短签名                → 本机恒 410，**禁止**当 streams 返回。
   * 既不像好形态也不像坏形态的（上游换了新形态）按可用处理，只强拦已知恒 410 的 `?h=` 型。
   */
  function isBadVariant(url) {
    const text = String(url || '');
    const host = ((/^https?:\/\/([^/?#]+)/i.exec(text) || [])[1] || '').toLowerCase();
    if (host.startsWith('ev-h.') || /[?&]validfrom=/.test(text)) return false;
    return host.startsWith('hv-h.') || /[?&]h=/.test(text);
  }

  /**
   * 播放页「本次没拿到可解析的东西」：统一构造成可重试错误。
   *
   * 上游会间歇返回 bytes=0 的空 body（实测 8 个样本里 1 个），也会给没有 flashvars
   * 的半页/风控页。这些都和「上游永久改版」长得一模一样，单次出现时只能按瞬时失败
   * 重取；真正的结构变更判定留给 resolvePlayback 在重取预算耗尽后做（UPSTREAM_CHANGED
   * + 尝试次数 / 最后一次 HTTP 状态 / body 字节数 / 是否见过坏变体）。
   *
   * `info.reason` 是诊断分类，不参与错误码语义：
   *   empty-body / short-body / no-flashvars / no-hls / http-status。
   */
  function playbackFailure(reason, message, info) {
    const error = new hg.PluginError('UPSTREAM_CHANGED', message);
    error.retryable = true; // 内部标记：重取循环据此继续，不会直接交给用户
    error.info = { reason, status: info.status ?? null, bytes: info.bytes ?? null };
    return error;
  }

  /** 取一次播放页并解析 HLS；失败都带 retryable / info，由 resolvePlayback 决定重取与收尾。 */
  async function playbackForm(ctx, vkey) {
    const response = await fetchHtml(
      ctx,
      `${BASE}/view_video.php?viewkey=${encodeURIComponent(vkey)}`,
      15000,
      VIEW_MAX_BYTES,
      LIST_HEADERS,
    );
    const html = textOf(response);
    const bytes = byteLengthOf(html);

    if (!response.ok) {
      // HTTP 非 2xx 也是「这一次没取到」：计入重取预算，耗尽后按原映射上抛（410 等仍是 CONTENT_LOCKED）。
      const error = statusToError(hg, response.status);
      error.retryable = true;
      error.info = { reason: 'http-status', status: response.status, bytes };
      throw error;
    }

    const flash = parseFlashvars(html);
    const data = flash.data || {};
    const definitions = Array.isArray(data.mediaDefinitions)
      ? data.mediaDefinitions
      : flash.raw
        ? fallbackMediaDefinitions(flash.raw)
        : [];

    const streams = streamsOf(definitions, LIST_HEADERS);
    if (!streams.length) {
      const reason =
        bytes === 0 ? 'empty-body' : bytes < VIEW_MIN_BYTES ? 'short-body' : flash.raw ? 'no-hls' : 'no-flashvars';
      throw playbackFailure(
        reason,
        `Pornhub 播放页本次没有可用结构（HTTP ${response.status}，body ${bytes} 字节，${reason}）`,
        { status: response.status, bytes },
      );
    }
    const durationSec = int(data.video_duration) || parseDuration(str(data.video_duration));
    const out = { streams };
    if (durationSec) out.durationSec = durationSec;
    return out;
  }

  /**
   * 按**播放变体形态 + 瞬时失败**重取：上游每次请求随机下发好形态（ev-h/validfrom，可播）
   * 或坏形态（hv-h/?h=，恒 410），还会间歇给空 body。三者共用同一份重取预算
   * （首次 + 最多 VARIANT_RETRY_MAX 次，间隔 600ms，遵守 ctx.deadline）：
   *   · 拿到好形态 → 立即返回，坏形态地址绝不交给用户（交出去点了播不出来）；
   *   · 只有坏形态 → CONTENT_LOCKED（文案不变）；
   *   · 只有空/无结构响应 → UPSTREAM_CHANGED，消息与 detail 带尝试次数 / 最后 HTTP 状态 /
   *     body 字节数 / 是否见过坏变体 —— 即「结构确实变了」，而不是一次抖动。
   */
  async function resolvePlayback(params, ctx) {
    const vkey = vkeyOf(params && params.mediaId);
    const failures = [];
    let attempts = 0;
    let sawBadVariant = false;
    let lastStatus = null;
    let lastBytes = null;
    let lastHttpError = null;
    let lastOtherError = null;

    for (let attempt = 0; attempt <= VARIANT_RETRY_MAX; attempt += 1) {
      if (attempt > 0) {
        if (ctx && ctx.signal && ctx.signal.aborted) {
          throw new hg.PluginError('CANCELLED', '调用已取消');
        }
        // deadline 预算不够再重取一轮，就别白等 600ms 了。
        if (remainingMs(ctx) < VARIANT_RETRY_GAP_MS + 1000) break;
        await sleep(VARIANT_RETRY_GAP_MS);
      }

      attempts += 1;
      let page;
      try {
        page = await playbackForm(ctx, vkey);
      } catch (error) {
        if (isControlError(error)) throw error;
        // 不可重试的错误（结构真变的确证）直接上抛；瞬时/可疑失败都计入预算继续重取。
        if (error && error.retryable === false) throw error;
        const info = (error && error.info) || {};
        if (Number.isFinite(info.status)) lastStatus = info.status;
        if (Number.isFinite(info.bytes)) lastBytes = info.bytes;
        failures.push({
          code: error && error.code,
          status: info.status ?? null,
          bytes: info.bytes ?? null,
          reason: info.reason || 'error',
        });
        if (info.reason === 'http-status') lastHttpError = error;
        // 网络层等非重取标记的错误单独留一份（可重试的解析失败只影响最终的结构判定）。
        else if (!error || error.retryable !== true) lastOtherError = lastOtherError || error;
        continue;
      }

      // 一页里若混有两种形态，只交好形态：坏形态交出去等于给用户一个播不了的地址。
      const usable = page.streams.filter(stream => !isBadVariant(stream.url));
      if (usable.length) {
        const out = { streams: usable };
        if (page.durationSec) out.durationSec = page.durationSec;
        return out;
      }
      sawBadVariant = true;
      failures.push({ code: null, status: 200, bytes: null, reason: 'bad-variant' });
    }

    // ── 预算耗尽：按证据给最终错误 ──
    // 1) 见过坏变体：与旧行为一致，CONTENT_LOCKED（文案不变）。
    if (sawBadVariant) {
      throw new hg.PluginError(
        'CONTENT_LOCKED',
        '上游当前只下发了不可用的播放变体（?h= 型），请稍后重试',
      );
    }
    // 2) 期间有过 HTTP 非 2xx：保留原映射（410/470/471/474 → CONTENT_LOCKED 等）。
    if (lastHttpError) throw lastHttpError;
    // 3) 网络层错误（NETWORK 等）：原样上抛，别包装成结构变更。
    if (lastOtherError) throw lastOtherError;

    // 4) 全程都是「拿到了响应但解析不出任何视频字段」⇒ 结构真变。
    const structural =
      failures.length > 0 &&
      failures.every(failure => failure.reason === 'no-flashvars' || failure.reason === 'no-hls');
    const detail = {
      attempts,
      lastStatus,
      lastBytes: lastBytes ?? 0,
      sawBadVariant,
      structural,
    };
    const error = new hg.PluginError(
      'UPSTREAM_CHANGED',
      `Pornhub 播放页连续 ${attempts} 次没有返回可解析的播放结构` +
        `（尝试 ${attempts} 次，最后一次 HTTP ${lastStatus ?? '无响应'}，` +
        `body ${detail.lastBytes} 字节，未见坏变体）`,
    );
    error.detail = detail;
    throw error;
  }

  /* ───────── 能力：stats（v1.3 可选；独立熔断桶） ───────── */

  /**
   * 源级统计（规范 §5.15）。
   * - **日更**：走官方 webmasters JSON（`ordering=newest`），按 `publish_date` 数最近 24h，
   *   最多翻 3 页；第一页就出现 24h 之外的条目即停（此时 `exact`，翻满 3 页仍在 24h 内 → `estimate`）；
   * - **总量**：上游不提供全量条目数，`items` 恒 `null` —— 宁可空，不编「约 N 部」；
   * - **预算**：≤3 个上游请求；`ctx.deadline` 不足时提前收尾，不拿超时去赌；
   * - 失败按既有错误码上抛，由 Runtime 的 `stats` 独立桶处理，**不污染**主熔断。
   */
  async function getStats(_params, ctx) {
    const cutoff = Date.now() - 86400000;
    let dailyNew = 0;
    let sawOlder = false;
    let pages = 0;

    for (let page = 1; page <= STATS_MAX_PAGES; page += 1) {
      if (remainingMs(ctx) < STATS_MIN_REQUEST_BUDGET_MS) break;
      const response = await fetchHtml(
        ctx,
        `${BASE}/webmasters/search?ordering=newest&page=${page}`,
        STATS_TIMEOUT_MS,
        STATS_MAX_BYTES,
        STATS_HEADERS,
      );
      if (!response.ok) throw statusToError(hg, response.status);

      let body;
      try {
        body = JSON.parse(textOf(response));
      } catch {
        throw new hg.PluginError('UPSTREAM_CHANGED', 'Pornhub 统计接口返回非 JSON');
      }
      const videos = body && Array.isArray(body.videos) ? body.videos : null;
      if (!videos) throw new hg.PluginError('UPSTREAM_CHANGED', 'Pornhub 统计接口结构已变化');

      pages += 1;
      for (const video of videos) {
        const raw = video && typeof video.publish_date === 'string' ? video.publish_date : '';
        // 上游给 `YYYY-MM-DD HH:MM:SS`（UTC），补 T/Z 才能被 Date.parse 当 UTC 解析。
        const published = raw ? Date.parse(`${raw.replace(' ', 'T')}Z`) : NaN;
        if (!Number.isFinite(published)) continue;
        if (published >= cutoff) dailyNew += 1;
        else sawOlder = true;
      }
      if (sawOlder || videos.length === 0) break;
    }

    const out = {
      asOf: new Date().toISOString(),
      items: null,
      episodes: null,
      dailyNew: pages ? dailyNew : null,
      confidence: {},
      scope: SECTION_ID,
      note:
        '日更=最近 24h 内发布的视频数（webmasters/search 按 publish_date 过滤，最多翻 3 页）；' +
        '总量上游不提供，为 null',
    };
    if (pages) out.confidence.dailyNew = sawOlder ? 'exact' : 'estimate';
    return out;
  }

  const stats = { get: getStats };

  const media = { getDetail, resolvePlayback };

  return { home, catalog, media, stats };
};
