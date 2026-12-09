/**
 * plugins/91porna.vod.js 的本地模拟验证（node --test，离线、不联网）。
 *
 * mock 宿主按 PPP §5.3 的 hg.http.fetch 形状构造，响应体取自 fixtures/91porna/ 下的
 * 真实页面裁剪快照（list-ai.html / list-short.html / episode-ai.html / embed-short.html /
 * search-ai.html / notfound-404.html）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const source = await readFile(new URL('plugins/91porna.vod.js', root), 'utf8');
const module_ = await import(`data:text/javascript;base64,${Buffer.from(source, 'utf8').toString('base64')}`);

const read = name => readFile(new URL(`fixtures/91porna/${name}`, root), 'utf8');
const listAi = await read('list-ai.html');
const listShort = await read('list-short.html');
const episodeAi = await read('episode-ai.html');
const embedShort = await read('embed-short.html');
const searchAi = await read('search-ai.html');
const notFound = await read('notfound-404.html');

const ctx = { requestId: 'sim', deadline: null, signal: new AbortController().signal };

const AI_ID = 'ai:3124';
const MS_ID = 'ms:39855';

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

/** 默认路由：91porna 的真实 URL 形态 → 对应 fixture。 */
function defaultRoute(url) {
  if (url.includes('/ai/search/')) return searchAi;
  if (/\/ai\/\d+\/episode-\d+/.test(url)) return episodeAi;
  if (/\/melonshort\/embed\/\d+/.test(url)) return embedShort;
  if (url.includes('/melonshort/')) return listShort;
  return listAi;
}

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
          const data = entry.data === undefined ? defaultRoute(req.url) : entry.data;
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

test('meta 与工厂：mature 源，home / catalog / search / media 四能力，无 feed / comments', () => {
  assert.equal(module_.meta.id, '91porna.vod');
  assert.equal(module_.meta.name, '91porna');
  assert.equal(module_.meta.version, '1.0.0');
  assert.equal(module_.meta.protocol, 1);
  assert.equal(module_.meta.kind, 'source');
  assert.equal(module_.meta.mature, true);
  assert.equal(module_.meta.defaultHeaders.Referer, 'https://91porna.com/');
  assert.match(module_.meta.defaultHeaders['User-Agent'], /Mozilla\/5\.0/);

  const exported = plugin();
  for (const name of ['home', 'catalog', 'search', 'media']) {
    assert.ok(exported[name] && typeof exported[name] === 'object', `缺少能力 ${name}`);
  }
  assert.equal(typeof exported.home.getSections, 'function');
  assert.equal(typeof exported.home.listSection, 'function');
  assert.equal(typeof exported.catalog.getCategories, 'function');
  assert.equal(typeof exported.catalog.list, 'function');
  assert.equal(typeof exported.search.search, 'function');
  assert.equal(typeof exported.media.getDetail, 'function');
  assert.equal(typeof exported.media.resolvePlayback, 'function');
  assert.equal(exported.feed, undefined, '不实现 feed');
  assert.equal(exported.comments, undefined, '不实现 comments');
  assert.equal(exported.endpoints, undefined, '不实现 endpoints');
  console.log('PASS  meta 与工厂能力面');
});

