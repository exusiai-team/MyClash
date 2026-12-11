// sing-box 真实内核验证：check 与无特权本地冷启动。
// 需要环境变量 SING_BOX 指向官方二进制（按 config/engines.json 的版本），没有就跳过。
// 只用脱敏的模拟节点与本地规则集替身；冷启动去掉 TUN（不改系统路由），规则集改从本机 HTTP 下载。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import generateSingbox from '../src/renderers/singbox/index.js';

const BIN = process.env.SING_BOX;
const skip = !BIN || !existsSync(BIN) ? 'SING_BOX 未设置或文件不存在' : false;
const UUID = '00000000-0000-4000-8000-000000000001';

function sample() {
  return {
    proxies: [
      { name: '🇭🇰 香港 01', type: 'ss', server: 'hk.example.invalid', port: 8388, cipher: '2022-blake3-aes-128-gcm', password: 'AAAAAAAAAAAAAAAAAAAAAA==', udp: true, _bestip: 'HK|home' },
      { name: '🇭🇰 香港 02', type: 'ss', server: '192.0.2.2', port: 8388, cipher: 'aes-128-gcm', password: 'p', plugin: 'obfs', 'plugin-opts': { mode: 'http', host: 'h.invalid' } },
      { name: '🇯🇵 日本 01', type: 'vmess', server: '192.0.2.10', port: 443, uuid: UUID, cipher: 'auto', tls: true, servername: 'jp.example.invalid', network: 'ws', 'ws-opts': { path: '/ws', headers: { Host: 'jp.example.invalid' }, 'max-early-data': 2048, 'early-data-header-name': 'Sec-WebSocket-Protocol' }, udp: true, 'client-fingerprint': 'chrome', fingerprint: 'ab'.repeat(32), 'myclash-ai-chain': true },
      { name: '🇯🇵 日本 02', type: 'vmess', server: 'jp2.example.invalid', port: 443, uuid: UUID, tls: true, network: 'h2', 'h2-opts': { host: ['jp2.example.invalid'], path: '/h2' } },
      { name: '🇺🇸 美国 01', type: 'vless', server: 'us.example.invalid', port: 443, uuid: UUID, flow: 'xtls-rprx-vision', tls: true, servername: 'www.example.com', 'reality-opts': { 'public-key': 'jNXHt1yRo0vDuchQlIP6Z0ZvjT3KtzVI-T4E7RoLJS0', 'short-id': '01ab' }, 'client-fingerprint': 'chrome', udp: true, 'myclash-ipv6-entry': true },
      { name: '🇺🇸 美国 02', type: 'vless', server: 'us2.example.invalid', port: 443, uuid: UUID, tls: true, network: 'ws', 'ws-opts': { path: '/u', 'v2ray-http-upgrade': true }, smux: { enabled: true, protocol: 'smux', 'max-streams': 8 } },
      { name: '🇸🇬 新加坡 01', type: 'trojan', server: 'sg.example.invalid', port: 443, password: 'p', sni: 'sg.example.invalid', network: 'grpc', 'grpc-opts': { 'grpc-service-name': 'svc' }, udp: true, alpn: ['h2'] },
      { name: '🇹🇼 台湾 01', type: 'hysteria2', server: 'tw.example.invalid', port: 443, ports: '20000-20010', password: 'p', up: '50 Mbps', down: 100, obfs: 'salamander', 'obfs-password': 'o', sni: 'tw.example.invalid', 'hop-interval': 30 },
      { name: '🇹🇼 台湾 02 家宽', type: 'tuic', server: 'tw2.example.invalid', port: 443, uuid: UUID, password: 'p', alpn: ['h3'], 'congestion-controller': 'bbr', 'udp-relay-mode': 'native', 'heartbeat-interval': 10000, 'reduce-rtt': true },
      { name: '🇺🇸 美国 03 x3', type: 'http', server: '198.51.100.2', port: 8080, username: 'u', password: 'p' },
      { name: '🇺🇸 美国 04', type: 'socks5', server: '198.51.100.3', port: 1080, udp: true, username: 'u', password: 'p' },
      { name: '🇭🇰 香港 03 落地', type: 'ss', server: '203.0.113.3', port: 8388, cipher: 'aes-256-gcm', password: 'p', 'dialer-proxy': '🇭🇰 香港 01' },
      { name: '🇭🇰 香港 04 ssr', type: 'ssr', server: 'x.invalid', port: 1, cipher: 'rc4', password: 'p', protocol: 'origin', obfs: 'plain' },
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

test('sing-box check 通过（含 TUN、FakeIP、规则集、链式 detour）', { skip }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-check-'));
  try {
    const { config, skipped } = generateSingbox(sample());
    assert.equal(skipped, 1);
    const file = join(dir, 'config.json');
    writeFileSync(file, JSON.stringify(config, null, 2));
    const r = run(['check', '-c', file]);
    assert.equal(r.code, 0, r.out);
    // 不靠任何弃用开关：输出里不应有 deprecated 警告
    assert.ok(!/deprecated/i.test(r.out), r.out);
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
    const ids = config.route.rule_set.map((r) => r.tag);
    for (const [i, id] of ids.entries()) {
      const rules = id === 'private_ip' ? [{ ip_cidr: ['127.0.0.0/8'] }] : id.endsWith('_ip') ? [{ ip_cidr: [`203.0.113.${i + 1}/32`] }] : [{ domain_suffix: [`${id.replace(/[^a-z0-9-]/gi, '')}.stub.invalid`] }];
      const src = join(dir, `${i}.json`);
      writeFileSync(src, JSON.stringify({ version: 3, rules }));
      const r = run(['rule-set', 'compile', '--output', join(dir, `${i}.srs`), src]);
      assert.equal(r.code, 0, r.out);
    }

    const ruleServer = http.createServer((req, res) => {
      const id = decodeURIComponent(req.url.slice(1).replace(/\.srs$/, ''));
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

    // 只改跟本机环境有关的部分：不建 TUN、换端口、规则集地址换成本机替身、不下载面板、不对时
    config.inbounds = config.inbounds.filter((i) => i.type !== 'tun');
    const mixed = config.inbounds.find((i) => i.type === 'mixed');
    mixed.listen = '127.0.0.1';
    mixed.listen_port = mixedPort;
    for (const rs of config.route.rule_set) rs.url = `http://127.0.0.1:${rulePort}/${encodeURIComponent(rs.tag)}.srs`;
    config.route.rules = config.route.rules.filter((r) => !(r.inbound ?? []).includes('tun-in'));
    config.experimental.clash_api = { external_controller: `127.0.0.1:${apiPort}` };
    delete config.ntp;
    config.log = { level: 'info' };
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
    assert.ok(!/FATAL|panic/i.test(log), log);
  } finally {
    child?.kill();
    await Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
    // Windows 上进程退出后才能删缓存文件
    await new Promise((r) => setTimeout(r, 300));
    rmSync(dir, { recursive: true, force: true });
  }
});
