// 分流组与固定组的名称、成员顺序。
// 分流组来自 AIsouler/MyClash 的 Script.js（MIT License, Copyright (c) 2026 AIsouler），按本仓库精简版的取舍：
// 有 NovelAI、AI、Google、Apple、AdBlock；没有 Telegram、Steam（这些流量走其余规则，一般是「默认代理」）
import { ICON_BASE_URL, LOCAL_ICON_BASE_URL } from './regions.js';
import { TEST_URLS } from './testing.js';

export const GROUP = {
  GLOBAL: 'GLOBAL',
  DEFAULT: '默认代理',
  MANUAL: '手动选择',
  AUTO: '自动选择',
  FINAL: '漏网之鱼',
  DIRECT: '直连',
};

export const GROUP_ICONS = {
  GLOBAL: `${ICON_BASE_URL}Global.svg`,
  DEFAULT: `${ICON_BASE_URL}Proxy.svg`,
  MANUAL: `${ICON_BASE_URL}Static.svg`,
  AUTO: `${ICON_BASE_URL}Auto.svg`,
  FINAL: `${ICON_BASE_URL}Stack.svg`,
  DIRECT: `${ICON_BASE_URL}China.svg`,
  RELAY: `${ICON_BASE_URL}Bypass.svg`,
};

/** 「直连」组的节点：都是 direct 类型，按 IP 版本区分；组里默认选「IPv6优先」 */
export const DIRECT_NODES = [
  { name: '🇨🇳 直连 | 双栈', type: 'direct' },
  { name: '🇨🇳 直连 | IPv4优先', type: 'direct', 'ip-version': 'ipv4-prefer' },
  { name: '🇨🇳 直连 | IPv6优先', type: 'direct', 'ip-version': 'ipv6-prefer' },
  { name: '🇨🇳 直连 | 仅IPv4', type: 'direct', 'ip-version': 'ipv4' },
  { name: '🇨🇳 直连 | 仅IPv6', type: 'direct', 'ip-version': 'ipv6' },
];
export const DIRECT_DEFAULT_IP_VERSION = 'ipv6-prefer';

/**
 * 分流组，顺序就是组与规则的顺序。
 * - providers：用到的规则源 id（见 providers.js）
 * - rules：域名类规则，排在 geolocation-!cn 之前；ipRules：IP 类规则，排在兜底之前
 * - priority：规则排在「私有网络直连」之后、国内直连之前（广告规则才拦得到国内厂商的广告）
 * - reject：组的选项是 REJECT / REJECT-DROP / PASS，不选节点
 * - defaultSelected：按顺序取第一个存在的选项当默认
 */
export const SERVICES = [
  {
    id: 'novelai',
    name: 'NovelAI',
    testUrl: TEST_URLS.NovelAI,
    icon: `${LOCAL_ICON_BASE_URL}NovelAI.svg`,
    // 域名取自 bett-rules 的 category-ai-!cn（没有单独的 novelai 规则集），排在「AI」前面才抢得到
    rules: ['DOMAIN-SUFFIX,novelai.net,NovelAI'],
  },
  {
    id: 'ai',
    name: 'AI',
    testUrl: TEST_URLS.AI,
    icon: `${ICON_BASE_URL}OpenAI.svg`,
    // 默认台湾，没有台湾节点时美国，都没有就不设（客户端退回第一项）
    defaultSelected: ['台湾', '美国'],
    providers: ['huggingface', 'ai'],
    rules: [
      'RULE-SET,huggingface,默认代理',
      'RULE-SET,ai,AI',
      'DOMAIN,cdn.usefathom.com,AI',
      'DOMAIN-SUFFIX,intercom.io,AI',
      'DOMAIN-SUFFIX,intercomcdn.com,AI',
    ],
  },
  {
    // 排在「AI」后面：google 规则集含整个 google.com、googleapis.com，排前面会抢走 Gemini、AI Studio、NotebookLM
    id: 'google',
    name: 'Google',
    testUrl: TEST_URLS.Google,
    icon: `${ICON_BASE_URL}Google.svg`,
    providers: ['google', 'google_ip'],
    rules: ['RULE-SET,google,Google'],
    ipRules: ['RULE-SET,google_ip,Google'],
  },
  {
    id: 'apple',
    name: 'Apple',
    testUrl: TEST_URLS.Apple,
    icon: `${ICON_BASE_URL}Apple.svg`,
    providers: ['apple', 'apple_ip'],
    rules: ['RULE-SET,apple,Apple'],
    ipRules: ['RULE-SET,apple_ip,Apple'],
  },
  {
    id: 'adblock',
    name: 'AdBlock',
    icon: `${ICON_BASE_URL}AdBlock.svg`,
    reject: true,
    priority: true,
    providers: ['sukka-reject', 'sukka-reject-classical'],
    // classical 里有 IP 规则，又排在国内直连前面：no-resolve，不让每个域名连接都先解析
    rules: ['RULE-SET,sukka-reject,AdBlock', 'RULE-SET,sukka-reject-classical,AdBlock,no-resolve'],
  },
];

export const REJECT_CHOICES = ['REJECT', 'REJECT-DROP', 'PASS'];

/** AI 链式代理：复制品名称前缀、整组链式组的后缀、中转组与它的默认选项 */
export const AI_CHAIN = {
  service: 'AI',
  relay: 'AI链式代理',
  relayDefault: '香港',
  prefix: '🔗 ',
  suffix: '-链式',
};
