# ppp_src

PPP 多源仓：**L1 插件源（仓根，单文件 ES 模块）+ L0 静态档（`lv0/` 子目录）**，由 `ppp_bilibili` 与 `ppp_fanmingming` 合并而来（不保留旧仓 git 历史；旧仓原样留存、之后归档）。

## 媒体源总表

| # | 源 | 类型 | peerId | 清单（订阅入口） | 插件产物 | 能力 | 内容与已知限制 | 评级 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | bilibili | L1 插件 | `bilibili.vod@1.0.0` | `bilibili.json` | `plugins/bilibili.vod.js`（25477B） | home / catalog / detail / media / stats | 哔哩哔哩排行榜与分区、视频详情与分 P、免登录 720P MP4；**无搜索** | `mature:false`（未分级） |
| 2 | pornhub | L1 插件 | `pornhub.vod@1.0.0` | `pornhub.json` | `plugins/pornhub.vod.js`（36645B） | home / catalog / detail / media / stats | Asian 单列表分页（`/video?c=1`）、HLS 最多 4 档（随视频而变）；播放地址签名、每次现取；分类入口（catalog）只暴露一条 `all`，与 home 1 区是同一张列表 | **NC-17**（`mature:true`） |
| 3 | 91porna | L1 插件 | `91porna.vod@1.0.0` | `91porna.json` | `plugins/91porna.vod.js`（31052B） | home / catalog / search / detail / media / stats | AI 短剧 `/ai` + 短视频 `/melonshort/` 两区、子类与排序、搜索、选集；itemId 用 `ai:` / `ms:` 前缀；HLS+AES-128 | **NC-17**（`mature:true`） |
| 4 | fanmingming | L0 静态档 | `fanmingming-iptv` | `lv0/fanmingming/dist/tv.json` | 无（静态 JSON，82 条 items / 4 个分类） | live（`stats` 由 Runtime 自数文档：items=82、dailyNew 恒 null） | fanmingming/live 的 IPv6 IPTV 线路表，每 6 小时刷新 | `mature:false`（未分级） |

**本表是仓内源的唯一权威清单；新增/删除/改路径/改评分/改版本必须同步此表（CI 有机械校验）。**

> 详细限制（风控 / 缓存 / 播放地址时效 / 不支持的能力等）以各源清单的 `description` 字段为准，本文只列一览与订阅入口。

> **两级别名，别混用（2026-12-09 实测）**：
> ① **文档级备用域名**（清单里的 `mirrors`、导入 URI 的 `m=`）必须能服务**同一条路径**、返回**逐字节相同**的内容——因为按规范 §3.3/§3.9，候选是「换域名不换 path」，逐个跑 sha256 校验。本仓四份文档现在各登记 4 条（`ghfast.top` → raw → fastly → gcore），实测四份内容 sha256 完全一致。
> ② **站点级镜像**（某些站点的备用域名，形如 `xxx.vepkdxliy.cc`、`hm75.iddprxiou.cc`）只镜像**该站点自己的页面/接口**，对 `/gh/…` 这类 jsDelivr 路径一律 404——把它填进 `m=` 只会让导入失败。它能在「数据层」起作用（把插件上游 host 换成它），但**不能**当作文档备用域名。

## 订阅地址

### bilibili（L1 插件，仓根）

```
https://cdn.jsdelivr.net/gh/co-drink/ppp_src@main/bilibili.json
```

镜像（raw，仅回退；即清单 `mirrors` 登记的那条）：

```
https://raw.githubusercontent.com/co-drink/ppp_src/main/bilibili.json
```

### pornhub（L1 插件，仓根，成人源 NC-17）

```
https://cdn.jsdelivr.net/gh/co-drink/ppp_src@main/pornhub.json
```

镜像（raw，仅回退；即清单 `mirrors` 登记的那条）：

```
https://raw.githubusercontent.com/co-drink/ppp_src/main/pornhub.json
```

### 91porna（L1 插件，仓根，成人源 NC-17）

```
https://cdn.jsdelivr.net/gh/co-drink/ppp_src@main/91porna.json
```

镜像（raw，仅回退；即清单 `mirrors` 登记的那条）：

```
https://raw.githubusercontent.com/co-drink/ppp_src/main/91porna.json
```

### fanmingming（L0 静态档）

```
https://cdn.jsdelivr.net/gh/co-drink/ppp_src@main/lv0/fanmingming/dist/tv.json
```

镜像（raw，仅回退；即产物 `mirrors` 登记的那条）：

