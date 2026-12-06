/**
 * fetch-upstream.mjs — 依次尝试主站与镜像，返回上游 M3U 文本。
 *
 * 顺序：主站 → 镜像1（jsDelivr）→ 镜像2（ghproxy）。
 * 单次尝试硬上限 20s；全部失败时抛 UpstreamError（调用方必须保留旧产物并以非 0 退出）。
 */

/** 上游源，按优先级排列。 */
export const DEFAULT_SOURCES = [
  'https://raw.githubusercontent.com/fanmingming/live/main/tv/m3u/ipv6.m3u',
  'https://cdn.jsdelivr.net/gh/fanmingming/live@main/tv/m3u/ipv6.m3u',
  'https://mirror.ghproxy.com/https://raw.githubusercontent.com/fanmingming/live/main/tv/m3u/ipv6.m3u',
];

/** 单次尝试的硬上限（契约：≤20s）。 */
export const MAX_TIMEOUT_MS = 20000;

export class UpstreamError extends Error {
  constructor(errors) {
    super(`所有上游源均失败:\n${errors.join('\n')}`);
    this.name = 'UpstreamError';
    this.errors = errors;
  }
}

/**
 * 拉取上游播放列表。
 * @param {{sources?: string[], timeoutMs?: number, fetchImpl?: typeof fetch}} [opts]
 * @returns {Promise<{text: string, source: string}>}
 * @throws {UpstreamError} 全部源失败
 */
export async function fetchUpstream(opts = {}) {
  const sources = opts.sources && opts.sources.length ? opts.sources : DEFAULT_SOURCES;
  const timeoutMs = Math.min(Math.max(1, opts.timeoutMs ?? MAX_TIMEOUT_MS), MAX_TIMEOUT_MS);
  const doFetch = opts.fetchImpl || globalThis.fetch;

  if (typeof doFetch !== 'function') {
    throw new UpstreamError(['当前 Node 不支持全局 fetch（需要 Node 18+）']);
  }

  const errors = [];
  for (const url of sources) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await doFetch(url, {
        signal: controller.signal,
        redirect: 'follow',
        headers: { 'user-agent': 'ppp-fanmingming/0.1 (+https://github.com/<owner>/ppp_fanmingming)' },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      if (!text || !text.includes('#EXTINF')) {
        throw new Error('响应不是有效的 M3U 播放列表（缺少 #EXTINF）');
      }
      return { text, source: url };
    } catch (err) {
      const msg = err && err.name === 'AbortError' ? `超时（>${timeoutMs}ms）` : (err && err.message) || String(err);
      errors.push(`${url} → ${msg}`);
    } finally {
      clearTimeout(timer);
    }
  }
  throw new UpstreamError(errors);
}

export default fetchUpstream;
