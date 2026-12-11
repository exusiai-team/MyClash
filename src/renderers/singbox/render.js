// 公共规划（createPlan 的结果）→ sing-box 1.15 原生 JSON 配置。
// 只做写法转换：组、规则、规则源都来自规划；DNS / 入站 / 缓存等内核设置是 sing-box 自己的写法。
import { DNS_DIRECT, convertNode } from './outbound.js';
import { translateRules } from './rules.js';

/** 规则会话为每个规则源 id 构建的 sing-box 二进制规则集 */
export const SRS_BASE_URL = 'https://cdn.jsdmirror.com/gh/exusiai-team/MyClash@rules/singbox/';
export const srsUrl = (id) => `${SRS_BASE_URL}${encodeURIComponent(id)}.srs`;

export const TAG = {
  DIRECT: 'DIRECT',
  REJECT: 'REJECT',
  TUN: 'tun-in',
  MIXED: 'mixed-in',
  HTTP_CLIENT: 'rule-download',
};

const DNS = {
  LOCAL: 'dns-local',
  DIRECT: DNS_DIRECT,
  DOUYIN: 'dns-douyin',
  REMOTE: 'dns-remote',
  FAKEIP: 'dns-fakeip',
};

const DEFAULT_PROXY_GROUP = '默认代理';

/** 「AI链式代理」等 fallback 组：urltest 选到可用的就不再换（见 docs/singbox.md），容差取不会让 uint16 溢出的大值 */
const FALLBACK_TOLERANCE = 30000;

/**
 * 取自覆写脚本 hosts：哔哩哔哩 PCDN 解析成 0.0.0.0（这里 DNS 直接拒绝，连接也拒绝），
 * services.googleapis.cn 改连 services.googleapis.com（解决谷歌商店无法下载）
 */
const BLOCKED_SUFFIXES = ['mcdn.bilivideo.com', 'mcdn.bilivideo.cn', 'edge.mountaintoys.cn', 'h2.smtcdns.net'];
const ADDRESS_OVERRIDES = [{ domain: 'services.googleapis.cn', to: 'services.googleapis.com' }];

const builtin = {
  DIRECT: () => TAG.DIRECT,
  REJECT: () => TAG.REJECT,
  'REJECT-DROP': () => TAG.REJECT,
  // sing-box 的组里没有「跳过这条规则」，PASS 与 COMPATIBLE 两种选项不输出
  PASS: () => null,
  COMPATIBLE: () => null,
};

function durationSeconds(v, fallback) {
  const n = Number(v ?? fallback);
  return `${Number.isFinite(n) && n > 0 ? n : fallback}s`;
}

/** 规划里 latency 组的排除条件（类型 / 名称正则）在渲染时展开成成员列表 */
function applyExclude(group, typeOf) {
  if (!group.exclude) return group.members;
  const types = new Set((group.exclude.types ?? []).map((t) => String(t).toLowerCase()));
  const pattern = group.exclude.pattern ? new RegExp(group.exclude.pattern, 'i') : null;
  const kept = group.members.filter((m) => !types.has(typeOf(m)) && !(pattern && pattern.test(m)));
  return kept.length ? kept : group.members;
}

function renderGroup(group, typeOf) {
  const mapMember = (m) => (m in builtin ? builtin[m]() : m);
  const raw = group.kind === 'select' ? group.members : applyExclude(group, typeOf);
  let members = [...new Set(raw.map(mapMember).filter(Boolean))];
  if (!members.length) members = [TAG.REJECT];

  if (group.kind === 'select') {
    const out = { type: 'selector', tag: group.name, outbounds: members };
    const def = group.defaultSelected === undefined ? undefined : mapMember(group.defaultSelected);
    if (def && members.includes(def)) out.default = def;
    return out;
  }
  if (!['latency', 'fallback', 'balance'].includes(group.kind)) throw new Error(`sing-box 渲染器不认识的组类型：${group.kind}`);
  const out = { type: 'urltest', tag: group.name, outbounds: members };
  if (group.url) out.url = group.url;
  out.interval = durationSeconds(group.interval, 300);
  // fallback：容差极大时 urltest 不会因为别的节点更快就换，等价于「选第一个通的并一直用到它不通」
  // balance：sing-box 没有负载均衡，退成按延迟选（docs/singbox.md 有说明）
  if (group.kind === 'fallback') out.tolerance = FALLBACK_TOLERANCE;
  else if (Number.isFinite(group.tolerance)) out.tolerance = group.tolerance;
  return out;
}

