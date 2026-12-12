// 构建规则快照（不含任何脚本）。输出目录结构：
//   rules/sukka-reject.mrs            Sukka Reject Base 域名集（原有路径不变，Mihomo 用）
//   rules/sukka-reject-classical.txt  Sukka 里 mrs 放不下的关键词、通配、IP 规则（原有路径不变，Mihomo 用）
//   rules/<provider 原 ID>.mrs        境外 CDN 上的 mrs 规则集（bett-rules）原样镜像，Mihomo 改从国内镜像直连下载
//   singbox/<provider 原 ID>.srs      每个实际规则 provider 一份 sing-box 规则集
//   manifest.json                     每个文件的大小、SHA-256、规则条数（不含时间，内容不变就不变）
// provider 目录取自本地规划器 src/core/planner.js 的 createPlan（不执行上游 JS）；sing-box 规则集的内容
// 来自 provider 地址上的同一份 mrs，经 mihomo 解码后转换，跟 Mihomo 客户端加载的内容一致。
// 先在临时目录里全部做完并自检，任何一步失败（抓取、空内容、HTML、数量不够、转换或回读不一致）都不动输出目录。
//
// 用法：node scripts/build-rules.mjs --out <目录> [--catalog <provider 目录 JSON>] [--planner src/core/planner.js]
//         [--concurrency 4] [--any-tool-version] [--force]
// 需要 mihomo 与 sing-box（PATH 里，或用 MIHOMO、SING_BOX 环境变量指定），版本见 scripts/rules/constants.mjs
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import {
  MANIFEST_FILE,
  SUKKA_CLASSICAL_FILE,
  SUKKA_NON_IP_URLS,
  SUKKA_REJECT_URL,
  SUKKA_RULESET_FILE,
  mihomoFileOf,
  singboxFileOf,
} from './rules/constants.mjs';
import { loadCatalog, normalizeCatalog, sourceOf } from './rules/catalog.mjs';
import { assertMrs, assertRuleText, contentLines, fetchWithRetry, mapLimit } from './rules/fetch.mjs';
import { buildManifest, manifestText, sha256 } from './rules/manifest.mjs';
import { convertLines, countDecompiled } from './rules/singbox.mjs';
import { buildSukka, sukkaClassicalText } from './rules/sukka.mjs';
import { assertPinnedVersions, mihomoConvert, singBoxCompile, singBoxDecompile, toolVersions } from './rules/tools.mjs';

async function decodeMrs(behavior, mrsPath, workDir, name) {
  const out = join(workDir, `${name}.decoded.txt`);
  mihomoConvert(behavior, 'mrs', mrsPath, out);
  return contentLines(await readFile(out, 'utf8'));
}

async function yamlPayload(text, url) {
  const { load } = await import('js-yaml');
  const doc = load(text);
  if (!doc || !Array.isArray(doc.payload)) throw new Error(`${url} 不是带 payload 的 YAML 规则集`);
  return doc.payload.map((x) => String(x).trim()).filter(Boolean);
}

// provider 的规则内容（文本行），与 Mihomo 客户端加载的一致。远程 mrs 同时原样写进快照的 rules/<ID>.mrs（镜像）
async function providerLines(p, { stageDir, workDir, fetchText, fetchBinary }) {
  const src = sourceOf(p);
  if (src.kind === 'inline') return p.payload;
  if (src.kind === 'local') {
    const file = join(stageDir, src.path);
    try {
      await stat(file);
    } catch {
      throw new Error(`provider ${p.id} 指向本仓库快照的 ${src.path}，但本次构建没有生成这个文件`);
    }
    if (p.format === 'mrs') return decodeMrs(p.behavior, file, workDir, `local-${p.id}`);
    const text = assertRuleText(await readFile(file, 'utf8'), src.path);
    return p.format === 'yaml' ? yamlPayload(text, src.path) : contentLines(text);
  }
  if (p.format === 'mrs') {
    const buf = assertMrs(await fetchBinary(src.url), src.url);
    const file = join(stageDir, mihomoFileOf(p.id));
    await writeFile(file, buf);
    return decodeMrs(p.behavior, file, workDir, `remote-${p.id}`);
  }
  const text = assertRuleText(await fetchText(src.url), src.url);
  return p.format === 'yaml' ? yamlPayload(text, src.url) : contentLines(text);
}

