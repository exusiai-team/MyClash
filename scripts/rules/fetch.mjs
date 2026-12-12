// 抓取上游：网络错误、5xx、403/429 重试；内容为空、是 HTML（CDN 错误页、登录页）或格式不对就报错，不让坏数据进快照
export const contentLines = (text) =>
  text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));

// 上游 provider 写的是 jsDelivr 的 /gh/ 地址，jsDelivr 偶尔对 Actions 的机器回 403；
// 构建时直接从 GitHub 原始文件地址取同一份文件，规则内容与客户端拿到的一样
export function githubRawUrlOf(url) {
  const found = url.match(/^https:\/\/(?:[\w-]+\.)?jsdelivr\.net\/gh\/([^/]+)\/([^@/]+)@([^/]+)\/(.*)$/);
  return found ? `https://raw.githubusercontent.com/${found[1]}/${found[2]}/${found[3]}/${found[4]}` : url;
}

export function looksLikeHtml(text) {
  const head = text.slice(0, 2048).trimStart().toLowerCase();
  return head.startsWith('<!doctype') || head.startsWith('<html') || head.startsWith('<head') || head.startsWith('<body') || /<html[\s>]/.test(head);
}

export function assertRuleText(text, url) {
  if (!text || !text.trim()) throw new Error(`${url} 内容为空`);
  if (looksLikeHtml(text)) throw new Error(`${url} 返回的是 HTML，不是规则清单`);
  if (contentLines(text).length === 0) throw new Error(`${url} 没有任何规则`);
  return text;
}

// mrs 是 zstd 压缩的二进制（魔数 28 B5 2F FD）
const ZSTD_MAGIC = [0x28, 0xb5, 0x2f, 0xfd];
export function assertMrs(buf, url) {
  if (!buf || buf.length < 16) throw new Error(`${url} 内容为空或过短`);
  if (!ZSTD_MAGIC.every((b, i) => buf[i] === b)) {
    const text = Buffer.from(buf.subarray(0, 256)).toString('utf8');
    throw new Error(`${url} 不是 mrs 文件${looksLikeHtml(text) ? '（返回的是 HTML）' : ''}`);
  }
  return buf;
}

const RETRY_STATUS = new Set([403, 408, 425, 429, 500, 502, 503, 504]);

/**
 * 抓取 url；binary 为 true 时返回 Buffer，否则返回文本。
 * fetchImpl、sleep 可注入（测试用）
 */
export async function fetchWithRetry(url, { binary = false, tries = 4, timeoutMs = 60_000, fetchImpl = fetch, sleep } = {}) {
  const wait = sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  for (let i = 1; ; i++) {
    let reason;
    try {
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs), redirect: 'follow' });
      if (res.ok) return binary ? Buffer.from(await res.arrayBuffer()) : await res.text();
      reason = `HTTP ${res.status}`;
      if (!RETRY_STATUS.has(res.status) || i >= tries) throw new Error(`抓取 ${url} 失败：${reason}`);
    } catch (err) {
      if (err.message.startsWith(`抓取 ${url}`)) throw err;
      reason = err.message;
      if (i >= tries) throw new Error(`抓取 ${url} 失败：${reason}`);
    }
    console.warn(`抓取 ${url} 失败（${reason}），${i * 5} 秒后重试`);
    await wait(i * 5000);
  }
}

// 并发上限 limit，任何一个失败整体失败（调用方不会写出半成品）
export async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  let failed;
  const worker = async () => {
    while (!failed && next < items.length) {
      const i = next++;
      try {
        results[i] = await fn(items[i], i);
      } catch (err) {
        failed ??= err;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  if (failed) throw failed;
  return results;
}
