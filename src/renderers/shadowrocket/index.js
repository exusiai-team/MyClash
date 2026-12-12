// 小火箭（Shadowrocket）分流配置：地区正则、测速网址与组的顺序取自公共策略（src/policies/），
// 小火箭专属的部分（[General]、规则集、测速间隔与几个特例）在本文件。生成 public/shadowrocket.conf。
// 节点不在这里：节点用 /sub/<TOKEN> 加为订阅（src/rocket.js 输出小火箭自己的节点链接）。
import { REGIONS } from '../../policies/regions.js';
import { BASE_TEST_URL, GROUP_DEFAULTS, LATENCY_DEFAULTS, TEST_URLS } from '../../policies/testing.js';
import { GROUP, SERVICES } from '../../policies/services.js';

// 省电：测速间隔 600 秒（小火箭默认值；Mihomo 输出为 300 秒）
const INTERVAL = 600;
const LIST_BASE = 'https://cdn.jsdmirror.com/gh/blackmatrix7/ios_rule_script@master/rule/Shadowrocket/';
const list = (name, file = name) => `${LIST_BASE}${name}/${file}.list`;

/** 小火箭输出的分流组（NovelAI 没有对应的 .list，不输出）；rules 是 blackmatrix7 的规则集 */
const ROCKET_SERVICES = {
  Google: { rules: [list('Google')] },
  AI: { rules: [list('OpenAI'), list('Claude'), list('Gemini')] },
  Apple: { rules: [list('Apple')] },
  // 特例：小火箭没有 REJECT-DROP / PASS，改给 DIRECT 当关闭广告拦截的选项
  AdBlock: { choices: ['REJECT', 'DIRECT'], rules: [list('AdvertisingLite')] },
};
// 特例：「默认代理」默认选香港（Mihomo 输出为「自动选择」）
const DEFAULT_FIRST = '香港';

const regexOf = (re) => `(?i)${re.source}`;
const regionNames = REGIONS.map((r) => r.name);
const allRegionsRegex = `(?i)${REGIONS.map((r) => r.regex.source).join('|')}`;
const urlTest = (url, regex) =>
  `url-test,url=${url},interval=${INTERVAL},tolerance=${LATENCY_DEFAULTS.tolerance},timeout=${GROUP_DEFAULTS.timeout / 1000},policy-regex-filter=${regex}`;

function proxyGroups() {
  const choices = [GROUP.DEFAULT, GROUP.AUTO, ...regionNames, GROUP.MANUAL, 'DIRECT'];
  const lines = [
    '# 节点按名称归到地区（正则同 Mihomo 输出的地区组）；不属于任何地区的节点（剩余流量、官网等）不进任何组',
    '# 地区组分两层：「<地区>」默认选「<地区>-自动选择」（url-test）；要固定用某个节点，选「<地区>-节点」再点节点，重连不会被测速结果改掉',
    '# 正则筛节点的组只放正则：小火箭在同一行混写正则与手写策略时只显示正则筛出的节点，手写的「<地区>-自动选择」会丢，',
    '# 「<地区>」就固定用第一个节点，它一挂就超时（mihomo 没这个问题）。所以节点另放「<地区>-节点」组',
    '# 「默认代理」默认选「香港」（Mihomo 输出为「自动选择」）',
    `${GROUP.DEFAULT} = select,${[DEFAULT_FIRST, ...choices.slice(1).filter((n) => n !== DEFAULT_FIRST && n !== GROUP.DEFAULT)].join(',')},url=${BASE_TEST_URL}`,
    `${GROUP.AUTO} = ${urlTest(BASE_TEST_URL, allRegionsRegex)}`,
    `${GROUP.MANUAL} = select,url=${BASE_TEST_URL},policy-regex-filter=${allRegionsRegex}`,
  ];
  for (const r of REGIONS) {
    const url = r.testUrl ?? BASE_TEST_URL;
    if (r.testUrl === TEST_URLS.AI) {
      lines.push(
        `# ${r.name}节点主要拿来用 Claude，测速网址用 Claude 的 API（同 Mihomo 输出）。不带 key 时回 401，测速只看有没有回应，`,
        '# 所以挑的是连 Claude 延迟最低的节点，不保证该节点没被 Claude 封（被封时回 403，也算通）',
      );
    }
    lines.push(
      `${r.name} = select,${r.name}-自动选择,${r.name}-节点,url=${url}`,
      `${r.name}-节点 = select,url=${url},policy-regex-filter=${regexOf(r.regex)}`,
      `${r.name}-自动选择 = ${urlTest(url, regexOf(r.regex))}`,
    );
  }
  lines.push('# 分流组：第一项为默认选择，测速网址同 Mihomo 输出（取自 Bettbox 的服务检测）；除 AdBlock 外都可选 DIRECT');
  for (const svc of SERVICES.filter((s) => ROCKET_SERVICES[s.name])) {
    const rocket = ROCKET_SERVICES[svc.name];
    if (rocket.choices) {
      lines.push(`${svc.name} = select,${rocket.choices.join(',')}`);
      continue;
    }
    // 默认选项提到最前面（小火箭以第一项为默认，没有 default-selected）
    const preferred = svc.defaultSelected ?? [];
    const members = [...preferred, ...choices.filter((n) => !preferred.includes(n))];
    if (svc.name === 'AI') {
      lines.push(
        '# AI 默认台湾。不用 fallback 组做「没有台湾就用美国」：小火箭手册不建议在 url-test / fallback 组里嵌套分组，也有人反映会卡在第一项；',
        '# 订阅里没有台湾节点时，手动把 AI 改选「美国」',
      );
    }
    if (svc.name === 'Apple') {
      lines.push(
        '# Apple 默认走代理（有意不直连）：Apple.list 按 User-Agent 与 17.0.0.0/8 抓 App Store 下载、Apple Music、地图、定位等，',
        '# 都会经节点，耗节点流量；要省流量时手动改选 DIRECT',
      );
    }
    lines.push(`${svc.name} = select,${members.join(',')},url=${svc.testUrl}`);
  }
  lines.push(`${GROUP.FINAL} = select,${[GROUP.DEFAULT, 'DIRECT', ...choices.slice(1, -1)].join(',')}`);
  return lines;
}

