/**
 * plugins/bilibili.vod.js 的本地模拟验证（node --test，离线、不联网）。
 *
 * mock 宿主完全按 PPP §5.3 的 hg.http.fetch 形状构造，响应体取自 fixtures/ 下的
 * 真实接口快照（view.json / playurl-mp4.json / ranking.json），不访问网络。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const source = await readFile(new URL('plugins/bilibili.vod.js', root), 'utf8');
const module_ = await import(`data:text/javascript;base64,${Buffer.from(source, 'utf8').toString('base64')}`);

const viewFixture = JSON.parse(await readFile(new URL('fixtures/bilibili/view.json', root), 'utf8'));
const playFixture = JSON.parse(await readFile(new URL('fixtures/bilibili/playurl-mp4.json', root), 'utf8'));
const rankingFixture = JSON.parse(await readFile(new URL('fixtures/bilibili/ranking.json', root), 'utf8'));

const ctx = { requestId: 'sim', deadline: null, signal: new AbortController().signal };

const BVID = viewFixture.data.bvid;
const CID = String(viewFixture.data.cid);

function defaultRoute(req) {
  const path = new URL(req.url).pathname;
  if (path === '/x/web-interface/view') return { data: viewFixture };
  if (path === '/x/player/playurl') return { data: playFixture };
  if (path === '/x/web-interface/ranking/v2') return { data: rankingFixture };
  return null;
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** 极简存储：形状与 hg.storage（HgStorageBackend）一致，带 TTL，另留 _map 供断言。 */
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

/**
 * 极简宿主：记录每次 fetch 的 req（含 startedAt / finishedAt 时间戳），
 * handler 可覆盖任意路由；state.maxInflight 记录在途请求峰值。
 */
function makeHost({ handler } = {}) {
  const calls = [];
  const state = { maxInflight: 0 };
  let inflight = 0;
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
        inflight += 1;
        if (inflight > state.maxInflight) state.maxInflight = inflight;
        calls.push(req);
        try {
          const entry = handler ? await handler(req) : undefined;
          const resolved = entry === undefined ? defaultRoute(req) : entry;
          if (!resolved) {
            throw new hg.PluginError('UPSTREAM_ERROR', `mock 未覆盖路由：${req.url}`);
          }
          const status = resolved.status ?? 200;
          return {
            ok: status >= 200 && status < 300,
            status,
            url: req.url,
            data: resolved.data,
          };
        } finally {
          inflight -= 1;
          req.finishedAt = Date.now();
        }
      },
    },
    storage: makeStorage(),
  };
  return { hg, calls, state };
}

const rankingCallsOf = calls => calls.filter(c => c.url.includes('/ranking/v2'));
const rankFail = (code, message = String(code)) => ({ data: { code, message, data: null } });

const plugin = () => module_.default(makeHost().hg);
const isPluginError = (code) => (error) => {
  assert.equal(error.code, code, `期望 ${code}，实际 ${error.code}：${error.message}`);
  assert.ok(error instanceof Error);
  return true;
};

test('meta 与工厂：返回 home / catalog / media / stats（stats 为 v1.3 可选能力）', () => {
  assert.equal(module_.meta.id, 'bilibili.vod');
  assert.equal(module_.meta.name, '哔哩哔哩');
  assert.equal(module_.meta.version, '1.0.0');
  assert.equal(module_.meta.protocol, 1);
  assert.equal(module_.meta.kind, 'source');
  assert.equal(module_.meta.mature, false);
  assert.equal(module_.meta.defaultHeaders.Referer, 'https://www.bilibili.com/');
  assert.match(module_.meta.defaultHeaders['User-Agent'], /Mozilla\/5\.0/);
  assert.match(module_.meta.description, /720P/);
  assert.match(module_.meta.description, /不提供搜索/);

  const exported = plugin();
  for (const name of ['home', 'catalog', 'media', 'stats']) {
    assert.ok(exported[name] && typeof exported[name] === 'object', `缺少能力 ${name}`);
  }
  assert.equal(typeof exported.home.getSections, 'function');
  assert.equal(typeof exported.home.listSection, 'function');
  assert.equal(typeof exported.catalog.getCategories, 'function');
  assert.equal(typeof exported.catalog.list, 'function');
  assert.equal(typeof exported.media.getDetail, 'function');
  assert.equal(typeof exported.media.resolvePlayback, 'function');
  assert.equal(exported.search, undefined, '不得提供搜索');
  assert.equal(exported.comments, undefined, '不得提供评论');
  console.log('PASS  meta 与工厂能力面');
});

