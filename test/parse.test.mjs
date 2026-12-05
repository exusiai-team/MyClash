import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSubscription, parseUri, mergeSubscriptions, sumUserinfo, parseUserinfo, isExpired, isExhausted, detectAirportName, shortName, nameConflicts, safePrefix, extractRate, filterProxies, dumpYaml, GROUP_NAME } from '../src/parse.js';
import { nameFilters as liteFilters } from '../src/overrides/lite.js';
import { nameFilters as fullFilters } from '../src/overrides/full.js';
import fs from 'node:fs';
import { AI_CHAIN_GROUP, AI_CHAIN_GROUPS_KEY, AI_CHAIN_KEY, AI_CHAIN_PREFIX, AI_CHAIN_RELAY, AI_CHAIN_SUFFIX, BESTIP_KEY, BASE_TEST_INTERVAL, BASE_TEST_URL, DIRECT_TEST_URL, REGION_TEST_URLS, SUKKA_CLASSICAL_URL, SUKKA_RULESET_URL, LITE_REMOVED_GROUPS, NOVELAI_GROUP, NOVELAI_TEST_URL, TEST_URLS, githubRawUrlOf, novelAiRules, patchScript, removeGroups, splitSukkaNonIp } from '../scripts/sync-scripts.mjs';
import vm from 'node:vm';
import * as yaml from 'js-yaml';

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
// Worker 用的是两个覆写脚本导出的 nameFilters（scripts/build-overrides.mjs）
const FILTERS = [...liteFilters, ...fullFilters];

test('YAML 订阅：取出 proxies / dns / hosts', () => {
  const r = parseSubscription(`
dns:
  proxy-server-nameserver: [https://1.1.1.1/dns-query]
hosts:
  node.example: 1.2.3.4
proxies:
  - { name: 香港 01, type: ss, server: a.com, port: 1, cipher: aes-128-gcm, password: x }
  - { bad: true }
`);
  assert.equal(r.proxies.length, 1);
  assert.equal(r.skipped, 1);
  assert.deepEqual(r.hosts, { 'node.example': '1.2.3.4' });
  assert.ok(r.dns['proxy-server-nameserver']);
});

test('base64 URI 列表：各协定解析', () => {
  const vmess = 'vmess://' + b64(JSON.stringify({ ps: '日本 01', add: 'v.com', port: '443', id: 'uuid-1', aid: '0', net: 'ws', path: '/ws', host: 'h.com', tls: 'tls', sni: 's.com' }));
  const list = [
    'ss://' + b64('aes-256-gcm:pass') + '@ss.com:8388#%E9%A6%99%E6%B8%AF%2001',
    vmess,
    'vless://uuid-2@vl.com:443?security=reality&sni=www.apple.com&pbk=PK&sid=ab&fp=chrome&type=grpc&serviceName=g&flow=xtls-rprx-vision#US%2001',
    'trojan://pw@tr.com:443?sni=t.com&allowInsecure=1&type=ws&path=%2Fp#SG',
    'hysteria2://auth@hy.com:8443?sni=h.com&insecure=1&obfs=salamander&obfs-password=op#TW',
    'tuic://unsupported@x.com:1#x',
  ].join('\n');
  const r = parseSubscription(b64(list));
  assert.equal(r.proxies.length, 5);
  assert.equal(r.skipped, 1);
  const [ss, vm, vl, tr, hy] = r.proxies;
  assert.deepEqual(ss, { name: '香港 01', server: 'ss.com', port: 8388, type: 'ss', cipher: 'aes-256-gcm', password: 'pass', udp: true });
  assert.equal(vm.network, 'ws');
  assert.deepEqual(vm['ws-opts'], { path: '/ws', headers: { Host: 'h.com' } });
  assert.equal(vm.servername, 's.com');
  assert.equal(vl.flow, 'xtls-rprx-vision');
  assert.deepEqual(vl['reality-opts'], { 'public-key': 'PK', 'short-id': 'ab' });
  assert.deepEqual(vl['grpc-opts'], { 'grpc-service-name': 'g' });
  assert.equal(tr['skip-cert-verify'], true);
  assert.equal(tr.sni, 't.com');
  assert.equal(hy.obfs, 'salamander');
  assert.equal(hy['obfs-password'], 'op');
});

test('ss SIP002 旧格式（整段 base64）与 obfs 插件', () => {
  const old = parseUri('ss://' + b64('chacha20-ietf-poly1305:p@1.2.3.4:443') + '#n');
  assert.equal(old.server, '1.2.3.4');
  assert.equal(old.password, 'p');
  const obfs = parseUri('ss://' + b64('aes-128-gcm:p') + '@h.com:80/?plugin=obfs-local%3Bobfs%3Dhttp%3Bobfs-host%3Dx.com#n');
  assert.deepEqual(obfs['plugin-opts'], { mode: 'http', host: 'x.com' });
});

test('合并：前缀、去重、dialer-proxy 改名、dns/hosts 合并', () => {
  const a = { proxies: [{ name: 'HK', type: 'ss' }, { name: 'HK', type: 'ss' }, { name: 'chain', type: 'ss', 'dialer-proxy': 'HK' }], dns: { 'proxy-server-nameserver': ['1.1.1.1'], 'nameserver-policy': { a: 'x' } }, hosts: { a: '1' }, skipped: 0 };
  const b = { proxies: [{ name: 'HK', type: 'ss' }], dns: { 'proxy-server-nameserver': ['8.8.8.8'], 'nameserver-policy': { b: 'y' } }, hosts: { b: '2' }, skipped: 0 };
  const c = mergeSubscriptions([{ prefix: 'S1', parsed: a }, { prefix: 'S2', parsed: b }]);
  assert.deepEqual(c.proxies.map((p) => p.name), ['S1 | HK', 'S1 | HK 2', 'S1 | chain', 'S2 | HK']);
  assert.equal(c.proxies[2]['dialer-proxy'], 'S1 | HK 2');
  assert.deepEqual(c.dns['proxy-server-nameserver'], ['1.1.1.1']);
  assert.deepEqual(c.dns['nameserver-policy'], { a: 'x', b: 'y' });
  assert.deepEqual(c.hosts, { a: '1', b: '2' });
  assert.equal(c['proxy-groups'][0].name, GROUP_NAME);
  assert.equal(c['proxy-groups'][0].proxies.length, 4);
  assert.ok(!('proxy-providers' in c));
});

