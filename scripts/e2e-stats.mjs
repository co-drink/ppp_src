#!/usr/bin/env node
/**
 * 真实 E2E：`stats` 能力（规范 §5.15，v1.3 可选能力）。
 *
 * 用真实 PPP Runtime 加载本仓三个 L1 插件的**构建产物**，对真实上游调用 `rt.stats()`，
 * 逐条校验规范硬约束：
 *   - `asOf` / `items` / `episodes` / `dailyNew` / `confidence` 五个键必须出现；
 *   - `asOf` 必须带时区（`Z` 或 `±HH:MM`）；
 *   - 数值只能是「非负有限数」或 `null`（`null` ≠ `0`）；
 *   - 每个非 `null` 数值字段在 `confidence` 里必须有对应项，且值只能是 `exact` / `estimate`；
 *   - 单次 `stats.get` 的上游请求数 ≤ 6。
 *
 *   node scripts/e2e-stats.mjs
 *   PPP_RUNTIME=/path/to/ppp/packages/runtime/dist/esm/index.js node scripts/e2e-stats.mjs
 */
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const PPP_RUNTIME =
  process.env.PPP_RUNTIME || '/Users/kevin/bistro/ppp/packages/runtime/dist/esm/index.js';
const { PppRuntime } = await import(PPP_RUNTIME);

const ORIGIN = 'https://ppp-source.test';

/** 本仓的源 → { manifest, plugin, peerId }（构建产物，非源码）。 */
const SOURCES = [
  { key: 'bilibili', manifest: 'bilibili.json', plugin: 'plugins/bilibili.vod.js', peerId: 'bilibili.vod' },
  { key: 'pornhub', manifest: 'pornhub.json', plugin: 'plugins/pornhub.vod.js', peerId: 'pornhub.vod' },
  { key: '91porna', manifest: '91porna.json', plugin: 'plugins/91porna.vod.js', peerId: '91porna.vod' },
];

const read = name => readFile(new URL(`../${name}`, import.meta.url), 'utf8');

/** 只拦本仓的 manifest / plugin 两个 URL，其余全部透传真实网络（并计数）。 */
function makeFetch(fileMap) {
  const counters = { intercepted: 0, upstream: 0 };
  const impl = async (url, init) => {
    const target = String(url);
    const hit = fileMap.get(target);
    if (hit) {
      counters.intercepted += 1;
      return new Response(hit.body, {
        status: 200,
        headers: { 'content-type': hit.type },
      });
    }
    counters.upstream += 1;
    return fetch(target, init);
  };
  return { impl, counters };
}

const TZ = /(Z|[+-]\d{2}:\d{2})$/;
const NUMBER_KEYS = ['items', 'episodes', 'dailyNew'];

function assertStatsShape(stats, label) {
  for (const key of ['asOf', 'items', 'episodes', 'dailyNew', 'confidence']) {
    assert.ok(key in stats, `${label}: 缺键 ${key}`);
  }
  assert.match(String(stats.asOf), TZ, `${label}: asOf 必须带时区`);
  for (const key of NUMBER_KEYS) {
    const value = stats[key];
    assert.ok(
      value === null || (typeof value === 'number' && Number.isFinite(value) && value >= 0),
      `${label}: ${key} 必须是非负有限数或 null，实际 ${value}`,
    );
    if (value !== null) {
      assert.ok(
        stats.confidence && ['exact', 'estimate'].includes(stats.confidence[key]),
        `${label}: confidence.${key} 缺失或非法（${JSON.stringify(stats.confidence)}）`,
      );
    }
  }
}

let failures = 0;
for (const source of SOURCES) {
  const manifestText = await read(source.manifest);
  const pluginText = await read(source.plugin);
  const manifestUrl = `${ORIGIN}/${source.manifest}`;
  const pluginUrl = `${ORIGIN}/${source.plugin}`;
  const fileMap = new Map([
    [manifestUrl, { body: manifestText, type: 'application/json' }],
    [pluginUrl, { body: pluginText, type: 'text/javascript' }],
  ]);
  const { impl, counters } = makeFetch(fileMap);

  const runtime = new PppRuntime({ fetchImpl: impl, isolation: 'none' });
  try {
    const preview = await runtime.preview(manifestUrl);
    await runtime.import(preview, [preview.entries[0].id], { confirmActivation: true, adultEnabled: true });

    const result = await runtime.stats({ peerId: source.peerId });
    if (!result || result.available !== true) {
      console.log(`SKIP  ${source.key}: 运行时报告不可用（未实现 stats）`);
      continue;
    }
    assert.equal(result.peerId, source.peerId, `${source.key}: peerId 不符`);
    assertStatsShape(result.stats, source.key);
    assert.ok(counters.upstream <= 6, `${source.key}: 上游请求 ${counters.upstream} 次，超过 6 次预算`);

    const s = result.stats;
    const show = v => (v === null ? 'null' : v.toLocaleString('en-US'));
    console.log(
      `OK    ${source.key.padEnd(8)} items=${show(s.items).padStart(9)}  episodes=${show(s.episodes).padStart(7)}` +
        `  dailyNew=${show(s.dailyNew).padStart(6)}  asOf=${s.asOf}  上游请求=${counters.upstream}`,
    );
    console.log(
      `      confidence=${JSON.stringify(s.confidence)}  scope=${s.scope ?? '(缺省 all)'}` +
        (s.note ? `\n      note=${s.note}` : ''),
    );
  } catch (error) {
    failures += 1;
    console.log(`FAIL  ${source.key}: ${error.code || error.name}: ${error.message}`);
  }
}

if (failures) {
  console.error(`\n${failures} 个源失败`);
  process.exit(1);
}
console.log('\nSTATS-E2E OK');
