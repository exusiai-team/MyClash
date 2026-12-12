// 规则构建端到端：上游用假数据注入，mihomo 与 sing-box 用真实二进制（MIHOMO、SING_BOX 环境变量，没设就跳过）。
// 另有一条不需要内核的：规则目录取自本地规划器，覆盖精简版的全部规则 provider，且不指向脚本
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildRules } from '../scripts/build-rules.mjs';
import { loadCatalog, normalizeCatalog, sourceOf } from '../scripts/rules/catalog.mjs';
import { SUKKA_CLASSICAL_URL, SUKKA_MIN_DOMAINS, SUKKA_NON_IP_URLS, SUKKA_REJECT_URL, SUKKA_RULESET_URL } from '../scripts/rules/constants.mjs';
import { verifyRules } from '../scripts/verify-rules.mjs';

const haveBinaries = Boolean(process.env.MIHOMO && process.env.SING_BOX);
const skip = haveBinaries ? false : '没设 MIHOMO / SING_BOX，跳过需要内核的测试';

// 精简版（rules 分支 6af54e1 的 script.js）实际用到的规则 provider
const LITE_PROVIDER_IDS = [
  'ai', 'apple', 'apple_cn', 'apple_ip', 'cn', 'cn_ip', 'douyin', 'fakeip_filter', 'games_cn', 'games_download_cn',
  'geolocation-!cn', 'geolocation-cn', 'google', 'google_ip', 'huggingface', 'microsoft_cn', 'nvidia_cn',
  'private', 'private_ip', 'sukka-reject', 'sukka-reject-classical', 'synology',
];

test('规则目录取自本地规划器：覆盖精简版全部 provider，Sukka 用本次构建的文件', async () => {
  const providers = normalizeCatalog(await loadCatalog());
  assert.deepEqual(providers.map((p) => p.id), [...LITE_PROVIDER_IDS].sort());
  const byId = Object.fromEntries(providers.map((p) => [p.id, p]));
  assert.equal(byId['sukka-reject'].url, SUKKA_RULESET_URL);
  assert.equal(byId['sukka-reject-classical'].url, SUKKA_CLASSICAL_URL);
  assert.equal(sourceOf(byId['sukka-reject']).kind, 'local');
  for (const p of providers) assert.doesNotMatch(p.url, /\.m?js$/);
});

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'rules-build-'));
  // 远程 mrs：用 mihomo 现做一份
  const txt = join(dir, 'remote.txt');
  await writeFile(txt, '+.example.com\nexact.example.org\n.sub.example.net\n');
  const mrs = join(dir, 'remote.mrs');
  execFileSync(process.env.MIHOMO, ['convert-ruleset', 'domain', 'text', txt, mrs]);
  const ipTxt = join(dir, 'ip.txt');
  await writeFile(ipTxt, '10.0.0.0/8\n2001:db8::/32\n');
  const ipMrs = join(dir, 'ip.mrs');
  execFileSync(process.env.MIHOMO, ['convert-ruleset', 'ipcidr', 'text', ipTxt, ipMrs]);
  const catalog = join(dir, 'catalog.json');
  await writeFile(
    catalog,
    JSON.stringify({
      demo: { type: 'http', behavior: 'domain', format: 'mrs', url: 'https://fastly.jsdelivr.net/gh/up/rules@meta/demo.mrs' },
      demo_ip: { type: 'http', behavior: 'ipcidr', format: 'mrs', url: 'https://fastly.jsdelivr.net/gh/up/rules@meta/demo_ip.mrs' },
      'sukka-reject': { type: 'http', behavior: 'domain', format: 'mrs', url: SUKKA_RULESET_URL },
      'sukka-reject-classical': { type: 'http', behavior: 'classical', format: 'text', url: SUKKA_CLASSICAL_URL },
    }),
  );
  const domainset = Array.from({ length: SUKKA_MIN_DOMAINS }, (_, i) => `+.ad${i}.example`).join('\n');
  const nonIp = [
    ...Array.from({ length: 150 }, (_, i) => `DOMAIN-KEYWORD,adk${i}`),
    ...Array.from({ length: 50 }, (_, i) => `DOMAIN,pcdn${i}.example`),
    'DOMAIN-WILDCARD,ads-*.tiktok.com',
    'IP-CIDR,1.2.3.0/24,no-resolve',
  ].join('\n');
  const texts = { [SUKKA_REJECT_URL]: domainset, [SUKKA_NON_IP_URLS[0]]: nonIp, [SUKKA_NON_IP_URLS[1]]: '# empty-ish\nDOMAIN,x.example\n' };
  const binaries = {
    'https://raw.githubusercontent.com/up/rules/meta/demo.mrs': await readFile(mrs),
    'https://raw.githubusercontent.com/up/rules/meta/demo_ip.mrs': await readFile(ipMrs),
  };
  const fetchText = async (url) => {
    if (!(url in texts)) throw new Error(`意外抓取 ${url}`);
    return texts[url];
  };
  const fetchBinary = async (url) => {
    if (!(url in binaries)) throw new Error(`意外抓取 ${url}`);
    return binaries[url];
  };
  return { dir, catalog, texts, binaries, fetchText, fetchBinary };
}

