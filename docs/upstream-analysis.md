# pornhub / 91porna 上游测绘（历史存档）

> **归档说明（2026-12-08）**：本文写于 2026-12-06，当时为 pornhub 源临时建立的目录名是 `ppp_ph`。
> 该目录内容**已并入本仓**：pornhub → `pornhub.json` + `src/pornhub/core.js`，91porna → `91porna.json` + `src/91porna/core.js`。
> 文中出现的 `ppp_ph/` 目录布局与订阅地址段**已作废**（本仓现在的权威源清单见 `README.md` 的「媒体源总表」）；
> 其余上游测绘结论（接口、字段、状态码族、播放地址形态）仍然有效，保留作溯源与排障依据。

- 作者：Zang（总监）
- 首版：2026-12-06；并入本仓：2026-12-08
- 上游：pornhub.com、91porna.com
- 参照实现：`bistro/ppp_bilibili`（L1 插件，运行期抓取）、`bistro/ppp_fanmingming`（L0 静态档，构建期编译）
- 契约：`bistro/ppp/docs/PPP.spec.md`

---

## 0. 结论先行

1. **只能做 L1 插件（PPP 原生协议族，`protocol: "ppp"`），L0 静态档在物理上不可行。**
   播放地址 `validfrom/validto` 只给 **2 小时**，且带 `hash` 签名 + **请求方 IP 绑定**（实测改 `ip=` 参数 → `471`）。任何「构建期把地址写进 JSON」的方案在生成那一刻就开始腐坏。
2. **骨架照 `ppp_bilibili` 抄，不照 `ppp_fanmingming` 抄**（后者是构建管线，形态完全不同）。
3. **版本口径不能照抄参考仓**：两仓 `manifest.json` 写的是 `"pppVersion": "0.2"`，按 v1.0 的 PPP-M-10（**主版本必须为 1**，`0.x` 清单拒绝整份）会被当场拒载。本仓必须写 `"pppVersion": "1.0"`，且 `meta.mature: true` 必填（`ppp` 族的评级只看 `meta.mature`，true → NC-17）。
4. **真正的实现难点不是抓取，是「签名 IP 绑定 × 代理链路」**：元数据（www，无 CORS）必须走同源代理，而播放地址由**哪个 IP 取的页面就绑哪个 IP**。代理与播放必须同出口，否则 100% `471`。

---

## 1. 两仓技术形态对比

| 维度 | ppp_fanmingming | ppp_bilibili | pornhub（当时的临时目录 ppp_ph，已并入本仓） |
| --- | --- | --- | --- |
| 档位 | **L0 静态档**（`ppp-static`，纯 JSON） | **L1 插件**（`ppp`，单文件 JS） | **L1 插件** |
| 何时抓上游 | 构建期（GitHub Actions `cron 0 */6 * * *`） | 运行期（每次调用） | 运行期 |
| 产物 | `dist/tv.json`（已提交） | `bilibili-source.js` + `manifest.json` | 同左 |
| 上游形态 | m3u 纯文本线路表 | 公开 Web JSON API | 公开 Web **JSON API + HTML 页面** |
| 地址时效 | 无（脏数据靠上游停更） | 1–2h 签名 | **2h 签名 + IP 绑定** |
| 主要风险 | 数据腐坏、http/IPv6 不可达 | 风控 `-352`、浏览器 CORS | **IP 绑定 471、CORS、页面解析脆弱** |
| 测试 | `node --test`（纯函数 + fixture） | `node --test` + `smoke` + `e2e-runtime` | 同左（编排必须两条都跑） |
| 依赖 | 零运行时依赖 | 零运行时依赖（`ajv` 仅 dev） | 零运行时依赖 |

**结论**：本仓是「有状态的运行期抓取器」，结构 1:1 对应 bilibili 仓；fanmingming 仓唯一可借的是 schema 校验与 CI 写法。

参考仓骨架（照抄）：`xxx-source.js`（单文件、零 `import`）+ `manifest.json` + `fixtures/`（真实响应快照）+ `scripts/{smoke,e2e-runtime,validate-manifest}.mjs` + `.github/workflows/ci.yml`。

---

## 2. 上游实测面（全部在本机实测，2026-12-06）

出口：`58.152.26.104`（HK，代理 tun）。所有结论均来自同一时间窗内的实测响应，不是文档转述。

### 2.1 元数据 / 列表：`https://www.pornhub.com/webmasters/search`

