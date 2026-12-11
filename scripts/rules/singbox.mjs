// 把 Mihomo 规则集的文本内容转成 sing-box 规则集源文件（headless rules）。
// 语义对照（均已用 sing-box 1.15.0-alpha.18 的 rule-set match 实测）：
//   domain 行为   +.a.com → domain_suffix a.com（含 a.com 本身与所有子域）
//                 .a.com  → domain_suffix .a.com（只含子域）
//                 a.com   → domain
//                 *.a.com → domain_regex（mihomo 的 * 只占一级标签）
//   ipcidr 行为   每行一个 CIDR → ip_cidr
//   classical     DOMAIN / DOMAIN-SUFFIX / DOMAIN-KEYWORD / DOMAIN-REGEX / DOMAIN-WILDCARD / IP-CIDR / IP-CIDR6
// sing-box 一条规则里不同类别的字段是「且」，所以域名类与 IP 类分成两条规则（规则之间是「或」）。
// 遇到 sing-box 表达不了的写法直接报错，不悄悄丢规则。
import { SINGBOX_SOURCE_VERSION } from './constants.mjs';

const escapeRegex = (s) => s.replace(/[.+^${}()|[\]\\?*]/g, '\\$&');

// mihomo domain 行为里的 *（整级标签）转成正则
function labelWildcardRegex(domain) {
  const labels = domain.split('.');
  if (labels.some((l) => l.includes('*') && l !== '*')) throw new Error(`不支持的域名通配写法：${domain}`);
  return `^${labels.map((l) => (l === '*' ? '[^.]+' : escapeRegex(l))).join('\\.')}$`;
}

// DOMAIN-WILDCARD：* 匹配任意字符，? 匹配一个字符
export function wildcardRegex(pattern) {
  return `^${[...pattern].map((c) => (c === '*' ? '.*' : c === '?' ? '.' : escapeRegex(c))).join('')}$`;
}

function newDomainRule() {
  return { domain: new Set(), domain_suffix: new Set(), domain_keyword: new Set(), domain_regex: new Set() };
}

function addDomainLine(rule, raw) {
  const line = raw.toLowerCase();
  // 精确域名允许空格：fake-ip-filter 里有 mihomo 的特殊名称「Mijia Cloud」，sing-box 也按原样精确匹配（已实测）
  if (line.trim() === '' || line.includes(',') || (/\s/.test(line) && /^[+.]|\*/.test(line))) throw new Error(`不是域名：${raw}`);
  if (line.startsWith('+.')) {
    const rest = line.slice(2);
    if (rest.includes('*') || rest.includes('+')) rule.domain_regex.add(`^(.+\\.)?${labelWildcardRegex(rest).slice(1)}`);
    else rule.domain_suffix.add(rest);
  } else if (line.startsWith('.')) {
    if (line.includes('*')) throw new Error(`不支持的域名通配写法：${raw}`);
    rule.domain_suffix.add(line);
  } else if (line.includes('*')) {
    rule.domain_regex.add(labelWildcardRegex(line));
  } else if (line.includes('+')) {
    throw new Error(`不支持的域名写法：${raw}`);
  } else {
    rule.domain.add(line);
  }
}

const finish = (rule) => {
  const out = {};
  for (const [k, v] of Object.entries(rule)) if (v.size) out[k] = [...v].sort();
  return out;
};

export const countRuleItems = (rules) =>
  rules.reduce((n, r) => n + Object.values(r).reduce((m, v) => m + (Array.isArray(v) ? v.length : 1), 0), 0);

function source(rules) {
  const kept = rules.map(finish).filter((r) => Object.keys(r).length);
  return { json: { version: SINGBOX_SOURCE_VERSION, rules: kept }, count: countRuleItems(kept) };
}

export function convertDomain(lines) {
  const rule = newDomainRule();
  for (const line of lines) addDomainLine(rule, line);
  return source([rule]);
}

const CIDR = /^(\d{1,3}(\.\d{1,3}){3}\/\d{1,2}|[0-9a-f:.]+\/\d{1,3})$/i;
function cidrOf(value, raw) {
  const v = value.includes('/') ? value : value.includes(':') ? `${value}/128` : `${value}/32`;
  if (!CIDR.test(v)) throw new Error(`不是 IP 段：${raw}`);
  return v.toLowerCase();
}

export function convertIpcidr(lines) {
  const ip = { ip_cidr: new Set() };
  for (const line of lines) ip.ip_cidr.add(cidrOf(line, line));
  return source([ip]);
}

export function convertClassical(lines) {
  const domain = newDomainRule();
  const ip = { ip_cidr: new Set() };
  for (const line of lines) {
    const [type, value, ...opts] = line.split(',').map((s) => s.trim());
    if (!value || opts.some((o) => o !== 'no-resolve')) throw new Error(`不支持的 classical 规则：${line}`);
    switch (type.toUpperCase()) {
      case 'DOMAIN':
        domain.domain.add(value.toLowerCase());
        break;
      case 'DOMAIN-SUFFIX':
        domain.domain_suffix.add(value.toLowerCase());
        break;
      case 'DOMAIN-KEYWORD':
        domain.domain_keyword.add(value.toLowerCase());
        break;
      case 'DOMAIN-REGEX':
        domain.domain_regex.add(value);
        break;
      case 'DOMAIN-WILDCARD':
        domain.domain_regex.add(wildcardRegex(value.toLowerCase()));
        break;
      case 'IP-CIDR':
      case 'IP-CIDR6':
        ip.ip_cidr.add(cidrOf(value, line));
        break;
      default:
        throw new Error(`sing-box 规则集表达不了这条 classical 规则：${line}`);
    }
  }
  return source([domain, ip]);
}

export function convertLines(behavior, lines) {
  if (behavior === 'domain') return convertDomain(lines);
  if (behavior === 'ipcidr') return convertIpcidr(lines);
  if (behavior === 'classical') return convertClassical(lines);
  throw new Error(`不支持的规则集行为：${behavior}`);
}

// sing-box rule-set decompile 的输出：单元素数组会写成字符串
export function countDecompiled(json) {
  if (!json || !Array.isArray(json.rules)) throw new Error('sing-box 规则集结构不对');
  return countRuleItems(json.rules);
}
