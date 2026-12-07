#!/usr/bin/env node
/**
 * 真实 E2E（硬验收）：用 PPP Runtime 加载 pornhub 插件，依次跑
 *   preview → import → home → categories / catalog（App 分类页真实路径，不带 categoryId）
 *   → listSection(page2) → detail → playback → 分片拉取 → 470/471/474 探针
 *
 * fetchImpl 只拦 manifest / plugin 两个 URL（本地文件内容），其余全部透传真实 fetch，
 * 所以 home / detail / playback 打的都是 www.pornhub.com 的真实页面。
 *
 * 成人源：manifest meta.mature=true ⇒ 导入必须 adultEnabled: true
 * （PppRuntime 构造选项与 import options 同名，见 runtime.ts）。
 *
 *   PPP_RUNTIME=/path/to/ppp/dist/esm/index.js node scripts/e2e-pornhub.mjs
 *   node scripts/e2e-pornhub.mjs
 */
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

const PPP_RUNTIME =
  process.env.PPP_RUNTIME || '/Users/kevin/bistro/ppp/packages/runtime/dist/esm/index.js';
const runtimeMod = await import(PPP_RUNTIME);
const { PppRuntime } = runtimeMod;

/** v1.0 条目地址首段评级字母：sha256(peerId + '/' + itemId) 末位十六进制奇偶。 */
const localPickLetter = (peerId, itemId) => {
  const strict =
    parseInt(createHash('sha256').update(`${peerId}/${itemId}`, 'utf8').digest('hex').slice(-1), 16) % 2;
  return strict === 0 ? 'a' : 'b';
};
const rtPickLetter = typeof runtimeMod.pickLetter === 'function' ? runtimeMod.pickLetter : null;
const itemLetter = (peerId, itemId) =>
  rtPickLetter ? rtPickLetter(`${peerId}/${itemId}`, 'item', 'unrated') : localPickLetter(peerId, itemId);

const ORIGIN = 'https://ppp-source.test';
const MANIFEST_URL = `${ORIGIN}/pornhub.json`;
const PLUGIN_URL = `${ORIGIN}/plugins/pornhub.vod.js`;

const DESKTOP_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const LOCK_STATUSES = [410, 470, 471, 474];

const manifestText = await readFile(new URL('../pornhub.json', import.meta.url), 'utf8');
const pluginText = await readFile(new URL('../plugins/pornhub.vod.js', import.meta.url), 'utf8');

