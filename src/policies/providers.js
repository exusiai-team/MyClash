// 规则源目录：id → 远程规则集。id 就是规则里 RULE-SET 引用的名字。
// 地址与路径取自 AIsouler/MyClash 的 Script.js（MIT License, Copyright (c) 2026 AIsouler）

export const RULE_SET_BASE_URL = 'https://fastly.jsdelivr.net/gh/appshubcc/bett-rules@meta/geo/';
export const RULES_BRANCH_BASE_URL = 'https://cdn.jsdmirror.com/gh/exusiai-team/MyClash@rules/rules/';
export const SUKKA_RULESET_URL = `${RULES_BRANCH_BASE_URL}sukka-reject.mrs`;
export const SUKKA_CLASSICAL_URL = `${RULES_BRANCH_BASE_URL}sukka-reject-classical.txt`;

const DAY = 86400;

/**
 * bett-rules 的 mrs 规则集。kind = geosite（behavior: domain）或 geoip（behavior: ipcidr）；
 * file 是规则集文件名（不含 .mrs），local 是本地缓存文件名（默认同 file）
 */
function geo(kind, file, local = file) {
  return {
    type: 'http',
    format: 'mrs',
    interval: DAY,
    behavior: kind === 'geoip' ? 'ipcidr' : 'domain',
    url: `${RULE_SET_BASE_URL}${kind}/${file}.mrs`,
    path: `./ruleset/${local}.mrs`,
    'path-in-bundle': `geo/${kind}/${file}.mrs`,
  };
}

export const PROVIDERS = {
  // 直连
  private: geo('geosite', 'private'),
  private_ip: geo('geoip', 'private', 'private_ip'),
  games_cn: geo('geosite', 'category-games@cn'),
  games_download_cn: geo('geosite', 'category-game-platforms-download@cn'),
  synology: geo('geosite', 'synology'),
  nvidia_cn: geo('geosite', 'nvidia@cn'),
  apple_cn: geo('geosite', 'apple@cn'),
  microsoft_cn: geo('geosite', 'microsoft@cn'),
  'geolocation-cn': geo('geosite', 'geolocation-cn'),
  cn_ip: geo('geoip', 'cn', 'cn_ip'),
  // 代理
  'geolocation-!cn': geo('geosite', 'geolocation-!cn'),
  // DNS 与 QUIC 判断用
  fakeip_filter: geo('geosite', 'fakeip-filter'),
  cn: geo('geosite', 'cn'),
  douyin: geo('geosite', 'douyin'),
  // 分流组
  google: geo('geosite', 'google'),
  google_ip: geo('geoip', 'google', 'google_ip'),
  // HuggingFace 也在 category-ai-!cn 里，用单独的规则集抢先分到「默认代理」
  huggingface: geo('geosite', 'huggingface'),
  ai: geo('geosite', 'category-ai-!cn', 'ai'),
  apple: geo('geosite', 'apple'),
  apple_ip: geo('geoip', 'apple', 'apple_ip'),
  // Sukka 的 Reject Base（广告、跟踪、小米反诈 / 云扫描等），由本仓库 rules 分支转成 mrs
  'sukka-reject': { type: 'http', format: 'mrs', interval: DAY, behavior: 'domain', url: SUKKA_RULESET_URL, path: './ruleset/sukka-reject.mrs' },
  // 同上，mrs 放不下的关键词、通配、IP 规则与 PCDN 域名
  'sukka-reject-classical': { type: 'http', format: 'text', behavior: 'classical', interval: DAY, url: SUKKA_CLASSICAL_URL, path: './ruleset/sukka-reject-classical.txt' },
};

/** 不属于任何分流组、始终输出的规则源 */
export const BASE_PROVIDER_IDS = [
  'private', 'private_ip', 'games_cn', 'games_download_cn', 'synology', 'nvidia_cn', 'apple_cn', 'microsoft_cn',
  'geolocation-cn', 'cn_ip', 'geolocation-!cn', 'fakeip_filter', 'cn', 'douyin',
];
