// Mihomo 渲染器：把公共规划（src/core/planner.js）写成完整的 Mihomo 配置。
// 运行参数、sniffer、TUN 取自 AIsouler/MyClash 的 Script.js（MIT License, Copyright (c) 2026 AIsouler，
// 全文见 licenses/AIsouler-MyClash.txt），按本仓库精简版的改动。
import { filterNodes, noUsableNodes } from '../../core/compat.js';
import { createPlan } from '../../core/planner.js';
import { LAN_SOURCE_CIDRS } from '../../policies/lan.js';
import { checkNode } from './compat.js';
import { buildDns, HOSTS } from './dns.js';
import { RULES_BRANCH_BASE_URL } from '../../policies/providers.js';

const clone = (value) => JSON.parse(JSON.stringify(value));
const GROUP_TYPES = { select: 'select', latency: 'url-test', fallback: 'fallback', balance: 'load-balance' };

// 规则集全部从本仓库 rules 分支的国内镜像（jsdmirror）直连下载（proxy: DIRECT）：
// - 境外 CDN 上的 mrs（bett-rules）由规则快照原样镜像成 rules/<ID>.mrs（scripts/build-rules.mjs 的 isMirrored，条件相同），
//   改写成镜像地址。原来按路由规则下载，冷启动时规则集还没加载，请求落到 MATCH → 漏网之鱼，首次启动要靠节点能用；
// - 不写 proxy 时下载也按路由规则走，同样会经境外节点去拉国内镜像。
// path-in-bundle 不动：带 BundleMRS.7z 的客户端（Bettbox）先读包里的同一份规则，没有这个包的客户端冷启动时各打一条找不到的警告。
// sing-box 的规则集同样直连下载（见 singbox/render.js 的 http_clients）
const withDirectMirror = (providers) =>
  Object.fromEntries(
    Object.entries(providers).map(([id, p]) => {
      const url = p.format === 'mrs' && p.url && !p.url.startsWith(RULES_BRANCH_BASE_URL) ? `${RULES_BRANCH_BASE_URL}${encodeURIComponent(id)}.mrs` : p.url;
      return [id, url?.startsWith(RULES_BRANCH_BASE_URL) ? { ...p, url, proxy: 'DIRECT' } : p];
    }),
  );
const EXCLUDE_TYPE_NAMES = { direct: 'DIRECT', http: 'Http', socks5: 'Socks5' };

// 规则的 Mihomo 写法（文档 config/rule-providers：type: inline + payload）：规划里相邻、目标相同、不带参数的零散规则
// （两条以上）收成一个 inline 规则集，rules 里只留一条 RULE-SET。相邻又同目标，先命中哪条都去同一个目标，分流结果不变。
// 全是 DOMAIN / DOMAIN-SUFFIX 时用 domain 行为（域名树，x 即 DOMAIN，+.x 即 DOMAIN-SUFFIX），否则用 classical 照原样逐条写。
// 正则类规则的值可能带逗号，IP 类规则涉及 no-resolve，都不收
const INLINE_RULE_TYPES = new Set(['DOMAIN', 'DOMAIN-SUFFIX', 'DOMAIN-KEYWORD', 'DOMAIN-WILDCARD', 'PROCESS-NAME', 'PROCESS-NAME-WILDCARD', 'PROCESS-PATH', 'PROCESS-PATH-WILDCARD']);
const DOMAIN_ENTRY = new Map([['DOMAIN', (v) => v], ['DOMAIN-SUFFIX', (v) => `+.${v}`]]);

function simpleRule(rule) {
  const parts = rule.split(',');
  return parts.length === 3 && INLINE_RULE_TYPES.has(parts[0]) ? { type: parts[0], value: parts[1], target: parts[2] } : null;
}

/**
 * 相邻同目标的零散规则 → inline 规则集，名字是「domain / process / rules-目标」，避开 taken 里已有的名字。
 * O(规则数) 时间与空间
 * @returns {{ rules: string[], providers: object }}
 */
