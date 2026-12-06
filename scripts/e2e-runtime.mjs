#!/usr/bin/env node
/**
 * 真实 E2E（硬验收）：用 PPP Runtime 加载本插件，依次跑
 *   preview → import → home → detail → playback
 *
 * fetchImpl 只拦 manifest / plugin 两个 URL（本地文件内容），其余全部透传真实 fetch，
 * 所以 home / detail / playback 打的都是 api.bilibili.com 的真实接口。
 *
 *   PPP_RUNTIME=/path/to/ppp-runtime/dist/esm/index.js node scripts/e2e-runtime.mjs
 *   node scripts/e2e-runtime.mjs
 *   BILI_BVID=BV1xx411c7mD BILI_CID=... node scripts/e2e-runtime.mjs
 */
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
const PPP_RUNTIME =
  process.env.PPP_RUNTIME || '/Users/kevin/bistro/ppp/packages/runtime/dist/esm/index.js';
// dist/index.js 不存在，实际入口是 dist/esm/index.js（PPP_RUNTIME 可覆盖）。
const runtimeMod = await import(PPP_RUNTIME);
const { PppRuntime } = runtimeMod;

/**
 * v1.0 条目地址首段字母（规范 §3.1）：`pick = sha256(peerId + '/' + itemId) % 2`，
 * `0` → 宽字母 `a`（未分级·条目），`1` → 严字母 `b`。等价实现：摘要末位十六进制数字奇偶。
 * runtime dist 若直接导出 `pickLetter` 则优先用导出值，否则本地用 node:crypto 等价计算。
 */
const localPickLetter = (peerId, itemId) => {
  const strict =
    parseInt(createHash('sha256').update(`${peerId}/${itemId}`, 'utf8').digest('hex').slice(-1), 16) % 2;
  return strict === 0 ? 'a' : 'b';
};
const rtPickLetter =
  typeof runtimeMod.pickLetter === 'function' ? runtimeMod.pickLetter : null;
const itemLetter = (peerId, itemId) => {
  if (rtPickLetter) return rtPickLetter(`${peerId}/${itemId}`, 'item', 'unrated');
  return localPickLetter(peerId, itemId);
};
const letterSource = rtPickLetter ? 'runtime pickLetter 导出' : '本地 sha256(node:crypto) 等价实现';

const ORIGIN = 'https://ppp-source.test';
const MANIFEST_URL = `${ORIGIN}/bilibili.json`;
const PLUGIN_URL = `${ORIGIN}/plugins/bilibili.vod.js`;
const BVID = process.env.BILI_BVID || 'BV1GJ411x7h7';
const CID = process.env.BILI_CID || '137649199';

const manifestText = await readFile(new URL('../bilibili.json', import.meta.url), 'utf8');
const pluginText = await readFile(new URL('../plugins/bilibili.vod.js', import.meta.url), 'utf8');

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

const rt = new PppRuntime({
  fetchImpl,
  isolation: 'none',
  logger: (message, detail) =>
    console.log('  [runtime]', message, detail && detail.message ? detail.message : detail ?? ''),
});

// ── 1. preview ────────────────────────────────────────────────────────────────
const preview = await rt.preview(MANIFEST_URL);
assert.equal(preview.kind, 'manifest');
assert.equal(preview.entries.length, 1);
const entry = preview.entries[0];
log('PREVIEW', `name=${preview.name} entries=${preview.entries.length} ` +
  `id=${entry.id} version=${entry.version} metaVersion=${entry.metaVersion} ` +
  `protocol=${entry.protocol} activationRequired=${entry.activationRequired} ` +
  `inspectError=${entry.inspectError ?? 'none'}`);
assert.equal(entry.id, 'bilibili.vod');
assert.equal(entry.versionMismatch, undefined);

// ── 2. import ────────────────────────────────────────────────────────────────
const peers = await rt.import(preview, [entry.id], { confirmActivation: true });
assert.equal(peers.length, 1);
const peer = peers[0];
log('IMPORT', `peerId=${peer.id} name=${peer.name} protocol=${peer.protocol} ` +
  `isolation=${rt.isolationMode} enabled=${rt.isPeerEnabled(peer.id)} ` +
  `capabilities=${peer.capabilities ? Object.keys(peer.capabilities).join('/') : '-'}`);
assert.equal(rt.isPeerEnabled(peer.id), true);