| 项 | 实测 |
| --- | --- |
| 形态 | `application/json`，顶层 `{ videos: [...] }` |
| 每页 | **固定 30 条**；`page=1/2/100` 均 200 且结果不同（深翻无截断） |
| 参数 | `search=`、`ordering=mostviewed\|newest\|toprated`、`period=weekly\|monthly\|alltime`、`tags[]=korean`、`stars[]=<name>`、`page=N`；**`categories[]` 实测被忽略**（id 与名字都不生效：`categories[]=1` / `=asian` / `=japanese` 三种都返回与「无过滤」逐条相同的结果） |
| **不带 search 也能列** | `?ordering=mostviewed&period=weekly` → 30 条 ✅（`search=` 空值等价于最新） |
| 每条字段 | `video_id`、`title`、`url`、`duration`（`"10:30"`）、`views`、`rating`、`ratings`、`publish_date`、`thumb`/`default_thumb`/`thumbs[]`、`categories[{id,category}]`、`tags[{tag_name}]`、`pornstars[{pornstar_name}]`、`segment` |
| **没有播放地址** | 必须再取视频页 |
| CORS | **无 `Access-Control-Allow-Origin`** ⇒ 浏览器直连必挂 |
| `video_id` 形态 | 新旧混排：`68e2bb7570170`（13 位 hex）与 `1290284933`（纯数字）⇒ 正则**不能只认 12/13 位 hex** |

### 2.2 分类目录：`https://www.pornhub.com/webmasters/categories`

`{ categories: [{id, category}] }`，**243 条**（`18-25` … `wlw-women-love-women-lesbian`），8.7KB。可直接做 `catalog.getCategories`。

另有 `https://www.pornhub.com/webmasters/stars`（878KB，全量 pornstar 名单，本批不用）。

### 2.3 详情 / 播放：视频页 `https://www.pornhub.com/view_video.php?viewkey=<id>`

- 体积 **1.6MB** HTML；关键数据在 `var flashvars_<n> = { … }`（50 个键）。
- `mediaDefinitions`（`mediaPriority: "hls"`）：

| format | 清晰度 | 地址 |
| --- | --- | --- |
| hls | 1080 | `https://ev-h.phncdn.com/hls/…/1080P_4000K_<id>.mp4/master.m3u8?validfrom&validto&ipa=1&hdl=-1&hash=` |
| hls | 720（默认） | 同上 `720P_4000K` |
| hls | 480 | 同上 `480P_2000K` |
| hls | 240 | 同上 `240P_1000K` |
| mp4 | 2160 | `https://www.pornhub.com/video/get_media?s=<b64>&…`（remote，需带页面里的 `s` token；本批不做） |

- 另有 `flashvars.video_title / video_duration / image_url / thumbs / geo / video_unavailable_country / related_url`。
- `<script type="application/ld+json">` 的 `VideoObject`：`name`、`duration`（ISO 8601）、`thumbnailUrl`、`uploadDate`、`ineligibleRegion`。
- **每个清晰度是独立的单变体 master**：`master.m3u8` 只 233B，指向 `index-v1-a1.m3u8`（19KB），切片 `seg-N-v1-a1.ts` 3–6s，`CODECS="avc1.64001f,mp4a.40.2"` ⇒ `codec: 'h264'`，`format: 'hls'`。

### 2.4 轻量详情页：`https://www.pornhub.com/embed/<viewkey>`

- **44KB**（比视频页省 36 倍），含 `video_title`、`video_duration`、`image_url`、`thumbs`、`mediaDefinitions`。
- 但 `mediaDefinitions` **只有 360P + 480P** 两档 ⇒ 只能当详情源，**当不了 720P/1080P 的播放源**。

### 2.5 相关流：`https://www.pornhub.com/api/v1/video/player_related_datas?id=<内部数字 id>`

`{ mostViewed, topRated, related, more }`，77KB。注意参数是**内部数字 id**（示例 `475426235`），与 viewkey 不是一回事 ⇒ 只有从视频页 `flashvars.related_url` 里能拿到。

### 2.6 CDN

`ev.phncdn.com`（渐进 mp4）/ `ev-h.phncdn.com`（HLS）/ `pix-cdn77.phncdn.com`（封面）：

- **`access-control-allow-origin: *`**、`access-control-allow-methods: GET,HEAD,OPTIONS`、`accept-ranges: bytes` ⇒ 浏览器可直连拉流。
- 签名参数：`validfrom` / `validto`（**差值恒 7200s = 2 小时**）、`hash`（URL 级签名）、`ipa=1`（IP 鉴权开）、渐进 mp4 里直接写 `ip=58.152.26.104`（= 取页面时的出口 IP）。
- 封面 `thumb` 也带签名：`validto` 距当前约 **24 小时**（实测 86260s）；老视频的 `ei.phncdn.com/...` 封面无签名。

### 2.7 关键负向探针（同一时间窗、单变量 A/B）