export function inlineRuleRuns(rules, taken) {
  const parsed = rules.map(simpleRule);
  const used = new Set(taken);
  const out = [];
  const providers = {};
  for (let i = 0; i < rules.length; ) {
    let j = i + 1;
    if (parsed[i]) while (j < rules.length && parsed[j]?.target === parsed[i].target) j++;
    if (j - i < 2) {
      out.push(rules[i++]);
      continue;
    }
    const run = parsed.slice(i, j);
    const { target } = run[0];
    const isDomain = run.every((r) => DOMAIN_ENTRY.has(r.type));
    const kind = isDomain ? 'domain' : run.every((r) => r.type.startsWith('PROCESS-')) ? 'process' : 'rules';
    let name = `${kind}-${target}`;
    for (let n = 2; used.has(name); n++) name = `${kind}-${target}-${n}`;
    used.add(name);
    providers[name] = isDomain
      ? { type: 'inline', behavior: 'domain', payload: run.map((r) => DOMAIN_ENTRY.get(r.type)(r.value)) }
      : { type: 'inline', behavior: 'classical', payload: run.map((r) => `${r.type},${r.value}`) };
    out.push(`RULE-SET,${name},${target}`);
    i = j;
  }
  return { rules: out, providers };
}

/** 公共组 → Mihomo proxy-groups 条目 */
export function toMihomoGroup(g) {
  const out = { name: g.name, type: GROUP_TYPES[g.kind], proxies: [...g.members] };
  if (g.url !== undefined) out.url = g.url;
  if (g.interval !== undefined && g.kind !== 'select') out.interval = g.interval;
  if (g.lazy !== undefined) out.lazy = g.lazy;
  if (g.tolerance !== undefined) out.tolerance = g.tolerance;
  if (g.timeout !== undefined) out.timeout = g.timeout;
  if (g.maxFailedTimes !== undefined) out['max-failed-times'] = g.maxFailedTimes;
  if (g.emptyFallback !== undefined) out['empty-fallback'] = g.emptyFallback;
  if (g.expectedStatus !== undefined) out['expected-status'] = g.expectedStatus;
  if (g.exclude) {
    out['exclude-type'] = g.exclude.types.map((t) => EXCLUDE_TYPE_NAMES[t] ?? t).join('|');
    if (g.exclude.pattern) out['exclude-filter'] = `(?i)${g.exclude.pattern}`;
  }
  if (g.defaultSelected !== undefined) out['default-selected'] = g.defaultSelected;
  if (g.icon !== undefined) out.icon = g.icon;
  if (g.hidden !== undefined) out.hidden = g.hidden;
  return out;
}

const SNIFFER = {
  enable: true,
  'force-dns-mapping': true,
  'parse-pure-ip': true,
  // 按嗅探到的域名重新解析目标地址：浏览器安全 DNS 拿到的海外 CDN IP 不能原样直连
  'override-destination': true,
  sniff: {
    // HTTP 的 Host 头常是假的或内网名，只拿来匹配规则，不改目标地址
    HTTP: { ports: [80, '8080-8880'], 'override-destination': false },
    TLS: { ports: [443, 8443] },
    QUIC: { ports: [443, 8443] },
  },
  // 向日葵（oray）与小米设备（dlg.io.mi.com）的 SNI 与实际服务器不符，改目标地址会连不上
  'skip-domain': ['Mijia Cloud', '+.push.apple.com', 'dlg.io.mi.com', '+.oray.com'],
  // 局域网与保留地址不嗅探（用 IP 连 NAS、路由器时 SNI 常是公网域名）；fake-ip 段 198.18.0.0/15 要嗅探
  'skip-dst-address': ['10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12', '192.168.0.0/16', '224.0.0.0/4', 'fc00::/7', 'fe80::/10', 'ff00::/8'],
};

