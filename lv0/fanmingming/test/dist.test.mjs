/**
 * dist.test.mjs — 产物真实落盘并真的通过 ajv + schema 校验。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { validateDoc } from '../src/validate.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = resolve(ROOT, 'dist/tv.json');
const SCHEMA = resolve(ROOT, 'schemas/ppp-static.schema.json');

test('dist/tv.json 存在且是合法 JSON', () => {
  assert.ok(existsSync(DIST), 'dist/tv.json 缺失，请先运行 npm run build');
  const doc = JSON.parse(readFileSync(DIST, 'utf8'));
  assert.equal(typeof doc, 'object');
  assert.ok(statSync(DIST).size > 1000);
});

test('产物通过 ajv（draft 2020-12）schema 校验', () => {
  const doc = JSON.parse(readFileSync(DIST, 'utf8'));
  const err = validateDoc(doc, SCHEMA);
  assert.equal(err, null, `schema 校验失败：\n${err}`);
});

test('校验器真的在工作：非法 generatedAt / 超量 items 会被拒', () => {
  const doc = JSON.parse(readFileSync(DIST, 'utf8'));
  assert.ok(validateDoc(doc, SCHEMA) === null, '基线应通过');

  const badDate = { ...doc, generatedAt: 'not-a-date' };
  assert.match(String(validateDoc(badDate, SCHEMA)), /date-time/, 'ajv-formats 未生效：generatedAt 未校验');

  const tooMany = { ...doc, items: Array.from({ length: 501 }, () => doc.items[0]) };
  assert.match(String(validateDoc(tooMany, SCHEMA)), /items/);

  const badId = { ...doc, items: [{ ...doc.items[0], id: 'bad id' }, ...doc.items.slice(1)] };
  assert.ok(validateDoc(badId, SCHEMA) !== null, '含空白的 id 必须被拒');
});

test('产物内容与 fixture 统计一致：82 条、4 分组、55 http / 27 https', () => {
  const doc = JSON.parse(readFileSync(DIST, 'utf8'));
  assert.equal(doc.ppp, '0.2');
  assert.equal(doc.next, null);
  assert.equal(doc.items.length, 82);
  assert.equal(doc.categories.length, 4);
  assert.ok(!Number.isNaN(Date.parse(doc.generatedAt)), 'generatedAt 必须是 ISO 8601');

  const ids = doc.items.map((i) => i.id);
  assert.equal(new Set(ids).size, ids.length, 'id 必须全局唯一');

  const scheme = { http: 0, https: 0 };
  const groups = {};
  for (const it of doc.items) {
    const url = it.playlists[0].episodes[0].urls[0].url;
    scheme[url.split(':')[0]] += 1;
    const cid = it.categoryIds[0];
    groups[cid] = (groups[cid] || 0) + 1;
    assert.equal(it.playlists[0].episodes[0].urls.length, 1);
  }
  assert.deepEqual(scheme, { http: 55, https: 27 });
  assert.deepEqual(groups, { 央视频道: 24, 卫视频道: 37, 内蒙频道: 13, 浙江频道: 8 });
});
