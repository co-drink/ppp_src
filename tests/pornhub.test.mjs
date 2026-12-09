/**
 * plugins/pornhub.vod.js 的本地模拟验证（node --test，离线、不联网）。
 *
 * mock 宿主按 PPP §5.3 的 hg.http.fetch 形状构造，响应体取自 fixtures/pornhub/ 下的
 * 真实页面裁剪片段（list-page1.html / list-404.html / embed.html / view-desktop.html）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const source = await readFile(new URL('plugins/pornhub.vod.js', root), 'utf8');
const module_ = await import(`data:text/javascript;base64,${Buffer.from(source, 'utf8').toString('base64')}`);

const read = name => readFile(new URL(`fixtures/pornhub/${name}`, root), 'utf8');
const page1 = await read('list-page1.html');
const notFound = await read('list-404.html');
const embed = await read('embed.html');
const viewDesktop = await read('view-desktop.html');
/**
 * 同一页面的「好形态」变体：ev-h 主机 + validfrom/validto/ipa/hash 签名。
 * 上游每次请求 A/B 随机下发两种签名形态，只有这种可播（实测 200）；由坏形态 fixture
 * 等价改写而来，不必再往 fixtures/ 塞一份只差签名参数的大文件。
 */
const viewGood = viewDesktop
  .replace(/hv-h\.phncdn\.com/g, 'ev-h.phncdn.com')
  .replace(
    /master\.m3u8\?h=[^"&]*&e=\d+&f=1/g,
    'master.m3u8?validfrom=1796568000&validto=1796571972&ipa=203.0.113.9&hdl=&hash=6f1c2d3e4b5a60798',
  );

const ctx = { requestId: 'sim', deadline: null, signal: new AbortController().signal };

const VKEY = '6a96bee8edac3';
const MENU_VKEYS = [...page1.slice(0, page1.indexOf('<ul id="videoCategory"')).matchAll(
  /data-video-vkey="([^"]+)"/g,
)].map(m => m[1]);

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function makeStorage() {
  const map = new Map();
  return {
    async get(key) {
      const entry = map.get(key);
      if (!entry) return undefined;
      if (entry.expiresAt !== null && entry.expiresAt <= Date.now()) {
        map.delete(key);
        return undefined;
      }
      return entry.value;
    },
    async set(key, value, options) {
      const ttl = options && options.ttlSec;
      map.set(key, {
        value,
        expiresAt: typeof ttl === 'number' && ttl > 0 ? Date.now() + ttl * 1000 : null,
      });
    },
    async remove(key) {
      map.delete(key);
    },
    _map: map,
  };
}

/** 极简宿主：记录每次 fetch 的 req，handler 可覆盖任意路由（默认走 fixtures）。 */
function makeHost({ handler } = {}) {
  const calls = [];
  const hg = {
    PluginError: class PluginError extends Error {
      constructor(code, message) {
        super(message);
        this.code = code;
      }
    },
    http: {
      async fetch(req) {
        req.startedAt = Date.now();
        calls.push(req);
        try {
        const resolved = handler ? await handler(req) : undefined;
        const entry = resolved === undefined ? {} : resolved;
        if (entry.throw) throw entry.throw;
        const status = entry.status ?? 200;
        let data = entry.data;
        if (data === undefined) {
          if (req.url.includes('/embed/')) data = embed;
          else if (req.url.includes('view_video.php')) data = viewGood;
          else data = page1;
        }
        return { ok: status >= 200 && status < 300, status, url: req.url, data };
        } finally {
          req.finishedAt = Date.now();
        }
      },
    },
    storage: makeStorage(),
  };
  return { hg, calls };
}

const plugin = host => module_.default(host || makeHost().hg);
const isPluginError = code => error => {
  assert.equal(error.code, code, `期望 ${code}，实际 ${error.code}：${error.message}`);
  assert.ok(error instanceof Error);
  return true;
};

