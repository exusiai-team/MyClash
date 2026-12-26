// AI 链式代理：Worker 单独勾的节点（node[AI_CHAIN_KEY]）与整组走链式的组（config[AI_CHAIN_GROUPS_KEY]）
// 各复制一份，复制品经「AI链式代理」组中转、放进「<组>-链式」组；「AI」组默认选它们。原节点与原有的组不动
import { AI_CHAIN, GROUP, GROUP_ICONS } from '../policies/services.js';
import { isHomeOrUntagged } from './bestip.js';
import { regionPair, selectGroup } from './groups.js';
import { AI_CHAIN_KEY } from './meta.js';

/** 组里（含子组）的所有节点名，按出现顺序去重 */
function leafNodes(name, groupByName, seen = new Set()) {
  if (seen.has(name)) return [];
  seen.add(name);
  const group = groupByName.get(name);
  return group ? group.members.flatMap((m) => leafNodes(m, groupByName, seen)) : [name];
}

/**
 * 就地改 groups（插入中转组与链式组、改 AI 组与 GLOBAL），返回加上复制品的节点列表。
 * 整组：有实测标签的只留实测家宽，一个都不剩就整组复制
 */
export function applyAiChain(nodes, groups, chainGroupNames = []) {
  const picked = nodes.filter((n) => n[AI_CHAIN_KEY]).map((n) => n.name);
  const plain = nodes.map((n) => {
    if (!(AI_CHAIN_KEY in n)) return n;
    const { [AI_CHAIN_KEY]: _, ...rest } = n;
    return rest;
  });
  const ai = groups.find((g) => g.name === AI_CHAIN.service);
  const groupByName = new Map(groups.map((g) => [g.name, g]));
  const nodeByName = new Map(plain.map((n) => [n.name, n]));

  const sets = (Array.isArray(chainGroupNames) ? chainGroupNames : [])
    .filter((name) => groupByName.has(name))
    .map((name) => {
      const members = [...new Set(leafNodes(name, groupByName))].filter((n) => nodeByName.has(n));
      const home = members.filter((n) => isHomeOrUntagged(nodeByName.get(n)));
      return { name, members: home.length ? home : members };
    })
    .filter((s) => s.members.length);
  const chained = [...new Set([...picked, ...sets.flatMap((s) => s.members)])];
  if (!chained.length || !ai) return plain;

  // 订阅节点本身可能就叫「🔗 xx」：复制品撞名时加编号
  const copyNames = new Map();
  for (const name of chained) {
    const base = `${AI_CHAIN.prefix}${name}`;
    let copy = base;
    for (let i = 2; nodeByName.has(copy); i++) copy = `${base} ${i}`;
    copyNames.set(name, copy);
  }
  const copyName = (name) => copyNames.get(name);
  // 复制品经中转组连接，原节点的 ip-version 是对直连说的，不带过去
  const copies = chained.map((n) => {
    const { 'ip-version': _, ...rest } = nodeByName.get(n);
    return { ...rest, name: copyName(n), 'dialer-proxy': AI_CHAIN.relay };
  });

  // 中转组：选项同 AI 组原本的选项，「直连」放最后；默认香港（有的话）
  const relayMembers = [...ai.members.filter((m) => m !== GROUP.DIRECT), GROUP.DIRECT];
  const relay = selectGroup(AI_CHAIN.relay, relayMembers, {
    icon: GROUP_ICONS.RELAY,
    url: ai.url,
    ...(relayMembers.includes(AI_CHAIN.relayDefault) && { defaultSelected: AI_CHAIN.relayDefault }),
  });
  const chainNames = sets.map((s) => `${s.name}${AI_CHAIN.suffix}`);
  const chainGroups = sets.flatMap((s, i) => regionPair(chainNames[i], groupByName.get(s.name).icon, s.members.map(copyName), { url: ai.url }));
  groups.splice(groups.indexOf(ai) + 1, 0, relay, ...chainGroups);

  const pickedCopies = picked.map(copyName);
  ai.members = [...chainNames, ...pickedCopies, ...ai.members];
  ai.defaultSelected = chainNames[0] ?? pickedCopies[0];
  const global = groups.find((g) => g.name === GROUP.GLOBAL);
  const at = global?.members.indexOf(AI_CHAIN.service) ?? -1;
  if (at !== -1) global.members.splice(at + 1, 0, AI_CHAIN.relay, ...chainNames);
  return [...plain, ...copies];
}
