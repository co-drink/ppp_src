/**
 * emit.test.mjs — 编译规则与唯一性。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { parseM3U } from '../src/parse-m3u.mjs';
import { emitPPP, slugify, normalizeUrl, uniqueIds } from '../src/emit-ppp.mjs';

const fixture = readFileSync(new URL('./fixtures/ipv6.m3u', import.meta.url), 'utf8');
const channels = parseM3U(fixture);
const doc = emitPPP(channels, { now: new Date('2026-12-03T00:00:00.000Z') });

const ID_RE = /^[^\s/?#]+$/;

test('产物包含全部 82 个频道（不因 http 明文而丢弃）', () => {
  assert.equal(doc.items.length, 82);
  assert.equal(doc.items.length, channels.length);
});

test('item id 全局唯一且符合 schema 模式', () => {
  const ids = doc.items.map((i) => i.id);
  const set = new Set(ids);
  assert.equal(set.size, ids.length, `存在重复 id：${ids.filter((x, i) => ids.indexOf(x) !== i)}`);
  for (const id of ids) {
    assert.ok(id.length >= 1 && id.length <= 128, id);
    assert.ok(ID_RE.test(id), `id 含空白或 / ? #：${id}`);
  }
  // tvg-name 冲突（CCTV5 出现两次）→ 追加 -2
  assert.ok(set.has('cctv5'));
  assert.ok(set.has('cctv5-2'));
});

test('slugify：小写、去符号、保留中文；空结果由调用方兜底', () => {
  assert.equal(slugify('CCTV-5+'), 'cctv5');
  assert.equal(slugify('北京卫视'), '北京卫视');
  assert.equal(slugify('!!'), '');
  assert.deepEqual(uniqueIds(['a', 'a', 'a']), ['a', 'a-2', 'a-3']);
});

test('type/tags/categoryIds/cover 符合映射规则', () => {
  const groups = new Set();
  for (const it of doc.items) {
    assert.equal(it.type, 'channel');
    assert.equal(it.tags.length, 3);
    const [group, scheme, ipv6] = it.tags;
    assert.equal(ipv6, 'ipv6');
    assert.ok(['http', 'https'].includes(scheme), scheme);
    assert.equal(it.categoryIds.length, 1);
    groups.add(group);
    // cover 仅 https
    if (it.cover) assert.ok(it.cover.startsWith('https://'), it.cover);
    // 直播源不需要集数字段
    assert.equal(it.episodeCount, undefined);
    assert.equal(it.totalEpisodes, undefined);
    assert.equal(it.metadata, undefined);
  }
  assert.equal(groups.size, 4);
});

test('http 明文的 tvg-logo 会被丢弃（不伪装成 https）', () => {
  const chs = [
    { attrs: { 'tvg-name': 'T1', 'tvg-logo': 'http://example.com/a.png', 'group-title': 'G' }, title: 'T1', url: 'http://[::1]/a.m3u8' },
    { attrs: { 'tvg-name': 'T2', 'tvg-logo': 'https://example.com/b.png', 'group-title': 'G' }, title: 'T2', url: 'https://example.com/b.m3u8' },
  ];
  const d = emitPPP(chs, { now: new Date('2026-12-03T00:00:00.000Z') });
  assert.equal(d.items[0].cover, undefined);
  assert.equal(d.items[1].cover, 'https://example.com/b.png');
});

test('按规范化 URL 去重；丢弃非 http(s) 与空 URL', () => {
  const chs = [
    { attrs: { 'tvg-name': 'D1', 'group-title': 'G' }, title: 'D1', url: 'https://example.com/x.m3u8?' },
    { attrs: { 'tvg-name': 'D2', 'group-title': 'G' }, title: 'D2', url: 'https://example.com/x.m3u8' },
    { attrs: { 'tvg-name': 'D3', 'group-title': 'G' }, title: 'D3', url: 'rtmp://example.com/y' },
    { attrs: { 'tvg-name': 'D4', 'group-title': 'G' }, title: 'D4', url: '' },
    { attrs: { 'tvg-name': 'D5', 'group-title': 'G' }, title: 'D5', url: 'https://example.com/z.m3u8' },
  ];
  const d = emitPPP(chs, { now: new Date('2026-12-03T00:00:00.000Z') });
  assert.deepEqual(d.items.map((i) => i.id), ['d1', 'd5']);
  // 写入产物的 URL 已去掉空 query
  assert.equal(d.items[0].playlists[0].episodes[0].urls[0].url, 'https://example.com/x.m3u8');
  assert.equal(normalizeUrl('http://[::1]:6610/a.m3u8?'), 'http://[::1]:6610/a.m3u8');
});

test('playlist / episode / url 结构固定且 label 正确', () => {
  for (const it of doc.items) {
    assert.equal(it.playlists.length, 1);
    const pl = it.playlists[0];
    assert.equal(pl.id, 'live');
    assert.equal(pl.kind, 'main');
    assert.equal(pl.label, '直播');
    assert.equal(pl.episodes.length, 1);
    const ep = pl.episodes[0];
    assert.equal(ep.id, 'live');
    assert.equal(ep.index, 1);
    assert.equal(ep.label, '直播');
    assert.equal(ep.urls.length, 1);
    assert.equal(ep.urls[0].format, 'hls');
    const want = ep.urls[0].url.startsWith('http://[') ? '移动IPv6' : 'CDN';
    assert.equal(ep.urls[0].label, want);
  }
  const labels = doc.items.map((i) => i.playlists[0].episodes[0].urls[0].label);
  assert.equal(labels.filter((l) => l === '移动IPv6').length, 55);
  assert.equal(labels.filter((l) => l === 'CDN').length, 27);
});

test('根字段：ppp/peer/next/generatedAt/categories', () => {
  assert.equal(doc.ppp, '0.2');
  assert.equal(doc.next, null);
  assert.equal(doc.generatedAt, '2026-12-03T00:00:00.000Z');
  assert.deepEqual(doc.peer, {
    id: 'fanmingming-iptv',
    name: 'fanmingming 直播源（IPv6）',
    contentType: 'live',
    mature: false,
    description: '上游 fanmingming/live 的 IPv6 直播线路，共 82 个频道',
  });
  assert.deepEqual(
    doc.categories.map((c) => [c.id, c.label]),
    [['央视频道', '央视频道'], ['卫视频道', '卫视频道'], ['浙江频道', '浙江频道'], ['内蒙频道', '内蒙频道']],
  );
  // 分类 id 与条目 categoryIds 一致
  const catIds = new Set(doc.categories.map((c) => c.id));
  for (const it of doc.items) for (const cid of it.categoryIds) assert.ok(catIds.has(cid), cid);
});
