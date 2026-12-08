# HANDOFF · `ppp_fanmingming` 仓库删除后的示例地址收尾

- 状态：**仓库已删除（2026-12-09）**，本文件是给 `ppp` / `ppp_site` 两个仓的收尾依据
- 已完成的核对（ppp_src 侧）：旧地址 `cdn.jsdelivr.net/gh/co-drink/ppp_fanmingming@main/dist/tv.json` 与对应 raw **均为 404**；新地址 `…/ppp_src@main/lv0/fanmingming/dist/tv.json` 的 CDN 与 raw **sha256 与本地 `dist/tv.json` 逐字节相同**；生产库 `sources.id=2` 的 `sha256` 亦与之相同
- 结论：**订阅面零断链**，剩下只有「示例文字指向已删仓」

---

## 给 `co-drink/ppp`（规范仓）

只动 `docs/PPP.spec.md`（**不要**动 `packages/**` 单测里的字符串——那里是解析器用例，不请求网络，删仓无影响）：

| 行 | 现值 | 改为 |
| --- | --- | --- |
| 808 | `ppp://d/raw.githubusercontent.com/co-drink/ppp_fanmingming/main/dist/tv.json ; path 形态，未分级·严` | `ppp://d/raw.githubusercontent.com/co-drink/ppp_src/main/lv0/fanmingming/dist/tv.json ; path 形态，未分级·严` |
| 909 | `（如 `…/ppp_fanmingming@v1.2.3/dist/tv.json`、`…/@<40-hex>/…`）` | 中性化：`（如 `…/<owner>/<repo>@v1.2.3/<file>.json`、`…/@<40-hex>/…`）` |
| 910 | `（真机联调实测：`ppp_fanmingming/dist/tv.json` 由 CI 定期重生成…）` | 中性化：`（真机联调实测：L0 静态档由 CI 定期重生成…）` |

要求：
1. **只换地址/中性化，不改条款语义、不改字段口径、不改错误码（仍十四）、不改地址形态**；
2. 按仓内「升版检查表」五处同改（H1 / 规范版本 / 修订记录 / §0.2 / 附 B），版本号由 Jing 按现行 v1.2 之后顺延；
3. 改完 `pnpm publish-docs` 推 `co-drink/pppig`，并回读 raw 的 sha256 与本地一致；
4. `pppig` 一更新，`ppp_site` 的 `build` 会因 `sync-spec --check` 变红，**两端要在同一窗口落地**（见下）。

## 给 `co-drink/ppp_site`（站点仓）

| 文件:行 | 现值 | 改为 |
| --- | --- | --- |
| `src/app/about/page.tsx:31` | `<strong>ppp_fanmingming</strong>（PPP L0 · 直播）：` | `<strong>ppp_src · lv0/fanmingming</strong>（PPP L0 · 直播）：` |
| `src/app/about/page.tsx:33` | `https://cdn.jsdelivr.net/gh/co-drink/ppp_fanmingming@main/dist/tv.json` | `https://cdn.jsdelivr.net/gh/co-drink/ppp_src@main/lv0/fanmingming/dist/tv.json` |
| `src/app/about/page.tsx:68` | `buildImportUri("https://cdn.jsdelivr.net/gh/co-drink/ppp_fanmingming@main/dist/tv.json")` | `buildImportUri("https://cdn.jsdelivr.net/gh/co-drink/ppp_src@main/lv0/fanmingming/dist/tv.json")` |
| `src/components/AdminPanel.tsx:149` | `placeholder="ppp_fanmingming / ppp_bili_kn …"` | `placeholder="ppp_src / ppp_bili_kn …"` |

要求：
1. **`content/PPP.spec.md` 不得手改** —— 它是 pppig 的逐字节镜像，只能 `npm run sync-spec`；
2. 改完 `npm run build`（含 `sync-spec --check`）必须绿、`npm run check-spec` OK；
3. `grep -rn "ppp_fanmingming" src content` 应为 **0**；
4. 只加自己的文件，**严禁 `git add -A`**（该仓工作区常有他人未提交改动）。

---

## 不需要任何动作的仓

- `ppp_src`：已改完并推送（`lv0/fanmingming/README.md` 全部指向自身；drift 兜底改指 `pppig`；`schemas/` 已同步 pppig 现行版）
- `pppig`：镜像由 `publish-docs` 推，不手改
- `lunabox`：`src/deeplink.test.ts` 3 处旧地址是**解析器字符串用例**，不请求网络，删仓不影响；下次动该文件时顺手换即可
