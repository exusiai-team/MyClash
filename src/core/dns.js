// DNS 地址、监听地址、域名模式与 hosts 的纯函数工具（与内核无关）。
// 逻辑取自 AIsouler/MyClash 的 Script.js（MIT License, Copyright (c) 2026 AIsouler）

/** server 是不是 IP 地址（IPv4 / IPv6） */
export function isIpAddress(server) {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(server) || server.includes(':');
}

/** IPv6 归一化（展开压缩写法、小写、再按 RFC 5952 压缩），便于等价比较；非 IPv6 或非法写法原样返回 */
export function canonicalIp(ip) {
  if (typeof ip !== 'string' || !ip.includes(':')) return ip;
  const halves = ip.trim().toLowerCase().split('::');
  if (halves.length > 2) return ip;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = 8 - head.length - tail.length;
  if (halves.length === 2 ? fill < 1 : fill !== 0) return ip;
  const groups = [...head, ...Array(halves.length === 2 ? fill : 0).fill('0'), ...tail];
  if (!groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return ip;

  const parts = groups.map((g) => parseInt(g, 16).toString(16));
  let bestStart = -1;
  let bestLength = 1;
  for (let i = 0; i < 8; ) {
    if (parts[i] !== '0') {
      i++;
      continue;
    }
    let end = i;
    while (end < 8 && parts[end] === '0') end++;
    if (end - i > bestLength) {
      bestStart = i;
      bestLength = end - i;
    }
    i = end;
  }
  if (bestStart < 0) return parts.join(':');
  return `${parts.slice(0, bestStart).join(':')}::${parts.slice(bestStart + bestLength).join(':')}`;
}

/** DNS 列表写法统一成数组：单值包成数组、空值忽略、剔除空白项 */
export function toDnsList(raw) {
  return (Array.isArray(raw) ? raw : raw === undefined || raw === null ? [] : [raw]).filter((dns) => String(dns ?? '').trim() !== '');
}

/** 去掉 DNS 地址的「#策略组」后缀；后缀含 direct 或 直连 时统一改成 #DIRECT */
export function stripDnsSuffix(dns) {
  const str = String(dns);
  const hash = str.indexOf('#');
  if (hash === -1) return str;
  const prefix = str.slice(0, hash).trim();
  const suffix = str.slice(hash + 1).toLowerCase().trim();
  return suffix.includes('direct') || suffix.includes('直连') ? `${prefix}#DIRECT` : prefix;
}

/** 解析 DNS 地址的 host 与端口（兼容 scheme、userinfo、方括号 IPv6、路径、查询与 # 后缀），没写端口按 53 */
export function parseDnsAddress(dns) {
  const value = String(dns ?? '').trim().toLowerCase().split('#', 1)[0].trim();
  if (!value) return { host: '', port: '' };
  const scheme = value.match(/^([a-z][a-z0-9+.-]*):\/\//);
  let rest = (scheme ? value.slice(scheme[0].length) : value).split(/[/?]/, 1)[0];
  rest = rest.slice(rest.lastIndexOf('@') + 1);
  if (!rest) return { host: '', port: '' };
  const bracketed = rest.match(/^\[([^\]]*)\](?::(\d+))?$/);
  if (bracketed) return { host: canonicalIp(bracketed[1]), port: bracketed[2] || '53' };
  if (rest.indexOf(':') === rest.lastIndexOf(':')) {
    const [host, port] = rest.split(':');
    return { host: canonicalIp(host), port: port || '53' };
  }
  return { host: canonicalIp(rest), port: '53' };
}

/** 解析 listen（127.0.0.1:7874、[::1]:7874） */
export function parseListenValue(listen) {
  if (typeof listen !== 'string') return { host: '', port: '' };
  const value = listen.trim().toLowerCase();
  if (!value) return { host: '', port: '' };
  const m = value.match(/^(?:\[([^\]]*)\]|([^:\]]*))(?::(\d+))?$/);
  if (!m) return { host: '', port: '' };
  return { host: canonicalIp((m[1] ?? m[2] ?? '').trim()), port: m[3] ?? '' };
}

