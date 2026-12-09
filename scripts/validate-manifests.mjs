#!/usr/bin/env node
/**
 * validate-manifests.mjs — 遍历仓内所有 PPP 清单 JSON（顶层含 `plugins[]` 的 .json），
 * 用 PPP 规范的 manifest schema（ajv draft 2020-12）逐个校验，并核对
 * 清单条目与插件模块 meta 的 id / version 是否一致（§2.5 / PPP-M-07）。
 *
 *   node scripts/validate-manifests.mjs
 *   PPP_MANIFEST_SCHEMA=/path/to/ppp-manifest.schema.json node scripts/validate-manifests.mjs
 *
 * schema 默认路径（相对仓根）：../ppp/docs/schemas/ppp-manifest.schema.json
 */
import { readFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, resolve, dirname, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const schemaPath = process.env.PPP_MANIFEST_SCHEMA
  || (existsSync(resolve(ROOT, 'schemas/ppp-manifest.schema.json'))
        ? resolve(ROOT, 'schemas/ppp-manifest.schema.json')  // 仓内副本（CI 用；ppp 仓为私有，CI 拉不到）
        : undefined)
  || process.argv[2]
  || resolve(ROOT, '../ppp/docs/schemas/ppp-manifest.schema.json');

if (!existsSync(schemaPath)) {
  console.error(`SCHEMA MISSING  ${schemaPath}（可用 PPP_MANIFEST_SCHEMA 覆盖）`);
  process.exit(1);
}
const schema = JSON.parse(await readFile(schemaPath, 'utf8'));
const ajv = new Ajv2020({ allErrors: true, strict: false });
const validate = ajv.compile(schema);

/** 跳过：版本库、依赖、L0 产物与自身 schema（L0 走 lv0/fanmingming 自己的校验）。 */
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'schemas', 'fixtures', 'test', 'tests']);
const SKIP_FILES = new Set(['package.json', 'package-lock.json']);

async function walk(dir, out = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') && entry.name !== '.github') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      await walk(full, out);
    } else if (entry.isFile() && entry.name.endsWith('.json') && !SKIP_FILES.has(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

const candidates = await walk(ROOT);
const manifests = [];
for (const file of candidates) {
  let doc;
  try {
    doc = JSON.parse(await readFile(file, 'utf8'));
  } catch {
    continue; // 不是清单（非 JSON 语义的普通 json）不在此处报错
  }
  if (doc && Array.isArray(doc.plugins)) manifests.push({ file, doc });
}

if (!manifests.length) {
  console.error('MANIFEST MISSING  仓内没有找到含 plugins[] 的清单 JSON');
  process.exit(1);
}

let failures = 0;
for (const { file, doc } of manifests) {
  const rel = relative(ROOT, file);
  const valid = validate(doc);
  if (!valid) {
    failures += 1;
    console.error(`MANIFEST INVALID  ${rel}`);
    for (const error of validate.errors ?? []) {
      console.error(`- ${error.instancePath || '/'} ${error.message}`);
    }
    continue;
  }
  console.log(`MANIFEST VALID  ${rel}  ${doc.plugins.length} plugin(s)  ← ${schemaPath}`);

  // 清单条目与插件模块 meta 一致性（schema 之外的硬检查）。
  for (const entry of doc.plugins) {
    if (!entry.url || /^https?:/i.test(entry.url)) continue; // 远端插件不在本仓核对
    const pluginPath = resolve(dirname(file), entry.url);
    if (!existsSync(pluginPath)) {
      failures += 1;
      console.error(`PLUGIN MISSING  ${rel} → ${entry.url}`);
      continue;
    }
    const mod = await import(pathToFileURL(pluginPath).href);
    if (!mod.meta) {
      failures += 1;
      console.error(`META MISSING  ${entry.url} 未导出 meta`);
      continue;
    }
    if (entry.id !== mod.meta.id) {
      failures += 1;
      console.error(`ID MISMATCH  ${rel}: manifest=${entry.id} meta=${mod.meta.id}`);
    }
    if (entry.version !== mod.meta.version) {
      failures += 1;
      console.error(`VERSION MISMATCH  ${rel}: manifest=${entry.version} meta=${mod.meta.version}`);
    }
    if (!failures) console.log(`META MATCH  ${rel}: ${mod.meta.id}@${mod.meta.version}`);
  }
}

if (failures) {
  console.error(`VALIDATE FAIL  ${failures} 处问题`);
  process.exit(1);
}
console.log(`VALIDATE OK  ${manifests.length} 份清单全部通过`);
