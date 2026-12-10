/**
 * emit-ppp.mjs — 纯函数：把解析出的频道条目编译成 PPP L0 静态档文档。
 *
 * 约束：无 I/O、无全局状态；输入相同则输出相同（generatedAt 由参数注入）。
 * 参见 schemas/ppp-static.schema.json（PPP Static Source L0 v0.2）。
 */

export const PPP_VERSION = '0.2';
export const PEER_ID = 'fanmingming-iptv';
export const PEER_NAME = 'fanmingming 直播源（IPv6）';
/**
 * 分发镜像：主地址是 jsDelivr（清单/深链只用主地址），raw 仅作回退。
 * 同一份文档的等价内容；绝对 https URL，≤4 条（PPP schema 约束）。
 */
export const MIRRORS = [
  // 文档级备用域名（等价副本，绝对 https）：必须能服务**同一条路径**，否则导入期按 m=/mirrors 回退时会 404。
  'https://ghfast.top/https://raw.githubusercontent.com/co-drink/ppp_src/main/lv0/fanmingming/dist/tv.json',
  'https://raw.githubusercontent.com/co-drink/ppp_src/main/lv0/fanmingming/dist/tv.json',
  'https://fastly.jsdelivr.net/gh/co-drink/ppp_src@main/lv0/fanmingming/dist/tv.json',
  'https://gcore.jsdelivr.net/gh/co-drink/ppp_src@main/lv0/fanmingming/dist/tv.json',
];

const HTTP_URL_RE = /^https?:\/\/\S+$/i;
const IPV6_LITERAL_RE = /^https?:\/\/\[/i;
const HTTPS_RE = /^https:\/\//i;
/** id 禁止空白与 / ? #（schema: ^[^\s/?#]+$） */
const ID_BAD_RE = /[\s/?#]/;

/**
 * 生成 slug：小写、只保留 Unicode 字母与数字（中文等 CJK 属于字母，必须保留，
 * 否则纯中文频道名会得到空 id），其余符号全部去掉。
 * @param {string} s
 * @returns {string}
 */
export function slugify(s) {
  return String(s ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

/**
 * 规范化播放地址：去掉末尾的「空 query」问号（如 `.../1.m3u8?` → `.../1.m3u8`）。
 * 用于去重比对，也用于写入产物（语义等价）。
 * @param {string} url
 * @returns {string}
 */
export function normalizeUrl(url) {
  const u = String(url ?? '').trim();
  if (u.endsWith('?')) return u.slice(0, -1);
  return u;
}

/**
 * 是否是合法的 http(s) 地址（PPP episodeUrl 允许 ^https?://，且不得含空白）。
 * @param {string} url
 * @returns {boolean}
 */
export function isHttpUrl(url) {
  return HTTP_URL_RE.test(String(url ?? '').trim());
}

/**
 * 传输类型标签：http 明文 + IPv6 字面量 → 移动IPv6；其余（https CDN）→ CDN。
 * @param {string} url
 * @returns {'移动IPv6'|'CDN'}
 */
export function urlLabel(url) {
  return IPV6_LITERAL_RE.test(url) ? '移动IPv6' : 'CDN';
}

/**
 * 分组 → category id（slug）。
 * @param {string} group
 * @returns {string}
 */
export function categorySlug(group) {
  const s = slugify(group);
  return s || '未分组';
}

/**
 * 为一批频道生成全局唯一 id；冲突时追加 -2、-3…
 * @param {string[]} candidates
 * @returns {string[]}
 */
export function uniqueIds(candidates) {
  const used = new Set();
  return candidates.map((base) => {
    let id = base || 'channel';
    if (id.length > 128) id = id.slice(0, 128);
    if (!id || ID_BAD_RE.test(id)) id = 'channel';
    if (!used.has(id)) {
      used.add(id);
      return id;
    }
    let n = 2;
    let next;
    do {
      next = `${id.slice(0, 120)}-${n}`;
      n += 1;
    } while (used.has(next));
    used.add(next);
    return next;
  });
}

/**
 * 编译 PPP L0 静态档。
 *
 * 规则：
 * - 丢弃非 http(s) / 空 URL 条目；按规范化 URL 去重（保留先出现者）。
 * - item.id = tvg-name（无则用频道名）的 slug，全局唯一。
 * - cover 仅保留 https 的 tvg-logo（http logo 丢弃）。
 * - tags = [分组, 传输类型, 'ipv6']；categoryIds = [分组 slug]。
 * - 每条 item 固定一个 playlist（id=live, kind=main, label=直播），
 *   一个 episode（id=live, index=1, label=直播），urls ≤ 8（此处恒为 1）。
 *
 * @param {Array<{attrs:Record<string,string>, title:string, url:string}>} channels
 * @param {{now?: Date}} [opts]
 * @returns {Record<string, unknown>} 符合 ppp-static.schema.json 的文档
 */
export function emitPPP(channels, opts = {}) {
  const now = opts.now instanceof Date ? opts.now : new Date();

  // 1) 过滤 + 规范化 + 按 URL 去重（保留先出现者）
  const seen = new Set();
  const kept = [];
  for (const ch of channels || []) {
    if (!isHttpUrl(ch?.url)) continue;
    const url = normalizeUrl(ch.url);
    if (!isHttpUrl(url)) continue;
    if (seen.has(url)) continue;
    seen.add(url);
    kept.push({ ...ch, url });
  }

  // 2) 分组：按首次出现顺序去重
  const groups = [];
  for (const ch of kept) {
    const g = (ch.attrs && ch.attrs['group-title'] ? String(ch.attrs['group-title']) : '').trim() || '未分组';
    if (!groups.includes(g)) groups.push(g);
  }
  const categories = groups.map((g) => ({ id: categorySlug(g), label: g }));

  // 3) 条目
  const bases = kept.map((ch) => {
    const tvgName = (ch.attrs && ch.attrs['tvg-name'] ? String(ch.attrs['tvg-name']) : '').trim();
    return slugify(tvgName || ch.title || '');
  });
  const ids = uniqueIds(bases);

  const items = kept.map((ch, i) => {
    const group = (ch.attrs && ch.attrs['group-title'] ? String(ch.attrs['group-title']) : '').trim() || '未分组';
    const scheme = ch.url.split(':')[0].toLowerCase();
    const logo = (ch.attrs && ch.attrs['tvg-logo'] ? String(ch.attrs['tvg-logo']) : '').trim();

    const item = {
      id: ids[i],
      title: String(ch.title || '').trim() || ids[i],
      type: 'channel',
      tags: [group, scheme, 'ipv6'],
      categoryIds: [categorySlug(group)],
      playlists: [
        {
          id: 'live',
          kind: 'main',
          label: '直播',
          episodes: [
            {
              id: 'live',
              index: 1,
              label: '直播',
              urls: [{ url: ch.url, format: 'hls', label: urlLabel(ch.url) }],
            },
          ],
        },
      ],
    };
    // cover：仅 https 的 tvg-logo
    if (HTTPS_RE.test(logo) && isHttpUrl(logo)) item.cover = logo;
    return item;
  });

  return {
    ppp: PPP_VERSION,
    peer: {
      id: PEER_ID,
      name: PEER_NAME,
      contentType: 'live',
      mature: false,
      description: `上游 fanmingming/live 的 IPv6 直播线路，共 ${items.length} 个频道`,
    },
    categories,
    mirrors: [...MIRRORS],
    items,
    next: null,
    generatedAt: now.toISOString(),
  };
}

export default emitPPP;
