#!/usr/bin/env node
/**
 * 真实 E2E（硬验收）：用 PPP Runtime 加载 91porna 插件，依次跑
 *   preview → import → home（两区）→ categories / catalog（App 分类页真实路径，不带 categoryId）
 *   → listSection（短剧第 2 页 / 短视频第 2 页）→ detail（短剧 / 短视频 各一）→ playback（各一）
 *   → m3u8 → 子 playlist → 首分片
 *
 * fetchImpl 只拦 manifest / plugin 两个 URL（塞本地文件内容），其余全部透传真实 fetch，
 * 所以 home / list / detail / playback 打的都是 91porna.com 的真实页面。
 *
 * 成人源：manifest meta.mature=true ⇒ 导入必须 adultEnabled: true。
 * 上游 A/B 不稳，验收要求连跑 3 遍都绿：
 *   for i in 1 2 3; do node scripts/e2e-91porna.mjs || exit 1; done
 *
 *   PPP_RUNTIME=/path/to/ppp/dist/esm/index.js node scripts/e2e-91porna.mjs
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
const MANIFEST_URL = `${ORIGIN}/91porna.json`;
const PLUGIN_URL = `${ORIGIN}/plugins/91porna.vod.js`;

const DESKTOP_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const manifestText = await readFile(new URL('../91porna.json', import.meta.url), 'utf8');
const pluginText = await readFile(new URL('../plugins/91porna.vod.js', import.meta.url), 'utf8');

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

/** 真实请求：本机出口 tun 偶发 TLS 抖动，单次失败隔 2.5s 重试两次再判。 */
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

