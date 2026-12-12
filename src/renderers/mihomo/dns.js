// Mihomo 的 dns 与 hosts：fake-ip、国内外分流解析；保留机场私有 DNS 给节点域名用。
// 逻辑取自 AIsouler/MyClash 的 Script.js（MIT License, Copyright (c) 2026 AIsouler）
import { COMMON_DNS } from '../../policies/dns.js';
import {
  canonicalIp,
  createDomainMatcher,
  isIpAddress,
  isLocalListenDns,
  isLocalListenTarget,
  matchDomainPattern,
  nodeDomains,
  parseDnsAddress,
  parseListenValue,
  stripDnsSuffix,
  toDnsList,
} from '../../core/dns.js';

const CHINA_DNS = ['223.5.5.5#DIRECT', '119.29.29.29#DIRECT'];
const FOREIGN_DNS = ['1.1.1.1#默认代理', 'https://dns.google/dns-query#默认代理'];
// 代理服务器域名与 DNS 本身只用阿里、腾讯两个 IP 直连的 DoH：测速时不再刷屏「operation was canceled」
const BOOTSTRAP_DNS = ['https://223.5.5.5/dns-query#DIRECT', 'https://1.12.12.12/dns-query#DIRECT'];

// fake-ip-filter 用规则模式（fake-ip-filter-mode: rule，mihomo 06387d5 起，文档 config/dns「fake-ip-filter-mode」）：
// 跟路由规则同一种写法，逐条写明 real-ip，最后 MATCH,fake-ip；命中结果与原来的黑名单写法相同。
// 引用的规则集都是 domain 行为（classical 会多打一条警告，ipcidr 直接报错）
const REAL_IP_RULE_SETS = ['private', 'fakeip_filter', 'cn'];
// 机场 fake-ip-filter 里跟节点域名有关的条目是 Clash 域名通配写法（+. / . / *），原样放进 domain 行为的 inline 规则集：
// 规则集的 domain 行为与黑名单写法用的是同一套域名树语法，不用逐条改写成 DOMAIN / DOMAIN-SUFFIX / DOMAIN-WILDCARD
export const NODE_FAKE_IP_FILTER = 'fakeip-filter-nodes';

const COMMON_DNS_IPS = new Set(COMMON_DNS.filter(isIpAddress).map(canonicalIp));
const COMMON_DNS_KEYWORDS = COMMON_DNS.filter((d) => !isIpAddress(d));

export const HOSTS = {
  'dns.google': ['8.8.8.8', '8.8.4.4'],
  // 解决谷歌商店无法下载的问题
  'services.googleapis.cn': 'services.googleapis.com',
  // 屏蔽哔哩哔哩 PCDN，解决视频 / 直播卡顿
  '+.mcdn.bilivideo.com': ['0.0.0.0'],
  '+.mcdn.bilivideo.cn': ['0.0.0.0'],
  '+.edge.mountaintoys.cn': ['0.0.0.0'],
  '+.h2.smtcdns.net': ['0.0.0.0'],
};

/** 节点域名都被 policy 覆盖时，同 DNS 的 ≥3 段域名按主域名合并成 .后缀 */
function simplifyDomainPolicy(policy) {
  const groups = new Map();
  for (const [domain, dns] of Object.entries(policy)) {
    const item = { domain, dns, key: JSON.stringify(Array.isArray(dns) ? [...dns].sort() : dns) };
    const parts = domain.split('.');
    if (domain.startsWith('+.') || domain.startsWith('.') || domain.includes('*') || parts.length < 3) {
      groups.set(`keep:${domain}`, [item]);
      continue;
    }
    const suffix = parts.slice(-2).join('.');
    if (!groups.has(suffix)) groups.set(suffix, []);
    groups.get(suffix).push(item);
  }
  const result = {};
  for (const [suffix, items] of groups) {
    if (items.length >= 2 && items.every((i) => i.key === items[0].key)) result[`.${suffix}`] = items[0].dns;
    else for (const { domain, dns } of items) result[domain] = dns;
  }
  return result;
}

