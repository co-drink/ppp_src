#!/usr/bin/env node
/**
 * 生成 `stats/index.json` —— 站点与播放器共用的**统计侧车**（旁路文件，不进清单内容哈希）。
 *
 * 为什么是「侧车文件」而不是 HTTP 服务：
 *   1. stats 若写进被 `sha256` 覆盖的清单，每天一变就会让所有导入地址的哈希失效
 *      （播放器报 `SHA256_MISMATCH`），所以必须旁路；
 *   2. 每源每天最多算 1 次（CR 硬约束），用 GitHub Action 定时跑 + commit 即可，
 *      不需要常驻服务、鉴权、限流与监控；
 *   3. 产出是可审计的（git 历史）且可 CDN 缓存；站点只做一次 GET。
 *
 * 口径（CR-源统计stats能力与日更口径 §2.1 / 规范 §5.15）：
 *   - `asOf` 必填且带时区；`items` / `episodes` / `dailyNew` 拿不到一律 `null`（禁止用 0 充数）；
 *   - `confidence` 逐字段 `exact` | `estimate`，`estimate` 不得伪装成 `exact`；
 *   - 单次 `stats` 对上游的请求 ≤ 6 次（由 runtime 计数，这里断言）；
 *   - 本次失败 → **保留上一次的条目**并标 `stale: true`（站点会标注「数据截至」）。
 *
 * 运行：
 *   node scripts/build-stats.mjs                       # CI：用 npm 上的 @ppp0/runtime
 *   PPP_RUNTIME=/path/to/ppp/packages/runtime/dist/esm/index.js node scripts/build-stats.mjs
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';

const RUNTIME_SPEC = process.env.PPP_RUNTIME || '@ppp0/runtime';
const { PppRuntime } = await import(
  RUNTIME_SPEC.startsWith('/') ? RUNTIME_SPEC : RUNTIME_SPEC
).catch(async (err) => {
  console.error(`[stats] 无法加载 runtime（${RUNTIME_SPEC}）：${err.message}`);
  process.exit(1);
});

const OUT = new URL('../stats/index.json', import.meta.url);
const ORIGIN = 'https://ppp-source.test';

/**
 * 本仓负责统计的源。`publicUrl` 必须与站点 `sources.url` **逐字一致**（站点按它精确匹配）。
 */
const SOURCES = [
  {
    key: 'bilibili',
    publicUrl: 'https://cdn.jsdelivr.net/gh/co-drink/ppp_src@main/bilibili.json',
    manifest: 'bilibili.json',
    plugin: 'plugins/bilibili.vod.js',
    peerId: 'bilibili.vod',
  },
  {
    key: 'pornhub',
    publicUrl: 'https://cdn.jsdelivr.net/gh/co-drink/ppp_src@main/pornhub.json',
    manifest: 'pornhub.json',
    plugin: 'plugins/pornhub.vod.js',
    peerId: 'pornhub.vod',
  },
  {
    key: '91porna',
    publicUrl: 'https://cdn.jsdelivr.net/gh/co-drink/ppp_src@main/91porna.json',
    manifest: '91porna.json',
    plugin: 'plugins/91porna.vod.js',
    peerId: '91porna.vod',
  },
  {
    // 跨仓源：CI 里先 checkout 到 vendor/ppp_bili_kn（见 workflow），本地也会自动 clone
    key: 'bili_kn',
    publicUrl: 'https://cdn.jsdelivr.net/gh/co-drink/ppp_bili_kn@main/manifest.json',
    manifest: 'vendor/ppp_bili_kn/manifest.json',
    plugin: 'vendor/ppp_bili_kn/bilibili-source.js',
    peerId: 'bilibili.vod',
  },
];


/** 本地跑时若没 vendor 目录，就从 GitHub 拉一份（CI 由 workflow 预先 checkout）。 */
async function ensureVendored() {
  const dir = new URL('../vendor/ppp_bili_kn/', import.meta.url);
  if (existsSync(new URL('manifest.json', dir))) return;
  const { spawnSync } = await import('node:child_process');
  const { mkdirSync } = await import('node:fs');
  mkdirSync(new URL('../vendor/', import.meta.url), { recursive: true });
  const r = spawnSync(
    'git',
    ['clone', '--depth', '1', 'https://github.com/co-drink/ppp_bili_kn.git', 'vendor/ppp_bili_kn'],
    { cwd: new URL('..', import.meta.url).pathname, stdio: 'inherit' }
  );
  if (r.status !== 0) console.warn('[stats] vendor clone 失败，该源将按失败处理');
}

const TZ = /(Z|[+-]\d{2}:\d{2})$/;
const NUM_KEYS = ['items', 'episodes', 'dailyNew', 'dailyNewEpisodes'];

const read = (name) => readFile(new URL(`../${name}`, import.meta.url), 'utf8');

async function readPrevious() {
  if (!existsSync(new URL(OUT))) return { sources: [] };
  try {
    return JSON.parse(await readFile(OUT, 'utf8'));
  } catch {
    return { sources: [] };
  }
}