test('meta 与工厂：mature 源，home / catalog / media 三个能力', () => {
  assert.equal(module_.meta.id, 'pornhub.vod');
  assert.equal(module_.meta.name, 'Pornhub');
  assert.equal(module_.meta.version, '1.0.0');
  assert.equal(module_.meta.protocol, 1);
  assert.equal(module_.meta.kind, 'source');
  assert.equal(module_.meta.mature, true);
  assert.equal(module_.meta.defaultHeaders.Referer, 'https://www.pornhub.com/');
  assert.match(module_.meta.defaultHeaders['User-Agent'], /Mozilla\/5\.0/);

  const exported = plugin();
  assert.ok(exported.home && typeof exported.home === 'object');
  assert.ok(exported.media && typeof exported.media === 'object');
  assert.equal(typeof exported.home.getSections, 'function');
  assert.equal(typeof exported.home.listSection, 'function');
  assert.ok(exported.catalog && typeof exported.catalog === 'object', '必须有 catalog（App 分类页要用）');
  assert.equal(typeof exported.catalog.getCategories, 'function');
  assert.equal(typeof exported.catalog.list, 'function');
  assert.equal(typeof exported.media.getDetail, 'function');
  assert.equal(typeof exported.media.resolvePlayback, 'function');
  assert.equal(exported.search, undefined, '不提供搜索');
  console.log('PASS  meta 与工厂能力面');
});

test('① 列表只取主网格：30 条、不混页头菜单的 4 个 vkey', async () => {
  assert.equal(MENU_VKEYS.length, 4, `fixture 页头菜单应有 4 个 vkey，实际 ${MENU_VKEYS.length}`);
  const { hg, calls } = makeHost();
  const home = await plugin(hg).home.getSections({}, ctx);

  assert.equal(home.next, null);
  assert.equal(home.items.length, 1, '只有 1 个分区');
  const section = home.items[0];
  assert.equal(section.id, 'asian');
  assert.equal(section.title, 'Asian');
  assert.equal(section.layout, 'row');
  assert.equal(section.more, true);
  assert.equal(section.items.length, 20, '首页只给前 20 条');

  const allVkeys = [...page1.matchAll(/data-video-vkey="([^"]+)"/g)].map(m => m[1]);
  assert.equal(allVkeys.length, 34, '整页 34 个 vkey（30 主网格 + 4 页头菜单）');
  const gridStart = page1.indexOf('<ul id="videoCategory"');
  const gridVkeys = new Set(
    [...page1.slice(gridStart).matchAll(/data-video-vkey="([^"]+)"/g)].map(m => m[1]),
  );
  assert.equal(gridVkeys.size, 30, '主网格内 30 个不同 vkey');
  // 页头菜单里有 3 个 vkey 只存在于菜单（第 4 个与网格某条重复，属正常推荐）。
  const menuOnly = MENU_VKEYS.filter(vkey => !gridVkeys.has(vkey));
  assert.ok(menuOnly.length >= 3, `页头独占 vkey 应 ≥3，实际 ${menuOnly.length}`);
  for (const item of section.items) {
    assert.ok(gridVkeys.has(item.id), `条目 ${item.id} 不在主网格里（混入了页头菜单）`);
    assert.ok(!menuOnly.includes(item.id), `条目 ${item.id} 来自页头菜单，属于脏数据`);
    assert.equal(item.type, 'video');
    assert.ok(item.title.length > 0);
    assert.ok(item.durationSec > 0, `条目 ${item.id} 缺少时长`);
    assert.ok(item.cover.startsWith('https://'), '封面必须 https');
    assert.ok(item.stats.plays > 0);
  }

  assert.equal(calls.length, 1);
  const req = calls[0];
  assert.match(req.url, /^https:\/\/www\.pornhub\.com\/video\?c=1$/);
  assert.equal(req.responseType, 'text');
  assert.equal(req.retry, 0, '列表页不重试');
  assert.ok(req.maxBytes >= 2.5 * 1024 * 1024, `maxBytes 应 ≥2.5MB，实际 ${req.maxBytes}`);
  assert.ok(req.timeoutMs >= 15000, `timeoutMs 应 ≥15000，实际 ${req.timeoutMs}`);
  assert.equal(req.signal, ctx.signal);
  console.log(`PASS  主网格 30 条 → 首页 20 条 · 页头 ${MENU_VKEYS.length} 个 vkey 已排除`);
});

test('列表解析 30 条主网格（含时长/播放量/封面）', async () => {
  const { hg } = makeHost();
  // 用 page=2 的游标拉同一份 fixture：验证 30 条全量解析与游标推进。
  const page = await plugin(hg).home.listSection({ sectionId: 'asian', cursor: '{"page":2}' }, ctx);
  assert.equal(page.sectionId, 'asian');
  assert.equal(page.items.length, 30);
  assert.deepEqual(JSON.parse(page.next), { page: 3 });
  console.log('PASS  主网格全量 30 条 · next={"page":3}');
});

