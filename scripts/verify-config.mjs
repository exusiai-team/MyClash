// 用真实内核检查 Worker 生成的配置：pnpm run verify:config
// 环境变量 MIHOMO_ALPHA（Mihomo Prerelease-Alpha）、SING_BOX 指向本机二进制，版本须与 config/engines.json 的 mihomo、singbox
// 一致：配置只对照这两个预发布版，不再拿正式版检查。日志里有 warn / error / 弃用提示也不算通过。
// （MIHOMO 留给规则构建用的正式版，见 scripts/rules/constants.mjs。）
// 走完整的 Worker 流程（本机假机场订阅 → 合并 → best-ip 标签 → AI 链式 → format=mihomo / singbox），
// 节点全是脱敏的模拟数据；只做 mihomo -t 与 sing-box check，不启动 TUN、不改系统路由，临时目录用完即删。
// 没设或版本不符的内核会明确标为「未验证」并以非零退出，不会当成通过。
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as yaml from 'js-yaml';
import worker from '../src/worker.js';
import { RESULT_PREFIX } from '../src/bestip.js';

const engines = JSON.parse(readFileSync(new URL('../config/engines.json', import.meta.url), 'utf8'));
const UUID = '00000000-0000-4000-8000-000000000001';

// 各协议的代表节点（服务器用 .invalid 与文档保留地址，密码是占位）
const PROXIES = [
  { name: '🇭🇰 香港 01', type: 'ss', server: 'hk.example.invalid', port: 8388, cipher: '2022-blake3-aes-128-gcm', password: 'AAAAAAAAAAAAAAAAAAAAAA==', udp: true },
  { name: '🇭🇰 香港 02', type: 'ss', server: '192.0.2.2', port: 8388, cipher: 'aes-128-gcm', password: 'placeholder', plugin: 'obfs', 'plugin-opts': { mode: 'http', host: 'h.invalid' } },
  { name: '🇯🇵 日本 01', type: 'vmess', server: '192.0.2.10', port: 443, uuid: UUID, alterId: 0, cipher: 'auto', tls: true, servername: 'jp.example.invalid', network: 'ws', 'ws-opts': { path: '/ws', headers: { Host: 'jp.example.invalid' } }, udp: true, 'client-fingerprint': 'chrome' },
  { name: '🇯🇵 日本 02', type: 'vmess', server: 'jp2.example.invalid', port: 443, uuid: UUID, alterId: 0, cipher: 'auto', tls: true, network: 'grpc', 'grpc-opts': { 'grpc-service-name': 'svc' } },
  { name: '🇺🇸 美国 01', type: 'vless', server: 'us.example.invalid', port: 443, uuid: UUID, flow: 'xtls-rprx-vision', tls: true, servername: 'www.example.com', 'reality-opts': { 'public-key': 'jNXHt1yRo0vDuchQlIP6Z0ZvjT3KtzVI-T4E7RoLJS0', 'short-id': '01ab' }, 'client-fingerprint': 'chrome', udp: true },
  { name: '🇺🇸 美国 04', type: 'vless', server: 'us4.example.invalid', port: 443, uuid: UUID, alterId: 0, cipher: 'auto', udp: true, tls: true, servername: 'us4.example.invalid', 'client-fingerprint': 'chrome', network: 'ws', 'ws-opts': { path: '/v', headers: { Host: 'us4.example.invalid' } } },
  { name: '🇸🇬 新加坡 03', type: 'anytls', server: 'sg3.example.invalid', port: 443, password: 'placeholder', udp: true, sni: 'sg3.example.invalid', 'skip-cert-verify': true, 'client-fingerprint': 'chrome', 'idle-session-check-interval': 30 },
  { name: '🇸🇬 新加坡 01', type: 'trojan', server: 'sg.example.invalid', port: 443, password: 'placeholder', sni: 'sg.example.invalid', udp: true },
  { name: '🇹🇼 台湾 01', type: 'hysteria2', server: 'tw.example.invalid', port: 443, password: 'placeholder', up: '50 Mbps', down: '100 Mbps', obfs: 'salamander', 'obfs-password': 'placeholder', sni: 'tw.example.invalid' },
  { name: '🇹🇼 台湾 02 家宽', type: 'tuic', server: 'tw2.example.invalid', port: 443, uuid: UUID, password: 'placeholder', alpn: ['h3'], 'congestion-controller': 'bbr', 'udp-relay-mode': 'native' },
  { name: '🇺🇸 美国 02 2x', type: 'http', server: '198.51.100.2', port: 8080, username: 'u', password: 'placeholder' },
  { name: '🇺🇸 美国 03', type: 'socks5', server: '198.51.100.3', port: 1080, udp: true },
  // sing-box 不支持，应被略过（Mihomo 照收）
  { name: '🇸🇬 新加坡 02', type: 'ssr', server: '203.0.113.9', port: 1, cipher: 'aes-128-cfb', password: 'placeholder', protocol: 'origin', obfs: 'plain' },
];