test('catalog.getCategories 同步返回裸数组（不是 Promise、不用 items 包装）', () => {
  const catalog = plugin().catalog;
  const categories = catalog.getCategories({}, ctx);
  assert.ok(Array.isArray(categories), '必须是裸数组');
  assert.equal(typeof categories.then, 'undefined', '必须同步返回');
  assert.ok(categories.length >= 10);
  const ids = categories.map(c => c.id);
  assert.ok(ids.includes('all'));
  assert.ok(ids.includes('music'));
  for (const category of categories) {
    assert.equal(typeof category.label, 'string');
    assert.deepEqual(category.sorts, [{ id: 'new', label: '排行' }]);
  }
  console.log('PASS  getCategories 同步裸数组 ·', categories.length, '个分区');
});

test('home.getSections 串行拉分区：请求时间戳不重叠、在途并发恒为 1', async () => {
  const { hg, calls, state } = makeHost({
    handler: async req => {
      // 每个请求占住 40ms：若仍是并发，时间戳必然重叠。
      if (req.url.includes('/ranking/v2')) await sleep(40);
      return undefined;
    },
  });
  const started = Date.now();
  const result = await module_.default(hg).home.getSections({}, ctx);
  const elapsed = Date.now() - started;

  assert.equal(result.next, null);
  assert.equal(result.items.length, 4, `首页应有 4 个分区，实际 ${result.items.length}`);
  assert.deepEqual(
    result.items.map(s => s.id),
    ['all', 'douga', 'music', 'game'],
  );

  const ranking = rankingCallsOf(calls);
  assert.equal(ranking.length, 4, `应串行请求 4 个分区，实际 ${ranking.length}`);
  assert.deepEqual(ranking.map(c => Number(c.query.rid)), [0, 1, 3, 4]);
  assert.ok(ranking.every(c => c.query.type === 'all'));
  assert.ok(ranking.every(c => c.headers.Referer === 'https://www.bilibili.com/ranking/all/0/0/1'
    || c.headers.Referer.startsWith('https://www.bilibili.com/ranking/all/')));
  assert.ok(ranking.every(c => c.headers['User-Agent'].startsWith('Mozilla/5.0')));
  assert.ok(ranking.every(c => c.signal === ctx.signal));
  assert.ok(calls.every(c => c.responseType === 'json'));

  assert.equal(state.maxInflight, 1, `任意时刻只允许 1 个在途请求，实际峰值 ${state.maxInflight}`);
  for (let i = 1; i < ranking.length; i += 1) {
    const prev = ranking[i - 1];
    const next = ranking[i];
    assert.ok(
      next.startedAt >= prev.finishedAt,
      `第 ${i + 1} 个请求与前一个重叠：${next.startedAt} < ${prev.finishedAt}`,
    );
    const gap = next.startedAt - prev.finishedAt;
    assert.ok(gap >= 120, `分区间隔应 ≥120ms，实际 ${gap}ms`);
    assert.ok(gap <= 600, `分区间隔不应过长，实际 ${gap}ms`);
  }
  assert.ok(elapsed >= 3 * 120, `串行 + 间隔应耗时 ≥360ms，实际 ${elapsed}ms`);
  assert.ok(elapsed < 8000, `必须落在 home 8s 预算内，实际 ${elapsed}ms`);

  for (const section of result.items) {
    assert.equal(section.layout, 'row');
    assert.equal(section.more, true);
    assert.ok(section.items.length > 0);
    assert.ok(section.items.length <= 20);
    for (const item of section.items) {
      assert.match(item.id, /^BV[0-9A-Za-z]+$/);
      assert.equal(item.type, 'video');
      assert.ok(item.cover.startsWith('https://'), '封面必须 https');
      assert.ok(item.title.length > 0);
    }
  }
  console.log(`PASS  home 串行 4 分区 · 峰值并发 ${state.maxInflight} · 间隔≥120ms · ${elapsed}ms`);
});

