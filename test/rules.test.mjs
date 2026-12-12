// 规则构建与校验的纯函数测试（不需要网络与内核）
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { localSnapshotPathOf, normalizeCatalog, sourceOf } from '../scripts/rules/catalog.mjs';
import { SUKKA_CLASSICAL_URL, SUKKA_MIN_DOMAINS, SUKKA_RULESET_URL, singboxFileOf } from '../scripts/rules/constants.mjs';
import { assertMrs, assertRuleText, fetchWithRetry, githubRawUrlOf, looksLikeHtml, mapLimit } from '../scripts/rules/fetch.mjs';
import { buildManifest, compareCounts, manifestText, sha256, snapshotChanged } from '../scripts/rules/manifest.mjs';
import { convertClassical, convertDomain, convertIpcidr, countDecompiled, wildcardRegex } from '../scripts/rules/singbox.mjs';
import { buildSukka, splitSukkaNonIp, sukkaClassicalText } from '../scripts/rules/sukka.mjs';
import { verifyStructure } from '../scripts/verify-rules.mjs';

// 迁自 test/parse.test.mjs（原 sync-scripts 的 Sukka 筛选）
test('Sukka 的 non_ip 规则：DOMAIN / DOMAIN-SUFFIX 并进 mrs，其余留给 classical', () => {
  const { domains, classical } = splitSukkaNonIp([
    'DOMAIN,a.example.com',
    'DOMAIN-SUFFIX,b.example.com',
    'DOMAIN-KEYWORD,adserver',
    'DOMAIN-WILDCARD,ads-*.tiktok.com',
    'IP-CIDR,1.2.3.0/24',
  ]);
  assert.deepEqual(domains, ['a.example.com', '+.b.example.com']);
  assert.deepEqual(classical, ['DOMAIN-KEYWORD,adserver', 'DOMAIN-WILDCARD,ads-*.tiktok.com', 'IP-CIDR,1.2.3.0/24']);
});

test('Sukka：数量不够就报错，够了就合并；classical 文本不带日期', () => {
  const domainset = Array.from({ length: SUKKA_MIN_DOMAINS }, (_, i) => `+.d${i}.com`).join('\n');
  const nonIp = Array.from({ length: 200 }, (_, i) => (i % 2 ? `DOMAIN,n${i}.com` : `DOMAIN-KEYWORD,k${i}`)).join('\n');
  const { domainLines, classicalLines } = buildSukka(`# Last Updated: x\n${domainset}`, [nonIp]);
  assert.equal(domainLines.length, SUKKA_MIN_DOMAINS + 100);
  assert.equal(classicalLines.length, 100);
  assert.throws(() => buildSukka('+.a.com\n', [nonIp]), /只有 1 个域名/);
  assert.throws(() => buildSukka(domainset, ['DOMAIN,a.com']), /non_ip 规则只有 1 条/);
  assert.doesNotMatch(sukkaClassicalText(['DOMAIN-KEYWORD,ad']), /\d{4}-\d{2}-\d{2}/);
});

// 迁自 test/parse.test.mjs
test('jsDelivr 的 /gh/ 地址换成 GitHub 原始文件地址', () => {
  assert.equal(
    githubRawUrlOf('https://fastly.jsdelivr.net/gh/appshubcc/bett-rules@meta/geo/geosite/category-ai-!cn.mrs'),
    'https://raw.githubusercontent.com/appshubcc/bett-rules/meta/geo/geosite/category-ai-!cn.mrs',
  );
  assert.equal(githubRawUrlOf('https://cdn.jsdelivr.net/gh/a/b@main/x.txt'), 'https://raw.githubusercontent.com/a/b/main/x.txt');
  assert.equal(githubRawUrlOf('https://example.com/x.txt'), 'https://example.com/x.txt');
});

test('Sukka 规则集仍在原来的 rules 分支路径', () => {
  assert.ok(SUKKA_RULESET_URL.endsWith('@rules/rules/sukka-reject.mrs'));
  assert.ok(SUKKA_CLASSICAL_URL.endsWith('@rules/rules/sukka-reject-classical.txt'));
  assert.equal(singboxFileOf('geolocation-!cn'), 'singbox/geolocation-!cn.srs');
});