test('① home：两区（ai / short）各 20 条，串行拉取、间隔 ≥150ms、retry:0', async () => {
  const { hg, calls } = makeHost();
  const home = await plugin(hg).home.getSections({}, ctx);

  assert.equal(home.next, null);
  assert.equal(home.items.length, 2, '固定两个分区');
  const [ai, short] = home.items;

  assert.equal(ai.id, 'ai');
  assert.equal(ai.title, 'AI短剧');
  assert.equal(ai.layout, 'row');
  assert.equal(ai.more, true);
  assert.equal(ai.items.length, 20);
  for (const item of ai.items) {
    assert.match(item.id, /^ai:\d+$/, '短剧 id 必须是 ai: 前缀');
    assert.equal(item.type, 'video');
    assert.ok(item.title.length > 0);
    assert.ok(item.cover.startsWith('https://'), '封面必须 https');
  }

  assert.equal(short.id, 'short');
  assert.equal(short.title, '短视频');
  assert.equal(short.items.length, 20);
  for (const item of short.items) {
    assert.match(item.id, /^ms:\d+$/, '短视频 id 必须是 ms: 前缀');
    assert.ok(item.durationSec > 0, `条目 ${item.id} 缺少时长`);
  }

  assert.equal(calls.length, 2, '两区各一次请求');
  assert.match(calls[0].url, /^https:\/\/91porna\.com\/ai$/);
  assert.match(calls[1].url, /^https:\/\/91porna\.com\/melonshort\/$/);
  for (const req of calls) {
    assert.equal(req.responseType, 'text');
    assert.equal(req.retry, 0, '列表页不重试');
    assert.ok(req.maxBytes >= 1024 * 1024, `maxBytes 应 ≥1MB，实际 ${req.maxBytes}`);
    assert.ok(req.timeoutMs >= 15000, `timeoutMs 应 ≥15000，实际 ${req.timeoutMs}`);
    assert.equal(req.signal, ctx.signal);
  }
  const gap = calls[1].startedAt - calls[0].finishedAt;
  assert.ok(gap >= 145, `两区请求间隔应 ≥150ms，实际 ${gap}ms`);

  // 页头装饰元素（整页 120 次 drama-card 字样）不得混入条目。
  assert.equal(new Set(ai.items.map(item => item.id)).size, ai.items.length);
  assert.equal(new Set(short.items.map(item => item.id)).size, short.items.length);
  console.log(`PASS  两区各 20 条 · 串行间隔 ${gap}ms · 无重复条目`);
});

test('② listSection：游标推进、末页 404 / 结构变化、非法入参', async () => {
  const { hg, calls } = makeHost();
  const page2 = await plugin(hg).home.listSection({ sectionId: 'ai', cursor: '{"page":2}' }, ctx);
  assert.equal(page2.sectionId, 'ai');
  assert.equal(page2.items.length, 20);
  assert.deepEqual(JSON.parse(page2.next), { page: 3 });
  assert.match(calls[0].url, /^https:\/\/91porna\.com\/ai\/page\/2$/);

  const short2 = await makeHost();
  const shortPage2 = await plugin(short2.hg).home.listSection(
    { sectionId: 'short', cursor: '{"page":2}' },
    ctx,
  );
  assert.match(short2.calls[0].url, /^https:\/\/91porna\.com\/melonshort\/2$/);
  assert.deepEqual(JSON.parse(shortPage2.next), { page: 3 });

  // 404 ⇒ 正常末页（next:null，不是错误）
  const end = await plugin(makeHost({ handler: () => ({ status: 404, data: notFound }) }).hg)
    .home.listSection({ sectionId: 'ai', cursor: '{"page":83}' }, ctx);
  assert.equal(end.items.length, 0);
  assert.equal(end.next, null);

  // 200 但页面里没有卡片 ⇒ UPSTREAM_CHANGED（绝不返回空列表）
  await assert.rejects(
    () => plugin(makeHost({ handler: () => ({ data: '<html><body><p>改版了</p></body></html>' }) }).hg)
      .home.listSection({ sectionId: 'ai' }, ctx),
    isPluginError('UPSTREAM_CHANGED'),
  );

  const zero = makeHost();
  await assert.rejects(
    () => plugin(zero.hg).home.listSection({ sectionId: 'nope' }, ctx),
    isPluginError('NOT_FOUND'),
  );
  await assert.rejects(
    () => plugin(zero.hg).home.listSection({ sectionId: 'ai', cursor: 'not-json' }, ctx),
    isPluginError('INVALID_ARGUMENT'),
  );
  await assert.rejects(
    () => plugin(zero.hg).home.listSection({ sectionId: 'ai', cursor: '{"page":0}' }, ctx),
    isPluginError('INVALID_ARGUMENT'),
  );
  assert.equal(zero.calls.length, 0, '非法入参零请求');
  console.log('PASS  游标 {"page":N} · 404 收尾 · 改版 ⇒ UPSTREAM_CHANGED');
});

