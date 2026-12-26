// 渲染器共用的节点过滤：目标内核收不下的节点剔除并计数，不让一个坏节点拖垮整份配置

/**
 * 按 check 剔除节点；dialer-proxy（可多层）指向被剔除节点的一并剔除。O(节点数) 时间与空间
 * @param {object[]} proxies
 * @param {(node: object) => string | null} check 收不下时给原因（不带服务器、密码等内容），能用给 null
 * @returns {{ kept: object[], skipped: number, reasons: Map<string, number> }}
 */
export function filterNodes(proxies, check) {
  const list = Array.isArray(proxies) ? proxies : [];
  const reasons = new Map();
  const count = (reason) => reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  const dependents = new Map();
  const dropped = new Set();
  const queue = [];
  const drop = (node, reason) => {
    dropped.add(node);
    count(reason);
    if (typeof node?.name === 'string') queue.push(node.name);
  };
  for (const node of list) {
    const reason = check(node);
    if (reason) {
      drop(node, reason);
      continue;
    }
    const target = node['dialer-proxy'];
    if (!target) continue;
    if (!dependents.has(target)) dependents.set(target, []);
    dependents.get(target).push(node);
  }
  for (let name = queue.pop(); name !== undefined; name = queue.pop()) {
    for (const node of dependents.get(name) ?? []) if (!dropped.has(node)) drop(node, 'dialer-proxy target removed');
  }
  const kept = list.filter((node) => !dropped.has(node));
  return { kept, skipped: list.length - kept.length, reasons };
}

/** 一个节点都不剩时的报错内容：各原因及数量 */
export function noUsableNodes(kernel, total, reasons) {
  const summary = [...reasons].map(([reason, n]) => `${reason} ×${n}`).join('，');
  return new Error(`${kernel}：没有可用的节点（共 ${total} 个${summary ? `；不兼容：${summary}` : ''}）`);
}