test('上游内容检查：空、HTML、非 mrs 都拒绝', () => {
  assert.throws(() => assertRuleText('', 'u'), /内容为空/);
  assert.throws(() => assertRuleText('# only comment\n', 'u'), /没有任何规则/);
  assert.throws(() => assertRuleText('<!DOCTYPE html><html><body>403</body></html>', 'u'), /HTML/);
  assert.ok(looksLikeHtml('  \n<html lang="en">'));
  assert.equal(assertRuleText('+.a.com\n', 'u'), '+.a.com\n');
  assert.throws(() => assertMrs(Buffer.from('<html>' + 'x'.repeat(40)), 'u'), /不是 mrs 文件（返回的是 HTML）/);
  assert.throws(() => assertMrs(Buffer.alloc(0), 'u'), /为空/);
  const mrs = Buffer.concat([Buffer.from([0x28, 0xb5, 0x2f, 0xfd]), Buffer.alloc(20)]);
  assert.equal(assertMrs(mrs, 'u'), mrs);
});

test('抓取：5xx / 403 重试，404 立即失败，重试用尽报错', async () => {
  const seq = (statuses) => {
    const calls = [];
    const fetchImpl = async (url) => {
      calls.push(url);
      const s = statuses.shift();
      if (s === 'neterr') throw new Error('ECONNRESET');
      return new Response(s === 200 ? 'ok' : 'err', { status: s });
    };
    return { calls, fetchImpl };
  };
  const sleep = async () => {};
  const a = seq([503, 'neterr', 403, 200]);
  assert.equal(await fetchWithRetry('u', { fetchImpl: a.fetchImpl, sleep }), 'ok');
  assert.equal(a.calls.length, 4);
  const b = seq([404]);
  await assert.rejects(fetchWithRetry('u', { fetchImpl: b.fetchImpl, sleep }), /HTTP 404/);
  assert.equal(b.calls.length, 1);
  const c = seq([500, 500]);
  await assert.rejects(fetchWithRetry('u', { tries: 2, fetchImpl: c.fetchImpl, sleep }), /HTTP 500/);
});

test('并发抓取：任何一个失败整体失败', async () => {
  assert.deepEqual(await mapLimit([1, 2, 3], 2, async (x) => x * 2), [2, 4, 6]);
  await assert.rejects(
    mapLimit([1, 2, 3], 2, async (x) => {
      if (x === 2) throw new Error('boom');
      return x;
    }),
    /boom/,
  );
});

test('sing-box 转换：mihomo 域名写法的语义', () => {
  const { json, count } = convertDomain(['+.a.com', '.b.com', 'c.com', '*.d.com', '+.*.e.com', 'Mijia Cloud', 'c.com']);
  assert.equal(count, 6); // c.com 去重
  const [rule] = json.rules;
  assert.deepEqual(rule.domain_suffix, ['.b.com', 'a.com']);
  assert.deepEqual(rule.domain, ['c.com', 'mijia cloud']);
  assert.deepEqual(rule.domain_regex, ['^(.+\\.)?[^.]+\\.e\\.com$', '^[^.]+\\.d\\.com$']);
  assert.throws(() => convertDomain(['a*b.com']), /通配/);
  assert.throws(() => convertDomain(['a.com,x']), /不是域名/);
});