function dnsSection(available, proxyDetour) {
  const servers = [
    { type: 'local', tag: DNS.LOCAL },
    // 国内：阿里 DoH，直连（节点域名、直连出站的解析也用它）
    { type: 'https', tag: DNS.DIRECT, server: '223.5.5.5', path: '/dns-query' },
    // 境外：Cloudflare DoH，经默认代理
    { type: 'https', tag: DNS.REMOTE, server: '1.1.1.1', path: '/dns-query', detour: proxyDetour },
    { type: 'fakeip', tag: DNS.FAKEIP, inet4_range: '198.18.0.0/15', inet6_range: '2001:2::/48' },
  ];
  const rules = [{ domain_suffix: BLOCKED_SUFFIXES, action: 'reject' }];
  const has = (id) => available.has(id);
  // 单标签名（router、nas 之类）与私有域名用系统 DNS
  rules.push({ domain_regex: ['^[^.]+$'], server: DNS.LOCAL });
  if (has('private')) rules.push({ rule_set: ['private'], server: DNS.LOCAL });
  if (has('douyin')) {
    servers.push({ type: 'udp', tag: DNS.DOUYIN, server: '180.184.1.1' });
    rules.push({ rule_set: ['douyin'], server: DNS.DOUYIN });
  }
  if (has('cn')) rules.push({ rule_set: ['cn'], server: DNS.DIRECT });
  // fake-ip-filter 里的域名拿真实地址（走境外 DNS，与 Mihomo 的 nameserver 一致）
  if (has('fakeip_filter')) rules.push({ rule_set: ['fakeip_filter'], server: DNS.REMOTE });
  rules.push({ query_type: ['A', 'AAAA'], server: DNS.FAKEIP });
  // 内部解析（resolve 动作、出站）不会落到 FakeIP 规则上：geolocation-cn 也用国内 DNS
  if (has('geolocation-cn')) rules.push({ rule_set: ['geolocation-cn'], server: DNS.DIRECT });
  return { servers, rules, final: DNS.REMOTE };
}

/**
 * @param {{ nodes: object[], groups: object[], rules: string[], providers: Record<string, object> }} plan
 * @returns {object} sing-box 配置
 */
