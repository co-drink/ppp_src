/**
 * 共享纯函数工具包（HPP 插件通用小工具）。
 *
 * 本文件**不带 export**：由 `scripts/build.mjs` 直接拼接进
 * `plugins/<id>.js` 产物（`plugin-kit.js` + `core.js` ⇒ 单文件、零 import / 零 require，
 * 满足 HPP 契约）。因此这里的标识符都处于产物模块的顶层作用域，
 * 由各源的 core.js 在插件工厂闭包内直接引用。
 *
 * 只放**与具体上游无关**的通用小工具；bilibili 专属的
 * `apiGet` / `httpError` / `upstreamError` / `QUALITY_LABEL` / `SECTIONS`
 * 等一律留在 `src/bilibili/core.js`。
 */

/** 非空字符串 → trim 后的字符串；否则 null。 */
const str = value => (typeof value === 'string' && value.trim() ? value.trim() : null);

/** 正有限数 → 向下取整的正整数；否则 0（用于计数 / 时长 / id 等字段）。 */
const int = value => {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? Math.floor(num) : 0;
};

/**
 * 图片字段常见 `http://`（以及协议相对 `//`），统一升为 https
 * （PPP 出口策略只放行 HTTPS）；非 https 一律返回 null。
 */
const httpsUrl = value => {
  const url = str(value);
  if (!url) return null;
  if (url.startsWith('//')) return 'https:' + url;
  if (/^http:\/\//i.test(url)) return 'https://' + url.slice(7);
  return /^https:\/\//i.test(url) ? url : null;
};

/** 距离 ctx.deadline 还剩多少毫秒；没有 deadline 视为无限。 */
const remainingMs = ctx => {
  if (!ctx || ctx.deadline === null || ctx.deadline === undefined) return Number.POSITIVE_INFINITY;
  return ctx.deadline - Date.now();
};

/**
 * 单次请求的超时预算：取 `maximum` 与剩余 deadline 的较小值；
 * deadline 已耗尽则抛 `TIMEOUT`（需要宿主的 PluginError 构造器，故显式传入 hg）。
 */
const timeoutMs = (hg, ctx, maximum) => {
  if (ctx.deadline === null || ctx.deadline === undefined) return maximum;
  const remaining = Math.floor(ctx.deadline - Date.now());
  if (remaining <= 0) throw new hg.PluginError('TIMEOUT', '调用已超时');
  return Math.min(maximum, remaining);
};

/** CANCELLED / TIMEOUT 属控制类错误，必须原样上抛，不得吞掉或重试。 */
const isControlError = error => !!error && (error.code === 'CANCELLED' || error.code === 'TIMEOUT');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
