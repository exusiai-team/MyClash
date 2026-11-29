// 生成物（覆写脚本与规则集）都写到输出目录 OUT_DIR（默认 rules-out/），由 GitHub Actions 推到 rules 分支，不进 main：
//   script.js            ← 从 AIsouler/MyClash 抓 Script/Script.js（精简版，管理页默认），套用本项目的改动
//   script-full.js       ← 同上，Script/mihomoScript.js（全量版）
//                           两个脚本的「NovelAI」分流组规则取自 bett-rules 的 category-ai-!cn.list
//   rules/sukka-reject.mrs ← Sukka 的 Reject Base 域名集（ruleset.skk.moe），用 mihomo 转成 mrs，
//                           换掉两个脚本「AdBlock」组原来的 category-ads
//   rules/sukka-reject-classical.txt ← Sukka non_ip 规则里 mrs 放不下的关键词、通配、IP 规则，同样给「AdBlock」组
// 需要 mihomo（PATH 里，或用 MIHOMO 环境变量指定路径）。
// 上游改版导致找不到要改的位置时直接报错，不会写出半成品。用法：node scripts/sync-scripts.mjs
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const OUT_DIR = resolve(process.env.OUT_DIR || 'rules-out');
const UPSTREAM = 'https://raw.githubusercontent.com/AIsouler/MyClash/main/Script/';
const TARGETS = [
  { from: 'Script.js', to: 'script.js' },
  { from: 'mihomoScript.js', to: 'script-full.js' },
];

// Sukka 的 Reject Base 域名集（广告、跟踪、小米反诈 / 云扫描等，每天重新生成）只发布文本，
// 转成 mrs 放在 rules 分支，经 CDN 下载，替换「AdBlock」组原来的 category-ads（默认 REJECT）。
// 清单原文有 3 MB、约 14 万个域名，只留转出来的 mrs
const SUKKA_REJECT_URL = 'https://ruleset.skk.moe/Clash/domainset/reject.txt';
const SUKKA_MIN_DOMAINS = 50000; // 少于这个数说明上游改版或抓到的不是清单
export const SUKKA_RULESET = 'rules/sukka-reject'; // 相对 rules 分支根目录
export const SUKKA_RULESET_URL = `https://cdn.jsdmirror.com/gh/exusiai-team/MyClash@rules/${SUKKA_RULESET}.mrs`;
// Reject Base 的另一半：域名集放不下的关键词、通配、IP 规则（non_ip/reject），
// 加上 PCDN 域名（non_ip/reject-no-drop，补上游 hosts 只屏蔽 B 站 PCDN 的不足）。
// 其中 DOMAIN / DOMAIN-SUFFIX 并进上面的 mrs，其余写成 classical 文本规则集（mrs 只支持纯域名与 IP 段）。
// 不取 non_ip/reject-drop：里面有极光、个推等推送 SDK，国内 App 会收不到通知
const SUKKA_NON_IP_URLS = [
  'https://ruleset.skk.moe/Clash/non_ip/reject.txt',
  'https://ruleset.skk.moe/Clash/non_ip/reject-no-drop.txt',
];
const SUKKA_MIN_NON_IP_RULES = 200;
export const SUKKA_CLASSICAL = 'rules/sukka-reject-classical';
export const SUKKA_CLASSICAL_URL = `https://cdn.jsdmirror.com/gh/exusiai-team/MyClash@rules/${SUKKA_CLASSICAL}.txt`;

// 通用测速网址（groupBaseOption）与自动选择组的测速间隔（urlTestBaseOption），对标 NIVA Network 订阅的「自动选择」组
export const BASE_TEST_URL = 'https://connectivitycheck.gstatic.com/generate_204';
export const BASE_TEST_INTERVAL = 300;

// 分流组的测速网址，基本取自 Bettbox 的服务检测（lib/common/media_unlock_checker.dart）。
// 不用 /cdn-cgi/trace 这类由 Cloudflare 边缘节点直接回应的地址：只测到「节点 → 就近 Cloudflare」，到不了服务源站；
// 改用不带凭据由源站回 4xx 的 API，测到源站的整条路径。mihomo 只对 generate_204 要求状态码，其余有回应就算通，
// 所以源站按地区回 403 也算通，测的是延迟与连通，不是解锁。
// 没列的分流组（FCM、Microsoft、Line、Emby 等）用通用测速网址 BASE_TEST_URL
export const TEST_URLS = {
  YouTube: 'https://www.youtube.com/premium',
  Google: 'https://www.google.com/generate_204',
  // Bettbox 用的 /cdn-cgi/trace 由 Cloudflare 边缘节点直接回应，只测到「节点 → 就近 Cloudflare」，
  // 到不了 Anthropic 源站，地区被封也照样 200；/v1/models 不带 key 由源站回 401，测的是 Claude Code 实际走的整条路径
  AI: 'https://api.anthropic.com/v1/models',
  GitHub: 'https://github.com/',
  Apple: 'https://gspe1-ssl.ls.apple.com/pep/gcc',
  // Bettbox 用的 http://91.108.56.100/ 不支持 keep-alive，unified-delay 的第二次请求常失败、延迟失准
  Telegram: 'https://api.telegram.org/',
  Steam: 'https://store.steampowered.com/',
  TikTok: 'https://perfops1.byteperf.com/500b-bench.jpg',
  Twitter: 'https://api.x.com/1.1/help/configuration.json', // 源站回 402
  Meta: 'https://graph.facebook.com/', // 源站回 400
  Netflix: 'https://www.netflix.com/title/81280792',
  Spotify: 'https://www.spotify.com/signup',
  PikPak: 'https://api-drive.mypikpak.com/drive/v1/about', // 源站回 401
  Crypto: 'https://api.coinbase.com/v2/time',
  PayPal: 'https://www.paypal.com/',
  Patreon: 'https://www.patreon.com/api/current_user', // 源站回 401
  EHentai: 'https://api.e-hentai.org/api.php',
};

// 地区组（连同「<地区>-自动选择」）的测速网址；没列的用通用测速网址 BASE_TEST_URL
export const REGION_TEST_URLS = {
  // 台湾节点主要拿来用 Claude，按 Claude 的连通性挑节点
  台湾: TEST_URLS.AI,
};

// 「直连」组的测速网址：要有 IPv4 和 IPv6 地址，「仅IPv6」才测得通；
// 通用测速网址 connectivitycheck.gstatic.com 在国内 DNS 只有 IPv4 地址，「仅IPv6」解析不到会一直超时
export const DIRECT_TEST_URL = 'https://wifi.vivo.com.cn/generate_204';

const HUGGINGFACE_PROVIDER = `      // HuggingFace 也在 category-ai-!cn 里，用单独的规则集抢先分到「默认代理」
      huggingface: {
        ...ruleProviderCommonDomain,
        url: \`\${ruleSetBaseUrl}geosite/huggingface.mrs\`,
        path: './ruleset/huggingface.mrs',
        'path-in-bundle': 'geo/geosite/huggingface.mrs',
      },
`;

