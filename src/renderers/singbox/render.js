// 公共规划（createPlan 的结果）→ sing-box 原生 JSON 配置（目标 1.15.0-beta.1，见 config/engines.json；不兼顾更早的内核）。
// 只做写法转换：组、规则、规则源都来自规划；DNS / 入站 / 缓存等内核设置是 sing-box 自己的写法。
import { DNS_DIRECT, convertNode } from './outbound.js';
import { LAN_SOURCE_CIDRS } from '../../policies/lan.js';
import { translateRules } from './rules.js';

/** 规则会话为每个规则源 id 构建的 sing-box 二进制规则集 */
export const SRS_BASE_URL = 'https://cdn.jsdmirror.com/gh/exusiai-team/MyClash@rules/singbox/';
export const srsUrl = (id) => `${SRS_BASE_URL}${encodeURIComponent(id)}.srs`;

/**
 * 远程规则集条目。1.14.0 起 tag 可以是列表，url 里的 {tag} 按原样替换成每个 tag（源码 route/rule/rule_set_remote.go），
 * 所以只合并「原样拼进地址就等于 srsUrl」的 id，且更新间隔相同；其余照旧一个 id 一条。
 * 不写 format：地址以 .srs 结尾时内核按扩展名取 binary（文档 rule-set「format: Optional when path or url uses json or srs
 * as extension」，源码 option/rule_set.go 的 ruleSetDefaultFormat）
 * @param {{ id: string, interval: string }[]} sets 按首次引用的顺序
 */
export function ruleSetEntries(sets) {
  const merged = new Map();
  const out = [];
  for (const { id, interval } of sets) {
    if (encodeURIComponent(id) !== id) {
      out.push({ type: 'remote', tag: id, url: srsUrl(id), update_interval: interval });
      continue;
    }
    let entry = merged.get(interval);
    if (!entry) {
      entry = { type: 'remote', tag: [], url: `${SRS_BASE_URL}{tag}.srs`, update_interval: interval };
      merged.set(interval, entry);
      out.push(entry);
    }
    entry.tag.push(id);
  }
  // 只有一个 id 的组写回单个 tag 与完整地址，和旧写法一样
  return out.map((e) => (Array.isArray(e.tag) && e.tag.length === 1 ? { ...e, tag: e.tag[0], url: srsUrl(e.tag[0]) } : e));
}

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
 * 取自覆写脚本 hosts：哔哩哔哩 PCDN 解析成 0.0.0.0（这里 DNS 回 NXDOMAIN，连接也拒绝），
 * services.googleapis.cn 改连 services.googleapis.com（解决谷歌商店无法下载）
 */
const BLOCKED_SUFFIXES = ['mcdn.bilivideo.com', 'mcdn.bilivideo.cn', 'edge.mountaintoys.cn', 'h2.smtcdns.net'];
const ADDRESS_OVERRIDES = [{ domain: 'services.googleapis.cn', to: 'services.googleapis.com' }];
/** PCDN 列表写成内联规则集（1.10.0 起），DNS 规则与路由规则共用一份，不重复列两遍 */
const PCDN_RULE_SET = 'pcdn';

/**
 * 同 Mihomo sniffer 的 skip-dst-address（src/renderers/mihomo/index.js）：局域网与保留地址不嗅探，fake-ip 段照常嗅探。
 * sing-box 的 sniff 对 TCP 要等客户端先发数据，服务器先说话的协议（FTP、MySQL、VNC 等）白等 timeout（默认 300ms）；
 * 内核只对 SMTP / IMAP / POP3 端口免检（common/sniff/sniff.go 的 Skip）
 */
const SNIFF_SKIP_DST = ['10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12', '192.168.0.0/16', '224.0.0.0/4', 'fc00::/7', 'fe80::/10', 'ff00::/8'];

/**
 * Mihomo 的 REJECT 每次都立即拒绝；sing-box 的 reject 不写 no_drop 时，30 秒内超过 50 次就自动改成丢弃
 * （route/rule/rule_action.go 的 RuleActionReject.Error），TUN 预匹配里 UDP 收不到 ICMP 不可达、只能等超时。
 * 写 no_drop 保持「拒绝」与「丢弃」（REJECT-DROP）两种语义分开
 */