// TUN 对照 mihomo Prerelease-Alpha（alpha-a7491bf）的文档与源码：
// - stack: mips 是 mihomo 自研协议栈，v1.19.31 起支持、v1.19.32 起是默认值；更早的内核不认，整份配置解析失败
// - congestion-controller 只对 mips 栈生效（v1.19.32 起），bbr3 在 mipstack 的可选值里
// - 不写 endpoint-independent-nat：v1.19.10 起（sing-tun 6649386「Always using endpointIndependentNat」）
//   各协议栈的 UDP 总是端点无关 NAT，这一项不再被读取
// - 不写 dns-mode（v1.19.33 起）：留空时 Windows、Linux 开了 auto-route 就按 hijack 处理，macOS 保持内核默认
const TUN = {
  enable: true,
  stack: 'mips',
  'auto-route': true,
  'strict-route': true,
  'auto-redirect': true,
  'auto-detect-interface': true,
  'congestion-controller': 'bbr3',
  'dns-hijack': ['any:53', 'tcp://any:53'],
};

/** 公共规划 → 完整 Mihomo 配置（只取渲染需要的字段，sourceNodeCount 等元信息不进配置） */
function renderMihomo(plan) {
  const { dns, providers: dnsProviders } = buildDns(plan.sources);
  const inline = inlineRuleRuns(plan.rules, [...Object.keys(plan.providers), ...Object.keys(dnsProviders)]);
  return {
    dns,
    hosts: clone(HOSTS),
    rules: inline.rules,
    'mixed-port': 7890,
    'allow-lan': true,
    ipv6: true,
    mode: 'rule',
    // 不逐条记录连接
    'log-level': 'warning',
    'bind-address': '*',
    // 监听所有地址给局域网设备用，但只接受回环、私网、链路本地来源（src/policies/lan.js）
    'lan-allowed-ips': [...LAN_SOURCE_CIDRS],
    'unified-delay': true,
    'tcp-concurrent': true,
    // TCP 保活：空闲 300 秒后开始探测（不写时按 Go 默认 15 秒），之后每 60 秒一次；与 sing-box 默认的 5 分钟一致
    'keep-alive-idle': 300,
    'keep-alive-interval': 60,
    'find-process-mode': 'strict',
    'external-controller': '127.0.0.1:9090',
    'external-ui': 'ui',
    'external-ui-url': 'https://github.com/Zephyruso/zashboard/releases/latest/download/dist.zip',
    profile: { 'store-selected': true, 'store-fake-ip': true },
    ntp: { enable: true, 'write-to-system': false, server: 'ntp.aliyun.com', port: 123, interval: 360 },
    sniffer: clone(SNIFFER),
    tun: clone(TUN),
    proxies: plan.nodes,
    'proxy-groups': plan.groups.map(toMihomoGroup),
    'rule-providers': { ...withDirectMirror(plan.providers), ...inline.providers, ...dnsProviders },
  };
}

/**
 * 剔除内核收不下的节点后规划（剔除必须在规划之前，免得组和链式引用里还留着它）。
 * 一个都没剔时原样交给规划，没有节点时的报错与原来一致
 */
function planCompatible(config) {
  const { kept, skipped, reasons } = filterNodes(config.proxies, checkNode);
  if (!skipped) return { plan: createPlan(config), skipped };
  if (!kept.length) throw noUsableNodes('Mihomo', skipped, reasons);
  return { plan: createPlan({ ...config, proxies: kept }), skipped };
}

/**
 * 兼容旧 main(config)：输入是合并后的订阅（可带 Worker 的内部元数据），输出完整 Mihomo 配置；不改输入。
 * 没有可用节点或规划自检失败时抛错
 */
export default function generateMihomo(config) {
  return renderMihomo(planCompatible(config).plan);
}

/**
 * 同 generateMihomo，另给剔除的节点数与真实订阅节点数（过滤后、不含 5 个内置直连与 AI 链式复制品），只规划一次。
 * @returns {{ config: object, skipped: number, sourceNodeCount: number }}
 */
export function generateMihomoResult(config) {
  const { plan, skipped } = planCompatible(config);
  return { config: renderMihomo(plan), skipped, sourceNodeCount: plan.sourceNodeCount };
}

export { generateMihomo, createPlan };
