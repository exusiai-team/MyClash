// 规划结果的自检：内核遇到这些问题会拒绝整份配置或在运行时绕圈，先在这里报错，不给半成品
export const BUILTIN_POLICIES = new Set(['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS', 'COMPATIBLE']);
const RULE_OPTIONS = new Set(['no-resolve', 'src']);

/** 规则的目标策略：最后一段，带 no-resolve 等选项时是倒数第二段 */
export function ruleTarget(rule) {
  const parts = rule.split(',');
  return RULE_OPTIONS.has(parts.at(-1)) ? parts.at(-2) : parts.at(-1);
}

/** 规则里引用的规则源 id（含 AND / OR 等逻辑规则里的） */
export function ruleProviderRefs(rule) {
  return [...rule.matchAll(/RULE-SET,([^,()]+)/g)].map((m) => m[1]);
}

/**
 * 检查：名称不重复；组不为空、成员与默认选项存在；dialer-proxy 目标存在；
 * 组与 dialer-proxy 不成环；规则目标与规则源存在
 */
export function validatePlan({ nodes, groups, rules, providers }) {
  const problems = [];
  const nodeNames = new Set();
  for (const n of nodes) {
    if (nodeNames.has(n.name)) problems.push(`节点重名：${n.name}`);
    nodeNames.add(n.name);
  }
  const groupByName = new Map();
  for (const g of groups) {
    if (groupByName.has(g.name) || nodeNames.has(g.name) || BUILTIN_POLICIES.has(g.name)) problems.push(`组名重复：${g.name}`);
    groupByName.set(g.name, g);
  }
  const exists = (name) => nodeNames.has(name) || groupByName.has(name) || BUILTIN_POLICIES.has(name);

  for (const g of groups) {
    if (!g.members.length) problems.push(`空组：${g.name}`);
    for (const m of g.members) if (!exists(m)) problems.push(`组「${g.name}」引用了不存在的「${m}」`);
    if (g.defaultSelected !== undefined && !g.members.includes(g.defaultSelected)) {
      problems.push(`组「${g.name}」的默认选项「${g.defaultSelected}」不在成员里`);
    }
  }
  for (const n of nodes) {
    const target = n['dialer-proxy'];
    if (target && !nodeNames.has(target) && !groupByName.has(target)) problems.push(`节点「${n.name}」的 dialer-proxy 指向不存在的「${target}」`);
  }

  // 有向图：组 → 成员，节点 → dialer-proxy 目标
  const dialerOf = new Map(nodes.filter((n) => n['dialer-proxy']).map((n) => [n.name, n['dialer-proxy']]));
  const edges = (name) => {
    const g = groupByName.get(name);
    if (g) return g.members;
    const target = dialerOf.get(name);
    return target ? [target] : [];
  };
  const state = new Map(); // 1 = 在栈上，2 = 已完成
  const visit = (name, path) => {
    if (state.get(name) === 2) return;
    if (state.get(name) === 1) {
      problems.push(`循环引用：${[...path.slice(path.indexOf(name)), name].join(' → ')}`);
      return;
    }
    state.set(name, 1);
    path.push(name);
    for (const next of edges(name)) if (exists(next) && !BUILTIN_POLICIES.has(next)) visit(next, path);
    path.pop();
    state.set(name, 2);
  };
  for (const name of [...groupByName.keys(), ...dialerOf.keys()]) visit(name, []);

  for (const rule of rules) {
    const target = ruleTarget(rule);
    if (!exists(target)) problems.push(`规则「${rule}」指向不存在的「${target}」`);
    for (const id of ruleProviderRefs(rule)) if (!(id in providers)) problems.push(`规则「${rule}」引用了不存在的规则源「${id}」`);
  }

  if (problems.length) throw new Error(`生成的配置有问题：${[...new Set(problems)].join('；')}`);
}
