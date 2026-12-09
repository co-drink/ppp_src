# CR · stats 能力的 HTTP 出口（站点消费契约）

- 状态：待 ppp 侧实现（2026-12-09）
- 提出：Zang（站点侧）
- 接收方：`co-drink/ppp`（core / runtime / hpp-bridge）
- 前置：`CR-源统计stats能力与日更口径.md`（能力定义与口径已在 ppp 仓落地：`packages/core/src/stats.ts`）
- 一句话：**能力已经有了，缺一个能被别的进程调用的 HTTPS 出口。**

## 0. 为什么必须是 HTTP

站点（`co-drink/ppp_site`）**不能** `import @ppp0/*`：

1. 许可隔离 —— `ppp` 是 AGPL-3.0-only，`ppp_site` 是 CC BY-NC-ND 4.0，代码不跨仓流动；
2. 站点是 Next.js 服务端（serverless），没有插件宿主，也不该为了统计把宿主塞进来。

所以站点只做一件事：**拿一个 URL，POST 过去，把返回的 JSON 当数字用**。插件逻辑（各站怎么数、怎么翻页、怎么防风控）全部留在 ppp 仓。

## 0.1 现状核实（2026-12-09）

- **插件侧已经实现**：`co-drink/ppp_src` `8a39f57`（`plugins/{bilibili,pornhub,91porna}.vod.js`，
  自带 `npm run e2e:stats` 真上游验收脚本，口径与规范 §5.15 对齐）。
- **runtime 能跑**：`packages/runtime` 导出 `PppRuntime`，`rt.stats()` 可取到数字。
- **缺的只有一层壳**：没有任何进程监听 HTTP。所以本 CR 的工作量约等于「把 `e2e-stats.mjs`
  里的加载逻辑包进一个 `POST` handler，再找个地方部署」。

参考实现（伪代码，30 行量级）：

```js
// 只需：解析 body → 用 PppRuntime 加载对应插件 → rt.stats() → 原样返回
const { PppRuntime } = await import('@ppp0/runtime');
const rt = new PppRuntime({ /* 复用 e2e-stats.mjs 的 fetch 注入方式 */ });
app.post('/stats', async (req, res) => {
  const { url } = req.body ?? {};
  if (!/^https:\/\//.test(String(url))) return res.status(400).json({ error: 'BAD_INPUT', message: 'url 必须是 https' });
  const handle = await rt.load(url);            // 失败 → 502
  if (!handle.stats) return res.status(501).json({ error: 'UNSUPPORTED', message: '该插件未实现 stats' });
  res.json(await handle.stats({}));             // 形状见 §2
});
```

## 1. 请求

```
POST {PPP_STATS_ENDPOINT}          # 具体路径由你定，站点只配一个基址
content-type: application/json
x-ppp-stats-token: <共享密钥>       # 建议有：这个接口会替外部触发上游抓取

{ "url": "https://cdn.jsdelivr.net/gh/co-drink/ppp_src@main/bilibili.json",
  "sha256": "578727800271fae0..." }   // 可为 null
```

- `url`：源清单的**原始地址**（与站点 `sources.url` 逐字一致）。
- `sha256`：站点登记的内容哈希，可为 `null`；**你不必校验它**，只用于插件判断「这份清单是不是我认识的那份」时可选用。

## 2. 响应 200

严格按 `CR-源统计stats能力与日更口径.md` §2.1 的 `PppStats`：

```json
{
  "asOf": "2026-12-09T03:00:00+08:00",
  "items": 1638,
  "episodes": null,
  "dailyNew": 12,
  "dailyNewEpisodes": null,
  "confidence": { "items": "exact", "dailyNew": "estimate" },
  "scope": "all",
  "note": "条目数取自页面「共 N 部」；日更为最近 24 小时新增条目数"
}
```

硬规则（站点会按这个渲染，错一条就会显示错）：

