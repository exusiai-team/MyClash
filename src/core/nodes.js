// 节点标准化：剔除内置 / 信息节点、补国旗、折叠空白、去重、修复 dialer-proxy 引用。
// 逻辑取自 AIsouler/MyClash 的 Script.js（MIT License, Copyright (c) 2026 AIsouler）
import { CLASSES, excludeFilter } from '../policies/regions.js';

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

/**
 * 过滤并标准化订阅节点；没有可用节点时抛错（Worker 据此回错误，客户端保留上次的配置）。
 * 有地区的节点即使名称像信息节点也保留
 */
export function normalizeNodes(rawNodes, classifier) {
  const kept = (rawNodes || []).filter((node) => {
    if (BUILTIN_TYPES.has(String(node.type ?? '').toLowerCase())) return false;
    const isRegion = classifier.classify(node.name).some((c) => c.kind === 'region');
    return isRegion || !excludeFilter.test(toMatchableName(node.name));
  });

  const renamed = new Map();
  const nodes = [];
  const seen = new Set();
  for (const raw of kept) {
    const node = normalizeName(raw, classifier);
    if (node.name !== raw.name) renamed.set(raw.name, node.name);
    if (seen.has(node.name)) continue;
    seen.add(node.name);
    nodes.push(node);
  }

  // dialer-proxy：目标改了名就跟着改，被删掉或本来就不存在就去掉引用
  const fixed = nodes.map((node) => {
    const target = node['dialer-proxy'];
    if (!target) return node;
    if (renamed.has(target)) return { ...node, 'dialer-proxy': renamed.get(target) };
    if (seen.has(target)) return node;
    const copy = { ...node };
    delete copy['dialer-proxy'];
    return copy;
  });

  if (!fixed.length) throw new Error('配置文件中未找到任何代理节点，请使用机场提供的配置文件进行覆写');
  return fixed;
}
