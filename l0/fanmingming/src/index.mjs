#!/usr/bin/env node
/**
 * index.mjs — 入口：拉取 → 解析 → 生成 → 校验 → 写盘。
 *
 * 失败语义（硬性）：
 * - 上游全挂 / 解析为空 / schema 校验不过 → 不写盘、保留旧 dist、退出码非 0。
 * - 绝不用空列表或未校验的文档覆盖已有产物。
 *
 * 用法：
 *   node src/index.mjs [--input <file.m3u>] [--out <file.json>]
 *                      [--sources <url,url>] [--timeout <ms>]
 * 环境变量等价项：PPP_INPUT / PPP_OUT / PPP_SOURCES / PPP_TIMEOUT_MS
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { fetchUpstream, DEFAULT_SOURCES } from './fetch-upstream.mjs';
import { parseM3U } from './parse-m3u.mjs';
import { emitPPP } from './emit-ppp.mjs';
import { validateDoc } from './validate.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SCHEMA_PATH = resolve(ROOT, 'schemas/ppp-static.schema.json');
const DEFAULT_OUT = resolve(ROOT, 'dist/tv.json');

export function parseArgs(argv) {
  const args = { input: process.env.PPP_INPUT || '', out: process.env.PPP_OUT || DEFAULT_OUT, sources: '', timeout: 0 };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--input') args.input = argv[++i] || '';
    else if (a === '--out') args.out = argv[++i] || DEFAULT_OUT;
    else if (a === '--sources') args.sources = argv[++i] || '';
    else if (a === '--timeout') args.timeout = Number(argv[++i]) || 0;
    else if (a === '--help' || a === '-h') args.help = true;
    else throw new Error(`未知参数：${a}`);
  }
  if (!args.sources && process.env.PPP_SOURCES) args.sources = process.env.PPP_SOURCES;
  if (!args.timeout && process.env.PPP_TIMEOUT_MS) args.timeout = Number(process.env.PPP_TIMEOUT_MS) || 0;
  if (args.sources) args.sources = args.sources.split(',').map((s) => s.trim()).filter(Boolean);
  else args.sources = DEFAULT_SOURCES;
  return args;
}

export async function run(argv = []) {
  const args = parseArgs(argv);

  // ---- 1. 取源（本地文件优先；否则主站→镜像1→镜像2）----
  let text;
  let origin;
  if (args.input) {
    text = readFileSync(resolve(args.input), 'utf8');
    origin = `local:${args.input}`;
    console.log(`[1/4] 读取本地源 ${origin}`);
  } else {
    console.log(`[1/4] 拉取上游（${args.sources.length} 个源，单次 ≤20s）…`);
    const got = await fetchUpstream({ sources: args.sources, timeoutMs: args.timeout || undefined });
    text = got.text;
    origin = got.source;
    console.log(`      命中：${origin}（${Buffer.byteLength(text, 'utf8')} 字节）`);
  }

  // ---- 2. 解析 ----
  const channels = parseM3U(text);
  console.log(`[2/4] 解析出 ${channels.length} 个频道条目`);
  if (channels.length === 0) {
    throw new Error('解析结果为空，拒绝生成/覆盖产物');
  }

  // ---- 3. 生成 ----
  const doc = emitPPP(channels, { now: new Date() });
  const groupCount = doc.categories.length;
  console.log(`[3/4] 生成文档：items=${doc.items.length} categories=${groupCount} ppp=${doc.ppp}`);

  // ---- 4. 校验（不过则不写盘）----
  const err = validateDoc(doc, SCHEMA_PATH);
  if (err) {
    throw new Error(`schema 校验失败，拒绝写盘：\n${err}`);
  }
  console.log(`[4/4] schema 校验通过：${SCHEMA_PATH}`);

  const outPath = resolve(args.out);
  const existed = existsSync(outPath);
  // 幂等：内容除 generatedAt 外与旧产物一致时，沿用旧时间戳；序列化后与旧产物
  // 字节相同则跳过写盘。否则每次构建都会因 new Date() 产生一次无意义的 dist 提交。
  let payload = `${JSON.stringify(doc, null, 2)}\n`;
  if (existed) {
    const prevRaw = readFileSync(outPath, 'utf8');
    try {
      const prev = JSON.parse(prevRaw);
      const { generatedAt: _prevTs, ...restPrev } = prev;
      const { generatedAt: _newTs, ...restNew } = doc;
      if (JSON.stringify(restPrev) === JSON.stringify(restNew)) {
        payload = `${JSON.stringify({ ...doc, generatedAt: prev.generatedAt }, null, 2)}\n`;
      }
    } catch {
      /* 旧产物不是合法 JSON：按新产物覆盖 */
    }
    if (payload === prevRaw) {
      console.log(`产物无变化，跳过写盘 — ${outPath}`);
      return { outPath, doc, origin };
    }
  }
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, payload, 'utf8');
  console.log(`已写入 ${outPath}${existed ? '（覆盖旧产物）' : '（新建）'} — ${doc.items.length} 条 / ${Buffer.byteLength(JSON.stringify(doc), 'utf8')} 字节(JSON)`);
  return { outPath, doc, origin };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  run(process.argv.slice(2)).catch((e) => {
    console.error(`\n✖ 构建失败：${e.message}`);
    if (e.errors) console.error(e.errors.join('\n'));
    console.error('旧产物已保留（未写盘）。');
    process.exitCode = 1;
  });
}
