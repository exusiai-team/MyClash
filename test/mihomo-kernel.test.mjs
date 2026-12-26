// Mihomo 配置对照内核文档：不输出已弃用、已删除或不起作用的写法；设了 MIHOMO_ALPHA 时再用真实内核 mihomo -t 检查。
// MIHOMO_ALPHA 指向 Prerelease-Alpha 官方二进制，版本须与 config/engines.json 的 mihomo 一致（配置不兼顾正式版）；没设就跳过内核部分。
// （MIHOMO 是规则构建用的正式版，见 test/rules-build.test.mjs。）
// 节点全是脱敏的模拟数据；-t 只解析配置，不启动 TUN、不改系统路由、不下载规则集。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import generateMihomo, { generateMihomoResult } from '../src/renderers/mihomo/index.js';
import { dumpYaml } from '../src/parse.js';
import { NODE_FAKE_IP_FILTER } from '../src/renderers/mihomo/dns.js';

const BIN = process.env.MIHOMO_ALPHA;
const skip = !BIN || !existsSync(BIN) ? 'MIHOMO_ALPHA 未设置或文件不存在' : false;
const engines = JSON.parse(readFileSync(new URL('../config/engines.json', import.meta.url), 'utf8'));
const UUID = '00000000-0000-4000-8000-000000000001';

function sample() {
  return {
    proxies: [
      { name: '🇭🇰 香港 01', type: 'ss', server: 'hk.example.invalid', port: 8388, cipher: '2022-blake3-aes-128-gcm', password: 'AAAAAAAAAAAAAAAAAAAAAA==', udp: true },
      { name: '🇯🇵 日本 01', type: 'vmess', server: '192.0.2.10', port: 443, uuid: UUID, alterId: 0, cipher: 'auto', tls: true, servername: 'jp.example.invalid', network: 'ws', 'ws-opts': { path: '/ws' }, 'client-fingerprint': 'chrome' },
      { name: '🇺🇸 美国 01', type: 'vless', server: 'us.example.invalid', port: 443, uuid: UUID, flow: 'xtls-rprx-vision', tls: true, servername: 'www.example.com', 'reality-opts': { 'public-key': 'jNXHt1yRo0vDuchQlIP6Z0ZvjT3KtzVI-T4E7RoLJS0', 'short-id': '01ab' }, 'client-fingerprint': 'chrome', 'myclash-ipv6-entry': true },
      { name: '🇸🇬 新加坡 01', type: 'trojan', server: 'sg.example.invalid', port: 443, password: 'p', sni: 'sg.example.invalid', udp: true },
      { name: '🇸🇬 新加坡 02', type: 'anytls', server: 'sg2.example.invalid', port: 443, password: 'p', sni: 'sg2.example.invalid', 'client-fingerprint': 'chrome' },
      { name: '🇹🇼 台湾 01', type: 'hysteria2', server: 'tw.example.invalid', port: 443, password: 'p', obfs: 'salamander', 'obfs-password': 'o', sni: 'tw.example.invalid' },
      { name: '🇹🇼 台湾 02 家宽', type: 'tuic', server: 'tw2.example.invalid', port: 443, uuid: UUID, password: 'p', alpn: ['h3'], 'congestion-controller': 'bbr' },
      { name: '🇺🇸 美国 02 2x', type: 'http', server: '198.51.100.2', port: 8080, username: 'u', password: 'p' },
      { name: '🇺🇸 美国 03', type: 'socks5', server: '198.51.100.3', port: 1080, udp: true },
      { name: '🇭🇰 香港 02 ssr', type: 'ssr', server: '203.0.113.9', port: 1, cipher: 'aes-128-cfb', password: 'p', protocol: 'origin', obfs: 'plain' },
    ],
    // fake-ip-filter：前两条跟节点域名有关，最后一条无关
    dns: { nameserver: ['10.0.0.53'], 'nameserver-policy': { 'hk.example.invalid': '10.0.0.54' }, 'fake-ip-filter': ['+.hk.example.invalid', '*.example.invalid', 'other.example'] },
    'myclash-ai-chain-groups': ['台湾'],
  };
}

test('Mihomo：不输出已弃用、已删除或不起作用的写法（对照 Meta-Docs 与 Prerelease-Alpha 源码）', () => {
  const config = generateMihomo(sample());
  // v1.19.27 起删除，改在节点上写 client-fingerprint
  assert.ok(!('global-client-fingerprint' in config));
  // fallback-filter.geosite 已弃用；本配置也不用 fallback
  for (const key of ['fallback', 'fallback-filter']) assert.ok(!(key in config.dns), `dns.${key}`);
  // sniffer 的旧写法（sniffing + 全局 ports）会打 Deprecated 警告
  for (const key of ['sniffing', 'ports']) assert.ok(!(key in config.sniffer), `sniffer.${key}`);
  // TUN 的 inet4/6-route-* 是「即将废弃」的旧写法；endpoint-independent-nat 自 v1.19.10 起不再被读取
  for (const key of ['inet4-route-address', 'inet6-route-address', 'inet4-route-exclude-address', 'inet6-route-exclude-address', 'endpoint-independent-nat']) {
    assert.ok(!(key in config.tun), `tun.${key}`);
  }
  const groupNames = new Set(config['proxy-groups'].map((g) => g.name));
  for (const g of config['proxy-groups']) {
    // 组里的 interface-name、routing-mark 已弃用，要写在节点上
    for (const key of ['interface-name', 'routing-mark']) assert.ok(!(key in g), `${g.name}.${key}`);
    // empty-fallback 只能填节点（含 REJECT 等内置），不能填组
    if (g['empty-fallback'] !== undefined) assert.ok(!groupNames.has(g['empty-fallback']), g.name);
  }
  // mrs 只支持 domain / ipcidr
  for (const [name, p] of Object.entries(config['rule-providers'])) {
    if (p.format === 'mrs') assert.ok(['domain', 'ipcidr'].includes(p.behavior), name);
  }
});