test('解析：除了名称以外完全相同的节点只留第一个，dialer-proxy 改指保留的那个', () => {
  const node = (name, extra = {}) => ({ name, type: 'ss', server: 'a.example', port: 1, cipher: 'aes-128-gcm', password: 'x', ...extra });
  const text = yaml.dump({
    proxies: [
      node('剩余流量：100 GB'), // 信息节点复制了真节点的设置，不能顶掉后面的真节点
      node('新加坡 06'),
      { password: 'x', name: '新加坡 07', type: 'ss', port: 1, server: 'a.example', cipher: 'aes-128-gcm' }, // 键顺序不同也算重复
      node('新加坡 08', { port: 2 }),
      node('落地', { server: 'b.example', 'dialer-proxy': '新加坡 07' }),
    ],
  });
  const parsed = parseSubscription(text);
  assert.deepEqual(parsed.proxies.map((p) => p.name), ['剩余流量：100 GB', '新加坡 06', '新加坡 08', '落地']);
  assert.equal(parsed.duplicates, 1);
  assert.equal(parsed.proxies[3]['dialer-proxy'], '新加坡 06');
  assert.equal(parseSubscription(yaml.dump({ proxies: [node('a'), node('b', { port: 2 })] })).duplicates, 0);
});

test('subscription-userinfo 加总', () => {
  assert.equal(
    sumUserinfo(['upload=1; download=2; total=10; expire=200', null, 'upload=3; download=4; total=20; expire=100', 'upload=0; download=0; total=5; expire=0']),
    'upload=4; download=6; total=35; expire=100',
  );
  assert.equal(sumUserinfo([null, undefined]), null);
});

test('subscription-userinfo 解析与到期判断', () => {
  assert.deepEqual(parseUserinfo('upload=1; download=2.5; total=10;expire=200'), { upload: 1, download: 2.5, total: 10, expire: 200 });
  assert.deepEqual(parseUserinfo('total=abc; expire=-1; foo=3'), { upload: 0, download: 0, total: 0, expire: 0 });
  assert.equal(parseUserinfo(null), null);
  assert.equal(isExpired({ expire: 200 }, 200 * 1000), true);
  assert.equal(isExpired({ expire: 200 }, 199 * 1000), false);
  // 没有到期日、没有标头都不算到期
  assert.equal(isExpired({ expire: 0 }), false);
  assert.equal(isExpired(null), false);
  assert.equal(isExhausted({ upload: 4, download: 6, total: 10 }), true);
  assert.equal(isExhausted({ upload: 4, download: 5, total: 10 }), false);
  // 总流量为 0（不限或没提供）不算用完
  assert.equal(isExhausted({ upload: 4, download: 6, total: 0 }), false);
  assert.equal(isExhausted(null), false);
});

test('识别机场名称：Content-Disposition 优先，其次域名', () => {
  assert.equal(detectAirportName("attachment; filename*=UTF-8''%E9%AD%94%E6%B3%95%E6%9C%BA%E5%9C%BA.yaml", 'https://x.com', FILTERS), '魔法');
  assert.equal(detectAirportName('attachment; filename="FlyCloud"', 'https://x.com', FILTERS), 'Fly');
  assert.equal(detectAirportName('attachment; filename=Speed%20Net.yml', 'https://x.com', FILTERS), 'Speed');
  assert.equal(detectAirportName(null, 'https://sub.abc-cloud.com/api/v1/client?token=1', FILTERS), 'abc');
  assert.equal(detectAirportName(null, 'https://api.foo.co.uk/s', FILTERS), 'foo');
  assert.equal(detectAirportName('attachment', 'http://1.2.3.4:8080/s', FILTERS), '');
  assert.equal(detectAirportName("attachment; filename*=UTF-8''AB%7CCD", 'https://x.com', FILTERS), 'AB');
  // 文件名缩完不剩东西就用域名，中文域名转回中文
  assert.equal(detectAirportName('attachment; filename="clash.yaml"', 'https://sub.mojie.net/s', FILTERS), 'mojie');
  assert.equal(detectAirportName("attachment; filename*=UTF-8''%E6%B0%B8%E4%B9%85%E5%85%8D%E8%B4%B9%E4%BA%91", 'https://xn--9kqs1lo79d.cc/s', FILTERS), '吹雪');
  assert.equal(detectAirportName(null, 'https://xn--bad!.cc/s', FILTERS), '');
});

test('机场简称：常见机场名称按规则缩短', () => {
  const cases = {
    三毛机场: '三毛',
    MNKCloud: 'MNK',
    FSCloud: 'FS',
    FlyCloud: 'Fly',
    AmyTelecom: 'Amy',
    XCloud: '', // 只剩一个字母认不出，改用域名
    SingLink: 'Sing',
    nekocloud: 'neko',
    'Speed CloudNet': 'Speed', // 通用词叠在一起也去光
    'KTM Cloud': 'KTM',
    'iKuuu VPN': 'iKuuu',
    'BestVPN!': 'Best',
    'Nexitally 奶昔': '奶昔',
    'Kuromis 库洛米机场': '库洛米',
    'WestData西部数据 | 稳定高速': '西部数据',
    '大机场 Big Airport': 'Big',
    哆啦A梦VPN: '哆啦A梦',
    iceの小店: 'iceの小店',
    猫熊网络加速器: '猫熊',
    '一元机场 - 官网 yiyuan.xyz': '一元',
    '【良心云】官网': '良心',
    维云云: '维云',
    念云: '念云',
    '69云': '69云',
    最萌的云: '最萌的',
    '🚀八戒机场🚀': '八戒',
    '「宝可梦」机场订阅': '宝可梦',
    Nexitally_Clash: 'Nexitally',
    'mojie.net': 'mojie',
    '魔戒.net': '魔戒',
    'Just My Socks': 'Just My Socks',
    'A Very Long Airport Name Here': 'A Very Long',
    'HK Speed': 'Speed',
    'US Cloud': '',
    永久免费云: '',
    Clash_1700000000: '',
    a8f3c9e21b7d4f60aa12: '',
    x2Cloud: '',
  };
  for (const [raw, short] of Object.entries(cases)) assert.equal(shortName(raw, FILTERS), short, raw);
  // 英文地区、倍率写法整词去掉，其余留下
  const latin = { 'HK Speed': 'Speed', 'Hong Kong Speed': 'Speed', 'United States Speed': 'Speed', 'Speed Free': 'Speed', 'Speed@tg': 'Speed tg', 'Speed x2': 'Speed' };
  for (const [raw, short] of Object.entries(latin)) assert.equal(shortName(raw, FILTERS), short, raw);
});

test('覆写脚本导出 nameFilters：跟脚本里 excludeFilter 与 allRegionDefinitions 的正则一致', () => {
  for (const [name, exported] of [['script.js', liteFilters], ['script-full.js', fullFilters]]) {
    const ctx = vm.createContext({ console, structuredClone, URL });
    vm.runInContext(fs.readFileSync(new URL(`../public/${name}`, import.meta.url), 'utf8'), ctx);
    const inScript = vm.runInContext('[excludeFilter, ...allRegionDefinitions.map((r) => r.regex)]', ctx);
    // vm 里建的数组原型不同，转成本环境的数组再比
    assert.deepEqual(exported.map(String), Array.from(inScript, String), name);
  }
});