function replaceOnce(source, search, replacement, what) {
  const i = source.indexOf(search);
  if (i === -1 || source.indexOf(search, i + search.length) !== -1) {
    throw new Error(`找不到唯一的「${what}」，上游脚本可能改版了`);
  }
  return source.slice(0, i) + replacement + source.slice(i + search.length);
}

export function patchScript(source, file) {
  let s = source;
  s = replaceOnce(
    s,
    ' * 友情推荐',
    ` * 本文件由 exusiai-team/MyClash 的 scripts/sync-scripts.mjs 从 ${file} 生成（MIT License, Copyright (c) 2026 AIsouler），改动：
 * - 通用测速网址改为 connectivitycheck.gstatic.com/generate_204，测速间隔改为 300 秒
 * - 分流策略组使用各自服务的测速网址（参考 Bettbox 的服务检测），不再全部共用 groupBaseOption.url
 * - HuggingFace 用 bett-rules 的 huggingface 规则集分出来，不走「AI」组，改走「默认代理」
 * - 「AI」组默认选「台湾」，没有台湾节点时选「美国」
 * - 「台湾」地区组与「台湾-自动选择」用 Claude 的测速网址
 * - 「AdBlock」组的广告规则集由 category-ads 换成 Sukka 的 Reject Base（ruleset.skk.moe，域名转成 mrs，含小米反诈 / 云扫描等域名；
 *   关键词、通配、IP 规则与 PCDN 域名另放一个 classical 规则集）
 * - 新增「IPv6」节点组：只收本机能用 IPv6 连上（server 是 IPv6 地址或域名有 IPv6 地址）的节点，
 *   组里的节点设 ip-version: ipv6（只用 IPv6 连）；并加进「默认代理」
 * - 「直连」组改用有 IPv6 地址的 vivo 测速网址，「仅IPv6」不再一直超时；默认选「IPv6优先」
 * - 日志级别改为 warning，不再逐条记录连接；本机 xray / sing-box 进程直连，不经节点再代理一次
 * - default-nameserver 与 proxy-server-nameserver 只用阿里、腾讯两个 DoH，测速时不再刷屏「operation was canceled」；去掉用不到的 doh.pub hosts
 * - 地区组默认选「<地区>-自动选择」，「默认代理」默认选全局「自动选择」
 * - 开启 sniffer，绕过系统 DNS（浏览器安全 DNS、直连 IP）的连接也能按域名分流
 * - 广告规则排在国内直连前面，国内厂商的广告、统计与小米反诈等域名才拦得到
 * - 自动选择组不选 HTTP / SOCKS5 节点（多是公开代理），也不选高倍率与「勿跑大流量」节点
 * - 分流组都加上「直连」选项（原版只有 Apple、Steam 等少数几个）
 * - AI 链式代理：MyClash Worker 选的节点与整组走链式的地区组（有实测标签时只取实测家宽）各复制一份，
 *   复制品经新增的「AI链式代理」组中转、放进「<地区>-链式」组，「AI」组默认选它们；原节点不动
 * - 「geolocation-!cn」之后加「cn」规则集直连，补上 geolocation-cn 缺的 B 站、腾讯、阿里、京东、字节等域名
 * - sniffer 按嗅探到的域名重新解析目标地址（HTTP 除外），不嗅探局域网与保留地址，跳过向日葵与小米设备
 * - TUN 开启端点无关 NAT；打开「屏蔽代理QUIC流量」；测速网址是 generate_204 的组要求回 204
 * - 按 MyClash Worker 挂上的 best-ip 实测标签修正地区组与家宽节点组（没有标签时照旧只看名称）
 * 友情推荐`,
    '文件开头注释',
  );

  // 只在 serviceConfigs 里给分流组加 testUrl
  const start = s.indexOf('const serviceConfigs = [');
  const end = s.indexOf('\n];', start);
  if (start === -1 || end === -1) throw new Error('找不到 serviceConfigs，上游脚本可能改版了');
  let block = s.slice(start, end);
  for (const [name, url] of Object.entries(TEST_URLS)) {
    const line = `\n    name: '${name}',\n`;
    if (block.includes(line)) block = replaceOnce(block, line, `${line}    testUrl: '${url}',\n`, `${name} 分流组`);
  }
  block = replaceOnce(block, "      ai: {\n", `${HUGGINGFACE_PROVIDER}      ai: {\n`, 'AI 规则集');
  block = useSukkaReject(block);
  block = replaceOnce(block, "'RULE-SET,ai,AI'", "'RULE-SET,huggingface,默认代理', 'RULE-SET,ai,AI'", 'AI 规则');
  block = replaceOnce(
    block,
    `    name: 'AI',\n    testUrl: '${TEST_URLS.AI}',\n    baseOption: selectBaseOption,\n    defaultSelected: '美国',\n`,
    `    name: 'AI',\n    testUrl: '${TEST_URLS.AI}',\n    baseOption: selectBaseOption,\n    defaultSelected: '台湾',\n    fallbackSelected: '美国',\n`,
    'AI 默认选择',
  );
  s = s.slice(0, start) + block + s.slice(end);
  // 默认选的组不存在（订阅里没有台湾节点）时改选 fallbackSelected（美国），都没有才由客户端退回第一项
  s = replaceOnce(
    s,
    '    const selected = groupProxies.includes(svc.defaultSelected) ? svc.defaultSelected : undefined;\n',
    '    // 默认选的组不存在时改选 fallbackSelected（AI：没有台湾节点就选美国）\n' +
      '    const selected = [svc.defaultSelected, svc.fallbackSelected].find((name) => name !== undefined && groupProxies.includes(name));\n',
    '分流组默认选择代码',
  );
  s = setBaseTestOption(s);
  s = addRegionTestUrls(s);
  s = addIpv6Group(s);
  s = addDirectTestUrl(s);
  s = reduceMemory(s);
  s = useDohBootstrap(s);
  s = defaultToAuto(s);
  s = addSniffer(s);
  s = adBlockAfterPrivate(s);
  s = excludeFromAutoGroups(s);
  s = directForAllServices(s);
  s = addAiChain(s);
  s = addCnDirect(s);
  s = addEndpointIndependentNat(s);
  s = blockProxyQuic(s);
  s = addExpected204(s);
  s = addBestIp(s);

  return replaceOnce(
    s,
    '      ...(svc.icon && { icon: svc.icon }),\n      proxies: groupProxies,\n',
    '      ...(svc.icon && { icon: svc.icon }),\n      proxies: groupProxies,\n      // 分流组用各自服务的测速网址\n      ...(svc.testUrl && { url: svc.testUrl }),\n',
    '分流组生成代码',
  );
}

// 「AdBlock」组的 category-ads 换成 Sukka 的 mrs 规则集
const CATEGORY_ADS_PROVIDER =
  "      'category-ads': {\n" +
  "        ...ruleProviderCommonDomain,\n" +
  "        url: `${ruleSetBaseUrl}geosite/category-ads.mrs`,\n" +
  "        path: './ruleset/category-ads.mrs',\n" +
  "        'path-in-bundle': 'geo/geosite/category-ads.mrs',\n" +
  "      },\n";