test('③ 列表缓存：同页命中零请求、TTL ≤600s、只存条目（无 m3u8）', async () => {
  const { hg, calls } = makeHost();
  const api = plugin(hg);
  const first = await api.home.getSections({}, ctx);
  assert.equal(calls.length, 2);
  const second = await api.home.getSections({}, ctx);
  assert.equal(calls.length, 2, '第二次应全部命中缓存');
  assert.deepEqual(second.items[0].items.map(i => i.id), first.items[0].items.map(i => i.id));
  assert.deepEqual(second.items[1].items.map(i => i.id), first.items[1].items.map(i => i.id));

  assert.ok(hg.storage._map.size >= 2);
  for (const [key, entry] of hg.storage._map) {
    assert.match(key, /^91porna:list:v1:(ai|short):\d+$/);
    assert.ok(Array.isArray(entry.value));
    const ttlLeft = entry.expiresAt - Date.now();
    assert.ok(ttlLeft > 0 && ttlLeft <= 600 * 1000, `TTL 应 ≤600s，实际 ${ttlLeft}ms`);
    assert.ok(!JSON.stringify(entry.value).includes('m3u8'), '缓存不得出现播放地址');
  }
  console.log(`PASS  缓存 ${hg.storage._map.size} 页 · 命中零请求 · 无播放地址`);
});

test('④ catalog.getCategories：同步返回裸数组、子类与排序齐备', async () => {
  const { hg, calls } = makeHost();
  const categories = plugin(hg).catalog.getCategories();

  assert.ok(Array.isArray(categories), '必须同步返回裸数组（不包 {items}）');
  assert.ok(categories.length >= 8, `分类数应 ≥8，实际 ${categories.length}`);
  assert.equal(calls.length, 0, '分类是静态的，零请求');
  const byId = new Map(categories.map(category => [category.id, category]));
  for (const id of ['ai', 'ai/chengren-duanju', 'ai/chengren-manju', 'ai/ai-mogai', 'ms', 'ms/amateur']) {
    assert.ok(byId.has(id), `缺少分类 ${id}`);
  }
  for (const category of categories) {
    assert.ok(category.label.length > 0);
    assert.deepEqual(category.sorts.map(sort => sort.id), ['new', 'hot'], '排序词表必须对齐客户端 new/hot');
  }
  console.log(`PASS  ${categories.length} 个分类 · 每项 sorts=new/hot`);
});

test('④b catalog.list：分类路由、未知分类 NOT_FOUND', async () => {
  const cases = [
    [{ categoryId: 'ai', sort: 'hot' }, /^https:\/\/91porna\.com\/ai\?sort=hot$/],
    [{ categoryId: 'ai', cursor: '{"page":2}' }, /^https:\/\/91porna\.com\/ai\/page\/2$/],
    [{ categoryId: 'ai/chengren-manju' }, /^https:\/\/91porna\.com\/ai\/chengren-manju$/],
    [{ categoryId: 'ms/amateur' }, /^https:\/\/91porna\.com\/melonshort\/amateur\/$/],
    [{ categoryId: 'ms/fancha', cursor: '{"page":3}' }, /^https:\/\/91porna\.com\/melonshort\/fancha\/3$/],
  ];
  for (const [params, pattern] of cases) {
    const { hg, calls } = makeHost();
    const page = await plugin(hg).catalog.list(params, ctx);
    assert.match(calls[0].url, pattern);
    assert.equal(page.categoryId, params.categoryId);
    assert.equal(page.items.length, 20);
    assert.ok(page.next, '非末页必须给游标');
  }

  // 分类是内容寻址，未知值仍必须 NOT_FOUND（且零请求）。
  const zero = makeHost();
  await assert.rejects(
    () => plugin(zero.hg).catalog.list({ categoryId: 'nope' }, ctx),
    error => {
      assert.equal(error.code, 'NOT_FOUND');
      assert.match(error.message, /nope/, '未知分类的报错必须带上原 id');
      return true;
    },
  );
  assert.equal(zero.calls.length, 0);
  console.log('PASS  catalog.list 路由 · 未知分类 NOT_FOUND 零请求');
});