function isLoopbackHost(host) {
  return host === 'localhost' || host === '::1' || host === '::ffff:127.0.0.1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

/**
 * 解析后的 DNS 目标是否指向本机 listen：listen 必须写端口且端口相同；
 * host 相同，或 DNS 是回环地址而 listen 是通配（0.0.0.0 / ::）或回环地址
 */
export function isLocalListenTarget(target, listen) {
  if (!listen || !listen.port) return false;
  if (!target.host || target.port !== listen.port) return false;
  if (target.host === listen.host) return true;
  const h = listen.host;
  return isLoopbackHost(target.host) && (!h || h === '0.0.0.0' || h === '::' || isLoopbackHost(h));
}

export function isLocalListenDns(dns, listen) {
  return dns != null && isLocalListenTarget(parseDnsAddress(dns), listen);
}

/** 有且仅有一条 DNS 且指向本机 listen */
export function isSingleLocalListenDns(value, listen) {
  const list = toDnsList(value);
  return list.length === 1 && isLocalListenDns(list[0], listen);
}

/** hosts / 域名模式的优先级：精确 > +. > . > 通配 */
export function hostSpecificity(pattern) {
  if (pattern.startsWith('+.')) return 2;
  if (pattern.startsWith('.')) return 1;
  if (pattern.includes('*')) return 0;
  return 3;
}

/** 域名模式（精确 / +. / . / 通配）是否匹配某个域名，忽略大小写 */
export function matchDomainPattern(pattern, domain) {
  const p = pattern.toLowerCase();
  const d = domain.toLowerCase();
  if (p.startsWith('+.')) return d === p.slice(2) || d.endsWith(`.${p.slice(2)}`);
  if (p.startsWith('.')) return d !== p.slice(1) && d.endsWith(p);
  if (!p.includes('*')) return d === p;
  const pp = p.split('.');
  const dp = d.split('.');
  return pp.length === dp.length && pp.every((part, i) => part === '*' || part === dp[i]);
}

/**
 * 预建域名集合的索引，返回「域名模式 → 是否命中集合里任一域名」。
 * 通配模式按「段数 + 最后一个 * 之后的固定后缀」分组比对，节点多时不必逐个域名比
 */
export function createDomainMatcher(domains) {
  const exact = new Set();
  const suffixes = new Set();
  const properSuffixes = new Set();
  const split = [];
  for (const raw of domains) {
    const domain = raw.toLowerCase();
    if (exact.has(domain)) continue;
    exact.add(domain);
    const parts = domain.split('.');
    split.push(parts);
    suffixes.add(domain);
    for (let i = 1; i < parts.length; i++) {
      const suffix = parts.slice(i).join('.');
      suffixes.add(suffix);
      properSuffixes.add(suffix);
    }
  }
  let wildcardIndex = null;
  const candidatesOf = (key) => {
    if (!wildcardIndex) {
      wildcardIndex = new Map();
      for (const parts of split) {
        for (let i = 0; i <= parts.length; i++) {
          const k = `${parts.length}:${parts.slice(i).join('.')}`;
          const list = wildcardIndex.get(k);
          if (list) list.push(parts);
          else wildcardIndex.set(k, [parts]);
        }
      }
    }
    return wildcardIndex.get(key) || [];
  };
  return (rawPattern) => {
    const pattern = String(rawPattern).toLowerCase();
    if (pattern.startsWith('+.')) return suffixes.has(pattern.slice(2));
    if (pattern.startsWith('.')) return properSuffixes.has(pattern.slice(1));
    if (!pattern.includes('*')) return exact.has(pattern);
    const pp = pattern.split('.');
    const key = `${pp.length}:${pp.slice(pp.lastIndexOf('*') + 1).join('.')}`;
    return candidatesOf(key).some((parts) => pp.every((part, i) => part === '*' || part === parts[i]));
  };
}

/** 节点里不是 IP 的 server（小写），即需要解析的节点域名 */
export function nodeDomains(nodes) {
  return new Set(
    nodes
      .filter((n) => typeof n.server === 'string')
      .map((n) => n.server.toLowerCase())
      .filter((s) => !isIpAddress(s)),
  );
}