export function useSukkaReject(source) {
  const provider = `      // Sukka 的 Reject Base（广告、跟踪、小米反诈 / 云扫描等），由本仓库转成 mrs
      'sukka-reject': {
        ...ruleProviderCommonDomain,
        url: '${SUKKA_RULESET_URL}',
        path: './ruleset/sukka-reject.mrs',
      },
      // 同上，mrs 放不下的关键词、通配、IP 规则与 PCDN 域名
      'sukka-reject-classical': {
        type: 'http',
        format: 'text',
        behavior: 'classical',
        interval: 86400,
        url: '${SUKKA_CLASSICAL_URL}',
        path: './ruleset/sukka-reject-classical.txt',
      },
`;
  const s = replaceOnce(source, CATEGORY_ADS_PROVIDER, provider, 'AdBlock 规则集');
  // classical 规则集里有 IP 规则，加 no-resolve：这条排在国内直连前面，不然每个域名连接走到这里都要先解析
  return replaceOnce(
    s,
    "rules: ['RULE-SET,category-ads,AdBlock'],",
    "rules: ['RULE-SET,sukka-reject,AdBlock', 'RULE-SET,sukka-reject-classical,AdBlock,no-resolve'],",
    'AdBlock 规则',
  );
}

// groupBaseOption 改用 BASE_TEST_URL，urlTestBaseOption 改用 BASE_TEST_INTERVAL（上游只给自动选择组定时测速）
export function setBaseTestOption(source) {
  const patchBlock = (s, name, re, value) => {
    const start = s.indexOf(`const ${name} = {`);
    const end = s.indexOf('\n};', start);
    if (start === -1 || end === -1) throw new Error(`找不到 ${name}，上游脚本可能改版了`);
    const block = s.slice(start, end).replace(re, value);
    if (!block.includes(value)) throw new Error(`找不到 ${name} 的 ${value.trim().split(':')[0]}，上游脚本可能改版了`);
    return s.slice(0, start) + block + s.slice(end);
  };
  const s = patchBlock(source, 'groupBaseOption', /\n  url: '[^']*',\n/, `\n  url: '${BASE_TEST_URL}',\n`);
  return patchBlock(s, 'urlTestBaseOption', /\n  interval: \d+,\n/, `\n  interval: ${BASE_TEST_INTERVAL},\n`);
}

// 地区组按 REGION_TEST_URLS 改用各自的测速网址，手动选择组与自动选择组都改
export function addRegionTestUrls(source) {
  const call = 'createRegionGroup(r.name, r.icon, regionGroups[r.name])';
  return replaceOnce(
    source,
    `.flatMap((r) => ${call});`,
    `.flatMap((r) => {
      // 部分地区组用各自的测速网址
      const testUrl = { ${Object.entries(REGION_TEST_URLS).map(([name, url]) => `${name}: '${url}'`).join(', ')} }[r.name];
      return ${call}.map((g) => (testUrl ? { ...g, url: testUrl } : g));
    });`,
    '地区组生成代码',
  );
}

// 「IPv6」节点组放在地区组之后、「其他节点」之前，跟地区组一样是 select 组，
// 所以会自动出现在「默认代理」、各分流组与「漏网之鱼」里。只看入口：收本机能用 IPv6 连上的节点，
// 即 server 本身是 IPv6 地址，或 MyClash Worker 查到 server 的域名有 IPv6 地址（proxy['myclash-ipv6-entry']，见 src/bestip.js）。
// 节点出不出得了 IPv6（落地有没有 IPv6）不管，所以不把目标是 IPv6 地址的连接分到这个组
// 组里的节点设 ip-version: ipv6（本机只用 IPv6 连节点，连不上就测速失败，不退回 IPv4）：节点名称要唯一、不改名就复制不了，
// 所以直接设在节点上，它们在其他组里也只用 IPv6 连。所以只收各地区都拿得到 IPv6 地址的节点（见 src/bestip.js 的 ipv6Hosts）
export const BESTIP_KEY = '_bestip';
export const IPV6_ENTRY_KEY = 'myclash-ipv6-entry';
export const IPV6_GROUP_NAME = 'IPv6';
export const IPV6_GROUP_IP_VERSION = 'ipv6';
const IPV6_GROUP = `  // IPv6 节点：本机能用 IPv6 连上（server 是 IPv6 地址，或 MyClash Worker 查到域名有 IPv6 地址）；落地有没有 IPv6 不管
  const ipv6Proxies = [...filteredProxies, ...customProxies]
    .filter((proxy) => String(proxy.server ?? '').includes(':') || proxy['${IPV6_ENTRY_KEY}'] === true)
    .map((proxy) => proxy.name);
  // 上游没有 IPv6 图标，Global.svg 已给 GLOBAL 组用，改用本仓库仿上游风格画的 public/icons/IPv6.svg
  if (ipv6Proxies.length > 0) {
    generatedRegionGroups.push(
      ...createRegionGroup('${IPV6_GROUP_NAME}', 'https://cdn.jsdmirror.com/gh/exusiai-team/MyClash@main/public/icons/IPv6.svg', ipv6Proxies),
    );
  }

`;

const IPV6_VERSION = `  // 「${IPV6_GROUP_NAME}」组里的节点本机只用 IPv6 连（连不上就测速失败，不退回 IPv4）；改成 'ipv6-prefer' 就是 IPv6 优先
  const ipv6GroupIpVersion = '${IPV6_GROUP_IP_VERSION}';
  const ipv6GroupNodes = new Set(generatedRegionGroups.find((g) => g.name === '${IPV6_GROUP_NAME}')?.proxies ?? []);
  newConfig['proxies'] = newConfig['proxies'].map((p) =>
    ipv6GroupNodes.has(p.name) ? { ...p, 'ip-version': ipv6GroupIpVersion } : p,
  );

`;

export function addIpv6Group(source) {
  const anchor = "  if (otherProxies.length > 0) {\n    generatedRegionGroups.push(...createRegionGroup('其他节点'";
  const s = replaceOnce(source, anchor, IPV6_GROUP + anchor, '其他节点组生成代码');
  const proxies = "  newConfig['proxies'] = [...mappedProxies, ...customProxies, ...directProxies];\n";
  return replaceOnce(s, proxies, proxies + IPV6_VERSION, '节点组装代码');
}

