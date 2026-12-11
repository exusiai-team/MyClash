// Mihomo 规则字符串 → sing-box 路由规则（route.rules 的条目）。
// 只翻译规划会产出的写法；碰到 sing-box 表达不了的规则类型直接报错，不跳过（跳过会改变分流结果）。

const LOGICAL = new Set(['AND', 'OR', 'NOT']);
const OPTIONS = new Set(['no-resolve', 'src']);

/** 在第 start 个字符（应为 '('）处找配对的 ')' */
function matchParen(s, start) {
  let depth = 0;
  for (let i = start; i < s.length; i++) {
    if (s[i] === '(') depth++;
    else if (s[i] === ')' && --depth === 0) return i;
  }
  throw new Error(`规则括号不配对：${s}`);
}

/** "((A),(B))" → ["A", "B"] */
function splitSubRules(block) {
  if (!block.startsWith('(') || !block.endsWith(')')) throw new Error(`逻辑规则写法不对：${block}`);
  const inner = block.slice(1, -1);
  const parts = [];
  let i = 0;
  while (i < inner.length) {
    if (inner[i] === ',') {
      i++;
      continue;
    }
    if (inner[i] !== '(') throw new Error(`逻辑规则写法不对：${block}`);
    const end = matchParen(inner, i);
    parts.push(inner.slice(i + 1, end));
    i = end + 1;
  }
  return parts;
}

/**
 * 解析一条（子）规则的匹配部分。
 * @returns {{ type: string, value?: string, options: string[], children?: object[] }}
 */
export function parseMatcher(text) {
  const comma = text.indexOf(',');
  const type = (comma === -1 ? text : text.slice(0, comma)).trim().toUpperCase();
  if (LOGICAL.has(type)) {
    const rest = text.slice(comma + 1);
    const end = matchParen(rest, 0);
    const children = splitSubRules(rest.slice(0, end + 1)).map(parseMatcher);
    if (type === 'NOT' && children.length !== 1) throw new Error(`NOT 只能有一条子规则：${text}`);
    return { type, children, options: [] };
  }
  const parts = text.split(',').map((s) => s.trim());
  const options = [];
  while (parts.length > 2 && OPTIONS.has(parts.at(-1))) options.unshift(parts.pop());
  return { type, value: parts.slice(1).join(','), options };
}

/** 整条规则：匹配部分 + 目标 + 选项 */
export function parseRule(rule) {
  const type = rule.slice(0, rule.indexOf(',')).trim().toUpperCase();
  if (type === 'MATCH') return { matcher: { type: 'MATCH', options: [] }, target: rule.split(',')[1].trim() };
  if (LOGICAL.has(type)) {
    const open = rule.indexOf('(');
    const end = matchParen(rule, open);
    const matcher = parseMatcher(rule.slice(0, end + 1));
    const tail = rule
      .slice(end + 1)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    return { matcher, target: tail[0] };
  }
  const parts = rule.split(',').map((s) => s.trim());
  const options = [];
  while (parts.length > 3 && OPTIONS.has(parts.at(-1))) options.unshift(parts.pop());
  const target = parts.pop();
  return { matcher: parseMatcher([...parts, ...options].join(',')), target };
}

function portItem(value, single, range) {
  const out = {};
  for (const part of value.split('/').flatMap((v) => v.split(','))) {
    const p = part.trim();
    if (/^\d+$/.test(p)) (out[single] ??= []).push(Number(p));
    else if (/^\d+-\d+$/.test(p)) (out[range] ??= []).push(p.replace('-', ':'));
    else throw new Error(`端口写法不支持：${value}`);
  }
  return out;
}

/**
 * 匹配部分 → sing-box 规则（不含 action）。
 * ctx.providers：规则源目录，用来判断 RULE-SET 是不是 IP 类；ctx.ruleSets 收集用到的规则源
 */
export function translateMatcher(m, ctx) {
  const v = m.value;
  const src = m.options.includes('src');
  switch (m.type) {
    case 'AND':
    case 'OR':
      return { type: 'logical', mode: m.type.toLowerCase(), rules: m.children.map((c) => translateMatcher(c, ctx)) };
    case 'NOT': {
      const inner = translateMatcher(m.children[0], ctx);
      return inner.invert ? { type: 'logical', mode: 'and', rules: [inner], invert: true } : { ...inner, invert: true };
    }
    case 'DOMAIN':
      return { domain: [v] };
    case 'DOMAIN-SUFFIX':
      return { domain_suffix: [v] };
    case 'DOMAIN-KEYWORD':
      return { domain_keyword: [v] };
    case 'DOMAIN-REGEX':
      return { domain_regex: [v] };
    case 'IP-CIDR':
    case 'IP-CIDR6':
      return src ? { source_ip_cidr: [v] } : { ip_cidr: [v] };
    case 'SRC-IP-CIDR':
      return { source_ip_cidr: [v] };
    case 'DST-PORT':
      return portItem(v, 'port', 'port_range');
    case 'SRC-PORT':
      return portItem(v, 'source_port', 'source_port_range');
    case 'NETWORK': {
      const network = v.toLowerCase();
      if (!['tcp', 'udp'].includes(network)) throw new Error(`NETWORK 只支持 TCP / UDP：${v}`);
      return { network: [network] };
    }
    case 'PROCESS-NAME':
      return { process_name: [v] };
    case 'PROCESS-PATH':
      return { process_path: [v] };
    case 'PROCESS-PATH-REGEX':
      return { process_path_regex: [v] };
    case 'RULE-SET': {
      if (!ctx.providers[v]) throw new Error(`规则引用了不存在的规则源：${v}`);
      ctx.ruleSets.add(v);
      return src ? { rule_set: [v], rule_set_ip_cidr_match_source: true } : { rule_set: [v] };
    }
    default:
      throw new Error(`sing-box 渲染器不支持的规则类型：${m.type}`);
  }
}

/** 这条匹配在 Mihomo 里会不会为了 IP 规则先解析域名（IP 类且没写 no-resolve） */
export function needsResolve(m, providers) {
  if (m.children) return m.children.some((c) => needsResolve(c, providers));
  if (m.options.includes('no-resolve') || m.options.includes('src')) return false;
  if (m.type === 'IP-CIDR' || m.type === 'IP-CIDR6') return true;
  if (m.type === 'RULE-SET') {
    const behavior = providers[m.value]?.behavior;
    return behavior === 'ipcidr' || behavior === 'classical';
  }
  return false;
}

/**
 * 整份规则表 → { rules, final, ruleSets }。
 * resolveTarget：组名 / 节点名 / 内置策略 → 动作（{ action, outbound? }）
 */
export function translateRules(ruleStrings, { providers, resolveTarget }) {
  const ctx = { providers, ruleSets: new Set() };
  const rules = [];
  let final;
  let resolved = false;
  for (const rule of ruleStrings) {
    const { matcher, target } = parseRule(rule);
    if (matcher.type === 'MATCH') {
      final = target;
      // MATCH 之后的规则 Mihomo 永远走不到
      break;
    }
    const action = resolveTarget(target);
    if (!action) continue; // PASS：Mihomo 里等于跳过这条规则
    // Mihomo 在第一条需要 IP 的规则处才解析域名；sing-box 用 resolve 动作在同一位置做同样的事
    if (!resolved && needsResolve(matcher, providers)) {
      rules.push({ action: 'resolve' });
      resolved = true;
    }
    rules.push({ ...translateMatcher(matcher, ctx), ...action });
  }
  return { rules, final, ruleSets: ctx.ruleSets };
}
