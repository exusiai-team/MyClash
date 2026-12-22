// 本机预览：pnpm run preview:local
//   示例订阅源  http://127.0.0.1:8790/demo.yaml（脱敏的多地区节点 + 一个信息节点，节点不能联网，只用来验证格式转换）
//   Worker      http://127.0.0.1:8787/（被占用就往后找空闲端口；不结束任何已有进程）
// 用 wrangler dev 的本地模式跑真实的 Worker 与静态资源：
//   - KV 存在临时目录，退出即删，不碰 .wrangler/state 与线上 KV；
//   - 只加载一个空的 env 文件，不读 .dev.vars / .env；GITHUB_REPO、GITHUB_TOKEN 置空，不会查询 GitHub 或触发 Actions；
//   - 请求日志关闭（--log-level warn），转发的输出再把 TOKEN 与网址打码，订阅链接不会出现在终端里。
// 在管理页「新建订阅」里把示例源或自己的 HTTP(S) 订阅当机场订阅贴进去：由本机 Worker 直接去抓，只存在这次预览的临时 KV 里。
// 加 --check：启动后自检（静态资源 + 示例转换成 YAML / JSON / 小火箭），完成即退出。
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const HOST = '127.0.0.1';
const SOURCE_PORT = 8790; // 示例源的固定端口：在「新建订阅」里贴 http://127.0.0.1:8790/demo.yaml 即可
const WORKER_PORTS = [8787, 8788, 8789, 8791, 8792, 8795, 8796, 8797, 8798, 8799]; // 跳过 8790 与验收用的 8793 / 8794
const CHECK = process.argv.includes('--check');
const READY_TIMEOUT_MS = 120_000;

// 脱敏示例：保留地址段（RFC 5737）与 .example 域名，口令是占位符
const DEMO_YAML = `proxies:
  - { name: "🇭🇰 香港 01", type: ss, server: hk1.demo.example, port: 8388, cipher: aes-128-gcm, password: demo-password }
  - { name: "🇭🇰 香港 02 | 2x", type: ss, server: hk2.demo.example, port: 8388, cipher: aes-128-gcm, password: demo-password }
  - { name: "🇯🇵 日本 01", type: trojan, server: jp1.demo.example, port: 443, password: demo-password, sni: jp1.demo.example }
  - { name: "🇺🇸 美国 01", type: vmess, server: 192.0.2.10, port: 443, uuid: 00000000-0000-4000-8000-000000000001, alterId: 0, cipher: auto, tls: true }
  - { name: "🇸🇬 新加坡 01", type: ss, server: sg1.demo.example, port: 8388, cipher: aes-128-gcm, password: demo-password }
  - { name: "🇹🇼 台湾 01 家宽", type: vless, server: tw1.demo.example, port: 443, uuid: 00000000-0000-4000-8000-000000000002, tls: true, servername: tw1.demo.example, network: ws, ws-opts: { path: /demo } }
  - { name: "🇬🇧 英国 01", type: ss, server: 198.51.100.20, port: 8388, cipher: aes-128-gcm, password: demo-password }
  - { name: "剩余流量：100 GB", type: ss, server: info.demo.example, port: 8388, cipher: aes-128-gcm, password: demo-password }
`;
const DEMO_MARKER = 'myclash-local-demo';

/** 终端输出打码：32 位 TOKEN、非本机的网址 */
function redact(text) {
  return text
    .replace(/[a-f0-9]{32}/g, '<TOKEN>')
    .replace(/https?:\/\/[^\s"'<>]+/g, (u) => (/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(u) ? u.replace(/\?.*$/, '?…') : '<URL>'));
}

function portFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.listen(port, HOST, () => srv.close(() => resolve(true)));
  });
}

async function get(url, timeoutMs = 3000) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  return { res, text: await res.text() };
}

/** 启动示例源；端口已被本脚本的另一个实例占用就沿用，被别的服务占用就报错（不结束它） */
async function startDemoSource() {
  if (!(await portFree(SOURCE_PORT))) {
    try {
      const { res } = await get(`http://${HOST}:${SOURCE_PORT}/demo.yaml`);
      if (res.headers.get('x-myclash-demo') === DEMO_MARKER) return { reused: true, close: async () => {} };
    } catch {}
    throw new Error(`端口 ${SOURCE_PORT} 已被其他服务占用，示例源无法启动；请先释放该端口`);
  }
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/demo.yaml') {
      res.writeHead(200, {
        'content-type': 'text/yaml; charset=utf-8',
        'content-disposition': "attachment; filename*=UTF-8''Demo%E6%9C%BA%E5%9C%BA.yaml",
        'subscription-userinfo': 'upload=1073741824; download=2147483648; total=107374182400; expire=4102444800',
        'x-myclash-demo': DEMO_MARKER,
      });
      res.end(DEMO_YAML);
    } else {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('not found');
    }
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(SOURCE_PORT, HOST, resolve));
  return { reused: false, close: () => new Promise((r) => server.close(r)) };
}

async function pickPort(candidates) {
  for (const p of candidates) if (await portFree(p)) return p;
  throw new Error(`没有空闲端口（试过 ${candidates.join('、')}）`);
}