// 境外 CDN 上的 mrs（不在本仓库快照里）要镜像；与 Mihomo 渲染器改写下载地址的条件相同（src/renderers/mihomo/index.js）
export const isMirrored = (p) => p.format === 'mrs' && sourceOf(p).kind === 'remote';

async function buildSingbox(p, lines, { stageDir, workDir }) {
  if (lines.length === 0) throw new Error(`provider ${p.id} 没有任何规则`);
  const { json, count } = convertLines(p.behavior, lines);
  if (count === 0) throw new Error(`provider ${p.id} 转换后没有任何规则`);
  const srcFile = join(workDir, `singbox-${p.id}.json`);
  await writeFile(srcFile, JSON.stringify(json));
  const out = join(stageDir, singboxFileOf(p.id));
  singBoxCompile(srcFile, out);
  // 回读：反编译出来的条数要跟写进去的一样
  const back = join(workDir, `singbox-${p.id}.decompiled.json`);
  singBoxDecompile(out, back);
  const backCount = countDecompiled(JSON.parse(await readFile(back, 'utf8')));
  if (backCount !== count) throw new Error(`provider ${p.id} 的 sing-box 规则集回读条数不对：写入 ${count}，读回 ${backCount}`);
  return count;
}

async function fileEntry(stageDir, path, extra) {
  const buf = await readFile(join(stageDir, path));
  return { bytes: buf.length, sha256: sha256(buf), ...extra };
}

/**
 * 构建到 outDir；返回 manifest。fetchText / fetchBinary 可注入
 */
