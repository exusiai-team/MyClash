// 地区 / 倍率 / 家宽分类与节点名称过滤词。
// 正则与图标取自 AIsouler/MyClash 的 Script.js（MIT License, Copyright (c) 2026 AIsouler，全文见 licenses/AIsouler-MyClash.txt），
// 以 exusiai-team/MyClash rules@6af54e18 的 script.js 为基线。

export const ICON_BASE_URL = 'https://fastly.jsdelivr.net/gh/AIsouler/MyClash@main/Icons/svg/';
export const LOCAL_ICON_BASE_URL = 'https://cdn.jsdmirror.com/gh/exusiai-team/MyClash@main/public/icons/';

/** 名称命中这些字的节点是机场的公告、流量、到期等信息节点（有地区的除外），不导入 */
export const excludeFilter =
  /群|返利|循环|官网|客服|网站|网址|获取|订阅|流量|到期|机场|下次|版本|官址|备用|过期|已用|联系|邮箱|工单|贩卖|通知|倒卖|防止|地址|频道|电报|无法|说明|提示|访问|支持|教程|关注|更新|作者|加入|超时|收藏|优惠|福利|邀请|好友|失联|选择|剩余|公益|发布|DIZTNA|通路|登录|禁止|定时|渠道|牢记|永久|余额|阁下|本站|刷新|导航|建议|重置|以下|过滤|⚠️|@|t\.me\/\+|\bexpire\b|\bhttps?:\/\/|\.com|\btraffic\b/iu;

/**
 * 地区组。kind = 'region'：节点归到这些组就不进「其他节点」。
 * testUrl：组自己的测速网址（台湾节点主要拿来用 Claude，按 Claude 的连通性挑节点）
 */
export const REGIONS = [
  { id: 'hk', name: '香港', kind: 'region', flag: '🇭🇰', country: 'HK', regex: /🇭🇰|香港|(?<![A-Za-z])HKG?(?![A-Za-z])|hong\s*kong/i, icon: `${ICON_BASE_URL}HongKong.svg` },
  { id: 'jp', name: '日本', kind: 'region', flag: '🇯🇵', country: 'JP', regex: /🇯🇵|日本|东京|大阪|京都|(?<![A-Za-z])JPN?(?![A-Za-z])|japan/i, icon: `${ICON_BASE_URL}Japan.svg` },
  {
    id: 'us',
    name: '美国',
    kind: 'region',
    flag: '🇺🇸',
    country: 'US',
    regex: /🇺🇸|美国|纽约|洛杉矶|旧金山|芝加哥|休斯顿|迈阿密|西雅图|波士顿|华盛顿|拉斯维加斯|圣何塞|(?<![A-Za-z])USA?(?![A-Za-z])|america|united\s*states/i,
    icon: `${ICON_BASE_URL}America.svg`,
  },
  { id: 'sg', name: '新加坡', kind: 'region', flag: '🇸🇬', country: 'SG', regex: /🇸🇬|新加坡|狮城|(?<![A-Za-z])SGP?(?![A-Za-z])|singapore/i, icon: `${ICON_BASE_URL}Singapore.svg` },
  {
    id: 'tw',
    name: '台湾',
    kind: 'region',
    flag: '🇹🇼',
    country: 'TW',
    regex: /🇹🇼|台湾|台北|高雄|(?<![A-Za-z])TWN?(?![A-Za-z])|taiwan/i,
    icon: `${ICON_BASE_URL}Taiwan.svg`,
    testUrl: 'https://api.anthropic.com/v1/models',
  },
];

export const LOW_RATE = {
  id: 'low-rate',
  name: '低倍率节点',
  kind: 'rate',
  regex: /^(?!.*(?:剩|期)).*(?:(?<![\d.])0(\.[0-5]|[*×✕✖⨯⨉x倍]))|(?:[*×✕✖⨯⨉x]0)|^(?!.*(?:客户端|软件)).*下载|低倍|免费|实验性|(?<![A-Za-z])free(?![A-Za-z])/i,
  icon: `${ICON_BASE_URL}Available.svg`,
};

export const HIGH_RATE = {
  id: 'high-rate',
  name: '高倍率节点',
  kind: 'rate',
  regex: /(?:[*×✕✖⨯⨉x](?:[2-9]\d*|[1-9]\d+)(?:\.\d+)?)|(?:(?<![\d.])(?:[2-9]\d*|[1-9]\d+)(?:\.\d+)?(?:倍|[*×✕✖⨯⨉x]))/i,
  icon: `${ICON_BASE_URL}Airport.svg`,
  // 高倍率组自己的自动选择不排除高倍率节点
  keepHighRateInAuto: true,
};

export const HOME = {
  id: 'home',
  name: '家宽节点',
  kind: 'home',
  regex: /家宽|住宅|原生\s*IP|家庭宽带|\bISP\b|\bRES\b|residential/i,
  icon: `${ICON_BASE_URL}Home.svg`,
};

/** 全部按名称分类的组，顺序就是输出的组顺序 */
export const CLASSES = [...REGIONS, LOW_RATE, HIGH_RATE, HOME];

/** 本机能用 IPv6 连上的节点（不按名称分类）：组里的节点只用 IPv6 连 */
export const IPV6_CLASS = { id: 'ipv6', name: 'IPv6', icon: `${LOCAL_ICON_BASE_URL}IPv6.svg`, ipVersion: 'ipv6' };

/** 没有归到任何地区组的节点 */
export const OTHER_CLASS = { id: 'other', name: '其他节点', icon: `${ICON_BASE_URL}WorldMap.svg` };

/**
 * 已下线的全量版独有的分类正则（韩国）。全量版不再输出，但旧链接的机场简称仍按它避开，
 * Worker 的机场简称（src/parse.js 的 shortName）结果不变
 */
export const LEGACY_NAME_GUARDS = [/🇰🇷|韩国|南韩|首尔|釜山|(?<![A-Za-z])(?:KR|KOR)(?![A-Za-z])|korea|seoul/i];

/** 按节点名称删节点、分组用的全部正则：Worker 拿来核对机场简称，简称不能命中 */
export const nameFilters = [excludeFilter, ...CLASSES.map((c) => c.regex), ...LEGACY_NAME_GUARDS];

/** 组名 → 正则（地区 / 倍率 / 家宽），Worker 用来数每组有几个节点 */
export const regionRegexes = new Map(CLASSES.map((c) => [c.name, c.regex]));