test('home 单个分区失败不拖垮整体（500 不重试，只跳过该分区）', async () => {
  const { hg, calls } = makeHost({
    handler: req => {
      if (req.url.includes('/ranking/v2') && Number(req.query.rid) === 3) {
        return { status: 500 };
      }
      return undefined;
    },
  });
  const result = await module_.default(hg).home.getSections({}, ctx);
  assert.ok(result.items.length >= 3, `应保留其余分区，实际 ${result.items.length}`);
  assert.ok(result.items.every(s => s.id !== 'music'), '音乐分区应被跳过');
  const music = rankingCallsOf(calls).filter(c => Number(c.query.rid) === 3);
  assert.equal(music.length, 1, 'HTTP 500 不属于风控，不应重试');
  console.log('PASS  home 失败隔离（500 单次、跳过该分区）');
});

test('分区 -352 风控：退避 300–500ms 重试 1 次后成功', async () => {
  let attempts = 0;
  const { hg, calls } = makeHost({
    handler: req => {
      if (req.url.includes('/ranking/v2') && Number(req.query.rid) === 4) {
        attempts += 1;
        if (attempts === 1) return rankFail(-352);
      }
      return undefined;
    },
  });
  const result = await module_.default(hg).home.getSections({}, ctx);

  const game = rankingCallsOf(calls).filter(c => Number(c.query.rid) === 4);
  assert.equal(game.length, 2, `首次 -352 后应重试 1 次，实际 ${game.length} 次`);
  const backoff = game[1].startedAt - game[0].finishedAt;
  assert.ok(backoff >= 300 && backoff <= 500, `退避应在 300–500ms，实际 ${backoff}ms`);
  assert.ok(result.items.some(s => s.id === 'game'), '重试成功后游戏分区必须出现');
  assert.equal(result.items.length, 4);
  console.log(`PASS  -352 退避 ${backoff}ms 重试成功`);
});

test('分区 -352 风控：重试仍失败则跳过该分区，不拖垮整体', async () => {
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(' '));
  try {
    const { hg, calls } = makeHost({
      handler: req => (req.url.includes('/ranking/v2') && Number(req.query.rid) === 3
        ? rankFail(-352)
        : undefined),
    });
    const result = await module_.default(hg).home.getSections({}, ctx);

    const music = rankingCallsOf(calls).filter(c => Number(c.query.rid) === 3);
    assert.equal(music.length, 2, `应恰好重试 1 次（共 2 次请求），实际 ${music.length}`);
    assert.ok(result.items.every(s => s.id !== 'music'), '重试仍失败 → 跳过音乐分区');
    assert.equal(result.items.length, 3, `其余 3 个分区应保留，实际 ${result.items.length}`);
    assert.ok(
      warnings.some(w => w.includes('音乐') && w.includes('RATE_LIMITED')),
      `应输出带 RATE_LIMITED 的告警，实际：${JSON.stringify(warnings)}`,
    );
    console.log('PASS  -352 重试仍失败 → 跳过该分区');
  } finally {
    console.warn = originalWarn;
  }
});

