// sing-box 原生配置入口：先按 sing-box 能力过滤节点，再交给公共规划，最后渲染成 sing-box JSON。
// 过滤必须在规划之前：规划按节点分组，被剔除的节点不能留在任何组或链式引用里。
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
  const list = Array.isArray(proxies) ? proxies : [];
  const reasons = new Map();
  const count = (reason) => reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  let kept = [];
  const dropped = new Set();
  for (const p of list) {
    const r = convertNode(p);
    if (r.ok) kept.push(p);
    else {
      count(r.reason);
      if (p && typeof p.name === 'string') dropped.add(p.name);
    }
  }
  // 依赖可能多层，反复剔到稳定
  for (let changed = true; changed; ) {
    changed = false;
    const next = [];
    for (const p of kept) {
      if (dropped.has(p['dialer-proxy'])) {
        dropped.add(p.name);
        count('dialer-proxy target removed');
        changed = true;
      } else next.push(p);
    }
    kept = next;
  }
  return { kept, skipped: list.length - kept.length, reasons };
}

/**
 * @param {object} config 合并后的订阅（同覆写脚本 main 的输入，可带 Worker 的内部元数据）
 * @returns {{ config: object, skipped: number, sourceNodeCount: number }}
 */
export default function generateSingbox(config) {
  const { kept, skipped, reasons } = filterCompatible(config?.proxies);
  if (!kept.length) {
    const summary = [...reasons].map(([reason, n]) => `${reason} ×${n}`).join('，');
    const total = Array.isArray(config?.proxies) ? config.proxies.length : 0;
    throw new Error(`sing-box：没有可用的节点（共 ${total} 个${summary ? `；不兼容：${summary}` : ''}）`);
  }
  const plan = createPlan({ ...config, proxies: kept });
  // sourceNodeCount：规划过滤、标准化、去重后实际输出的订阅节点数（不含内置直连与链式复制品）
  return { config: renderPlan(plan), skipped, sourceNodeCount: plan.sourceNodeCount };
}

export { generateSingbox };
