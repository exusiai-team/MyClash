// 节点留存（每个机场可选开启）：上游轮换后保留旧节点，每次更新订阅时检测，连得上才返回，3 天连不上就剔除。
// KV 的记录是 { nodes: [{ proxy, aliveAt, checkedAt }] }；不另存健康标记：aliveAt === checkedAt 就是最近一次检测通过
import { cacheKey, CACHE_TTL_SECONDS } from './cache.js';
import { INFO_NODE_RE } from './parse.js';

const RETAIN_PREFIX = 'retain:';
const MAX_HISTORY = 100;
// Workers 同时最多 6 个连接，多开的会排队，排队时间会被算成超时
const PROBE_CONCURRENCY = 6;
const PROBE_TIMEOUT_MS = 1000;
// Workers 只能发 TCP，只走 UDP 的协议没法检测
const UDP_ONLY = new Set(['hysteria', 'hysteria2', 'hy2', 'tuic', 'wireguard', 'masque']);

const retainable = (p) =>
  !INFO_NODE_RE.test(String(p.name)) && p.server && p.port && !p['dialer-proxy'] && !UDP_ONLY.has(String(p.type).toLowerCase());
// 带上端口：同一个 IP 常用不同端口挂好几个节点
const endpoint = (p) => `${p.server}:${p.port}`;

/** 现在上游的节点记为未检测；上游同名或同 server:port 的取代旧记录 */
function reconcile(stored, current, fetchedAt, now) {
  const fresh = current.filter(retainable).map((proxy) => ({ proxy, aliveAt: fetchedAt, checkedAt: 0 }));
  const names = new Set(current.map((p) => p.name));
  const endpoints = new Set(fresh.map((n) => endpoint(n.proxy)));
  const history = stored
    .filter((n) => !names.has(n.proxy.name) && !endpoints.has(endpoint(n.proxy)) && now - n.aliveAt < CACHE_TTL_SECONDS * 1000)
    .sort((a, b) => b.aliveAt - a.aliveAt)
    .slice(0, MAX_HISTORY);
  return { fresh, history };
}

function summarize(history) {
  const healthy = history.filter((n) => n.aliveAt === n.checkedAt).map((n) => n.proxy);
  return { healthy, quarantined: history.length - healthy.length };
}

// 解析错误的原文会带节点内容，不能进日志和订阅
function failure(err) {
  const error = err instanceof SyntaxError ? 'KV 记录格式错误' : String(err?.message ?? err);
  console.error(`节点留存失败：${error}`);
  return { error };
}

// 读取失败要往外抛：当成没有记录的话，下次写回就把历史盖掉了
async function readState(env, url, current, fetchedAt) {
  const key = await cacheKey(url, RETAIN_PREFIX);
  const raw = await env.SUB_STORE.get(key);
  return { key, raw, ...reconcile(raw ? JSON.parse(raw).nodes : [], current, fetchedAt, Date.now()) };
}

async function reachable(connect, { server, port }) {
  // connect() 的 IPv6 地址要加方括号，不加会直接报错
  const hostname = /^[^[].*:/.test(server) ? `[${server}]` : String(server);
  let socket;
  let timer;
  try {
    socket = connect({ hostname, port: Number(port) });
    // 连不上时 closed 与 close() 也会 reject，结果以 opened 为准
    socket.closed.catch(() => {});
    await Promise.race([
      socket.opened,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), PROBE_TIMEOUT_MS);
      }),
    ]);
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
    socket?.close().catch(() => {});
  }
}

// 最久没检测的先测；这次轮不到的保留上次结果
async function probe(nodes, budget) {
  const queue = [...nodes].sort((a, b) => a.checkedAt - b.checkedAt).slice(0, Math.max(0, budget));
  if (!queue.length) return;
  // 动态载入：测试在 Node 里载入 Worker，静态 import 会直接出错
  const { connect } = await import('cloudflare:sockets');
  let next = 0;
  await Promise.all(
    Array.from({ length: PROBE_CONCURRENCY }, async () => {
      while (next < queue.length) {
        const node = queue[next++];
        const ok = await reachable(connect, node.proxy);
        node.checkedAt = Date.now();
        if (ok) node.aliveAt = node.checkedAt;
      }
    }),
  );
}

/**
 * /sub 用：所有开了留存的机场合起来检测一轮，写回记录。
 * entries: [{ url, current, fetchedAt }]，按顺序返回 { healthy, quarantined } 或 { error }
 */
export async function retainNodes(env, entries, budget, background) {
  // 同一个链接列两次时只读、测、写一次
  const reads = new Map();
  for (const { url, current, fetchedAt } of entries) {
    if (!reads.has(url)) reads.set(url, readState(env, url, current, fetchedAt).catch(failure));
  }
  const states = new Map(await Promise.all([...reads].map(async ([url, read]) => [url, await read])));
  const loaded = [...states.values()].filter((s) => !s.error);
  try {
    await probe(loaded.flatMap((s) => s.history), budget);
  } catch (err) {
    const failed = failure(err);
    return entries.map(() => failed);
  }
  for (const { key, raw, fresh, history } of loaded) {
    const nodes = [...fresh, ...history];
    const next = JSON.stringify({ nodes });
    if (next === raw || (!raw && !nodes.length)) continue;
    background(env.SUB_STORE.put(key, next, { expirationTtl: CACHE_TTL_SECONDS }).catch(failure));
  }
  return entries.map(({ url }) => {
    const state = states.get(url);
    return state.error ? { error: state.error } : summarize(state.history);
  });
}

/** 编辑页用：只读记录，不检测 */
export async function retainedNodes(env, url, current) {
  try {
    return summarize((await readState(env, url, current, 0)).history);
  } catch (err) {
    return failure(err);
  }
}