/**
 * 契约回归：客户端排序词表是 new / hot / name，历史上源端只认 newest、遇到 'new'/'name' 直接
 * INVALID_ARGUMENT 击杀整页（4ms 本地校验，整页挂掉）。排序是 UI 偏好，必须宽容回退。
 */
test('④d catalog.list：排序词表宽容（new/newest/hot/name/garbage/缺失 均不抛错）', async () => {
  // new 系列与未知值一律回退 /ai；hot 系列走 /ai?sort=hot。
  const sortCases = [
    ['new', 'new', /^https:\/\/91porna\.com\/ai$/],
    ['newest', 'new', /^https:\/\/91porna\.com\/ai$/],
    ['latest', 'new', /^https:\/\/91porna\.com\/ai$/],
    ['name', 'new', /^https:\/\/91porna\.com\/ai$/],
    ['garbage', 'new', /^https:\/\/91porna\.com\/ai$/],
    [null, 'new', /^https:\/\/91porna\.com\/ai$/],
    ['', 'new', /^https:\/\/91porna\.com\/ai$/],
    ['hot', 'hot', /^https:\/\/91porna\.com\/ai\?sort=hot$/],
    ['popular', 'hot', /^https:\/\/91porna\.com\/ai\?sort=hot$/],
  ];
  for (const [input, expected, pattern] of sortCases) {
    const { hg, calls } = makeHost();
    const page = await plugin(hg).catalog.list({ categoryId: 'ai', sort: input }, ctx);
    assert.match(calls[0].url, pattern, `sort=${JSON.stringify(input)} 路由不对`);
    assert.equal(page.sort, expected, `sort=${JSON.stringify(input)} 应归一为 ${expected}`);
    assert.equal(page.items.length, 20);
  }
  // 缺失 sort 也要按 new 出页。
  const missing = makeHost();
  const missingPage = await plugin(missing.hg).catalog.list({ categoryId: 'ai' }, ctx);
  assert.match(missing.calls[0].url, /^https:\/\/91porna\.com\/ai$/);
  assert.equal(missingPage.sort, 'new');

  // 子类上同样宽容（不必对每个分类重复，但主路径 + 一个子类各验一次）。
  const sub = makeHost();
  const subPage = await plugin(sub.hg).catalog.list({ categoryId: 'ms/fancha', sort: 'name' }, ctx);
  assert.match(sub.calls[0].url, /^https:\/\/91porna\.com\/melonshort\/fancha\/$/);
  assert.equal(subPage.sort, 'new');
  console.log('PASS  排序词表 new/newest/latest/name/garbage/缺失/hot/popular 全宽容，无 INVALID_ARGUMENT');
});

/**
 * App 分类页首屏就是 `rt.catalog({ peerId })`（不带 categoryId），runtime 会把缺省值补成
 * 'all'；这里把三条真实调用路径都覆盖：缺省 / 'all' / ''，一律等同短剧主列表 'ai'。
 */
test('④c catalog.list：缺省 / all / 空 categoryId 等同 ai（App 首屏路径）', async () => {
  const cases = [
    [{}, /^https:\/\/91porna\.com\/ai$/],
    [{ categoryId: null }, /^https:\/\/91porna\.com\/ai$/],
    [{ categoryId: 'all' }, /^https:\/\/91porna\.com\/ai$/],
    [{ categoryId: '' }, /^https:\/\/91porna\.com\/ai$/],
    [{ categoryId: '  ' }, /^https:\/\/91porna\.com\/ai$/],
    [{ categoryId: 'all', sort: 'hot' }, /^https:\/\/91porna\.com\/ai\?sort=hot$/],
    [{ categoryId: 'all', cursor: '{"page":2}' }, /^https:\/\/91porna\.com\/ai\/page\/2$/],
  ];
  for (const [params, pattern] of cases) {
    const { hg, calls } = makeHost();
    const page = await plugin(hg).catalog.list(params, ctx);
    assert.match(calls[0].url, pattern, `params=${JSON.stringify(params)}`);
    assert.equal(page.categoryId, 'ai', '缺省分类归一成 ai');
    assert.equal(page.items.length, 20);
    assert.ok(page.items.every(item => item.id.startsWith('ai:')), '缺省分类必须是短剧');
    assert.ok(page.next, '非末页必须给游标');
  }

  // 缺省分支不得把 'all' 塞进 categories（App 按 categories 渲染 tab，多一项就是重复 tab）。
  const ids = plugin(makeHost().hg).catalog.getCategories().map(category => category.id);
  assert.ok(!ids.includes('all'), `categories 不该含 all：${ids.join(',')}`);
  console.log(`PASS  缺省/all/'' ⇒ ai · categories 仍 ${ids.length} 项且无 all`);
});

