// 组规划（与内核无关）：kind = select | latency | fallback | balance，members 是最终的节点名、组名或内置策略。
// 组的取舍与顺序取自 AIsouler/MyClash 的 Script.js（MIT License, Copyright (c) 2026 AIsouler）
import { CLASSES, IPV6_CLASS, OTHER_CLASS } from '../policies/regions.js';
import { BASE_TEST_URL, DIRECT_TEST_URL, GROUP_DEFAULTS, LATENCY_DEFAULTS } from '../policies/testing.js';
import { DIRECT_DEFAULT_IP_VERSION, DIRECT_NODES, GROUP, GROUP_ICONS, REJECT_CHOICES, SERVICES } from '../policies/services.js';
import { adjustByBestIp } from './bestip.js';
import { IPV6_ENTRY_KEY } from './meta.js';

export const AUTO_SUFFIX = '-自动选择';

export function selectGroup(name, members, extra = {}) {
  return { name, kind: 'select', members, url: BASE_TEST_URL, ...GROUP_DEFAULTS, ...extra };
}

/** 自动选择组：默认不测 direct 类型的节点，图标统一、在面板里隐藏 */
export function latencyGroup(name, members, extra = {}) {
  return {
    name,
    kind: 'latency',
    members,
    url: BASE_TEST_URL,
    ...GROUP_DEFAULTS,
    ...LATENCY_DEFAULTS,
    exclude: { types: ['direct'] },
    icon: GROUP_ICONS.AUTO,
    hidden: true,
    ...extra,
  };
}

/** 地区类组：手选组（默认选「<名>-自动选择」）+ 自动选择组 */
export function regionPair(name, icon, members, { url, keepHighRate } = {}) {
  const auto = `${name}${AUTO_SUFFIX}`;
  const withUrl = url ? { url } : {};
  return [
    selectGroup(name, [auto, ...members], { icon, hidden: false, ...withUrl }),
    latencyGroup(auto, members, { ...withUrl, ...(keepHighRate && { keepHighRate: true }) }),
  ];
}

/** 节点能不能从本机用 IPv6 连上：server 是 IPv6 地址，或 Worker 查到域名有 IPv6 地址（落地有没有 IPv6 不管） */
function isIpv6Entry(node) {
  return String(node.server ?? '').includes(':') || node[IPV6_ENTRY_KEY] === true;
}

/**
 * 按地区 / 倍率 / 家宽分组（有实测标签时按实测修正），再加「IPv6」与「其他节点」。
 * 返回组与「IPv6」组的节点名（这些节点只用 IPv6 连）
 */
export function planRegionGroups(nodes, classifier) {
  const buckets = new Map(CLASSES.map((c) => [c, []]));
  const others = [];
  for (const node of nodes) {
    const classes = adjustByBestIp(node, classifier.classify(node.name));
    for (const c of classes) buckets.get(c).push(node.name);
    if (!classes.some((c) => c.kind === 'region')) others.push(node.name);
  }
  const groups = CLASSES.filter((c) => buckets.get(c).length > 0).flatMap((c) =>
    regionPair(c.name, c.icon, buckets.get(c), { url: c.testUrl, keepHighRate: c.keepHighRateInAuto }),
  );
  const ipv6Nodes = nodes.filter(isIpv6Entry).map((n) => n.name);
  if (ipv6Nodes.length) groups.push(...regionPair(IPV6_CLASS.name, IPV6_CLASS.icon, ipv6Nodes));
  if (others.length) groups.push(...regionPair(OTHER_CLASS.name, OTHER_CLASS.icon, others));
  return { groups, ipv6Nodes: new Set(ipv6Nodes), ipVersion: IPV6_CLASS.ipVersion };
}

/** 「直连」组的节点名：默认选的放最前面 */
export function directMemberNames() {
  const preferred = DIRECT_NODES.filter((n) => n['ip-version'] === DIRECT_DEFAULT_IP_VERSION);
  return [...preferred, ...DIRECT_NODES.filter((n) => !preferred.includes(n))].map((n) => n.name);
}

/**
 * 全部组：GLOBAL、默认代理、手动 / 自动选择、分流组、漏网之鱼、直连、地区类组；
 * 同时收集分流组的规则与规则源
 */
export function planGroups(nodeNames, regionGroups) {
  const regionSelects = regionGroups.filter((g) => g.kind === 'select').map((g) => g.name);
  const functional = [
    selectGroup(GROUP.DEFAULT, [GROUP.AUTO, ...regionSelects, GROUP.MANUAL, GROUP.DIRECT], { icon: GROUP_ICONS.DEFAULT }),
    selectGroup(GROUP.MANUAL, [...nodeNames], { icon: GROUP_ICONS.MANUAL }),
    latencyGroup(GROUP.AUTO, [...nodeNames], { icon: GROUP_ICONS.AUTO }),
  ];
  const serviceRules = [];
  const serviceIpRules = [];
  const priorityRules = [];
  const providerIds = [];
  for (const svc of SERVICES) {
    (svc.priority ? priorityRules : serviceRules).push(...(svc.rules ?? []));
    serviceIpRules.push(...(svc.ipRules ?? []));
    providerIds.push(...(svc.providers ?? []));
    const members = svc.reject ? [...REJECT_CHOICES] : [GROUP.DEFAULT, GROUP.MANUAL, GROUP.AUTO, ...regionSelects, GROUP.DIRECT];
    const selected = (svc.defaultSelected ?? []).find((name) => members.includes(name));
    functional.push(
      selectGroup(svc.name, members, {
        icon: svc.icon,
        ...(svc.testUrl && { url: svc.testUrl }),
        ...(selected !== undefined && { defaultSelected: selected }),
      }),
    );
  }
  functional.push(selectGroup(GROUP.FINAL, [GROUP.DEFAULT, GROUP.DIRECT, GROUP.MANUAL, GROUP.AUTO, ...regionSelects], { icon: GROUP_ICONS.FINAL }));

  const direct = selectGroup(GROUP.DIRECT, directMemberNames(), { url: DIRECT_TEST_URL, icon: GROUP_ICONS.DIRECT, hidden: false });
  const global = selectGroup(GROUP.GLOBAL, [...functional.map((g) => g.name), direct.name, ...regionGroups.map((g) => g.name)], {
    icon: GROUP_ICONS.GLOBAL,
  });
  return {
    groups: [global, ...functional, direct, ...regionGroups],
    rules: { priorityRules, serviceRules, serviceIpRules },
    providerIds,
  };
}