test('② 没有 #videoCategory 容器 ⇒ next:null（HTTP 404 与 200 都算正常结束）', async () => {
  for (const status of [404, 200]) {
    const { hg, calls } = makeHost({
      handler: req => (req.url.includes('/video?c=1')
        ? { status, data: notFound }
        : undefined),
    });
    const page = await plugin(hg).home.listSection(
      { sectionId: 'asian', cursor: '{"page":9999}' },
      ctx,
    );
    assert.equal(page.items.length, 0, `status=${status} 时不应有条目`);
    assert.equal(page.next, null, `status=${status} 时必须 next:null，而不是继续翻页`);
    assert.equal(calls.length, 1);
  }

  // 404 页里那 29 个无关 vkey 不得被当成条目。
  assert.ok(notFound.includes('data-video-vkey'));
  console.log('PASS  无容器 ⇒ next:null（404 / 200 两种）');
});

test('②b 有容器但 0 条 ⇒ UPSTREAM_CHANGED（与末页区分开）', async () => {
  const { hg } = makeHost({
    handler: req => (req.url.includes('/video?c=1')
      ? { data: '<html><body><ul id="videoCategory" class="x"></ul></body></html>' }
      : undefined),
  });
  await assert.rejects(
    () => plugin(hg).home.listSection({ sectionId: 'asian' }, ctx),
    isPluginError('UPSTREAM_CHANGED'),
  );
  console.log('PASS  容器存在但 0 条 → UPSTREAM_CHANGED');
});

test('列表缓存：同页命中零请求、TTL ≤600s、只存条目快照', async () => {
  const { hg, calls } = makeHost();
  const api = plugin(hg);
  const first = await api.home.getSections({}, ctx);
  assert.equal(calls.length, 1);
  const second = await api.home.getSections({}, ctx);
  assert.equal(calls.length, 1, '第二次应命中缓存');
  assert.deepEqual(second.items[0].items.map(i => i.id), first.items[0].items.map(i => i.id));

  assert.ok(hg.storage._map.size > 0);
  for (const [key, entry] of hg.storage._map) {
    assert.match(key, /^pornhub:list:v1:\d+$/);
    assert.ok(Array.isArray(entry.value));
    const ttlLeft = entry.expiresAt - Date.now();
    assert.ok(ttlLeft > 0 && ttlLeft <= 600 * 1000, `TTL 应 ≤600s，实际 ${ttlLeft}ms`);
    const json = JSON.stringify(entry.value);
    assert.ok(!json.includes('m3u8'), '缓存不得出现播放地址');
    assert.ok(!json.includes('"url"'), '缓存只存条目快照');
  }
  console.log(`PASS  列表缓存 ${hg.storage._map.size} 页 · 命中零请求 · 无播放地址`);
});

/**
 * App 分类页走的是 `rt.categories()` + `rt.catalog({ peerId })`（不带 categoryId，runtime
 * 会补成 'all'）。本源自始至终只有一张列表，所以分类面只有 1 条 all，且与 home 共用解析与缓存。
 */
test('catalog：单一 Asian 分类（1 条 all）+ 缺省 categoryId 正常出页', async () => {
  const { hg, calls } = makeHost();
  const api = plugin(hg);

  const categories = api.catalog.getCategories();
  assert.ok(Array.isArray(categories), '必须同步返回裸数组（不包 {items}）');
  assert.equal(categories.length, 1, `只应有 1 条分类，实际 ${categories.length}`);
  assert.equal(categories[0].id, 'all');
  assert.equal(categories[0].label, 'Asian');
  assert.deepEqual(categories[0].sorts, [{ id: 'new', label: '最新' }]);
  assert.equal(calls.length, 0, '分类是静态的，零请求');

  for (const params of [{}, { categoryId: 'all' }, { categoryId: '' }, { categoryId: null }]) {
    const page = await api.catalog.list(params, ctx);
    assert.equal(page.categoryId, 'all', `params=${JSON.stringify(params)}`);
    assert.equal(page.items.length, 30, '第 1 页 = 主网格 30 条');
    assert.deepEqual(JSON.parse(page.next), { page: 2 });
    assert.ok(page.items.every(item => item.type === 'video'));
  }
  assert.equal(calls.length, 1, '四个等价入参共用同一页缓存（同一张列表）');
  assert.match(calls[0].url, /^https:\/\/www\.pornhub\.com\/video\?c=1$/);

  // 游标仍是不透明 JSON {"page":N}，第 2 页打的是同一列表的 page=2。
  const page2 = await api.catalog.list({ categoryId: 'all', cursor: '{"page":2}' }, ctx);
  assert.equal(page2.items.length, 30);
  assert.deepEqual(JSON.parse(page2.next), { page: 3 });
  assert.match(calls[1].url, /^https:\/\/www\.pornhub\.com\/video\?c=1&page=2$/);

  // 未知分类 ⇒ NOT_FOUND 且零请求（不许拿单一列表冒充任意分类）。
  const zero = makeHost();
  await assert.rejects(
    () => plugin(zero.hg).catalog.list({ categoryId: 'nope' }, ctx),
    error => {
      assert.equal(error.code, 'NOT_FOUND');
      assert.match(error.message, /nope/);
      return true;
    },
  );
  assert.equal(zero.calls.length, 0);
  console.log("PASS  catalog 单条 all · 缺省/空/all 等价 · 未知分类零请求");
});