test('⑤ search：单页 20 条、next 恒 null；空结果与改版区分', async () => {
  const { hg, calls } = makeHost();
  const result = await plugin(hg).search.search({ query: '妹' }, ctx);
  assert.match(calls[0].url, /^https:\/\/91porna\.com\/ai\/search\/%E5%A6%B9$/);
  assert.equal(result.next, null, '搜索无分页');
  assert.equal(result.items.length, 20);
  for (const item of result.items) assert.match(item.id, /^ai:\d+$/);

  // 关键词带空格 / 中文以外的字符必须正确编码
  const enc = makeHost();
  await plugin(enc.hg).search.search({ query: 'a b&c' }, ctx);
  assert.match(enc.calls[0].url, /^https:\/\/91porna\.com\/ai\/search\/a%20b%26c$/);

  // 上游明说「共找到 0 个」⇒ 真空结果，正常返回空列表
  const emptyHtml = '<html><body><section class="ai-search-head"><h1>搜索“zzz”</h1>' +
    '<p>共找到 0 个与「zzz」相关的结果</p></section></body></html>';
  const empty = await plugin(makeHost({ handler: () => ({ data: emptyHtml }) }).hg)
    .search.search({ query: 'zzz' }, ctx);
  assert.deepEqual(empty, { items: [], next: null });

  // 连「共找到」都没有 ⇒ 页面结构变了
  await assert.rejects(
    () => plugin(makeHost({ handler: () => ({ data: '<html><body>空的</body></html>' }) }).hg)
      .search.search({ query: 'zzz' }, ctx),
    isPluginError('UPSTREAM_CHANGED'),
  );

  const zero = makeHost();
  await assert.rejects(() => plugin(zero.hg).search.search({}, ctx), isPluginError('INVALID_ARGUMENT'));
  await assert.rejects(
    () => plugin(zero.hg).search.search({ query: '   ' }, ctx),
    isPluginError('INVALID_ARGUMENT'),
  );
  assert.equal(zero.calls.length, 0);
  console.log('PASS  搜索单页 · 空结果 / 改版可区分');
});

test('⑥ detail：短剧（ai:）取 episode-1 拿齐选集；短视频（ms:）取 embed', async () => {
  const ai = makeHost();
  const detail = await plugin(ai.hg).media.getDetail({ id: AI_ID }, ctx);
  assert.match(ai.calls[0].url, /^https:\/\/91porna\.com\/ai\/3124\/episode-1$/);
  assert.equal(detail.id, AI_ID);
  assert.equal(detail.title, '操完女友又操她闺蜜');
  assert.equal(detail.type, 'video');
  assert.equal(detail.episodeCount, 3);
  assert.equal(detail.totalEpisodes, 3);
  assert.ok(detail.cover.startsWith('https://'));
  assert.equal(detail.playlists.length, 1);
  const playlist = detail.playlists[0];
  assert.equal(playlist.id, 'main');
  assert.equal(playlist.kind, 'main');
  assert.equal(playlist.label, '正片');
  assert.deepEqual(playlist.episodes, [
    { id: '1', index: 1, label: '第一集' },
    { id: '2', index: 2, label: '第二集' },
    { id: '3', index: 3, label: '第三集' },
  ]);

  const ms = makeHost();
  const shortDetail = await plugin(ms.hg).media.getDetail({ id: MS_ID }, ctx);
  assert.match(ms.calls[0].url, /^https:\/\/91porna\.com\/melonshort\/embed\/39855$/);
  assert.equal(shortDetail.id, MS_ID);
  assert.equal(shortDetail.title, '紧致的小模特', '标题要剥掉「- 91短视频」后缀');
  assert.ok(shortDetail.cover.startsWith('https://'));
  assert.equal(shortDetail.episodeCount, 1);
  assert.equal(shortDetail.totalEpisodes, 1);
  assert.deepEqual(shortDetail.playlists[0].episodes, [{ id: '1', index: 1, label: '正片' }]);
  console.log('PASS  短剧 3 集选集 · 短视频单集');
});

