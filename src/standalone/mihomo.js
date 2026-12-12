// 独立覆写脚本的入口：scripts/build-standalone.mjs 用 esbuild 打包成 public/script.js，
// 客户端（Clash Verge Rev、Mihomo Party 等）执行后调用全局的 main(config)
import generateMihomo from '../renderers/mihomo/index.js';

export default generateMihomo;
