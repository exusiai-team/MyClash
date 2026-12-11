// sing-box 原生渲染器：节点转换、规则翻译、组渲染与端到端生成（不需要内核二进制）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import generateSingbox, { convertNode, filterCompatible, parseRule, renderPlan, srsUrl, translateRules } from '../src/renderers/singbox/index.js';

const UUID = '00000000-0000-4000-8000-000000000001';
const ok = (node) => {
  const r = convertNode(node);
  assert.equal(r.ok, true, r.reason);
  return r.outbound;
};
const reason = (node) => {
  const r = convertNode(node);
  assert.equal(r.ok, false, `应当不收：${JSON.stringify(node)}`);
  return r.reason;
};

test('ss：方法、UDP、obfs 插件默认值写明', () => {
  const o = ok({ name: 'a', type: 'ss', server: 'a.invalid', port: 8388, cipher: 'chacha20-poly1305', password: 'p', plugin: 'obfs', 'plugin-opts': { mode: 'tls' } });
  assert.deepEqual(o, {
    type: 'shadowsocks',
    tag: 'a',
    server: 'a.invalid',
    server_port: 8388,
    method: 'chacha20-ietf-poly1305',
    password: 'p',
    plugin: 'obfs-local',
    plugin_opts: 'obfs=tls;obfs-host=bing.com',
    network: 'tcp', // Mihomo 没写 udp: true 就不转发 UDP
  });
  const uot = ok({ name: 'b', type: 'ss', server: 'b.invalid', port: 1, cipher: '2022-blake3-aes-128-gcm', password: 'k', 'udp-over-tcp': true });
  assert.deepEqual(uot.udp_over_tcp, { enabled: true, version: 1 });
  assert.equal(uot.network, undefined);
  const v2 = ok({ name: 'c', type: 'ss', server: 'c.invalid', port: 1, cipher: 'aes-128-gcm', password: 'p', udp: true, plugin: 'v2ray-plugin', 'plugin-opts': { mode: 'websocket', tls: true, path: '/x' } });
  assert.equal(v2.plugin_opts, 'mode=websocket;tls;host=bing.com;path=/x;mux=1');
  assert.match(reason({ name: 'd', type: 'ss', server: 'd', port: 1, cipher: 'aes-128-gcm', password: 'p', plugin: 'shadow-tls', 'plugin-opts': { host: 'x' } }), /plugin/);
  assert.match(reason({ name: 'e', type: 'ss', server: 'e', port: 1, cipher: 'aes-128-ccm', password: 'p' }), /cipher/);
});