/**
 * @param {object} source 订阅原本的 dns
 * @param {object[]} nodes 规划后的节点（server 已按 hosts 改写）
 * @returns {{ dns: object, providers: object }} providers 是 dns 引用、要并进 rule-providers 的 inline 规则集
 */
export function buildDns(source = {}, nodes) {
  const listen = parseListenValue(source.listen);
  const psn = toDnsList(source['proxy-server-nameserver']);
  const policyEntries = Object.entries({ ...source['nameserver-policy'], ...source['proxy-server-nameserver-policy'] });
  const domains = nodeDomains(nodes);
  const matchNodeDomain = createDomainMatcher(domains);

  const isCommonDns = (dns) => {
    const value = String(dns ?? '').trim().toLowerCase();
    if (!value) return false;
    if (value === 'system' || value === 'system://') return true;
    const target = parseDnsAddress(value);
    if (isLocalListenTarget(target, listen)) return true;
    return target.host.length > 0 && (COMMON_DNS_IPS.has(target.host) || COMMON_DNS_KEYWORDS.some((k) => target.host.includes(k)));
  };
  const privateDns = [
    ...new Set([...toDnsList(source.nameserver), ...psn].map(stripDnsSuffix).filter((d) => d.length > 0 && !isCommonDns(d))),
  ];

  // 订阅给节点域名指定的 DNS（不含指向本机 listen 的），其余节点域名用机场私有 DNS
  const nodePolicy = {};
  for (const [domain, dns] of policyEntries) {
    if (!matchNodeDomain(domain) || dns == null) continue;
    const list = toDnsList(dns).map(stripDnsSuffix).filter((d) => d.length > 0);
    if (!list.length || list.some((d) => isLocalListenDns(d, listen))) continue;
    nodePolicy[domain] = Array.isArray(dns) ? list : list[0];
  }
  if (privateDns.length) {
    const covered = Object.keys(nodePolicy);
    for (const domain of domains) if (!covered.some((p) => matchDomainPattern(p, domain))) nodePolicy[domain] = privateDns;
  }
  const keys = Object.keys(nodePolicy);
  const proxyServerPolicy =
    domains.size === keys.length && keys.every((d) => domains.has(d.toLowerCase())) ? simplifyDomainPolicy(nodePolicy) : nodePolicy;
  const nodeFakeIpFilter = (source['fake-ip-filter'] || []).filter((p) => matchNodeDomain(p));
  const providers = nodeFakeIpFilter.length ? { [NODE_FAKE_IP_FILTER]: { type: 'inline', behavior: 'domain', payload: nodeFakeIpFilter } } : {};
  const realIpSets = [...REAL_IP_RULE_SETS, ...Object.keys(providers)];

  const dns = {
    enable: true,
    ipv6: true,
    'use-hosts': true,
    'cache-algorithm': 'arc',
    'use-system-hosts': true,
    'enhanced-mode': 'fake-ip',
    'fake-ip-range': '198.18.0.1/15',
    'fake-ip-range6': '2001:2::1/48',
    'fake-ip-filter-mode': 'rule',
    'fake-ip-filter': [...realIpSets.map((id) => `RULE-SET,${id},real-ip`), 'MATCH,fake-ip'],
    'default-nameserver': [...BOOTSTRAP_DNS],
    'proxy-server-nameserver': [...BOOTSTRAP_DNS],
    ...(Object.keys(proxyServerPolicy).length > 0 && { 'proxy-server-nameserver-policy': proxyServerPolicy }),
    nameserver: [...FOREIGN_DNS],
    'nameserver-policy': {
      '*': 'system',
      'rule-set:private': 'system',
      'rule-set:douyin': ['180.184.1.1#DIRECT', '180.184.2.2#DIRECT'],
      'rule-set:cn': [...CHINA_DNS],
    },
    'direct-nameserver': [...CHINA_DNS],
    'direct-nameserver-follow-policy': true,
  };
  return { dns, providers };
}
