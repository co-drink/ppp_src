# HANDOFF · 备用域名（`m=` / `mirrors`）为什么对 hghub 有效、对 ppp_src 无效

- 日期：2026-12-09
- 结论一句话：**现有的这些「备用域名」是站点镜像，不是文档镜像**——它们只镜像站点自己的页面/接口（还会 301 跳域名），对 jsDelivr 的 `/gh/…` 路径一律 404。`m=` 的候选是「换域名不换 path」，所以文档取不到 ⇒ 导入/回退失败。
- 涉及仓：`ppp_site`（镜像注册）、`lunabox`（数据层镜像）、`ppp_src`（本仓，已修）

---

## 1. 实测证据（2026-12-09，本机直连）

### 1.1 这些域名对 `/gh/…` 一律 404

| 请求 | 结果 |
| --- | --- |
| `https://hm75.iddprxiou.cc/gh/brady2037/hghub-plugin@main/manifest.json` | **404**，body `404 page not found`（18B，Go 默认页） |
| `https://hm75.iddprxiou.cc/gh/co-drink/ppp_src@main/bilibili.json` | **404**，同上 |
| `https://sysu.yiygftzog.cc/gh/co-drink/ppp_src@main/91porna.json` | **404**，`text/html` 185KB（站点 404 页） |
| `https://483f.osifzwus.cc/gh/…/91porna.json` | **404**，`text/html` 184KB |

→ **连 hghub 自己的清单路径在这些域名上也是 404**。hghub「能用」不是因为它能当文档镜像。

### 1.2 它们是站点镜像（301 换域名）

| 请求 | 结果 |
| --- | --- |
| `https://hm75.iddprxiou.cc/` | 200，**黄果短剧官网**首页 |
| `https://sysu.yiygftzog.cc/ai` | **301** → `https://www.vepkdxliy.cc/ai` → 200 / 217KB，标题「AI成人短剧…91视频\|91porn」 |
| `https://sysu.yiygftzog.cc/melonshort/` | **301** → `https://best.vepkdxliy.cc/melonshort/` |
| `https://483f.osifzwus.cc/ai` | **301** → `https://box.vepkdxliy.cc/ai` |

### 1.3 数据层替换其实是**有效**的（模拟客户端验证）

把插件的上游 host `91porna.com` 换成 `sysu.yiygftzog.cc`（保持 path，301 跟随）：

```
home 分区数 = 2 ；分区 ai 条目数 = 20
首条 = { id: 'ai:3124', title: '操完女友又操她闺蜜' }   ← 与直连 91porna.com 结果一致
```

→ **站点级镜像救的是「数据层」**（分类页/列表页），不是「文档层」（导入取清单）。

### 1.4 文档层真正可用的备用域名（sha256 与本地逐字节一致）

`bilibili.json` / `pornhub.json` / `91porna.json` / `lv0/fanmingming/dist/tv.json` 四份，以下四种来源**全部 200 且 sha256 相同**：

- `https://ghfast.top/https://raw.githubusercontent.com/co-drink/ppp_src/main/<path>`
- `https://raw.githubusercontent.com/co-drink/ppp_src/main/<path>`
- `https://fastly.jsdelivr.net/gh/co-drink/ppp_src@main/<path>`
- `https://gcore.jsdelivr.net/gh/co-drink/ppp_src@main/<path>`

---

## 2. 根因

规范 §3.3 两级候源 / §3.9 逐候选哈希：候选取 `主 src → 各 m → 文档内 mirrors`，**每个候选都是「换域名、保留原 path」**，并且**逐个跑 sha256 校验**。

所以 `m=` 里的域名必须能服务**源文档的那条 path**。站点镜像（`*.vepkdxliy.cc` / `hm75.iddprxiou.cc` 这类）做不到：

- 对 `/gh/<owner>/<repo>@<ref>/<file>` → 404；
- 即使个别站点在自己域名下放了自家插件的副本，也只对**自家 repo** 有效，不能泛化。

`ppp_site` 目前的镜像注册**只做域名格式归一、不实拉、不比对哈希**（Kevin 2026-12-09 裁定「风险自担」）。后果就是：任何站点镜像都能被登记成 `m=`，然后用户按 `m=` 导入/回退时全部 404 —— 正是本次现象。

---

## 3. 给 `ppp_site` 的修改要求

### 3.1 注册时实拉校验（必须）

`addSourceMirror()` 在扣费/入库前，用**该源自己的 path** 探测候选镜像：

```
GET https://<mirrorHost><url(sources.url) 的 path+-query>
期望：2xx  +  content-type 属 JSON 类  +  （sources.sha256 存在时）响应体 sha256 与库内一致
```

- 探测超时 ≤5s、只发 1 次、不跟随到别的域名再算成功（跨域 301 落到 200 的，按「不能服务该 path」处理，直接判失败）；
- 失败 → 拒绝注册，返回可读原因：`该备用域名无法提供此源的文档（HTTP 404 / 内容不是 JSON / 内容哈希与登记值不一致）`；
- 站点侧**仍不担保内容可信**（这点与 Kevin 的裁定一致：sha 一致只证明「同一份字节」，不证明来源可信）。

### 3.2 两类镜像必须分开存、分开用（必须）

| 类别 | 用途 | 能否进导入 URI 的 `m=` |
| --- | --- | --- |
| **文档镜像**（能服务源文档 path、sha 一致） | 导入 / 文档回退 | **能**，且只有它能 |
| **站点镜像**（只镜像插件上游站点） | 客户端数据层重试 | **不能**（填进 `m=` 只会 404） |

若站点要继续支持「站点镜像」，另设字段/表（例如 `source_site_mirrors`），并在 UI 上写明「此域名只用于数据层，不能作为导入地址的备用域名」。

### 3.3 存量数据处置

- `source_mirrors` 里现有记录需要按 3.1 重新探测：**探测不通过的软删（deleted_at）**，并给提交者一条通知；
- 生成 `importUri` 时只能取「探测通过」的镜像（否则等于给用户发一条注定失败的地址）。

---

## 4. 给 `lunabox` 的说明（可选改动）

- 数据层镜像替换本身**没问题**：`rewriteRequest()` 保留 path、`mirrorFetch()` 只在主域失败时重试；`src-tauri` 的 `reqwest` 用 `Policy::limited(10)` 会跟随 301，实测经站点镜像能把 91porna 的 `/ai` 解析出 20 条。
- 唯一注意：`RETRY_STATUS` 不含 404（合理）——**文档层**遇到镜像 404 时由 Runtime 换下一个候选，不在 `mirrorFetch` 里重试。
- 建议（非必须）：日志里区分「文档镜像」与「站点镜像」两种命中，便于用户自查。

---

## 5. 本仓（`ppp_src`）已做的修复

四份文档的 `mirrors` 各登记 **4 条真正可用的文档镜像**（顺序：ghfast.top → raw → fastly → gcore），`lv0` 的 `MIRRORS` 常量同源更新并重建 `dist/tv.json`。README 增「两级别名，别混用」说明。
