// 公共规划：从合并后的订阅（含 Worker 挂的内部元数据）算出与内核无关的节点、组、有序规则与规则源。
// 各内核的渲染器只做写法转换，不再自己决定分组与规则。
// 策略来自 AIsouler/MyClash 的 Script.js（MIT License, Copyright (c) 2026 AIsouler，全文见 licenses/AIsouler-MyClash.txt）
import { BASE_PROVIDER_IDS, PROVIDERS } from '../policies/providers.js';
import { orderRules } from '../policies/rules.js';
import { DIRECT_NODES } from '../policies/services.js';
import { AUTO_EXCLUDE_EXTRA, AUTO_EXCLUDE_TYPES, expectedStatusOf } from '../policies/testing.js';
import { HIGH_RATE } from '../policies/regions.js';
import { applyAiChain } from './chain.js';
import { planGroups, planRegionGroups } from './groups.js';
import { resolveNodeServers } from './hosts.js';
import { AI_CHAIN_GROUPS_KEY, SOURCE_KEY, SOURCES_KEY, stripMeta } from './meta.js';
import { createClassifier, normalizeNodes } from './nodes.js';
import { validatePlan } from './validate.js';

/** 自动选择组不测的名称：高倍率与「勿跑大流量」（RE2 与 JS 都认得的写法，忽略大小写） */
export const AUTO_EXCLUDE_PATTERN = `${HIGH_RATE.regex.source}|${AUTO_EXCLUDE_EXTRA}`;
const autoExcludeRegex = new RegExp(AUTO_EXCLUDE_PATTERN, 'i');

/**
 * 自动选择组排除 HTTP / SOCKS5、高倍率与「勿跑大流量」节点；排除后没有能测的节点就不加，免得整组变空。
 * 高倍率组自己的自动选择不排除倍率
 */
function applyAutoExclude(groups, nodes) {
  const typeOf = new Map(nodes.map((n) => [n.name, String(n.type).toLowerCase()]));
  for (const g of groups) {
    if (g.kind !== 'latency') continue;
    const usable = g.members.filter((m) => !AUTO_EXCLUDE_TYPES.includes(typeOf.get(m)));
    if (!usable.length) continue;
    g.exclude = { types: ['direct', ...AUTO_EXCLUDE_TYPES] };
    if (g.keepHighRate) continue;
    if (usable.some((m) => !autoExcludeRegex.test(m))) g.exclude.pattern = AUTO_EXCLUDE_PATTERN;
  }
}

/** 输出给渲染器的组：去掉只在规划时用的字段，补上期望状态码 */
function finishGroup(g) {
  const { keepHighRate: _, ...group } = g;
  const status = expectedStatusOf(group.url);
  return status === undefined ? group : { ...group, expectedStatus: status };
}

/**
 * 按机场归拢最终节点（含链式复制品），各配自己的 dns；没有来源元数据时只有一项。
 * 有元数据但没标来源的节点归到用顶层 dns 的一项
 */
function planSources(config, tagged, nodes) {
  const own = Array.isArray(config[SOURCES_KEY]) ? config[SOURCES_KEY] : [];
  if (!own.length) return [{ dns: config.dns || {}, nodes }];
  const sources = own.map((s) => ({ dns: s?.dns || {}, nodes: [] }));
  const rest = { dns: config.dns || {}, nodes: [] };
  tagged.forEach((n, i) => {
    const source = sources[n[SOURCE_KEY]];
    if (source) source.nodes.push(nodes[i]);
    else if (n.type !== 'direct') rest.nodes.push(nodes[i]);
  });
  return rest.nodes.length ? [...sources, rest] : sources;
}

/**
 * @param {object} config 合并后的订阅：proxies（可带 _bestip、myclash-ipv6-entry、myclash-ai-chain），
 *   dns、hosts、各机场的 myclash-sources，以及 myclash-ai-chain-groups
 * @returns {{
 *   nodes: object[],
 *   groups: { name: string, kind: 'select'|'latency'|'fallback'|'balance', members: string[], url?: string, interval?: number,
 *     tolerance?: number, lazy?: boolean, timeout?: number, maxFailedTimes?: number, emptyFallback?: string,
 *     expectedStatus?: number, defaultSelected?: string, hidden?: boolean, icon?: string,
 *     exclude?: { types: string[], pattern?: string } }[],
 *   rules: string[],
 *   providers: Record<string, { type: string, format: string, behavior: string, interval: number, url: string, path: string }>,
 *   sources: { dns: object, nodes: object[] }[],
 *   sourceNodeCount: number,
 * }} sourceNodeCount：过滤、标准化、去重后的订阅节点数，不含内置直连节点与 AI 链式复制品
 */
export function createPlan(config) {
  const classifier = createClassifier();
  const subscription = normalizeNodes(config.proxies, classifier);
  const region = planRegionGroups(subscription, classifier);
  const { groups, rules: ruleParts, providerIds } = planGroups(
    subscription.map((n) => n.name),
    region.groups,
  );

  // hosts 改写在分组之后：「IPv6」组按订阅原本的 server 判断
  const resolved = resolveNodeServers(config, subscription).map((n) =>
    region.ipv6Nodes.has(n.name) ? { ...n, 'ip-version': region.ipVersion } : n,
  );
  const withChain = applyAiChain([...resolved, ...DIRECT_NODES.map((n) => ({ ...n }))], groups, config[AI_CHAIN_GROUPS_KEY] ?? []);
  applyAutoExclude(groups, withChain);

  const providers = Object.fromEntries([...BASE_PROVIDER_IDS, ...providerIds].map((id) => [id, { ...PROVIDERS[id] }]));
  const nodes = withChain.map(stripMeta);
  const plan = {
    nodes,
    sources: planSources(config, withChain, nodes),
    groups: groups.map(finishGroup),
    rules: orderRules(ruleParts),
    providers,
    sourceNodeCount: subscription.length,
  };
  validatePlan(plan);
  return plan;
}