test('catalog：末页判定与 home 一致（无 #videoCategory 容器 ⇒ next:null）', async () => {
  for (const status of [404, 200]) {
    const { hg } = makeHost({
      handler: req => (req.url.includes('/video?c=1') ? { status, data: notFound } : undefined),
    });
    const page = await plugin(hg).catalog.list({ categoryId: 'all', cursor: '{"page":9999}' }, ctx);
    assert.equal(page.items.length, 0, `status=${status} 时不应有条目`);
    assert.equal(page.next, null, `status=${status} 时必须 next:null`);
  }
  console.log('PASS  catalog 无容器 ⇒ next:null（404 / 200 两种）');
});

test('③ 详情：embed 字段与单集结构', async () => {
  const { hg, calls } = makeHost();
  const detail = await plugin(hg).media.getDetail({ id: VKEY }, ctx);

  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /^https:\/\/www\.pornhub\.com\/embed\/6a96bee8edac3$/);
  assert.equal(calls[0].responseType, 'text');

  assert.equal(detail.id, VKEY);
  assert.match(detail.title, /VR Bangers/);
  assert.equal(detail.type, 'video');
  assert.ok(detail.cover.startsWith('https://'));
  assert.equal(detail.durationSec, 409);
  assert.equal(detail.episodeCount, 1);
  assert.equal(detail.totalEpisodes, 1);
  assert.equal(detail.playlists.length, 1);
  const playlist = detail.playlists[0];
  assert.equal(playlist.id, 'main');
  assert.equal(playlist.kind, 'main');
  assert.equal(playlist.label, '正片');
  assert.equal(playlist.episodes.length, 1);
  assert.deepEqual(playlist.episodes[0], { id: '1', index: 1, label: '正片', durationSec: 409 });
  console.log('PASS  详情字段与单集结构');
});

test('③b 详情：video_unavailable_country=true ⇒ CONTENT_LOCKED；false/空串不遮挡', async () => {
  const locked = embed.replace('"video_unavailable_country":"false"', '"video_unavailable_country":"true"');
  await assert.rejects(
    () => plugin(makeHost({ handler: () => ({ data: locked }) }).hg).media.getDetail({ id: VKEY }, ctx),
    isPluginError('CONTENT_LOCKED'),
  );

  for (const value of ['false', '']) {
    const html = embed.replace('"video_unavailable_country":"false"', `"video_unavailable_country":"${value}"`);
    const detail = await plugin(makeHost({ handler: () => ({ data: html }) }).hg)
      .media.getDetail({ id: VKEY }, ctx);
    assert.equal(detail.id, VKEY, `country=${JSON.stringify(value)} 不应误判为遮挡`);
  }
  console.log('PASS  地区限制只认非空 true');
});

