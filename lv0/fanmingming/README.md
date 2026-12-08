# fanmingming 直播源（L0 静态档 · ppp_src/lv0/fanmingming）

把上游 [fanmingming/live](https://github.com/fanmingming/live) 的 **IPv6 IPTV 线路表**编译成一份符合 **PPP L0 静态档**（`ppp-static.schema.json` v0.2）的 JSON，供播放器直接订阅。零运行时依赖（Node 18+ / ESM），`ajv` 仅作为 devDependency 用于校验。

本目录随 `ppp_src` 公开，产物 `dist/tv.json` 已入库；订阅地址见下（原独立仓 `ppp_fanmingming` 已归档并删除）。

## 订阅地址

分发策略：**主地址是 jsDelivr，GitHub raw 只作镜像**。产物 `dist/tv.json` 顶层的 `mirrors` 字段登记 raw 镜像（绝对 https URL，同一份文档的等价内容，≤4 条）。

**主地址（jsDelivr）—— `ppp://` 深链只使用主地址：**

```
https://cdn.jsdelivr.net/gh/co-drink/ppp_src@main/lv0/fanmingming/dist/tv.json
```

**镜像（raw，仅作回退）—— CDN 缓存未刷新或 jsDelivr 不可达时才用，`ppp://` 深链不使用；该地址即 `mirrors` 字段登记的那一条：**

```
https://raw.githubusercontent.com/co-drink/ppp_src/main/lv0/fanmingming/dist/tv.json
```

备用镜像（ghproxy，手动回退用，不进 `mirrors` 字段）：

```
https://mirror.ghproxy.com/https://raw.githubusercontent.com/co-drink/ppp_src/main/lv0/fanmingming/dist/tv.json
```

代码位置：本仓 `ppp_src` 的 `lv0/fanmingming/` 子目录（原 `ppp_fanmingming` 仓已归档并删除）。

产物：`dist/tv.json`（`ppp: "0.2"`，`peer.id: fanmingming-iptv`，`contentType: live`，`next: null`，`generatedAt` 为 ISO 8601）。

## 频道统计

**共 82 个频道**（全部保留，包含 55 条 `http://` 明文线路，见「已知限制」）。

| 分组（group-title） | 数量 | http | https |
| --- | ---: | ---: | ---: |
| 卫视频道 | 37 | 37 | 0 |
| 央视频道 | 24 | 18 | 6（CGTN，`0472.org`） |
| 内蒙频道 | 13 | 0 | 13 |
| 浙江频道 | 8 | 0 | 8 |
| **合计** | **82** | **55** | **27** |

源地址分布：

| 源 | 条数 | 说明 |
| --- | ---: | --- |
| `http://[2409:8087:8:21::18]:6610/...` | 55 | 中国移动 IPv6 字面量地址，**http 明文** |
| `https://livestream-bt.nmtv.cn/...` | 13 | 内蒙卫视系 https |
| `https://ali-m-l.cztv.com/...` | 8 | 浙江系 https |
| `https://0472.org/...` | 6 | CGTN 系 https |

> 分组内传输方式的精确口径以 `dist/tv.json` 每条 `tags` 为准：`[分组, http|https, ipv6]`。

数据结构要点：

- `mirrors`：镜像地址数组（本份 1 条 raw），由 `src/emit-ppp.mjs` 的 `MIRRORS` 常量写入，主地址是 jsDelivr、不写进产物。
- `categories`：按 `group-title` 首次出现顺序去重（`央视频道` / `卫视频道` / `浙江频道` / `内蒙频道`）。
- `items[].id`：`tvg-name`（无则频道名）小写化、只保留 Unicode 字母与数字（中文属于字母，必须保留，否则纯中文频道名会得到空 id），全局唯一；冲突追加 `-2`。本份数据里 `CCTV5` 出现两次，故有 `cctv5` 与 `cctv5-2`。
- `items[].type` 固定 `channel`；`cover` 只保留 **https** 的 `tvg-logo`（http logo 直接丢弃，本批数据恰好没有）。
- 每条固定一个 `playlist`（`id=live, kind=main, label=直播`）与一个 `episode`（`id=live, index=1`），`urls` 恒为 1 条：`format=hls`，`label` 为 `移动IPv6`（IPv6 字面量，55 条）或 `CDN`（27 条）。
- URL 按规范化形式去重（去掉末尾空 query 的 `?`），非 `http(s)` 与空 URL 条目丢弃。

## 已知限制（不粉饰）

1. **55/82 条是 `http://` 明文 + IPv6 字面量地址**（形如 `http://[2409:8087:8:21::18]:6610/...`）。PPP 协议的默认出口策略只允许 `https`，**播放器必须为该源打开明文 / IPv6 豁免，否则这些线路会被直接阻断**；本仓库不会也不应通过改协议或伪造 `https` 来绕过。
2. **仅 IPv6 可达**：55 条明文线路全部是 IPv6 字面量，纯 IPv4 网络下完全无法播放；27 条 https 线路也依赖上游各自的 IPv6/双栈可用性。
3. **上游线路随时失效**：本项目只是「编译 + 镜像」，不探测、不测活、不保证任何一条线路可用，对上游停更 / 换域名 / 加鉴权参数一概不负责。过期签名（如 `txSecret`/`txTime`）失效属正常现象。
4. **不含回看（catchup / EPG 回看）**：上游 `#EXTM3U` 虽带 `catchup` 属性，但本编译管线按契约不透传 catchup，产物里没有回看能力；也没有 `episodeCount` / `totalEpisodes` 等 VOD 字段。

## 工程结构

```
.
├── src/
│   ├── index.mjs           # 入口：拉取 → 解析 → 生成 → 校验 → 写盘
│   ├── fetch-upstream.mjs  # 主站 → 镜像1 → 镜像2，单次 ≤20s，全失败抛错
│   ├── parse-m3u.mjs       # 纯函数解析（引号/逗号/CRLF/注释行）
│   ├── emit-ppp.mjs        # 纯函数编译成 PPP L0 文档
│   └── validate.mjs        # ajv(draft 2020-12) 校验封装
├── scripts/
│   ├── validate-dist.mjs   # 校验已落盘产物 + 打印统计
│   └── check-schema-drift.mjs  # 与上游 schema 对比，漂移则告警
├── test/                   # node --test（真实跑，不 mock 统计口径）
│   └── fixtures/ipv6.m3u   # 上游真实快照（82 频道）
├── schemas/ppp-static.schema.json  # 从 co-drink/pppig（公开镜像）拷贝的契约
├── dist/tv.json            # 产物（已提交）
├── .github/workflows/refresh.yml   # 每 6 小时定时刷新
└── package.json            # 零运行时依赖
```

## 命令

```bash
npm ci            # 只装 devDependencies（ajv + ajv-formats）
npm run build     # 拉取上游 → 生成 → 校验 → 写 dist/tv.json
npm run build:offline  # 用 test/fixtures/ipv6.m3u 离线重建（不联网）
npm test          # node --test
npm run validate  # 对 dist/tv.json 做 schema 校验 + 打印统计
npm run verify    # test + schema 校验
npm run drift     # 与上游 schema 对比（漂移则退出码 1 + GitHub ::warning::）
```

失败语义（硬性）：上游三个源全挂 / 解析结果为空 / schema 校验不过时，**保留旧 `dist` 不覆盖，退出码非 0**；绝不写入空列表或未校验的文档。

Schema 漂移检查的上游来源优先级：`PPP_SCHEMA_UPSTREAM`（路径或 URL）→ 本机 `/Users/kevin/bistro/ppp/docs/schemas/ppp-static.schema.json` → `raw.githubusercontent.com/co-drink/pppig/main/schemas/ppp-static.schema.json`。上游不可达时输出 `::notice::` 并跳过（不误报），漂移时输出 `::warning::` 并退出 1；CI 中该步骤用 `continue-on-error`，即**告警但不阻断刷新**。

## CI

仓根 `.github/workflows/refresh-lv0-fanmingming.yml`（GitHub Actions **只读仓根 workflow**，子目录里的 workflow 不生效）：`cron 0 */6 * * *` + 手动触发，每个 run 步骤都带 `working-directory: lv0/fanmingming`，流程 `install → test → build → validate → drift(告警) → dist 有变化才 commit + push`。

## 上游与协议

- 主：`https://raw.githubusercontent.com/fanmingming/live/main/tv/m3u/ipv6.m3u`
- 镜像1：`https://cdn.jsdelivr.net/gh/fanmingming/live@main/tv/m3u/ipv6.m3u`
- 镜像2：`https://mirror.ghproxy.com/https://raw.githubusercontent.com/fanmingming/live/main/tv/m3u/ipv6.m3u`
- 契约：`co-drink/pppig` 的 `schemas/ppp-static.schema.json`（公开镜像，规范真源仍是私有仓 `co-drink/ppp` 的 `docs/schemas/`；本仓 `schemas/` 为拷贝副本，`npm run drift` 与 pppig 比对漂移）