test('vmess / vless：TLS、uTLS、REALITY、传输层与证书指纹', () => {
  const vm = ok({
    name: 'vm',
    type: 'vmess',
    server: '192.0.2.1',
    port: 443,
    uuid: UUID,
    alterId: 0,
    cipher: 'auto',
    udp: true,
    tls: true,
    servername: 'sni.invalid',
    'skip-cert-verify': true,
    alpn: ['h2', 'http/1.1'],
    fingerprint: 'AA:'.repeat(31) + 'AA',
    'client-fingerprint': 'firefox',
    network: 'ws',
    'ws-opts': { path: '/ws', headers: { Host: 'h.invalid' }, 'max-early-data': 2048, 'early-data-header-name': 'Sec-WebSocket-Protocol' },
    xudp: true,
  });
  assert.deepEqual(vm.tls, {
    enabled: true,
    server_name: 'sni.invalid',
    insecure: true,
    alpn: ['h2', 'http/1.1'],
    certificate_sha256: [Buffer.alloc(32, 0xaa).toString('base64')],
    utls: { enabled: true, fingerprint: 'firefox' },
  });
  assert.deepEqual(vm.transport, { type: 'ws', path: '/ws', headers: { Host: 'h.invalid' }, max_early_data: 2048, early_data_header_name: 'Sec-WebSocket-Protocol' });
  assert.equal(vm.packet_encoding, 'xudp');
  assert.equal(vm.network, undefined);

  const hu = ok({ name: 'hu', type: 'vmess', server: 'a', port: 80, uuid: UUID, network: 'ws', 'ws-opts': { path: '/u', headers: { Host: 'h' }, 'v2ray-http-upgrade': true } });
  assert.deepEqual(hu.transport, { type: 'httpupgrade', path: '/u', host: 'h' });

  const vl = ok({
    name: 'vl',
    type: 'vless',
    server: 'a.invalid',
    port: 443,
    uuid: UUID,
    flow: 'xtls-rprx-vision',
    tls: true,
    servername: 'www.example.com',
    'reality-opts': { 'public-key': 'pk', 'short-id': 'ab' },
  });
  assert.deepEqual(vl.tls, { enabled: true, server_name: 'www.example.com', reality: { enabled: true, public_key: 'pk', short_id: 'ab' }, utls: { enabled: true, fingerprint: 'chrome' } });
  assert.equal(vl.flow, 'xtls-rprx-vision');

  const h2 = ok({ name: 'h2', type: 'vmess', server: 'a', port: 443, uuid: UUID, tls: true, network: 'h2', 'h2-opts': { host: ['x.invalid'], path: '/p' } });
  assert.deepEqual(h2.transport, { type: 'http', host: ['x.invalid'], path: '/p' });
  const grpc = ok({ name: 'g', type: 'vless', server: 'a', port: 443, uuid: UUID, tls: true, network: 'grpc', 'grpc-opts': { 'grpc-service-name': 's' } });
  assert.deepEqual(grpc.transport, { type: 'grpc', service_name: 's' });

  assert.match(reason({ name: 'x', type: 'vmess', server: 'a', port: 80, uuid: UUID, network: 'http', 'http-opts': { path: ['/'] } }), /network http/);
  assert.match(reason({ name: 'x', type: 'vmess', server: 'a', port: 80, uuid: UUID, network: 'h2' }), /h2 without tls/);
  assert.match(reason({ name: 'x', type: 'vless', server: 'a', port: 443, uuid: UUID, flow: 'xtls-rprx-direct' }), /flow/);
  assert.match(reason({ name: 'x', type: 'vless', server: 'a', port: 443, uuid: UUID, encryption: 'mlkem768x25519plus.native.0rtt.x' }), /encryption/);
  assert.match(reason({ name: 'x', type: 'vless', server: 'a', port: 443, uuid: UUID, network: 'xhttp' }), /network xhttp/);
  assert.match(reason({ name: 'x', type: 'vmess', server: 'a', port: 443, uuid: UUID, tls: true, fingerprint: 'zz' }), /fingerprint/);
});

