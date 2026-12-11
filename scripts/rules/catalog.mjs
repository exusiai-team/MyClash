// 规则 provider 目录：从本地规划器 src/core/planner.js 的 createPlan 拿（与 Worker 同源，不执行任何上游 JS），
// 也可以用 --catalog 指定 JSON（{ "<provider id>": { url, behavior, format, ... } }），用于规划器落地前的本地试跑。
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { RULES_BRANCH, RULES_REPO } from './constants.mjs';
import { githubRawUrlOf } from './fetch.mjs';

// 给规划器的节点样本：覆盖各地区、IPv6、家宽，让依赖节点的分组与规则都出现，拿到完整 provider 目录
export const PLAN_SAMPLE_PROXIES = [
  ['香港 01', '1.0.0.1'],
  ['日本 01', '1.0.0.2'],
  ['美国 01', '1.0.0.3'],
  ['新加坡 01', '1.0.0.4'],
  ['台湾 01', '1.0.0.5'],
  ['美国 家宽 01', '1.0.0.6'],
  ['香港 IPv6 01', '2001:db8::1'],
  ['英国 01', '1.0.0.7'],
].map(([name, server]) => ({ name, type: 'ss', server, port: 443, cipher: 'aes-128-gcm', password: 'sample' }));

export const DEFAULT_PLANNER = 'src/core/planner.js';

export async function loadCatalog({ catalogPath, plannerPath = DEFAULT_PLANNER } = {}) {
  if (catalogPath) return JSON.parse(await readFile(catalogPath, 'utf8'));
  let mod;
  try {
    mod = await import(pathToFileURL(resolve(plannerPath)).href);
  } catch (err) {
    throw new Error(`加载规划器 ${plannerPath} 失败（规划器还没落地时可用 --catalog 指定 provider 目录 JSON）：${err.message}`);
  }
  if (typeof mod.createPlan !== 'function') throw new Error(`${plannerPath} 没有导出 createPlan`);
  const plan = await mod.createPlan({ proxies: PLAN_SAMPLE_PROXIES.map((p) => ({ ...p })) });
  if (!plan || typeof plan.providers !== 'object') throw new Error('createPlan 的结果里没有 providers');
  return plan.providers;
}

// Windows 与 URL 都放得下的文件名（保留 provider 原 ID，如 geolocation-!cn）
const SAFE_ID = /^[A-Za-z0-9._@!+-]+$/;

/**
 * 校验并整理目录：每项 { id, behavior, format, url?, payload? }，按 ID 排序
 */
export function normalizeCatalog(providers) {
  if (!providers || typeof providers !== 'object' || Array.isArray(providers)) throw new Error('provider 目录应是「ID → 属性」对象');
  const list = Object.entries(providers).map(([id, p]) => {
    if (!SAFE_ID.test(id) || id.startsWith('.')) throw new Error(`provider ID 不能作文件名：${id}`);
    if (!p || typeof p !== 'object') throw new Error(`provider ${id} 不是对象`);
    const behavior = p.behavior;
    if (!['domain', 'ipcidr', 'classical'].includes(behavior)) throw new Error(`provider ${id} 的 behavior 不支持：${behavior}`);
    const format = p.format ?? (p.type === 'inline' ? 'inline' : 'yaml');
    if (p.type === 'inline') {
      if (!Array.isArray(p.payload) || p.payload.length === 0) throw new Error(`inline provider ${id} 没有 payload`);
      return { id, behavior, format: 'inline', payload: p.payload.map(String) };
    }
    if (typeof p.url !== 'string' || !/^https:\/\//.test(p.url)) throw new Error(`provider ${id} 没有 https 地址`);
    if (!['mrs', 'text', 'yaml'].includes(format)) throw new Error(`provider ${id} 的 format 不支持：${format}`);
    if (format === 'mrs' && behavior === 'classical') throw new Error(`provider ${id}：mrs 不支持 classical`);
    if (/\.m?js(\?|$)/i.test(p.url)) throw new Error(`provider ${id} 指向脚本，规则构建不取远程 JS：${p.url}`);
    return { id, behavior, format, url: p.url };
  });
  if (list.length === 0) throw new Error('provider 目录是空的');
  return list.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

// 指向本仓库规则快照的 provider（如 sukka-reject）用本次构建刚生成的文件，不去下载线上旧版
export function localSnapshotPathOf(url, repo = RULES_REPO, branch = RULES_BRANCH) {
  const [owner, name] = repo.split('/');
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const patterns = [
    new RegExp(`^https://(?:[\\w-]+\\.)*(?:jsdelivr\\.net|jsdmirror\\.com)/gh/${esc(owner)}/${esc(name)}@${esc(branch)}/(.+)$`, 'i'),
    new RegExp(`^https://raw\\.githubusercontent\\.com/${esc(owner)}/${esc(name)}/(?:refs/heads/)?${esc(branch)}/(.+)$`, 'i'),
  ];
  for (const re of patterns) {
    const m = url.match(re);
    if (m) return decodeURIComponent(m[1].split('?')[0]);
  }
  return null;
}

export function sourceOf(provider) {
  if (provider.format === 'inline') return { kind: 'inline' };
  const local = localSnapshotPathOf(provider.url);
  if (local) return { kind: 'local', path: local };
  return { kind: 'remote', url: githubRawUrlOf(provider.url) };
}