test('机场简称不会让覆写脚本把整个机场的节点误删或误分组', () => {
  // 覆写脚本正则里的每段中文（包括写在长式子里的）都拿来组名称，加上英文的地区、倍率写法
  const words = [...new Set(FILTERS.flatMap((re) => re.source.match(/\p{Script=Han}+/gu) ?? []))];
  const names = [
    ...words.flatMap((w) => [`${w}快云`, `快${w}云`, `Fast ${w}`, `${w}云 | 稳定`]),
    ...['HK', 'HKG', 'JP', 'US', 'USA', 'SG', 'TW', 'Free', 'ISP', 'RES', 'expire', 'traffic', 'HongKong', 'Hong Kong', 'Japan', 'America', 'United States', 'Singapore', 'Taiwan', 'Hong-Kong'].map((w) => `${w} Speed`),
    ...['x2', '2x', '0.5x', '3倍', 'x0'].map((w) => `Speed ${w}`),
    'Speed@tg', 'Speed http://a.com', 'speed.com', 'Fox2', '原生IP云',
  ];
  for (const raw of names) {
    const short = shortName(raw, FILTERS);
    assert.ok(!nameConflicts(short, FILTERS), `${raw} → ${short} 仍会命中`);
    for (const re of FILTERS) assert.ok(!short || !re.test(`${short} | 节点`), `${raw} → ${short} 命中 ${re}`);
  }
});

test('上游覆写脚本加了新词，机场简称不用改代码就会避开', () => {
  // 模拟上游在美国地区加上「达拉斯」与英文代号 DFW
  const filters = [...FILTERS, /达拉斯|(?<![A-Za-z])DFW(?![A-Za-z])/i];
  assert.equal(shortName('达拉斯快线', filters), '快线');
  assert.equal(shortName('DFW Speed', filters), 'Speed');
  assert.equal(shortName('达拉斯快线', FILTERS), '达拉斯快线');
  for (const raw of ['达拉斯快线', 'DFW Speed']) assert.ok(!nameConflicts(shortName(raw, filters), filters), raw);
});

test('自定义机场名称当前缀：去掉会让覆写脚本误判的部分', () => {
  assert.equal(safePrefix('美国专线', FILTERS), '专线');
  assert.equal(safePrefix('HK Speed', FILTERS), 'Speed');
  assert.equal(safePrefix('良心云', FILTERS), '良心云');
  assert.equal(safePrefix('香港', FILTERS), '');
  // 序号直接接在 x 后面像倍率（Fox2 ≈ x2）
  assert.equal(nameConflicts('Fox2', FILTERS), true);
  assert.equal(nameConflicts('Fox-2', FILTERS), false);
});

test('倍率提取：常见写法与分隔符清理', () => {
  const cases = [
    ['🇺🇸 美国04-1.5x |4837', 1.5, '🇺🇸 美国04|4837'],
    ['🇹🇼 台湾01-1.0x |移联|家宽', 1, '🇹🇼 台湾01|移联|家宽'],
    ['台湾1|5倍率|勿跑大流量', 5, '台湾1|勿跑大流量'],
    ['2x专线-日本-1', 2, '专线-日本-1'],
    ['🇯🇵日本高速01|CTCU|0.5x', 0.5, '🇯🇵日本高速01|CTCU'],
    ['🇭🇰香港04|负载均衡x0.6', 0.6, '🇭🇰香港04|负载均衡'],
    ['🇭🇰Hong Kong｜下载推荐｜0.01X', 0.01, '🇭🇰Hong Kong｜下载推荐'],
    ['新加坡 (2倍)', 2, '新加坡'],
    ['[0.5x] 日本', 0.5, '日本'],
    ['倍率:3 韩国', 3, '韩国'],
    ['美国 ×1.5', 1.5, '美国'],
  ];
  for (const [name, rate, rest] of cases) assert.deepEqual(extractRate(name), { rate, rest }, name);
  for (const name of ['香港 01', 'Linux2 香港', '日本-4 (IPv6)', '剩余流量：2x', '套餐到期 x2']) {
    assert.deepEqual(extractRate(name), { rate: null, rest: name }, name);
  }
});

test('节点筛选：手动排除、倍率 ≥ 门槛不导入（没标的算 1 倍），dialer-proxy 断链的一并去掉', () => {
  const proxies = [
    { name: '香港 01 [2x]', type: 'ss' },
    { name: '日本 01-0.5x', type: 'ss' },
    { name: '美国 01', type: 'ss' },
    { name: '台湾 01', type: 'ss', 'dialer-proxy': '香港 01 [2x]' },
    { name: '台湾 02', type: 'ss', 'dialer-proxy': '台湾 01' },
    { name: '剩余流量：10 GB', type: 'ss' },
  ];
  const names = (opts) => filterProxies(proxies, opts).proxies.map((p) => p.name);
  assert.equal(filterProxies(proxies).proxies, proxies);
  assert.equal(filterProxies(proxies, { exclude: ['不存在'] }).excluded, 0);
  assert.deepEqual(names({ exclude: ['美国 01'] }), ['香港 01 [2x]', '日本 01-0.5x', '台湾 01', '台湾 02', '剩余流量：10 GB']);
  // 2x 被排除，经由它的台湾 01、台湾 02 也去掉
  const r = filterProxies(proxies, { excludeRate: 2 });
  assert.deepEqual(r.proxies.map((p) => p.name), ['日本 01-0.5x', '美国 01', '剩余流量：10 GB']);
  assert.equal(r.excluded, 3);
  assert.deepEqual(names({ excludeRate: 1 }), ['日本 01-0.5x']);
  assert.deepEqual(names({ excludeRate: 2.5 }), proxies.map((p) => p.name));
});

test('合并：rateTag 标注倍率，1 倍不标，dialer-proxy 跟着改名', () => {
  const parsed = {
    proxies: [
      { name: '香港 01-2.0x', type: 'ss' },
      { name: '日本 01-1.0x', type: 'ss' },
      { name: '美国 01', type: 'ss', 'dialer-proxy': '香港 01-2.0x' },
    ],
    dns: null,
    hosts: null,
    skipped: 0,
  };
  const tagged = mergeSubscriptions([{ prefix: '飞云', parsed }], { rateTag: true });
  assert.deepEqual(tagged.proxies.map((p) => p.name), ['飞云 | 2x | 香港 01', '飞云 | 日本 01', '飞云 | 美国 01']);
  assert.equal(tagged.proxies[2]['dialer-proxy'], '飞云 | 2x | 香港 01');
  assert.equal(mergeSubscriptions([{ prefix: '', parsed }], { rateTag: true }).proxies[0].name, '2x | 香港 01');
  assert.equal(mergeSubscriptions([{ prefix: '飞云', parsed }]).proxies[0].name, '飞云 | 香港 01-2.0x');
});

const BASE_NODES = ['🇺🇸 美国 01', '🇭🇰 香港 01', '🇯🇵 日本 01', '🇸🇬 新加坡 01', '🇹🇼 台湾 01'].map((name, i) => ({
  name, type: 'ss', server: `n${i}.example`, port: 1, cipher: 'aes-128-gcm', password: 'x',
}));