test('⑥b detail：页面缺 boot / 缺 bootstrap ⇒ UPSTREAM_CHANGED；id 形状不符 ⇒ INVALID_ARGUMENT', async () => {
  for (const html of ['<html><body>no boot</body></html>', notFound]) {
    await assert.rejects(
      () => plugin(makeHost({ handler: () => ({ data: html }) }).hg).media.getDetail({ id: AI_ID }, ctx),
      isPluginError('UPSTREAM_CHANGED'),
    );
    await assert.rejects(
      () => plugin(makeHost({ handler: () => ({ data: html }) }).hg).media.getDetail({ id: MS_ID }, ctx),
      isPluginError('UPSTREAM_CHANGED'),
    );
  }

  const zero = makeHost();
  for (const id of ['', '3124', 'ai:', 'ai:abc', 'xx:1', '../ai/3124', 'ai:1/2']) {
    await assert.rejects(
      () => plugin(zero.hg).media.getDetail({ id }, ctx),
      isPluginError('INVALID_ARGUMENT'),
      `id=${JSON.stringify(id)} 应被拒`,
    );
  }
  assert.equal(zero.calls.length, 0, '坏 id 零请求');
  console.log('PASS  缺 boot ⇒ UPSTREAM_CHANGED · 坏 id 零请求');
});

test('⑦ playback：短剧单集 HLS（带 auth_key + x-cdn-auth 头）', async () => {
  const { hg, calls } = makeHost();
  const result = await plugin(hg).media.resolvePlayback({ mediaId: AI_ID, episodeId: '2' }, ctx);
  assert.match(calls[0].url, /^https:\/\/91porna\.com\/ai\/3124\/episode-2$/);
  assert.equal(result.streams.length, 1, '单流');
  const stream = result.streams[0];
  assert.equal(stream.kind, 'media');
  assert.equal(stream.format, 'hls');
  assert.equal(stream.codec, 'h264');
  assert.equal(stream.label, '原始');
  assert.match(stream.url, /^https:\/\/.+\.m3u8\?/);
  assert.ok(stream.url.includes('auth_key='), '播放地址必须带 auth_key');
  assert.equal(stream.headers['x-cdn-auth'], '4aae16c3b20ec822f87518504478bb35');
  assert.equal(hg.storage._map.size, 0, '播放地址绝不许进缓存');

  // 缺省 episodeId 走第 1 集
  const first = await plugin(makeHost().hg).media.resolvePlayback({ mediaId: AI_ID }, ctx);
  assert.ok(first.streams[0].url.includes('auth_key='));

  // 不存在的集 ⇒ NOT_FOUND；坏 episodeId ⇒ INVALID_ARGUMENT
  await assert.rejects(
    () => plugin(makeHost().hg).media.resolvePlayback({ mediaId: AI_ID, episodeId: '99' }, ctx),
    isPluginError('NOT_FOUND'),
  );
  await assert.rejects(
    () => plugin(makeHost().hg).media.resolvePlayback({ mediaId: AI_ID, episodeId: 'abc' }, ctx),
    isPluginError('INVALID_ARGUMENT'),
  );
  console.log('PASS  短剧单流 HLS · auth_key 就位 · 零缓存');
});

