// 有序规则：分段写清楚每一段排在哪里、为什么。规则字符串用 Mihomo 写法，目标是组名或内置策略。
// 段落取自 AIsouler/MyClash 的 Script.js（MIT License, Copyright (c) 2026 AIsouler）

/** 本机其他代理核心（如 v2rayN 的 xray / sing-box）自己会连节点，直连即可，不再经节点代理一次 */
export const PROCESS_DIRECT_RULES = [
  'PROCESS-NAME,xray.exe,直连',
  'PROCESS-NAME,sing-box.exe,直连',
  'PROCESS-NAME,xray,直连',
  'PROCESS-NAME,sing-box,直连',
];

export const PRIVATE_RULES = ['RULE-SET,private,DIRECT', 'RULE-SET,private_ip,DIRECT,no-resolve'];

export const CHINA_DIRECT_RULES = [
  'RULE-SET,geolocation-cn,直连',
  'RULE-SET,games_cn,直连', // 已包含 steam 下载域名
  'RULE-SET,games_download_cn,直连',
  'RULE-SET,synology,直连',
  'RULE-SET,nvidia_cn,直连',
  'RULE-SET,apple_cn,直连',
  'RULE-SET,microsoft_cn,直连',
  'DOMAIN,fsend.cn,直连',
  'DOMAIN,international-gfe.download.nvidia.com,直连',
  'DOMAIN-SUFFIX,ctaiot.com,直连',
];

/** 屏蔽非国内目标的 QUIC：排在国内直连之后，国内的 QUIC 不受影响 */
export const BLOCK_FOREIGN_QUIC = 'AND,((NETWORK,UDP),(DST-PORT,443),(NOT,((OR,((RULE-SET,cn),(RULE-SET,cn_ip,no-resolve)))))),REJECT';

/** 分流组的域名规则之后：境外走默认代理；geolocation-cn 缺的 B 站、腾讯、阿里等域名由 cn 规则集补上 */
export const AFTER_SERVICE_RULES = ['RULE-SET,geolocation-!cn,默认代理', 'RULE-SET,cn,直连', 'RULE-SET,cn_ip,直连', 'RULE-SET,private_ip,DIRECT'];

export const FINAL_RULES = ['MATCH,漏网之鱼', 'NETWORK,UDP,REJECT'];

/**
 * 按段拼出完整规则：
 * 进程直连 → 私有网络 → 优先分流（广告） → 国内直连 → QUIC → 分流域名规则 → 境外 / cn 补充 → 分流 IP 规则 → 兜底
 */
export function orderRules({ priorityRules, serviceRules, serviceIpRules }) {
  return [
    ...PROCESS_DIRECT_RULES,
    ...PRIVATE_RULES,
    ...priorityRules,
    ...CHINA_DIRECT_RULES,
    BLOCK_FOREIGN_QUIC,
    ...serviceRules,
    ...AFTER_SERVICE_RULES,
    ...serviceIpRules,
    ...FINAL_RULES,
  ];
}