export function renderPlan(plan) {
  const outboundNodes = plan.nodes.map((node) => {
    const r = convertNode(node);
    // 规划之前已按同一套转换过滤，到这里还转不了说明规划改了节点：报错而不是悄悄丢
    if (!r.ok) throw new Error(`sing-box 渲染器无法转换规划后的节点（${r.reason}）`);
    return r.outbound;
  });
  const typeOf = (name) => {
    if (name === 'DIRECT') return 'direct';
    const node = plan.nodes.find((n) => n.name === name);
    return node ? String(node.type).toLowerCase() : 'group';
  };
  const groupOutbounds = plan.groups.map((g) => renderGroup(g, typeOf));
  const names = new Set([...plan.groups.map((g) => g.name), ...plan.nodes.map((n) => n.name)]);
  for (const reserved of [TAG.DIRECT, TAG.REJECT]) {
    if (names.has(reserved)) throw new Error(`节点或组名与内置出站重名：${reserved}`);
  }
  const groupNames = new Set(plan.groups.map((g) => g.name));

  const resolveTarget = (target) => {
    if (target === 'DIRECT') return { action: 'route', outbound: TAG.DIRECT };
    if (target === 'REJECT') return { action: 'reject' };
    if (target === 'REJECT-DROP') return { action: 'reject', method: 'drop' };
    if (target === 'PASS') return null;
    if (!names.has(target)) throw new Error(`规则指向不存在的组或节点：${target}`);
    return { action: 'route', outbound: target };
  };
  const translated = translateRules(plan.rules, { providers: plan.providers, resolveTarget });

  const finalTarget = translated.final ?? (groupNames.has(DEFAULT_PROXY_GROUP) ? DEFAULT_PROXY_GROUP : plan.groups[0]?.name);
  const final = finalTarget === 'DIRECT' ? TAG.DIRECT : finalTarget;
  if (!final || (final !== TAG.DIRECT && !names.has(final))) throw new Error('没有可用的兜底出站');
  const proxyDetour = groupNames.has(DEFAULT_PROXY_GROUP) ? DEFAULT_PROXY_GROUP : final;

  const available = new Set(Object.keys(plan.providers));
  const dns = dnsSection(available, proxyDetour);
  const dnsRuleSets = dns.rules.flatMap((r) => r.rule_set ?? []);
  const usedRuleSets = [...new Set([...translated.ruleSets, ...dnsRuleSets])];
  const ruleSet = usedRuleSets.map((id) => {
    const p = plan.providers[id];
    return {
      type: 'remote',
      tag: id,
      format: 'binary',
      url: srsUrl(id),
      update_interval: durationSeconds(p.interval, 86400),
    };
  });

  const routeRules = [
    { action: 'sniff' },
    // 与 Mihomo 的 dns-hijack any:53 一样只劫持 TUN 进来的 DNS
    { inbound: [TAG.TUN], protocol: ['dns'], action: 'hijack-dns' },
    { inbound: [TAG.TUN], port: [53], action: 'hijack-dns' },
    { domain_suffix: BLOCKED_SUFFIXES, action: 'reject' },
    ...ADDRESS_OVERRIDES.map((o) => ({ domain: [o.domain], action: 'route-options', override_address: o.to })),
    ...translated.rules,
  ];

  const referenced = JSON.stringify([groupOutbounds, routeRules]);
  const outbounds = [
    ...groupOutbounds,
    ...outboundNodes,
    { type: 'direct', tag: TAG.DIRECT },
    // 只在组里有 REJECT 选项时需要；规则里的 REJECT 用 reject 动作
    ...(referenced.includes(`"${TAG.REJECT}"`) ? [{ type: 'block', tag: TAG.REJECT }] : []),
  ];

  return {
    log: { level: 'warn', timestamp: true },
    dns,
    ntp: { enabled: true, server: 'ntp.aliyun.com', server_port: 123, interval: '6h' },
    // 规则集直连下载（与 Mihomo 下载规则源一致）
    http_clients: [{ tag: TAG.HTTP_CLIENT }],
    inbounds: [
      {
        type: 'tun',
        tag: TAG.TUN,
        address: ['172.19.0.1/30', 'fdfe:dcba:9876::1/126'],
        auto_route: true,
        strict_route: true,
      },
      // 与覆写脚本一样允许局域网连 7890
      { type: 'mixed', tag: TAG.MIXED, listen: '::', listen_port: 7890 },
    ],
    outbounds,
    route: {
      rules: routeRules,
      rule_set: ruleSet,
      final,
      auto_detect_interface: true,
      default_domain_resolver: DNS.DIRECT,
      default_http_client: TAG.HTTP_CLIENT,
    },
    experimental: {
      cache_file: { enabled: true, store_fakeip: true },
      clash_api: {
        external_controller: '127.0.0.1:9090',
        external_ui: 'ui',
        external_ui_download_url: 'https://github.com/Zephyruso/zashboard/releases/latest/download/dist.zip',
      },
    },
  };
}
