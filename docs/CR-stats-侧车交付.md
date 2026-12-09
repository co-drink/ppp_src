# CR · stats 能力的交付形态（站点消费契约）

- 状态：**已落地**（2026-12-09，`ppp_src` 侧；站点侧改为读静态侧车）
- 提出：Zang（站点侧）→ 修订：Kevin 裁定「实现放 ppp_src」
- 相关仓：`co-drink/ppp`（能力定义 + runtime，无改动）、`co-drink/ppp_src`（调度与产出）、`co-drink/ppp_site`（消费）

## 0. 结论（推翻本文件早前版本）

早前版本主张「由 `ppp` 部署一个 HTTPS stats 服务」。**该结论已作废**，改为：

> **能力定义与执行宿主留在 `ppp`；每源的统计算法与调度、产出留在 `ppp_src`；交付形态是旁路静态文件 `stats/index.json`，不是 HTTP 服务。**

理由（按权重排序）：

1. **哈希稳定性（硬约束）**：`stats` 若写进被 `sha256` 覆盖的清单，每天一变就让所有导入地址的哈希失效 —— 播放器会按 §3.9 报 `SHA256_MISMATCH` 且不回退，等于全站卡片每天集体失效一次。所以统计**必须旁路**。
2. **算力已经就位**：`ppp_src` 的 `scripts/e2e-stats.mjs` 已经用真实 `@ppp0/runtime` 加载 `plugins/*.vod.js` 打真实上游，并断言「上游请求 ≤6 次」。同一套逻辑放进 GitHub Action 即可，无需新进程。
3. **频次本来就是日更**：CR 规定每源每 24h 最多 1 次，常驻服务（+ 鉴权 + 限流 + 熔断 + 监控 + 反爬）与收益不成比例。
4. **定位**：`ppp` 是协议 + SDK，随播放器分发；让它常驻抓上游，会把「播放器不抓取、不审查」的定位搞混，并把反爬与合规责任搬进协议仓。
5. **站点许可边界**：`ppp_site` 是 CC BY-NC-ND，**不得 import `@ppp0/*`（AGPL）**；GET 一个 JSON 文件不构成链接，边界依旧干净。

## 1. 产出位置与形状

`ppp_src/stats/index.json`（**不进任何清单的内容哈希**）：

```json
{
  "generatedAt": "2026-12-09T12:06:12.380Z",
  "sources": [
    {
      "url": "https://cdn.jsdelivr.net/gh/co-drink/ppp_src@main/bilibili.json",
      "key": "bilibili",
      "asOf": "2026-12-09T12:06:09.930Z",
      "items": 5786836,
      "episodes": null,
      "dailyNew": null,
      "dailyNewEpisodes": null,
      "confidence": { "items": "exact" },
      "scope": "all",
      "note": "…一句话算法说明…",
      "upstreamRequests": 1,
      "capturedAt": "2026-12-09T12:06:09.930Z"
    }
  ]
}
```

- `url` = 站点 `sources.url` **逐字一致**（站点按它精确匹配，不做归一化）；
- 缺条目 / 字段为 `null` ⇒ 站点视为「不知道」，**整块不渲染**（`null ≠ 0`）；
- 本次抓取失败 ⇒ 保留上一次条目并加 `"stale": true`，站点照常显示并标注「数据截至」；
- `dailyNew` 插件给不出时，用上一份 `items` 做差分并标 `confidence.dailyNew = "estimate"`（站点会加「约」）。

## 2. 调度

`.github/workflows/stats.yml`：每天 `19:00 UTC`（= 03:00 CST）跑一次，`workflow_dispatch` 可手动触发；有变化才提交，提交人 `ppp-src-bot`。

## 3. 站点侧消费（已实现）

`ppp_site/src/lib/source-stats.ts`：

1. 若配了 `settings.stats_endpoint` / `PPP_STATS_ENDPOINT`（HTTP 兜底，保留）→ POST 取 `PppStats`；
2. 否则 GET 侧车（`PPP_STATS_SIDECAR`，默认 `https://raw.githubusercontent.com/co-drink/ppp_src/main/stats/index.json`），进程内缓存 10 分钟，按 `url` 精确匹配；
3. 仍拿不到 → `items = null`，卡片不显示统计徽标（不报错、不阻塞渲染）。

## 4. 不在本 CR 范围内

- 播放器侧调用 `stats()`（走插件，规范 §5.15 已定义，与本文件无关）；
- 条目级数据（播放数、点赞数）——那是 `PppItemStats`，不是源级统计。
