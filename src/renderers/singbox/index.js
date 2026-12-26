// sing-box 原生配置入口：先按 sing-box 能力过滤节点，再交给公共规划，最后渲染成 sing-box JSON。
// 过滤必须在规划之前：规划按节点分组，被剔除的节点不能留在任何组或链式引用里。
import { filterNodes, noUsableNodes } from '../../core/compat.js';
import { createPlan } from '../../core/planner.js';
import { convertNode } from './outbound.js';
import { renderPlan } from './render.js';

export { convertNode } from './outbound.js';
export { renderPlan, ruleSetEntries, srsUrl, SRS_BASE_URL } from './render.js';
export { translateRules, parseRule, mergeAdjacentRules } from './rules.js';

/**
 * 剔除 sing-box 转不了的节点，以及 dialer-proxy 指向被剔除节点的节点（链式失去前置时不改成直连，
 * 免得落地节点被直接暴露）。返回保留的节点与按原因统计的剔除数（只有字段名 / 类型，不含节点内容）。
 */
export function filterCompatible(proxies) {
  return filterNodes(proxies, (p) => {
    const r = convertNode(p);
    return r.ok ? null : r.reason;
  });
}

/**
 * @param {object} config 合并后的订阅（同覆写脚本 main 的输入，可带 Worker 的内部元数据）
 * @returns {{ config: object, skipped: number, sourceNodeCount: number }}
 */
export default function generateSingbox(config) {
  const { kept, skipped, reasons } = filterCompatible(config?.proxies);
  if (!kept.length) {
    throw noUsableNodes('sing-box', Array.isArray(config?.proxies) ? config.proxies.length : 0, reasons);
  }
  const plan = createPlan({ ...config, proxies: kept });
  // sourceNodeCount：规划过滤、标准化、去重后实际输出的订阅节点数（不含内置直连与链式复制品）
  return { config: renderPlan(plan), skipped, sourceNodeCount: plan.sourceNodeCount };
}

export { generateSingbox };