// 「直连」组（极简模式与完整模式各一处）改用 DIRECT_TEST_URL，
// 并把「IPv6优先」排到最前（select 组默认选第一个，原版默认「双栈」）
export function addDirectTestUrl(source) {
  const re = /\n( +)name: '直连',\n\1proxies: \[\.\.\.directProxies\.map\(\(p\) => p\.name\)\],\n/g;
  const count = (source.match(re) || []).length;
  if (count !== 2) throw new Error(`「直连」组应有 2 处，找到 ${count} 处，上游脚本可能改版了`);
  const ipv6First =
    "[...directProxies.filter((p) => p['ip-version'] === 'ipv6-prefer'), ...directProxies.filter((p) => p['ip-version'] !== 'ipv6-prefer')]";
  return source.replace(
    re,
    (m, indent) => `\n${indent}name: '直连',\n${indent}proxies: ${ipv6First}.map((p) => p.name),\n${indent}url: '${DIRECT_TEST_URL}',\n`,
  );
}

// 减少 mihomo 内存与日志量：
// - info 级别会把每条连接写进日志（一晚数 MB），改成 warning 只留警告与错误
// - 本机的 xray / sing-box（如 v2rayN 的核心）自己会连节点，经 TUN 进来后直连即可，
//   不再经节点代理一次，避免连接数翻倍与无谓的拨号失败；放在最前面才不会先被其他规则抢走
const LOCAL_PROXY_CORE_RULES = `  // 本机其他代理核心（如 v2rayN 的 xray / sing-box）自己会连节点，直连即可，不再经节点代理一次
  'PROCESS-NAME,xray.exe,直连',
  'PROCESS-NAME,sing-box.exe,直连',
  'PROCESS-NAME,xray,直连',
  'PROCESS-NAME,sing-box,直连',

`;

export function reduceMemory(source) {
  let s = replaceOnce(source, "  newConfig['log-level'] = 'info';\n", "  newConfig['log-level'] = 'warning';\n", '日志级别');
  return replaceOnce(s, 'const prefixRules = [\n', `const prefixRules = [\n${LOCAL_PROXY_CORE_RULES}`, '前置规则');
}

// 上游 default-nameserver / proxy-server-nameserver 是「114 明文 UDP + DoT + DoH」三个一起竞速：
// 114 几乎总是先回，DoT 每次查询都新建连接、DoH 也来不及连上就被取消，
// 带 #DIRECT 的拨号经过 mihomo 的连接处理，每次取消都记一条 warning，测速时节点域名集中解析就成簇刷屏。
// 改成两个 DoH（连接可复用，连上后不再拨号）：本机实测同样 120 次查询，warning 由 18 条降到 0，中位延迟 48ms → 18ms
const DOH_BOOTSTRAP_DNS = "['https://223.5.5.5/dns-query#DIRECT', 'https://1.12.12.12/dns-query#DIRECT']";

export function useDohBootstrap(source) {
  let s = source.replace(/^const defaultDNS = \[[^\n]*\];$/m, `const defaultDNS = ${DOH_BOOTSTRAP_DNS};`);
  s = s.replace(/^const proxyServerDNS = \[[^\n]*\];$/m, `const proxyServerDNS = ${DOH_BOOTSTRAP_DNS};`);
  if ((s.match(new RegExp(`= ${DOH_BOOTSTRAP_DNS.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')};`, 'g')) || []).length !== 2) {
    throw new Error('找不到 defaultDNS 或 proxyServerDNS，上游脚本可能改版了');
  }
  // 上游的 hosts 给原本 proxyServerDNS 用的 doh.pub 写死了 IP；换成 IP 直连的 DoH 后用不到了
  return replaceOnce(s, "    'doh.pub': ['1.12.12.12', '120.53.53.53'],\n", '', 'doh.pub hosts');
}

// select 组默认选第一个节点，所以把自动选择排到最前：
// - 地区组（含 IPv6、其他节点）默认选「<地区>-自动选择」
// - 「默认代理」默认选全局的「自动选择」
export function defaultToAuto(source) {
  let s = replaceOnce(source, 'proxies: [...proxies, urlTestName],', 'proxies: [urlTestName, ...proxies],', '地区组节点顺序');
  s = replaceOnce(
    s,
    "proxies: [...allProxiesNames, ...(autoSelectGroupEnabled ? ['自动选择'] : [])],",
    "proxies: [...(autoSelectGroupEnabled ? ['自动选择'] : []), ...allProxiesNames],",
    '极简模式默认代理节点顺序',
  );
  return replaceOnce(
    s,
    'proxies: [...groupNamesOfSelect, ...baseGroupNames, ...customGroupNames],',
    "proxies: [...baseGroupNames.filter((n) => n === '自动选择'), ...groupNamesOfSelect, ...baseGroupNames.filter((n) => n !== '自动选择'), ...customGroupNames],",
    '默认代理节点顺序',
  );
}

// 上游没有 sniffer（mihomo 默认关闭）：fake-ip 只还原走系统 DNS 的连接，
// 浏览器的安全 DNS、自带 DoH 的 App、直接连 IP 的流量进来只有 IP，域名规则全部失效。
// 目标地址换成嗅探到的域名（override-destination: true），由 mihomo 按规则重新解析：浏览器的安全 DNS 经代理查询，
// B 站等国内站拿到的是海外 CDN 的 IP（如 B 站香港 103.151.151.x、新加坡 38.60.x），不换的话命中 cn 规则后
// 从国内直连海外 IP，实测首页 DOMContentLoaded 0.6 s → 60 s；换了以后直连用 direct-nameserver 解析到国内 CDN
const SNIFFER = `  newConfig['sniffer'] = {
    enable: true,
    'force-dns-mapping': true,
    'parse-pure-ip': true,
    'override-destination': true,
    sniff: {
      // HTTP 的 Host 头常是假的或内网名（IoT、80 端口的局域网服务），只拿来匹配规则，不改目标地址
      HTTP: { ports: [80, '8080-8880'], 'override-destination': false },
      TLS: { ports: [443, 8443] },
      QUIC: { ports: [443, 8443] },
    },
    // 向日葵（oray）与小米设备（dlg.io.mi.com）的 SNI 与实际服务器不符，改目标地址会连不上
    'skip-domain': ['Mijia Cloud', '+.push.apple.com', 'dlg.io.mi.com', '+.oray.com'],
    // 局域网与保留地址不嗅探：用 IP 连 NAS、路由器时 SNI 常是公网域名（如 xxx.synology.me），
    // 改目标地址会解析到公网 IP 绕出去。fake-ip 段 198.18.0.0/15 不在里面
    'skip-dst-address': [
      '10.0.0.0/8',
      '100.64.0.0/10',
      '127.0.0.0/8',
      '169.254.0.0/16',
      '172.16.0.0/12',
      '192.168.0.0/16',
      '224.0.0.0/4',
      'fc00::/7',
      'fe80::/10',
      'ff00::/8',
    ],
  };

`;

export function addSniffer(source) {
  return replaceOnce(source, "  newConfig['tun'] = {\n", `${SNIFFER}  newConfig['tun'] = {\n`, 'tun 设置');
}

// TUN 的 UDP 用端点无关 NAT（Full Cone）：游戏、P2P、语音的 NAT 类型更好，mihomo 文档说只有轻微的性能代价
export function addEndpointIndependentNat(source) {
  return replaceOnce(
    source,
    "    'auto-detect-interface': true,\n",
    "    'auto-detect-interface': true,\n    'endpoint-independent-nat': true,\n",
    'tun auto-detect-interface',
  );
}

