// 校验规则快照目录（build-rules.mjs 的输出，或从 rules 分支取出的内容），通过才允许发布。
//
// 用法：node scripts/verify-rules.mjs <快照目录> [--previous <上一版目录>] [--allow-drop] [--no-binaries] [--any-tool-version]
//
// 检查：
//   结构   manifest.json 合法；磁盘上的文件与 manifest 一一对应（不多不少，不能有 .js 等脚本）；
//          每个 provider 都有 singbox/<ID>.srs；境外 CDN 上的 mrs provider 都有镜像 rules/<ID>.mrs；Sukka 两个文件在原路径
//   内容   大小与 SHA-256 一致；条数大于 0；txt 不是 HTML 且条数对得上；mrs / srs 文件头正确；Sukka 域名数达到下限
//   内核   （默认开，--no-binaries 关）mihomo 解码每个 mrs、sing-box 反编译每个 srs，条数与 manifest 一致；
//          每个 srs 抽一条规则用 sing-box rule-set match 回查；真正启动 mihomo 加载 Sukka 两个规则集，
//          从 external-controller 读 ruleCount（mihomo -t 不加载规则集，检查不出坏文件）
//   上一版 （--previous）文件或 provider 消失、条数突降（见 constants.mjs 的阈值）就失败，--allow-drop 只警告；
//          同时判断内容有没有变化
// 结果：失败时退出码 1；设了 GITHUB_OUTPUT 就写 changed=true|false 与 problems=<数量>
import { spawn } from 'node:child_process';
import { appendFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { MANIFEST_FILE, MANIFEST_SCHEMA, RULES_CDN_BASE, SUKKA_CLASSICAL_FILE, SUKKA_MIN_DOMAINS, SUKKA_RULESET_FILE, mihomoFileOf, singboxFileOf } from './rules/constants.mjs';
import { assertMrs, contentLines, looksLikeHtml } from './rules/fetch.mjs';
import { compareCounts, listFiles, readManifest, sha256, snapshotChanged } from './rules/manifest.mjs';
import { countDecompiled } from './rules/singbox.mjs';
import { assertPinnedVersions, mihomoBin, mihomoConvert, singBoxDecompile, singBoxMatch, toolVersions } from './rules/tools.mjs';

const SRS_MAGIC = 'SRS';

/**
 * 不调用内核的检查：返回 { manifest, problems }
 */
export async function verifyStructure(dir) {
  const problems = [];
  const manifest = await readManifest(dir);
  if (!manifest) return { manifest: null, problems: [`${dir} 没有 ${MANIFEST_FILE}`] };
  if (manifest.schema !== MANIFEST_SCHEMA) problems.push(`manifest schema 是 ${manifest.schema}，应为 ${MANIFEST_SCHEMA}`);
  const files = manifest.files ?? {};
  const providers = manifest.providers ?? {};
  if (Object.keys(providers).length === 0) problems.push('manifest 里没有 provider');

  const onDisk = await listFiles(dir);
  const listed = new Set([...Object.keys(files), MANIFEST_FILE]);
  for (const f of onDisk) {
    if (!listed.has(f)) problems.push(`多出 manifest 没列的文件：${f}`);
    if (/\.(m?js|cjs)$/i.test(f)) problems.push(`快照里不能有脚本：${f}`);
  }
  const disk = new Set(onDisk);
  for (const required of [SUKKA_RULESET_FILE, SUKKA_CLASSICAL_FILE]) if (!files[required]) problems.push(`缺少 ${required}`);
  for (const [id, p] of Object.entries(providers)) {
    if (p.singbox !== singboxFileOf(id) || !files[p.singbox]) problems.push(`provider ${id} 没有对应的 ${singboxFileOf(id)}`);
    // Mihomo 客户端从镜像下载这些规则集，缺了就是 404
    const remoteMrs = p.format === 'mrs' && typeof p.url === 'string' && !p.url.startsWith(RULES_CDN_BASE);
    if (remoteMrs && (p.mihomo !== mihomoFileOf(id) || !files[p.mihomo])) problems.push(`provider ${id} 没有镜像 ${mihomoFileOf(id)}`);
  }

  for (const [path, f] of Object.entries(files)) {
    if (!disk.has(path)) {
      problems.push(`缺少文件：${path}`);
      continue;
    }
    const buf = await readFile(join(dir, path));
    if (buf.length !== f.bytes) problems.push(`${path} 大小不对：${buf.length}，manifest 写的是 ${f.bytes}`);
    if (sha256(buf) !== f.sha256) problems.push(`${path} 的 SHA-256 与 manifest 不符`);
    if (!Number.isInteger(f.count) || f.count <= 0) problems.push(`${path} 的条数不对：${f.count}`);
    if (path.endsWith('.txt')) {
      const text = buf.toString('utf8');
      if (looksLikeHtml(text)) problems.push(`${path} 是 HTML`);
      else if (contentLines(text).length !== f.count) problems.push(`${path} 有 ${contentLines(text).length} 条，manifest 写的是 ${f.count}`);
    } else if (path.endsWith('.mrs')) {
      try {
        assertMrs(buf, path);
      } catch (err) {
        problems.push(err.message);
      }
    } else if (path.endsWith('.srs')) {
      if (buf.subarray(0, 3).toString('latin1') !== SRS_MAGIC) problems.push(`${path} 不是 sing-box 规则集`);
    } else {
      problems.push(`不认识的文件类型：${path}`);
    }
  }
  if (files[SUKKA_RULESET_FILE] && files[SUKKA_RULESET_FILE].count < SUKKA_MIN_DOMAINS) {
    problems.push(`${SUKKA_RULESET_FILE} 只有 ${files[SUKKA_RULESET_FILE].count} 个域名，低于 ${SUKKA_MIN_DOMAINS}`);
  }
  return { manifest, problems };
}

// 反编译结果里抽一条规则，拿去 match，确认 srs 真的能匹配
function sampleTarget(json) {
  for (const rule of json.rules) {
    const first = (v) => (Array.isArray(v) ? v[0] : v);
    if (rule.domain) return first(rule.domain);
    if (rule.domain_suffix) return first(rule.domain_suffix).replace(/^\./, 'sample.');
    if (rule.domain_keyword) return `sample-${first(rule.domain_keyword)}.example`;
    if (rule.ip_cidr) return first(rule.ip_cidr).split('/')[0];
  }
  return null; // 只有正则的规则集不抽查
}

const freePort = () =>
  new Promise((ok, fail) => {
    const s = createServer();
    s.once('error', fail);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });

// 真正启动 mihomo 加载 Sukka 两个规则集（file 类型），从 external-controller 读 ruleCount
// external-controller 比规则集先起来：provider 已经列出、还没加载完时 ruleCount 是 0、updatedAt 是零值（0001-01-01），
// 这时的条数不能算。全部加载过才返回 p0、p1… 的条数，否则返回 null。O(n)
export function loadedCounts(providers, n) {
  const list = Array.from({ length: n }, (_, i) => providers?.[`p${i}`]);
  return list.every((p) => p && typeof p.updatedAt === 'string' && !p.updatedAt.startsWith('0001-')) ? list.map((p) => p.ruleCount) : null;
}

async function mihomoLoadCounts(dir, files, workDir) {
  const port = await freePort();
  const abs = (p) => resolve(dir, p).split('\\').join('/');
  const config = [
    'mixed-port: 0',
    `external-controller: 127.0.0.1:${port}`,
    'log-level: warning',
    'rule-providers:',
    ...files.map((f, i) => `  p${i}: {type: file, behavior: ${f.behavior}, format: ${f.format}, path: '${abs(f.path)}'}`),
    'rules:',
    ...files.map((_, i) => `  - RULE-SET,p${i},REJECT${files[i].behavior === 'domain' ? '' : ',no-resolve'}`),
    '  - MATCH,DIRECT',
  ].join('\n');
  const home = join(workDir, 'mihomo');
  const configFile = join(workDir, 'mihomo.yaml');
  await writeFile(configFile, config + '\n');
  const child = spawn(mihomoBin(), ['-d', home, '-f', configFile], {
    env: { ...process.env, SAFE_PATHS: resolve(dir) },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (d) => (stderr += d));
  const exited = new Promise((r) => child.once('exit', r));
  let lastError = '还没有回应';
  try {
    for (let i = 0; i < 60; i++) {
      if (child.exitCode !== null) break;
      try {
        const res = await fetch(`http://127.0.0.1:${port}/providers/rules`, { signal: AbortSignal.timeout(1000) });
        if (res.ok) {
          const counts = loadedCounts((await res.json()).providers, files.length);
          if (counts) return counts;
          lastError = '规则集还没加载完';
        } else lastError = `HTTP ${res.status}`;
      } catch (err) {
        // 还没起来：记下原因，超时报错时带上
        lastError = err.message;
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error(`mihomo 没能加载规则集（最后一次：${lastError}）：${stderr.trim().split('\n').slice(-3).join(' ')}`);
  } finally {
    child.kill();
    await Promise.race([exited, new Promise((r) => setTimeout(r, 3000))]);
  }
}

export async function verifyWithBinaries(dir, manifest, { allowAnyToolVersion = false, log = console.log } = {}) {
  const problems = [];
  const versions = assertPinnedVersions(toolVersions(), { allowAny: allowAnyToolVersion });
  log(`内核：mihomo ${versions.mihomo}，sing-box ${versions['sing-box']}`);
  const workDir = await mkdtemp(join(tmpdir(), 'myclash-verify-'));
  try {
    for (const [path, f] of Object.entries(manifest.files)) {
      const file = join(dir, path);
      try {
        if (path.endsWith('.mrs')) {
          const out = join(workDir, 'decoded.txt');
          mihomoConvert(f.behavior, 'mrs', file, out);
          const n = contentLines(await readFile(out, 'utf8')).length;
          if (n !== f.count) problems.push(`${path}：mihomo 解码出 ${n} 条，manifest 写的是 ${f.count}`);
        } else if (path.endsWith('.srs')) {
          const out = join(workDir, 'decompiled.json');
          singBoxDecompile(file, out);
          const json = JSON.parse(await readFile(out, 'utf8'));
          const n = countDecompiled(json);
          if (n !== f.count) problems.push(`${path}：sing-box 反编译出 ${n} 条，manifest 写的是 ${f.count}`);
          const target = sampleTarget(json);
          if (target && !singBoxMatch(file, target)) problems.push(`${path}：抽查 ${target} 没有匹配`);
        }
      } catch (err) {
        problems.push(`${path}：${err.message}`);
      }
    }
    const loadFiles = [SUKKA_RULESET_FILE, SUKKA_CLASSICAL_FILE].filter((p) => manifest.files[p]).map((p) => ({ path: p, ...manifest.files[p] }));
    try {
      const counts = await mihomoLoadCounts(dir, loadFiles, workDir);
      for (const [i, f] of loadFiles.entries()) {
        // mrs 的 ruleCount 是 mihomo 内部计数（与逐行解码数口径不同），只要求加载出规则；文本规则集要求条数一致
        if (!(counts[i] > 0)) problems.push(`${f.path}：mihomo 加载出 ${counts[i]} 条`);
        else if (f.format === 'text' && counts[i] !== f.count) problems.push(`${f.path}：mihomo 加载出 ${counts[i]} 条，manifest 写的是 ${f.count}`);
        else log(`mihomo 加载 ${f.path}：${counts[i]} 条`);
      }
    } catch (err) {
      problems.push(err.message);
    }
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
  return problems;
}

// 上一版没有 manifest（旧 rules 分支）时，从 Sukka 两个文件拼出可比较的条数
async function legacyCounts(dir, { binaries }) {
  const files = {};
  const txt = join(dir, SUKKA_CLASSICAL_FILE);
  try {
    files[SUKKA_CLASSICAL_FILE] = { count: contentLines(await readFile(txt, 'utf8')).length };
  } catch {
    // 没有就不比
  }
  if (binaries) {
    const workDir = await mkdtemp(join(tmpdir(), 'myclash-legacy-'));
    try {
      const out = join(workDir, 'decoded.txt');
      mihomoConvert('domain', 'mrs', join(dir, SUKKA_RULESET_FILE), out);
      files[SUKKA_RULESET_FILE] = { count: contentLines(await readFile(out, 'utf8')).length };
    } catch {
      // 旧版没有或解不开就不比
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  }
  return { files };
}

export async function verifyRules(dir, { previous, allowDrop = false, binaries = true, allowAnyToolVersion = false, log = console.log } = {}) {
  dir = resolve(dir);
  const { manifest, problems } = await verifyStructure(dir);
  if (manifest && problems.length === 0 && binaries) problems.push(...(await verifyWithBinaries(dir, manifest, { allowAnyToolVersion, log })));
  const warnings = [];
  let changed = true;
  if (manifest && previous) {
    const prevDir = resolve(previous);
    let prevFiles = [];
    try {
      prevFiles = await listFiles(prevDir);
    } catch {
      // 上一版不存在（首次发布）
    }
    if (prevFiles.length) {
      const prevManifest = await readManifest(prevDir);
      const prevCounts = prevManifest ?? (await legacyCounts(prevDir, { binaries }));
      const drops = compareCounts(prevCounts, manifest);
      if (allowDrop) warnings.push(...drops);
      else problems.push(...drops);
      changed = snapshotChanged(prevFiles, prevManifest, manifest);
    } else {
      log('没有上一版，按首次发布处理');
    }
  }
  return { manifest, problems, warnings, changed };
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      previous: { type: 'string' },
      'allow-drop': { type: 'boolean', default: false },
      'no-binaries': { type: 'boolean', default: false },
      'any-tool-version': { type: 'boolean', default: false },
    },
  });
  if (positionals.length !== 1) throw new Error('用法：node scripts/verify-rules.mjs <快照目录> [--previous <目录>] [--allow-drop] [--no-binaries]');
  const result = await verifyRules(positionals[0], {
    previous: values.previous,
    allowDrop: values['allow-drop'],
    binaries: !values['no-binaries'],
    allowAnyToolVersion: values['any-tool-version'],
  });
  for (const w of result.warnings) console.warn(`警告：${w}`);
  for (const p of result.problems) console.error(`问题：${p}`);
  if (result.manifest) {
    const t = result.manifest.totals;
    console.log(`${t.files} 个文件，${t.providers} 个 provider，${t.rules} 条规则；${result.changed ? '与上一版不同' : '与上一版相同'}`);
  }
  if (process.env.GITHUB_OUTPUT) {
    await appendFile(process.env.GITHUB_OUTPUT, `changed=${result.changed}\nproblems=${result.problems.length}\n`);
  }
  if (result.problems.length) {
    console.error(`校验没通过（${result.problems.length} 个问题），不能发布`);
    process.exit(1);
  }
  console.log('校验通过');
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