test('榜单按 rid 走 hg.storage 缓存：命中不再发请求，且只存列表快照', async () => {
  const { hg, calls } = makeHost();
  const api = module_.default(hg);

  const first = await api.catalog.list({ categoryId: 'all' }, ctx);
  assert.equal(rankingCallsOf(calls).length, 1);
  assert.equal(first.items.length, 100);

  const second = await api.catalog.list({ categoryId: 'all' }, ctx);
  assert.equal(second.items.length, 100);
  assert.equal(rankingCallsOf(calls).length, 1, '第二次应命中缓存，不再发请求');

  const home = await api.home.getSections({}, ctx);
  assert.equal(home.items.length, 4, 'home 也应正常返回 4 个分区');
  assert.equal(rankingCallsOf(calls).length, 4, 'home 只补拉其余 3 个 rid，已缓存的 rid=0 不重发');
  assert.equal(rankingCallsOf(calls).filter(c => Number(c.query.rid) === 0).length, 1, 'rid=0 必须命中缓存');

  const listSection = await api.home.listSection({ sectionId: 'all' }, ctx);
  assert.equal(listSection.items.length, 100);
  assert.equal(rankingCallsOf(calls).length, 4, 'listSection 同样命中缓存');

  // 4 个 rid 全部入库后，整份 home 也应零请求。
  const beforeHome = rankingCallsOf(calls).length;
  await api.home.getSections({}, ctx);
  assert.equal(rankingCallsOf(calls).length, beforeHome, '全命中缓存时 home 应零请求');

  assert.ok(hg.storage._map.size > 0, '缓存应写入');
  for (const [key, entry] of hg.storage._map) {
    assert.match(key, /^bilibili:ranking:v2:\d+$/, `缓存 key 应按 rid：${key}`);
    assert.ok(Array.isArray(entry.value), `${key} 应存列表快照`);
    const ttlLeft = entry.expiresAt - Date.now();
    assert.ok(ttlLeft > 0 && ttlLeft <= 600 * 1000, `${key} TTL 应 ≤600s，实际 ${ttlLeft}ms`);
    const json = JSON.stringify(entry.value);
    assert.ok(!json.includes('durl'), `${key} 不得缓存播放地址`);
    assert.ok(!json.includes('playurl'), `${key} 不得缓存播放地址`);
    assert.ok(!json.includes('"streams"'), `${key} 不得缓存播放地址`);
    assert.ok(!json.includes('"url"'), `${key} 只存条目快照，不应出现裸 url 字段`);
  }
  console.log(`PASS  榜单缓存 ${hg.storage._map.size} 条 · 命中零请求 · 无播放地址`);
});

test('-352 映射为 RATE_LIMITED（不再报 UPSTREAM_CHANGED），消息提示风控', async () => {
  const { hg, calls } = makeHost({
    handler: req => (req.url.includes('/ranking/v2') ? rankFail(-352) : undefined),
  });
  let caught = null;
  try {
    await module_.default(hg).home.getSections({}, ctx);
  } catch (error) {
    caught = error;
  }
  assert.ok(caught, 'home 应当抛错');
  assert.equal(caught.code, 'RATE_LIMITED', `实际 ${caught.code}：${caught.message}`);
  assert.match(caught.message, /风控/);
  assert.notEqual(caught.code, 'UPSTREAM_CHANGED');
  assert.equal(rankingCallsOf(calls).length, 8, '4 个分区 ×（首发 + 1 次重试）');

  // catalog.list 同样走 -352 → RATE_LIMITED，且只重试一次。
  const single = makeHost({ handler: req => (req.url.includes('/ranking/v2') ? rankFail(-352) : undefined) });
  await assert.rejects(
    () => module_.default(single.hg).catalog.list({ categoryId: 'tech' }, ctx),
    isPluginError('RATE_LIMITED'),
  );
  assert.equal(rankingCallsOf(single.calls).length, 2, '单分区只重试 1 次');
  console.log('PASS  -352 → RATE_LIMITED（首页整体与 catalog.list）');
});


test('home 不吞 CANCELLED / TIMEOUT', async () => {
  for (const code of ['CANCELLED', 'TIMEOUT']) {
    const { hg } = makeHost({
      handler: req => {
        if (req.url.includes('/ranking/v2') && Number(req.query.rid) === 3) {
          throw new hg.PluginError(code, code);
        }
        return undefined;
      },
    });
    await assert.rejects(() => module_.default(hg).home.getSections({}, ctx), isPluginError(code));
  }
  console.log('PASS  home 控制信号原样上抛');
});

test('home.listSection 返回分区榜单；未知分区 NOT_FOUND', async () => {
  const { hg, calls } = makeHost();
  const home = module_.default(hg).home;
  const page = await home.listSection({ sectionId: 'music' }, ctx);
  assert.equal(page.next, null);
  assert.equal(page.items.length, rankingFixture.data.list.length);
  assert.equal(page.items[0].id, rankingFixture.data.list[0].bvid);
  assert.equal(calls[0].query.rid, 3);

  await assert.rejects(() => home.listSection({ sectionId: 'nope' }, ctx), isPluginError('NOT_FOUND'));
  console.log('PASS  listSection 与未知分区');
});