test('④ 播放：好形态（ev-h/validfrom）一次命中 → 按偏好给全可用档（fixture 4 档，上游随视频而变）、首条 720P；地址不缓存', async () => {
  const { hg, calls } = makeHost();
  const result = await plugin(hg).media.resolvePlayback({ mediaId: VKEY }, ctx);

  assert.equal(calls.length, 1, '好形态一次成功就不该再重取');
  assert.match(calls[0].url, /^https:\/\/www\.pornhub\.com\/view_video\.php\?viewkey=6a96bee8edac3$/);
  assert.match(calls[0].headers['User-Agent'], /Macintosh/);
  assert.equal(calls[0].retry, 0);

  assert.equal(result.durationSec, 409);
  assert.equal(result.streams.length, 4, `应给全 4 档，实际 ${result.streams.length}`);
  assert.deepEqual(result.streams.map(s => s.label), ['720P', '1080P', '480P', '240P']);
  assert.equal(result.streams[0].label, '720P');
  for (const stream of result.streams) {
    assert.equal(stream.kind, 'media');
    assert.equal(stream.format, 'hls');
    assert.equal(stream.codec, 'h264');
    assert.match(stream.url, /^https:\/\/.+\/master\.m3u8\?/);
    // 好形态的硬特征：ev-h 主机 + validfrom 签名。
    assert.ok(new URL(stream.url).host.startsWith('ev-h.'), `host 应 ev-h.*：${stream.url}`);
    assert.ok(stream.url.includes('validfrom='), `应带 validfrom 签名：${stream.url}`);
    assert.match(stream.headers['User-Agent'], /Macintosh/, '分片必须带取地址时的 UA');
  }
  assert.equal(hg.storage._map.size, 0, '播放地址绝不允许进缓存');
  console.log('PASS  好形态档位按偏好排序（fixture 4 档：720→1080→480→240，上游随视频而变）· 地址零缓存');
});

test('④b 页面命中锁定码 410/470/471/474 ⇒ 同 UA 重取一次即成功', async () => {
  for (const status of [410, 470, 471, 474]) {
    let attempt = 0;
    const { hg, calls } = makeHost({
      handler: () => {
        attempt += 1;
        return attempt === 1 ? { status, data: '' } : { data: viewGood };
      },
    });
    const result = await plugin(hg).media.resolvePlayback({ mediaId: VKEY }, ctx);
    assert.equal(result.streams.length, 4, `status=${status} 重取后应拿到 4 档`);
    assert.equal(calls.length, 2, `status=${status} 应恰好两次取页`);
    // 形态与 UA 无关：重取沿用桌面 UA，不换移动 UA。
    for (const call of calls) assert.match(call.headers['User-Agent'], /Macintosh/);
    const gap = calls[1].startedAt !== undefined ? calls[1].startedAt - calls[0].finishedAt : null;
    if (gap !== null) assert.ok(gap >= 550, `重取间隔应 ≥600ms，实际 ${gap}ms`);
  }
  console.log('PASS  410/470/471/474 页面错误 → 同 UA 重取一次成功');
});

test('④c 页面连续命中锁定码 ⇒ CONTENT_LOCKED（重取次数有上限）', async () => {
  const { hg, calls } = makeHost({ handler: () => ({ status: 410, data: '' }) });
  await assert.rejects(
    () => plugin(hg).media.resolvePlayback({ mediaId: VKEY }, ctx),
    isPluginError('CONTENT_LOCKED'),
  );
  assert.equal(calls.length, 7, '首次 + 最多 6 次重取，不能无限打上游');

  const hg2 = makeHost().hg;
  const table = {
    410: 'CONTENT_LOCKED',
    470: 'CONTENT_LOCKED',
    471: 'CONTENT_LOCKED',
    474: 'CONTENT_LOCKED',
    401: 'AUTH_REQUIRED',
    403: 'AUTH_REQUIRED',
    404: 'NOT_FOUND',
    412: 'RATE_LIMITED',
    429: 'RATE_LIMITED',
    500: 'UPSTREAM_ERROR',
  };
  for (const [status, code] of Object.entries(table)) {
    const error = module_.statusToError(hg2, Number(status));
    assert.equal(error.code, code, `HTTP ${status} 应映射为 ${code}`);
    assert.ok(error instanceof hg2.PluginError);
  }
  const lockedError = module_.statusToError(hg2, 471);
  assert.match(lockedError.message, /播放地址已过期/);
  console.log('PASS  锁定码 → CONTENT_LOCKED（映射表全覆盖）· 取页上限 7');
});

