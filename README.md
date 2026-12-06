# ppp_src

PPP 多源仓：**L1 插件源（仓根）+ L0 静态档（`lv0/` 子目录）**。由 `ppp_bilibili` 与
`ppp_fanmingming` 合并而来（不保留旧仓 git 历史），旧仓原样留存、之后归档。

> 详细限制（风控 / 缓存 / 播放地址时效 / 不支持的能力等）**见各源清单的 `description` 字段**，
> 本文只做一览与订阅入口，后续由 Jing 重写。

## 源一览

| 源 | 层级 | 形态 | 清单 / 产物 | 说明 |
| --- | --- | --- | --- | --- |
| bilibili | L1 插件 | 单文件 ES 模块（零 `import` / 零 `require`） | `bilibili.json` → `plugins/bilibili.vod.js` | 哔哩哔哩排行榜/分区、视频详情与分 P、免登录 720P MP4 播放；无搜索 |
| 91porna | L1 插件 | 单文件 ES 模块（零 `import` / 零 `require`） | `91porna.json` → `plugins/91porna.vod.js` | 成人源（NC-17）：AI 短剧 `/ai` + 短视频 `/melonshort/` 两区、子类与排序、搜索、选集、HLS 播放（AES-128）；itemId 用 `ai:` / `ms:` 前缀 |
| fanmingming | L0 静态档 | 构建管线编译出的 JSON | `lv0/fanmingming/dist/tv.json` | fanmingming/live 的 IPv6 IPTV 线路表（82 频道），每 6 小时刷新 |

## 订阅地址

**bilibili（L1 清单，仓根）**

```
https://cdn.jsdelivr.net/gh/co-drink/ppp_src@main/bilibili.json
```

镜像（raw，仅回退；即清单 `mirrors` 登记的那条）：

```
https://raw.githubusercontent.com/co-drink/ppp_src/main/bilibili.json
```

**fanmingming（L0 静态档）**

```
https://cdn.jsdelivr.net/gh/co-drink/ppp_src@main/lv0/fanmingming/dist/tv.json
```

镜像（raw，仅回退；即产物 `mirrors` 登记的那条）：

```
https://raw.githubusercontent.com/co-drink/ppp_src/main/lv0/fanmingming/dist/tv.json
```

## 开发

```bash
npm ci
npm run build      # 拼接 src/shared/plugin-kit.js + src/bilibili/core.js → plugins/bilibili.vod.js
npm run build -- --check   # 幂等闸：重建与入库产物逐字节比对（CI 跑这个）
npm test           # 离线测试（tests/，node --test）
npm run validate   # 遍历仓内所有清单 JSON 做 schema + meta 一致性校验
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