// 打开上游的「屏蔽代理QUIC流量」：非国内目标的 UDP 443 直接拒绝，浏览器马上退回 TCP。
// 节点多是 Trojan / VLESS / AnyTLS，UDP 经 TCP 隧道转发，QUIC 常握手失败，Chrome 要白白试一次才回落；
// 用 Helium 实测（新加坡 Trojan 节点，每轮全新配置，各 3 轮）：允许 QUIC 时 h3 一次都没连上，
// Google 首字节 572–1294 ms → 586–621 ms，YouTube 首页 DOMContentLoaded 平均 2.01 s → 1.77 s。
// 国内目标（cn、cn_ip）不受影响，它们在前面的国内直连规则就已命中
export function blockProxyQuic(source) {
  return replaceOnce(source, '  屏蔽代理QUIC流量: false,', '  屏蔽代理QUIC流量: true,', '屏蔽代理QUIC流量开关');
}

// 测速网址是 generate_204 的组要求回 204：不设时任何状态码都算通，运营商劫持或公共 Wi-Fi 认证页回 200，
// 坏节点也会被当成可用。其他测速网址（Anthropic 回 401、YouTube 回 200 等）不设
const EXPECTED_204 = `  // 测速网址是 generate_204 的组要求回 204，劫持页、认证页回的 200 不算通
  for (const group of newConfig['proxy-groups']) {
    if (/\\/generate_204$/.test(group.url ?? '')) group['expected-status'] = 204;
  }

`;

export function addExpected204(source) {
  const anchor = "  newConfig['rule-providers'] = finalRuleProviders;\n";
  return replaceOnce(source, anchor, EXPECTED_204 + anchor, 'rule-providers 赋值');
}

// 上游把 AdBlock 的规则（priorityRules）排在最前面，连本机代理核心直连与「私有网络直连」都在它后面；
// 改排到「私有网络直连」之后、国内直连之前：国内厂商的广告域名仍不会先被 geolocation-cn 直连
const RULES_START = "  newConfig['rules'] = [\n    ...priorityRules,\n    ...prefixRules,\n";
const AD_BLOCK_AFTER_PRIVATE = `  // 广告规则排在「私有网络直连」之后、国内直连之前
  const afterPrivate = prefixRules.indexOf('RULE-SET,private_ip,DIRECT,no-resolve') + 1;
  newConfig['rules'] = [
    ...prefixRules.slice(0, afterPrivate),
    ...priorityRules,
    ...prefixRules.slice(afterPrivate),
`;

export function adBlockAfterPrivate(source) {
  replaceOnce(source, "  // 私有网络直连\n  'RULE-SET,private,DIRECT',\n  'RULE-SET,private_ip,DIRECT,no-resolve',\n", '', '私有网络直连规则');
  return replaceOnce(source, RULES_START, AD_BLOCK_AFTER_PRIVATE, '规则组装代码');
}

// 自动选择组（url-test）只看延迟：
// - 机场混进来的 HTTP / SOCKS5 节点多是公开代理，被选中就把流量交给陌生人
// - 高倍率与「勿跑大流量」节点被长期选中会很快耗光流量；倍率判断沿用上游「高倍率节点」组的正则。
//   「高倍率节点-自动选择」不排除倍率，不然整组都被排掉
// 排除后一个节点都不剩的组不加，免得组变空被 empty-fallback 设成 REJECT
const AUTO_GROUP_EXCLUDE = `
  // 自动选择组不选 HTTP / SOCKS5 节点（多是公开代理），也不选高倍率与「勿跑大流量」节点；排除后没有节点的组不加
  const proxyTypes = new Map(newConfig['proxies'].map((p) => [p.name, String(p.type).toLowerCase()]));
  const highRateRegex = rateRegionDefinitions.find((r) => r.name === highRateRegionName).regex;
  const autoExcludeRegex = new RegExp(\`\${highRateRegex.source}|勿跑大流量\`, 'i');
  for (const group of newConfig['proxy-groups']) {
    if (group.type !== 'url-test') continue;
    const proxies = group.proxies.filter((name) => !['http', 'socks5'].includes(proxyTypes.get(name)));
    if (proxies.length === 0) continue;
    group['exclude-type'] = 'DIRECT|Http|Socks5';
    if (group.name === \`\${highRateRegionName}-自动选择\`) continue;
    if (proxies.some((name) => !autoExcludeRegex.test(name))) group['exclude-filter'] = \`(?i)\${autoExcludeRegex.source}\`;
  }
`;

export function excludeFromAutoGroups(source) {
  replaceOnce(source, "const highRateRegionName = '高倍率节点';\n", '', '高倍率节点组名称');
  replaceOnce(source, '  {\n    name: highRateRegionName,\n    regex:', '', '高倍率节点正则');
  return replaceOnce(source, '    ...generatedRegionGroups,\n  ];\n', `    ...generatedRegionGroups,\n  ];\n${AUTO_GROUP_EXCLUDE}`, '策略组组装代码');
}

// 上游只给标了 direct 的分流组（Apple、Steam 等）加「直连」，其余分流组都补上，想直连时不用改规则；
// AdBlock（REJECT / PASS）与手动选择、自动选择不走这段，不受影响
export function directForAllServices(source) {
  return replaceOnce(source, "...(svc.direct ? ['直连'] : [])", "'直连'", '分流组的「直连」选项');
}

