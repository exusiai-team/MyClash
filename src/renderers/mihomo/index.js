// Mihomo 渲染器：把公共规划（src/core/planner.js）写成完整的 Mihomo 配置。
// 运行参数、sniffer、TUN 取自 AIsouler/MyClash 的 Script.js（MIT License, Copyright (c) 2026 AIsouler，
// 全文见 licenses/AIsouler-MyClash.txt），按本仓库精简版的改动。
import { createPlan } from '../../core/planner.js';
import { buildDns, HOSTS } from './dns.js';

const clone = (value) => JSON.parse(JSON.stringify(value));
const GROUP_TYPES = { select: 'select', latency: 'url-test', fallback: 'fallback', balance: 'load-balance' };
const EXCLUDE_TYPE_NAMES = { direct: 'DIRECT', http: 'Http', socks5: 'Socks5' };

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

const TUN = {
  enable: true,
  stack: 'mips',
  'auto-route': true,
  'strict-route': true,
  'auto-redirect': true,
  'auto-detect-interface': true,
  'endpoint-independent-nat': true,
  'congestion-controller': 'bbr3',
  'dns-hijack': ['any:53', 'tcp://any:53'],
};

/** 公共规划 → 完整 Mihomo 配置（只取渲染需要的字段，sourceNodeCount 等元信息不进配置） */
function renderMihomo(config, plan) {
  return {
    dns: buildDns(config.dns || {}, plan.nodes),
    hosts: clone(HOSTS),
    rules: plan.rules,
    'mixed-port': 7890,
    'allow-lan': true,
    ipv6: true,
    mode: 'rule',
    // 不逐条记录连接
    'log-level': 'warning',
    'bind-address': '*',
    'unified-delay': true,
    'tcp-concurrent': true,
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
    'rule-providers': plan.providers,
  };
}

/**
 * 兼容旧 main(config)：输入是合并后的订阅（可带 Worker 的内部元数据），输出完整 Mihomo 配置；不改输入。
 * 没有可用节点或规划自检失败时抛错
 */
export default function generateMihomo(config) {
  return renderMihomo(config, createPlan(config));
}

/**
 * 同 generateMihomo，另给真实订阅节点数（过滤后、不含 5 个内置直连与 AI 链式复制品），只规划一次。
 * @returns {{ config: object, sourceNodeCount: number }}
 */
export function generateMihomoResult(config) {
  const plan = createPlan(config);
  return { config: renderMihomo(config, plan), sourceNodeCount: plan.sourceNodeCount };
}

export { generateMihomo, createPlan };