test('Mihomo：相邻同目标的零散规则收成 inline 规则集，fake-ip-filter 只引用 domain 规则集、节点域名条目收进 inline 规则集（对照 Prerelease-Alpha 文档）', () => {
  const config = generateMihomo(sample());
  const providers = config['rule-providers'];
  // 不再留下相邻、同目标、可收拢的零散规则
  const simple = /^(DOMAIN|DOMAIN-SUFFIX|DOMAIN-KEYWORD|DOMAIN-WILDCARD|PROCESS-NAME|PROCESS-NAME-WILDCARD|PROCESS-PATH|PROCESS-PATH-WILDCARD),[^,]+,[^,]+$/;
  config.rules.forEach((rule, i) => {
    const next = config.rules[i + 1];
    if (next && simple.test(rule) && simple.test(next)) assert.notEqual(rule.split(',')[2], next.split(',')[2], `${rule} / ${next}`);
  });
  // 引用的规则集都存在；inline 规则集都有人用
  const used = new Set([...config.rules, ...config.dns['fake-ip-filter']].filter((r) => r.startsWith('RULE-SET,')).map((r) => r.split(',')[1]));
  for (const name of used) assert.ok(name in providers, name);
  for (const [name, p] of Object.entries(providers)) {
    if (p.type !== 'inline') continue;
    assert.ok(used.has(name), name);
    assert.ok(['domain', 'classical'].includes(p.behavior) && p.payload.length > 0, name);
  }
  // fake-ip-filter 的 RULE-SET 只引用 domain 行为（classical 会打警告，ipcidr 报错）；最后一条 MATCH,fake-ip
  const filter = config.dns['fake-ip-filter'];
  for (const line of filter.slice(0, -1)) assert.equal(providers[line.split(',')[1]]?.behavior, 'domain', line);
  // 机场给节点域名的条目原样（Clash 通配写法）放进 inline 规则集，跟节点无关的不收
  assert.deepEqual(providers[NODE_FAKE_IP_FILTER], { type: 'inline', behavior: 'domain', payload: ['+.hk.example.invalid', '*.example.invalid'] });
  assert.ok(filter.includes(`RULE-SET,${NODE_FAKE_IP_FILTER},real-ip`));
});

function run(args, cwd) {
  const r = spawnSync(BIN, args, { cwd, encoding: 'utf8', timeout: 60_000 });
  if (r.error) throw r.error;
  return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

test('MIHOMO_ALPHA 是 config/engines.json 钉的 Prerelease-Alpha', { skip }, () => {
  const out = run(['-v']).out;
  assert.equal(/\b(alpha-[0-9a-f]{7,})\b/.exec(out)?.[1], engines.mihomo, out);
});

test('mihomo -t 通过，日志没有 warning / error / deprecated', { skip }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'mihomo-check-'));
  try {
    const version = run(['-v'], dir).out.split('\n')[0].trim();
    const file = join(dir, 'config.yaml');
    // 混进几个内核会拒收的节点（任一个都让整份配置解析失败）：应剔除计数，其余照常通过
    const input = sample();
    const at = { server: 'bad.example.invalid', port: 443 };
    input.proxies.push(
      { ...at, name: '🇭🇰 坏 类型', type: 'juicity', uuid: UUID, password: 'p' },
      { ...at, name: '🇭🇰 坏 密钥', type: 'ss', cipher: '2022-blake3-aes-256-gcm', password: 'AAAAAAAAAAAAAAAAAAAAAA==' },
      { ...at, name: '🇺🇸 坏 flow', type: 'vless', uuid: UUID, tls: true, flow: 'xtls-rprx-direct' },
      { ...at, name: '🇺🇸 坏 short-id', type: 'vless', uuid: UUID, tls: true, 'reality-opts': { 'public-key': 'jNXHt1yRo0vDuchQlIP6Z0ZvjT3KtzVI-T4E7RoLJS0', 'short-id': 'abc' } },
      { ...at, name: '🇹🇼 坏 obfs', type: 'hysteria2', password: 'p', obfs: 'none' },
      { name: '🇯🇵 坏 缺端口', type: 'trojan', server: 'bad.example.invalid', password: 'p' },
    );
    const { config, skipped } = generateMihomoResult(input);
    assert.equal(skipped, 6);
    assert.ok(!config.proxies.some((p) => p.name.includes('坏')));
    assert.ok(config.proxies.some((p) => p['dialer-proxy']), '样本要走到 AI 链式复制品');
    writeFileSync(file, dumpYaml(config));
    const r = run(['-t', '-d', dir, '-f', file], dir);
    assert.equal(r.code, 0, `${version}\n${r.out}`);
    assert.match(r.out, /test is successful/, `${version}\n${r.out}`);
    assert.doesNotMatch(r.out, /level=(warn|warning|error|fatal)\b|deprecated/i, `${version}\n${r.out}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