test('构建：Sukka 两个文件在原路径，每个 provider 一份 srs，校验通过；重建字节一致', { skip }, async () => {
  const f = await fixture();
  try {
    const out = join(f.dir, 'out');
    const opts = { catalogPath: f.catalog, fetchText: f.fetchText, fetchBinary: f.fetchBinary, log: () => {}, allowAnyToolVersion: true };
    const manifest = await buildRules({ outDir: out, ...opts });
    assert.deepEqual(Object.keys(manifest.files), [
      'rules/demo.mrs',
      'rules/demo_ip.mrs',
      'rules/sukka-reject-classical.txt',
      'rules/sukka-reject.mrs',
      'singbox/demo.srs',
      'singbox/demo_ip.srs',
      'singbox/sukka-reject-classical.srs',
      'singbox/sukka-reject.srs',
    ]);
    assert.equal(manifest.files['singbox/demo.srs'].count, 3);
    assert.equal(manifest.files['singbox/demo_ip.srs'].count, 2);
    // bett-rules（远程 mrs）原样镜像进 rules/<id>.mrs，字节与上游一致，manifest 里 provider 指向它
    assert.equal(manifest.files['rules/demo.mrs'].count, 3);
    assert.equal(manifest.files['rules/demo_ip.mrs'].count, 2);
    assert.deepEqual(await readFile(join(out, 'rules/demo.mrs')), f.binaries['https://raw.githubusercontent.com/up/rules/meta/demo.mrs']);
    assert.equal(manifest.providers.demo.mihomo, 'rules/demo.mrs');
    assert.equal(manifest.providers.demo_ip.mihomo, 'rules/demo_ip.mrs');
    assert.equal(manifest.files['rules/sukka-reject.mrs'].count, SUKKA_MIN_DOMAINS + 51);
    assert.equal(manifest.files['rules/sukka-reject-classical.txt'].count, 152);
    assert.equal(manifest.files['singbox/sukka-reject-classical.srs'].count, 152);
    assert.equal(manifest.files['singbox/sukka-reject.srs'].count, SUKKA_MIN_DOMAINS + 51);
    assert.ok(!(await readdir(out)).some((n) => n.endsWith('.js')));

    const result = await verifyRules(out, { allowAnyToolVersion: true, log: () => {} });
    assert.deepEqual(result.problems, []);

    // 同样的输入再建一次：与上一版相同，不发布
    const out2 = join(f.dir, 'out2');
    await buildRules({ outDir: out2, ...opts });
    const again = await verifyRules(out2, { previous: out, binaries: false });
    assert.equal(again.changed, false);
  } finally {
    await rm(f.dir, { recursive: true, force: true });
  }
});

test('构建：上游返回 HTML 或少了数据时报错，已有输出目录原样保留', { skip }, async () => {
  const f = await fixture();
  try {
    const out = join(f.dir, 'out');
    const base = { outDir: out, catalogPath: f.catalog, log: () => {}, allowAnyToolVersion: true };
    await buildRules({ ...base, fetchText: f.fetchText, fetchBinary: f.fetchBinary });
    const before = await readFile(join(out, 'manifest.json'), 'utf8');

    const htmlBinary = async (url) => (url.endsWith('demo_ip.mrs') ? Buffer.from('<!DOCTYPE html><html>rate limited</html>') : f.fetchBinary(url));
    await assert.rejects(buildRules({ ...base, fetchText: f.fetchText, fetchBinary: htmlBinary }), /demo_ip.*不是 mrs 文件（返回的是 HTML）/);
    const htmlText = async (url) => (url === SUKKA_REJECT_URL ? '<html><body>502 Bad Gateway</body></html>' : f.fetchText(url));
    await assert.rejects(buildRules({ ...base, fetchText: htmlText, fetchBinary: f.fetchBinary }), /HTML/);
    const short = async (url) => (url === SUKKA_REJECT_URL ? '+.a.com\n' : f.fetchText(url));
    await assert.rejects(buildRules({ ...base, fetchText: short, fetchBinary: f.fetchBinary }), /只有 1 个域名/);
    const down = async (url) => {
      if (url.endsWith('demo.mrs')) throw new Error('抓取失败：HTTP 503');
      return f.fetchBinary(url);
    };
    await assert.rejects(buildRules({ ...base, fetchText: f.fetchText, fetchBinary: down }), /HTTP 503/);

    assert.equal(await readFile(join(out, 'manifest.json'), 'utf8'), before);
    assert.deepEqual((await readdir(f.dir)).filter((n) => n.includes('staging')), []); // 没留下半成品
  } finally {
    await rm(f.dir, { recursive: true, force: true });
  }
});

test('构建：输出目录有别的内容（不是规则快照）时不覆盖', { skip }, async () => {
  const f = await fixture();
  try {
    const out = join(f.dir, 'out');
    await rm(out, { recursive: true, force: true });
    await writeFile(join(f.dir, 'keep.txt'), 'x');
    await assert.rejects(
      buildRules({ outDir: f.dir, catalogPath: f.catalog, fetchText: f.fetchText, fetchBinary: f.fetchBinary, log: () => {}, allowAnyToolVersion: true }),
      /不覆盖/,
    );
    assert.equal(await readFile(join(f.dir, 'keep.txt'), 'utf8'), 'x');
  } finally {
    await rm(f.dir, { recursive: true, force: true });
  }
});