/** 只拦本仓的 manifest / plugin 两个 URL，其余透传真实上游（并计数）。 */
function makeFetch(fileMap) {
  const counters = { upstream: 0 };
  const impl = async (url, init) => {
    const target = String(url);
    const hit = fileMap.get(target);
    if (hit) return new Response(hit.body, { status: 200, headers: { 'content-type': hit.type } });
    counters.upstream += 1;
    return fetch(target, init);
  };
  return { impl, counters };
}

/** 软校验：形状不对就当失败（保留上一份），绝不把坏数字写进侧车。 */
function validate(stats) {
  if (!stats || typeof stats !== 'object') return '响应不是对象';
  if (!TZ.test(String(stats.asOf ?? ''))) return 'asOf 缺失或没带时区';
  if (!stats.confidence || typeof stats.confidence !== 'object') return '缺 confidence';
  for (const key of NUM_KEYS) {
    const v = stats[key];
    if (v === undefined && key === 'dailyNewEpisodes') continue;
    if (v !== null && !(typeof v === 'number' && Number.isFinite(v) && v >= 0)) {
      return `${key} 非法（只能是 null 或非负数）`;
    }
    if (v !== null && v !== undefined && !['exact', 'estimate'].includes(stats.confidence[key])) {
      return `confidence.${key} 缺失或非法`;
    }
  }
  return null;
}

await ensureVendored();
const prev = await readPrevious();
const prevByUrl = new Map((prev.sources ?? []).map((s) => [s.url, s]));
const out = [];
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
    // peerId 以**运行时解析结果**为准（跨仓清单的 peer id 可能与 plugins[].id 不同，例如 kn.bilibili.vod）
    const peerId = preview.entries?.[0]?.peerId ?? preview.entries?.[0]?.id ?? source.peerId;
    await runtime.import(preview, [preview.entries[0].id], {
      confirmActivation: true,
      adultEnabled: true,
    });
    const result = await runtime.stats({ peerId });
    if (!result || result.available !== true) {
      throw new Error('插件未实现 stats');
    }
    const bad = validate(result.stats);
    if (bad) throw new Error(bad);
    if (counters.upstream > 6) throw new Error(`上游请求 ${counters.upstream} 次，超过 6 次预算`);

    const s = result.stats;
    // 插件给不出 dailyNew 时，用上一份 items 做差分——**只有间隔 ≥20 小时才算「今日」**
    // （两次运行挨得很近时，差值只是这十几分钟的新增，标成「今日 +N」就是编数）。
    let dailyNew = s.dailyNew ?? null;
    const confidence = { ...s.confidence };
    if (dailyNew === null) {
      const previous = prevByUrl.get(source.publicUrl);
      const prevItems = previous?.items ?? null;
      const prevAt = previous ? Date.parse(previous.capturedAt ?? previous.asOf ?? '') : NaN;
      const gapHours = Number.isFinite(prevAt) ? (Date.now() - prevAt) / 3_600_000 : 0;
      if (
        gapHours >= 20 &&
        typeof s.items === 'number' &&
        typeof prevItems === 'number' &&
        s.items >= prevItems
      ) {
        dailyNew = s.items - prevItems;
        confidence.dailyNew = 'estimate';
      }
    }

    out.push({
      url: source.publicUrl,
      key: source.key,
      asOf: s.asOf,
      items: s.items ?? null,
      episodes: s.episodes ?? null,
      dailyNew,
      dailyNewEpisodes: s.dailyNewEpisodes ?? null,
      confidence,
      scope: s.scope ?? 'all',
      note: s.note ?? null,
      upstreamRequests: counters.upstream,
      capturedAt: new Date().toISOString(),
    });
    console.log(
      `[stats] OK   ${source.key.padEnd(8)} items=${String(s.items ?? 'null').padStart(9)}` +
        ` dailyNew=${String(dailyNew ?? 'null').padStart(6)} upstream=${counters.upstream}`
    );
  } catch (err) {
    failures += 1;
    const previous = prevByUrl.get(source.publicUrl) ?? null;
    console.error(`[stats] FAIL ${source.key}: ${err.message}`);
    if (previous) {
      // 失败保留上一份，标 stale（站点会据此显示「数据截至 …」并不重复重试）
      out.push({ ...previous, stale: true, failedAt: new Date().toISOString() });
      console.error(`[stats]      保留上一份（asOf ${previous.asOf}）并标 stale`);
    }
  }
}

// 上一份里、本次不再覆盖的源（例如临时下线）原样保留
for (const [url, entry] of prevByUrl) {
  if (!out.some((s) => s.url === url)) out.push(entry);
}

out.sort((a, b) => a.url.localeCompare(b.url));
await mkdir(new URL('../stats/', import.meta.url), { recursive: true });
await writeFile(
  OUT,
  JSON.stringify({ generatedAt: new Date().toISOString(), sources: out }, null, 2) + '\n',
  'utf8'
);

console.log(`[stats] 写入 stats/index.json：${out.length} 条，失败 ${failures} 条`);
process.exit(failures > 0 && out.length === 0 ? 1 : 0);