test('sing-box 转换：IP 段与 classical（域名类与 IP 类分成两条规则）', () => {
  assert.deepEqual(convertIpcidr(['1.2.3.0/24', '2001:DB8::/32']).json.rules, [{ ip_cidr: ['1.2.3.0/24', '2001:db8::/32'] }]);
  assert.throws(() => convertIpcidr(['not-an-ip']), /不是 IP 段/);
  const { json, count } = convertClassical([
    'DOMAIN,a.com',
    'DOMAIN-SUFFIX,b.com',
    'DOMAIN-KEYWORD,adserver',
    'DOMAIN-WILDCARD,ads-*.t?k.com',
    'DOMAIN-REGEX,^x\\d+\\.com$',
    'IP-CIDR,1.2.3.0/24,no-resolve',
    'IP-CIDR6,2001:db8::/32',
  ]);
  assert.equal(count, 7);
  assert.equal(json.rules.length, 2);
  assert.deepEqual(json.rules[0].domain_regex, ['^ads-.*\\.t.k\\.com$', '^x\\d+\\.com$']);
  assert.deepEqual(json.rules[1], { ip_cidr: ['1.2.3.0/24', '2001:db8::/32'] });
  assert.throws(() => convertClassical(['IP-ASN,13335']), /表达不了/);
  assert.equal(wildcardRegex('a.*'), '^a\\..*$');
});

test('sing-box 反编译结果计数：单元素数组写成字符串也算', () => {
  assert.equal(countDecompiled({ version: 2, rules: [{ domain: 'a.com', domain_suffix: ['b', 'c'] }, { ip_cidr: '1.1.1.1/32' }] }), 4);
  assert.throws(() => countDecompiled({}), /结构不对/);
});

test('provider 目录：校验、排序，本仓库快照地址用本次构建的文件', () => {
  const list = normalizeCatalog({
    zeta: { type: 'http', behavior: 'domain', format: 'mrs', url: 'https://fastly.jsdelivr.net/gh/x/y@meta/a.mrs' },
    'sukka-reject': { type: 'http', behavior: 'domain', format: 'mrs', url: SUKKA_RULESET_URL },
    'geolocation-!cn': { type: 'http', behavior: 'domain', format: 'mrs', url: 'https://cdn.jsdelivr.net/gh/x/y@meta/g.mrs' },
  });
  assert.deepEqual(list.map((p) => p.id), ['geolocation-!cn', 'sukka-reject', 'zeta']);
  assert.deepEqual(sourceOf(list[1]), { kind: 'local', path: 'rules/sukka-reject.mrs' });
  assert.deepEqual(sourceOf(list[2]), { kind: 'remote', url: 'https://raw.githubusercontent.com/x/y/meta/a.mrs' });
  assert.equal(localSnapshotPathOf('https://raw.githubusercontent.com/exusiai-team/MyClash/rules/rules/sukka-reject-classical.txt'), 'rules/sukka-reject-classical.txt');
  assert.equal(localSnapshotPathOf('https://cdn.jsdmirror.com/gh/exusiai-team/MyClash@main/public/x.txt'), null);
  assert.throws(() => normalizeCatalog({}), /空的/);
  assert.throws(() => normalizeCatalog({ 'a/b': { behavior: 'domain', format: 'mrs', url: 'https://x/a.mrs' } }), /文件名/);
  assert.throws(() => normalizeCatalog({ a: { behavior: 'domain', format: 'mrs', url: 'http://x/a.mrs' } }), /https/);
  assert.throws(() => normalizeCatalog({ a: { behavior: 'classical', format: 'mrs', url: 'https://x/a.mrs' } }), /classical/);
  assert.throws(() => normalizeCatalog({ a: { behavior: 'classical', format: 'text', url: 'https://x/script.js' } }), /远程 JS/);
});

const manifestOf = (counts, providers = {}) =>
  buildManifest({
    tools: { mihomo: 'v1', 'sing-box': '1' },
    files: Object.fromEntries(Object.entries(counts).map(([p, count]) => [p, { bytes: 1, sha256: p, count }])),
    providers,
  });

test('数量突降：单个文件、总数、消失的文件与 provider 都拦下；小幅波动放行', () => {
  const prev = manifestOf({ 'a.srs': 1000, 'b.srs': 10, 'c.srs': 5000 }, { a: {}, b: {} });
  assert.deepEqual(compareCounts(prev, manifestOf({ 'a.srs': 950, 'b.srs': 1, 'c.srs': 5000 }, { a: {}, b: {} })), []); // b 只少 9 条
  const problems = compareCounts(prev, manifestOf({ 'a.srs': 500, 'c.srs': 5000 }, { a: {} }));
  assert.ok(problems.some((p) => /a\.srs 条数突降：1000 → 500/.test(p)));
  assert.ok(problems.some((p) => /b\.srs 在新快照里不见了/.test(p)));
  assert.ok(problems.some((p) => /provider b/.test(p)));
  assert.ok(compareCounts(prev, manifestOf({ 'a.srs': 1000, 'b.srs': 10, 'c.srs': 4000 }, { a: {}, b: {} })).some((p) => /总条数突降/.test(p)));
  assert.deepEqual(compareCounts(null, prev), []);
});

