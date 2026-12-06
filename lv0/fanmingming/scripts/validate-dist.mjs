#!/usr/bin/env node
/**
 * validate-dist.mjs — 对已落盘的 dist/tv.json 做 schema 校验并打印统计。
 * 失败（文件缺失 / JSON 坏 / 校验不过）一律退出码非 0。
 */
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { validateDoc } from '../src/validate.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const distPath = resolve(process.env.PPP_DIST || process.argv[2] || resolve(ROOT, 'dist/tv.json'));
const schemaPath = resolve(ROOT, 'schemas/ppp-static.schema.json');

if (!existsSync(distPath)) {
  console.error(`✖ 找不到产物：${distPath}`);
  process.exit(1);
}

let doc;
try {
  doc = JSON.parse(readFileSync(distPath, 'utf8'));
} catch (err) {
  console.error(`✖ 产物不是合法 JSON：${distPath}\n  ${err.message}`);
  process.exit(1);
}

const err = validateDoc(doc, schemaPath);
if (err) {
  console.error(`✖ schema 校验失败：${distPath}\n${err}`);
  process.exit(1);
}

const byGroup = {};
for (const it of doc.items || []) {
  for (const cid of it.categoryIds || []) byGroup[cid] = (byGroup[cid] || 0) + 1;
}
console.log(`✔ ${distPath} 通过 ${schemaPath}`);
console.log(
  `  ppp=${doc.ppp} peer=${doc.peer.id} contentType=${doc.peer.contentType} items=${doc.items.length} categories=${doc.categories.length} next=${JSON.stringify(doc.next)} generatedAt=${doc.generatedAt}`,
);
console.log(`  分组：${Object.entries(byGroup).map(([k, v]) => `${k}=${v}`).join(' ')}`);
console.log(`  字节数：${Buffer.byteLength(JSON.stringify(doc), 'utf8')} (JSON) / ${(await import('node:fs')).statSync(distPath).size} (文件)`);