test('④d 只下发坏形态（?h= 型）⇒ 重取页面，第三次撞到好形态即返回', async () => {
  let attempt = 0;
  const { hg, calls } = makeHost({
    handler: () => {
      attempt += 1;
      return { data: attempt < 3 ? viewDesktop : viewGood };
    },
  });
  const result = await plugin(hg).media.resolvePlayback({ mediaId: VKEY }, ctx);

  assert.equal(calls.length, 3, `前两次坏形态后应重取到第三次，实际取页 ${calls.length} 次`);
  assert.equal(result.streams.length, 4);
  for (const stream of result.streams) {
    assert.ok(new URL(stream.url).host.startsWith('ev-h.'), `host 应 ev-h.*：${stream.url}`);
    assert.ok(stream.url.includes('validfrom='), `应带 validfrom：${stream.url}`);
    assert.ok(!/[?&]h=/.test(stream.url), `坏形态地址不得返回：${stream.url}`);
  }
  // 形态与 UA 无关：重取全程沿用桌面 UA。
  for (const call of calls) assert.match(call.headers['User-Agent'], /Macintosh/);
  console.log('PASS  坏形态 ×2 → 重取 → 第三页好形态（3 次取页）');
});

test('④e 连续只下发坏形态 ⇒ CONTENT_LOCKED，绝不把坏地址当 streams 返回', async () => {
  const { hg, calls } = makeHost({ handler: () => ({ data: viewDesktop }) });
  await assert.rejects(
    () => plugin(hg).media.resolvePlayback({ mediaId: VKEY }, ctx),
    error => {
      assert.equal(error.code, 'CONTENT_LOCKED');
      assert.match(error.message, /不可用的播放变体/);
      return true;
    },
  );
  assert.equal(calls.length, 7, '首次 + 最多 6 次重取后就该报错');
  console.log('PASS  只有坏形态 → CONTENT_LOCKED（坏地址不外泄）');
});

test('⑤ 播放页始终没有 HLS（半页/改版）⇒ 先重取，耗尽后才 UPSTREAM_CHANGED', async () => {
  // 404 页没有 flashvars，最贴近「上游改版后播放页没有 mediaDefinitions」；
  // 但单次「没 flashvars」也可能只是半页/风控页，必须先走重取预算，不能一次就判死刑。
  const { hg, calls } = makeHost({ handler: () => ({ data: notFound }) });
  await assert.rejects(
    () => plugin(hg).media.resolvePlayback({ mediaId: VKEY }, ctx),
    error => {
      assert.equal(error.code, 'UPSTREAM_CHANGED');
      assert.match(error.message, /尝试 7 次/);
      assert.ok(error.detail && error.detail.attempts === 7);
      return true;
    },
  );
  assert.equal(calls.length, 7, '首次 + 最多 6 次重取；重取耗尽才报结构变更');
  console.log('PASS  无 HLS → 重取耗尽 → UPSTREAM_CHANGED（带尝试次数）');
});

test('⑦ 首次返回空 body（bytes=0）⇒ 第二次返回好形态即成功（只取 2 次页）', async () => {
  // 上游实测会间歇给 bytes=0；旧逻辑把它当 UPSTREAM_CHANGED 当场上抛，用户直接看不到地址。
  let attempt = 0;
  const { hg, calls } = makeHost({
    handler: req => {
      if (!req.url.includes('view_video.php')) return undefined;
      attempt += 1;
      return attempt === 1 ? { status: 200, data: '' } : { data: viewGood };
    },
  });
  const result = await plugin(hg).media.resolvePlayback({ mediaId: VKEY }, ctx);

  assert.equal(calls.length, 2, `空 body 后应重取且只取 2 次页，实际 ${calls.length}`);
  assert.equal(result.streams.length, 4);
  for (const stream of result.streams) {
    assert.ok(new URL(stream.url).host.startsWith('ev-h.'), `应拿到好形态：${stream.url}`);
  }
  const gap = calls[1].startedAt - calls[0].finishedAt;
  assert.ok(gap >= 550, `重取间隔应 ≥600ms，实际 ${gap}ms`);
  console.log('PASS  空 body ×1 → 重取 → 好形态（2 次取页，不再当成结构变更）');
});

test('⑧ 连续空 body ×7 ⇒ UPSTREAM_CHANGED，并且消息/detail 带次数、状态码、字节数', async () => {
  const { hg, calls } = makeHost({ handler: () => ({ status: 200, data: '' }) });
  await assert.rejects(
    () => plugin(hg).media.resolvePlayback({ mediaId: VKEY }, ctx),
    error => {
      assert.equal(error.code, 'UPSTREAM_CHANGED');
      assert.match(error.message, /尝试 7 次/);
      assert.match(error.message, /HTTP 200/);
      assert.match(error.message, /0 字节/);
      assert.ok(error.detail, '必须带 detail 诊断信息');
      assert.equal(error.detail.attempts, 7);
      assert.equal(error.detail.lastStatus, 200);
      assert.equal(error.detail.lastBytes, 0);
      assert.equal(error.detail.sawBadVariant, false);
      return true;
    },
  );
  assert.equal(calls.length, 7, '空 body 也计入同一份 6 次重取预算');
  console.log('PASS  连续空 body ×7 → UPSTREAM_CHANGED（次数/状态/字节数齐全）');
});