test('catalog.list 返回分区榜单与 total；未知分类 NOT_FOUND', async () => {
  const { hg, calls } = makeHost();
  const catalog = module_.default(hg).catalog;
  const page = await catalog.list({ categoryId: 'tech' }, ctx);
  assert.equal(page.next, null);
  assert.equal(page.total, page.items.length);
  assert.equal(page.items.length, 100);
  assert.equal(calls[0].query.rid, 188);

  await assert.rejects(() => catalog.list({ categoryId: 'nope' }, ctx), isPluginError('NOT_FOUND'));
  console.log('PASS  catalog.list 与未知分类');
});

test('media.getDetail：episodes 与 pages 一一对应，封面 http→https', async () => {
  const { hg, calls } = makeHost();
  const detail = await module_.default(hg).media.getDetail({ id: BVID }, ctx);
  const data = viewFixture.data;

  assert.equal(calls.length, 1);
  assert.equal(calls[0].query.bvid, BVID);
  assert.equal(detail.id, BVID);
  assert.equal(detail.title, data.title);
  assert.equal(detail.type, 'video');
  assert.ok(detail.cover.startsWith('https://'), 'pic 是 http://，必须升级为 https://');
  assert.ok(!detail.cover.startsWith('http://'));
  assert.equal(detail.description, undefined, 'desc 为 "-" 时省略');
  assert.equal(detail.durationSec, data.duration);
  assert.equal(detail.episodeCount, data.pages.length);
  assert.equal(detail.totalEpisodes, data.pages.length);
  assert.deepEqual(detail.stats, {
    plays: data.stat.view,
    likes: data.stat.like,
    favorites: data.stat.favorite,
    comments: data.stat.reply,
  });
  assert.equal(detail.author.id, String(data.owner.mid));
  assert.equal(detail.author.name, data.owner.name);
  assert.ok(detail.author.avatar.startsWith('https://'));

  assert.equal(detail.playlists.length, 1);
  const playlist = detail.playlists[0];
  assert.equal(playlist.id, 'default');
  assert.equal(playlist.kind, 'main');
  assert.equal(playlist.label, '正片');
  assert.equal(playlist.episodes.length, data.pages.length);
  playlist.episodes.forEach((episode, index) => {
    const page = data.pages[index];
    assert.equal(episode.id, String(page.cid));
    assert.equal(episode.index, index + 1);
    assert.equal(episode.label, page.part);
    assert.equal(episode.durationSec, page.duration);
  });
  console.log('PASS  getDetail 映射与封面升级');
});

test('media.getDetail 拒绝 av 号与非 BV 输入（不发起网络请求）', async () => {
  for (const id of ['av170001', 'BV', '', '12345']) {
    const { hg, calls } = makeHost();
    await assert.rejects(
      () => module_.default(hg).media.getDetail({ id }, ctx),
      isPluginError('INVALID_ARGUMENT'),
    );
    assert.equal(calls.length, 0);
  }
  console.log('PASS  非法 id → INVALID_ARGUMENT 且零请求');
});

test('media.resolvePlayback：单条 mp4、720P、带 Referer/UA、durationSec', async () => {
  const { hg, calls } = makeHost();
  const result = await module_.default(hg).media.resolvePlayback(
    { mediaId: BVID, episodeId: CID },
    ctx,
  );

  assert.equal(calls.length, 1);
  assert.equal(calls[0].query.bvid, BVID);
  assert.equal(calls[0].query.cid, CID);
  assert.equal(calls[0].query.qn, 64, 'qn 缺省 64');
  assert.equal(calls[0].query.fnval, 0, 'fnval=0 取单条 mp4');
  assert.equal(calls[0].headers.Referer, 'https://www.bilibili.com/');

  assert.equal(result.durationSec, Math.round(playFixture.data.timelength / 1000));
  assert.equal(result.streams.length, 1);
  const stream = result.streams[0];
  assert.equal(stream.url, playFixture.data.durl[0].url);
  assert.equal(stream.kind, 'media');
  assert.equal(stream.format, 'mp4');
  assert.equal(stream.codec, 'h264');
  assert.equal(stream.label, '720P');
  assert.equal(stream.headers.Referer, 'https://www.bilibili.com/');
  assert.match(stream.headers['User-Agent'], /Mozilla\/5\.0/);
  console.log('PASS  resolvePlayback 返回 mp4 流与请求头');
});

