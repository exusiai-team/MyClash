// 节点标准化：剔除内置 / 信息节点、补国旗、折叠空白、去重与重名编号、修复 dialer-proxy 引用。
// 逻辑取自 AIsouler/MyClash 的 Script.js（MIT License, Copyright (c) 2026 AIsouler）
import { CLASSES, excludeFilter, IPV6_CLASS, OTHER_CLASS } from '../policies/regions.js';
import { AI_CHAIN, DIRECT_NODES, GROUP, SERVICES } from '../policies/services.js';
import { AUTO_SUFFIX } from './groups.js';
import { BUILTIN_POLICIES } from './validate.js';

/**
 * 零宽 / 不可见字符：部分机场在节点名中逐字符插入（如 H\u200BK），会打断地区、倍率等正则匹配。
 * 不含有语义的 ZWNJ / ZWJ（U+200C / U+200D）与变体选择符
 */
const INVISIBLE = /[\u00AD\u180E\u200B\u200E\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u115F\u1160\u3164\uFFA0]/g;
const FLAG = /[\u{1F1E6}-\u{1F1FF}]{2}/u;
const BUILTIN_TYPES = new Set(['direct', 'reject', 'rematch']);

/** 节点名「可用于匹配」的形式：剥离零宽 / 不可见字符 */
export function toMatchableName(name) {
  return typeof name === 'string' ? name.replace(INVISIBLE, '') : name;
}

/**
 * 按名称分类（地区 / 倍率 / 家宽），带缓存。
 * 补国旗后的新名称沿用原名称的分类结果（alias），不重新匹配
 */
export function createClassifier(classes = CLASSES) {
  const cache = new Map();
  return {
    classify(name) {
      let found = cache.get(name);
      if (!found) {
        const matchable = toMatchableName(name);
        found = classes.filter((c) => c.regex.test(matchable));
        cache.set(name, found);
      }
      return found;
    },
    alias(name, found) {
      cache.set(name, found);
    },
  };
}

/** 补上地区国旗（名称里有就移到最前面）、折叠多余空白 */
function normalizeName(node, classifier) {
  const original = node.name;
  const flag = original.match(FLAG)?.[0];
  const bare = (flag ? original.replace(flag, '') : original).replace(/\s+/g, ' ').trim();
  const classes = classifier.classify(original);
  const regionFlag = flag || classes.find((c) => c.flag)?.flag;
  const name = regionFlag ? `${regionFlag} ${bare}` : bare;
  if (name === original) return node;
  classifier.alias(name, classes);
  return { ...node, name };
}

/** 节点不能占用的名字：内置策略、内置直连节点、所有可能生成的组名（撞上会让整份配置自检失败） */
function reservedNames() {
  const base = [...Object.values(GROUP), ...SERVICES.map((s) => s.name), AI_CHAIN.relay];
  for (const { name } of [...CLASSES, IPV6_CLASS, OTHER_CLASS]) base.push(name, `${name}${AUTO_SUFFIX}`);
  base.push(`${GROUP.AUTO}${AUTO_SUFFIX}`);
  const chained = base.flatMap((name) => [`${name}${AI_CHAIN.suffix}`, `${name}${AI_CHAIN.suffix}${AUTO_SUFFIX}`]);
  return [...BUILTIN_POLICIES, ...DIRECT_NODES.map((d) => d.name), ...base, ...chained];
}

/** 除名称外的全部设置，键排序后序列化 */
function settingsKey({ name: _, ...rest }) {
  return JSON.stringify(rest, (_key, v) =>
    v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v,
  );
}

/**
 * 归一后重名：设置完全相同的丢掉，否则加「 2」「 3」。返回节点与「原名 → 最终名」。
 * O(节点数 × 节点大小)
 */
function uniqueNames(kept, classifier) {
  const nodes = [];
  const renamed = new Map();
  const taken = new Set(reservedNames());
  const groups = new Map(); // 归一名 → { first, keys: 设置 → 最终名, next }
  const add = (node) => {
    taken.add(node.name);
    nodes.push(node);
    return node.name;
  };
  for (const raw of kept) {
    const node = normalizeName(raw, classifier);
    let group = groups.get(node.name);
    if (!group) groups.set(node.name, (group = { first: null, keys: null, next: 2 }));
    let final;
    if (!group.first && !taken.has(node.name)) {
      group.first = node;
      final = add(node);
    } else {
      group.keys ??= new Map(group.first ? [[settingsKey(group.first), group.first.name]] : []);
      const key = settingsKey(node);
      final = group.keys.get(key);
      if (final === undefined) {
        let name;
        do name = `${node.name} ${group.next++}`;
        while (taken.has(name));
        classifier.alias(name, classifier.classify(node.name));
        final = add({ ...node, name });
        group.keys.set(key, final);
      }
    }
    if (!renamed.has(raw.name)) renamed.set(raw.name, final);
  }
  return { nodes, renamed, names: new Set(nodes.map((n) => n.name)) };
}

/**
 * 链能走到终点的节点才留：指向不存在 / 被过滤的节点或成环的整条剔除（改成直连会暴露真实 IP）。
 * 记忆化，O(节点数)
 * @param {Map<string, string | null>} next 有前置的节点 → 前置节点名（null 为不存在）
 */
function createChainCheck(next) {
  const done = new Map();
  return (name) => {
    const path = [];
    let current = name;
    while (current !== null && next.has(current) && !done.has(current)) {
      done.set(current, false); // 在路径上：再走到就是成环
      path.push(current);
      current = next.get(current);
    }
    const ok = current !== null && (done.get(current) ?? true);
    for (const item of path) done.set(item, ok);
    return done.get(name) ?? true;
  };
}

/**
 * 过滤并标准化订阅节点；没有可用节点时抛错（Worker 据此回错误，客户端保留上次的配置）。
 * 有地区的节点即使名称像信息节点也保留
 */
export function normalizeNodes(rawNodes, classifier) {
  const direct = new Set(['DIRECT']); // 指向这些等于直连：去掉引用即可
  const kept = (rawNodes || []).filter((node) => {
    const type = String(node.type ?? '').toLowerCase();
    if (type === 'direct') direct.add(node.name);
    if (BUILTIN_TYPES.has(type)) return false;
    const isRegion = classifier.classify(node.name).some((c) => c.kind === 'region');
    return isRegion || !excludeFilter.test(toMatchableName(node.name));
  });

  const { nodes, renamed, names } = uniqueNames(kept, classifier);

  const next = new Map();
  const fixed = nodes.map((node) => {
    const target = node['dialer-proxy'];
    if (!target) return node;
    const found = target === 'DIRECT' ? undefined : (renamed.get(target) ?? (names.has(target) ? target : undefined));
    if (found === undefined && direct.has(target)) {
      const copy = { ...node };
      delete copy['dialer-proxy'];
      return copy;
    }
    next.set(node.name, found ?? null);
    return found === undefined || found === target ? node : { ...node, 'dialer-proxy': found };
  });
  const reachesEnd = createChainCheck(next);
  const usable = fixed.filter((node) => reachesEnd(node.name));

  if (!usable.length) {
    const broken = fixed.length ? `（${fixed.length} 个节点的 dialer-proxy 链断开，已剔除）` : '';
    throw new Error(`配置文件中未找到任何代理节点，请使用机场提供的配置文件进行覆写${broken}`);
  }
  return usable;
}