| 变量 | 结果 |
| --- | --- |
| 渐进 mp4 原样 + `Range: 0-1000` | **206** `video/mp4`，1001B |
| 同上，只把 `ip=` 改成 `1.2.3.4` | **471** `text/html`（Pornhub 自定状态码） |
| HLS master 原样 | 200，233B |
| 同上，只把 `hash=` 改成假值 | **471** |

⇒ **签名同时校验「哈希」与「请求方 IP」**，两者任一不符都是 `471`，不是 403、不是 401。插件必须专门识别 `471`（映射到 `CONTENT_LOCKED` 或 `AUTH_REQUIRED`，且文案要提示「地址已过期或来源 IP 变更」），否则会被误判成 `UPSTREAM_CHANGED` 而推进熔断。

**⚠️ 22:45 复验补充（三件必须写进实现的事）**

1. **签名错误是一族码，不止 471**：改签名参数 → `471`；**删掉 `hash` → `470`**；**改/加 `ip=` → `474`**；未签名参数 → 200。⇒ `470 / 471 / 474` 统一映射 `CONTENT_LOCKED`。
2. **播放地址形态是随机的 A/B，不由 UA 决定（22:52 定论，推翻前面两版说法）**：同一 vkey、同一桌面 UA、间隔 0.4s 连打 6 次，页面每次都返回 8 个 m3u8，但形态在两种之间随机漂——
   - **好形态**：`ev-h.phncdn.com/…?validfrom=&validto=&ipa=1&hdl=-1&hash=` → **200**
   - **坏形态**：`hv-h.phncdn.com/…?h=&e=&f=1` → **410**（同一会话里恒 410；6 次里 3 好 3 坏，等 20s 再试仍是坏）
   ⇒ 插件**必须按形态重取**：抽到只有坏形态就 `sleep(600ms)` 重取页面，最多 4 次（实测 2–3 次内必中好形态）；**坏形态地址禁止当 `streams` 返回**（用户点了播不出来），4 次仍失败就抛 `CONTENT_LOCKED`（该码不计熔断）。**不要按 UA 重试**——形态与 UA 无关，换 UA 是噪声。
3. **`ineligibleRegion` 空串 = 未遮挡**：视频页 ld+json 里该字段常见 `""`，**不能**当成“被地区封锁”；只有非空才判 `CONTENT_LOCKED`。

---

## 3. 决定架构的硬约束

1. **播放地址 2h 有效 + IP 绑定** ⇒ L0 不可行；插件每次 `resolvePlayback` 现取；地址**绝不进 `hg.storage`**（bilibili 那条红线同样适用，这里更硬）。
2. **谁取的页面，谁才能播** ⇒ 元数据链路与播放链路必须**同一出口 IP**。
   - 原生壳（Tauri/Rust）直连：天然满足。
   - 浏览器 + 本地同源代理（LunaBox `/p?u=`）：满足（代理进程与浏览器同一出口）。
   - **远端/云端代理：必挂**（代理 IP 签的地址，设备 IP 去播 → `471`）。这一条必须写进 README 的「已知限制」，也要在联调时第一顺位验证。
3. **www 无 CORS / CDN 有 CORS** ⇒ 浏览器模式下**元数据必须走代理**，**媒体可以直连**（比 bilibili 好一层：bilibili 连流都要代理，还要白名单重建请求头）。代理只需转发 www，且**必须丢弃 `Origin`/`Cookie`，无条件覆盖 `User-Agent`**（沿用 bilibili 代理的既有口径）。
4. **1.6MB 页面解析**：`getDetail` 用 embed（44KB），`resolvePlayback` 用完整页（要 4 档清晰度）。`hg.http.fetch` 需把 `maxBytes` 放到 ≥3MB，`timeoutMs` ≥15s。
5. **限流未知**：上游没有文档化的速率上限，只能用保守策略 —— 串行、区间隔 160–200ms、列表 TTL 600s、失败不重试超过 1 次、`ctx.deadline` 截断。**首屏请求数必须先对账熔断阈值**（分区数 × (1+retry) < 5）。
6. **封面归一化**：老视频 `http://` / 相对协议的封面必须升 https（PPP 出口策略 https-only），`ei.phncdn.com` 无签名封面可长期用，`pix-cdn77` 有 24h 签名 ⇒ 列表缓存 600s 是安全区，别把封面地址写进更长的缓存。
7. **地理限制**：`flashvars.video_unavailable_country` / ld+json `ineligibleRegion` ⇒ 映射 `CONTENT_LOCKED`，不要谎报 `NOT_FOUND`。

---

## 4. 能力映射

