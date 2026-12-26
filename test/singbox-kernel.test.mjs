// sing-box 真实内核验证：check 与无特权本地冷启动。
// 需要环境变量 SING_BOX 指向官方二进制，版本须与 config/engines.json 的 singbox 一致（配置不兼顾更早的内核）；没有就跳过。
// 只用脱敏的模拟节点与本地规则集替身；冷启动去掉 TUN（不改系统路由），规则集改从本机 HTTP 下载。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import dgram from 'node:dgram';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import generateSingbox from '../src/renderers/singbox/index.js';

const BIN = process.env.SING_BOX;
const skip = !BIN || !existsSync(BIN) ? 'SING_BOX 未设置或文件不存在' : false;
const engines = JSON.parse(readFileSync(new URL('../config/engines.json', import.meta.url), 'utf8'));
const UUID = '00000000-0000-4000-8000-000000000001';

function sample() {
  return {
    proxies: [
      { name: '🇭🇰 香港 01', type: 'ss', server: 'hk.example.invalid', port: 8388, cipher: '2022-blake3-aes-128-gcm', password: 'AAAAAAAAAAAAAAAAAAAAAA==', udp: true, _bestip: 'HK|home' },
      { name: '🇭🇰 香港 02', type: 'ss', server: '192.0.2.2', port: 8388, cipher: 'aes-128-gcm', password: 'p', plugin: 'obfs', 'plugin-opts': { mode: 'http', host: 'h.invalid' } },
      { name: '🇯🇵 日本 01', type: 'vmess', server: '192.0.2.10', port: 443, uuid: UUID, cipher: 'auto', tls: true, servername: 'jp.example.invalid', network: 'ws', 'ws-opts': { path: '/ws', headers: { Host: 'jp.example.invalid' }, 'max-early-data': 2048, 'early-data-header-name': 'Sec-WebSocket-Protocol' }, udp: true, 'client-fingerprint': 'chrome', 'myclash-ai-chain': true },
      // 整张证书指纹 → certificate_sha256（1.15.0-alpha.7 起）
      { name: '🇯🇵 日本 03 自签', type: 'trojan', server: 'jp3.example.invalid', port: 443, password: 'p', fingerprint: 'ab'.repeat(32) },
      // Snell（1.14.0 起）：v5 按 v4 连，v4 的 obfs tls、v6 的 mode
      { name: '🇯🇵 日本 04 snell', type: 'snell', server: 'jp4.example.invalid', port: 443, psk: 'p', version: 5, udp: true, 'obfs-opts': { mode: 'tls', host: 'jp4.example.invalid' } },
      { name: '🇯🇵 日本 05 snell', type: 'snell', server: 'jp5.example.invalid', port: 443, psk: 'placeholder-psk', version: 6, mode: 'unshaped', userkey: 'u', reuse: true },
      { name: '🇯🇵 日本 02', type: 'vmess', server: 'jp2.example.invalid', port: 443, uuid: UUID, tls: true, network: 'h2', 'h2-opts': { host: ['jp2.example.invalid'], path: '/h2' } },
      { name: '🇺🇸 美国 01', type: 'vless', server: 'us.example.invalid', port: 443, uuid: UUID, flow: 'xtls-rprx-vision', tls: true, servername: 'www.example.com', 'reality-opts': { 'public-key': 'jNXHt1yRo0vDuchQlIP6Z0ZvjT3KtzVI-T4E7RoLJS0', 'short-id': '01ab' }, 'client-fingerprint': 'chrome', udp: true, 'myclash-ipv6-entry': true },
      { name: '🇺🇸 美国 02', type: 'vless', server: 'us2.example.invalid', port: 443, uuid: UUID, tls: true, network: 'ws', 'ws-opts': { path: '/u', 'v2ray-http-upgrade': true }, smux: { enabled: true, protocol: 'smux', 'max-streams': 8 } },
      // tfo：sing-box 的 anytls 不收 tcp_fast_open（启动报错），转换时丢掉
      { name: '🇸🇬 新加坡 02', type: 'anytls', server: 'sg2.example.invalid', port: 443, password: 'p', udp: true, tfo: true, sni: 'sg2.example.invalid', 'skip-cert-verify': true, 'client-fingerprint': 'chrome', 'idle-session-check-interval': 30, 'idle-session-timeout': 30, 'min-idle-session': 1 },
      // Xboard 风格：vless 也带 alterId / cipher
      { name: '🇺🇸 美国 05', type: 'vless', server: 'us5.example.invalid', port: 443, uuid: UUID, alterId: 0, cipher: 'auto', udp: true, tls: true, servername: 'us5.example.invalid', 'client-fingerprint': 'chrome', network: 'ws', 'ws-opts': { path: '/v', headers: { Host: 'us5.example.invalid' } } },
      { name: '🇸🇬 新加坡 01', type: 'trojan', server: 'sg.example.invalid', port: 443, password: 'p', sni: 'sg.example.invalid', network: 'grpc', 'grpc-opts': { 'grpc-service-name': 'svc' }, udp: true, alpn: ['h2'] },
      { name: '🇹🇼 台湾 03', type: 'hysteria2', server: 'tw3.example.invalid', port: 443, password: 'p', obfs: 'gecko', 'obfs-password': 'o', 'obfs-min-packet-size': 600, 'obfs-max-packet-size': 1100, 'bbr-profile': 'conservative', sni: 'tw3.example.invalid' },
      { name: '🇹🇼 台湾 01', type: 'hysteria2', server: 'tw.example.invalid', port: 443, ports: '20000-20010', password: 'p', up: '50 Mbps', down: 100, obfs: 'salamander', 'obfs-password': 'o', sni: 'tw.example.invalid', 'hop-interval': 30 },
      { name: '🇹🇼 台湾 02 家宽', type: 'tuic', server: 'tw2.example.invalid', port: 443, uuid: UUID, password: 'p', alpn: ['h3'], 'congestion-controller': 'bbr', 'udp-relay-mode': 'native', 'heartbeat-interval': 10000, 'reduce-rtt': true },
      { name: '🇺🇸 美国 03 x3', type: 'http', server: '198.51.100.2', port: 8080, username: 'u', password: 'p' },
      // 1.15 的 HTTP 出站默认 HTTP/2（ALPN 协商不到就回落 HTTP/1.1），不写 version
      { name: '🇺🇸 美国 06', type: 'http', server: 'us6.example.invalid', port: 443, username: 'u', password: 'p', tls: true, sni: 'us6.example.invalid' },
      { name: '🇺🇸 美国 04', type: 'socks5', server: '198.51.100.3', port: 1080, udp: true, username: 'u', password: 'p' },
      { name: '🇭🇰 香港 03 落地', type: 'ss', server: '203.0.113.3', port: 8388, cipher: 'aes-256-gcm', password: 'p', 'dialer-proxy': '🇭🇰 香港 01' },
      { name: '🇭🇰 香港 04 ssr', type: 'ssr', server: 'x.invalid', port: 1, cipher: 'rc4', password: 'p', protocol: 'origin', obfs: 'plain' },
      // 坏的 REALITY 公钥：单独剔除，不能让内核拒收整份配置
      { name: '🇺🇸 美国 07 坏公钥', type: 'vless', server: 'us7.example.invalid', port: 443, uuid: UUID, tls: true, 'reality-opts': { 'public-key': 'pk' } },
    ],
    'myclash-ai-chain-groups': ['香港'],
  };
}

