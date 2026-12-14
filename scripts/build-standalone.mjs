// 本地离线生成客户端文件（不下载任何东西、不执行远程代码）：
//   public/script.js         Mihomo 覆写脚本：esbuild 把 src/standalone/mihomo.js 打包成单文件，带 MIT 许可声明，全局可调用 main(config)
//   public/shadowrocket.conf 小火箭分流配置：src/renderers/shadowrocket/ 生成
// wrangler deploy / dev 的 build 与 pnpm test 前都会执行；两个产物不进 git（.gitignore）。
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = new URL('../', import.meta.url);
const GLOBAL_NAME = '__myclashMihomo';

/** 打包成可在客户端直接执行的脚本文本；不写文件 */
export async function bundleStandalone() {
  const license = (await readFile(new URL('licenses/AIsouler-MyClash.txt', root), 'utf8')).replace(/\r\n/g, '\n').trim();
  const banner = [
    '/**',
    ' * MyClash Mihomo 覆写脚本：由 exusiai-team/MyClash 的 scripts/build-standalone.mjs 从 src/ 生成，不要直接修改。',
    ' * 用法：在客户端添加为「脚本覆写」，客户端调用 main(config) 得到完整配置。',
    ' * 分组与规则策略源自 AIsouler/MyClash 的 Script.js（https://github.com/AIsouler/MyClash），许可如下：',
    ' *',
    ...license.split('\n').map((line) => (line ? ` * ${line}` : ' *')),
    ' */',
  ].join('\n');
  const result = await build({
    entryPoints: [fileURLToPath(new URL('src/standalone/mihomo.js', root))],
    bundle: true,
    write: false,
    format: 'iife',
    globalName: GLOBAL_NAME,
    platform: 'neutral',
    target: 'es2020',
    charset: 'utf8',
    legalComments: 'none',
    banner: { js: banner },
    // 客户端约定：脚本顶层要有 function main(config)
    footer: { js: `function main(config) {\n  return ${GLOBAL_NAME}.default(config);\n}` },
    logLevel: 'silent',
  });
  return result.outputFiles[0].text;
}

async function writeIfChanged(url, text) {
  const old = await readFile(url, 'utf8').catch((err) => (err.code === 'ENOENT' ? null : Promise.reject(err)));
  // 内容没变就不写，免得 wrangler dev 监看时反复重新打包
  if (old !== text) await writeFile(url, text);
}

export async function buildAll() {
  const { renderShadowrocketConf } = await import('../src/renderers/shadowrocket/index.js');
  await writeIfChanged(new URL('public/script.js', root), await bundleStandalone());
  await writeIfChanged(new URL('public/shadowrocket.conf', root), renderShadowrocketConf());
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await buildAll();
  console.log('已生成 public/script.js、public/shadowrocket.conf');
}