| 字段 | 规则 |
|---|---|
| `asOf` | **必填**，ISO8601 带时区。站点用它显示"数据截至" |
| `items` / `episodes` / `dailyNew` | 拿不到就 **`null`**。**禁止用 0 充数** —— 0 表示"确实没有"，null 表示"不知道"，站点对两者渲染完全不同（null 整块不显示） |
| `confidence.items` / `confidence.dailyNew` | **必填**，`exact` \| `estimate`。`estimate` 站点会在数字前加「约」；**不许把估算标成 exact** |
| `note` | 一句话算法说明（可选，站点暂无展示位，但保留以便以后加"统计说明"入口） |

## 3. 响应非 200

| 码 | 含义 | 站点行为 |
|---|---|---|
| `400` | 输入不合法（url 非 https / 缺字段） | 记失败，24h 内不再重试该源（保留旧值） |
| `401/403` | token 不对 | 同上，并在日志告警（配置错，不是源的问题） |
| `501` | 该插件**没有实现** stats | 同 400 处理，但站点会静默跳过（这是正常情况，不是错误） |
| `502` | 上游抓取失败（含风控/超时） | 保留旧值并标记 stale |
| `504` | 处理超时 | 同 502 |

错误体统一 `{ "error": "CODE", "message": "人读一句话" }`。

## 4. 端点侧约束（写死，别省）

1. **只接受 `https:` 源地址**；拒绝 IP 字面量、内网/回环/链路本地、单标签主机、带凭据的 URL。
   （站点侧同类实现见 `ppp_site/src/lib/source-hash.ts` 的 SSRF 防护，可参考同一套判断顺序。）
2. **单次调用上游请求 ≤ 6 次**；整体**≤ 10 秒**（站点侧 8 秒超时，超了就当 504）。
3. 不做写操作、不落任何状态（端点本身无副作用即可；缓存可以，见下）。
4. **不要**因为统计失败去影响插件其它能力（`preview` / `import` / `resolve` 语义一律不变）。

## 5. 缓存（建议）

站点**每个源每 24 小时最多调一次**（CR §3.1），所以端点侧可以不做缓存；但如果多个站点/多实例调用，建议端点内部按 `url` 缓存 10–30 分钟，避免撞风控。

## 6. 站点侧已实现的部分（你按这个对表即可）

- 消费端代码：`ppp_site/src/lib/source-stats.ts` → `observeL1()`
- 触发：服务端惰性计算（首个访问触发），**每源 24h 一次**，失败保留旧值并标 stale
- 开关：环境变量 `PPP_STATS_ENDPOINT` —— **未配置时静默跳过所有 L1 源**（当前就是这种状态：5 个源里只有 L0 的 fanmingming 显示「总 82 / 今 +0」）
- 渲染：`StatsBadges`（卡片右上角两枚小徽标：`总 N` / `今 +N`）

## 7. 验收（给端点做完后自查，我这边复验）

```bash
# 1) 有数的源
curl -sX POST "$PPP_STATS_ENDPOINT" -H 'content-type: application/json' \
  -H 'x-ppp-stats-token: …' \
  -d '{"url":"https://cdn.jsdelivr.net/gh/co-drink/ppp_src@main/bilibili.json","sha256":null}' | jq

# 2) 三种源都要试：bilibili.json / pornhub.js / 91porna.js
# 3) 未实现 stats 的插件 → 501（不许 200 + items=0）
# 4) 把上游地址改成一个 404 → 502（不许 200 + items=null 混过去，也不许挂住不返回）
# 5) 打一个 http:// 或内网地址 → 400（SSRF 必须在端点侧挡住）
```

站点侧复验清单（我来跑）：配 `PPP_STATS_ENDPOINT` → 首页 4 张 L1 卡出现「总 / 今」→ 24h 内重复刷新不再打你的端点（`source_stats.attempts` 不增长）→ 端点返回 null 时卡片**不显示**而不是显示 0。

## 8. 一个需要你确认的点

`hpp` 协议（`hpp-bridge`，如「黄果短剧」）**是否也支持 stats**？

- 支持 → 同一端点、同一形状，我这边不用改；
- 不支持 → 明确返回 `501`，站点会自动不显示这两枚徽标（现在就是这种表现）。
