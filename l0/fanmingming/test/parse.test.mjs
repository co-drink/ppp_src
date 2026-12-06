/**
 * parse.test.mjs — 用本地真实快照 fixture 校验解析器。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { parseM3U, parseExtInf } from '../src/parse-m3u.mjs';

const fixturePath = new URL('./fixtures/ipv6.m3u', import.meta.url);
const fixture = readFileSync(fixturePath, 'utf8');
const channels = parseM3U(fixture);

test('fixture 解析出 82 个频道', () => {
  assert.equal(channels.length, 82);
});

test('四个分组计数正确：卫视频道 37 / 央视频道 24 / 内蒙频道 13 / 浙江频道 8', () => {
  const counts = {};
  for (const ch of channels) {
    const g = ch.attrs['group-title'];
    counts[g] = (counts[g] || 0) + 1;
  }
  assert.deepEqual(counts, { 卫视频道: 37, 央视频道: 24, 内蒙频道: 13, 浙江频道: 8 });
});

test('传输方式：http 55 / https 27', () => {
  const schemes = { http: 0, https: 0 };
  for (const ch of channels) {
    const s = ch.url.split(':')[0];
    schemes[s] += 1;
  }
  assert.deepEqual(schemes, { http: 55, https: 27 });
});

test('IPv6 字面量地址 55 条', () => {
  const ipv6 = channels.filter((c) => /^https?:\/\/\[[0-9a-fA-F:]+\]/.test(c.url));
  assert.equal(ipv6.length, 55);
  // 且全部是 http 明文
  for (const c of ipv6) assert.ok(c.url.startsWith('http://'), c.url);
});

test('每条都带 tvg-name / tvg-logo / group-title，且都有 URL', () => {
  for (const ch of channels) {
    assert.ok(ch.attrs['tvg-name'], `缺 tvg-name: ${ch.title}`);
    assert.ok(ch.attrs['tvg-logo'], `缺 tvg-logo: ${ch.title}`);
    assert.ok(ch.attrs['group-title'], `缺 group-title: ${ch.title}`);
    assert.ok(ch.url.length > 0, `缺 URL: ${ch.title}`);
  }
});

test('属性引号内逗号、标题内逗号、CRLF、空行都能正确处理', () => {
  const text =
    '#EXTM3U\r\n' +
    '#EXTINF:-1 tvg-name="A" group-title="第一组,带逗号",标题,含逗号\r\n' +
    'http://[::1]:8080/a.m3u8?\r\n' +
    '\r\n' +
    '#EXTINF:-1 tvg-name="B" group-title="第二组",普通标题 #EXTVLCOPT 等注释不应干扰\n' +
    'https://example.com/b.m3u8\n';
  const out = parseM3U(text);
  assert.equal(out.length, 2);
  assert.equal(out[0].attrs['group-title'], '第一组,带逗号');
  assert.equal(out[0].title, '标题,含逗号');
  assert.equal(out[0].url, 'http://[::1]:8080/a.m3u8?');
  assert.equal(out[1].title, '普通标题 #EXTVLCOPT 等注释不应干扰');
  assert.equal(out[1].url, 'https://example.com/b.m3u8');
});

test('缺失 URL 的 EXTINF 保留为空 URL（由 emit 决定丢弃）', () => {
  const out = parseM3U('#EXTM3U\n#EXTINF:-1 tvg-name="X",X\n#EXTINF:-1 tvg-name="Y",Y\nhttp://example.com/y.m3u8\n');
  assert.equal(out.length, 2);
  assert.equal(out[0].url, '');
  assert.equal(out[1].url, 'http://example.com/y.m3u8');
});

test('parseExtInf 兼容无属性写法', () => {
  const r = parseExtInf('#EXTINF:-1,纯标题');
  assert.equal(r.title, '纯标题');
  assert.deepEqual(r.attrs, {});
  assert.equal(parseExtInf('# not extinf'), null);
});