// rest：除了 proxies 以外要传给脚本的设置，例如 Worker 传入的 AI 链式代理
function runConfig(file, config) {
  const ctx = vm.createContext({ console, structuredClone, URL });
  vm.runInContext(fs.readFileSync(new URL(`../public/${file}`, import.meta.url), 'utf8'), ctx);
  return vm.runInContext('main', ctx)(config);
}

function runScript(file, extra = [], rest = {}) {
  return runConfig(file, { ...rest, proxies: [...BASE_NODES, ...extra] });
}

for (const file of ['script.js', 'script-full.js']) {
  test(`覆写脚本 public/${file}：分流组用 Bettbox 的测速网址，HuggingFace 不走 AI 组`, () => {
    const out = runScript(file);
    const groups = new Map(out['proxy-groups'].map((g) => [g.name, g]));
    // 有这个分流组时，测速网址必须是 TEST_URLS 里的
    for (const [name, url] of Object.entries(TEST_URLS)) {
      if (groups.has(name)) assert.equal(groups.get(name).url, url, name);
    }
    for (const name of ['Google', NOVELAI_GROUP, 'AI', 'Apple']) assert.ok(groups.has(name), name);
    assert.equal(groups.get(NOVELAI_GROUP).url, NOVELAI_TEST_URL);
    // 精简版去掉 Telegram、Steam（规则也不能再指向它们），全量版还有
    for (const name of LITE_REMOVED_GROUPS) {
      assert.equal(groups.has(name), file === 'script-full.js', name);
      if (file === 'script.js') assert.ok(!out.rules.some((r) => r.endsWith(`,${name}`)), name);
    }
    // 不用 Cloudflare 边缘直接回应的 /cdn-cgi/trace，测不到源站
    for (const g of groups.values()) assert.ok(!g.url?.includes('/cdn-cgi/'), g.name);
    assert.ok(out.rules.includes('RULE-SET,apple,Apple'));
    // 台湾地区组（含自动选择组）用 Claude 的测速网址
    assert.equal(REGION_TEST_URLS.台湾, TEST_URLS.AI);
    for (const name of ['台湾', '台湾-自动选择']) assert.equal(groups.get(name).url, TEST_URLS.AI, name);
    // AI 组默认选台湾，没有台湾节点时选美国，都没有就不设（由客户端退回第一项）
    assert.equal(groups.get('AI')['default-selected'], '台湾');
    const aiDefault = (...without) => runConfig(file, { proxies: BASE_NODES.filter((p) => !without.includes(p.name)) })['proxy-groups']
      .find((g) => g.name === 'AI')['default-selected'];
    assert.equal(aiDefault('🇹🇼 台湾 01'), '美国');
    assert.equal(aiDefault('🇹🇼 台湾 01', '🇺🇸 美国 01'), undefined);
    // 直连组用有 IPv6 地址的测速网址，「仅IPv6」才测得通
    assert.equal(groups.get('直连').url, DIRECT_TEST_URL);
    // 直连组默认选「IPv6优先」，其余直连节点都还在
    assert.equal(groups.get('直连').proxies[0], '🇨🇳 直连 | IPv6优先');
    assert.equal(groups.get('直连').proxies.length, 5);
    // 其他组用通用测速网址，自动选择组用通用测速间隔（上游只给自动选择组定时测速）
    for (const name of ['默认代理', '香港', '香港-自动选择', '漏网之鱼']) {
      assert.equal(groups.get(name).url, BASE_TEST_URL, name);
    }
    assert.equal(groups.get('香港-自动选择').interval, BASE_TEST_INTERVAL);

    const hf = out.rules.indexOf('RULE-SET,huggingface,默认代理');
    assert.ok(hf !== -1 && hf < out.rules.indexOf('RULE-SET,ai,AI'));
    assert.match(out['rule-providers'].huggingface.url, /bett-rules@meta\/geo\/geosite\/huggingface\.mrs$/);
  });
}

test('novelAiRules：从 category-ai-!cn.list 挑出 NovelAI 的域名', () => {
  assert.deepEqual(novelAiRules('# x\n+.openai.com\n+.novelai.net\nimage.novelai.net\nnotnovelai.com\n'), [
    'DOMAIN-SUFFIX,novelai.net,NovelAI',
    'DOMAIN,image.novelai.net,NovelAI',
  ]);
  assert.throws(() => novelAiRules('+.openai.com\n'), /找不到 NovelAI/);
});

for (const file of ['script.js', 'script-full.js']) {
  test(`覆写脚本 public/${file}：NovelAI 分流组的规则排在 AI 前面`, () => {
    const out = runScript(file);
    const names = out['proxy-groups'].map((g) => g.name);
    assert.ok(names.includes(NOVELAI_GROUP));
    const novelai = out.rules.indexOf(`DOMAIN-SUFFIX,novelai.net,${NOVELAI_GROUP}`);
    assert.ok(novelai !== -1 && novelai < out.rules.indexOf('RULE-SET,ai,AI'));
    assert.equal(out['proxy-groups'].find((g) => g.name === NOVELAI_GROUP).proxies[0], '默认代理');
  });
}

for (const file of ['script.js', 'script-full.js']) {
  test(`覆写脚本 public/${file}：地区组与默认代理默认选自动选择`, () => {
    const node = (name) => ({ name, type: 'ss', server: 'a.example', port: 1, cipher: 'aes-128-gcm', password: 'x' });
    const out = runScript(file, [node('🇭🇰 香港 01'), node('🇯🇵 日本 01')]);
    const groups = new Map(out['proxy-groups'].map((g) => [g.name, g]));
    for (const name of ['香港', '日本']) assert.equal(groups.get(name).proxies[0], `${name}-自动选择`, name);
    assert.equal(groups.get('默认代理').proxies[0], '自动选择');
  });
}

for (const file of ['script.js', 'script-full.js']) {
  test(`覆写脚本 public/${file}：分流组都有「直连」选项，AdBlock 除外`, () => {
    const out = runScript(file);
    const services = out['proxy-groups'].filter((g) => g.proxies[0] === '默认代理' && !['漏网之鱼', 'GLOBAL'].includes(g.name));
    assert.ok(services.some((g) => g.name === 'Google'));
    for (const g of services) assert.equal(g.proxies.at(-1), '直连', g.name);
    assert.ok(!out['proxy-groups'].find((g) => g.name === 'AdBlock').proxies.includes('直连'));
  });
}

