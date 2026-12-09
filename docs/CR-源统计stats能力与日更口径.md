# CR · 媒体源统计能力（`stats`）与「总量 / 日更」口径

- 状态：**已落地** —— 规范 **v1.3** 收录本 CR 的契约（§5.15），`ppp_src` 三个 L1 插件已实现（2026-12-09）
- 提出：Zang（统筹）
- 接收方：`co-drink/ppp`（协议 + runtime）、`co-drink/ppp_site`（站点）
- 一句话：**给出「片总量 · 今日 +N」两个数字，但数字只能在服务端每天算一次、必须带截止时间与算法备注。**

---

## 0. 决定摘要（Kevin 裁定）

1. **日更做**；2. **总量做**；3. 前端展示 `片总量 1,638 · 今日 +12`，**算法与截至时间写在备注位置**（不是数字旁边硬凑）。
4. 涉及 `ppp` / `ppp_site` 等仓的改动，**由本文件作为交接依据**，各仓自行落实现，不要跨仓直接改。

**两条铁律**（两仓共同约束）：

- **MUST NOT 在前端（浏览器页面）实时统计上游**——会把首屏拖慢，且会撞风控。
- **MUST NOT 为了"实时"高频抓取**——统计频率上限 = **每个源每 24 小时 1 次**（人为触发重算同受此限）。

---

## 1. 现状：这两个数从哪来（实测结论）

| 源 | 总量 | 日更 | 依据（实测） |
|---|---|---|---|
| L0 静态档（fanmingming） | **精确**：`len(items)` = 82；集数 = 累加 `episodes` | **恒 0**（静态线路表；只按 `generatedAt` 判断"今日是否刷新"） | 全量条目就在文档内 |
| pornhub | **只能估算**：`页数 × 30~42`，末页未知 | **可精确** | `webmasters/search?ordering=newest` → 200 / 157KB / 30 条/页，每条含 `publish_date`（样本 `2026-12-08 09:36:10`），**按最新排序** |
| bilibili（`bilibili.kn`） | **拿不到**：`newlist?rid=36` 的 `page.count` 实测 **= 0** | **可精确**：`newlist` 每条含 `pubdate` | 首条 `pubdate=1796729069`（2026-12-08） |
| 91porna | 短剧 **精确**（页面「共 N 部」：主区 1638；子类 1218 / 162 / 258）<br>短视频 **估算**（500 页 × 21 ≈ 10,500） | **只能快照差分**（卡片**无日期字段**） | 页面总数直读；卡片结构无时间 |

**结论：清单文档（媒体源原始地址指向的那份 JSON）不携带这两个数**，L0 除外。所以数值必须由**插件或站点**产生，不能"读清单白拿"。

---

## 2. 接收方 A：`co-drink/ppp`（协议 + runtime）

### 2.1 新增可选能力 `stats`（建议随 v1.1 引入）

```ts
stats(params: {}, ctx): Promise<PppStats>

interface PppStats {
  asOf: string;                        // MUST：数据观测时刻（ISO8601，带时区）
  items: number | null;                // 全量条目数（部/期）；拿不到必须 null，禁止编
  episodes: number | null;             // 全量集数（单集源可与 items 相同；多集源按集累加）
  dailyNew: number | null;             // 最近 24h 新增条目数
  dailyNewEpisodes?: number | null;    // 最近 24h 新增集数（可选，多集源才有意义）
  confidence: {                        // MUST：区分"算的"与"猜的"
    items: 'exact' | 'estimate';
    dailyNew: 'exact' | 'estimate';
  };
  scope?: string;                      // 统计范围（缺省 'all'；单分类源可省略）
  note?: string;                       // 一句话算法说明，站点备注区直接展示
}
```

**硬约束**

1. `asOf` 必填；`items` / `episodes` / `dailyNew` 拿不到一律 `null`，**不得返回 0 充数**（0 是"确实没有"，不是"不知道"）。
2. `confidence` 必填，且必须诚实：`estimate` 不允许伪装成 `exact`。
3. **插件内部缓存 ≤ 24h**（`hg.storage`）；重算不得超上游预算：单次 `stats` 上游请求 ≤ 6 次。
4. `stats` **不参与主熔断**（§3.7 语义不变）：失败只让站点拿不到数字，不得把 `home`/`media` 拖入熔断；建议独立计数、独立冷却。
5. `stats` **不是**必需能力：未实现 = 站点不显示这两个数字，不得报错。
6. 不得因 `stats` 而改变 `preview` / `import` / `resolve` 的任何现有语义。

### 2.2 各源建议实现（给插件作者的口径，不强制逐字）

- **pornhub**：`dailyNew` = `webmasters/search?ordering=newest` 前 1–3 页里 `publish_date` 落在最近 24h 的条数（`exact`）；`items` = `null` 或 `estimate`（页数×30~42）。
- **bilibili.kn**：`dailyNew` = `newlist?rid=36` 按 `pubdate` 过滤最近 24h（翻到超 24h 即止，最多 3 页，`exact` 但受"最多 3 页"限制可标 `estimate`）；`items` = `null`（**禁止**用 94 条冒充全量）。
- **91porna**：短剧 `items` 从页面「共 N 部」直读（`exact`）；短视频 `items` = 页数×每页（`estimate`）；`dailyNew` 由站点侧快照差分产出（插件可返回 `null`）。
- **L0 文档**：无需能力，runtime 直接读文档计数（`items = len(items)`，`episodes` 累加）。

### 2.3 验收（ppp 仓）