test('resolvePlayback qn 只接受 32/64/80，且显式 qn 透传', async () => {
  const { hg, calls } = makeHost();
  await module_.default(hg).media.resolvePlayback(
    { mediaId: BVID, episodeId: CID, qn: 32 },
    ctx,
  );
  assert.equal(calls[0].query.qn, 32);

  const invalid = makeHost();
  await assert.rejects(
    () => module_.default(invalid.hg).media.resolvePlayback(
      { mediaId: BVID, episodeId: CID, qn: 1080 },
      ctx,
    ),
    isPluginError('INVALID_ARGUMENT'),
  );
  assert.equal(invalid.calls.length, 0);
  console.log('PASS  qn 校验与透传');
});

test('上游 code≠0 的错误码映射', async () => {
  const cases = [
    [-404, 'NOT_FOUND'],
    [-403, 'AUTH_REQUIRED'],
    [-10403, 'AUTH_REQUIRED'],
    [-400, 'UPSTREAM_CHANGED'],
    [-62002, 'UPSTREAM_CHANGED'],
  ];
  for (const [code, expected] of cases) {
    const { hg } = makeHost({
      handler: req => (req.url.includes('/view')
        ? { data: { code, message: `bili ${code}`, data: null } }
        : undefined),
    });
    await assert.rejects(
      () => module_.default(hg).media.getDetail({ id: BVID }, ctx),
      isPluginError(expected),
    );
  }

  const playFail = makeHost({
    handler: req => (req.url.includes('/playurl')
      ? { data: { code: -404, message: '啥都木有', data: null } }
      : undefined),
  });
  await assert.rejects(
    () => module_.default(playFail.hg).media.resolvePlayback({ mediaId: BVID, episodeId: CID }, ctx),
    isPluginError('NOT_FOUND'),
  );
  console.log('PASS  code 映射 -404/-403/-10403/其他');
});

test('HTTP 状态映射：401/403→AUTH_REQUIRED、404→NOT_FOUND、412→RATE_LIMITED', async () => {
  for (const [status, code] of [[401, 'AUTH_REQUIRED'], [403, 'AUTH_REQUIRED'], [404, 'NOT_FOUND'], [412, 'RATE_LIMITED'], [500, 'UPSTREAM_ERROR']]) {
    const { hg } = makeHost({ handler: () => ({ status }) });
    await assert.rejects(
      () => module_.default(hg).media.getDetail({ id: BVID }, ctx),
      isPluginError(code),
    );
  }
  console.log('PASS  HTTP 状态码映射');
});

test('detail 在无 pages 时用顶层 cid 兜底单集', async () => {
  const { hg } = makeHost({
    handler: req => (req.url.includes('/view')
      ? { data: { code: 0, data: { ...viewFixture.data, pages: [] } } }
      : undefined),
  });
  const detail = await module_.default(hg).media.getDetail({ id: BVID }, ctx);
  assert.equal(detail.playlists[0].episodes.length, 1);
  assert.equal(detail.playlists[0].episodes[0].id, String(viewFixture.data.cid));
  assert.equal(detail.playlists[0].episodes[0].label, '正片');
  console.log('PASS  无 pages 时顶层 cid 兜底');
});

test('CANCELLED 在播放解析中原样上抛且不重试', async () => {
  const { hg, calls } = makeHost({
    handler: () => {
      throw new hg.PluginError('CANCELLED', '用户取消');
    },
  });
  await assert.rejects(
    () => module_.default(hg).media.resolvePlayback({ mediaId: BVID, episodeId: CID }, ctx),
    isPluginError('CANCELLED'),
  );
  assert.equal(calls.length, 1);
  console.log('PASS  CANCELLED 传播');
});

