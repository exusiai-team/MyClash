// 基线回归：新引擎的 Mihomo 输出与线上旧精简版脚本（rules@6af54e18 的 script.js）对同一批合成输入的输出逐项相同。
// 旧脚本不进仓库，只存它的输出（test/fixtures/mihomo-baseline.json，重新生成的方法写在文件的 source.regenerate）。
// 比较的是内容（JSON 往返后 deepEqual），不比键的顺序。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import generateMihomo from '../src/renderers/mihomo/index.js';
import { createPlan } from '../src/core/planner.js';
import { bundleStandalone } from '../scripts/build-standalone.mjs';

const baseline = JSON.parse(fs.readFileSync(new URL('./fixtures/mihomo-baseline.json', import.meta.url), 'utf8'));
const roundTrip = (value) => JSON.parse(JSON.stringify(value));

test('基线：固定的是线上 rules 分支 6af54e18 的 script.js', () => {
  assert.equal(baseline.source.commit, '6af54e18ee85aeff353ca27a4851c50c25d30821');
  assert.equal(baseline.source.sha256, '41222546492084e2d625cc0ff671a6d17c48a3d08734c669cb641fb47c97e39b');
  assert.ok(Object.keys(baseline.cases).length >= 10);
});

for (const [name, { input, expected }] of Object.entries(baseline.cases)) {
  test(`基线 ${name}：generateMihomo 与旧脚本输出相同，不改输入`, () => {
    const before = JSON.stringify(input);
    assert.deepEqual(roundTrip(generateMihomo(input)), expected);
    assert.equal(JSON.stringify(input), before);
  });
}

for (const [name, { input, error }] of Object.entries(baseline.failing)) {
  test(`基线 ${name}：没有可用节点时与旧脚本报同样的错`, () => {
    assert.throws(() => generateMihomo(input), { message: error });
    assert.throws(() => createPlan(input), { message: error });
  });
}

test('独立脚本：打包结果带 MIT 声明，在空白环境里调用全局 main(config) 与基线相同', async () => {
  const source = await bundleStandalone();
  assert.match(source, /MIT License/);
  assert.match(source, /Copyright \(c\) 2026 AIsouler/);
  assert.match(source, /^function main\(config\) \{$/m);
  assert.ok(!/\bexport\b\s+(default|\{|const|function)/.test(source), '客户端执行的脚本不能有 export');
  // 不给 console、structuredClone、URL 等宿主对象：客户端的 JS 引擎不一定有
  const ctx = vm.createContext({});
  vm.runInContext(source, ctx);
  for (const [name, { input, expected }] of Object.entries(baseline.cases)) {
    const out = JSON.parse(vm.runInContext(`JSON.stringify(main(${JSON.stringify(input)}))`, ctx));
    assert.deepEqual(out, expected, name);
  }
});