function run(args, opts = {}) {
  const r = spawnSync(BIN, args, { encoding: 'utf8', timeout: 60_000, ...opts });
  return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

async function freePort() {
  const srv = net.createServer();
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const { port } = srv.address();
  await new Promise((r) => srv.close(r));
  return port;
}

test('SING_BOX 是 config/engines.json 钉的版本', { skip }, () => {
  const out = run(['version']).out;
  assert.equal(/sing-box version (\S+)/.exec(out)?.[1], engines.singbox, out);
});

test('sing-box check 通过（含 TUN、FakeIP、规则集、链式 detour）', { skip }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-check-'));
  try {
    const { config, skipped } = generateSingbox(sample());
    assert.equal(skipped, 2); // ssr、坏公钥
    assert.ok(config.outbounds.some((o) => o.type === 'anytls' && o.tls?.utls?.enabled), 'anytls 节点应转换成出站');
    assert.ok(config.outbounds.some((o) => o.tls?.certificate_sha256), '证书指纹应转成 certificate_sha256');
    assert.deepEqual(config.outbounds.filter((o) => o.type === 'snell').map((o) => o.version), [4, 6]);
    assert.ok(config.route.rule_set.some((r) => Array.isArray(r.tag)), '规则集应合成多 tag 条目');
    const file = join(dir, 'config.json');
    writeFileSync(file, JSON.stringify(config, null, 2));
    const r = run(['check', '-c', file]);
    assert.equal(r.code, 0, r.out);
    // 不靠任何弃用开关：输出里不应有 deprecated 或其他警告
    assert.ok(!/deprecated|WARN/i.test(r.out), r.out);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('无特权本地冷启动：规则集从本机下载，经混合入站直连访问本机服务', { skip, timeout: 90_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-run-'));
  const servers = [];
  let child;
  try {
    const { config } = generateSingbox(sample());

    // 规则集替身：私有 IP 规则集里放回环地址，其余放保留测试段 / .invalid 域名
    // 内联规则集（PCDN）原样保留，只替换远程的
    const ids = config.route.rule_set.filter((r) => r.type === 'remote').flatMap((r) => [r.tag].flat());
    for (const [i, id] of ids.entries()) {
      const rules = id === 'private_ip' ? [{ ip_cidr: ['127.0.0.0/8'] }] : id.endsWith('_ip') ? [{ ip_cidr: [`203.0.113.${i + 1}/32`] }] : [{ domain_suffix: [`${id.replace(/[^a-z0-9-]/gi, '')}.stub.invalid`] }];
      const src = join(dir, `${i}.json`);
      writeFileSync(src, JSON.stringify({ version: 3, rules }));
      const r = run(['rule-set', 'compile', '--output', join(dir, `${i}.srs`), src]);
      assert.equal(r.code, 0, r.out);
    }

    const requested = new Set();
    const ruleServer = http.createServer((req, res) => {
      const id = decodeURIComponent(req.url.slice(1).replace(/\.srs$/, ''));
      requested.add(id);
      const i = ids.indexOf(id);
      if (i === -1) return res.writeHead(404).end();
      res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(readFileSync(join(dir, `${i}.srs`)));
    });
    const target = http.createServer((req, res) => res.writeHead(200).end('hello-from-target'));
    servers.push(ruleServer, target);
    await new Promise((r) => ruleServer.listen(0, '127.0.0.1', r));
    await new Promise((r) => target.listen(0, '127.0.0.1', r));
    const rulePort = ruleServer.address().port;
    const targetPort = target.address().port;
    const mixedPort = await freePort();
    const apiPort = await freePort();
    const dnsPort = await new Promise((r) => {
      const s = dgram.createSocket('udp4');
      s.bind(0, '127.0.0.1', () => {
        const { port } = s.address();
        s.close(() => r(port));
      });
    });

    // 只改跟本机环境有关的部分：不建 TUN、换端口、规则集地址换成本机替身、不下载面板、不对时
    config.inbounds = config.inbounds.filter((i) => i.type !== 'tun');
    const mixed = config.inbounds.find((i) => i.type === 'mixed');
    mixed.listen = '127.0.0.1';
    mixed.listen_port = mixedPort;
    // 多 tag 条目保留 {tag} 占位，顺带验证内核按每个 tag 下载
    for (const rs of config.route.rule_set) if (rs.type === 'remote') rs.url = `http://127.0.0.1:${rulePort}/${Array.isArray(rs.tag) ? '{tag}' : encodeURIComponent(rs.tag)}.srs`;
    // TUN 的 DNS 劫持换成本机 UDP 入站，验证 DNS 规则（PCDN 回 NXDOMAIN、其余 A 查询拿 FakeIP），不需要外网
    config.inbounds.push({ type: 'direct', tag: 'dns-in', listen: '127.0.0.1', listen_port: dnsPort, network: 'udp' });
    config.route.rules = [{ inbound: ['dns-in'], action: 'hijack-dns' }, ...config.route.rules.filter((r) => !(r.inbound ?? []).includes('tun-in'))];
    config.experimental.clash_api = { external_controller: `127.0.0.1:${apiPort}` };
    delete config.ntp;
    // debug 才有逐条匹配的日志，用来核对规则合并、嗅探跳过局域网与 PCDN 拒绝
    config.log = { level: 'debug', timestamp: false };
    const file = join(dir, 'config.json');
    writeFileSync(file, JSON.stringify(config, null, 2));

    let log = '';
    child = spawn(BIN, ['run', '-c', file, '-D', dir], { stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (d) => (log += d));
    child.stderr.on('data', (d) => (log += d));
    const exited = new Promise((r) => child.on('exit', (code) => r(code)));

    const api = (path) =>
      new Promise((resolve, reject) => {
        http.get({ host: '127.0.0.1', port: apiPort, path }, (res) => {
          let body = '';
          res.on('data', (d) => (body += d));
          res.on('end', () => resolve({ status: res.statusCode, body }));
        }).on('error', reject);
      });
    let version;
    for (let i = 0; i < 100 && !version; i++) {
      const code = await Promise.race([exited, new Promise((r) => setTimeout(() => r('wait'), 200))]);
      if (code !== 'wait') assert.fail(`sing-box 提前退出（${code}）：\n${log}`);
      version = await api('/version').catch(() => undefined);
    }
    assert.ok(version, `clash API 没起来：\n${log}`);
    assert.match(version.body, /sing-box/);

    const proxies = JSON.parse((await api('/proxies')).body).proxies;
    assert.ok(proxies['默认代理'] && proxies['AI链式代理'] && proxies['🔗 🇯🇵 日本 01'], '组与链式复制品应出现在 clash API 里');

    // 经混合入站（HTTP 代理）访问本机服务：命中 private_ip → DIRECT
    const body = await new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: mixedPort, method: 'GET', path: `http://127.0.0.1:${targetPort}/`, headers: { host: `127.0.0.1:${targetPort}` } }, (res) => {
        let b = '';
        res.on('data', (d) => (b += d));
        res.on('end', () => resolve(b));
      });
      req.on('error', reject);
      req.setTimeout(10_000, () => req.destroy(new Error('timeout')));
      req.end();
    });
    assert.equal(body, 'hello-from-target', log);
    // 本机目标：不嗅探（同 Mihomo 的 skip-dst-address），命中合并后的 private / private_ip 一条
    const plain = log.replace(/\x1b\[[0-9;]*m/g, '');
    const connId = plain.match(new RegExp(`\\[(\\d+) [^\\]]*\\] inbound/mixed\\[mixed-in\\]: inbound connection to 127\\.0\\.0\\.1:${targetPort}`))?.[1];
    assert.ok(connId, plain);
    const connLines = plain.split('\n').filter((l) => l.includes(`[${connId} `));
    assert.ok(connLines.some((l) => /match\[\d+\] rule_set=\[private private_ip\] => route\(DIRECT\)/.test(l)), connLines.join('\n'));
    assert.ok(!connLines.some((l) => l.includes('=> sniff')), connLines.join('\n'));

    // PCDN：内联规则集命中后拒绝连接
    const pcdn = await new Promise((resolve) => {
      const req = http.request({ host: '127.0.0.1', port: mixedPort, method: 'GET', path: 'http://x.mcdn.bilivideo.com/', headers: { host: 'x.mcdn.bilivideo.com' } }, (res) => resolve(`status ${res.statusCode}`));
      req.on('error', (e) => resolve(`error ${e.code ?? e.message}`));
      req.setTimeout(10_000, () => req.destroy(new Error('timeout')));
      req.end();
    });
    // 普通 HTTP 代理请求被拒时混合入站回 502，CONNECT 时直接断开
    assert.match(pcdn, /^(error|status 502)/, pcdn);
    assert.match(log.replace(/\x1b\[[0-9;]*m/g, ''), /match\[\d+\] rule_set=pcdn => reject/);

    // DNS：PCDN 回 NXDOMAIN（predefined），普通域名的 A 查询拿 FakeIP（198.18.0.0/15）
    const query = (name) =>
      new Promise((resolve, reject) => {
        const qname = Buffer.concat([...name.split('.').map((l) => Buffer.concat([Buffer.from([l.length]), Buffer.from(l)])), Buffer.from([0])]);
        const msg = Buffer.concat([Buffer.from([0x12, 0x34, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0]), qname, Buffer.from([0, 1, 0, 1])]);
        const s = dgram.createSocket('udp4');
        const timer = setTimeout(() => {
          s.close();
          reject(new Error(`DNS 查询 ${name} 超时`));
        }, 5000);
        s.on('message', (m) => {
          clearTimeout(timer);
          s.close();
          // 回应的最后 4 字节：只有一条 A 记录时就是地址
          resolve({ rcode: m[3] & 15, answers: (m[6] << 8) | m[7], last4: [...m.subarray(m.length - 4)].join('.') });
        });
        s.send(msg, dnsPort, '127.0.0.1');
      });
    const blocked = await query('x.mcdn.bilivideo.com');
    assert.deepEqual([blocked.rcode, blocked.answers], [3, 0], JSON.stringify(blocked));
    const fake = await query('fakeip-probe.example.com');
    assert.equal(fake.rcode, 0, JSON.stringify(fake));
    assert.match(fake.last4, /^198\.1[89]\./, JSON.stringify(fake));
    // 每个规则集都按自己的 tag 下载过（多 tag 条目的 {tag} 替换生效）
    assert.deepEqual([...requested].sort(), [...ids].sort());
    assert.ok(!/FATAL|panic/i.test(log), log);
  } finally {
    child?.kill();
    await Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
    // Windows 上进程退出后才能删缓存文件
    await new Promise((r) => setTimeout(r, 300));
    rmSync(dir, { recursive: true, force: true });
  }
});