- schema/类型补充 + 单测：`stats` 未实现 → `UNSUPPORTED` 但**不得**影响其它能力；
- `asOf` 缺失 → `UPSTREAM_CHANGED`（结构不符），不得静默填当前时间；
- `null` 与 `0` 必须能区分（单测覆盖）；
- 文档：规范 §0.1 术语、能力表、§2.3 协议族对照表同步；**`ppp` / `pppVersion` 字段口径保持 `1.0` 不变**。

---

## 3. 接收方 B：`co-drink/ppp_site`（站点）

### 3.1 数据来源与频率

- 新增**每日任务（建议 03:00）**：遍历已登记源
  - L0 → 直接数文档（`items` / `episodes`，`exact`）
  - L1 → 调用插件 `stats()`；未实现则该源跳过（不报错、不显示）
  - 91porna 短视频等"无日期"源 → **首页快照差分**：保存上一日 id 集合，`dailyNew` = 新增 id 数（`estimate`）
- **每源每天最多 1 次**；失败保留上一日数字并标记 `stale`，**不得**当天重试超过 2 次。

### 3.2 存储

建议独立表（不动 `sources` 主表语义）：

```
source_stats(source_id PK, as_of, items, episodes, daily_new, daily_new_episodes,
             confidence_items, confidence_daily, algo_note, captured_at)
```

### 3.3 展示（Kevin 指定）

- 列表/卡片行：`片总量 1,638 · 今日 +12`
  - `items` 为 `null` → **整行不显示**（不显示"未知"占位）
  - `items` 为 `estimate` → 数字前加 `约`（`约 1.1 万`）
  - `dailyNew` 为 `null` 或 `0` → 显示 `今日 +0` 可接受，但 `null` 时省略该段
- **备注位置**（详情页脚 / 卡片 tooltip / 「统计说明」弹层，站点自选，但必须有一处常驻可点）：

  > 统计口径：条目数取自 `{算法一句话}`；日更为最近 24 小时新增条目数（{该源算法}）。数据截至 **{asOf}**，每日 03:00 更新。

- **禁止**在数字旁边直接堆算法说明（Kevin 明确：另找备注位置）。

### 3.4 验收（ppp_site）

- 任务可幂等重跑（同一天重跑不产生第二条记录）；
- 断网/上游失败时**页面照常渲染**，只是不显示统计行或显示 `stale` 旧值；
- 前端**零上游直连**（Network 面板不得出现 `pornhub.com` / `bilibili.com` / `91porna.com`）；
- 备注区展示 `asOf` 与算法文案，且与库中记录一致。

---

## 4. 明确不做（两仓共同）

1. 不做实时统计、不做"秒级更新"；
2. 不做全量翻页统计（pornhub / 短视频 的页数翻到底会撞风控，且成本与收益不匹配）；
3. 不把估算值伪装成精确值；
4. 不因统计失败影响播放/浏览主链路；
5. 不改 `ppp` / `pppVersion` 字段口径（仍 `1.0`）。

---

## 5. 待确认（不阻塞实现）

1. `stats` 是否进 v1.1 **必选**能力 → 建议**可选**（各源成熟度差太多）。
2. `episodes`（集数）与 `items`（部数）在 UI 上是否都要展示 → 建议先只展示 `items`，`episodes` 先落库备用。
3. 91porna 短视频总量估算（500 页 × 21 ≈ 10,500）是否可接受标注为 `estimate` 展示 → 建议可接受，加 `约`。

---

## 附：给各仓的一句话交接

- **ppp**：请按 §2 定义可选能力 `stats` 并补单测与规范条款，**不提升字段口径**。
- **ppp_site**：请按 §3 建每日任务 + `source_stats` 表 + 展示与备注文案，**前端零上游直连**。

（本文件不涉及客户端仓；前端展示全部由站点完成。）

---

## 7. 落地实况（2026-12-09，ppp_src 侧）

规范 v1.3 采纳本 CR 后，本仓三个 L1 插件已实现 `stats.get`，**首次真实 e2e 结果**（`npm run e2e:stats`）：

| 源 | items | episodes | dailyNew | 上游请求 | 依据 |
| --- | --- | --- | --- | ---: | --- |
| bilibili | `5,850,817`（exact，全站投稿计数） | null | null（首次运行无基线） | 1 | `newlist?rid=0` 的 `page.count`（`rid≠0` 恒 0，必须用 0） |
| pornhub | null（上游无总数） | null | `5`（exact） | 1 | `webmasters/search?ordering=newest` 的 `publish_date` 过滤 24h |
| 91porna | `1,680`（exact，AI 短剧） | null | null（卡片无日期） | 1 | `/ai` 页「共 N 部」直读 |
| fanmingming（L0） | Runtime 自数（82） | 同左 | null | 0 | §4.7：L0 不实现插件能力 |

实现口径（与本 CR 的 §2 一致）：
- **bilibili 日更**为「两次计数快照的增量外推」，要求间隔 ≥20h 才给数，标 `estimate`；快照 TTL 24h。
- **pornhub** 最多翻 3 页，第一页即见 24h 外条目 → `exact`；翻满仍全在 24h 内 → `estimate`。
- **91porna** 短视频区不计入总量（与 `scope: 'ai'` 一致）。
- 三插件单次 `stats` 均只打 **1 个上游请求**（预算上限为 6）。

验收命令：`npm test`（68 条，含 8 条 stats 单测）、`npm run e2e:stats`（真实上游）、`npm run validate`。
