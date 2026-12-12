// Sukka 的 Reject Base：域名集 + non_ip 里的 DOMAIN / DOMAIN-SUFFIX 并成一份 mrs，其余规则写成 classical 文本。
// 筛选口径沿用原同步脚本（scripts/sync-scripts.mjs，6d3bffc）
import { contentLines } from './fetch.mjs';
import { SUKKA_MIN_DOMAINS, SUKKA_MIN_NON_IP_RULES, SUKKA_NON_IP_URLS } from './constants.mjs';

// 把 Sukka 的 classical 规则分成两份：DOMAIN / DOMAIN-SUFFIX 转成域名集写法（并进 mrs），其余原样留给 classical 规则集
export function splitSukkaNonIp(lines) {
  const domains = [];
  const classical = [];
  for (const line of lines) {
    const [type, value] = line.split(',');
    if (type === 'DOMAIN') domains.push(value);
    else if (type === 'DOMAIN-SUFFIX') domains.push(`+.${value}`);
    else classical.push(line);
  }
  return { domains, classical };
}

/**
 * 由抓到的原文生成 mrs 的域名清单与 classical 规则；数量不够就报错（上游改版或抓到的不是清单）
 */
export function buildSukka(domainsetText, nonIpTexts) {
  const domainsetLines = contentLines(domainsetText);
  if (domainsetLines.length < SUKKA_MIN_DOMAINS) throw new Error(`Sukka 的清单只有 ${domainsetLines.length} 个域名，上游可能改版了`);
  const nonIpLines = nonIpTexts.flatMap(contentLines);
  if (nonIpLines.length < SUKKA_MIN_NON_IP_RULES) throw new Error(`Sukka 的 non_ip 规则只有 ${nonIpLines.length} 条，上游可能改版了`);
  const { domains, classical } = splitSukkaNonIp(nonIpLines);
  return { domainLines: [...domainsetLines, ...domains], classicalLines: classical };
}

// 不写日期，内容没变文件就一样，不会每天都发布一次
export function sukkaClassicalText(classicalLines) {
  const header = [
    "# Sukka's Ruleset - Reject Non-IP 与 Reject No-Drop 里 mrs 放不下的规则（关键词、通配、IP）",
    `# 来源：${SUKKA_NON_IP_URLS.join('、')}`,
    '# License: AGPL 3.0，https://github.com/SukkaW/Surge',
    '# 由 exusiai-team/MyClash 的 scripts/build-rules.mjs 生成',
  ];
  return [...header, ...classicalLines].join('\n') + '\n';
}
