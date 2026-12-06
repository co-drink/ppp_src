/**
 * parse-m3u.mjs — 纯函数：把 M3U/M3U8 播放列表文本解析为频道条目数组。
 *
 * 不做任何 I/O、不做去重、不丢弃条目（丢弃规则在 emit-ppp.mjs）。
 * 能处理：属性带引号、引号内含逗号、标题含逗号、CRLF、BOM、空行、
 * 普通注释行（#EXTM3U / #EXTVLCOPT 等）以及缺失 URL 的条目（url 为空串）。
 */

/**
 * 解析单行 #EXTINF。
 * @param {string} line 以 #EXTINF: 开头的一行
 * @returns {{duration:number, attrs:Record<string,string>, title:string}|null}
 */
export function parseExtInf(line) {
  const m = /^#EXTINF:\s*(-?\d+(?:\.\d+)?)\s*/i.exec(line);
  if (!m) return null;

  // 属性区结束于「引号外的第一个逗号」，这样引号内含逗号也不会被截断。
  let i = m.index + m[0].length;
  let inQuote = false;
  let sep = -1;
  for (; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      inQuote = !inQuote;
    } else if (ch === ',' && !inQuote) {
      sep = i;
      break;
    }
  }

  const attrStart = m.index + m[0].length;
  const attrText = sep === -1 ? line.slice(attrStart) : line.slice(attrStart, sep);
  const title = sep === -1 ? '' : line.slice(sep + 1).trim();

  const attrs = {};
  // 支持 key="value" 与 key=value（无引号）两种写法。
  const re = /([A-Za-z0-9_.:-]+)\s*=\s*("([^"]*)"|[^,\s]+)/g;
  let am;
  while ((am = re.exec(attrText)) !== null) {
    attrs[am[1]] = am[3] !== undefined ? am[3] : am[2];
  }

  return { duration: Number(m[1]), attrs, title };
}

/**
 * 解析整个 M3U 文本。
 * @param {string} text
 * @returns {Array<{attrs:Record<string,string>, title:string, url:string, duration:number}>}
 *   url 为原始字符串；缺失 URL 时为 ''（是否丢弃由 emit 阶段决定）。
 */
export function parseM3U(text) {
  const src = String(text).replace(/^\uFEFF/, '');
  const lines = src.split(/\r?\n/);
  const out = [];
  let pending = null;

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;

    if (line.startsWith('#')) {
      if (/^#EXTINF:/i.test(line)) {
        const parsed = parseExtInf(line);
        if (parsed) {
          // 上一个 EXTINF 没等到 URL，按「空 URL」保留（后续由 emit 决定丢弃）。
          if (pending) out.push({ ...pending, url: '' });
          pending = parsed;
        }
      }
      // 其余指令/注释一律忽略。
      continue;
    }

    // 非 # 行视为 URL 行。
    if (pending) {
      out.push({ ...pending, url: line });
      pending = null;
    }
  }

  if (pending) out.push({ ...pending, url: '' });
  return out;
}

export default parseM3U;