| 能力 | 实现 | 上游 |
| --- | --- | --- |
| `home.getSections` | **只一个分区**：Asian（`c=1`），20 条，`more:true` | `https://www.pornhub.com/video?c=1`（HTML，1.4MB） |
| `home.listSection` | 该分区全量，游标 `{page}` → `/video?c=1&page=N`，每页 34–46 条，0 条即 `next:null` | 同上 |
| `feed.list` | 不做 | — |
| `catalog.getCategories` | **不做**（只有一个列表，没有分类维度） | — |
| `catalog.list` | 不做 | — |
| `search.search` | 不做（Kevin 2026-12-06 定：pornhub 只保留一个列表） | — |
| `media.getDetail` | `viewkey` → embed 页（44KB）：标题/时长/封面/单集 | `/embed/<viewkey>` |
| `media.resolvePlayback` | 完整视频页 → `flashvars.mediaDefinitions` 的 **4 档全给**（`streams[]` 4 条，插件排序 720→1080→480→240，`label` 写 `720P` 等）；**`qn` 今天传不到插件**，只能靠排序表达缺省 | `view_video.php?viewkey=` |
| `comments.list` | **不做**（无公开评论接口，页面评论是登录态渲染） | — |
| `endpoints.list` | 不做 | — |

### 4.0 列表只有一份：`/video?c=1`（Asian）——为什么必须走 HTML

**`categories[]` 在 legacy JSON API 里是被忽略的空参数**（实测：`categories[]=1` / `=asian` / `=japanese` 三种返回与「无过滤」**逐条相同**，都与全局 newest 一致）；而 `tags[]=korean` 实测 30/30 命中、真实生效。⇒ **API 无法按分类取内容，要 c=1 这一份列表就只能解析站点 HTML 页**。

`/video?c=1` 页面结构（实测）：

| 项 | 实测 |
| --- | --- |
| 标题 | `Asian Porn Videos … \| Pornhub`（**c=1 = Asian**；站点分类 id 与 API 分类 id 恰好都是 1，但 API 不用它） |
| 体积 | **1.4MB**（比 JSON API 重 10 倍） |
| 每页条数 | page1 = **34** 个 vkey，page2/5/60 = **46**（首页有推广块占位）；`page=600` 非 200 ⇒ 用「0 条即末页」判结束，别依赖固定页数 |
| ⚠️ 实测修正（22:45 复验） | 34 个 vkey 里**只有 30 个在主网格** `<ul id="videoCategory">` 内，另 4 个来自页头下拉菜单（`hottestMenuSection`/`recommMenuSection`）⇒ **必须按主网格容器切块**再解析，否则混进菜单车；page≥2 主网格 **42** 条。网格内 `<img>` 用 `src` / `data-mediumthumb`，**没有 `data-image`**（`data-image` 只出现在页头菜单）。 |
| ⚠️ 末页陷阱 | 超出末页（`page=600/9999`）返回 **HTTP 404 + 一张 985KB 的 "Page Not Found" 页，里面还带 29 个无关 vkey** ⇒ **判定末页必须用「响应里没有 `#videoCategory` 容器」**，只看 vkey 数量会把整页垃圾当成条目。 |
| 每条的取数位 | `<li data-video-vkey="68be4bd95f988" data-video-id="474222855">`、`<a href="/view_video.php?viewkey=…" title="标题">`、`<img data-image="https://pix-fl.phncdn.com/…?hdnea=st=…~exp=…~hmac=…">`、三个 `<var>`（时长 `15:10` / 播放量 `343K` / 上传时间） |
| 封面签名 | 这套是 `hdnea=st~exp~hmac`，`exp - st = 86400`（**24h**），与视频页的 `hash/validto` 是两套签名，别混用 |
| 分页 | `/video?c=1&page=N`（HTML 里也是这个形态） |
| 备用取数位 | 每条 `<li>` 里还有 `data-mediabook`（webm 预览，2h 签名）与 `data-related-url="/api/v1/video/ajax_related_video?vkey=…"` |

**代价与对策**：首屏 1.4MB、正则解析、改版即 `UPSTREAM_CHANGED`。所以解析必须「缺 `data-video-vkey` 就跳过该条」，拿不到任何条目时报 `UPSTREAM_CHANGED`，**禁止**返回空列表冒充正常。

### 4.1 多流（`streams[]` ≥ 2）是协议内能力，不是本仓特例

