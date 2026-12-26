// sing-box 原生渲染器：节点转换、规则翻译、组渲染与端到端生成（不需要内核二进制）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LAN_SOURCE_CIDRS } from '../src/policies/lan.js';
import generateSingbox, { convertNode, filterCompatible, mergeAdjacentRules, parseRule, renderPlan, ruleSetEntries, srsUrl, SRS_BASE_URL, translateRules } from '../src/renderers/singbox/index.js';

const UUID = '00000000-0000-4000-8000-000000000001';
const PK = 'jNXHt1yRo0vDuchQlIP6Z0ZvjT3KtzVI-T4E7RoLJS0';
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
  const uot = ok({ name: 'b', type: 'ss', server: 'b.invalid', port: 1, cipher: '2022-blake3-aes-128-gcm', password: 'AAAAAAAAAAAAAAAAAAAAAA==', 'udp-over-tcp': true });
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
    // 同 Mihomo：ws 的 ALPN 固定 http/1.1
    alpn: ['http/1.1'],
    certificate_sha256: [Buffer.alloc(32, 0xaa).toString('base64')],
    utls: { enabled: true, fingerprint: 'firefox' },
  });
  assert.deepEqual(vm.transport, { type: 'ws', path: '/ws', headers: { Host: 'h.invalid' }, max_early_data: 2048, early_data_header_name: 'Sec-WebSocket-Protocol' });
  assert.equal(vm.packet_encoding, 'xudp');
  assert.equal(vm.network, undefined);

  const hu = ok({ name: 'hu', type: 'vmess', server: 'a', port: 80, uuid: UUID, network: 'ws', 'ws-opts': { path: '/u', headers: { Host: 'h' }, 'v2ray-http-upgrade': true } });
  assert.deepEqual(hu.transport, { type: 'httpupgrade', path: '/u', host: 'h' });
  // 没写 servername 时拿 Host 头当 SNI
  assert.equal(ok({ name: 'sn', type: 'vless', server: '192.0.2.9', port: 443, uuid: UUID, tls: true, network: 'ws', 'ws-opts': { headers: { Host: 'h.invalid' } } }).tls.server_name, 'h.invalid');

  const vl = ok({
    name: 'vl',
    type: 'vless',
    server: 'a.invalid',
    port: 443,
    uuid: UUID,
    flow: 'xtls-rprx-vision',
    tls: true,
    servername: 'www.example.com',
    'reality-opts': { 'public-key': PK, 'short-id': 'ab' },
  });
  assert.deepEqual(vl.tls, { enabled: true, server_name: 'www.example.com', reality: { enabled: true, public_key: PK, short_id: 'ab' }, utls: { enabled: true, fingerprint: 'chrome' } });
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
  assert.equal(reason({ name: 'x', type: 'vmess', server: 'a', port: 443, uuid: UUID, tls: true, fingerprint: 'ab'.repeat(31) }), 'invalid fingerprint');

  // Xboard 给 vless 也写 alterId: 0、cipher: auto；Mihomo 的 VlessOption 没有这两个字段，忽略
  const xb = ok({ name: 'xb', type: 'vless', server: 'a.invalid', port: 443, uuid: UUID, alterId: 0, cipher: 'auto', udp: true, tls: true, servername: 's.invalid', 'skip-cert-verify': false, 'client-fingerprint': 'chrome', flow: null, network: 'ws', 'ws-opts': { path: '/v', headers: { Host: 'h.invalid' } } });
  assert.deepEqual(xb, {
    type: 'vless',
    tag: 'xb',
    server: 'a.invalid',
    server_port: 443,
    uuid: UUID,
    tls: { enabled: true, server_name: 's.invalid', utls: { enabled: true, fingerprint: 'chrome' }, alpn: ['http/1.1'] },
    transport: { type: 'ws', path: '/v', headers: { Host: 'h.invalid' } },
  });
});