function memoryKv() {
  const store = new Map();
  return {
    async get(key, type) {
      const v = store.get(key);
      return v === undefined ? null : type === 'json' ? JSON.parse(v) : v;
    },
    async put(key, value) {
      store.set(key, value);
    },
    async delete(key) {
      store.delete(key);
    },
  };
}

function run(bin, args, cwd) {
  const r = spawnSync(bin, args, { cwd, encoding: 'utf8', timeout: 120_000 });
  return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim(), error: r.error };
}

function versionOf(kind, bin) {
  const r = kind === 'mihomo' ? run(bin, ['-v']) : run(bin, ['version']);
  // mihomo Prerelease-Alpha 输出 alpha-<提交号>，正式版输出 v1.19.34（版本不符时写进失败信息）
  const m = kind === 'mihomo' ? /\bv(\d+\.\d+\.\d+\S*)|\b(alpha-[0-9a-f]{7,})\b/.exec(r.out) : /version (\S+)/.exec(r.out);
  return m?.[1] ?? m?.[2];
}

async function generate() {
  const upstream = http.createServer((req, res) => {
    res.setHeader('subscription-userinfo', 'upload=1; download=2; total=1000000000; expire=4102444800');
    res.end(yaml.dump({ proxies: PROXIES }));
  });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  try {
    const env = { SUB_STORE: memoryKv() };
    const call = (method, path, body) =>
      worker.fetch(new Request(`https://verify.invalid${path}`, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) }), env);
    const url = `http://127.0.0.1:${upstream.address().port}/sub`;
    const created = await call('POST', '/api/subs', {
      name: 'verify',
      prefixMode: 'none',
      aiChainGroups: ['台湾'],
      sources: [{ url, aiChain: ['🇺🇸 美国 01'] }],
    });
    if (created.status !== 201) throw new Error(`建立订阅失败：HTTP ${created.status}`);
    const { token } = await created.json();
    // best-ip 标签：香港 01 实测家宽、本机能用 IPv6 连上
    await env.SUB_STORE.put(
      RESULT_PREFIX + token,
      JSON.stringify({
        scanId: 'verify',
        finishedAt: '2026-12-11T00:00:00Z',
        nodeCount: 1,
        ipv6Hosts: ['hk.example.invalid'],
        nodes: [{ name: '🇭🇰 香港 01', fingerprint: 'none', tag: { country_code: 'HK', usage_type: 'residential', native: true, score: 90, risk: null, ai: {} } }],
      }),
    );
    const out = {};
    for (const format of ['mihomo', 'singbox']) {
      const res = await worker.fetch(new Request(`https://verify.invalid/sub/${token}?format=${format}`), env);
      const body = await res.text();
      if (res.status !== 200) throw new Error(`format=${format} 生成失败：HTTP ${res.status} ${body.slice(0, 200)}`);
      out[format] = { body, nodes: res.headers.get('x-myclash-nodes'), skipped: res.headers.get('x-myclash-skipped') };
    }
    return out;
  } finally {
    await new Promise((r) => upstream.close(r));
  }
}

