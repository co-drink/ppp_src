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
 * 哔哩哔哩内容源（HPP 1.0 插件）—— src/bilibili/core.js
 *
 * 本文件与 src/shared/plugin-kit.js 由 scripts/build.mjs 拼接为单文件产物
 * plugins/bilibili.vod.js（零 import / 零 require）。
 *
 * 仅使用哔哩哔哩公开 Web 接口，免登录、无 Cookie：
 * - 首页/分区：x/web-interface/ranking/v2（按 rid 取排行榜，100 条、无分页）；
 * - 详情：x/web-interface/view（BV 号 → 标题/封面/UP 主/分 P）；
 * - 播放：x/player/playurl，fnval=0 取单条 mp4（免登录最高 720P）。
 *
 * 风控（-352）真正根因 —— 实测逐变体（同时间窗口）：
 *   无 UA → {"code":-352}；只有 UA → code 0；UA + 根路径 Referer → code 0；
 *   UA + 榜单页 Referer → code 0；
 *   UA + Origin: http://localhost:5173 + localhost Referer → HTML 反爬页（不是 JSON）。
 * ⇒ **缺 User-Agent 才回 -352；带非 bilibili 的 Origin 返回 HTML 反爬页。**
 *   根路径 Referer 无害、不是风控触发点；榜单页 Referer 保留但不是修复点。
 * 另外：
 * - 分区之间**串行**拉取并留 160ms 间隔，绝不并发打同一接口；
 * - 单分区命中风控退避 400ms 重试 1 次，仍失败只跳过该分区；
 * - 榜单列表按 rid 走 hg.storage 缓存（TTL 600s，只存条目快照，绝不存播放地址）。
 *
 * 浏览器内核客户端的两个硬限制（所以浏览器必须走同源代理）：
 * ① fetch 的 forbidden header 名单：页面无法设置 Referer / User-Agent；
 * ② 跨源 fetch 自动带 Origin，带外站 Origin 会拿到 HTML 反爬页 ⇒ 必须经代理转发。
 *
 * 明确不实现：搜索（search/type 返回 412 反爬）、评论、登录态。
 * 播放地址由 CDN 签名、约 1–2 小时过期，本插件从不缓存地址，每次现取。
 */

export const meta = {
  id: 'bilibili.vod',
  name: '哔哩哔哩',
  version: '1.0.0',
  protocol: 1,
  kind: 'source',
  mature: false,
  defaultHeaders: {
    Referer: 'https://www.bilibili.com/',
    'User-Agent':
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  },
  description:
    '哔哩哔哩排行榜/分区内容源：免登录浏览排行与视频分 P，播放单条 MP4（最高 720P）。播放地址带时效（约 1–2 小时），由插件每次现取；不提供搜索。',
};

const API = 'https://api.bilibili.com';
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const PLAY_HEADERS = {
  Referer: 'https://www.bilibili.com/',
  'User-Agent': UA,
};

/**
 * 榜单头：**根路径 Referer 并不触发 -352**（实测 code 0；真正回 -352 的是缺 UA，
 * 带外站 Origin 则回 HTML 反爬页）。这里继续带分区榜单页 Referer 只是沿用无害写法、
 * 覆盖掉客户端自动带来的外站 Referer —— **不是修复点**。
 * 注意：宿主会把 meta.defaultHeaders 合并在下层，这里显式覆盖 Referer 才能生效；
 * `User-Agent` 由页面/内核提供（forbidden header，页面脚本改不了），缺失即 -352。
 */
const rankingHeaders = section => ({
  Referer: `https://www.bilibili.com/ranking/all/${section.rid}/0/1`,
  'User-Agent': UA,
});