test('trojan / hysteria2 / tuic / http / socks5', () => {
  const tj = ok({ name: 't', type: 'trojan', server: 'a', port: 443, password: 'p', sni: 's', udp: true, network: 'grpc', 'grpc-opts': { 'grpc-service-name': 'g' } });
  assert.deepEqual(tj.tls, { enabled: true, server_name: 's' });
  assert.match(reason({ name: 't', type: 'trojan', server: 'a', port: 443, password: 'p', 'ss-opts': { enabled: true, method: 'aes-128-gcm' } }), /ss-opts/);

  const hy = ok({ name: 'h', type: 'hysteria2', server: 'a', port: 443, ports: '1000-1010,2000', password: 'p', up: '30 Mbps', down: '1 Gbps', obfs: 'salamander', 'obfs-password': 'o', 'hop-interval': '10-30', sni: 's' });
  assert.deepEqual(hy.server_ports, ['1000:1010', '2000:2000']);
  assert.equal(hy.server_port, undefined);
  assert.equal(hy.up_mbps, 30);
  assert.equal(hy.down_mbps, 1000);
  assert.equal(hy.hop_interval, '10s');
  assert.equal(hy.hop_interval_max, '30s');
  assert.deepEqual(hy.obfs, { type: 'salamander', password: 'o' });
  assert.equal(ok({ name: 'h', type: 'hysteria2', server: 'a', port: 1, password: 'p', up: '10 MB/s' }).up_mbps, 80);

  const tu = ok({ name: 'u', type: 'tuic', server: 'tuic.invalid', port: 443, uuid: UUID, password: 'p', ip: '192.0.2.5', 'heartbeat-interval': 10000, 'reduce-rtt': true, 'udp-relay-mode': 'quic', 'congestion-controller': 'bbr', alpn: ['h3'], 'max-open-streams': 100 });
  assert.equal(tu.server, '192.0.2.5');
  assert.equal(tu.tls.server_name, 'tuic.invalid');
  assert.equal(tu.heartbeat, '10000ms');
  assert.equal(tu.zero_rtt_handshake, true);
  assert.match(reason({ name: 'u', type: 'tuic', server: 'a', port: 1, token: 't' }), /v4/);

  const hp = ok({ name: 'p', type: 'http', server: 'a', port: 8080, username: 'u', password: 'p', tls: true, sni: 's', headers: { 'X-A': 1 } });
  assert.deepEqual(hp.headers, { 'X-A': '1' });
  assert.equal(hp.tls.server_name, 's');
  const s5 = ok({ name: 's', type: 'socks5', server: 'a', port: 1080, udp: true });
  assert.deepEqual(s5, { type: 'socks', tag: 's', server: 'a', server_port: 1080, version: '5' });
  assert.match(reason({ name: 's', type: 'socks5', server: 'a', port: 1080, tls: true }), /tls/);
});

test('通用拨号字段与字段白名单', () => {
  const o = ok({ name: 'a', type: 'ss', server: 'a', port: 1, cipher: 'aes-128-gcm', password: 'p', 'dialer-proxy': 'relay', tfo: true, mptcp: true, 'ip-version': 'ipv6', 'interface-name': 'eth0', 'routing-mark': 255, _bestip: 'HK|home', 'myclash-ipv6-entry': true });
  assert.equal(o.detour, 'relay');
  assert.equal(o.tcp_fast_open, true);
  assert.equal(o.tcp_multi_path, true);
  assert.equal(o.bind_interface, 'eth0');
  assert.equal(o.routing_mark, 255);
  assert.deepEqual(o.domain_resolver, { server: 'dns-direct', strategy: 'ipv6_only' });
  assert.equal(ok({ name: 'd', type: 'direct', 'ip-version': 'ipv4-prefer' }).domain_resolver.strategy, 'prefer_ipv4');
  // 不认识的字段：没开的忽略，开了的不收（不悄悄丢参数）
  ok({ name: 'a', type: 'ss', server: 'a', port: 1, cipher: 'aes-128-gcm', password: 'p', 'some-new-option': false });
  assert.match(reason({ name: 'a', type: 'ss', server: 'a', port: 1, cipher: 'aes-128-gcm', password: 'p', 'some-new-option': true }), /unsupported field some-new-option/);
  assert.match(reason({ name: 'a', type: 'ssr', server: 'a', port: 1 }), /unsupported type ssr/);
  assert.match(reason({ name: 'a', type: 'ss', server: 'a', port: 70000, cipher: 'aes-128-gcm', password: 'p' }), /port/);
});

test('不收的原因不带服务器、密码等内容', () => {
  const secret = 'S3cr3t-P4ss';
  const nodes = [
    { name: 'n1', type: 'ssr', server: 'secret.host.invalid', port: 1, password: secret },
    { name: 'n2', type: 'vmess', server: 'secret.host.invalid', port: 1, uuid: secret, network: 'kcp' },
    { name: 'n3', type: 'ss', server: 'secret.host.invalid', port: 1, cipher: secret, password: secret },
  ];
  for (const n of nodes) {
    const r = reason(n);
    assert.ok(!r.includes(secret) && !r.includes('secret.host'), r);
  }
  assert.throws(
    () => generateSingbox({ proxies: nodes }),
    (e) => /没有可用的节点（共 3 个/.test(e.message) && !e.message.includes(secret) && !e.message.includes('secret.host'),
  );
});

