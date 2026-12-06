#!/usr/bin/env node
/**
 * check-schema-drift.mjs — 对比仓库内 schemas/ppp-static.schema.json 与上游 schema，
 * 漂移则输出 GitHub `::warning::` 注解并以退出码 1 告警（CI 中配合 continue-on-error 使用，
 * 告警但不阻断刷新）。上游不可达时输出 `::notice::` 并退出 0（无法比较，不误报）。
 *
 * 上游来源优先级：
 *   1. 环境变量 PPP_SCHEMA_UPSTREAM（本地路径或 http(s) URL）
 *   2. 远端：https://raw.githubusercontent.com/cloud-cottage/ppp/{main,master}/docs/schemas/ppp-static.schema.json
 *   3. 本机上游仓（**可选兜底**）：/Users/kevin/bistro/ppp/docs/schemas/ppp-static.schema.json
 *
 * 本机兜底已降级为可选：找不到就继续走远端 raw；连远端也拿不到就打 ::notice:: 退出 0。
 * 即使拿到的是本机副本且与本仓不一致，也只打 ::notice:: 退出 0 —— 绝不因为这条
 * 本机路径而红（它不是权威上游，只是无网时的便利副本）。
 */
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const LOCAL = resolve(ROOT, 'schemas/ppp-static.schema.json');
const LOCAL_FALLBACKS = ['/Users/kevin/bistro/ppp/docs/schemas/ppp-static.schema.json'];
const REMOTE_FALLBACKS = [
  'https://raw.githubusercontent.com/cloud-cottage/ppp/main/docs/schemas/ppp-static.schema.json',
  'https://raw.githubusercontent.com/cloud-cottage/ppp/master/docs/schemas/ppp-static.schema.json',
];

const isUrl = (s) => /^https?:\/\//i.test(s);

async function readUpstream() {
  const candidates = [];
  if (process.env.PPP_SCHEMA_UPSTREAM) candidates.push(process.env.PPP_SCHEMA_UPSTREAM);
  candidates.push(...REMOTE_FALLBACKS, ...LOCAL_FALLBACKS);

  const tried = [];
  for (const c of candidates) {
    try {
      if (isUrl(c)) {
        const res = await fetch(c, { signal: AbortSignal.timeout(15000) });
        if (!res.ok) {
          tried.push(`${c} → HTTP ${res.status}`);
          continue;
        }
        return { text: await res.text(), via: c };
      }
      if (existsSync(c)) return { text: readFileSync(c, 'utf8'), via: c, optional: LOCAL_FALLBACKS.includes(c) };
      tried.push(`${c} → 不存在`);
    } catch (err) {
      tried.push(`${c} → ${err.message}`);
    }
  }
  return { text: null, via: null, tried };
}

function firstDiff(a, b) {
  const la = a.split('\n');
  const lb = b.split('\n');
  const n = Math.max(la.length, lb.length);
  for (let i = 0; i < n; i += 1) {
    if (la[i] !== lb[i]) return { line: i + 1, local: la[i] ?? '<缺行>', upstream: lb[i] ?? '<缺行>' };
  }
  return null;
}

const localText = readFileSync(LOCAL, 'utf8');
const up = await readUpstream();

if (!up.text) {
  const msg = `上游 schema 不可达，跳过漂移检查（本地副本未受影响）：\n    ${(up.tried || []).join('\n    ')}`;
  console.log(`::notice::${msg}`);
  console.log(`ℹ ${msg}`);
  process.exit(0);
}

if (localText === up.text) {
  console.log(`✔ 与上游 schema 一致（来源：${up.via}）`);
  process.exit(0);
}

const d = firstDiff(localText, up.text);

// 本机可选兜底：只提示、不判红（权威比对请走 PPP_SCHEMA_UPSTREAM 或远端 raw）。
if (up.optional) {
  const msg = `本机可选兜底与本仓 schema 不一致（不判红）：${up.via}`
    + (d ? `，首个差异在第 ${d.line} 行` : '');
  console.log(`::notice::${msg}`);
  console.log(`ℹ ${msg}`);
  if (d) {
    console.log(`  本仓   : ${d.local}`);
    console.log(`  本机   : ${d.upstream}`);
  }
  process.exit(0);
}

const warn =
  `schema 漂移：本地 schemas/ppp-static.schema.json 与上游（${up.via}）不一致` +
  (d ? `，首个差异在第 ${d.line} 行` : '');
console.log(`::warning::${warn}`);
console.error(`✖ ${warn}`);
if (d) {
  console.error(`  本地   : ${d.local}`);
  console.error(`  上游   : ${d.upstream}`);
}
console.error('  处理：核对 docs/PPP.spec.md 后重新拷贝上游 schema 到 schemas/。');
process.exit(1);