- **协议侧完全支持**：`media.resolvePlayback` 返回 `{streams: Stream[], durationSec?}`，约束只有 `streams.length ≥ 1`（§5.9）；顺序**必须由插件决定**（PPP-H-12），Runtime 不得按 `codecs` 重排、不得丢弃候选（§5.11）；播放器取 `streams[0]`，失败按顺序回退后续候选。
- **运行时实现原序保留**：`packages/core/src/normalize.ts` 的 `normalizeStreams()` 逐条保留 `url/kind/format/codec/label/headers`，不截断。
- **L0 侧同样**：静态档 `urls[]` 也是数组（`ppp-static` 允许 ≤8），fanmingming 恒 1 条只是数据形态。
- **bilibili 只出 1 条是产品选型不是限制**：`fnval=0` 只回单条 mp4；走 `fnval=16` 就是 DASH 分离流，但需要合流，所以选了最简路径。
- **pornhub 的 4 档是「4 个独立单变体 master」**（每个清晰度一套 own `master.m3u8 → index → seg`），不是一套 ABR 主清单 ⇒ 一档一条 stream 是唯一正确表达，`label` 写 `240P/480P/720P/1080P`，`codec: 'h264'`。
- **⚠️ `qn` 今天到不了插件**：`packages/hpp-bridge/src/peer.ts` 只传 `{mediaId, episodeId, codecs}`（spec §3.3 步骤 3 已把 `qn/token/lang` 透传列为 backlog）⇒ 插件**不能按 `qn` 选档**，只能用「全给 + 自己排序」表达缺省；`codecs` 是编码偏好（h264/hevc），**不是清晰度**，不能拿来当 qn 用。
- **消费侧现实**：LunaBox `DetailDrawer` 把候选流渲染成**只读列表**，播放固定用 `pb.streams[0].url` ⇒ 用户要手动选清晰度得另发 CR 给 LunaBox（改属播放器 UX，协议已允许顺序由插件定）。

---

## 5. 目录骨架（历史方案 · 已由本仓取代）

> **作废**：本节是 2026-12-06 的单仓单源设想（当时临时目录 `ppp_ph/`）。实际落地是本仓的多源形态
> （`<peer>.json` 放仓根 + `src/<peer>/core.js` + `plugins/<peer>.vod.js`），以 `README.md` 的「媒体源总表」为准。

```
ppp_ph/（历史，勿照抄）
├── pornhub-source.js          # 单文件插件，零 import
├── manifest.json              # pppVersion "1.0"，meta.mature true，contentType vod，
│                              # mirrors = raw 回退，plugins[0].url 相对路径
├── README.md                  # 能力/限制/订阅地址/免责声明（含「非官方、与 Pornhub 无关」）
├── fixtures/                  # 真实响应快照：search-*.json、flashvars-page.html（裁剪）、embed.html（裁剪）
├── scripts/
│   ├── smoke.mjs              # 真实联网：list → embed → 视频页 → m3u8 → 分片 206
│   ├── e2e-runtime.mjs        # 真实 PppRuntime：preview→import→home→detail→playback
│   └── validate-manifest.mjs  # ajv 校验 manifest（读 ../ppp/docs/schemas/）
├── sim.test.mjs               # mock 宿主 + fixture，全离线
├── package.json               # type: module，零运行时依赖，ajv 仅 devDependencies
└── .github/workflows/ci.yml   # node --test；smoke 独立 job、允许失败不阻塞
```

~~分发：主地址 `cdn.jsdelivr.net/gh/<org>/ppp_ph@main/manifest.json`，`mirrors` 只放 raw（**私有不配当订阅地址**，仓必须 public）。~~
**现行分发**：见 `README.md`「订阅地址」章（`ppp_src` 仓根各 `<peer>.json` + raw 镜像）。

### 5.1 一个仓能否提供多份清单（Kevin 提问，2026-12-06）

**能。** 协议没有「一仓一清单」约束——清单只是 JSON 文档的 URL。但四条硬规则：

1. **每份清单必须不同 `peerId`**（§3.4：两条清单同 `peerId` → 先注册者生效、后者「冲突待裁决」；同 `peerId` 不同 `url` → 必须拒绝除非显式替换）。
2. **`mirrors` 不能当多清单**（§2.2 / §3.3：`mirrors` 是同一份文档的等价副本，≤4 条）。
3. 单份 ≤256KB、`plugins` 非空、`pppVersion` 主版本 `1`（§2.7）。
4. `plugins[].url` 按**清单最终 URL** 相对解析（§2.5）⇒ 子目录清单要放同目录插件或写绝对 https，别依赖 `../`。

**评级边界必须划在清单层**：`meta.mature` 是插件级、`rate` 是源登记（清单 URL）级 ⇒ 一份清单混装成人与非成人时只能按最严落库（整份 NC-17）。

**实操代价：多清单 ⇒ 多份 JS 文件**（`meta.id` 是模块常量，§2.5 + PPP-M-07 要求模块 `meta.id` 与清单 `plugins[].id` 一致，同一 JS 不能被两个 peerId 复用）。做法二选一：复制，或加构建步骤把共享核心 inline 成每个 peer 的单文件产物（后者推荐，fanmingming 仓有构建管线先例）。