/** 排行榜分区（rid 来自哔哩哔哩分区编号）。 */
const SECTIONS = [
  { id: 'all', rid: 0, label: '全站' },
  { id: 'douga', rid: 1, label: '动画' },
  { id: 'music', rid: 3, label: '音乐' },
  { id: 'game', rid: 4, label: '游戏' },
  { id: 'ent', rid: 5, label: '娱乐' },
  { id: 'knowledge', rid: 36, label: '知识' },
  { id: 'tech', rid: 188, label: '科技' },
  { id: 'guichu', rid: 119, label: '鬼畜' },
  { id: 'dance', rid: 129, label: '舞蹈' },
  { id: 'fashion', rid: 155, label: '时尚' },
  { id: 'life', rid: 160, label: '生活' },
  { id: 'food', rid: 211, label: '美食' },
  { id: 'animal', rid: 217, label: '动物' },
  { id: 'cinephile', rid: 181, label: '影视' },
  { id: 'sports', rid: 234, label: '运动' },
];

/** 首页分区收敛为 4 组：串行 + 间隔下总时长可稳稳落在 home 预算（8s）内。 */
const HOME_SECTION_IDS = ['all', 'douga', 'music', 'game'];
const SECTION_ITEM_LIMIT = 20;
const RANKING_LIMIT = 100;
/** 榜单不区分排序，声明用客户端词表的 `new`（App 的 SortKey 不认 'all'）。 */
const SORTS = [{ id: 'new', label: '排行' }];

/** 分区之间的串行间隔（120–200ms 区间取中值），避免并发触发风控。 */
const SECTION_GAP_MS = 160;
/** -352 风控退避（300–500ms 区间取中值），仅重试一次。 */
const RATE_LIMIT_BACKOFF_MS = 400;
/** 单次请求至少要留出的预算，剩余不足就停止继续拉分区。 */
const MIN_REQUEST_BUDGET_MS = 2500;
/** 榜单列表缓存：key 按 rid，TTL 600 秒；只存条目快照（不含任何播放地址）。 */
const RANKING_CACHE_KEY = 'bilibili:ranking:v2:';
const RANKING_CACHE_TTL_SEC = 600;

/* ───────── stats（v1.3 可选能力）的预算与快照 ───────── */
/** 投稿计数快照：只为「日更」外推服务，TTL 24 小时（规范要求插件内部缓存 ≤24h）。 */
const STATS_SNAPSHOT_KEY = 'bilibili:stats:count:v1';
const STATS_SNAPSHOT_TTL_SEC = 86400;
/** 日更外推要求的最小观测间隔：不足 20 小时视为基线不成立，宁可不给数字。 */
const STATS_MIN_SPAN_MS = 20 * 60 * 60 * 1000;
/** 单次 stats 的上游请求数上限（规范：≤6）；本实现只打 1 个接口。 */
const STATS_TIMEOUT_MS = 12000;

const QUALITY_LABEL = {
  16: '360P',
  32: '480P',
  64: '720P',
  74: '720P60',
  80: '1080P',
  112: '1080P+',
  116: '1080P60',
  120: '4K',
  125: 'HDR',
  126: '杜比视界',
  127: '8K',
};