// AI 链式代理：把要走链式的节点各复制一份（名称前加「🔗 」），复制品挂上 dialer-proxy 经「AI链式代理」组中转，原节点不动。
// mihomo 的 dialer-proxy 设在节点上、不能设在分组上：直接改原节点的话，从哪个组选到它都得经中转，
// 只能把它从其他组拿掉（不然那些组当中转时会绕回自己，mihomo 运行时不查这种循环，内核直接栈溢出崩溃）。
// 复制一份就没有这些问题：原节点照常留在台湾、家宽节点、自动选择等所有组，复制品只在下面新增的组与「AI」组里，
// 「AI链式代理」组的选项里没有复制品，结构上就不会绕回。
// - MyClash Worker 单独勾的节点带着 config 里不会带出去的标记 proxy['myclash-ai-chain']；
//   config['myclash-ai-chain-groups'] 列出整组走链式的地区组（如「台湾」）
// - 整组走链式时，有 best-ip 实测标签的节点只复制实测是家宽（住宅 / 移动网络）的，机房不复制；没有标签的照样复制；
//   一个都不剩就整组复制。每个整组生成「<地区>-链式」组（附自动选择组，测速网址同「AI」组）
// - 「AI」组最前面依次是「<地区>-链式」组与单独勾的节点的复制品，默认选第一个
// - 「AI链式代理」组决定从哪里连到复制品，默认选香港（客户端里改选后会记住），选「直连」就是不中转；选项同「AI」组原本的选项
export const AI_CHAIN_KEY = 'myclash-ai-chain';
export const AI_CHAIN_GROUPS_KEY = 'myclash-ai-chain-groups';
export const AI_CHAIN_GROUP = 'AI链式代理';
export const AI_CHAIN_RELAY = '香港';
export const AI_CHAIN_PREFIX = '🔗 ';
export const AI_CHAIN_SUFFIX = '-链式';
const AI_CHAIN_READ = `  // MyClash Worker 传进来的 AI 链式代理：整组走链式的地区组
  const aiChainGroups = config['${AI_CHAIN_GROUPS_KEY}'] ?? [];

`;
const AI_CHAIN = `  // AI 链式代理：单独勾的节点与整组走链式的地区组里的节点各复制一份，复制品挂上中转「${AI_CHAIN_GROUP}」，原节点不动
  const aiGroup = newConfig['proxy-groups'].find((g) => g.name === 'AI');
  const pickedNodes = newConfig['proxies'].filter((p) => p['${AI_CHAIN_KEY}']).map((p) => p.name);
  newConfig['proxies'] = newConfig['proxies'].map(({ ['${AI_CHAIN_KEY}']: _, ...p }) => p);
  const groups = newConfig['proxy-groups'];
  const groupByName = new Map(groups.map((g) => [g.name, g]));
  const proxyByName = new Map(newConfig['proxies'].map((p) => [p.name, p]));
  // 组里（含子组）的所有节点
  const nodesOf = (name, seen = new Set()) => {
    if (seen.has(name)) return [];
    seen.add(name);
    const g = groupByName.get(name);
    return g ? g.proxies.flatMap((n) => nodesOf(n, seen)) : [name];
  };
  // 整组：有 best-ip 实测标签的只留实测家宽，一个都不剩就整组
  const chainSets = aiChainGroups
    .filter((region) => groupByName.has(region))
    .map((region) => {
      const nodes = [...new Set(nodesOf(region))].filter((n) => proxyByName.has(n));
      const home = nodes.filter((n) => {
        const tag = proxyByName.get(n)['${BESTIP_KEY}'];
        return !tag || isBestIpHome(tag);
      });
      return { region, nodes: home.length ? home : nodes };
    })
    .filter((c) => c.nodes.length);
  const picked = pickedNodes.filter((n) => proxyByName.has(n));
  const chained = [...new Set([...picked, ...chainSets.flatMap((c) => c.nodes)])];
  if (chained.length && aiGroup) {
    const copyName = (name) => \`${AI_CHAIN_PREFIX}\${name}\`;
    const copies = new Map(chained.map((n) => [copyName(n), { ...proxyByName.get(n), name: copyName(n), 'dialer-proxy': '${AI_CHAIN_GROUP}' }]));
    newConfig['proxies'].push(...copies.values());
    const relayProxies = aiGroup.proxies.filter((name) => name !== '直连').concat('直连');
    const relayGroup = {
      ...selectBaseOption,
      name: '${AI_CHAIN_GROUP}',
      icon: \`\${iconBaseUrl}Bypass.svg\`,
      proxies: relayProxies,
      ...(aiGroup.url && { url: aiGroup.url }),
      ...(relayProxies.includes('${AI_CHAIN_RELAY}') && { 'default-selected': '${AI_CHAIN_RELAY}' }),
    };
    // 「<地区>-链式」组跟地区组一样附自动选择组；自动选择组照样不选 HTTP / SOCKS5、高倍率与「勿跑大流量」节点
    const chainGroupNames = chainSets.map((c) => \`\${c.region}${AI_CHAIN_SUFFIX}\`);
    const chainGroups = chainSets.flatMap((c, i) =>
      createRegionGroup(chainGroupNames[i], groupByName.get(c.region).icon, c.nodes.map(copyName)).map((g) => {
        if (aiGroup.url) g.url = aiGroup.url;
        if (g.type !== 'url-test') return g;
        const usable = g.proxies.filter((n) => !['http', 'socks5'].includes(String(copies.get(n).type).toLowerCase()));
        if (usable.length === 0) return g;
        g['exclude-type'] = 'DIRECT|Http|Socks5';
        if (usable.some((n) => !autoExcludeRegex.test(n))) g['exclude-filter'] = \`(?i)\${autoExcludeRegex.source}\`;
        return g;
      }),
    );
    groups.splice(groups.indexOf(aiGroup) + 1, 0, relayGroup, ...chainGroups);
    const pickedCopies = picked.map(copyName);
    aiGroup.proxies = [...chainGroupNames, ...pickedCopies, ...aiGroup.proxies];
    aiGroup['default-selected'] = chainGroupNames[0] ?? pickedCopies[0];
    const globalProxies = groups.find((g) => g.name === 'GLOBAL')?.proxies;
    if (globalProxies?.includes('AI')) globalProxies.splice(globalProxies.indexOf('AI') + 1, 0, '${AI_CHAIN_GROUP}', ...chainGroupNames);
  }

`;

export function addAiChain(source) {
  const start = "  const newConfig = {};\n\n  const filteredProxies = filterAndNormalizeProxies(config);\n";
  const s = replaceOnce(source, start, AI_CHAIN_READ + start, 'main 开头');
  const anchor = "  newConfig['rule-providers'] = finalRuleProviders;\n";
  return replaceOnce(s, anchor, AI_CHAIN + anchor, '规则集组装代码');
}

// bett-rules 的 geolocation-cn 缺了 v2fly 用 `include:xxx @-!cn` 引入的整份子列表（B 站、腾讯、阿里、京东、字节等 34 家）：
// 上游转换工具 Loyalsoldier/domain-list-custom 把「排除 !cn 属性」当成「要求带 !cn 属性」，一条都匹配不上，整份丢掉
// （MetaCubeX/meta-rules-dat#180、Loyalsoldier/domain-list-custom#135）。这些域名平时靠 cn_ip 兜底直连，
// 浏览器安全 DNS 解析到海外 CDN（如 B 站的 ov-gotcha 节点）时就落到「漏网之鱼」走代理。
// cn 规则集（tld-cn + geolocation-cn）里有这些域名，加在「geolocation-!cn」之后：分流组与国外域名先匹配，只接住剩下的国内域名
export function addCnDirect(source) {
  return replaceOnce(
    source,
    "    'RULE-SET,geolocation-!cn,默认代理',\n",
    "    'RULE-SET,geolocation-!cn,默认代理',\n    // geolocation-cn 缺了 B 站、腾讯、阿里等域名（上游转换丢了 @-!cn 的子列表），用 cn 规则集补上\n    'RULE-SET,cn,直连',\n",
    'geolocation-!cn 规则',
  );
}