```
https://raw.githubusercontent.com/co-drink/ppp_src/main/lv0/fanmingming/dist/tv.json
```

> **成人源（pornhub / 91porna）导入需 `adultEnabled:true`，评级 NC-17。**
> **L1 清单必须成单订阅**：一份清单只装一个 L1 源，不得与其他源合装——评级取最严，
> 合装会把非成人源一并拖成 NC-17。

## 文档

| 文件 | 内容 |
| --- | --- |
| `docs/upstream-analysis.md` | pornhub / 91porna 上游测绘（接口、字段、状态码族、播放地址形态），实现与排障的溯源依据 |
| `docs/CR-源统计stats能力与日更口径.md` | 「片总量 / 今日 +N」的交接依据：`stats` 能力契约（→ `ppp`）与站点每日统计口径（→ `ppp_site`） |

## 维护约定

1. **加源 / 删源 / 改路径 / 改评分 / 改版本，必须在同一次提交里改本表**；表里写错或漏写都会被 CI 拦下。
2. 本表由 `scripts/check-readme-sources.mjs` 校验（`npm run check:readme`），CI 必跑：
   仓内每份清单的相对路径都必须在 README 出现，且 README 不得引用不存在的清单。
3. 三份 L1 清单**禁写 `pppVersion`**：规范要求主版本 1、runtime 门禁只接受 0，省略是唯一合法写法。
4. `plugins[].timeout` 必填于重活源：pornhub / 91porna 的 `detail` / `media` 均为 `15000`。

## 开发

```bash
npm ci
npm run build      # 拼接 src/shared/plugin-kit.js + src/<源>/core.js → plugins/<源>.vod.js
npm run build -- --check   # 幂等闸：重建与入库产物逐字节比对（CI 跑这个）
npm test           # 离线测试（tests/，node --test）
npm run validate   # 遍历仓内所有清单 JSON 做 schema + meta 一致性校验，并校验本表
npm run check:readme       # 只跑 README 媒体源总表校验（CI 跑这个）
npm run smoke      # 真实联网冒烟（可选）
npm run e2e        # 真实 PppRuntime 全链路（PPP_RUNTIME 可覆盖 runtime 路径）
```

L0 子管线独立：

```bash
cd lv0/fanmingming && npm ci && npm test && npm run build:offline && npm run validate
```

## 已知限制（91porna）

实测于 `https://91porna.com`（全部服务端渲染 HTML，无 JSON API）：

- **HTML 页面不带 `Access-Control-Allow-Origin`**：`www.91porna.com` 会 301 到裸域 `91porna.com`，
  页面响应只有 `Access-Control-Allow-Headers: content-type,token`，没有 `Allow-Origin`。
  所以**浏览器直连模式取不到页面，必须经宿主代理**（与 pornhub 相同）；插件侧只能走 `hg.http.fetch`。
- **播放链路可跨域**：m3u8 / AES key / 分片（`tp*.adjykj.com`、`yd-jhph-hls.*`）实测均带
  `Access-Control-Allow-Origin: *`，分片 Range 返 206，可直接播。
- **播放地址带时效**：`auth_key` 签名（宽松窗口，过期十几分钟仍可能 200）——不可依赖，插件每次现取、
  绝不缓存；可缓存的只有列表条目快照（TTL 600s）。
- **搜索只覆盖 AI 短剧**：`/ai/search/<关键词>`，单页（约 20 卡，无分页），`next` 恒 `null`。
- 短视频页的 ld+json `contentUrl` **不带 `auth_key`（实测 403）**，插件只用 `/melonshort/embed/<id>`
  里 `msv-bootstrap` 的签名地址。

## 已知限制（pornhub）

- **播放地址有两种变体随机下发**：`hv-h` / `?h=` 型恒返 410，插件按形态重取（上限 6 次）。
- **HTML 页面无 `ACAO`**：浏览器模式需宿主代理；但分片 CDN 带 `Access-Control-Allow-Origin: *`，可直连。

## 统计侧车（stats/index.json）

- 由 `.github/workflows/stats.yml` 每天 03:00（CST）生成：用 `@ppp0/runtime` 加载 `plugins/*.vod.js` → `rt.stats()` → 写 `stats/index.json` 并提交；
- 站点（`ppp_site`）直接 GET 该文件，按 `sources.url` 精确匹配；**不写进任何清单**，因此不影响清单的 `sha256`；
- `schemas/ppp-manifest.schema.json` 是 `co-drink/ppp`（私有）里 schema 的**副本**，仅供 CI 校验用；ppp 仓升 schema 时要同步这份副本。