export default hg => {
  /* ───────── 小工具 ───────── */
  /* 通用小工具（str / int / httpsUrl / timeoutMs / remainingMs / isControlError / sleep）
   * 已抽到 src/shared/plugin-kit.js，由 scripts/build.mjs 拼接进产物，此处直接引用。
   * bilibili 专属的 isRateLimited / httpError / upstreamError / apiGet 留在本文件。 */

  /** -352 / 412 / 429 都归为风控限流。 */
  const isRateLimited = error => !!error && error.code === 'RATE_LIMITED';

  const httpError = status => {
    if (status === 401 || status === 403) return new hg.PluginError('AUTH_REQUIRED', '哔哩哔哩拒绝访问（可能需要登录）');
    if (status === 404) return new hg.PluginError('NOT_FOUND', '内容不存在');
    if (status === 412 || status === 429) return new hg.PluginError('RATE_LIMITED', '哔哩哔哩反爬限流，请稍后重试');
    return new hg.PluginError('UPSTREAM_ERROR', `哔哩哔哩返回 HTTP ${status}`);
  };

  const upstreamError = (code, message) => {
    const text = str(message) || '哔哩哔哩接口返回失败';
    if (code === -404) return new hg.PluginError('NOT_FOUND', text);
    if (code === -403 || code === -10403) return new hg.PluginError('AUTH_REQUIRED', text);
    // -352 = 哔哩哔哩风控校验失败（无 buvid3 / 请求特征异常），属限流而非上游改版。
    if (code === -352) {
      return new hg.PluginError('RATE_LIMITED', `哔哩哔哩风控校验失败（-352）：${text}，请稍后重试`);
    }
    return new hg.PluginError('UPSTREAM_CHANGED', text);
  };

  /** 统一请求：宿主 http.fetch + 默认头 + 预算 + 取消信号；业务码非 0 一律抛 PluginError。 */
  async function apiGet(ctx, path, query, maximum = 15000, headers = PLAY_HEADERS) {
    let response;
    try {
      response = await hg.http.fetch({
        url: API + path,
        query,
        headers,
        responseType: 'json',
        timeoutMs: timeoutMs(hg, ctx, maximum),
        signal: ctx.signal,
        retry: 1,
      });
    } catch (error) {
      if (error && typeof error.code === 'string') throw error;
      throw new hg.PluginError('NETWORK', `请求哔哩哔哩失败：${(error && error.message) || error}`);
    }
    if (!response.ok) throw httpError(response.status);
    const body = response.data;
    if (!body || typeof body !== 'object' || typeof body.code !== 'number') {
      throw new hg.PluginError('UPSTREAM_CHANGED', '哔哩哔哩响应结构已变化');
    }
    if (body.code !== 0) throw upstreamError(body.code, body.message);
    return body.data;
  }

  /* ───────── 数据映射 ───────── */

  const statsOf = stat => {
    if (!stat || typeof stat !== 'object') return undefined;
    const stats = {};
    const plays = int(stat.view);
    const likes = int(stat.like);
    const favorites = int(stat.favorite);
    const comments = int(stat.reply);
    if (plays) stats.plays = plays;
    if (likes) stats.likes = likes;
    if (favorites) stats.favorites = favorites;
    if (comments) stats.comments = comments;
    return Object.keys(stats).length ? stats : undefined;
  };

  const authorOf = owner => {
    if (!owner || typeof owner !== 'object') return undefined;
    const id = int(owner.mid);
    if (!id) return undefined;
    const author = { id: String(id), name: str(owner.name) || `UP 主 ${id}` };
    const avatar = httpsUrl(owner.face);
    if (avatar) author.avatar = avatar;
    return author;
  };

  /** 排行榜条目 → HPP Item。 */
  function itemOf(v) {
    if (!v || typeof v !== 'object') return null;
    const bvid = str(v.bvid);
    if (!bvid || !/^BV[0-9A-Za-z]+$/.test(bvid)) return null;
    const item = {
      id: bvid,
      title: str(v.title) || bvid,
      type: 'video',
    };
    const cover = httpsUrl(v.pic);
    if (cover) item.cover = cover;
    const description = str(v.desc);
    if (description && description !== '-') item.description = description;
    const stats = statsOf(v.stat);
    if (stats) item.stats = stats;
    const author = authorOf(v.owner);
    if (author) item.author = author;
    const count = int(v.videos);
    if (count) {
      item.episodeCount = count;
      item.totalEpisodes = count;
    }
    return item;
  }

  function rankingParams(section) {
    return { rid: section.rid, type: 'all' };
  }

  /** 真正打 ranking/v2：全量拉回条目快照（调用方按 limit 截断）。 */
  async function fetchRanking(ctx, section) {
    const data = await apiGet(
      ctx,
      '/x/web-interface/ranking/v2',
      rankingParams(section),
      12000,
      rankingHeaders(section),
    );
    if (!data || !Array.isArray(data.list)) {
      throw new hg.PluginError('UPSTREAM_CHANGED', '哔哩哔哩排行榜结构已变化');
    }
    const items = [];
    for (const entry of data.list) {
      const item = itemOf(entry);
      if (!item) continue;
      items.push(item);
    }
    return items;
  }

  /* ───────── 榜单：缓存 + 风控退避（三个能力共用的唯一入口） ───────── */

  const cacheReady = () =>
    !!hg.storage && typeof hg.storage.get === 'function' && typeof hg.storage.set === 'function';

  /** 读榜单缓存：命中返回条目快照数组，未命中 / 异常一律 null（缓存只做优化，不改变结果）。 */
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
      await hg.storage.set(key, items, { ttlSec: RANKING_CACHE_TTL_SEC });
    } catch {
      /* 缓存写失败不影响本次结果 */
    }
  }

  /**
   * 单分区榜单的唯一入口：home.getSections / home.listSection / catalog.list 共用。
   * - 命中 hg.storage 缓存（key 按 rid，TTL 600s）→ 不发任何请求；
   * - 未命中 → 串行安全地请求，命中 -352 风控则退避 400ms 重试 1 次；
   * - 重试仍失败 → 错误原样上抛，由调用方决定跳过（首页）还是报错（列表）。
   * 只缓存条目列表快照，播放地址永不出现在缓存里。
   */
  async function loadRanking(ctx, section, limit) {
    const key = `${RANKING_CACHE_KEY}${section.rid}`;
    const cached = await cacheRead(key);
    if (cached) return { items: cached.slice(0, limit), fetched: false };

    let items;
    try {
      items = await fetchRanking(ctx, section);
    } catch (error) {
      if (!isRateLimited(error)) throw error;
      if (remainingMs(ctx) < RATE_LIMIT_BACKOFF_MS + MIN_REQUEST_BUDGET_MS) throw error;
      console.warn(`[bilibili] 分区 ${section.label} 触发风控（-352），${RATE_LIMIT_BACKOFF_MS}ms 后重试一次`);
      await sleep(RATE_LIMIT_BACKOFF_MS);
      items = await fetchRanking(ctx, section);
    }
    await cacheWrite(key, items);
    return { items: items.slice(0, limit), fetched: true };
  }

  /* ───────── 能力：home ───────── */

  async function getSections(params, ctx) {
    const sections = SECTIONS.filter(section => HOME_SECTION_IDS.includes(section.id));
    const out = [];
    let failure = null;

    // 串行拉分区：一次只打一个 ranking/v2，分区之间留间隔，绝不并发打同一接口。
    for (let index = 0; index < sections.length; index += 1) {
      const section = sections[index];
      // 剩余预算不够再走「间隔 + 一次请求」就停手，总时长留在 deadline 内。
      if (remainingMs(ctx) < SECTION_GAP_MS + MIN_REQUEST_BUDGET_MS) break;
      if (index > 0) await sleep(SECTION_GAP_MS);

      try {
        const { items } = await loadRanking(ctx, section, SECTION_ITEM_LIMIT);
        if (items.length) {
          out.push({
            id: section.id,
            title: section.label,
            layout: 'row',
            items,
            more: true,
          });
        }
      } catch (error) {
        if (isControlError(error)) throw error;
        failure = failure || error;
        console.warn(
          `[bilibili] 分区 ${section.label} 加载失败：`,
          `${error.code || ''} ${error.message || error}`.trim(),
        );
      }
    }

    if (!out.length) {
      // 全部分区失败：按首个真实原因上抛（-352 → RATE_LIMITED，不再笼统报 UPSTREAM_CHANGED）。
      if (failure) throw failure;
      // 一个都没跑到（预算耗尽）：如实报超时，而不是谎称上游改版。
      throw new hg.PluginError('TIMEOUT', '哔哩哔哩首页分区加载剩余预算不足');
    }
    return { items: out, next: null };
  }

  async function listSection(params, ctx) {
    const sectionId = str(params && params.sectionId);
    const section = SECTIONS.find(s => s.id === sectionId);
    if (!section) throw new hg.PluginError('NOT_FOUND', '未知分区');
    const { items } = await loadRanking(ctx, section, RANKING_LIMIT);
    return { items, next: null };
  }

  const home = { getSections, listSection };

  /* ───────── 能力：catalog ───────── */

  /** 同步返回裸数组（PPP §5.9：不得用 {items} 包装）。 */
  function getCategories() {
    return SECTIONS.map(section => ({ id: section.id, label: section.label, sorts: SORTS }));
  }

  async function catalogList(params, ctx) {
    const categoryId = str(params && params.categoryId) || 'all';
    const section = SECTIONS.find(s => s.id === categoryId);
    if (!section) throw new hg.PluginError('NOT_FOUND', '未知分类');
    const { items } = await loadRanking(ctx, section, RANKING_LIMIT);
    return { items, next: null, total: items.length };
  }

  const catalog = { getCategories, list: catalogList };

  /* ───────── 能力：media ───────── */

  const isBvid = value => typeof value === 'string' && /^BV[0-9A-Za-z]+$/.test(value);

  async function getDetail(params, ctx) {
    const bvid = str(params && params.id);
    if (!bvid || !isBvid(bvid)) {
      throw new hg.PluginError('INVALID_ARGUMENT', '仅支持 BV 号（av 号暂不支持）');
    }
    const data = await apiGet(ctx, '/x/web-interface/view', { bvid }, 15000);
    if (!data || typeof data !== 'object') {
      throw new hg.PluginError('UPSTREAM_CHANGED', '哔哩哔哩视频详情结构已变化');
    }
    const title = str(data.title) || bvid;
    const detail = {
      id: bvid,
      title,
      type: 'video',
    };
    const cover = httpsUrl(data.pic);
    if (cover) detail.cover = cover;
    const description = str(data.desc);
    if (description && description !== '-') detail.description = description;
    const stats = statsOf(data.stat);
    if (stats) detail.stats = stats;
    const author = authorOf(data.owner);
    if (author) detail.author = author;

    const rawPages = Array.isArray(data.pages) ? data.pages : [];
    const episodes = [];
    rawPages.forEach((page, index) => {
      if (!page || typeof page !== 'object') return;
      const cid = int(page.cid);
      if (!cid) return;
      const part = str(page.part);
      const episode = {
        id: String(cid),
        index: episodes.length + 1,
        label: part || `P${episodes.length + 1}`,
      };
      const duration = int(page.duration);
      if (duration) episode.durationSec = duration;
      episodes.push(episode);
    });

    // 部分接口/稿件没有 pages：用顶层 cid + duration 兜底成单集。
    if (!episodes.length) {
      const cid = int(data.cid);
      if (!cid) throw new hg.PluginError('UPSTREAM_CHANGED', '哔哩哔哩视频缺少分 P 信息');
      const episode = { id: String(cid), index: 1, label: '正片' };
      const duration = int(data.duration);
      if (duration) episode.durationSec = duration;
      episodes.push(episode);
    }

    detail.episodeCount = episodes.length;
    detail.totalEpisodes = episodes.length;
    const durationSec = int(data.duration) || (episodes[0] && episodes[0].durationSec);
    if (durationSec) detail.durationSec = durationSec;
    detail.playlists = [{ id: 'default', kind: 'main', label: '正片', episodes }];
    return detail;
  }

  async function resolvePlayback(params, ctx) {
    const bvid = str(params && params.mediaId);
    const episodeId = str(params && params.episodeId);
    if (!bvid || !isBvid(bvid)) {
      throw new hg.PluginError('INVALID_ARGUMENT', '无效的 BV 号');
    }
    const cid = int(episodeId);
    if (!episodeId || !cid || String(cid) !== episodeId) {
      throw new hg.PluginError('INVALID_ARGUMENT', '无效的分 P cid');
    }
    let qn = 64;
    if (params.qn !== undefined && params.qn !== null && params.qn !== '') {
      qn = Number(params.qn);
      if (![32, 64, 80].includes(qn)) {
        throw new hg.PluginError('INVALID_ARGUMENT', 'qn 仅支持 32 / 64 / 80');
      }
    }

    const data = await apiGet(ctx, '/x/player/playurl', { bvid, cid: String(cid), qn, fnval: 0 }, 15000);
    if (!data || typeof data !== 'object') {
      throw new hg.PluginError('UPSTREAM_CHANGED', '哔哩哔哩播放接口结构已变化');
    }
    const durl = Array.isArray(data.durl) ? data.durl : [];
    if (durl.length > 1) {
      // 多段 durl 需要拼接后才能完整播放，PPP 单流模型无法表达，明确拒绝而不是只播第一段。
      throw new hg.PluginError('UPSTREAM_CHANGED', '该视频被上游拆成多段 MP4，暂不支持');
    }
    const first = durl.find(entry => entry && typeof entry === 'object' && str(entry.url));
    if (!first) {
      throw new hg.PluginError('UPSTREAM_CHANGED', '哔哩哔哩没有返回可用的 MP4 地址');
    }
    const url = httpsUrl(first.url);
    if (!url) {
      throw new hg.PluginError('UPSTREAM_CHANGED', '哔哩哔哩播放地址不是 HTTPS');
    }

    const quality = int(data.quality);
    const stream = {
      url,
      kind: 'media',
      format: 'mp4',
      codec: 'h264',
      label: QUALITY_LABEL[quality] || (quality ? `qn${quality}` : `${qn}P`),
      headers: { ...PLAY_HEADERS },
    };
    const out = { streams: [stream] };
    const durationSec = Math.round(int(data.timelength) / 1000);
    if (durationSec) out.durationSec = durationSec;
    return out;
  }

  /* ───────── 能力：stats（v1.3 可选；独立熔断桶） ───────── */

  /**
   * 源级统计（规范 §5.15）。
   * - **总量**：`newlist?rid=0` 的 `page.count` = 哔哩哔哩全站投稿计数（实测 585 万级；
   *   `rid≠0` 时该字段恒 0，所以必须用 `rid=0`）；
   * - **日更**：两次计数快照的增量按实际间隔外推到 24h，标 `estimate`（全站量级无法在
   *   ≤6 次请求内逐页数出，只能增量外推）；首次运行 / 间隔不足 20 小时 → `null`；
   * - **预算**：单次只打 1 个上游请求；
   * - 失败一律按既有错误码上抛，由 Runtime 的 `stats` 独立桶处理，**不污染**主熔断。
   */
  async function getStats(_params, ctx) {
    const now = Date.now();
    const data = await apiGet(ctx, '/x/web-interface/newlist', { rid: 0, pn: 1, ps: 20 }, STATS_TIMEOUT_MS);
    if (!data || !data.page) throw new hg.PluginError('UPSTREAM_CHANGED', '哔哩哔哩投稿计数结构已变化（缺少 page）');
    const rawCount = Number(data.page.count);
    const count = Number.isFinite(rawCount) && rawCount >= 0 ? Math.floor(rawCount) : null;

    let prev = null;
    if (cacheReady()) {
      try {
        prev = await hg.storage.get(STATS_SNAPSHOT_KEY);
      } catch {
        prev = null;
      }
    }
    const prevCount = prev && Number.isFinite(Number(prev.count)) ? Math.floor(Number(prev.count)) : null;
    const prevAt = prev && Number.isFinite(Number(prev.at)) ? Number(prev.at) : null;
    const elapsed = prevAt ? now - prevAt : 0;

    let dailyNew = null;
    if (count !== null && prevCount !== null && elapsed >= STATS_MIN_SPAN_MS && count >= prevCount) {
      dailyNew = Math.round(((count - prevCount) * 86400000) / elapsed);
    }

    // 只在新基线成立时覆盖快照（否则每小时调用会把间隔越压越小，日更永远算不出来）。
    if (count !== null && cacheReady() && (prevAt === null || elapsed >= STATS_MIN_SPAN_MS)) {
      try {
        await hg.storage.set(STATS_SNAPSHOT_KEY, { count, at: now }, { ttlSec: STATS_SNAPSHOT_TTL_SEC });
      } catch {
        /* 快照写失败只影响下一次日更，不影响本次结果 */
      }
    }

    const out = {
      asOf: new Date(now).toISOString(),
      items: count,
      episodes: null,
      dailyNew,
      confidence: {},
      scope: 'all',
      note:
        '总量=全站投稿计数（newlist 的 page.count）；日更为两次计数快照的增量外推（estimate），' +
        '首次运行或间隔不足 20 小时为 null',
    };
    if (count !== null) out.confidence.items = 'exact';
    if (dailyNew !== null) out.confidence.dailyNew = 'estimate';
    return out;
  }

  const stats = { get: getStats };

  const media = { getDetail, resolvePlayback };

  return { home, catalog, media, stats };
};