test('多段 durl 明确拒绝，避免只播首段', async () => {
  const multi = {
    data: {
      ...playFixture,
      data: {
        ...playFixture.data,
        durl: [playFixture.data.durl[0], { ...playFixture.data.durl[0], order: 2 }],
      },
    },
  };
  const { hg } = makeHost({ handler: req => (req.url.includes('/playurl') ? multi : undefined) });
  await assert.rejects(
    () => module_.default(hg).media.resolvePlayback({ mediaId: BVID, episodeId: CID }, ctx),
    isPluginError('UPSTREAM_CHANGED'),
  );
  console.log('PASS  多段 durl 拒绝');
});

test('排行榜条目过滤缺失 bvid 的脏数据', async () => {
  const dirty = {
    data: {
      code: 0,
      data: {
        list: [
          { bvid: BVID, title: 'ok', pic: 'http://i0.hdslb.com/a.jpg', duration: 1 },
          { title: 'no bvid', pic: 'http://i0.hdslb.com/b.jpg' },
          null,
        ],
      },
    },
  };
  const { hg } = makeHost({ handler: () => dirty });
  const page = await module_.default(hg).catalog.list({ categoryId: 'all' }, ctx);
  assert.equal(page.items.length, 1);
  assert.equal(page.items[0].cover, 'https://i0.hdslb.com/a.jpg');
  console.log('PASS  脏榜单条目过滤与封面升级');
});

/* ───────── stats（规范 §5.15，v1.3 可选能力） ───────── */

const newlistBody = (count, archives) => ({
  code: 0,
  message: '0',
  data: { page: { count, num: 1, size: 20 }, archives },
});
const newlistRoute = count => req =>
  new URL(req.url).pathname === '/x/web-interface/newlist' ? { data: newlistBody(count, []) } : undefined;

test('stats.get：键齐全、total exact、首次运行 dailyNew 为 null（null≠0）、asOf 带时区', async () => {
  const host = makeHost({ handler: newlistRoute(5851219) });
  const result = await module_.default(host.hg).stats.get({}, ctx);

  for (const key of ['asOf', 'items', 'episodes', 'dailyNew', 'confidence']) {
    assert.ok(key in result, `stats 缺键 ${key}`);
  }
  assert.equal(result.items, 5851219);
  assert.equal(result.episodes, null, '集数上游不提供，必须 null');
  assert.equal(result.dailyNew, null, '无基线时必须 null，不得填 0');
  assert.deepEqual(result.confidence, { items: 'exact' }, 'confidence 只需覆盖非 null 字段');
  assert.match(result.asOf, /(Z|[+-]\d{2}:\d{2})$/, 'asOf 必须带时区');
  assert.equal(host.calls.length, 1, '单次 stats 只打 1 个上游请求');
  console.log('PASS  stats 首次运行（items exact / dailyNew null）');
});

test('stats.get：有 ≥20h 的旧快照时按计数增量外推，confidence=estimate', async () => {
  const host = makeHost({ handler: newlistRoute(5851219) });
  const prevAt = Date.now() - 21 * 3600 * 1000;
  await host.hg.storage.set('bilibili:stats:count:v1', { count: 5851219 - 210000, at: prevAt }, { ttlSec: 86400 });

  const result = await module_.default(host.hg).stats.get({}, ctx);
  // 210000 × (86400 / 75600) = 240000
  assert.ok(result.dailyNew >= 230000 && result.dailyNew <= 250000, `dailyNew=${result.dailyNew} 应约 24 万`);
  assert.equal(result.confidence.dailyNew, 'estimate', '外推值不得冒充 exact');
  assert.equal(result.confidence.items, 'exact');
  console.log('PASS  stats 日更外推（estimate）');
});

test('stats.get：上游结构异常 → UPSTREAM_CHANGED（不污染主链路）', async () => {
  const host = makeHost({ handler: () => ({ data: { code: 0, message: '0', data: { archives: [] } } }) });
  await assert.rejects(() => module_.default(host.hg).stats.get({}, ctx), isPluginError('UPSTREAM_CHANGED'));
  console.log('PASS  stats 结构异常映射');
});
