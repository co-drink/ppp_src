#!/usr/bin/env node
/**
 * 真实环境冒烟：view → playurl → 对播放地址发 Range 请求。
 * 只读公开接口，不使用 Cookie / 登录态。
 *
 *   node scripts/smoke.mjs
 *   BILI_BVID=BV1xx411c7mD node scripts/smoke.mjs
 */
import assert from 'node:assert/strict';

const API = 'https://api.bilibili.com';
const BVID = process.env.BILI_BVID || 'BV1GJ411x7h7';
const HEADERS = {
  Referer: 'https://www.bilibili.com/',
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
};

async function getJson(path, query) {
  const url = new URL(API + path);
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, String(value));
  const response = await fetch(url, {
    headers: HEADERS,
    signal: AbortSignal.timeout(20000),
  });
  assert.ok(response.ok, `${path} HTTP ${response.status}`);
  const body = await response.json();
  assert.equal(body.code, 0, `${path} code=${body.code} message=${body.message}`);
  return body.data;
}

const view = await getJson('/x/web-interface/view', { bvid: BVID });
const page = Array.isArray(view.pages) && view.pages[0] ? view.pages[0] : null;
const cid = page ? page.cid : view.cid;
console.log(`VIEW    bvid=${view.bvid} cid=${cid} duration=${view.duration}s title=${view.title}`);

const play = await getJson('/x/player/playurl', { bvid: BVID, cid, qn: 64, fnval: 0 });
assert.ok(Array.isArray(play.durl) && play.durl.length > 0, 'playurl 没有 durl');
const stream = play.durl[0];
assert.match(stream.url, /^https:\/\//, '播放地址必须是 https');
console.log(`PLAYURL quality=${play.quality} format=${play.format} timelength=${play.timelength} host=${new URL(stream.url).host}`);

const range = await fetch(stream.url, {
  headers: { ...HEADERS, Range: 'bytes=0-100000' },
  signal: AbortSignal.timeout(30000),
});
const contentType = range.headers.get('content-type') || '';
const body = new Uint8Array(await range.arrayBuffer());
console.log(
  `RANGE   status=${range.status} content-type=${contentType} bytes=${body.length} content-range=${range.headers.get('content-range') || '-'}`,
);
assert.equal(range.status, 206, `期望 206 Partial Content，实际 ${range.status}`);
assert.match(contentType, /video/i, `content-type 不是视频：${contentType}`);
assert.ok(body.length > 0, 'Range 响应为空');

console.log(`SMOKE OK  ${BVID} / cid ${cid} / ${play.format} / ${body.length} bytes`);