// best-ip 实测标签：MyClash Worker 把每天扫描的结果挂在 proxy['_bestip']（src/bestip.js），按它细化分组，节点名称不改；
// 没有标签的节点（客户端自己套脚本、还没扫过、没测到落地 IP）照旧只看名称：
// - 地区组：实测落地国家与名称推断的地区不同时以实测为准；落在五个地区以外的归到「其他节点」
// - 家宽节点组：名称命中 ∪ 实测为住宅（residential）或移动网络（mobile）；名称写了家宽但实测是机房（hosting）的拿掉
// - AI 链式代理整组走链式时，只复制实测是家宽的节点（isBestIpHome，见 addAiChain）
// 三个开关都放在脚本开头的常量里，关掉就退回原本只看名称的做法
const BESTIP_REGIONS = `// best-ip 实测标签（MyClash Worker 挂在 proxy['${BESTIP_KEY}'] 上，见 exusiai-team/MyClash 的 src/bestip.js）
const bestIpOptions = {
  按实测修正地区: true, // 实测落地国家与名称推断的地区不同时以实测为准
  移动网络算家宽: true, // usage_type = mobile 也放进家宽节点组
  剔除机房假家宽: true, // 名称写了家宽、实测是机房（hosting）的节点不放进家宽节点组
};
const bestIpCountryRegions = { HK: '香港', JP: '日本', US: '美国', SG: '新加坡', TW: '台湾' };

/**
 * 实测是家宽：住宅，或开了「移动网络算家宽」时的移动网络
 */
function isBestIpHome(tag) {
  return tag.usage_type === 'residential' || (bestIpOptions.移动网络算家宽 && tag.usage_type === 'mobile');
}

/**
 * 按 best-ip 实测标签调整名称匹配到的地区组与家宽节点组；没有标签就原样返回
 */
function bestIpRegions(proxy, regions) {
  const tag = proxy['${BESTIP_KEY}'];
  if (!tag) return regions;
  let result = regions;
  if (bestIpOptions.按实测修正地区 && tag.country_code) {
    const measured = regionDefinitions.find((r) => r.name === bestIpCountryRegions[tag.country_code]);
    result = [...(measured ? [measured] : []), ...result.filter((r) => !regionDefinitions.includes(r))];
  }
  if (isBestIpHome(tag)) {
    result = [...result.filter((r) => !homeRegionDefinitions.includes(r)), ...homeRegionDefinitions];
  } else if (bestIpOptions.剔除机房假家宽 && tag.usage_type === 'hosting') {
    result = result.filter((r) => !homeRegionDefinitions.includes(r));
  }
  return result;
}

`;
const BESTIP_STRIP = `  // best-ip 实测标签只用来分组，不带进输出的配置
  newConfig['proxies'] = newConfig['proxies'].map(({ ['${BESTIP_KEY}']: _, ['${IPV6_ENTRY_KEY}']: __, ...p }) => p);

`;

export function addBestIp(source) {
  let s = replaceOnce(source, '// ---构建地区组和倍率组---\n', `// ---构建地区组和倍率组---\n\n${BESTIP_REGIONS}`, '地区组段落');
  s = replaceOnce(
    s,
    '    const matchedRegions = getMatchedRegions(proxy.name);\n',
    '    // 有 best-ip 实测标签时按实测调整地区组与家宽节点组\n    const matchedRegions = bestIpRegions(proxy, getMatchedRegions(proxy.name));\n',
    '地区组归类代码',
  );
  const anchor = "  newConfig['rule-providers'] = finalRuleProviders;\n";
  return replaceOnce(s, anchor, BESTIP_STRIP + anchor, 'rule-providers 赋值');
}

// 「NovelAI」分流组：bett-rules 没有单独的 novelai 规则集，NovelAI 只在「AI」组用的 category-ai-!cn 里（+.novelai.net）。
// 同步时从同一个地址（上游的 ruleSetBaseUrl）取 category-ai-!cn.list，挑出 NovelAI 的域名写成规则，
// 跟着上游规则增减；分流组放在「AI」前面，规则才会抢在 category-ai-!cn 之前
export const NOVELAI_GROUP = 'NovelAI';
// NovelAI 的生图 API（POST），GET 由源站回 405，测的就是生图实际走的整条路径
export const NOVELAI_TEST_URL = 'https://image.novelai.net/ai/generate-image';
const NOVELAI_LIST = 'geosite/category-ai-!cn.list';

export function ruleSetBaseUrlOf(source) {
  const found = source.match(/^const ruleSetBaseUrl = '([^']+)';$/m);
  if (!found) throw new Error('找不到 ruleSetBaseUrl，上游脚本可能改版了');
  return found[1];
}

// 域名集写法（+.example.com / example.com）转成 NovelAI 组的规则
export function novelAiRules(list) {
  const rules = contentLines(list)
    .filter((line) => /(^|[.+])novelai\./i.test(line))
    .map((line) => (line.startsWith('+.') ? `DOMAIN-SUFFIX,${line.slice(2)},${NOVELAI_GROUP}` : `DOMAIN,${line},${NOVELAI_GROUP}`));
  if (!rules.length) throw new Error(`${NOVELAI_LIST} 里找不到 NovelAI 的域名，上游规则可能改版了`);
  return rules;
}

export function addNovelAiGroup(source, rules) {
  const group = `  {
    name: '${NOVELAI_GROUP}',
    testUrl: '${NOVELAI_TEST_URL}',
    baseOption: selectBaseOption,
    // 规则取自 bett-rules 的 ${NOVELAI_LIST}（没有单独的 novelai 规则集），排在「AI」前面才抢得到
    icon: 'https://cdn.jsdmirror.com/gh/exusiai-team/MyClash@main/public/icons/NovelAI.svg',
    rules: [${rules.map((r) => `'${r}'`).join(', ')}],
  },
`;
  let s = replaceOnce(source, "  {\n    name: 'AI',\n", `${group}  {\n    name: 'AI',\n`, 'AI 分流组');
  s = replaceOnce(s, '\n  AI: true,', `\n  ${NOVELAI_GROUP}: true, // NovelAI 小说与绘图\n  AI: true,`, 'AI 开关');
  return replaceOnce(
    s,
    ' * 友情推荐',
    ' * - 新增「NovelAI」分流组（域名取自 bett-rules 的 category-ai-!cn），排在「AI」前面\n * 友情推荐',
    '文件开头注释',
  );
}

// 精简版从全量版搬来「Apple」分流组（连同开关），放在「Telegram」之前，跟全量版顺序一致；
// 搬的是套用过改动的全量版，所以测速网址也一起带过来
export function addAppleGroup(lite, full) {
  const start = full.indexOf("  {\n    name: 'Apple',\n");
  const end = full.indexOf('\n  },\n', start);
  if (start === -1 || end === -1) throw new Error('全量版找不到「Apple」分流组，上游脚本可能改版了');
  const group = full.slice(start, end + '\n  },\n'.length);
  const option = full.match(/\n {2}Apple: true,[^\n]*\n/);
  if (!option) throw new Error('全量版找不到「Apple」开关，上游脚本可能改版了');

  let s = replaceOnce(lite, "  {\n    name: 'Telegram',\n", `${group}  {\n    name: 'Telegram',\n`, 'Telegram 分流组');
  s = replaceOnce(s, '\n  Telegram: true,', `${option[0].slice(0, -1)}\n  Telegram: true,`, 'Telegram 开关');
  return replaceOnce(s, ' * 友情推荐', ' * - 从全量版搬来「Apple」分流组\n * 友情推荐', '文件开头注释');
}