test('有无变化：manifest 相同且没有多余旧文件才算没变', () => {
  const m = manifestOf({ 'a.srs': 1 });
  assert.equal(snapshotChanged(['a.srs', 'manifest.json'], m, manifestOf({ 'a.srs': 1 })), false);
  assert.equal(snapshotChanged(['a.srs', 'manifest.json', 'script.js'], m, m), true);
  assert.equal(snapshotChanged(['a.srs', 'manifest.json'], m, manifestOf({ 'a.srs': 2 })), true);
  assert.equal(snapshotChanged(['rules/sukka-reject.mrs'], null, m), true);
  assert.equal(manifestText(m), manifestText(manifestOf({ 'a.srs': 1 }))); // 不含时间，可比较
});

test('结构校验：哈希、多余脚本、HTML、缺 provider 文件', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rules-verify-'));
  try {
    const mrs = Buffer.concat([Buffer.from([0x28, 0xb5, 0x2f, 0xfd]), Buffer.alloc(20)]);
    const txt = Buffer.from('# h\nDOMAIN-KEYWORD,ad\n');
    const srs = Buffer.from('SRS\x02data');
    await mkdir(join(dir, 'rules'));
    await mkdir(join(dir, 'singbox'));
    await writeFile(join(dir, 'rules/sukka-reject.mrs'), mrs);
    await writeFile(join(dir, 'rules/sukka-reject-classical.txt'), txt);
    await writeFile(join(dir, 'singbox/a.srs'), srs);
    const entry = (buf, count) => ({ bytes: buf.length, sha256: sha256(buf), count });
    const manifest = buildManifest({
      tools: {},
      files: {
        'rules/sukka-reject.mrs': entry(mrs, SUKKA_MIN_DOMAINS),
        'rules/sukka-reject-classical.txt': entry(txt, 1),
        'singbox/a.srs': entry(srs, 3),
      },
      providers: { a: { singbox: 'singbox/a.srs' } },
    });
    await writeFile(join(dir, 'manifest.json'), manifestText(manifest));
    assert.deepEqual((await verifyStructure(dir)).problems, []);

    // provider 是境外 mrs 却没有镜像文件 → 报缺镜像（Mihomo 客户端会 404）
    const missingMirror = buildManifest({
      tools: {},
      files: manifest.files,
      providers: { a: { singbox: 'singbox/a.srs', format: 'mrs', url: 'https://fastly.jsdelivr.net/gh/x/y@meta/a.mrs' } },
    });
    await writeFile(join(dir, 'manifest.json'), manifestText(missingMirror));
    assert.ok((await verifyStructure(dir)).problems.some((p) => /provider a 没有镜像 rules\/a\.mrs/.test(p)));
    await writeFile(join(dir, 'manifest.json'), manifestText(manifest));

    await writeFile(join(dir, 'script.js'), 'x');
    await writeFile(join(dir, 'rules/sukka-reject-classical.txt'), '<html><body>502</body></html>');
    const { problems } = await verifyStructure(dir);
    assert.ok(problems.some((p) => /不能有脚本：script\.js/.test(p)));
    assert.ok(problems.some((p) => /sukka-reject-classical\.txt 是 HTML/.test(p)));
    assert.ok(problems.some((p) => /SHA-256/.test(p)));

    manifest.providers.b = { singbox: 'singbox/b.srs' };
    await writeFile(join(dir, 'manifest.json'), manifestText(manifest));
    assert.ok((await verifyStructure(dir)).problems.some((p) => /provider b 没有对应的 singbox\/b\.srs/.test(p)));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