for (const file of ['script.js', 'script-full.js']) {
  test(`覆写脚本 public/${file}：AI 链式代理复制一份节点挂中转，原节点不动，AI 组默认选复制品`, () => {
    const tw2 = { ...BASE_NODES[4], name: '🇹🇼 台湾 02', server: 'tw2.example' };
    const groupsOf = (out) => new Map(out['proxy-groups'].map((g) => [g.name, g]));
    const check = (out) => {
      const names = out['proxy-groups'].map((g) => g.name);
      const defined = new Set([...out.proxies.map((p) => p.name), ...names, 'DIRECT', 'REJECT', 'REJECT-DROP', 'PASS']);
      for (const g of out['proxy-groups']) for (const n of g.proxies) assert.ok(defined.has(n), `${g.name} → ${n}`);
      for (const p of out.proxies) assert.ok(!(AI_CHAIN_KEY in p) && !(BESTIP_KEY in p), p.name);
      assert.ok(!(AI_CHAIN_GROUPS_KEY in out));
      // 复制品只在「<地区>-链式」组与「AI」组；中转组连不到复制品，不会绕回
      const groups = groupsOf(out);
      const reach = (name, seen = new Set()) => (seen.has(name) ? [] : (seen.add(name), groups.has(name) ? groups.get(name).proxies.flatMap((n) => reach(n, seen)) : [name]));
      if (groups.has(AI_CHAIN_GROUP)) assert.ok(!reach(AI_CHAIN_GROUP).some((n) => n.startsWith(AI_CHAIN_PREFIX)));
      for (const g of out['proxy-groups']) {
        if (g.name === 'AI' || g.name === 'GLOBAL' || g.name.includes(AI_CHAIN_SUFFIX)) continue;
        assert.ok(!g.proxies.some((n) => n.startsWith(AI_CHAIN_PREFIX)), g.name);
      }
    };
    // 什么都没选：不生成「AI链式代理」组，AI 照旧默认台湾
    const plain = runScript(file, [tw2]);
    const none = groupsOf(plain);
    assert.ok(!none.has(AI_CHAIN_GROUP));

    // 整组台湾（没有这个地区组的家宽节点略过）
    const out = runScript(file, [tw2], { [AI_CHAIN_GROUPS_KEY]: ['台湾', '家宽节点'] });
    check(out);
    const groups = groupsOf(out);
    // 原节点原样，多出两个挂了中转的复制品
    assert.deepEqual([...out.proxies].filter((p) => p['dialer-proxy']).map((p) => [p.name, p['dialer-proxy'], p.server]), [
      [`${AI_CHAIN_PREFIX}🇹🇼 台湾 01`, AI_CHAIN_GROUP, 'n4.example'],
      [`${AI_CHAIN_PREFIX}🇹🇼 台湾 02`, AI_CHAIN_GROUP, 'tw2.example'],
    ]);
    assert.equal(out.proxies.length, plain.proxies.length + 2);
    // 原本的组一个都没变
    for (const g of plain['proxy-groups']) {
      if (g.name === 'AI' || g.name === 'GLOBAL') continue;
      assert.deepEqual([...groups.get(g.name).proxies], [...g.proxies], g.name);
    }
    // 「台湾-链式」组附自动选择组，测速网址同 AI 组
    const chain = `台湾${AI_CHAIN_SUFFIX}`;
    assert.deepEqual([...groups.get(`${chain}-自动选择`).proxies], [`${AI_CHAIN_PREFIX}🇹🇼 台湾 01`, `${AI_CHAIN_PREFIX}🇹🇼 台湾 02`]);
    assert.equal(groups.get(chain).proxies[0], `${chain}-自动选择`);
    assert.equal(groups.get(`${chain}-自动选择`).url, TEST_URLS.AI);
    assert.ok(!groups.has(`家宽节点${AI_CHAIN_SUFFIX}`));
    // AI 组最前面是链式组并默认选它，其余选项不变（台湾仍可直接选）
    const ai = groups.get('AI');
    assert.equal(ai['default-selected'], chain);
    assert.deepEqual([...ai.proxies], [chain, ...none.get('AI').proxies]);
    // 中转组紧跟在 AI 组后面（GLOBAL 里也是），默认香港，选项同 AI 组原本的选项，「直连」放最后
    const names = out['proxy-groups'].map((g) => g.name);
    assert.deepEqual([...names.slice(names.indexOf('AI') + 1, names.indexOf('AI') + 3)], [AI_CHAIN_GROUP, chain]);
    const global = groups.get('GLOBAL').proxies;
    assert.deepEqual([...global.slice(global.indexOf('AI') + 1, global.indexOf('AI') + 3)], [AI_CHAIN_GROUP, chain]);
    const relay = groups.get(AI_CHAIN_GROUP);
    assert.equal(relay.type, 'select');
    assert.equal(relay['default-selected'], AI_CHAIN_RELAY);
    assert.equal(relay.url, TEST_URLS.AI);
    assert.deepEqual([...relay.proxies], [...none.get('AI').proxies.filter((n) => n !== '直连'), '直连']);

    // 只勾单个节点：复制品放在 AI 组最前面并设为默认，不生成链式组
    const one = runConfig(file, {
      proxies: [...BASE_NODES.map((p) => (p.name.includes('台湾') ? { ...p, [AI_CHAIN_KEY]: true } : p)), tw2],
    });
    check(one);
    const g1 = groupsOf(one);
    assert.deepEqual([...one.proxies].filter((p) => p['dialer-proxy']).map((p) => p.name), [`${AI_CHAIN_PREFIX}🇹🇼 台湾 01`]);
    assert.equal(g1.get('AI').proxies[0], `${AI_CHAIN_PREFIX}🇹🇼 台湾 01`);
    assert.equal(g1.get('AI')['default-selected'], `${AI_CHAIN_PREFIX}🇹🇼 台湾 01`);
    assert.ok(g1.get('台湾').proxies.includes('🇹🇼 台湾 01'));
    assert.ok(!g1.has(chain));

    // 有 best-ip 实测标签：整组只复制实测家宽（机房不复制，没标签的照样复制）；一个家宽都没有就整组复制
    const tag = (usage_type) => ({ [BESTIP_KEY]: { country_code: 'TW', usage_type, native: true, ai: {} } });
    const tw3 = { ...BASE_NODES[4], name: '🇹🇼 台湾 03', server: 'tw3.example' };
    const tagged = runConfig(file, {
      proxies: [...BASE_NODES.map((p) => (p.name.includes('台湾') ? { ...p, ...tag('hosting') } : p)), { ...tw2, ...tag('residential') }, tw3],
      [AI_CHAIN_GROUPS_KEY]: ['台湾'],
    });
    check(tagged);
    assert.deepEqual([...groupsOf(tagged).get(`${chain}-自动选择`).proxies], [`${AI_CHAIN_PREFIX}🇹🇼 台湾 02`, `${AI_CHAIN_PREFIX}🇹🇼 台湾 03`]);
    // 实测住宅的台湾节点照常进家宽节点组
    assert.ok(groupsOf(tagged).get('家宽节点').proxies.includes('🇹🇼 台湾 02'));
    const allHosting = runConfig(file, {
      proxies: BASE_NODES.map((p) => (p.name.includes('台湾') ? { ...p, ...tag('hosting') } : p)),
      [AI_CHAIN_GROUPS_KEY]: ['台湾'],
    });
    assert.deepEqual([...groupsOf(allHosting).get(`${chain}-自动选择`).proxies], [`${AI_CHAIN_PREFIX}🇹🇼 台湾 01`]);

    // 香港不在中转选项里（例如没有香港节点）就不设默认
    const noHk = runConfig(file, { proxies: BASE_NODES.filter((p) => !p.name.includes('香港')), [AI_CHAIN_GROUPS_KEY]: ['台湾'] });
    assert.equal(noHk['proxy-groups'].find((g) => g.name === AI_CHAIN_GROUP)['default-selected'], undefined);
  });
}