const results = [];
const record = (name, status, detail) => {
  results.push({ name, status, detail });
  console.log(`${status === 'pass' ? '✔' : status === 'skip' ? '○' : '✖'} ${name}${detail ? `：${detail}` : ''}`);
};

const generated = await generate();
// 样本要真的走到链式与 best-ip，否则检查的不是代表性配置
const sb = JSON.parse(generated.singbox.body);
if (!sb.outbounds.some((o) => o.detour === 'AI链式代理') || !sb.outbounds.some((o) => o.domain_resolver?.strategy === 'ipv6_only')) {
  throw new Error('样本配置没有链式复制品或 IPv6 组节点，检查样本或规划');
}
if (!/dialer-proxy: AI链式代理/.test(generated.mihomo.body)) throw new Error('Mihomo 样本配置没有链式复制品');
if (!sb.outbounds.some((o) => o.type === 'anytls')) throw new Error('sing-box 样本配置没有 anytls 出站，检查样本或转换');
const dir = mkdtempSync(join(tmpdir(), 'myclash-verify-'));
try {
  // Mihomo：只对照 Prerelease-Alpha（config/engines.json 的 mihomo）
  const mihomo = process.env.MIHOMO_ALPHA;
  if (!mihomo || !existsSync(mihomo)) record(`mihomo ${engines.mihomo}`, 'skip', '未设置 MIHOMO_ALPHA 或文件不存在，未验证');
  else {
    const version = versionOf('mihomo', mihomo);
    if (version !== engines.mihomo) record(`mihomo ${engines.mihomo}`, 'fail', `MIHOMO_ALPHA 的二进制版本是 ${version ?? '未知'}，与 config/engines.json 不符，未验证`);
    else {
      const file = join(dir, 'mihomo.yaml');
      writeFileSync(file, generated.mihomo.body);
      const r = run(mihomo, ['-t', '-d', dir, '-f', file], dir);
      const ok = r.code === 0 && /test is successful/i.test(r.out) && !/level=(warn|warning|error|fatal)\b|deprecated/i.test(r.out);
      record(`mihomo ${version} -t（${generated.mihomo.nodes} 个节点）`, ok ? 'pass' : 'fail', ok ? '' : `${r.error ? r.error.message + '\n' : ''}${r.out.slice(-2000)}`);
    }
  }

  // sing-box
  const singbox = process.env.SING_BOX;
  if (!singbox || !existsSync(singbox)) record(`sing-box ${engines.singbox}`, 'skip', '未设置 SING_BOX 或文件不存在，未验证');
  else {
    const version = versionOf('singbox', singbox);
    if (version !== engines.singbox) record(`sing-box ${engines.singbox}`, 'fail', `二进制版本是 ${version ?? '未知'}，与 config/engines.json 不符，未验证`);
    else {
      const file = join(dir, 'singbox.json');
      writeFileSync(file, generated.singbox.body);
      const r = run(singbox, ['check', '-c', file, '-D', dir], dir);
      // 靠弃用开关才能过的配置不算通过；通过时 check 不输出任何内容，有 WARN / ERROR 也算失败
      const ok = r.code === 0 && !/deprecated|\bWARN|\bERROR|FATAL/i.test(r.out);
      const detail = `${generated.singbox.nodes} 个节点${generated.singbox.skipped ? `，略过 ${generated.singbox.skipped} 个不支持的` : ''}`;
      record(`sing-box ${version} check（${detail}）`, ok ? 'pass' : 'fail', ok ? '' : `${r.error ? r.error.message + '\n' : ''}${r.out.slice(-2000)}`);
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}

const failed = results.filter((r) => r.status !== 'pass');
if (failed.length) {
  console.error(`\n${failed.length} 项未通过或未验证`);
  process.exit(1);
}
console.log('\n全部通过（仅配置检查；未启动 TUN，未连接真实节点）');