// ── 3. home（真实 ranking/v2，串行 + 缓存） ───────────────────────────────────
const homeStarted = Date.now();
const home = await rt.home({ peerId: peer.id });
const homeElapsed = Date.now() - homeStarted;
assert.ok(home.sections.length >= 1, `home 必须至少返回 1 个分区，实际 ${home.sections.length}`);
for (const section of home.sections) {
  assert.ok(section.items.length > 0, `分区 ${section.id} 为空`);
  for (const item of section.items) assert.match(item.urn, /^ppp:\/\//);
}
log('HOME', `sections=${home.sections.length} elapsed=${homeElapsed}ms ` +
  `→ ${home.sections.map(s => `${s.title}(${s.items.length})`).join(' ')}`);
for (const section of home.sections) {
  const first = section.items[0];
  console.log(`          · ${section.id} ${section.title}: 首条 ${first.urn} ${first.title}`);
}
assert.ok(homeElapsed < 8000, `home 必须落在 8s 预算内，实际 ${homeElapsed}ms`);

// ── 4. detail（真实 view 接口） ───────────────────────────────────────────────
// v1.0 条目地址必须带首段评级字母（禁止裸地址 ppp://<peer>/<item>，否则 runtime 报 INVALID_URI）。
const letter = itemLetter(peer.id, BVID);
const urn = `ppp://${letter}/${peer.id}/${BVID}`;
const localLetter = localPickLetter(peer.id, BVID);
console.log(
  `LETTER    sha256(${peer.id}/${BVID})%2 → ${localLetter}（本地等价实现） ` +
    `运行时取值=${letter}（${letterSource}）`,
);
assert.equal(letter, localLetter, 'runtime pickLetter 与本地 sha256 等价实现结果不一致');
const detailStarted = Date.now();
const detail = await rt.detail(urn);
const detailElapsed = Date.now() - detailStarted;
assert.equal(detail.id, BVID);
if (typeof detail.urn === 'string') {
  assert.equal(detail.urn, urn, 'detail 返回的 urn 必须与请求地址一致');
}
const episodes = detail.playlists.flatMap(list => list.episodes);
assert.ok(episodes.length >= 1, 'detail 必须返回至少 1 个分 P');
log('DETAIL', `urn=${urn} elapsed=${detailElapsed}ms title=${JSON.stringify(detail.title)} ` +
  `episodes=${episodes.length} durationSec=${detail.durationSec ?? '-'} ` +
  `episodeDurationSec=${episodes[0].durationSec ?? '-'} ` +
  `author=${detail.author ? detail.author.name : '-'} ` +
  `firstEpisode=${episodes[0].id}`);

// ── 5. playback（真实 playurl 接口，不缓存地址） ──────────────────────────────
const playbackStarted = Date.now();
const playback = await rt.playback({ peerId: peer.id, itemId: BVID, episodeId: CID });
const playbackElapsed = Date.now() - playbackStarted;
assert.ok(playback.streams.length >= 1, 'playback 必须返回可用流');
const stream = playback.streams[0];
assert.match(stream.url, /^https:\/\//, '播放地址必须是 https');
log('PLAYBACK', `elapsed=${playbackElapsed}ms streams=${playback.streams.length} ` +
  `format=${stream.format} codec=${stream.codec} label=${stream.label} ` +
  `durationSec=${playback.durationSec ?? '-'} host=${new URL(stream.url).host}`);

// 分片拉取证明：不带 Range 整体 GET 一次 streams[0].url（m3u8/MP4 分片），
// 必须 200 且 body 非空；bilibili CDN 需要 Referer 与浏览器 UA —— 用 stream 自带 headers。
const segHeaders = {
  Referer: 'https://www.bilibili.com/',
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  ...(stream.headers && typeof stream.headers === 'object' ? stream.headers : {}),
};
const segRes = await fetch(stream.url, {
  headers: segHeaders,
  signal: AbortSignal.timeout(30000),
});
let segBytes = 0;
if (segRes.body) {
  const reader = segRes.body.getReader();
  const firstChunk = await reader.read();
  segBytes = firstChunk.value ? firstChunk.value.byteLength : 0;
  await reader.cancel().catch(() => {});
} else {
  segBytes = (await segRes.arrayBuffer()).byteLength;
}
log('SEGMENT', `status=${segRes.status} content-type=${segRes.headers.get('content-type')} ` +
  `bytes=${segBytes} host=${new URL(stream.url).host}`);
assert.equal(segRes.status, 200, `分片 GET 必须 200，实际 ${segRes.status}`);
assert.ok(segBytes > 0, '分片 body 不能为空');

// 附：Range 探活，证明拿到的是真实可播地址（不是 mock）。
const range = await fetch(stream.url, {
  headers: {
    Referer: 'https://www.bilibili.com/',
    'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    Range: 'bytes=0-65535',
  },
  signal: AbortSignal.timeout(30000),
});
const rangeBytes = (await range.arrayBuffer()).byteLength;
log('RANGE', `status=${range.status} content-type=${range.headers.get('content-type')} bytes=${rangeBytes}`);
assert.equal(range.status, 206);

// ── 第二次 home：应命中插件缓存（请求只增 0~少量） ────────────────────────────
const before = seen.other;
const home2 = await rt.home({ peerId: peer.id });
assert.ok(home2.sections.length >= 1);
log('HOME#2', `sections=${home2.sections.length} 新增上游请求=${seen.other - before}（缓存生效则为 0）`);

log('E2E OK', `fetch 拦截 manifest=${seen.manifest} plugin=${seen.plugin} 透传真实请求=${seen.other}`);