/** 播放链路证明：master.m3u8 → 子 playlist → 首分片（206/200 且字节 >0），顺带验 AES key。 */
async function proveHls(label, playback) {
  assert.ok(playback.streams.length >= 1, `${label} 必须给出播放流`);
  assert.equal(playback.streams.length, 1, `${label} 应为单流，实际 ${playback.streams.length}`);
  const stream = playback.streams[0];
  const headers = { ...(stream.headers && typeof stream.headers === 'object' ? stream.headers : {}) };
  assert.match(stream.url, /^https:\/\//, '播放地址必须 https');
  assert.equal(stream.format, 'hls');
  assert.equal(stream.codec, 'h264');
  assert.ok(stream.url.includes('auth_key='), `${label} 播放地址必须带 auth_key：${stream.url}`);
  log(`${label}PBAK`, `streams=${playback.streams.length} label=${stream.label} ` +
    `host=${new URL(stream.url).host} headers=${Object.keys(headers).join(',') || '-'}`);

  const master = await getWithRetry(stream.url, headers);
  const masterText = await master.text();
  assert.equal(master.status, 200, `${label} master.m3u8 必须 200，实际 ${master.status}`);
  log(`${label}MASTER`, `status=${master.status} bytes=${Buffer.byteLength(masterText)} ` +
    `variants=${masterText.split('\n').filter(l => l.startsWith('#EXT-X-STREAM-INF')).length}`);

  const isMaster = masterText.includes('#EXT-X-STREAM-INF');
  const variantUrl = isMaster
    ? new URL(masterText.split('\n').map(l => l.trim()).find(l => l && !l.startsWith('#')), stream.url).href
    : stream.url;
  const variant = isMaster ? await getWithRetry(variantUrl, headers) : master;
  const variantText = isMaster ? await variant.text() : masterText;
  assert.equal(variant.status, 200, `${label} 子 playlist 必须 200，实际 ${variant.status}`);

  const segmentLine = variantText.split('\n').map(l => l.trim()).find(l => l && !l.startsWith('#'));
  assert.ok(segmentLine, `${label} 子 playlist 里没有分片地址`);
  const segmentUrl = new URL(segmentLine, variantUrl).href;
  let segmentRes = await getWithRetry(segmentUrl, headers, { headers: { Range: 'bytes=0-65535' } });
  let segmentBytes = (await segmentRes.arrayBuffer()).byteLength;
  if (segmentRes.status !== 206) {
    segmentRes = await getWithRetry(segmentUrl, headers);
    segmentBytes = (await segmentRes.arrayBuffer()).byteLength;
  }
  log(`${label}SEGMENT`, `status=${segmentRes.status} bytes=${segmentBytes} ` +
    `host=${new URL(segmentUrl).host} aes=${variantText.includes('#EXT-X-KEY')}`);
  assert.ok([200, 206].includes(segmentRes.status), `${label} 分片必须 200/206，实际 ${segmentRes.status}`);
  assert.ok(segmentBytes > 0, `${label} 分片字节必须 >0`);

  // AES-128 key（如果有）：带同一套头再取一次，必须 200 且非空。
  const keyMatch = /#EXT-X-KEY:[^\n]*URI="([^"]+)"/.exec(variantText);
  if (keyMatch) {
    const keyUrl = new URL(keyMatch[1], variantUrl).href;
    const keyRes = await getWithRetry(keyUrl, headers);
    const keyBytes = (await keyRes.arrayBuffer()).byteLength;
    assert.equal(keyRes.status, 200, `${label} AES key 必须 200，实际 ${keyRes.status}`);
    assert.ok(keyBytes > 0, `${label} AES key 字节必须 >0`);
    log(`${label}KEY`, `status=${keyRes.status} bytes=${keyBytes}`);
  }
  return { stream, masterStatus: master.status, segmentStatus: segmentRes.status, segmentBytes };
}

const rt = new PppRuntime({
  fetchImpl,
  isolation: 'none',
  adultEnabled: true,
  // 插件声明 detail/media 各 15000；宿主默认 media 只有 5000，这里按真实场景给足 20s。
  defaultTimeouts: { detail: 20000, media: 20000 },
  // 宿主默认把同一 (peer/item/episode/codecs) 的播放结果去重 30s。本脚本要验证
  // 「播放地址绝不缓存」，所以关掉宿主这层去重窗口，让第二次 playback 真的重取地址。
  mediaDedupeMs: 0,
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
  `mature=${entry.mature ?? '-'}`);
assert.equal(entry.id, '91porna.vod');
assert.equal(entry.versionMismatch, undefined);

// ── 2. import（adultEnabled:true + 二次确认） ────────────────────────────────
const peers = await rt.import(preview, [entry.id], { confirmActivation: true, adultEnabled: true });
assert.equal(peers.length, 1);
const peer = peers[0];
log('IMPORT', `peerId=${peer.id} protocol=${peer.protocol} enabled=${rt.isPeerEnabled(peer.id)} ` +
  `capabilities=${peer.capabilities ? Object.keys(peer.capabilities).join('/') : '-'}`);
assert.equal(rt.isPeerEnabled(peer.id), true);

// ── 3. home：两区（AI短剧 / 短视频） ─────────────────────────────────────────
const homeStarted = Date.now();
const home = await rt.home({ peerId: peer.id });
const homeElapsed = Date.now() - homeStarted;
assert.equal(home.sections.length, 2, `首页应有 2 个分区，实际 ${home.sections.length}`);
const [aiSection, shortSection] = home.sections;
assert.equal(aiSection.id, 'ai');
assert.equal(aiSection.title, 'AI短剧');
assert.equal(shortSection.id, 'short');
assert.equal(shortSection.title, '短视频');
for (const section of home.sections) {
  assert.ok(section.items.length >= 1, `分区 ${section.id} 不能为空`);
}
assert.ok(aiSection.items.every(item => item.id.startsWith('ai:')), '短剧条目必须是 ai: 前缀');
assert.ok(shortSection.items.every(item => item.id.startsWith('ms:')), '短视频条目必须是 ms: 前缀');
log('HOME', `sections=${home.sections.length} items=${home.sections.map(s => s.items.length).join('/')} ` +
  `elapsed=${homeElapsed}ms`);
console.log(`          · 短剧首条 ${aiSection.items[0].id} ${aiSection.items[0].title}`);
console.log(`          · 短视频首条 ${shortSection.items[0].id} ${shortSection.items[0].title}`);

// ── 3b. App 分类页的真实调用路径：categories → catalog（不带 categoryId）──────────
// App 分类页首屏就是 `rt.catalog({ peerId })`，runtime 会把缺省 categoryId 镇定为 'all'。
// 这条路径以前没验 ⇒ 插件缺 'all' 分支时会「未知分类」失败并熔断，而 e2e 依然全绿。
const categories = await rt.categories({ peerId: peer.id });
assert.ok(categories.categories.length >= 1, `分类数应 ≥1，实际 ${categories.categories.length}`);
const categoryIds = categories.categories.map(category => category.id);
log('CATEGORIES', `count=${categories.categories.length} ids=${categoryIds.join(',')}`);
assert.ok(categoryIds.includes('ai'), '分类里必须有 ai');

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

// 前 2 个真实类别各取一页（防「只有 all 能用」）：sort 取该类别自己声明的第一个。
for (const category of categories.categories.slice(0, 2)) {
  await sleep(200);
  const sort = category.sorts && category.sorts[0] ? category.sorts[0].id : undefined;
  const page = await rt.catalog({ peerId: peer.id, categoryId: category.id, sort });
  assert.ok(page.page.items.length >= 1, `分类 ${category.id} 第 1 页不能为空`);
  log(`CATALOG(${category.id})`, `items=${page.page.items.length} sort=${sort ?? '-'} ` +
    `next=${page.page.next ?? 'null'} 首条=${page.page.items[0].id}`);
}

// 客户端真实排序词表（LunaBox SortKey = new | hot | name）：三种都必须出页，绝不 INVALID_ARGUMENT。
// sort 只是 UI 偏好，未知值必须宽容回退（历史上 'new' 被严格校验打成 INVALID_ARGUMENT，整页挂掉）。
for (const s of ['new', 'hot', 'name']) {
  await sleep(200);
  const r = await rt.catalog({ peerId: peer.id, categoryId: 'ai', sort: s });
  assert.ok(r.page.items.length >= 1, `sort=${s} 必须出页`);
  log(`CATALOG(ai@${s})`, `items=${r.page.items.length} next=${r.page.next ?? 'null'} ` +
    `首条=${r.page.items[0].id}`);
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

// ── 4. listSection：两区第 2 页都必须拿到与第 1 页不同的条目 ─────────────────
async function proveSecondPage(sectionId, section) {
  const page1 = await rt.listSection(sectionId, null, { peerId: peer.id });
  assert.ok(page1.page.items.length >= 1, `${sectionId} 第 1 页不能为空`);
  assert.ok(page1.page.next, `${sectionId} 第 1 页必须给出游标`);
  const page2 = await rt.listSection(sectionId, page1.page.next, { peerId: peer.id });
  assert.ok(page2.page.items.length >= 1, `${sectionId} 第 2 页不能为空`);
  const ids1 = new Set(page1.page.items.map(item => item.id));
  const fresh = page2.page.items.filter(item => !ids1.has(item.id));
  assert.ok(fresh.length > 0, `${sectionId} 第 2 页应包含与第 1 页不同的条目`);
  assert.ok(
    page2.page.items.every(item => item.id.split(':')[0] === section.items[0].id.split(':')[0]),
    `${sectionId} 第 2 页条目命名空间必须一致`,
  );
  log(`LIST#${sectionId}`, `p1=${page1.page.items.length} p2=${page2.page.items.length} ` +
    `新条目=${fresh.length} next=${page2.page.next ? '有' : 'null'}`);
  return page2.page.items[0];
}

const aiItem = await proveSecondPage('ai', aiSection);
await sleep(200);
const msItem = await proveSecondPage('short', shortSection);

// ── 5. detail：短剧（多集）与短视频（单集）各一 ─────────────────────────────
async function proveDetail(item, expectMultiEpisode) {
  const letter = itemLetter(peer.id, item.id);
  const urn = `ppp://${letter}/${peer.id}/${item.id}`;
  assert.equal(letter, localPickLetter(peer.id, item.id), 'runtime pickLetter 与本地等价实现不一致');
  const started = Date.now();
  const detail = await rt.detail(urn);
  const elapsed = Date.now() - started;
  const episodes = detail.playlists.flatMap(list => list.episodes);
  assert.equal(detail.id, item.id);
  assert.ok(detail.title && detail.title.length > 0, '详情必须有标题');
  assert.ok(detail.cover && detail.cover.startsWith('https://'), '详情必须有 https 封面');
  assert.ok(episodes.length >= 1, '详情必须有剧集');
  if (expectMultiEpisode) assert.ok(episodes.length > 1, `短剧应为多集，实际 ${episodes.length}`);
  else assert.equal(episodes.length, 1, `短视频应为单集，实际 ${episodes.length}`);
  log(`DETAIL`, `elapsed=${elapsed}ms id=${detail.id} title=${JSON.stringify(detail.title)} ` +
    `episodes=${episodes.length} total=${detail.totalEpisodes ?? '-'} ` +
    `playlist=${detail.playlists[0].id}/${detail.playlists[0].label}`);
  return { item, detail, episodes };
}

const aiDetail = await proveDetail(aiItem, true);
await sleep(200);
const msDetail = await proveDetail(msItem, false);

// ── 6. playback：短剧第 1 集 + 短视频正片 ───────────────────────────────────
const aiPlayback = await rt.playback({
  peerId: peer.id,
  itemId: aiDetail.item.id,
  episodeId: aiDetail.episodes[0].id,
});
const aiProof = await proveHls('AI', aiPlayback);

await sleep(200);
const msPlayback = await rt.playback({
  peerId: peer.id,
  itemId: msDetail.item.id,
  episodeId: msDetail.episodes[0].id,
});
const msProof = await proveHls('MS', msPlayback);

// ── 7. 播放地址不缓存：再播一次必须重新签一份（或至少同页重取） ──────────────
const before = seen.other;
const again = await rt.playback({
  peerId: peer.id,
  itemId: msDetail.item.id,
  episodeId: msDetail.episodes[0].id,
});
assert.ok(seen.other > before, '播放地址不许缓存，必须重新打上游取地址');
assert.ok(again.streams[0].url.includes('auth_key='));

log('E2E OK', `manifest=${seen.manifest} plugin=${seen.plugin} 透传真实请求=${seen.other} ` +
  `ai(master=${aiProof.masterStatus} seg=${aiProof.segmentStatus}/${aiProof.segmentBytes}B) ` +
  `ms(master=${msProof.masterStatus} seg=${msProof.segmentStatus}/${msProof.segmentBytes}B)`);