for (const file of ['script.js', 'script-full.js']) {
  test(`覆写脚本 public/${file}：IPv6 节点组加进默认代理`, () => {
    const node = (name, server) => ({ name, type: 'ss', server, port: 1, cipher: 'aes-128-gcm', password: 'x' });
    const groups = (out) => new Map(out['proxy-groups'].map((g) => [g.name, g]));

    // 没有 IPv6 节点就不生成
    assert.ok(!groups(runScript(file)).has('IPv6'));

    // 没有实测数据时：名称标有 IPv6 / v6 的，还要本机能用 IPv6 连上（server 是 IPv6 地址，或 Worker 查到域名有 IPv6 地址）
    const entry = { 'myclash-ipv6-entry': true };
    const config = runScript(file, [
      { ...node('🇯🇵 日本 IPv6 02', 'jp6.example'), ...entry },
      { ...node('🇺🇸 美国 v6-03', 'us6.example'), ...entry },
      node('🇭🇰 香港 02', '2001:db8::1'),
      node('🇸🇬 新加坡 dev602', 'sg.example'),
      // 名称写了 IPv6，但域名没有 IPv6 地址：本机连不了 IPv6，不算
      node('🇯🇵 日本 IPv6 03', 'jp4.example'),
    ]);
    const out = groups(config);
    assert.deepEqual([...out.get('IPv6').proxies], ['IPv6-自动选择', '🇯🇵 日本 IPv6 02', '🇺🇸 美国 v6-03', '🇭🇰 香港 02']);
    // 组里的节点只用 IPv6 连，名称不变；其他节点不动；标记不带进输出
    const versions = Object.fromEntries(config.proxies.filter((p) => p.type !== 'direct').filter((p) => p.server.includes('6') || p.server.includes(':') || p.server.includes('jp4')).map((p) => [p.name, p['ip-version'] ?? null]));
    assert.deepEqual(versions, { '🇯🇵 日本 IPv6 02': 'ipv6', '🇺🇸 美国 v6-03': 'ipv6', '🇭🇰 香港 02': 'ipv6', '🇯🇵 日本 IPv6 03': null });
    assert.ok(!config.proxies.some((p) => 'myclash-ipv6-entry' in p));
    assert.equal(out.get('IPv6-自动选择').type, 'url-test');
    assert.ok(out.get('默认代理').proxies.includes('IPv6'));
    // 节点仍留在原本的地区组
    assert.ok(out.get('日本').proxies.includes('🇯🇵 日本 IPv6 02'));
  });
}

for (const file of ['script.js', 'script-full.js']) {
  test(`覆写脚本 public/${file}：日志级别 warning，本机 xray / sing-box 最先直连`, () => {
    const out = runScript(file);
    assert.equal(out['log-level'], 'warning');
    assert.deepEqual([...out.rules.slice(0, 4)], [
      'PROCESS-NAME,xray.exe,直连',
      'PROCESS-NAME,sing-box.exe,直连',
      'PROCESS-NAME,xray,直连',
      'PROCESS-NAME,sing-box,直连',
    ]);
  });
}

for (const file of ['script.js', 'script-full.js']) {
  test(`覆写脚本 public/${file}：代理服务器域名与 DNS 本身用两个 DoH 解析`, () => {
    const { dns, hosts } = runScript(file);
    const doh = ['https://223.5.5.5/dns-query#DIRECT', 'https://1.12.12.12/dns-query#DIRECT'];
    assert.deepEqual([...dns['default-nameserver']], doh);
    assert.deepEqual([...dns['proxy-server-nameserver']], doh);
    assert.ok(!('doh.pub' in hosts)); // 原本给 doh.pub 写死的 IP，换成 IP 直连的 DoH 后用不到
  });
}

for (const file of ['script.js', 'script-full.js']) {
  test(`覆写脚本 public/${file}：AdBlock 组用 Sukka 的 Reject Base（默认 REJECT），不再用 category-ads 与 Fuck-you-MIUI`, () => {
    const out = runScript(file);
    const sukka = out['rule-providers']['sukka-reject'];
    assert.equal(sukka.format, 'mrs');
    assert.equal(sukka.behavior, 'domain');
    assert.equal(sukka.url, SUKKA_RULESET_URL);
    assert.ok(sukka.url.endsWith('@rules/rules/sukka-reject.mrs')); // 在 rules 分支，不在 main
    assert.ok(out.rules.includes('RULE-SET,sukka-reject,AdBlock'));
    const classical = out['rule-providers']['sukka-reject-classical'];
    assert.equal(classical.format, 'text');
    assert.equal(classical.behavior, 'classical');
    assert.equal(classical.url, SUKKA_CLASSICAL_URL);
    // 有 IP 规则，又排在国内直连前面，不能让每个域名连接都先解析
    assert.ok(out.rules.includes('RULE-SET,sukka-reject-classical,AdBlock,no-resolve'));
    for (const name of ['category-ads', 'fuck-you-miui']) {
      assert.ok(!(name in out['rule-providers']), name);
      assert.ok(!out.rules.includes(`RULE-SET,${name},AdBlock`), name);
    }
    assert.equal(out['proxy-groups'].find((g) => g.name === 'AdBlock').proxies[0], 'REJECT');
  });
}