test('剔除节点时连带剔除 dialer-proxy 指向它的节点（多层）', () => {
  const base = { type: 'ss', server: 'a', port: 1, cipher: 'aes-128-gcm', password: 'p' };
  const r = filterCompatible([
    { name: 'bad', type: 'ssr', server: 'a', port: 1 },
    { ...base, name: 'l1', 'dialer-proxy': 'bad' },
    { ...base, name: 'l2', 'dialer-proxy': 'l1' },
    { ...base, name: 'free', 'dialer-proxy': 'some-group' },
    { ...base, name: 'plain' },
  ]);
  assert.deepEqual(
    r.kept.map((n) => n.name),
    ['free', 'plain'],
  );
  assert.equal(r.skipped, 3);
});

test('规则解析：逻辑规则、选项与目标', () => {
  const quic = 'AND,((NETWORK,UDP),(DST-PORT,443),(NOT,((OR,((RULE-SET,cn),(RULE-SET,cn_ip,no-resolve)))))),REJECT';
  const { matcher, target } = parseRule(quic);
  assert.equal(target, 'REJECT');
  assert.equal(matcher.type, 'AND');
  assert.deepEqual(matcher.children[2].children[0].children[1], { type: 'RULE-SET', value: 'cn_ip', options: ['no-resolve'] });
  assert.deepEqual(parseRule('RULE-SET,private_ip,DIRECT,no-resolve'), { matcher: { type: 'RULE-SET', value: 'private_ip', options: ['no-resolve'] }, target: 'DIRECT' });

  const providers = { cn: { behavior: 'domain' }, cn_ip: { behavior: 'ipcidr' }, private_ip: { behavior: 'ipcidr' } };
  const resolveTarget = (t) => (t === 'REJECT' ? { action: 'reject' } : t === 'PASS' ? null : { action: 'route', outbound: t });
  const out = translateRules(
    [quic, 'RULE-SET,private_ip,DIRECT,no-resolve', 'DST-PORT,8080-8880/22,A', 'DOMAIN,x.com,PASS', 'RULE-SET,cn_ip,直连', 'IP-CIDR,1.1.1.1/32,B', 'MATCH,漏网之鱼', 'NETWORK,UDP,REJECT'],
    { providers, resolveTarget },
  );
  assert.deepEqual(out.rules[0], {
    type: 'logical',
    mode: 'and',
    rules: [{ network: ['udp'] }, { port: [443] }, { type: 'logical', mode: 'or', rules: [{ rule_set: ['cn'] }, { rule_set: ['cn_ip'] }], invert: true }],
    action: 'reject',
  });
  assert.deepEqual(out.rules[2], { port: [22], port_range: ['8080:8880'], action: 'route', outbound: 'A' });
  // no-resolve 的 IP 规则不解析；第一条要解析的 IP 规则前插 resolve，只插一次；PASS 跳过；MATCH 之后不再翻译
  assert.deepEqual(
    out.rules.map((r) => r.action),
    ['reject', 'route', 'route', 'resolve', 'route', 'route'],
  );
  assert.equal(out.final, '漏网之鱼');
  assert.deepEqual([...out.ruleSets].sort(), ['cn', 'cn_ip', 'private_ip']);
  assert.throws(() => translateRules(['GEOIP,CN,DIRECT'], { providers, resolveTarget }), /不支持的规则类型：GEOIP/);
  assert.throws(() => translateRules(['RULE-SET,nope,DIRECT'], { providers, resolveTarget }), /不存在的规则源/);
});