test('⑨ 坏变体 ×2 + 空 body ×1 + 好形态 ⇒ 成功（两类失败共用同一份重取预算）', async () => {
  let attempt = 0;
  const { hg, calls } = makeHost({
    handler: () => {
      attempt += 1;
      if (attempt === 1 || attempt === 2) return { data: viewDesktop }; // 坏形态
      if (attempt === 3) return { status: 200, data: '' }; // 瞬时空 body
      return { data: viewGood };
    },
  });
  const result = await plugin(hg).media.resolvePlayback({ mediaId: VKEY }, ctx);

  assert.equal(calls.length, 4, `应第 4 次取页成功，实际 ${calls.length}`);
  assert.equal(result.streams.length, 4);
  for (const stream of result.streams) {
    assert.ok(new URL(stream.url).host.startsWith('ev-h.'), `host 应 ev-h.*：${stream.url}`);
    assert.ok(!/[?&]h=/.test(stream.url), `坏形态地址不得返回：${stream.url}`);
  }
  console.log('PASS  坏变体 ×2 + 空 body ×1 → 第 4 页好形态（预算共享）');
});

test('⑩ 空 body + 坏变体混合且耗尽 ⇒ CONTENT_LOCKED 优先（见过坏变体就不再报结构变更）', async () => {
  let attempt = 0;
  const { hg } = makeHost({
    handler: () => {
      attempt += 1;
      return attempt === 1 ? { data: viewDesktop } : { status: 200, data: '' };
    },
  });
  await assert.rejects(
    () => plugin(hg).media.resolvePlayback({ mediaId: VKEY }, ctx),
    error => {
      assert.equal(error.code, 'CONTENT_LOCKED');
      assert.match(error.message, /不可用的播放变体/);
      return true;
    },
  );
  console.log('PASS  坏变体 + 空 body 耗尽 → CONTENT_LOCKED');
});