**目录留位**（历史方案，_实际落地见 §5 的作废说明：本仓用 `src/<peer>/core.js` + `plugins/<peer>.vod.js`_）：

```
ppp_ph/（历史，勿照抄）
├── src/core.js               # 共享核心（抓取/映射/解析），非清单引用
├── plugins/pornhub-vod.js    # 构建产物：单文件、零 import、独立 meta.id
├── manifests/pornhub.json    # 每份清单一个文件
├── scripts/build-plugins.mjs # core → plugins/*.js 的 inline 构建
└── manifest.json → manifests/pornhub.json（首份清单仍发在根路径，便于订阅）
```

---

## 6. 验收清单（缺一项不算过）
Node 侧（`scripts/e2e-runtime.mjs`，`fetchImpl` 只拦清单与插件，其余透传真实 fetch）：
1. `preview → import → home` 返回 **≥1 个分区**（目标 4 个、共 80 张卡）。
2. `detail` 的封面 URL 是 **https** 且 `<img>` 可加载。
3. `playback` 拿到 `format:'hls'` 的 4 档；对**选中的那一档**做 `master.m3u8 → index → seg-1.ts` 三级实测，每级记 http code 与字节数（段 206 才算可播）。

浏览器侧（LunaBox 真机 / demo）：
4. 先 `localStorage.clear()`（列表缓存 600s 会污染分区计数）。
5. 分区数按预期数验收（少一个即 FAIL，能播也不算过）。
6. 封面 `<img>.naturalWidth > 0`。
7. `<video>.currentTime` 3 秒内前进（页签 hidden 时 rAF 不跑，必须先 `Page.bringToFront` + `setWebLifecycleState('active')`）。
8. **同 IP 验证**：元数据经代理取、媒体直连播，**必须不出现 471**；出现即证明代理链路与播放在不同出口，属架构问题不是实现问题。
9. 抓插件自身的 `console.warn/error`（`__logs` 注入），别让「分区加载失败」被当成「只是少一区」。

失败语义：`471` → `CONTENT_LOCKED`（文案含「地址过期或来源 IP 变化」）；`429/412/403` → `RATE_LIMITED`；结构缺失 → `UPSTREAM_CHANGED`；`CANCELLED`/`TIMEOUT` 原样上抛。

---

## 7. 风险与合规（必须写进 README，不粉饰）

- **成人内容**：`meta.mature: true` ⇒ 站点判定 NC-17 ⇒ 地址字母 `u`/`v`（条目）、`w`/`x`（导入）。成人同意与隐藏模式是 **LunaBox 的闸**，插件只负责如实声明 `mature`，不得自带「已同意」逻辑。
- **上游 ToS**：Pornhub 用户协议禁止自动化抓取/批量下载。本仓是**非官方接口适配层**，不下载、不转存、不转码、不分发内容，只把公开页面里的**播放地址与元数据**透传给用户自用播放器；README 须照 bilibili 仓的版权声明结构写（含「版权归原站及出镜者所有」「随时可能失效、不保证可用」「后果自负」）。
- **数据面**：不落任何用户数据、不带 cookie、不留痕；封面 URL 短 TTL，播放地址永不缓存。
- **法律灰度**：与 bilibili 源不同，这类源的争议不在技术而在内容合规；本仓只做技术适配，是否上架由站点（`love3p.com` 的 `/submit` + 审核）与播放器各自决定。

---

## 8. 待 Kevin 拍板（6 条）

1. **peerId**：建议 `pornhub.vod`（对齐 `bilibili.vod` 的 `域名族.内容型` 惯例），还是 `pornhub`？
2. ~~首页分区 4 组~~ → **已定（Kevin 2026-12-06）：只保留一个列表，内容取自 `/video?c=1`（Asian）**；分区数 1、无 catalog、无 search。
3. ~~是否提供搜索~~ → **已定：不做**（只一个列表）。
4. **清晰度策略**：建议 4 档全给、720P 排第一（协议支持多流；但 LunaBox 今天只播 `streams[0]`，其余只做只读展示）。只给 720P 一档能省解析分支，但拿不到 1080 —— 除非你打算另派一单让 LunaBox 支持手动选流。
5. **代理口径**：README 里把「元数据必须经同源代理、媒体可直连、代理与播放必须同 IP」写成硬限制，并要求 LunaBox 把 www 域名加进代理白名单——是否照此写进 CR？
6. **comments / feed**：建议都不做（无公开接口 / 已被排行榜覆盖），是否同意？

---

# 附：源二 —— 91porna（AI 成人短剧）