test('组渲染：排除条件、默认选项、内置策略、fallback / balance', () => {
  const plan = {
    nodes: [
      { name: 'n1', type: 'ss', server: 'a', port: 1, cipher: 'aes-128-gcm', password: 'p' },
      { name: 'n2 x3', type: 'ss', server: 'a', port: 2, cipher: 'aes-128-gcm', password: 'p' },
      { name: 'h1', type: 'http', server: 'a', port: 3 },
    ],
    groups: [
      { name: '默认代理', kind: 'select', members: ['auto', 'fb', 'lb', 'DIRECT'], defaultSelected: 'fb' },
      { name: 'auto', kind: 'latency', members: ['n1', 'n2 x3', 'h1', 'DIRECT'], url: 'https://t.invalid/generate_204', interval: 300, tolerance: 50, exclude: { types: ['direct', 'http', 'socks5'], pattern: 'x3' } },
      { name: 'fb', kind: 'fallback', members: ['n1', 'n2 x3'], interval: 60 },
      { name: 'lb', kind: 'balance', members: ['n1', 'n2 x3'] },
      { name: 'ad', kind: 'select', members: ['REJECT', 'REJECT-DROP', 'PASS', 'DIRECT'] },
    ],
    rules: ['DOMAIN,ad.invalid,ad', 'MATCH,默认代理'],
    providers: {},
  };
  const cfg = renderPlan(plan);
  const byTag = new Map(cfg.outbounds.map((o) => [o.tag, o]));
  assert.deepEqual(byTag.get('默认代理'), { type: 'selector', tag: '默认代理', outbounds: ['auto', 'fb', 'lb', 'DIRECT'], default: 'fb' });
  assert.deepEqual(byTag.get('auto'), { type: 'urltest', tag: 'auto', outbounds: ['n1'], url: 'https://t.invalid/generate_204', interval: '300s', tolerance: 50 });
  assert.equal(byTag.get('fb').tolerance, 30000);
  assert.equal(byTag.get('fb').interval, '60s');
  assert.equal(byTag.get('lb').type, 'urltest');
  assert.deepEqual(byTag.get('ad').outbounds, ['REJECT', 'DIRECT']);
  assert.equal(byTag.get('REJECT').type, 'block');
  assert.equal(cfg.route.final, '默认代理');
  assert.equal(cfg.route.rule_set.length, 0);
  // 没有规则源时 DNS 不引用不存在的规则集
  assert.ok(cfg.dns.rules.every((r) => !r.rule_set));
});

const U = UUID;
const sampleConfig = () => ({
  proxies: [
    { name: '🇭🇰 香港 01', type: 'ss', server: 'hk.invalid', port: 8388, cipher: 'aes-128-gcm', password: 'p', udp: true, _bestip: 'HK|home' },
    { name: '🇯🇵 日本 01', type: 'vmess', server: '192.0.2.10', port: 443, uuid: U, tls: true, servername: 'jp.invalid', network: 'ws', 'ws-opts': { path: '/ws' }, udp: true, 'myclash-ai-chain': true },
    { name: '🇺🇸 美国 01', type: 'vless', server: 'us.invalid', port: 443, uuid: U, flow: 'xtls-rprx-vision', tls: true, servername: 'www.example.com', 'reality-opts': { 'public-key': 'pk', 'short-id': '01' }, 'myclash-ipv6-entry': true },
    { name: '🇸🇬 新加坡 01', type: 'trojan', server: 'sg.invalid', port: 443, password: 'p', sni: 'sg.invalid' },
    { name: '🇹🇼 台湾 01', type: 'hysteria2', server: 'tw.invalid', port: 443, password: 'p', up: 50, down: 100 },
    { name: '🇹🇼 台湾 02 家宽', type: 'tuic', server: 'tw2.invalid', port: 443, uuid: U, password: 'p' },
    { name: '🇺🇸 美国 02 x3', type: 'http', server: '198.51.100.2', port: 8080 },
    { name: '🇺🇸 美国 03', type: 'socks5', server: '198.51.100.3', port: 1080 },
    { name: '🇭🇰 香港 02', type: 'ssr', server: 'x.invalid', port: 1 },
  ],
  'myclash-ai-chain-groups': ['香港'],
});

