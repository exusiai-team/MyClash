// 按订阅的 hosts 改写节点 server：改写后输出的配置不必再带订阅的 hosts。
// 逻辑取自 AIsouler/MyClash 的 Script.js（MIT License, Copyright (c) 2026 AIsouler）
import {
  createDomainMatcher,
  hostSpecificity,
  isIpAddress,
  isLocalListenDns,
  isSingleLocalListenDns,
  matchDomainPattern,
  nodeDomains,
  parseListenValue,
  toDnsList,
} from './dns.js';
import { SOURCE_KEY, SOURCES_KEY } from './meta.js';

/** 默认就走 TLS、SNI 字段叫 sni 的协议 */
const SNI_TYPES = new Set(['trojan', 'hysteria', 'hysteria2', 'tuic', 'anytls']);

/** 没写 SNI、ws 没写 Host 头时，内核都拿 server 顶上；server 换掉后要写入原域名，否则会拿新地址去握手 */
function keepDomain(node, domain) {
  if (isIpAddress(domain)) return {};
  const type = String(node.type ?? '').toLowerCase();
  const out = {};
  const ws = node['ws-opts'];
  const hasHost = Object.keys(ws?.headers ?? {}).some((k) => k.toLowerCase() === 'host');
  if (node.network === 'ws' && !hasHost) out['ws-opts'] = { ...ws, headers: { ...ws?.headers, Host: domain } };
  if (node.sni || node.servername) return out;
  if (SNI_TYPES.has(type) || (type === 'http' && node.tls)) out.sni = domain;
  // 原本就有 Host 头时，内核拿它当 servername
  else if ((type === 'vless' || type === 'vmess') && node.tls && !(node.network === 'ws' && hasHost)) out.servername = domain;
  return out;
}

/**
 * 预建 hosts 索引，返回「域名 → 命中条目」。入参已按 hostSpecificity 降序；
 * 同类型命中时取 hosts 里靠前的一条
 */
function createHostFinder(entries) {
  const exact = new Map();
  const plus = new Map();
  const dot = new Map();
  const wildcards = [];
  entries.forEach((entry, index) => {
    const pattern = entry[0].toLowerCase();
    const level = hostSpecificity(pattern);
    if (level === 0) return void wildcards.push(entry);
    const [map, key] = level === 3 ? [exact, pattern] : level === 2 ? [plus, pattern.slice(2)] : [dot, pattern.slice(1)];
    if (!map.has(key)) map.set(key, { entry, index });
  });
  const firstOf = (map, keys) => {
    let found = null;
    for (const key of keys) {
      const item = map.get(key);
      if (item && (!found || item.index < found.index)) found = item;
    }
    return found?.entry;
  };
  return (domain) => {
    const hit = exact.get(domain)?.entry;
    if (hit) return hit;
    const parts = domain.split('.');
    const suffixes = parts.map((_, i) => parts.slice(i).join('.'));
    return firstOf(plus, suffixes) ?? firstOf(dot, suffixes.slice(1)) ?? wildcards.find(([p]) => matchDomainPattern(p, domain));
  };
}

/** 按 hosts 改写节点 server，支持链式映射（a → b → c）；回环映射靠已访问集合终止 */
export function applyHosts(nodes, hosts) {
  if (!hosts || typeof hosts !== 'object') return nodes;
  const entries = Object.entries(hosts)
    .filter(([, v]) => (typeof v === 'string' && v.length > 0) || (Array.isArray(v) && v.length > 0))
    .sort((a, b) => hostSpecificity(b[0]) - hostSpecificity(a[0]));
  if (!entries.length) return nodes;

  const targetOf = (value) => {
    if (Array.isArray(value)) value = value.find((v) => typeof v === 'string' && v.length > 0);
    return typeof value === 'string' && value.length > 0 ? value : null;
  };
  const find = createHostFinder(entries);
  const cache = new Map();
  const resolve = (server) => {
    if (cache.has(server)) return cache.get(server);
    const seen = new Set();
    let current = server.toLowerCase();
    let result = server;
    while (!seen.has(current)) {
      seen.add(current);
      const entry = find(current);
      const target = entry && targetOf(entry[1]);
      if (!target) break;
      result = target;
      current = target.toLowerCase();
    }
    cache.set(server, result);
    return result;
  };
  return nodes.map((node) => {
    if (typeof node.server !== 'string') return node;
    const server = resolve(node.server);
    return server === node.server ? node : { ...node, server, ...keepDomain(node, node.server) };
  });
}

/**
 * 什么时候按 hosts 改写（满足一个即可）：
 * 1. 订阅没有 proxy-server-nameserver；
 * 2. proxy-server-nameserver 只有一个，且指向本机 listen；
 * 3. 某个节点域名的 policy 条目只有一个 DNS，且指向本机 listen
 */
export function shouldApplyHosts(dnsConfig, nodes) {
  const dns = dnsConfig || {};
  const listen = parseListenValue(dns.listen);
  const psn = toDnsList(dns['proxy-server-nameserver']);
  if (psn.length === 0) return true;
  if (psn.length === 1 && isLocalListenDns(psn[0], listen)) return true;
  const isNodeDomain = createDomainMatcher(nodeDomains(nodes));
  return Object.entries({ ...dns['nameserver-policy'], ...dns['proxy-server-nameserver-policy'] }).some(
    ([domain, value]) => isNodeDomain(domain) && isSingleLocalListenDns(value, listen),
  );
}

/**
 * 需要时按 hosts 改写节点 server。带来源元数据时各机场只用自己的 dns / hosts，不串用；
 * 没有来源的节点用配置顶层的。顺序不变，O(节点数 + hosts 条数·log)
 */
export function resolveNodeServers(config, nodes) {
  const sources = Array.isArray(config[SOURCES_KEY]) ? config[SOURCES_KEY] : [];
  const buckets = new Map();
  for (const node of nodes) {
    const source = sources[node[SOURCE_KEY]] ?? config;
    if (!buckets.has(source)) buckets.set(source, []);
    buckets.get(source).push(node);
  }
  const resolved = new Map();
  for (const [source, own] of buckets) {
    if (!shouldApplyHosts(source.dns, own)) continue;
    applyHosts(own, source.hosts).forEach((node, i) => resolved.set(own[i], node));
  }
  return nodes.map((node) => resolved.get(node) ?? node);
}