> 2026-12-06 实测。并入 `ppp_src` 后作为**第三份清单**（bilibili.json / 91porna.json / l0/fanmingming）。
> 内容性质：**AI 合成的成人竖屏短剧**（详情页 meta 原文「本作品由人工智能合成，非真人拍摄」）⇒ `mature: true`，NC-17。

## A1. 上游面（全部服务端渲染 HTML，**没有 JSON API**）

| 用途 | 端点 | 实测 |
| --- | --- | --- |
| 最新 | `/ai` | 200，215KB，20 卡/页，共 **1638 部 / 82 页** |
| 最热 | `/ai?sort=hot` | 200，首条与「最新」不同（排序生效）；`&page=N` 也生效 |
| 分页 | `/ai/page/N` | 200；`page/82` = 18 条，`page/83` = **404** ⇒ 末页即 82 |
| 子分类 | `/ai/chengren-duanju`、`/ai/chengren-manju`、`/ai/ai-mogai` | 1218 / 162 / 258 部，分页同为 `/page/N` |
| 搜索 | `/ai/search/<urlencoded 关键词>` | 200，**单页 50 条、无分页**（`/page/2` 返回同一页）；`/ai/search?keyword=` 会 301 到该路径；`/search?keyword=` 是 **404** |
| 详情 | `/ai/<id>-<slug>` | 200，195KB：标题、封面、评分、简介、选集链接 `/ai/<id>-<slug>/episode-N`；**无播放地址** |
| 播放 | `/ai/<id>-<slug>/episode-N` | 200，97KB，内嵌 `<script id="ai-play-boot" type="application/json">` |
| **id 直达** | `/ai/<id>` → `/ai/<id>/episode-N` | **301 到带 slug 的规范 URL** ⇒ itemId 可用纯数字 |

`ai-play-boot` 结构：`{id, title, detail_url, total, current, playlist:[{ep, title, url, play, poster}], next_works[30], share_base}`。
`playlist[].play` = **直给的 HLS 地址**：`https://yd-jhph-hls.tjyyjk.cn/videos5/<hash>/<hash>.m3u8?auth_key=…&v=3&via=91porna`。

## A2. 播放链路（比 pornhub 好做）

| 项 | 实测 |
| --- | --- |
| 清晰度 | **每个 episode 只有一条 m3u8**（单流），无多码率 |
| 加密 | `#EXT-X-KEY:METHOD=AES-128`，key 在 `tp2.adjykj.com/…/crypt.key?auth_key=…`（hls.js 原生支持） |
| 分片 | `tp2.adjykj.com/…/<hash>NNN.ts?auth_key=…`，单段 ~4.7MB，支持 Range |
| **CORS** | m3u8 / key / 分片**全都 `Access-Control-Allow-Origin: *`**（且 `allow-methods: GET,HEAD,OPTIONS`）⇒ **浏览器可直连播放，连 AES key 都能取**，不像 bilibili 必须代理 |
| `x-cdn-auth` 头 | 页面 `cdn-config` 声明 `video_cdn_auth_key=x-cdn-auth` / `value=4aae16c3…`；**A/B 实测不带头也 200**（当前 CDN 未强制）⇒ 建议仍按声明带上，防切 CDN 后失效 |
| 签名时效 | `auth_key` 在本轮实测里**已过期 ~13 分钟仍 200**（宽松窗口）；**不可依赖**，仍须「进播放页现取、播放地址绝不缓存」 |
| 封面 | `pic.adjykj.com/…?auth_key=…`，TTL ~2.7h ⇒ 列表缓存 600s 是安全区 |

## A3. 能力映射（91porna）

| 能力 | 实现 | 注意 |
| --- | --- | --- |
| `home.getSections` | **2 区（Kevin 2026-12-06 定）**：① **AI短剧** = `/ai`（最新 20 条，`more:true`）② **短视频** = `/melonshort/`（21 条，`more:true`） | 2 次请求、间隔 160ms、`retry: 0`：最坏 2 次失败（远低于熔断阈值 5）；`timeoutMs` ≥15s、`maxBytes` ≥1MB |
| `catalog.getCategories` | 3 个子类（成人短剧/成人漫剧/AI魔改）+ `sorts: [最新, 最热]` | 裸数组，不套 `Page` |
| `catalog.list` | `/ai[/<subcat>]/page/N` | 上游总数字段「共 N 部」可填 `total` |
| `search.search` | `/ai/search/<kw>` | **单页 50 条、`next` 恒 `null`**；关键词必须 URL 编码 |
| `media.getDetail` | `/ai/<id>`（301 跟随）→ 详情页解析：标题/封面/简介/评分/总集数 | 无 boot JSON，只有选集链接 |
| `media.resolvePlayback` | `/ai/<id>/episode-<n>` → `ai-play-boot.playlist[ep-1].play` | **单流**（`streams.length === 1`），`format:'hls'` |
| `comments.list` | 不做（评论区需登录） | — |