/** 配置里所有出站引用都能找到出站；所有 rule_set 引用都有定义 */
function assertConsistent(cfg) {
  const tags = new Set(cfg.outbounds.map((o) => o.tag));
  assert.equal(tags.size, cfg.outbounds.length, '出站 tag 重复');
  for (const o of cfg.outbounds) {
    for (const m of o.outbounds ?? []) assert.ok(tags.has(m), `${o.tag} 的成员 ${m} 不存在`);
    if (o.default) assert.ok(o.outbounds.includes(o.default));
    if (o.detour) assert.ok(tags.has(o.detour), `${o.tag} 的 detour ${o.detour} 不存在`);
  }
  const ruleSets = new Set(cfg.route.rule_set.map((r) => r.tag));
  const walk = (rules, fn) =>
    rules.forEach((r) => {
      fn(r);
      if (r.rules) walk(r.rules, fn);
    });
  walk(cfg.route.rules, (r) => {
    if (r.outbound) assert.ok(tags.has(r.outbound), `规则出站 ${r.outbound} 不存在`);
    for (const id of r.rule_set ?? []) assert.ok(ruleSets.has(id), `规则集 ${id} 未定义`);
  });
  walk(cfg.dns.rules, (r) => {
    for (const id of r.rule_set ?? []) assert.ok(ruleSets.has(id), `DNS 规则集 ${id} 未定义`);
  });
  assert.ok(tags.has(cfg.route.final));
  const dnsTags = new Set(cfg.dns.servers.map((s) => s.tag));
  for (const s of cfg.dns.servers) if (s.detour) assert.ok(tags.has(s.detour));
  for (const r of cfg.dns.rules) if (r.server) assert.ok(dnsTags.has(r.server));
  assert.ok(dnsTags.has(cfg.route.default_domain_resolver));
}

test('端到端：生成原生配置，内部元数据不外泄，链式复制品经中转组', () => {
  const { config: cfg, skipped, sourceNodeCount } = generateSingbox(sampleConfig());
  assert.equal(skipped, 1);
  // 8 个兼容节点；直连节点与链式复制品不计入
  assert.equal(sourceNodeCount, 8);
  assertConsistent(cfg);
  const text = JSON.stringify(cfg);
  assert.ok(!/_bestip|myclash-/.test(text), '内部元数据不应出现在输出里');
  assert.ok(!text.includes('香港 02'), '不兼容节点不应出现在任何组里');
  const chained = cfg.outbounds.filter((o) => o.tag.startsWith('🔗 '));
  assert.ok(chained.length >= 2);
  for (const o of chained) assert.equal(o.detour, 'AI链式代理');
  // IPv6 组的节点只用 IPv6 连
  assert.equal(cfg.outbounds.find((o) => o.tag === '🇺🇸 美国 01').domain_resolver?.strategy, 'ipv6_only');
  // 规则集都指向规则分支的 srs
  for (const rs of cfg.route.rule_set) {
    assert.equal(rs.url, srsUrl(rs.tag));
    assert.ok(rs.url.startsWith('https://cdn.jsdmirror.com/gh/exusiai-team/MyClash@rules/singbox/'));
    assert.equal(rs.format, 'binary');
  }
  assert.equal(srsUrl('geolocation-!cn'), 'https://cdn.jsdmirror.com/gh/exusiai-team/MyClash@rules/singbox/geolocation-!cn.srs');
  // 1.14+ 要显式 HTTP 客户端；1.12+ 要默认域名解析器；auto_redirect 只能用于 Linux，不输出
  assert.equal(cfg.route.default_http_client, cfg.http_clients[0].tag);
  assert.ok(cfg.route.default_domain_resolver);
  assert.ok(cfg.inbounds.every((i) => !('auto_redirect' in i) && !('stack' in i)));
  assert.ok(cfg.dns.servers.some((s) => s.type === 'fakeip'));
  assert.equal(cfg.experimental.cache_file.store_fakeip, true);
});

test('端到端：只有直连可用的订阅也报错（规划需要节点）', () => {
  assert.throws(() => generateSingbox({ proxies: [] }), /没有可用的节点（共 0 个）/);
});
