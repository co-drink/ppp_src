#!/usr/bin/env node
/**
 * check-readme-sources.mjs — 校验根 README 的「媒体源总表」与仓内清单一一对应。
 *
 *   清单来源：
 *     - L1：仓根 `*.json` 且顶层含 `plugins[]`
 *     - L0：`lv0/<name>/dist/*.json` 且顶层含 `items[]`
 *   断言：
 *     1. 每份清单的相对路径（POSIX 形式）在 README.md 里出现至少一次；
 *     2. README 里形如 [\w./-]+\.json 的仓内路径引用，必须指向仓内清单，
 *        或落在 `plugins/` / `fixtures/` 下（防表里写一个已不存在的源）。
 *
 *   node scripts/check-readme-sources.mjs
 */
import { readFile, readdir } from 'node:fs/promises';
import { join, resolve, dirname, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const README = join(ROOT, 'README.md');

/** 仓内基础设施文件，允许在 README 里被提及，但不属于「源清单」。 */
const NON_MANIFEST_OK = new Set(['package.json', 'package-lock.json']);
/** 非「源清单」的仓内目录：统计侧车、schema 副本、fixture —— README 可以提到，但不是源。 */
const NON_MANIFEST_DIRS = ['stats/', 'schemas/', 'plugins/', 'fixtures/'];

const toPosix = (p) => p.split(sep).join('/');

async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

/** 收集清单：仓根 L1 + lv0/<peer>/dist L0。 */
async function collectManifests() {
  const found = [];
  for (const entry of await readdir(ROOT, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    if (NON_MANIFEST_OK.has(entry.name)) continue;
    const doc = await readJson(join(ROOT, entry.name));
    if (doc && Array.isArray(doc.plugins)) {
      found.push({ rel: entry.name, kind: 'L1', doc });
    }
  }

  const lv0Dir = join(ROOT, 'lv0');
  let peers = [];
  try {
    peers = await readdir(lv0Dir, { withFileTypes: true });
  } catch {
    peers = [];
  }
  for (const peer of peers) {
    if (!peer.isDirectory()) continue;
    const distDir = join(lv0Dir, peer.name, 'dist');
    let files = [];
    try {
      files = await readdir(distDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const file of files) {
      if (!file.isFile() || !file.name.endsWith('.json')) continue;
      const full = join(distDir, file.name);
      const doc = await readJson(full);
      if (doc && Array.isArray(doc.items)) {
        found.push({ rel: toPosix(relative(ROOT, full)), kind: 'L0', doc });
      }
    }
  }

  found.sort((a, b) => a.rel.localeCompare(b.rel));
  return found;
}

const manifests = await collectManifests();
if (!manifests.length) {
  console.error('README SOURCES FAIL  仓内没有找到任何清单（L1 plugins[] / L0 items[]）');
  process.exit(1);
}

let readme;
try {
  readme = await readFile(README, 'utf8');
} catch {
  console.error(`README SOURCES FAIL  读不到 ${toPosix(relative(ROOT, README))}`);
  process.exit(1);
}

/** README 里所有 `.json` 路径候选。订阅地址整条 URL 先剥掉，只留仓内路径引用。 */
const scanText = readme.replace(/https?:\/\/\S+/g, ' ');
const tokens = [...new Set(scanText.match(/[\w./-]+\.json/g) ?? [])];

const manifestRels = manifests.map((m) => m.rel);
const isManifestRef = (token) => manifestRels.some((rel) => token === rel || token.endsWith(`/${rel}`));
const isOtherRepoPath = (token) =>
  NON_MANIFEST_DIRS.some((d) => token.startsWith(d)) || NON_MANIFEST_OK.has(token);

const missing = manifestRels.filter((rel) => !tokens.some((t) => t === rel || t.endsWith(`/${rel}`)));
const extras = tokens.filter((t) => !isManifestRef(t) && !isOtherRepoPath(t));

let failed = false;
if (missing.length) {
  failed = true;
  console.error(`README SOURCES FAIL  总表缺 ${missing.length} 个源（清单路径未在 README 出现）：`);
  for (const rel of missing) console.error(`- 缺：${rel}`);
}
if (extras.length) {
  failed = true;
  console.error(`README SOURCES FAIL  README 引用了 ${extras.length} 处仓内不存在的清单 / 路径：`);
  for (const token of extras) console.error(`- 多：${token}`);
}

if (failed) process.exit(1);

const detail = manifests.map((m) => `${m.rel}（${m.kind}）`).join('，');
console.log(`README SOURCES OK  共 ${manifests.length} 个源：${detail}`);
