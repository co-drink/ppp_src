#!/usr/bin/env node
/**
 * build.mjs — 把 src/shared/plugin-kit.js + src/bilibili/core.js 拼成单文件产物
 * plugins/bilibili.vod.js（HPP 契约：零 import / 零 require）。
 *
 *   node scripts/build.mjs           # 重新生成产物
 *   node scripts/build.mjs --check   # 幂等闸：重新构建后与已入库产物逐字节比对，
 *                                    # 有 diff → exit 1；并打印两个 sha256
 *
 * 断言（任何一条不满足都 exit 1）：
 *   - 产物里 `^\s*import\s` 与 `require(` 命中数为 0；
 *   - `export const meta` 与 `export default` 各存在且仅各一处；
 *   - `meta.id` / `meta.version` 与 bilibili.json 的 plugins[0].id / .version 逐字一致
 *     （§2.5 / PPP-M-07：不一致会导致该条导入失败）；
 *   - 清单不含 pppVersion 字段（规范 v1.0.6 要求主版本 1，runtime 门禁只接受主版本 0，
 *     省略该字段是唯一同时满足两者的写法）。
 */
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const KIT = join(ROOT, 'src/shared/plugin-kit.js');
const CORE = join(ROOT, 'src/bilibili/core.js');
const OUT = join(ROOT, 'plugins/bilibili.vod.js');
const MANIFEST = join(ROOT, 'bilibili.json');

const sha256 = buf => createHash('sha256').update(buf).digest('hex');

/** 拼接：两段源文件原样首尾相接（kit 末尾与 core 开头都保证单个换行）。 */
async function compose() {
  const kit = (await readFile(KIT, 'utf8')).replace(/\s*$/, '\n');
  const core = (await readFile(CORE, 'utf8')).replace(/^\s*/, '');
  return kit + '\n' + core;
}

/** 对产物文本 + 清单做全部硬断言；返回 meta 便于打印。 */
async function assertArtifact(text, manifest) {
  const fail = msg => {
    console.error(`BUILD FAIL  ${msg}`);
    process.exit(1);
  };

  const importHits = text.match(/^\s*import\s/gm) || [];
  if (importHits.length) fail(`产物含 ${importHits.length} 处 import（HPP 要求零 import）`);
  const requireHits = text.match(/require\s*\(/g) || [];
  if (requireHits.length) fail(`产物含 ${requireHits.length} 处 require(（HPP 要求零 require）`);

  const metaExport = text.match(/export const meta\b/g) || [];
  if (metaExport.length !== 1) fail(`export const meta 应恰好 1 处，实际 ${metaExport.length}`);
  const defaultExport = text.match(/export default\b/g) || [];
  if (defaultExport.length !== 1) fail(`export default 应恰好 1 处，实际 ${defaultExport.length}`);

  if ('pppVersion' in manifest) {
    fail('bilibili.json 含 pppVersion 字段（规范 §2.7 要求主版本 1，runtime 门禁只接受 0，必须省略）');
  }
  const entry = manifest.plugins && manifest.plugins[0];
  if (!entry) fail('bilibili.json 缺少 plugins[0]');

  // 产物里读 meta：写入临时 data URL 动态 import，逐字核对 id / version。
  const mod = await import(
    `data:text/javascript;base64,${Buffer.from(text, 'utf8').toString('base64')}`
  );
  if (!mod.meta) fail('产物未导出 meta');
  if (mod.meta.id !== entry.id) {
    fail(`meta.id 与清单不一致（PPP-M-07）：meta=${mod.meta.id} manifest=${entry.id}`);
  }
  if (mod.meta.version !== entry.version) {
    fail(`meta.version 与清单不一致（PPP-M-07）：meta=${mod.meta.version} manifest=${entry.version}`);
  }
  return { id: mod.meta.id, version: mod.meta.version };
}

const check = process.argv.includes('--check');
const text = await compose();
const manifest = JSON.parse(await readFile(MANIFEST, 'utf8'));
const meta = await assertArtifact(text, manifest);
const built = Buffer.from(text, 'utf8');

if (check) {
  let onDisk;
  try {
    onDisk = await readFile(OUT);
  } catch {
    console.error(`BUILD FAIL  已入库产物缺失：${OUT}`);
    process.exit(1);
  }
  const a = sha256(built);
  const b = sha256(onDisk);
  console.log(`sha256(重建) ${a}  plugins/bilibili.vod.js`);
  console.log(`sha256(入库) ${b}  plugins/bilibili.vod.js`);
  if (a !== b || !built.equals(onDisk)) {
    console.error('BUILD FAIL  --check：重建产物与已入库产物不一致（src 改动后请运行 node scripts/build.mjs）');
    process.exit(1);
  }
  console.log(`BUILD OK  --check 幂等通过  ${meta.id}@${meta.version}  ${built.length} bytes`);
} else {
  await writeFile(OUT, built);
  console.log(`BUILD OK  plugins/bilibili.vod.js  ${meta.id}@${meta.version}  ${built.length} bytes  sha256=${sha256(built)}`);
}