test('⑥ 封面 http→https 升级（列表与详情）', async () => {
  const httpList = page1.replace(/https:\\?\/\\?\/pix-fl/g, m => m.replace('https', 'http'));
  const host = makeHost({ handler: req => ({ data: req.url.includes('/embed/') ? embed : httpList }) });
  const section = (await plugin(host.hg).home.getSections({}, ctx)).items[0];
  assert.ok(section.items[0].cover.startsWith('https://'), '列表封面必须升级为 https');
  assert.ok(!section.items[0].cover.startsWith('http://'));

  const httpEmbed = embed.replace(/"image_url":"https:/, '"image_url":"http:');
  const detail = await plugin(makeHost({ handler: () => ({ data: httpEmbed }) }).hg)
    .media.getDetail({ id: VKEY }, ctx);
  assert.ok(detail.cover.startsWith('https://'), '详情封面必须升级为 https');
  console.log('PASS  http→https 封面升级');
});

test('控制类错误原样上抛（CANCELLED / TIMEOUT，不换形态重试）', async () => {
  for (const code of ['CANCELLED', 'TIMEOUT']) {
    for (const capability of ['home', 'media']) {
      const { hg, calls } = makeHost({
        handler: () => ({ throw: new (makeHost().hg.PluginError)(code, code) }),
      });
      const api = plugin(hg);
      const run = capability === 'home'
        ? () => api.home.getSections({}, ctx)
        : () => api.media.resolvePlayback({ mediaId: VKEY }, ctx);
      await assert.rejects(run, isPluginError(code));
      assert.equal(calls.length, 1, `${code} 不得触发第二形态`);
    }
  }
  console.log('PASS  CANCELLED / TIMEOUT 原样上抛');
});

test('非法入参：未知分区 / 坏游标 / 坏 vkey 均零请求', async () => {
  const { hg, calls } = makeHost();
  const api = plugin(hg);
  await assert.rejects(() => api.home.listSection({ sectionId: 'nope' }, ctx), isPluginError('NOT_FOUND'));
  await assert.rejects(
    () => api.home.listSection({ sectionId: 'asian', cursor: 'not-json' }, ctx),
    isPluginError('INVALID_ARGUMENT'),
  );
  for (const id of ['', 'abc', '../../etc/passwd', 'x'.repeat(3)]) {
    await assert.rejects(() => api.media.getDetail({ id }, ctx), isPluginError('INVALID_ARGUMENT'));
    await assert.rejects(
      () => api.media.resolvePlayback({ mediaId: id }, ctx),
      isPluginError('INVALID_ARGUMENT'),
    );
  }
  assert.equal(calls.length, 0);
  console.log('PASS  非法入参 → INVALID_ARGUMENT / NOT_FOUND 且零请求');
});

test('详情 404 → NOT_FOUND；429 → RATE_LIMITED', async () => {
  await assert.rejects(
    () => plugin(makeHost({ handler: () => ({ status: 404, data: notFound }) }).hg)
      .media.getDetail({ id: VKEY }, ctx),
    isPluginError('NOT_FOUND'),
  );
  await assert.rejects(
    () => plugin(makeHost({ handler: () => ({ status: 429, data: '' }) }).hg)
      .media.getDetail({ id: VKEY }, ctx),
    isPluginError('RATE_LIMITED'),
  );
  console.log('PASS  详情错误码映射');
});

/* ───────── stats（规范 §5.15，v1.3 可选能力） ───────── */

const STATS_URL = 'pornhub.com/webmasters/search';
const isoDay = daysAgo => {
  const d = new Date(Date.now() - daysAgo * 86400000);
  const p = n => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:00`;
};
const webmastersBody = videos => JSON.stringify({ videos });

test('stats.get：按 publish_date 数最近 24h，items 恒 null（不编总量）', async () => {
  const videos = [
    { video_id: 'a', publish_date: isoDay(0.1) },
    { video_id: 'b', publish_date: isoDay(0.3) },
    { video_id: 'c', publish_date: isoDay(3) },
    { video_id: 'd', publish_date: isoDay(9) },
  ];
  const host = makeHost({
    handler: req => (req.url.includes(STATS_URL) ? { data: webmastersBody(videos) } : undefined),
  });
  const result = await module_.default(host.hg).stats.get({}, ctx);

  for (const key of ['asOf', 'items', 'episodes', 'dailyNew', 'confidence']) {
    assert.ok(key in result, `stats 缺键 ${key}`);
  }
  assert.equal(result.items, null, '总量上游不提供，必须 null（禁止编「约 N 部」）');
  assert.equal(result.episodes, null);
  assert.equal(result.dailyNew, 2, '24h 内 2 条');
  assert.deepEqual(result.confidence, { dailyNew: 'exact' }, '第一页就见到 24h 外的条目 ⇒ exact');
  assert.match(result.asOf, /(Z|[+-]\d{2}:\d{2})$/);
  assert.equal(host.calls.filter(c => c.url.includes(STATS_URL)).length, 1, '一页即收尾');
  console.log('PASS  stats 日更（publish_date 过滤，items null）');
});

test('stats.get：整页都在 24h 内 ⇒ 继续翻页，翻满 3 页标 estimate', async () => {
  const videos = Array.from({ length: 30 }, (_, i) => ({ video_id: `v${i}`, publish_date: isoDay(0.01) }));
  const host = makeHost({
    handler: req => (req.url.includes(STATS_URL) ? { data: webmastersBody(videos) } : undefined),
  });
  const result = await module_.default(host.hg).stats.get({}, ctx);
  assert.equal(result.dailyNew, 90, '3 页 × 30 条');
  assert.equal(result.confidence.dailyNew, 'estimate', '翻满上限仍未见到旧条目 ⇒ estimate');
  assert.equal(host.calls.filter(c => c.url.includes(STATS_URL)).length, 3);
  console.log('PASS  stats 翻页上限与 estimate');
});

test('stats.get：统计接口非 JSON → UPSTREAM_CHANGED', async () => {
  const host = makeHost({ handler: req => (req.url.includes(STATS_URL) ? { data: '<html>blocked</html>' } : undefined) });
  await assert.rejects(() => module_.default(host.hg).stats.get({}, ctx), isPluginError('UPSTREAM_CHANGED'));
  console.log('PASS  stats 非 JSON 映射');
});