for (const file of ['script.js', 'script-full.js']) {
  test(`覆写脚本 public/${file}：开启 sniffer，目标地址换成嗅探到的域名`, () => {
    const { sniffer } = runScript(file);
    assert.equal(sniffer.enable, true);
    assert.equal(sniffer['parse-pure-ip'], true);
    // 浏览器安全 DNS 拿到的海外 CDN IP 不能原样直连，要按域名重新解析
    assert.equal(sniffer['override-destination'], true);
    for (const p of ['HTTP', 'TLS', 'QUIC']) assert.ok(sniffer.sniff[p].ports.length > 0, p);
    // HTTP 的 Host 头不可靠，只拿来匹配规则
    assert.equal(sniffer.sniff.HTTP['override-destination'], false);
    assert.equal(sniffer.sniff.TLS['override-destination'], undefined);
    for (const d of ['dlg.io.mi.com', '+.oray.com']) assert.ok(sniffer['skip-domain'].includes(d), d);
    // 局域网不嗅探，fake-ip 段要嗅探
    for (const cidr of ['192.168.0.0/16', '10.0.0.0/8', 'fc00::/7']) assert.ok(sniffer['skip-dst-address'].includes(cidr), cidr);
    assert.ok(!sniffer['skip-dst-address'].some((c) => c.startsWith('198.18.')));
  });

  test(`覆写脚本 public/${file}：TUN 端点无关 NAT，屏蔽代理 QUIC，generate_204 测速要求回 204`, () => {
    const out = runScript(file);
    assert.equal(out.tun['endpoint-independent-nat'], true);
    const quic = out.rules.findIndex((r) => r.startsWith('AND,((NETWORK,UDP),(DST-PORT,443)'));
    assert.ok(quic !== -1);
    assert.ok(out.rules[quic].endsWith(',REJECT'));
    // 国内直连规则在前面，国内的 QUIC 不受影响
    assert.ok(out.rules.indexOf('RULE-SET,geolocation-cn,直连') < quic);
    assert.ok(quic < out.rules.indexOf('RULE-SET,geolocation-!cn,默认代理'));
    const groups = new Map(out['proxy-groups'].map((g) => [g.name, g]));
    for (const name of ['默认代理', '自动选择', '直连', 'Google']) assert.equal(groups.get(name)['expected-status'], 204, name);
    for (const name of ['AI', '台湾', NOVELAI_GROUP]) assert.equal(groups.get(name)['expected-status'], undefined, name);
  });
}

for (const file of ['script.js', 'script-full.js']) {
  test(`覆写脚本 public/${file}：广告规则排在国内直连前面，分流规则里不重复`, () => {
    const { rules } = runScript(file);
    const ad = rules.indexOf('RULE-SET,sukka-reject,AdBlock');
    const privateIp = rules.indexOf('RULE-SET,private_ip,DIRECT,no-resolve');
    assert.ok(privateIp !== -1 && ad > privateIp);
    assert.ok(ad < rules.indexOf('RULE-SET,geolocation-cn,直连'));
    assert.equal(rules.indexOf('RULE-SET,sukka-reject-classical,AdBlock,no-resolve'), ad + 1);
    assert.equal(rules.filter((r) => r.split(',')[2] === 'AdBlock').length, 2);
  });

  test(`覆写脚本 public/${file}：cn 规则集直连排在 geolocation-!cn 之后、cn_ip 与兜底之前`, () => {
    const out = runScript(file);
    const { rules } = out;
    const cn = rules.indexOf('RULE-SET,cn,直连');
    assert.equal(cn, rules.indexOf('RULE-SET,geolocation-!cn,默认代理') + 1);
    assert.ok(cn < rules.indexOf('RULE-SET,cn_ip,直连'));
    assert.ok(cn < rules.findIndex((r) => r.startsWith('MATCH,')));
    assert.match(out['rule-providers'].cn.url, /geosite\/cn\.mrs$/);
  });
}

for (const file of ['script.js', 'script-full.js']) {
  test(`覆写脚本 public/${file}：自动选择组不选 HTTP / SOCKS5、高倍率与「勿跑大流量」节点，排除后会变空的组不加`, () => {
    const node = (name, type = 'ss') => ({ name, type, server: 'a.example', port: 1, cipher: 'aes-128-gcm', password: 'x' });
    const out = runScript(file, [
      node('🇭🇰 香港 02 | 2x'),
      node('🇭🇰 香港 03 | 1.5x'),
      node('🇭🇰 香港原生 勿跑大流量'),
      node('🇺🇸 美国 Free-http', 'http'),
      node('🇬🇧 英国 01 | 3x'),
    ]);
    const groups = new Map(out['proxy-groups'].map((g) => [g.name, g]));
    // 照 mihomo 的规则算出组里实际会被测速的节点（exclude-filter 的 (?i) 换成 JS 的 i 旗标）
    const types = new Map(out.proxies.map((p) => [p.name, p.type.toLowerCase()]));
    const effective = (name) => {
      const g = groups.get(name);
      const excludeTypes = (g['exclude-type'] ?? '').toLowerCase().split('|');
      const re = g['exclude-filter'] && new RegExp(g['exclude-filter'].replace(/^\(\?i\)/, ''), 'i');
      return g.proxies.filter((n) => !excludeTypes.includes(types.get(n)) && !re?.test(n));
    };
    for (const name of out['proxy-groups'].filter((g) => g.type === 'url-test').map((g) => g.name)) {
      assert.ok(effective(name).length > 0, `${name} 不能变空`);
    }
    const auto = effective('自动选择');
    assert.ok(auto.includes('🇭🇰 香港 03 | 1.5x'));
    for (const n of ['🇭🇰 香港 02 | 2x', '🇭🇰 香港原生 勿跑大流量', '🇺🇸 美国 Free-http', '🇬🇧 英国 01 | 3x']) assert.ok(!auto.includes(n), n);
    assert.deepEqual([...effective('香港-自动选择')], ['🇭🇰 香港 01', '🇭🇰 香港 03 | 1.5x']);
    // 高倍率组自己的自动选择不排除倍率
    assert.ok(effective('高倍率节点-自动选择').includes('🇭🇰 香港 02 | 2x'));
    // 只有高倍率节点的地区不加 exclude-filter，免得整组变空
    const ukOnly = [...groups.values()].filter((g) => g.type === 'url-test' && g.proxies.length === 1 && g.proxies[0] === '🇬🇧 英国 01 | 3x');
    assert.ok(ukOnly.length > 0);
    for (const g of ukOnly) assert.equal(g['exclude-filter'], undefined, g.name);
  });
}