async function waitReady(url, child) {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`wrangler 已退出（代码 ${child.exitCode}）`);
    try {
      const { res } = await get(url, 2000);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('等待 Worker 启动超时');
}

/** 自检：静态资源 + 示例订阅转换（不打印 TOKEN） */
async function selfCheck(base) {
  const results = [];
  const check = (name, ok, detail = '') => {
    results.push({ name, ok, detail });
    console.log(`${ok ? '✔' : '✖'} ${name}${detail ? `：${detail}` : ''}`);
  };
  const page = await get(`${base}/`);
  check('管理页', page.res.ok && page.text.includes('id="view-list"'), `HTTP ${page.res.status}`);
  for (const asset of ['/script.js', '/shadowrocket.conf']) {
    const r = await get(`${base}${asset}`);
    check(`静态资源 ${asset}`, r.res.ok && !/^\s*<!doctype/i.test(r.text), `HTTP ${r.res.status} · ${r.text.length} 字节`);
  }
  const created = await fetch(`${base}/api/subs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: '本地示例', sources: [{ url: `http://${HOST}:${SOURCE_PORT}/demo.yaml` }] }),
  });
  const { token } = await created.json();
  check('创建示例订阅', created.status === 201 && /^[a-f0-9]{32}$/.test(token ?? ''), `HTTP ${created.status}`);
  for (const [format, test] of [
    ['mihomo', (t) => /\nproxy-groups:/.test(t) && /MATCH,漏网之鱼/.test(t)],
    ['singbox', (t) => JSON.parse(t).outbounds.some((o) => o.tag === '默认代理')],
    ['shadowrocket', (t) => /ss:\/\//.test(Buffer.from(t, 'base64').toString())],
  ]) {
    const r = await get(`${base}/sub/${token}?format=${format}`, 10_000);
    let ok = false;
    try { ok = r.res.ok && test(r.text); } catch {}
    check(`示例转换 ${format}`, ok, `HTTP ${r.res.status} · ${r.res.headers.get('content-type')} · 节点 ${r.res.headers.get('x-myclash-nodes')}`);
  }
  const rules = await get(`${base}/api/rules`);
  check('不连 GitHub（规则状态返回未配置）', rules.res.status === 501, `HTTP ${rules.res.status}`);
  return results.every((r) => r.ok);
}

async function main() {
  const demo = await startDemoSource();
  const port = await pickPort(WORKER_PORTS);
  const inspectorPort = await pickPort([9239, 9240, 9241, 9242, 9243]);
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'myclash-preview-'));
  const emptyEnv = path.join(tmp, 'empty.env');
  writeFileSync(emptyEnv, '');

  const args = [
    path.join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js'), 'dev',
    '--local',
    '--ip', HOST,
    '--port', String(port),
    '--inspector-port', String(inspectorPort),
    '--persist-to', path.join(tmp, 'state'),
    '--env-file', emptyEnv, // 不读 .dev.vars / .env 里的密钥
    '--var', 'GITHUB_REPO:', '--var', 'GITHUB_TOKEN:', // 不查 GitHub、不触发 Actions
    '--log-level', 'warn', // 不输出逐条请求（里面有 /sub/<TOKEN>）
    '--show-interactive-dev-session=false',
  ];
  const child = spawn(process.execPath, args, {
    cwd: root,
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false', GITHUB_TOKEN: '', CLOUDFLARE_API_TOKEN: '', CLOUDFLARE_ACCOUNT_ID: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const forward = (stream, out) => stream.on('data', (chunk) => out.write(redact(chunk.toString())));
  forward(child.stdout, process.stdout);
  forward(child.stderr, process.stderr);

  let closing = false;
  const shutdown = async (code = 0) => {
    if (closing) return;
    closing = true;
    child.kill();
    await demo.close();
    await new Promise((r) => setTimeout(r, 300));
    rmSync(tmp, { recursive: true, force: true });
    process.exit(code);
  };
  process.on('SIGINT', () => shutdown(0));
  process.on('SIGTERM', () => shutdown(0));
  child.on('exit', (code) => { if (!closing) { console.error(`wrangler 已退出（代码 ${code}）`); shutdown(code || 1); } });

  const base = `http://${HOST}:${port}`;
  await waitReady(`${base}/`, child);
  console.log([
    '',
    `MyClash 本机预览：${base}/`,
    `示例订阅源：http://${HOST}:${SOURCE_PORT}/demo.yaml${demo.reused ? '（沿用已在运行的示例源）' : ''}`,
    '在「新建订阅」里把示例源当机场订阅贴进去，只验证格式（示例节点不能联网）；也可以贴自己的 HTTP(S) 订阅，由本机 Worker 转换。',
    'KV 是临时的，按 Ctrl+C 退出后清除。',
    '',
  ].join('\n'));

  if (CHECK) {
    const ok = await selfCheck(base).catch((err) => { console.error(`自检出错：${redact(String(err?.message ?? err))}`); return false; });
    await shutdown(ok ? 0 : 1);
  }
}

main().catch((err) => {
  console.error(`本机预览启动失败：${redact(String(err?.message ?? err))}`);
  process.exit(1);
});