## A4. 这个源的真实风险

1. **无 API、纯 HTML 解析**：列表靠 `a.drama-card` 正则、播放靠 `ai-play-boot` 内嵌 JSON。前者最脆——站点改版就 `UPSTREAM_CHANGED`。解析必须「缺字段跳过、不硬崩」，并在拿不到卡片时明确报 `UPSTREAM_CHANGED` 而不是返回空列表。
2. **页面很重**：列表 215KB / 详情 195KB / 播放页 97KB ⇒ `maxBytes` 要 ≥1MB，`timeoutMs` ≥15s。
3. **itemId 用纯数字 id**（`3124`），不要用 `<id>-<slug>`：裸 id 有 301 归一，slug 改名不影响已分享地址；拼 URL 时走 `/ai/<id>/episode-<n>` 让站点自己重定向。
4. **内容合规比 pornhub 更敏感**：AI 合成 + 中文站 + 明确成人短剧。`mature: true`、NC-17、成人门禁与隐藏模式同样适用；README 免责声明要写「AI 合成、非真人拍摄」，不要自己加工描述。

## A5. 待拍板（91porna 专属）

1. **peerId**：`91porna.vod`（peerId 允许数字开头，字符集 `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`）？
2. **首页 4 区**：最新 / 最热 / 成人短剧 / 成人漫剧 —— 认可否？
3. **搜索**：单页 50 条、无分页，做不做？（成本很低，建议做）
4. **上不上架 love3p.com**：AI 合成成人内容，站点 `sources` 是否登记由你定；不进站点也能当「本仓可选源」分发。

---

## A6. 追加列表：`/melonshort/`（91短视频）

> 2026-12-06 实测。定案：**并入同一个 `91porna.json`、同一个插件**，作为首页第 6 区「短视频」。
> 理由：它和 `/ai` 是**同一站点、同评级（NC-17）、同一套 HLS CDN**，拆成第二份清单只会让用户多导一次；而它和 `/ai` 的**条目结构不同**（单集短视频 vs 多集短剧），所以在 itemId 上加命名空间前缀区分。

| 项 | 实测 |
| --- | --- |
| 分类 | `/melonshort/` = **91短视频**（title「91短视频 - 热门成人短视频在线播放」），21 卡/页，210KB |
| 分页 | `/melonshort/N`：`/2` = 21 条、**`/499` = 10 条（末页）**、`/500` = **404** |
| 子分类 | `/melonshort/{ai,amateur,fancha,hunjian,mingxing}`（本批不下首屏，留给 catalog 或不做） |
| 卡片取数位 | `<article class="video-card" data-id="39855">` + `<a class="video-card-link" href="/melonshort/video/39855" title="…">` + `img[data-src]`（签名封面） + `<span class="badge-duration">00:38</span>` |
| 详情/播放 | `/melonshort/video/<id>`（196KB）内嵌 `<script id="ms-bootstrap" type="application/json">`，swiper 里 `<li data-id="<id>" data-url="…m3u8?auth_key=…">` 就是当前集的地址 |
| **轻量通道** | **`/melonshort/embed/<id>` 只有 34KB，且已带签名 m3u8** ⇒ detail 与 playback 都走 embed，比详情页省 6 倍 |
| ⚠️ 坑 | ld+json 里的 `contentUrl` **不带 `auth_key`，实测 403** —— 不能用，必须取 `data-url` / `video_url` 里带签名的那个 |
| 播放链路 | 与 `/ai` 完全同一套：HLS + `AES-128`（key 在 `tp4.adjykj.com`），m3u8 `ACAO:*`、分片 **206** ⇒ 浏览器直连可播 |
| 形态 | **单集**（无选集），`playlists: [{id:'main', kind:'main', label:'正片', episodes:[{id:'1', index:1, label:'正片', durationSec}]}]` |

**itemId 命名空间**：`ai:` 前缀给短剧（例 `ai:3124`）、`ms:` 前缀给短视频（例 `ms:39855`）。`:` 属 RFC 3986 `pchar`（`A-Za-z0-9-._~!$&'()*+,;=:@`），**在 itemId 里合法且不用编码**（规范 §3.1）。这样 `getDetail` / `resolvePlayback` 按前缀分派，**不靠 id 形状猜类型**（那类猜测在规范里被明确否决过）。

**⚠️ 首屏请求数**：分区由 6 降到 **2**（AI短剧 / 短视频），`retry: 0` ⇒ 最坏 2 次失败，远低于熔断阈值 5，这条红线不再有争议。首屏 ≈425KB（215 + 210），串行 ~2s。
