// 调用 mihomo 与 sing-box 官方二进制：路径由 MIHOMO / SING_BOX 环境变量指定，默认在 PATH 里找
import { execFileSync, spawnSync } from 'node:child_process';
import { MIHOMO_VERSION, SING_BOX_VERSION } from './constants.mjs';

export const mihomoBin = () => process.env.MIHOMO || 'mihomo';
export const singBoxBin = () => process.env.SING_BOX || 'sing-box';

export function run(bin, args, what) {
  try {
    return execFileSync(bin, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 });
  } catch (err) {
    const detail = (err.stderr || err.stdout || err.message || '').toString().trim().split('\n').slice(-5).join('\n');
    throw new Error(`${what}失败（${bin} ${args.join(' ')}）：${detail}`);
  }
}

export function toolVersions() {
  const m = run(mihomoBin(), ['-v'], '读取 mihomo 版本').match(/\bv?(\d+\.\d+\.\d+[\w.-]*)/);
  const s = run(singBoxBin(), ['version'], '读取 sing-box 版本').match(/sing-box version (\S+)/);
  if (!m || !s) throw new Error('读不出 mihomo / sing-box 的版本号');
  return { mihomo: `v${m[1].replace(/^v/, '')}`, 'sing-box': s[1] };
}

// 版本不对就报错：同样的输入换个内核版本，mrs / srs 字节可能不同，会被当成「有变化」误发布
export function assertPinnedVersions(versions, { allowAny = false } = {}) {
  const want = { mihomo: MIHOMO_VERSION, 'sing-box': SING_BOX_VERSION };
  const wrong = Object.entries(want).filter(([k, v]) => versions[k] !== v);
  if (wrong.length && !allowAny) {
    throw new Error(`内核版本不对：${wrong.map(([k, v]) => `${k} 要 ${v}，实际 ${versions[k]}`).join('；')}（确实要用别的版本可加 --any-tool-version）`);
  }
  return versions;
}

// mihomo 文本 → mrs；mrs → 文本（解码回来就是客户端实际加载的内容）
export const mihomoConvert = (behavior, format, from, to) =>
  run(mihomoBin(), ['convert-ruleset', behavior, format, from, to], `mihomo 转换 ${from}`);

export const singBoxCompile = (src, out) => run(singBoxBin(), ['rule-set', 'compile', src, '-o', out], `sing-box 编译 ${src}`);
export const singBoxDecompile = (srs, out) => run(singBoxBin(), ['rule-set', 'decompile', srs, '-o', out], `sing-box 反编译 ${srs}`);
// 匹配结果（「match rules.[0]: ...」）写在 stderr，不匹配时没有输出
export const singBoxMatch = (srs, target) => {
  const r = spawnSync(singBoxBin(), ['rule-set', 'match', '-f', 'binary', srs, target], { encoding: 'utf8' });
  if (r.error || r.status !== 0) throw new Error(`sing-box 匹配 ${target} 失败：${r.error?.message ?? r.stderr}`);
  return /\bmatch rules\./.test(`${r.stdout}\n${r.stderr}`);
};
export const singBoxCheck = (config) => run(singBoxBin(), ['check', '-c', config], `sing-box 检查 ${config}`);
// mihomo -t 只做配置测试（含 file 规则集加载），不启动代理
export const mihomoTest = (dir, config) => run(mihomoBin(), ['-t', '-d', dir, '-f', config], `mihomo 测试 ${config}`);
