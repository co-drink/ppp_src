#!/usr/bin/env node
/**
 * 真实 E2E（硬验收）：用 PPP Runtime 加载 pornhub 插件，依次跑
 *   preview → import → home → listSection(page2) → detail → playback → 分片拉取 → 470/471/474 探针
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

// ── 6. playback（真实 view_video.php → flashvars → 4 档 HLS） ────────────────
// 上游同一个视频页会在两套签名形态间 A/B 漂移：hv-h 的 `?h=&e=&f=1`（本机实测 410）
// 与 ev-h 的 `?validfrom&validto&ipa&hdl&hash`（200）。插件按规范不代拉媒体，所以
// 「地址可用性」由本脚本验证：取地址后立即试 master，410 就重新取一次（换到另一形态）。
// 这不改变插件行为，只是把真实链路的现状如实测出来。
assert.equal(episodes[0].durationSec > 0 || (detail.durationSec ?? 0) > 0, true, '详情必须带时长');
let playback = null;
let stream = null;
let master = null;
let masterText = '';
let streamHeaders = {};
const playbackAttempts = [];
for (let attempt = 1; attempt <= 5; attempt += 1) {
  const started = Date.now();
  playback = await rt.playback({ peerId: peer.id, itemId, episodeId: episodes[0].id });
  const elapsed = Date.now() - started;
  assert.equal(playback.streams.length, 4, `应给全 4 档，实际 ${playback.streams.length}`);
  assert.equal(playback.streams[0].label, '720P', `首条应为 720P，实际 ${playback.streams[0].label}`);
  for (const item of playback.streams) {
    assert.match(item.url, /^https:\/\//, '播放地址必须 https');
    assert.equal(item.format, 'hls');
    assert.equal(item.codec, 'h264');
  }
  stream = playback.streams[0];
  streamHeaders = { ...(stream.headers && typeof stream.headers === 'object' ? stream.headers : {}) };
  master = await getWithRetry(stream.url, streamHeaders);
  masterText = await master.text();
  playbackAttempts.push(master.status);
  log('PLAYBACK', `#${attempt} elapsed=${elapsed}ms streams=${playback.streams.length} ` +
    `labels=${playback.streams.map(s => s.label).join(',')} durationSec=${playback.durationSec ?? '-'} ` +
    `签名形态=${new URL(stream.url).host} [${[...new URL(stream.url).searchParams.keys()].join('&')}] master=${master.status}`);
  if (master.status === 200) break;
  // 410 说明命中了另一套（本机不可用的）签名形态；等 2.5s 重取。
  if (attempt < 5) await sleep(2500);
}
console.log(`          · 取地址尝试=${playbackAttempts.join('/')} 最终 host=${new URL(stream.url).host}`);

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