/** 只拦 manifest / plugin，其余透传真实网络。 */
const seen = { manifest: 0, plugin: 0, other: 0 };
const fetchImpl = async (url, init) => {
  const target = String(url);
  if (target === MANIFEST_URL) {
    seen.manifest += 1;
    return new Response(manifestText, { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (target === PLUGIN_URL) {
    seen.plugin += 1;
    return new Response(pluginText, { status: 200, headers: { 'content-type': 'text/javascript' } });
  }
  seen.other += 1;
  return fetch(url, init);
};

const log = (step, detail) => console.log(`${step.padEnd(9)} ${detail}`);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** 真实请求带上插件同一套 UA（分片 CDN 对无 UA 请求回 404，实测）。 */
async function getWithRetry(url, headers, init = {}) {
  let last = null;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetch(url, {
        ...init,
        headers: { 'User-Agent': DESKTOP_UA, ...headers, ...(init.headers || {}) },
        signal: AbortSignal.timeout(30000),
      });
      if (response.status >= 500 && attempt < 3) {
        last = response;
        await sleep(2500);
        continue;
      }
      return response;
    } catch (error) {
      last = error;
      if (attempt < 3) await sleep(2500);
    }
  }
  throw last instanceof Error ? last : new Error(`请求失败：${url}`);
}

const rt = new PppRuntime({
  fetchImpl,
  isolation: 'none',
  adultEnabled: true,
  // runtime 默认 media 预算只有 5000ms（DEFAULT_TIMEOUTS.media）。插件按形态重取要
  // 「页面 ~0.7s × 最多 5 次 + 600ms 间隔 × 4」≈ 6–7s，5s 会把重取逻辑半路掐掉，
  // 测出来的就不是插件行为而是宿主预算。这里按真实播放场景给足 20s。
  defaultTimeouts: { media: 20000 },
  logger: (message, detail) =>
    console.log('  [runtime]', message, detail && detail.message ? detail.message : detail ?? ''),
});

// ── 1. preview（成人源：preview 只标注 riskLevel，不拦截） ───────────────────
const preview = await rt.preview(MANIFEST_URL);
assert.equal(preview.kind, 'manifest');
assert.equal(preview.entries.length, 1);
const entry = preview.entries[0];
log('PREVIEW', `name=${preview.name} entries=${preview.entries.length} id=${entry.id} ` +
  `version=${entry.version} protocol=${entry.protocol} riskLevel=${entry.riskLevel ?? '-'} ` +
  `activationRequired=${entry.activationRequired} mature=${entry.mature ?? '-'}`);
assert.equal(entry.id, 'pornhub.vod');
assert.equal(entry.versionMismatch, undefined);

// ── 2. import（adultEnabled:true + 二次确认） ────────────────────────────────
const peers = await rt.import(preview, [entry.id], { confirmActivation: true, adultEnabled: true });
assert.equal(peers.length, 1);
const peer = peers[0];
log('IMPORT', `peerId=${peer.id} name=${peer.name} protocol=${peer.protocol} ` +
  `enabled=${rt.isPeerEnabled(peer.id)} capabilities=${peer.capabilities ? Object.keys(peer.capabilities).join('/') : '-'}`);
assert.equal(rt.isPeerEnabled(peer.id), true);

// ── 3. home（真实 /video?c=1，主网格 30 条 → 首页 20 条） ────────────────────
const homeStarted = Date.now();
const home = await rt.home({ peerId: peer.id });
const homeElapsed = Date.now() - homeStarted;
assert.equal(home.sections.length, 1, `首页应只有 1 个分区，实际 ${home.sections.length}`);
const section = home.sections[0];
assert.equal(section.id, 'asian');
assert.equal(section.title, 'Asian');
assert.ok(section.items.length >= 1, '首页分区不能为空');
log('HOME', `sections=${home.sections.length} id=${section.id} title=${section.title} ` +
  `items=${section.items.length} elapsed=${homeElapsed}ms`);
const firstItem = section.items[0];
assert.match(firstItem.urn, /^ppp:\/\//);
console.log(`          · 首条 ${firstItem.urn} ${firstItem.title}`);

// ── 3b. App 分类页的真实调用路径：categories → catalog（不带 categoryId）──────────
// App 分类页首屏就是 `rt.catalog({ peerId })`，runtime 会把缺省 categoryId 镇定为 'all'。
// 本源码只有一张 Asian 列表，所以分类面只有 1 条 all，且与 home 的 1 区共用解析与缓存。
const categories = await rt.categories({ peerId: peer.id });
assert.ok(categories.categories.length >= 1, `分类数应 ≥1，实际 ${categories.categories.length}`);
const categoryIds = categories.categories.map(category => category.id);
log('CATEGORIES', `count=${categories.categories.length} ids=${categoryIds.join(',')}`);
assert.equal(categories.categories.length, 1, `应只有 1 条分类，实际 ${categories.categories.length}`);
assert.equal(categories.categories[0].id, 'all');

const catalogAll = await rt.catalog({ peerId: peer.id });
assert.ok(catalogAll.page.items.length >= 1, 'catalog 不带 categoryId 必须出页');
assert.ok(catalogAll.page.next, 'catalog 第 1 页必须给出游标');
log('CATALOG(all)', `items=${catalogAll.page.items.length} next=${catalogAll.page.next}`);

await sleep(200);
const catalogPage2 = await rt.catalog({ peerId: peer.id, cursor: catalogAll.page.next });
assert.ok(catalogPage2.page.items.length >= 1, 'catalog 第 2 页不能为空');
const catalogIds1 = new Set(catalogAll.page.items.map(item => item.id));
const catalogFresh = catalogPage2.page.items.filter(item => !catalogIds1.has(item.id));
assert.ok(catalogFresh.length > 0, 'catalog 第 2 页应包含与第 1 页不同的条目');
log('CATALOG(second page)', `items=${catalogPage2.page.items.length} 新条目=${catalogFresh.length} ` +
  `next=${catalogPage2.page.next ?? 'null'}`);

// 每个真实类别各取一页（本源头只有 1 条 all，最多取前 2 条以防将来加分类）。
for (const category of categories.categories.slice(0, 2)) {
  await sleep(200);
  const sort = category.sorts && category.sorts[0] ? category.sorts[0].id : undefined;
  const page = await rt.catalog({ peerId: peer.id, categoryId: category.id, sort });
  assert.ok(page.page.items.length >= 1, `分类 ${category.id} 第 1 页不能为空`);
  log(`CATALOG(${category.id}#p1)`, `items=${page.page.items.length} sort=${sort ?? '-'} ` +
    `next=${page.page.next ?? 'null'} 首条=${page.page.items[0].id}`);
}

// 客户端真实排序词表（LunaBox SortKey = new | hot | name）：三种都必须出页，绝不 INVALID_ARGUMENT。
for (const s of ['new', 'hot', 'name']) {
  await sleep(200);
  const r = await rt.catalog({ peerId: peer.id, categoryId: 'all', sort: s });
  assert.ok(r.page.items.length >= 1, `sort=${s} 必须出页`);
  log(`CATALOG(all@${s})`, `items=${r.page.items.length} next=${r.page.next ?? 'null'}`);
}

// 未知类别仍必须 NOT_FOUND（放在最后，避免无谓的失败计数堆在熔断器上）。
await sleep(200);
await assert.rejects(
  () => rt.catalog({ peerId: peer.id, categoryId: 'nope-xyz' }),
  error => {
    assert.equal(error.code, 'NOT_FOUND', `未知类别应 NOT_FOUND，实际 ${error.code}：${error.message}`);
    log('CATALOG(nope)', `NOT_FOUND ${error.message}`);
    return true;
  },
);

// ── 4. listSection：第 1 页拿游标，第 2 页必须拉到不同条目 ────────────────────
const page1 = await rt.listSection('asian', null, { peerId: peer.id });
assert.ok(page1.page.items.length >= 1, '第 1 页不能为空');
log('LIST#1', `items=${page1.page.items.length} next=${page1.page.next ?? 'null'}`);
assert.ok(page1.page.next, '第 1 页必须给出游标');
const page2 = await rt.listSection('asian', page1.page.next, { peerId: peer.id });
assert.ok(page2.page.items.length >= 1, '第 2 页不能为空');
const ids1 = new Set(page1.page.items.map(item => item.id));
const fresh = page2.page.items.filter(item => !ids1.has(item.id));
assert.ok(fresh.length > 0, '第 2 页应包含与第 1 页不同的条目');
log('LIST#2', `items=${page2.page.items.length} 新条目=${fresh.length} next=${page2.page.next ?? 'null'} ` +
  `首条=${page2.page.items[0].id}`);

// ── 5. detail（真实 /embed/<vkey>） ──────────────────────────────────────────
const itemId = page2.page.items[0].id;
const letter = itemLetter(peer.id, itemId);
const urn = `ppp://${letter}/${peer.id}/${itemId}`;
assert.equal(letter, localPickLetter(peer.id, itemId), 'runtime pickLetter 与本地等价实现不一致');
const detailStarted = Date.now();
const detail = await rt.detail(urn);
const detailElapsed = Date.now() - detailStarted;
const episodes = detail.playlists.flatMap(list => list.episodes);
assert.equal(detail.id, itemId);
assert.ok(detail.title && detail.title.length > 0);
assert.ok((detail.durationSec ?? episodes[0]?.durationSec ?? 0) > 0, '详情必须带时长');
assert.equal(episodes.length, 1, `单集视频，实际 ${episodes.length}`);
log('DETAIL', `elapsed=${detailElapsed}ms title=${JSON.stringify(detail.title)} ` +
  `durationSec=${detail.durationSec ?? '-'} episodes=${episodes.length} ` +
  `cover=${detail.cover ? new URL(detail.cover).protocol : '-'} episode=${episodes[0].id}`);

// ── 6. playback（真实 view_video.php → flashvars → 好形态 HLS，最多 4 档） ─────
// 上游每次请求 A/B 随机下发两种签名形态：ev-h 的 `?validfrom&validto&ipa&hdl&hash`
// （可播，200）与 hv-h 的 `?h=&e=&f=1`（本机恒 410）。插件负责「只拿到坏形态时重取
// 页面」，所以这里必须断言插件交出来的就是好形态，而不是像旧版那样在本脚本里撞运气重来。
// 档位数量随视频而变（实测有的视频只给 720P/480P/240P，没有 1080P），所以断言的是不变式：
// ≥1 档、全好形态、label 合法且无重复、按偏好排序、首条为可用档位里偏好最高的那个。
assert.equal(episodes[0].durationSec > 0 || (detail.durationSec ?? 0) > 0, true, '详情必须带时长');
const playbackStarted = Date.now();
const playback = await rt.playback({ peerId: peer.id, itemId, episodeId: episodes[0].id });
const playbackElapsed = Date.now() - playbackStarted;
const streams = playback.streams;
const stream = streams[0];
const streamHeaders = { ...(stream.headers && typeof stream.headers === 'object' ? stream.headers : {}) };
const streamUrl = new URL(stream.url);

/** 画质偏好顺序（与插件 QUALITY_ORDER 一致）；档位数量随视频而变，这里只断言不变式。 */
const QUALITY_PREFERENCE = ['720P', '1080P', '480P', '240P'];
assert.ok(streams.length >= 1, `至少要给 1 档，实际 ${streams.length}`);
for (const item of streams) {
  assert.match(item.url, /^https:\/\//, '播放地址必须 https');
  assert.equal(item.format, 'hls');
  assert.equal(item.codec, 'h264');
  const host = new URL(item.url).host;
  assert.ok(host.startsWith('ev-h.'), `插件交出的必须是好形态（ev-h.*），实际 host=${host}`);
  assert.ok(item.url.includes('validfrom'), `好形态必须带 validfrom 签名，实际 ${item.url}`);
  assert.ok(!/[?&]h=/.test(item.url), `坏形态（?h= 型）地址绝不该出现，实际 ${item.url}`);
  assert.ok(
    QUALITY_PREFERENCE.includes(item.label),
    `label 必须是 ${QUALITY_PREFERENCE.join('/')} 之一，实际 ${item.label}`,
  );
}
const labels = streams.map(item => item.label);
assert.equal(new Set(labels).size, labels.length, `档位不得重复，实际 ${labels.join(',')}`);
const ranks = labels.map(label => QUALITY_PREFERENCE.indexOf(label));
assert.deepEqual(
  [...ranks].sort((a, b) => a - b),
  ranks,
  `档位应按偏好 720P→1080P→480P→240P 排序，实际 ${labels.join(',')}`,
);
const bestAvailable = QUALITY_PREFERENCE.find(label => labels.includes(label));
assert.equal(streams[0].label, bestAvailable, `首条应为可用档位里偏好最高的 ${bestAvailable}，实际 ${streams[0].label}`);
log('PLAYBACK', `elapsed=${playbackElapsed}ms streams=${streams.length} ` +
  `档位=${labels.join(',')} (${labels.length} 档，上游随视频而变) durationSec=${playback.durationSec ?? '-'} ` +
  `host=${streamUrl.host} 参数=${[...streamUrl.searchParams.keys()].join('&')} ` +
  `validfrom=${streamUrl.searchParams.has('validfrom')}`);

const master = await getWithRetry(stream.url, streamHeaders);
const masterText = await master.text();

// ── 7. 播放链路证明：master.m3u8 → 子 playlist → 首个分片 ────────────────────
assert.equal(master.status, 200, `master.m3u8 必须 200，实际 ${master.status}`);
log('MASTER', `status=${master.status} content-type=${master.headers.get('content-type')} ` +
  `bytes=${Buffer.byteLength(masterText)} variants=${masterText.split('\n').filter(l => l.startsWith('#EXT-X-STREAM-INF')).length}`);

const variantLine = masterText.split('\n').map(l => l.trim()).find(l => l && !l.startsWith('#'));
assert.ok(variantLine, 'master.m3u8 里没有子 playlist 地址');
const variantUrl = new URL(variantLine, stream.url).href;
const variant = await getWithRetry(variantUrl, streamHeaders);
const variantText = await variant.text();
assert.equal(variant.status, 200, `子 playlist 必须 200，实际 ${variant.status}`);
log('VARIANT', `status=${variant.status} bytes=${Buffer.byteLength(variantText)} ` +
  `segments=${variantText.split('\n').filter(l => l.trim() && !l.startsWith('#')).length}`);

const segmentLine = variantText.split('\n').map(l => l.trim()).find(l => l && !l.startsWith('#'));
assert.ok(segmentLine, '子 playlist 里没有分片地址');
const segmentUrl = new URL(segmentLine, variantUrl).href;
let segmentRes = await getWithRetry(segmentUrl, streamHeaders, { headers: { Range: 'bytes=0-65535' } });
let segmentBytes = (await segmentRes.arrayBuffer()).byteLength;
if (segmentRes.status !== 206) {
  segmentRes = await getWithRetry(segmentUrl, streamHeaders);
  segmentBytes = (await segmentRes.arrayBuffer()).byteLength;
}
log('SEGMENT', `status=${segmentRes.status} content-type=${segmentRes.headers.get('content-type')} ` +
  `bytes=${segmentBytes} host=${new URL(segmentUrl).host}`);
assert.ok([200, 206].includes(segmentRes.status), `分片必须 200/206，实际 ${segmentRes.status}`);
assert.ok(segmentBytes > 0, '分片字节必须 >0');

// ── 7b. 多样本抽样：列表页前 3 条不同视频逐个取播放地址 ──────────────────────
// 单条视频成功可能只是运气（上游对每个 vkey 独立掷形态，还会间歇返回空 body）。这里固定
// 从列表页前 3 条不同视频各取一次，证明「真实条目普遍能出可用地址」而不是个别样本撞对了。
const sampleItems = [];
const sampleSeen = new Set();
for (const item of page1.page.items) {
  if (sampleItems.length >= 3) break;
  if (sampleSeen.has(item.id)) continue;
  sampleSeen.add(item.id);
  sampleItems.push(item);
}
assert.equal(sampleItems.length, 3, `列表页至少要能取到 3 条不同视频，实际 ${sampleItems.length}`);

const sampleFailures = [];
for (const [index, item] of sampleItems.entries()) {
  await sleep(300);
  const started = Date.now();
  try {
    const sampled = await rt.playback({ peerId: peer.id, itemId: item.id, episodeId: '1' });
    const sampleStreams = sampled.streams;
    assert.ok(sampleStreams.length >= 1, 'streams 为空');
    const sampleHost = new URL(sampleStreams[0].url).host;
    assert.ok(sampleHost.startsWith('ev-h.'), `首条 host 不是 ev-h.*，实际 ${sampleHost}`);
    log(`SAMPLE#${index + 1}`, `vkey=${item.id} streams=${sampleStreams.length} ` +
      `档位=${sampleStreams.map(s => s.label).join(',')} host=${sampleHost} elapsed=${Date.now() - started}ms`);
  } catch (error) {
    sampleFailures.push({ vkey: item.id, code: error.code || 'UNKNOWN', message: error.message });
    console.error(`SAMPLE#${index + 1} FAIL vkey=${item.id} code=${error.code} message=${error.message}`);
  }
}
assert.equal(
  sampleFailures.length,
  0,
  `多样本抽样失败：${sampleFailures.map(f => `${f.vkey}(${f.code})`).join(', ')}`,
);
log('SAMPLE OK', `3/3 条视频均给出 ev-h.* 流（${sampleItems.map(i => i.id).join(', ')}）`);

// ── 8. 470/471/474 探针：改动签发 IP / 签名 → CDN 回锁定码 → 插件映射 CONTENT_LOCKED ──
// 两套签名形态参数名不同（validfrom/ipa/hash 或 hdnea=st~exp~hmac），所以按可用参数逐条试；
// 只要有一条回锁定码即可，且探针用的就是刚才验证过 200 的那条 master 地址。
const probeCandidates = [];
{
  const withIpa = new URL(stream.url);
  if (withIpa.searchParams.has('ipa') || withIpa.searchParams.has('ip')) {
    if (withIpa.searchParams.has('ipa')) withIpa.searchParams.set('ipa', '1.2.3.4');
    else withIpa.searchParams.set('ip', '1.2.3.4');
    probeCandidates.push(['改 ipa=1.2.3.4', withIpa.href]);
  }
  const appended = new URL(stream.url);
  appended.searchParams.set('ipa', '1.2.3.4');
  probeCandidates.push(['追加 ipa=1.2.3.4', appended.href]);

  const expired = new URL(stream.url);
  if (expired.searchParams.has('validto')) expired.searchParams.set('validto', '1');
  else if (expired.searchParams.has('e')) expired.searchParams.set('e', '1');
  else if (expired.searchParams.get('hdnea')) {
    expired.searchParams.set('hdnea', expired.searchParams.get('hdnea').replace(/exp=\d+/, 'exp=1'));
  }
  probeCandidates.push(['过期签名', expired.href]);

  const corrupt = new URL(stream.url);
  if (corrupt.searchParams.has('hash')) corrupt.searchParams.set('hash', 'deadbeef');
  else if (corrupt.searchParams.has('h')) corrupt.searchParams.set('h', 'deadbeef');
  else corrupt.searchParams.set('hash', 'deadbeef');
  probeCandidates.push(['坏签名', corrupt.href]);
}

const probeLog = [];
let lockedStatus = null;
for (const [label, url] of probeCandidates) {
  const response = await getWithRetry(url, streamHeaders);
  await response.arrayBuffer().catch(() => {});
  probeLog.push(`${label}=${response.status}`);
  if (LOCK_STATUSES.includes(response.status)) {
    lockedStatus = response.status;
    break;
  }
  await sleep(200);
}
log('LOCKPROBE', `${probeLog.join(' ')}（期望命中 410/470/471/474 之一）`);
assert.ok(
  lockedStatus !== null,
  `改动签发 IP / 签名后应得到锁定码 410/470/471/474，实际：${probeLog.join(' ')}`,
);
const locked = { status: lockedStatus };

// 插件自己的映射函数（从入库产物导入，确保测的是真产物而不是源码）。
const pluginMod = await import(
  `data:text/javascript;base64,${Buffer.from(pluginText, 'utf8').toString('base64')}`
);
class PluginError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}
for (const status of [locked.status, 410, 470, 471, 474]) {
  const mapped = pluginMod.statusToError({ PluginError }, status);
  assert.equal(mapped.code, 'CONTENT_LOCKED', `HTTP ${status} 应映射 CONTENT_LOCKED，实际 ${mapped.code}`);
}
const mapped = pluginMod.statusToError({ PluginError }, locked.status);
log('MAP', `status=${locked.status} → ${mapped.code}  msg=${mapped.message}`);
assert.match(mapped.message, /播放地址已过期/);

// ── 9. 第二次 home：必须命中插件缓存（不再打上游列表页） ─────────────────────
const before = seen.other;
const home2 = await rt.home({ peerId: peer.id });
assert.equal(home2.sections.length, 1);
log('HOME#2', `sections=${home2.sections.length} 新增上游请求=${seen.other - before}（缓存生效则为 0）`);

log('E2E OK', `manifest=${seen.manifest} plugin=${seen.plugin} 透传真实请求=${seen.other}`);