export async function buildRules({
  outDir,
  catalogPath,
  plannerPath,
  concurrency = 4,
  allowAnyToolVersion = false,
  force = false,
  fetchText = (url) => fetchWithRetry(url),
  fetchBinary = (url) => fetchWithRetry(url, { binary: true }),
  log = console.log,
}) {
  outDir = resolve(outDir);
  await guardOutDir(outDir, force);
  const tools = assertPinnedVersions(toolVersions(), { allowAny: allowAnyToolVersion });
  log(`mihomo ${tools.mihomo}，sing-box ${tools['sing-box']}`);
  const providers = normalizeCatalog(await loadCatalog({ catalogPath, plannerPath }));
  log(`规则 provider ${providers.length} 个：${providers.map((p) => p.id).join(', ')}`);

  await mkdir(dirname(outDir), { recursive: true });
  const stageDir = await mkdtemp(join(dirname(outDir), `.${basename(outDir)}.staging-`));
  const workDir = await mkdtemp(join(tmpdir(), 'myclash-rules-'));
  try {
    await mkdir(join(stageDir, 'rules'), { recursive: true });
    await mkdir(join(stageDir, 'singbox'), { recursive: true });
    const files = {};

    // Sukka：三份清单都要抓到且通过检查才继续
    const sukkaUrls = [SUKKA_REJECT_URL, ...SUKKA_NON_IP_URLS];
    const [domainset, ...nonIp] = await Promise.all(sukkaUrls.map(async (u) => assertRuleText(await fetchText(u), u)));
    const { domainLines, classicalLines } = buildSukka(domainset, nonIp);
    const sukkaTxt = join(workDir, 'sukka-reject.txt');
    await writeFile(sukkaTxt, domainLines.join('\n') + '\n');
    mihomoConvert('domain', 'text', sukkaTxt, join(stageDir, SUKKA_RULESET_FILE));
    const sukkaCount = (await decodeMrs('domain', join(stageDir, SUKKA_RULESET_FILE), workDir, 'sukka-reject')).length;
    await writeFile(join(stageDir, SUKKA_CLASSICAL_FILE), sukkaClassicalText(classicalLines));
    files[SUKKA_RULESET_FILE] = await fileEntry(stageDir, SUKKA_RULESET_FILE, { count: sukkaCount, behavior: 'domain', format: 'mrs', sources: [SUKKA_REJECT_URL, ...SUKKA_NON_IP_URLS] });
    files[SUKKA_CLASSICAL_FILE] = await fileEntry(stageDir, SUKKA_CLASSICAL_FILE, { count: classicalLines.length, behavior: 'classical', format: 'text', sources: SUKKA_NON_IP_URLS });
    log(`Sukka Reject Base：${sukkaCount} 个域名 → ${SUKKA_RULESET_FILE}，${classicalLines.length} 条规则 → ${SUKKA_CLASSICAL_FILE}`);

    // 每个 provider 一份 sing-box 规则集；任何一个失败整体失败
    const ctx = { stageDir, workDir, fetchText, fetchBinary };
    const counts = await mapLimit(providers, concurrency, async (p) => {
      try {
        const lines = await providerLines(p, ctx);
        const count = await buildSingbox(p, lines, ctx);
        log(`${p.id}：${lines.length} 行 → ${singboxFileOf(p.id)}（${count} 条）`);
        return { lines: lines.length, count };
      } catch (err) {
        throw new Error(`provider ${p.id}：${err.message}`);
      }
    });
    const providerMap = {};
    for (const [i, p] of providers.entries()) {
      const path = singboxFileOf(p.id);
      files[path] = await fileEntry(stageDir, path, { count: counts[i].count, behavior: p.behavior, format: 'srs', provider: p.id });
      const mirrored = isMirrored(p);
      if (mirrored) files[mihomoFileOf(p.id)] = await fileEntry(stageDir, mihomoFileOf(p.id), { count: counts[i].lines, behavior: p.behavior, format: 'mrs', provider: p.id, sources: [p.url] });
      providerMap[p.id] = {
        behavior: p.behavior,
        format: p.format,
        ...(p.url && { url: p.url }),
        sourceLines: counts[i].lines,
        singbox: path,
        ...(mirrored && { mihomo: mihomoFileOf(p.id) }),
      };
    }

    const manifest = buildManifest({ tools, files, providers: providerMap });
    await writeFile(join(stageDir, MANIFEST_FILE), manifestText(manifest));

    // 全部完成才替换输出目录
    await rm(outDir, { recursive: true, force: true });
    await rename(stageDir, outDir);
    log(`完成：${manifest.totals.files} 个文件，${manifest.totals.rules} 条规则 → ${outDir}`);
    return manifest;
  } catch (err) {
    await rm(stageDir, { recursive: true, force: true });
    throw err;
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

// 输出目录已有内容却不是规则快照（没有 manifest.json）时不删，除非加 --force
async function guardOutDir(outDir, force) {
  let entries;
  try {
    entries = await readdir(outDir);
  } catch (err) {
    if (err.code === 'ENOENT') return;
    throw err;
  }
  if (entries.length === 0 || force) return;
  if (entries.includes('.git') || !entries.includes(MANIFEST_FILE)) {
    throw new Error(`${outDir} 已有内容且不是规则快照（没有 ${MANIFEST_FILE} 或含 .git），不覆盖；确认可删就加 --force`);
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      out: { type: 'string' },
      catalog: { type: 'string' },
      planner: { type: 'string' },
      concurrency: { type: 'string', default: '4' },
      'any-tool-version': { type: 'boolean', default: false },
      force: { type: 'boolean', default: false },
    },
  });
  if (!values.out) throw new Error('缺少 --out <目录>');
  await buildRules({
    outDir: values.out,
    catalogPath: values.catalog,
    plannerPath: values.planner,
    concurrency: Math.max(1, Number(values.concurrency) || 4),
    allowAnyToolVersion: values['any-tool-version'],
    force: values.force,
  });
}

// 用 pathToFileURL 比较，Windows 的路径（E:\...）才对得上
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