test('小火箭配置：分流组与测速网址对标精简版', () => {
  const conf = fs.readFileSync(new URL('../public/shadowrocket.conf', import.meta.url), 'utf8');
  const section = (name) => conf.split(`[${name}]`)[1].split(/\n\[/)[0].split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  const groups = new Map(section('Proxy Group').map((l) => {
    const [name, value] = l.split(/ = (.*)/);
    return [name, value.split(',')];
  }));
  const lite = new Map(runScript('script.js')['proxy-groups'].map((g) => [g.name, g]));
  for (const name of ['Google', 'AI', 'Apple', 'AdBlock', '默认代理', '漏网之鱼', '香港', '日本', '美国', '新加坡', '台湾']) {
    assert.ok(groups.has(name), name);
    assert.ok(lite.has(name), name);
  }
  for (const name of ['Google', 'AI', 'Apple', '台湾']) {
    assert.ok(groups.get(name).includes(`url=${lite.get(name).url}`), name);
  }
  // 默认选择（第一项）同精简版：AI 默认台湾，第二项美国（没有台湾节点时手动改选）；
  // 不用 fallback / url-test 组套其他分组，小火箭手册不建议
  assert.deepEqual(groups.get('AI').slice(0, 3), ['select', '台湾', '美国']);
  for (const [name, value] of groups) {
    if (!['url-test', 'fallback', 'load-balance'].includes(value[0])) continue;
    for (const policy of value.slice(1).filter((v) => !v.includes('='))) assert.ok(!groups.has(policy), `${name} 套了 ${policy}`);
  }
  for (const name of ['Google', 'Apple']) assert.equal(groups.get(name)[1], '默认代理', name);
  // 分流组除 AdBlock 外都可选 DIRECT（同精简版）
  for (const name of ['Google', 'AI', 'Apple']) assert.ok(groups.get(name).includes('DIRECT'), name);
  for (const name of LITE_REMOVED_GROUPS) assert.ok(!groups.has(name), name);
  assert.equal(groups.get('AdBlock')[1], 'REJECT');
  // 地区组同精简版分两层：手选组默认选「<地区>-自动选择」，手动选的节点重连后不会被测速改掉
  for (const name of ['香港', '日本', '美国', '新加坡', '台湾']) {
    assert.deepEqual(groups.get(name).slice(0, 3), ['select', `${name}-自动选择`, `${name}-节点`], name);
    assert.equal(groups.get(`${name}-自动选择`)[0], 'url-test', name);
    assert.equal(groups.get(`${name}-节点`)[0], 'select', name);
    assert.equal(lite.get(name).proxies[0], `${name}-自动选择`, name);
  }
  // 小火箭在同一行混写正则与手写策略时只显示正则筛出的节点：带 policy-regex-filter 的组不能再手写策略
  for (const [name, value] of groups) {
    if (!value.some((v) => v.startsWith('policy-regex-filter='))) continue;
    assert.deepEqual(value.slice(1).filter((v) => !v.includes('=')), [], name);
  }
  // 规则只能指向已定义的组或内置策略
  for (const rule of section('Rule')) {
    const policy = rule.split(',').at(-1);
    assert.ok(groups.has(policy) || ['DIRECT', 'REJECT'].includes(policy), rule);
  }
  assert.equal(section('Rule').at(-1), 'FINAL,漏网之鱼');
  // AI 规则排在 Google 前面：Google.list 的 google.com 会先吃掉 Gemini 的 gemini.google.com
  const rules = section('Rule');
  const google = rules.findIndex((r) => r.endsWith(',Google'));
  for (const [i, r] of rules.entries()) if (r.endsWith(',AI')) assert.ok(i < google, r);
  // 隧道只处理 TCP：不接管 IPv6（排除路由只写得了 IPv4），节点不支持 UDP 时拒绝而非直连
  const general = new Map(section('General').map((l) => l.split(/ = (.*)/)));
  assert.equal(general.get('ipv6'), 'false');
  assert.equal(general.get('udp-policy-not-supported-behaviour'), 'REJECT');
  assert.ok(general.get('tun-excluded-routes').split(/,\s*/).includes('224.0.0.0/4'));
});

test('sync-scripts：上游改版找不到修改位置时报错', () => {
  assert.throws(() => patchScript('function main() {}', 'x.js'), /上游脚本可能改版/);
});

test('dumpYaml：输出读回来跟原本一样，节点一行一个，容易误判的字串加引号', () => {
  const config = {
    'mixed-port': 7890,
    ipv6: true,
    dns: { 'nameserver-policy': { 'geosite:cn': ['223.5.5.5'], '+.example.com': 'https://1.1.1.1/dns-query' }, empty: [] },
    proxies: [
      { name: '🇭🇰 飞云 | 2x | 香港 01', type: 'ss', server: 'hk.node', port: 443, 'ws-opts': { path: '/a', headers: { Host: 'x' } } },
      { name: 'a, b: {c} #d', type: 'trojan', password: 'yes' },
    ],
    'proxy-groups': [{ name: '默认代理', type: 'select', proxies: ['DIRECT', '🇭🇰 飞云 | 2x | 香港 01'] }],
    rules: ['RULE-SET,ai,AI', 'MATCH,默认代理'],
    words: ['true', 'No', 'on', 'null', '~', '', '1.5', '0x1F', '2001-12-14', '.inf', '<<', '- a', 'a\u2028b', 'a\u0085b', '\ufeff', 'line\nbreak'],
    nothing: null,
    skipped: undefined,
  };
  const out = dumpYaml(config);
  assert.deepEqual(yaml.load(out), JSON.parse(JSON.stringify(config)));
  assert.match(out, /^ {2}- \{name: "🇭🇰 飞云 \| 2x \| 香港 01", type: ss, server: hk\.node, port: 443, ws-opts: \{path: "\/a", headers: \{Host: x\}\}\}$/m);
  assert.match(out, /^ {2}- name: 默认代理$/m);
  assert.match(out, /^mixed-port: 7890$/m);
  assert.match(out, /^ {2}empty: \[\]$/m);
  assert.ok(!/[\u2028\u0085\ufeff]/.test(out), 'YAML 当成换行或不可打印的字符要转义');
  assert.ok(!out.includes('skipped'));
});

test('Sukka 的 non_ip 规则：DOMAIN / DOMAIN-SUFFIX 并进 mrs，其余留给 classical', () => {
  const { domains, classical } = splitSukkaNonIp([
    'DOMAIN,a.example',
    'DOMAIN-SUFFIX,b.example',
    'DOMAIN-KEYWORD,adserver',
    'DOMAIN-WILDCARD,ads-*.example',
    'IP-CIDR,1.2.3.0/24,no-resolve',
  ]);
  assert.deepEqual(domains, ['a.example', '+.b.example']);
  assert.deepEqual(classical, ['DOMAIN-KEYWORD,adserver', 'DOMAIN-WILDCARD,ads-*.example', 'IP-CIDR,1.2.3.0/24,no-resolve']);
});

test('sync-scripts：jsDelivr 的 /gh/ 地址换成 GitHub 原始文件地址', () => {
  assert.equal(
    githubRawUrlOf('https://fastly.jsdelivr.net/gh/appshubcc/bett-rules@meta/geo/geosite/category-ai-!cn.list'),
    'https://raw.githubusercontent.com/appshubcc/bett-rules/meta/geo/geosite/category-ai-!cn.list',
  );
  assert.equal(githubRawUrlOf('https://cdn.jsdelivr.net/gh/a/b@main/x.txt'), 'https://raw.githubusercontent.com/a/b/main/x.txt');
  assert.equal(githubRawUrlOf('https://example.com/x.txt'), 'https://example.com/x.txt');
});

test('sync-scripts：removeGroups 去掉分流组与开关，还有引用就报错', () => {
  const src = ` * 友情推荐
const o = {
  A: true, // a
  T: true, // t
};
const serviceConfigs = [
  {
    name: 'A',
    rules: ['X,a,A'],
  },
  {
    name: 'T',
    rules: ['X,t,T'],
  },
];
`;
  const out = removeGroups(src, ['T']);
  assert.ok(!out.includes("name: 'T'") && !out.includes('T: true'));
  assert.ok(out.includes("name: 'A'") && out.includes('A: true'));
  assert.throws(() => removeGroups(`${src}rules.push('X,y,T');`, ['T']), /仍有地方引用/);
  assert.throws(() => removeGroups(src, ['Z']), /找不到「Z」/);
});
