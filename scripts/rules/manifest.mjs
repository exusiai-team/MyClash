// manifest.json：快照里每个文件的大小、SHA-256、规则条数，以及每个 provider 对应的 sing-box 文件。
// 不写时间，内容没变 manifest 就一样，CI 据此判断「无变化不发布」
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { MANIFEST_FILE, MANIFEST_SCHEMA, MAX_DROP_RATIO, MAX_TOTAL_DROP_RATIO, MIN_DROP_ABS } from './constants.mjs';

export const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

const sortKeys = (obj) => Object.fromEntries(Object.entries(obj).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

export function buildManifest({ tools, files, providers }) {
  const sortedFiles = sortKeys(files);
  return {
    schema: MANIFEST_SCHEMA,
    tools,
    totals: {
      files: Object.keys(sortedFiles).length,
      providers: Object.keys(providers).length,
      rules: Object.values(sortedFiles).reduce((n, f) => n + f.count, 0),
    },
    files: sortedFiles,
    providers: sortKeys(providers),
  };
}

export const manifestText = (manifest) => JSON.stringify(manifest, null, 2) + '\n';

// 快照目录里所有文件（相对路径，/ 分隔），跳过 .git
export async function listFiles(dir) {
  const out = [];
  const walk = async (d) => {
    for (const e of await readdir(d, { withFileTypes: true })) {
      if (e.name === '.git') continue;
      const p = join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else out.push(relative(dir, p).split(sep).join('/'));
    }
  };
  await walk(dir);
  return out.sort();
}

export async function readManifest(dir) {
  try {
    return JSON.parse(await readFile(join(dir, MANIFEST_FILE), 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw new Error(`${join(dir, MANIFEST_FILE)} 读不了：${err.message}`);
  }
}

/**
 * 跟上一版比：文件 / provider 消失、单个文件或总数条数突降都算问题。
 * previous 为 { files: { path: { count } }, providers?: {...} }（旧版没有 manifest 时由调用方拼出 files）
 */
export function compareCounts(previous, current, { maxDropRatio = MAX_DROP_RATIO, minDropAbs = MIN_DROP_ABS, maxTotalDropRatio = MAX_TOTAL_DROP_RATIO } = {}) {
  const problems = [];
  if (!previous) return problems;
  for (const [path, prev] of Object.entries(previous.files ?? {})) {
    if (typeof prev.count !== 'number') continue;
    const cur = current.files[path];
    if (!cur) {
      problems.push(`${path} 在新快照里不见了（上一版 ${prev.count} 条）`);
      continue;
    }
    const drop = prev.count - cur.count;
    if (drop >= minDropAbs && drop / prev.count > maxDropRatio) {
      problems.push(`${path} 条数突降：${prev.count} → ${cur.count}（-${((drop / prev.count) * 100).toFixed(1)}%）`);
    }
  }
  for (const id of Object.keys(previous.providers ?? {})) {
    if (!current.providers?.[id]) problems.push(`provider ${id} 在新快照里不见了`);
  }
  const prevTotal = Object.values(previous.files ?? {}).reduce((n, f) => n + (typeof f.count === 'number' ? f.count : 0), 0);
  const curTotal = Object.entries(current.files)
    .filter(([path]) => typeof previous.files?.[path]?.count === 'number')
    .reduce((n, [, f]) => n + f.count, 0);
  if (prevTotal > 0 && (prevTotal - curTotal) / prevTotal > maxTotalDropRatio) {
    problems.push(`总条数突降：${prevTotal} → ${curTotal}`);
  }
  return problems;
}

// 内容是否变化：文件集合或任一文件哈希不同（上一版有新快照没有的文件，例如旧的 script.js，也算变化）
export function snapshotChanged(previousFiles, previousManifest, currentManifest) {
  if (!previousManifest) return true;
  const cur = Object.keys(currentManifest.files);
  const listed = new Set([...cur, MANIFEST_FILE]);
  if (previousFiles.some((f) => !listed.has(f))) return true;
  return JSON.stringify(previousManifest) !== JSON.stringify(currentManifest);
}