test('trojan / hysteria2 / tuic / http / socks5', () => {
  const tj = ok({ name: 't', type: 'trojan', server: 'a', port: 443, password: 'p', sni: 's', udp: true, network: 'grpc', 'grpc-opts': { 'grpc-service-name': 'g' } });
  assert.deepEqual(tj.tls, { enabled: true, server_name: 's' });
  assert.match(reason({ name: 't', type: 'trojan', server: 'a', port: 443, password: 'p', 'ss-opts': { enabled: true, method: 'aes-128-gcm' } }), /ss-opts/);
  // 整张证书指纹 → certificate_sha256（1.15.0-alpha.7 起）；sing-box 不许它与 certificate / certificate_path 同时出现
  assert.deepEqual(ok({ name: 'x', type: 'trojan', server: 'a', port: 443, password: 'p', fingerprint: 'ab'.repeat(32) }).tls.certificate_sha256, [Buffer.alloc(32, 0xab).toString('base64')]);
  assert.equal(reason({ name: 'x', type: 'trojan', server: 'a', port: 443, password: 'p', fingerprint: 'ab'.repeat(32), ca: 'ca.pem' }), 'fingerprint with ca');

  const hy = ok({ name: 'h', type: 'hysteria2', server: 'a', port: 443, ports: '1000-1010,2000', password: 'p', up: '30 Mbps', down: '1 Gbps', obfs: 'salamander', 'obfs-password': 'o', 'hop-interval': '10-30', sni: 's' });
  assert.deepEqual(hy.server_ports, ['1000:1010', '2000:2000']);
  assert.equal(hy.server_port, undefined);
  assert.equal(hy.up_mbps, 30);
  assert.equal(hy.down_mbps, 1000);
  assert.equal(hy.hop_interval, '10s');
  assert.equal(hy.hop_interval_max, '30s');
  assert.deepEqual(hy.obfs, { type: 'salamander', password: 'o' });
  assert.equal(ok({ name: 'h', type: 'hysteria2', server: 'a', port: 1, password: 'p', up: '10 MB/s' }).up_mbps, 80);
  // gecko 混淆与 BBR 档位（1.14.0）
  const gk = ok({ name: 'g', type: 'hysteria2', server: 'a', port: 1, password: 'p', obfs: 'gecko', 'obfs-password': 'o', 'obfs-min-packet-size': 600, 'obfs-max-packet-size': 1100, 'bbr-profile': 'aggressive' });
  assert.deepEqual(gk.obfs, { type: 'gecko', password: 'o', min_packet_size: 600, max_packet_size: 1100 });
  assert.equal(gk.bbr_profile, 'aggressive');
  assert.deepEqual(ok({ name: 's', type: 'hysteria2', server: 'a', port: 1, password: 'p', obfs: 'salamander', 'obfs-password': 'o', 'obfs-min-packet-size': 600 }).obfs, { type: 'salamander', password: 'o' });
  assert.equal(reason({ name: 'g', type: 'hysteria2', server: 'a', port: 1, password: 'p', 'bbr-profile': 'turbo' }), 'unsupported bbr-profile');
  assert.equal(reason({ name: 'g', type: 'hysteria2', server: 'a', port: 1, password: 'p', obfs: 'gecko', 'obfs-password': 'o', 'obfs-max-packet-size': -1 }), 'invalid obfs-max-packet-size');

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

test('anytls：TLS 必开、会话参数换成时长、UDP 与 TFO 的差异', () => {
  const at = ok({ name: 'at', type: 'anytls', server: 'at.invalid', port: 443, password: 'p', udp: true, sni: 's.invalid', 'skip-cert-verify': true, 'client-fingerprint': 'chrome', alpn: ['h2'], 'idle-session-check-interval': 30, 'idle-session-timeout': 60, 'min-idle-session': 2, 'client-metadata': 'm' });
  assert.deepEqual(at, {
    type: 'anytls',
    tag: 'at',
    server: 'at.invalid',
    server_port: 443,
    password: 'p',
    idle_session_check_interval: '30s',
    idle_session_timeout: '60s',
    min_idle_session: 2,
    client_metadata: 'm',
    tls: { enabled: true, server_name: 's.invalid', insecure: true, alpn: ['h2'], utls: { enabled: true, fingerprint: 'chrome' } },
  });
  // 没写 sni 时 sing-box 与 Mihomo 都拿 server 当 SNI
  assert.deepEqual(ok({ name: 'b', type: 'anytls', server: 'b.invalid', port: 1, password: 'p', udp: true }).tls, { enabled: true });
  // sing-box 的 anytls 拒绝 tcp_fast_open，TFO 只是省一次往返，丢掉；其他拨号字段照常
  const tfo = ok({ name: 'c', type: 'anytls', server: 'c', port: 1, password: 'p', udp: true, tfo: true, 'dialer-proxy': 'relay' });
  assert.equal(tfo.tcp_fast_open, undefined);
  assert.equal(tfo.detour, 'relay');
  // sing-box 的 anytls 总会转发 UDP（UoT），表达不了 Mihomo 的「没开 UDP」
  assert.equal(reason({ name: 'd', type: 'anytls', server: 'd', port: 1, password: 'p' }), 'anytls without udp');
  assert.equal(reason({ name: 'e', type: 'anytls', server: 'e', port: 1, udp: true }), 'missing password');
  assert.equal(reason({ name: 'f', type: 'anytls', server: 'f', port: 1, password: 'p', udp: true, 'disable-reuse': true }), 'unsupported field disable-reuse');
  assert.equal(reason({ name: 'g', type: 'anytls', server: 'g', port: 1, password: 'p', udp: true, 'shadow-tls-opts': { password: 'x' } }), 'unsupported field shadow-tls-opts');
  assert.equal(reason({ name: 'h', type: 'anytls', server: 'h', port: 1, password: 'p', udp: true, 'idle-session-timeout': 'soon' }), 'invalid idle-session-timeout');
});

test('snell：v4（v5 按 v4）带 obfs、v6 带 mode 与 userkey，其他版本不收', () => {
  const v4 = ok({ name: 's4', type: 'snell', server: 's.invalid', port: 443, psk: 'k', version: 4, udp: true, reuse: true, 'obfs-opts': { mode: 'http' } });
  assert.deepEqual(v4, { type: 'snell', tag: 's4', server: 's.invalid', server_port: 443, version: 4, psk: 'k', reuse: true, obfs_mode: 'http', obfs_host: 'bing.com' });
  const v5 = ok({ name: 's5', type: 'snell', server: 's.invalid', port: 443, psk: 'k', version: 5, 'obfs-opts': { mode: 'tls', host: 'h.invalid' } });
  assert.deepEqual([v5.version, v5.obfs_mode, v5.obfs_host, v5.network], [4, 'tls', 'h.invalid', 'tcp']);
  const v6 = ok({ name: 's6', type: 'snell', server: 's.invalid', port: 443, psk: 'twelve-bytes', version: 6, userkey: 'u', mode: 'unshaped', udp: true, 'client-fingerprint': 'chrome' });
  assert.deepEqual(v6, { type: 'snell', tag: 's6', server: 's.invalid', server_port: 443, version: 6, psk: 'twelve-bytes', userkey: 'u', mode: 'unshaped' });
  // Mihomo 不写 version 按 v1；v1–v3 sing-box 没有
  assert.equal(reason({ name: 'a', type: 'snell', server: 'a', port: 1, psk: 'k' }), 'unsupported snell version');
  assert.equal(reason({ name: 'a', type: 'snell', server: 'a', port: 1, psk: 'k', version: 3 }), 'unsupported snell version');
  assert.equal(reason({ name: 'a', type: 'snell', server: 'a', port: 1, version: 4 }), 'missing psk');
  assert.equal(reason({ name: 'a', type: 'snell', server: 'a', port: 1, psk: 'k', version: 4, userkey: 'u' }), 'userkey without snell v6');
  assert.equal(reason({ name: 'a', type: 'snell', server: 'a', port: 1, psk: 'k', version: 4, 'obfs-opts': { mode: 'shadow-tls', password: 'x' } }), 'unsupported obfs-opts.password');
  assert.equal(reason({ name: 'a', type: 'snell', server: 'a', port: 1, psk: 'k', version: 4, 'obfs-opts': { mode: 'restls' } }), 'unsupported obfs-opts.mode');
  assert.equal(reason({ name: 'a', type: 'snell', server: 'a', port: 1, psk: 'twelve-bytes', version: 6, 'obfs-opts': { mode: 'http' } }), 'obfs-opts with snell v6');
  assert.equal(reason({ name: 'a', type: 'snell', server: 'a', port: 1, psk: 'short', version: 6 }), 'invalid psk');
  assert.equal(reason({ name: 'a', type: 'snell', server: 'a', port: 1, psk: 'twelve-bytes', version: 6, mode: 'fast' }), 'unsupported mode');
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

// 服务器、密码等内容带秘密且都转不了的节点
const SECRET = 'S3cr3t-P4ss';
const secretNodes = [
  { name: 'n1', type: 'ssr', server: 'secret.host.invalid', port: 1, password: SECRET },
  { name: 'n2', type: 'vmess', server: 'secret.host.invalid', port: 1, uuid: SECRET, network: 'kcp' },
  { name: 'n3', type: 'ss', server: 'secret.host.invalid', port: 1, cipher: SECRET, password: SECRET },
];
const leaksSecret = (text) => text.includes(SECRET) || text.includes('secret.host');

test('不收的原因不带服务器、密码等内容', () => {
  for (const n of secretNodes) {
    const r = reason(n);
    assert.ok(!leaksSecret(r), r);
  }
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

const QUIC_RULE = 'AND,((NETWORK,UDP),(DST-PORT,443),(NOT,((OR,((RULE-SET,cn),(RULE-SET,cn_ip,no-resolve)))))),REJECT';

test('规则解析：逻辑规则嵌套、尾随选项与目标', () => {
  const { matcher, target } = parseRule(QUIC_RULE);
  assert.equal(target, 'REJECT');
  assert.equal(matcher.type, 'AND');
  assert.deepEqual(matcher.children[2].children[0].children[1], { type: 'RULE-SET', value: 'cn_ip', options: ['no-resolve'] });
  assert.deepEqual(parseRule('RULE-SET,private_ip,DIRECT,no-resolve'), { matcher: { type: 'RULE-SET', value: 'private_ip', options: ['no-resolve'] }, target: 'DIRECT' });
});

test('规则翻译：逻辑与取反、端口与端口段、resolve 只插一次、PASS 跳过、MATCH 后停止、收集规则集', () => {
  const providers = { cn: { behavior: 'domain' }, cn_ip: { behavior: 'ipcidr' }, private_ip: { behavior: 'ipcidr' } };
  const resolveTarget = (t) => (t === 'REJECT' ? { action: 'reject' } : t === 'PASS' ? null : { action: 'route', outbound: t });
  const out = translateRules(
    [QUIC_RULE, 'RULE-SET,private_ip,DIRECT,no-resolve', 'DST-PORT,8080-8880/22,A', 'DOMAIN,x.com,PASS', 'RULE-SET,cn_ip,直连', 'IP-CIDR,1.1.1.1/32,B', 'MATCH,漏网之鱼', 'NETWORK,UDP,REJECT'],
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
  // PASS 跳过后两边相邻，照样合并（Mihomo 里 PASS 等于没有这条）
  const ab = { a: { behavior: 'domain' }, b: { behavior: 'domain' } };
  assert.deepEqual(translateRules(['RULE-SET,a,X', 'DOMAIN,p.com,PASS', 'RULE-SET,b,X', 'MATCH,Y'], { providers: ab, resolveTarget }).rules, [{ rule_set: ['a', 'b'], action: 'route', outbound: 'X' }]);
  assert.throws(() => translateRules(['GEOIP,CN,DIRECT'], { providers, resolveTarget }), /不支持的规则类型：GEOIP/);
  assert.throws(() => translateRules(['RULE-SET,nope,DIRECT'], { providers, resolveTarget }), /不存在的规则源/);
});

test('相邻规则合并：同动作、同组匹配项才合并，规则集不和别的字段合并，不跨 resolve', () => {
  const D = { action: 'route', outbound: '直连' };
  const input = [
    { process_name: ['a.exe'], ...D },
    { process_name: ['b.exe'], ...D },
    { rule_set: ['private'], action: 'route', outbound: 'DIRECT' },
    { rule_set: ['private_ip'], action: 'route', outbound: 'DIRECT' },
    { rule_set: ['ad'], action: 'reject', no_drop: true },
    { rule_set: ['ad2'], action: 'reject', no_drop: true },
    { rule_set: ['drop'], action: 'reject', method: 'drop' },
    { rule_set: ['geolocation-cn'], ...D },
    { domain: ['a.cn'], ...D },
    { domain_suffix: ['b.cn'], ...D },
    { domain: ['a.cn'], ...D },
    { ip_cidr: ['1.1.1.1/32'], ...D },
    { rule_set: ['cn'], ...D },
    { action: 'resolve' },
    { rule_set: ['cn_ip'], ...D },
    { rule_set: ['lan'], rule_set_ip_cidr_match_source: true, ...D },
    { rule_set: ['x'], invert: true, ...D },
    { rule_set: ['y'], invert: true, ...D },
    { type: 'logical', mode: 'or', rules: [{ port: [1] }], ...D },
    { type: 'logical', mode: 'or', rules: [{ port: [2] }], ...D },
  ];
  const before = JSON.stringify(input);
  const out = mergeAdjacentRules(input);
  assert.equal(JSON.stringify(input), before, '不改输入');
  assert.deepEqual(out, [
    { process_name: ['a.exe', 'b.exe'], ...D },
    { rule_set: ['private', 'private_ip'], action: 'route', outbound: 'DIRECT' },
    { rule_set: ['ad', 'ad2'], action: 'reject', no_drop: true },
    { rule_set: ['drop'], action: 'reject', method: 'drop' },
    { rule_set: ['geolocation-cn'], ...D },
    // 域名类合一条、去重；ip_cidr 单列；规则集不并进域名规则（1.14 起非单条规则的规则集与别的字段是「且」）
    { domain: ['a.cn'], domain_suffix: ['b.cn'], ...D },
    { ip_cidr: ['1.1.1.1/32'], ...D },
    { rule_set: ['cn'], ...D },
    { action: 'resolve' },
    { rule_set: ['cn_ip'], ...D },
    { rule_set: ['lan'], rule_set_ip_cidr_match_source: true, ...D },
    { rule_set: ['x'], invert: true, ...D },
    { rule_set: ['y'], invert: true, ...D },
    { type: 'logical', mode: 'or', rules: [{ port: [1] }], ...D },
    { type: 'logical', mode: 'or', rules: [{ port: [2] }], ...D },
  ]);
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
      // 只剩 REJECT 能表达的组：规则按默认选项写成动作
      { name: 'only-reject', kind: 'select', members: ['REJECT', 'REJECT-DROP', 'PASS'] },
      { name: 'only-drop', kind: 'select', members: ['REJECT', 'REJECT-DROP', 'PASS'], defaultSelected: 'REJECT-DROP' },
      { name: 'only-pass', kind: 'select', members: ['REJECT', 'PASS'], defaultSelected: 'PASS' },
    ],
    rules: ['DOMAIN,ad.invalid,ad', 'DOMAIN,r.invalid,only-reject', 'DOMAIN,d.invalid,only-drop', 'DOMAIN,p.invalid,only-pass', 'MATCH,默认代理'],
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
  // 能换成 DIRECT 的组照旧走组；换不了的组直接写成默认选项的动作，PASS 不输出规则
  const planned = cfg.route.rules.filter((r) => r.domain && r.action !== 'route-options');
  assert.deepEqual(planned, [
    { domain: ['ad.invalid'], action: 'route', outbound: 'ad' },
    { domain: ['r.invalid'], action: 'reject', no_drop: true },
    { domain: ['d.invalid'], action: 'reject', method: 'drop' },
  ]);
  assert.deepEqual(byTag.get('only-reject').outbounds, ['REJECT'], '组本身仍输出，面板上看得到');
  assert.equal(cfg.route.final, '默认代理');
  // 只有内联的 PCDN 规则集
  assert.deepEqual(cfg.route.rule_set.map((r) => r.type), ['inline']);
  // 没有规则源时 DNS 只引用内联的 pcdn，不引用不存在的规则集
  assert.ok(cfg.dns.rules.every((r) => !r.rule_set || r.rule_set.join() === 'pcdn'));
});

const U = UUID;
const sampleConfig = () => ({
  proxies: [
    { name: '🇭🇰 香港 01', type: 'ss', server: 'hk.invalid', port: 8388, cipher: 'aes-128-gcm', password: 'p', udp: true, _bestip: 'HK|home' },
    { name: '🇯🇵 日本 01', type: 'vmess', server: '192.0.2.10', port: 443, uuid: U, tls: true, servername: 'jp.invalid', network: 'ws', 'ws-opts': { path: '/ws' }, udp: true, 'myclash-ai-chain': true },
    { name: '🇺🇸 美国 01', type: 'vless', server: 'us.invalid', port: 443, uuid: U, flow: 'xtls-rprx-vision', tls: true, servername: 'www.example.com', 'reality-opts': { 'public-key': PK, 'short-id': '01' }, 'myclash-ipv6-entry': true },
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
  const ruleSets = new Set(cfg.route.rule_set.flatMap((r) => [r.tag].flat()));
  assert.equal(ruleSets.size, cfg.route.rule_set.flatMap((r) => [r.tag].flat()).length, '规则集 tag 重复');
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
  // 规则集都指向规则分支的 srs：多 tag 条目里 {tag} 按原样替换后，与单独写的地址一致
  const remote = cfg.route.rule_set.filter((rs) => rs.type === 'remote');
  for (const rs of remote) {
    for (const tag of [rs.tag].flat()) assert.equal(rs.url.replaceAll('{tag}', tag), srsUrl(tag));
    assert.ok(rs.url.startsWith('https://cdn.jsdmirror.com/gh/exusiai-team/MyClash@rules/singbox/'));
    // format 由 .srs 扩展名推断
    assert.ok(rs.url.endsWith('.srs') && !('format' in rs));
  }
  // 样本的规则源间隔都是 1 天、id 都能原样放进地址：合成一条
  assert.equal(remote.length, 1);
  assert.ok(Array.isArray(remote[0].tag) && remote[0].tag.includes('geolocation-!cn'));
  // PCDN：一份内联规则集，DNS 回 NXDOMAIN，连接拒绝
  const inline = cfg.route.rule_set.filter((rs) => rs.type === 'inline');
  assert.deepEqual(inline.map((rs) => rs.tag), ['pcdn']);
  assert.ok(inline[0].rules[0].domain_suffix.includes('mcdn.bilivideo.com'));
  assert.deepEqual(cfg.dns.rules[0], { rule_set: ['pcdn'], action: 'predefined', rcode: 'NXDOMAIN' });
  assert.ok(cfg.route.rules.some((r) => r.rule_set?.[0] === 'pcdn' && r.action === 'reject' && r.no_drop === true));
  assert.ok(!JSON.stringify(cfg.dns.rules).includes('"reject"'), 'DNS 规则不再用 reject');
  // 第一条：mixed 入站只接受回环、私网、链路本地来源（同 Mihomo 的 lan-allowed-ips），其他来源拒绝
  assert.deepEqual(cfg.route.rules[0], { type: 'logical', mode: 'and', rules: [{ inbound: ['mixed-in'] }, { source_ip_cidr: LAN_SOURCE_CIDRS, invert: true }], action: 'reject', no_drop: true });
  assert.ok(cfg.inbounds.some((i) => i.type === 'mixed' && i.tag === 'mixed-in' && i.listen === '::'));
  // 嗅探跳过局域网与保留地址（同 Mihomo 的 skip-dst-address），fake-ip 段不在其中
  const sniff = cfg.route.rules[1];
  assert.equal(sniff.action, 'sniff');
  assert.equal(sniff.invert, true);
  assert.ok(sniff.ip_cidr.includes('192.168.0.0/16') && !sniff.ip_cidr.some((c) => c.startsWith('198.18.')));
  // REJECT 不会被内核在 30 秒 50 次后悄悄改成丢弃；AdBlock（组里只有拒绝类选项）直接写成 reject 动作
  for (const r of cfg.route.rules) if (r.action === 'reject' && r.method !== 'drop') assert.equal(r.no_drop, true, JSON.stringify(r));
  assert.ok(!cfg.route.rules.some((r) => r.outbound === 'AdBlock'));
  assert.ok(cfg.route.rules.some((r) => r.rule_set?.includes('sukka-reject') && r.rule_set.includes('sukka-reject-classical') && r.action === 'reject'));
  // 已合并到底：再合并一次不变；同目标的相邻规则集合成一条
  assert.deepEqual(mergeAdjacentRules(cfg.route.rules), cfg.route.rules);
  assert.ok(cfg.route.rules.some((r) => r.rule_set?.join() === 'private,private_ip' && r.outbound === 'DIRECT'));
  assert.equal(cfg.route.rules.filter((r) => r.process_name).length, 1);
  // 1.14+ 要显式 HTTP 客户端；1.12+ 要默认域名解析器；auto_redirect 只能用于 Linux，不输出
  assert.equal(cfg.route.default_http_client, cfg.http_clients[0].tag);
  assert.ok(cfg.route.default_domain_resolver);
  assert.ok(cfg.inbounds.every((i) => !('auto_redirect' in i) && !('stack' in i)));
  assert.ok(cfg.dns.servers.some((s) => s.type === 'fakeip'));
  assert.equal(cfg.experimental.cache_file.store_fakeip, true);
  // 1.14.0 的乐观 DNS 缓存与持久化，不用已弃用的 store_rdrc / independent_cache
  assert.equal(cfg.dns.optimistic, true);
  assert.equal(cfg.experimental.cache_file.store_dns, true);
  assert.ok(!('store_rdrc' in cfg.experimental.cache_file) && !('independent_cache' in cfg.dns));
});

test('规则集条目：同间隔、地址安全的 id 合成多 tag，其余单列', () => {
  const d = '86400s';
  assert.deepEqual(ruleSetEntries([]), []);
  // 只有一个时保持旧写法
  assert.deepEqual(ruleSetEntries([{ id: 'cn', interval: d }]), [{ type: 'remote', tag: 'cn', url: srsUrl('cn'), update_interval: d }]);
  const out = ruleSetEntries([
    { id: 'a', interval: d },
    { id: 'needs space', interval: d },
    { id: 'geolocation-!cn', interval: d },
    { id: 'hourly', interval: '3600s' },
  ]);
  assert.deepEqual(out, [
    { type: 'remote', tag: ['a', 'geolocation-!cn'], url: `${SRS_BASE_URL}{tag}.srs`, update_interval: d },
    { type: 'remote', tag: 'needs space', url: srsUrl('needs space'), update_interval: d },
    { type: 'remote', tag: 'hourly', url: srsUrl('hourly'), update_interval: '3600s' },
  ]);
});

test('srs 地址：规则分支 singbox/ 下的 <id>.srs，id 按 URI 组件编码', () => {
  assert.equal(srsUrl('geolocation-!cn'), 'https://cdn.jsdmirror.com/gh/exusiai-team/MyClash@rules/singbox/geolocation-!cn.srs');
  assert.equal(srsUrl('needs space'), `${SRS_BASE_URL}needs%20space.srs`);
});

test('端到端：没有可用节点时报错，报节点总数，不带服务器、密码等内容', () => {
  assert.throws(() => generateSingbox({ proxies: [] }), /没有可用的节点（共 0 个）/);
  assert.throws(
    () => generateSingbox({ proxies: secretNodes }),
    (e) => /没有可用的节点（共 3 个/.test(e.message) && !leaksSecret(e.message),
  );
});