const REJECT_ACTION = { action: 'reject', no_drop: true };
const DROP_ACTION = { action: 'reject', method: 'drop' };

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
  const mapMember = (m) => (Object.hasOwn(builtin, m) ? builtin[m]() : m);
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
  // predefined（1.12.0）：直接回 NXDOMAIN。原来的 reject 回 REFUSED，语义是「这台服务器不肯答」而不是「没有这个域名」
  const rules = [{ rule_set: [PCDN_RULE_SET], action: 'predefined', rcode: 'NXDOMAIN' }];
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
  // optimistic（1.14.0）：缓存过期后先回旧结果、后台刷新，省掉重复查询的等待；FakeIP 的回应本来就不进缓存（dns/router.go）
  return { servers, rules, final: DNS.REMOTE, optimistic: true };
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
  const byName = new Map(plan.nodes.map((n) => [n.name, n]));
  const typeOf = (name) => {
    if (name === 'DIRECT') return 'direct';
    const node = byName.get(name);
    return node ? String(node.type).toLowerCase() : 'group';
  };
  const groupOutbounds = plan.groups.map((g) => renderGroup(g, typeOf));
  const names = new Set([...plan.groups.map((g) => g.name), ...plan.nodes.map((n) => n.name)]);
  for (const reserved of [TAG.DIRECT, TAG.REJECT]) {
    if (names.has(reserved)) throw new Error(`节点或组名与内置出站重名：${reserved}`);
  }
  const groupNames = new Set(plan.groups.map((g) => g.name));

  // 成员只剩 REJECT 的选择组（如 AdBlock：REJECT / REJECT-DROP / PASS 在 sing-box 里只有 block 出站能表达）在面板上换不了，
  // 规则直接写成组的默认选项对应的动作：用 reject 动作代替经 block 出站（1.11.0 起弃用的特殊出站，见 docs/deprecated.md）
  const fixedTargets = new Map();
  for (const [i, g] of plan.groups.entries()) {
    const rendered = groupOutbounds[i].outbounds;
    const selected = g.defaultSelected ?? g.members[0];
    if (g.kind === 'select' && rendered.length === 1 && rendered[0] === TAG.REJECT && ['REJECT', 'REJECT-DROP', 'PASS'].includes(selected)) {
      fixedTargets.set(g.name, selected);
    }
  }
  const resolveTarget = (target) => {
    if (fixedTargets.has(target)) return resolveTarget(fixedTargets.get(target));
    if (target === 'DIRECT') return { action: 'route', outbound: TAG.DIRECT };
    if (target === 'REJECT') return { ...REJECT_ACTION };
    if (target === 'REJECT-DROP') return { ...DROP_ACTION };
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
  if (available.has(PCDN_RULE_SET)) throw new Error(`规则源 id 与内联规则集重名：${PCDN_RULE_SET}`);
  const dns = dnsSection(available, proxyDetour);
  const dnsRuleSets = dns.rules.flatMap((r) => r.rule_set ?? []).filter((id) => id !== PCDN_RULE_SET);
  const usedRuleSets = [...new Set([...translated.ruleSets, ...dnsRuleSets])];
  const ruleSet = [
    { type: 'inline', tag: PCDN_RULE_SET, rules: [{ domain_suffix: BLOCKED_SUFFIXES }] },
    ...ruleSetEntries(usedRuleSets.map((id) => ({ id, interval: durationSeconds(plan.providers[id].interval, 86400) }))),
  ];

  const routeRules = [
    // mixed 入站监听所有地址给局域网设备用，只接受回环、私网、链路本地来源（同 Mihomo 的 lan-allowed-ips，src/policies/lan.js）
    { type: 'logical', mode: 'and', rules: [{ inbound: [TAG.MIXED] }, { source_ip_cidr: LAN_SOURCE_CIDRS, invert: true }], ...REJECT_ACTION },
    { ip_cidr: SNIFF_SKIP_DST, invert: true, action: 'sniff' },
    // 与 Mihomo 的 dns-hijack any:53 一样只劫持 TUN 进来的 DNS。两条不合成 logical or：语义相同，JSON 反而多 20 字节
    { inbound: [TAG.TUN], protocol: ['dns'], action: 'hijack-dns' },
    { inbound: [TAG.TUN], port: [53], action: 'hijack-dns' },
    { rule_set: [PCDN_RULE_SET], ...REJECT_ACTION },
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
      // store_dns（1.14.0）：DNS 缓存写进缓存文件，重启后不用重新查（替代已弃用的 store_rdrc）
      cache_file: { enabled: true, store_fakeip: true, store_dns: true },
      clash_api: {
        external_controller: '127.0.0.1:9090',
        external_ui: 'ui',
        external_ui_download_url: 'https://github.com/Zephyruso/zashboard/releases/latest/download/dist.zip',
      },
    },
  };
}