// 上游的 ruleSetBaseUrl 是 jsDelivr 的 /gh/ 地址，jsDelivr 偶尔对 Actions 的机器回 403；
// 同步时直接从 GitHub 原始文件地址取同一份文件（Actions 在 GitHub 上跑，最稳），脚本里写的地址不变
export function githubRawUrlOf(url) {
  const found = url.match(/^https:\/\/(?:[\w-]+\.)?jsdelivr\.net\/gh\/([^/]+)\/([^@/]+)@([^/]+)\/(.*)$/);
  return found ? `https://raw.githubusercontent.com/${found[1]}/${found[2]}/${found[3]}/${found[4]}` : url;
}

// 网络偶发错误（连不上、5xx、403/429 限流）重试几次，避免每天的定时任务因一次抖动失败
// 精简版去掉的分流组：Telegram、Steam（连同开关）。在 addAppleGroup 之后去，它要靠「Telegram」定位
export const LITE_REMOVED_GROUPS = ['Telegram', 'Steam'];

export function removeGroups(source, names) {
  let s = source;
  for (const name of names) {
    const start = s.indexOf(`  {\n    name: '${name}',\n`);
    const end = s.indexOf('\n  },\n', start);
    if (start === -1 || end === -1) throw new Error(`找不到「${name}」分流组，上游脚本可能改版了`);
    s = s.slice(0, start) + s.slice(end + '\n  },\n'.length);
    const option = s.match(new RegExp(`\n {2}${name}: true,[^\n]*`));
    if (!option) throw new Error(`找不到「${name}」开关，上游脚本可能改版了`);
    s = replaceOnce(s, option[0], '', `「${name}」开关`);
    // 规则指向不存在的组 mihomo 会拒绝整份配置：上游别处还引用它就报错，不推送
    if (new RegExp(`[,'"]${name}['"]`).test(s)) throw new Error(`去掉「${name}」分流组后仍有地方引用它，上游脚本可能改版了`);
  }
  return replaceOnce(s, ' * 友情推荐', ` * - 去掉「${names.join('」「')}」分流组（这些流量按其余规则走，一般是「默认代理」）\n * 友情推荐`, '文件开头注释');
}

async function fetchText(url, tries = 4) {
  for (let i = 1; ; i++) {
    let res;
    try {
      res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
      if (res.ok) return await res.text();
    } catch (err) {
      if (i >= tries) throw new Error(`抓取 ${url} 失败：${err.message}`);
    }
    if (res && !res.ok && (res.status === 404 || i >= tries)) throw new Error(`抓取 ${url} 失败：HTTP ${res.status}`);
    console.warn(`抓取 ${url} 失败（${res && !res.ok ? `HTTP ${res.status}` : '网络错误'}），${i * 5} 秒后重试`);
    await new Promise((r) => setTimeout(r, i * 5000));
  }
}

function convertToMrs(txt, mrs) {
  const mihomo = process.env.MIHOMO || 'mihomo';
  try {
    execFileSync(mihomo, ['convert-ruleset', 'domain', 'text', txt, mrs], { stdio: 'inherit' });
  } catch (err) {
    throw new Error(`用 ${mihomo} 转换 mrs 失败（需要安装 mihomo，或用 MIHOMO 环境变量指定路径）：${err.message}`);
  }
}

const contentLines = (text) => text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));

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

// 清单只在临时目录转成 mrs，再放进输出目录（清单开头的「Last Updated」不影响 mrs，内容没变 mrs 就一样）
async function syncSukkaRuleset() {
  const [domainset, ...nonIp] = await Promise.all([SUKKA_REJECT_URL, ...SUKKA_NON_IP_URLS].map(fetchText));
  const domainsetLines = contentLines(domainset);
  if (domainsetLines.length < SUKKA_MIN_DOMAINS) throw new Error(`Sukka 的清单只有 ${domainsetLines.length} 个域名，上游可能改版了`);
  const nonIpLines = nonIp.flatMap(contentLines);
  if (nonIpLines.length < SUKKA_MIN_NON_IP_RULES) throw new Error(`Sukka 的 non_ip 规则只有 ${nonIpLines.length} 条，上游可能改版了`);
  const { domains, classical } = splitSukkaNonIp(nonIpLines);

  const dir = await mkdtemp(join(tmpdir(), 'sukka-reject-'));
  try {
    const txt = join(dir, 'reject.txt');
    await writeFile(txt, [...domainsetLines, ...domains].join('\n') + '\n');
    await mkdir(join(OUT_DIR, 'rules'), { recursive: true });
    convertToMrs(txt, join(OUT_DIR, `${SUKKA_RULESET}.mrs`));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  // 不写日期，内容没变文件就一样，不会每天都推一次
  const header = [
    "# Sukka's Ruleset - Reject Non-IP 与 Reject No-Drop 里 mrs 放不下的规则（关键词、通配、IP）",
    `# 来源：${SUKKA_NON_IP_URLS.join('、')}`,
    '# License: AGPL 3.0，https://github.com/SukkaW/Surge',
    '# 由 exusiai-team/MyClash 的 scripts/sync-scripts.mjs 生成',
  ];
  await writeFile(join(OUT_DIR, `${SUKKA_CLASSICAL}.txt`), [...header, ...classical].join('\n') + '\n');
  console.log(`Sukka Reject Base：${domainsetLines.length + domains.length} 个域名 → ${SUKKA_RULESET}.mrs，${classical.length} 条规则 → ${SUKKA_CLASSICAL}.txt`);
}

async function main() {
  // 先在内存里把两个脚本都改好，上游改版就在这里报错，不会留下写了一半的输出目录
  const [lite, full] = await Promise.all(
    TARGETS.map(async ({ from }) => {
      const source = await fetchText(UPSTREAM + from);
      const rules = novelAiRules(await fetchText(githubRawUrlOf(ruleSetBaseUrlOf(source) + NOVELAI_LIST)));
      return addNovelAiGroup(patchScript(source, from), rules);
    }),
  );
  const outputs = [removeGroups(addAppleGroup(lite, full), LITE_REMOVED_GROUPS), full];
  await rm(OUT_DIR, { recursive: true, force: true });
  await mkdir(OUT_DIR, { recursive: true });
  // SCRIPTS_ONLY=1：只生成两个脚本（「测试」流程用，测的是这次改动的补丁，不需要 mihomo）
  if (!process.env.SCRIPTS_ONLY) await syncSukkaRuleset();
  for (const [i, { from, to }] of TARGETS.entries()) {
    await writeFile(join(OUT_DIR, to), outputs[i]);
    console.log(`${from} → ${to}`);
  }
}

// 用 pathToFileURL 比较，Windows 的路径（E:\...）才对得上
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
