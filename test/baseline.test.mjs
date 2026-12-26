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
import { RULES_BRANCH_BASE_URL } from '../src/policies/providers.js';
import { LAN_SOURCE_CIDRS } from '../src/policies/lan.js';

const baseline = JSON.parse(fs.readFileSync(new URL('./fixtures/mihomo-baseline.json', import.meta.url), 'utf8'));
const roundTrip = (value) => JSON.parse(JSON.stringify(value));
// 基线之后有意的改动（理由见 src/renderers/mihomo/index.js 的注释）：对照 mihomo Prerelease-Alpha 去掉不再读取的
// endpoint-independent-nat；本仓库 rules 分支（国内镜像）的规则集直连下载；代理端口只接受回环、私网、链路本地来源
// （lan-allowed-ips，src/policies/lan.js）；TCP 保活空闲 300 秒才开始探测；「默认代理」末尾加「直连」，
// 「漏网之鱼」补上手动 / 自动选择（src/core/groups.js）；重名但设置不同的节点编号保留、dialer-proxy 指向不存在节点的整条剔除
// （src/core/nodes.js，只有 messy 有这两种节点）；Google 组与它的域名规则移到 AI 后面（src/policies/services.js）。旧脚本的输出套上这些改动后，其余内容仍须逐项相同
const withIntendedChanges = (expected, input) => {
  const out = roundTrip(expected);
  assert.equal(out.tun['endpoint-independent-nat'], true, '基线里本来有 endpoint-independent-nat');
  delete out.tun['endpoint-independent-nat'];
  for (const [id, p] of Object.entries(out['rule-providers'] ?? {})) {
    // 境外 CDN 上的 mrs（bett-rules）改写成国内镜像的 rules/<id>.mrs，再和 sukka 一样标 DIRECT（与渲染器的 withDirectMirror 一致）
    if (p.format === 'mrs' && p.url && !p.url.startsWith(RULES_BRANCH_BASE_URL)) p.url = `${RULES_BRANCH_BASE_URL}${encodeURIComponent(id)}.mrs`;
    if (p.url?.startsWith(RULES_BRANCH_BASE_URL)) p.proxy = 'DIRECT';
  }
  assert.equal(out['lan-allowed-ips'], undefined, '基线不限来源（内核默认 0.0.0.0/0、::/0）');
  out['lan-allowed-ips'] = LAN_SOURCE_CIDRS;
  assert.equal(out['keep-alive-idle'], undefined, '基线没写 keep-alive-idle（内核按 Go 默认 15 秒）');
  out['keep-alive-idle'] = 300;
  const members = (name) => out['proxy-groups'].find((g) => g.name === name).proxies;
  members('默认代理').push('直连');
  members('漏网之鱼').splice(2, 0, '手动选择', '自动选择');
  // Google 移到 Apple 前面：AI 与它的中转组、链式组都排在 Google 前
  const googleBeforeApple = (list, google, apple) => {
    const [item] = list.splice(list.indexOf(google), 1);
    list.splice(list.indexOf(apple), 0, item);
  };
  const group = (name) => out['proxy-groups'].find((g) => g.name === name);
  googleBeforeApple(out['proxy-groups'], group('Google'), group('Apple'));
  googleBeforeApple(members('GLOBAL'), 'Google', 'Apple');
  googleBeforeApple(out.rules, 'RULE-SET,google,Google', 'RULE-SET,apple,Apple');
  const broken = '🇬🇧 英国 02'; // 旧脚本去掉它的 dialer-proxy，改成直连
  if (input.proxies.some((p) => p.name === broken && p['dialer-proxy'] === '不存在')) {
    // 两个节点在订阅里相邻，所以新节点正好排在被剔除的位置；只有一方的组各自增减
    const [first, kept] = ['🇯🇵 日本 02', '🇯🇵 日本 02 2'];
    const swap = (names) => {
      const at = names.indexOf(broken);
      if (at >= 0) names.splice(at, 1, ...(names.includes(first) ? [kept] : []));
      else if (names.includes(first)) names.push(kept);
    };
    out['proxy-groups'].forEach((g) => swap(g.proxies));
    const second = input.proxies.filter((p) => p.name.replace(/\s+/g, ' ').trim() === '日本 02')[1];
    out.proxies.splice(out.proxies.findIndex((p) => p.name === broken), 1, { ...second, name: kept });
  }
  return out;
};

// 规则与 fake-ip-filter 改用 Prerelease-Alpha 的写法后，先展开回旧写法再比：inline 规则集换回原来的单条规则，
// 规则模式的 fake-ip-filter 换回黑名单列表。展开只用 Mihomo 文档里的等价关系（domain 行为的 x / +.x 即 DOMAIN / DOMAIN-SUFFIX，
// classical 的每行加上目标即原规则），不调用渲染器的合并逻辑
const expandNewSyntax = (config) => {
  const out = roundTrip(config);
  const providers = out['rule-providers'];
  const inline = Object.fromEntries(Object.entries(providers).filter(([, p]) => p.type === 'inline'));
  const fromDomain = (entry, target) => (entry.startsWith('+.') ? `DOMAIN-SUFFIX,${entry.slice(2)},${target}` : `DOMAIN,${entry},${target}`);
  out.rules = out.rules.flatMap((rule) => {
    const [type, name, target, ...rest] = rule.split(',');
    if (type !== 'RULE-SET' || !(name in inline) || rest.length) return [rule];
    const p = inline[name];
    return p.payload.map((e) => (p.behavior === 'domain' ? fromDomain(e, target) : `${e},${target}`));
  });
  assert.equal(out.dns['fake-ip-filter-mode'], 'rule');
  delete out.dns['fake-ip-filter-mode'];
  const filter = out.dns['fake-ip-filter'];
  assert.equal(filter.at(-1), 'MATCH,fake-ip');
  out.dns['fake-ip-filter'] = filter.slice(0, -1).flatMap((line) => {
    const [type, name, action] = line.split(',');
    assert.deepEqual([type, action], ['RULE-SET', 'real-ip'], line);
    return name in inline ? inline[name].payload : [`rule-set:${name}`];
  });
  for (const name of Object.keys(inline)) delete providers[name];
  return out;
};

test('基线：固定的是线上 rules 分支 6af54e18 的 script.js', () => {
  assert.equal(baseline.source.commit, '6af54e18ee85aeff353ca27a4851c50c25d30821');
  assert.equal(baseline.source.sha256, '41222546492084e2d625cc0ff671a6d17c48a3d08734c669cb641fb47c97e39b');
  assert.ok(Object.keys(baseline.cases).length >= 10);
});

for (const [name, { input, expected }] of Object.entries(baseline.cases)) {
  test(`基线 ${name}：generateMihomo 与旧脚本输出相同，不改输入`, () => {
    const before = JSON.stringify(input);
    assert.deepEqual(expandNewSyntax(generateMihomo(input)), withIntendedChanges(expected, input));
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
    assert.deepEqual(expandNewSyntax(out), withIntendedChanges(expected, input), name);
  }
});