test('⑦b playback：短视频单流 HLS，url 必须含 auth_key；无签名地址 ⇒ UPSTREAM_CHANGED', async () => {
  const { hg, calls } = makeHost();
  const result = await plugin(hg).media.resolvePlayback({ mediaId: MS_ID }, ctx);
  assert.match(calls[0].url, /^https:\/\/91porna\.com\/melonshort\/embed\/39855$/);
  assert.equal(result.streams.length, 1);
  assert.ok(result.streams[0].url.includes('auth_key='));
  assert.match(result.streams[0].url, /\.m3u8\?/);
  assert.equal(result.streams[0].format, 'hls');
  assert.equal(hg.storage._map.size, 0);

  // 剥掉 auth_key 的 embed：必须报错，绝不交出无签名地址（实测 403）
  const unsigned = embedShort.replace(/auth_key=[^"&]+&?/g, '');
  await assert.rejects(
    () => plugin(makeHost({ handler: () => ({ data: unsigned }) }).hg)
      .media.resolvePlayback({ mediaId: MS_ID }, ctx),
    isPluginError('UPSTREAM_CHANGED'),
  );
  console.log('PASS  短视频单流 HLS · 无签名地址被拦');
});

test('⑧ 错误映射：404/401/403/412/429/5xx 与页面缺失', async () => {
  const table = {
    401: 'AUTH_REQUIRED',
    403: 'AUTH_REQUIRED',
    404: 'NOT_FOUND',
    412: 'RATE_LIMITED',
    429: 'RATE_LIMITED',
    500: 'UPSTREAM_ERROR',
    502: 'UPSTREAM_ERROR',
  };
  const hg2 = makeHost().hg;
  for (const [status, code] of Object.entries(table)) {
    const error = module_.statusToError(hg2, Number(status));
    assert.equal(error.code, code, `HTTP ${status} 应映射为 ${code}`);
    assert.ok(error instanceof hg2.PluginError);
  }
  for (const status of [403, 404, 429, 500]) {
    await assert.rejects(
      () => plugin(makeHost({ handler: () => ({ status, data: '' }) }).hg).media.getDetail({ id: AI_ID }, ctx),
      isPluginError(table[status]),
    );
  }
  console.log('PASS  HTTP 状态映射表全覆盖');
});

test('⑨ 控制类错误原样上抛（CANCELLED / TIMEOUT），不重试', async () => {
  for (const code of ['CANCELLED', 'TIMEOUT']) {
    const { hg, calls } = makeHost({ handler: () => ({ throw: new (makeHost().hg.PluginError)(code, code) }) });
    const api = plugin(hg);
    await assert.rejects(() => api.home.getSections({}, ctx), isPluginError(code));
    assert.equal(calls.length, 1, `${code} 不得重试`);
  }
  console.log('PASS  CANCELLED / TIMEOUT 原样上抛');
});

/* ───────── stats（规范 §5.15，v1.3 可选能力） ───────── */

test('stats.get：短剧总量读页面「共 N 部」；日更与集数恒 null', async () => {
  const host = makeHost({
    handler: req =>
      req.url === 'https://91porna.com/ai'
        ? { data: '<div class="ai-rec"><span>为你推荐</span> 共 1,680 部 </div>' }
        : undefined,
  });
  const result = await module_.default(host.hg).stats.get({}, ctx);

  for (const key of ['asOf', 'items', 'episodes', 'dailyNew', 'confidence']) {
    assert.ok(key in result, `stats 缺键 ${key}`);
  }
  assert.equal(result.items, 1680, '千分位必须被正确去掉');
  assert.equal(result.episodes, null, '上游不按集汇总');
  assert.equal(result.dailyNew, null, '卡片无日期，日更必须 null（不得填 0）');
  assert.deepEqual(result.confidence, { items: 'exact' });
  assert.equal(result.scope, 'ai');
  assert.match(result.asOf, /(Z|[+-]\d{2}:\d{2})$/);
  assert.equal(host.calls.length, 1, '单次 stats 只打 1 个上游请求');
  console.log('PASS  stats 短剧总量（exact）');
});

test('stats.get：页面没有「共 N 部」→ items 为 null（不猜）', async () => {
  const host = makeHost({
    handler: req => (req.url === 'https://91porna.com/ai' ? { data: '<div>页面改版了</div>' } : undefined),
  });
  const result = await module_.default(host.hg).stats.get({}, ctx);
  assert.equal(result.items, null);
  assert.deepEqual(result.confidence, {}, '没有非 null 数值就不要 confidence 项');
  console.log('PASS  stats 缺总量时为 null');
});