const GENERAL = [
  '# 手册说新版已弃用、不起作用；留着是因为旧版不写时默认关闭，会延迟推送通知',
  'bypass-system = true',
  'skip-proxy = 192.168.0.0/16, 10.0.0.0/8, 172.16.0.0/12, 100.64.0.0/10, 127.0.0.1, localhost, *.local, captive.apple.com',
  '# 局域网与组播（224.0.0.0/4，含 LocalSend 的 224.0.0.167、SSDP 的 239.255.255.250）不进隧道：隧道只处理 TCP，UDP 组播进去就没了',
  'tun-excluded-routes = 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, 192.0.0.0/24, 192.0.2.0/24, 192.88.99.0/24, 192.168.0.0/16, 198.51.100.0/24, 203.0.113.0/24, 224.0.0.0/4, 255.255.255.255/32',
  '# 只解析直连的域名（走代理的由节点远端解析）：阿里、腾讯 DoH（写 IP，不用先解析 DoH 自己的域名，同 Mihomo 输出），',
  '# 失败或超过 2 秒才用系统 DNS；原本只用系统 DNS，运营商 DNS 慢或被污染时，走到 GEOIP 的域名都要等它',
  'dns-server = https://223.5.5.5/dns-query,https://1.12.12.12/dns-query',
  'fallback-dns-server = system',
  '# 不让隧道接管 IPv6：上面的排除路由只写得了 IPv4，开了以后 IPv6 的局域网、链路本地与组播（fe80::/10、ff00::/8）都会进隧道，',
  '# 隧道只处理 TCP，局域网发现（以后 LocalSend 的 IPv6 组播）会断。手册说关掉后节点有 IPv6 地址照样会用',
  'ipv6 = false',
  'prefer-ipv6 = false',
  'private-ip-answer = true',
  'dns-direct-fallback-proxy = true',
  '# 节点不支持 UDP 时拒绝 UDP 流量，而不是改走直连：直连的 QUIC（如 Google、YouTube）会被墙卡住，要等超时才退回 TCP；',
  '# 拒绝后浏览器马上改用 TCP（Mihomo 输出也拒绝走代理的 QUIC）',
  'udp-policy-not-supported-behaviour = REJECT',
];

function rules() {
  const rs = (svc) => ROCKET_SERVICES[svc].rules.map((url) => `RULE-SET,${url},${svc}`);
  return [
    '# 私有网络直连',
    `RULE-SET,${list('Lan')},DIRECT`,
    '# 广告拦截',
    ...rs('AdBlock'),
    '# 分流组。AI 排在 Google 前面：Google.list 有 DOMAIN-SUFFIX,google.com，排前面会先吃掉 Gemini.list 的',
    '# gemini.google.com、makersuite.google.com 等，Gemini 就走 Google 组（默认香港，Gemini 在香港不能用）',
    ...rs('AI'),
    ...rs('Google'),
    ...rs('Apple'),
    '# 国内直连：先按域名判断（China.list 是规则，China_Domain.list 是约 3700 个域名，blackmatrix7 建议两个一起用），',
    '# 不在表里的才走 GEOIP，要先在本地解析一次（以上规则集的 IP 规则都带 no-resolve，不会触发解析）',
    `RULE-SET,${list('China')},DIRECT`,
    `DOMAIN-SET,${list('China', 'China_Domain')},DIRECT`,
    'DOMAIN-SUFFIX,cn,DIRECT',
    'GEOIP,CN,DIRECT',
    `FINAL,${GROUP.FINAL}`,
  ];
}

/** 完整的 shadowrocket.conf 文本 */
export function renderShadowrocketConf() {
  return [
    '# Shadowrocket（小火箭）配置：对标 MyClash Mihomo 输出的分流组。由 scripts/build-standalone.mjs 从 src/renderers/shadowrocket/ 生成，不要直接修改',
    '# 用法见 README「iPhone：小火箭」：节点用 /sub/<TOKEN> 加为订阅，本配置只管分流，不含任何节点。',
    '# 规则集用 blackmatrix7/ios_rule_script 的 Shadowrocket .list（经 cdn.jsdmirror.com，国内可直连）；',
    '# 小火箭读不了 mihomo 的 .mrs，所以不能直接用 Mihomo 输出的规则集。',
    '# 规则集一行只能写一个网址、没有备用源，镜像挂了时那次更新会失败；换镜像只是换一个单点，所以没做多源。',
    `# 省电：测速间隔 ${INTERVAL} 秒（小火箭默认值；Mihomo 输出为 ${LATENCY_DEFAULTS.interval} 秒）。`,
    '',
    '[General]',
    ...GENERAL,
    '',
    '[Proxy Group]',
    ...proxyGroups(),
    '',
    '[Rule]',
    ...rules(),
    '',
  ].join('\n');
}
