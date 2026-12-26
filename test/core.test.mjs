// 公共规划 createPlan 的接口契约与自检（sing-box 等其他渲染器只依赖这里，不依赖 Mihomo 渲染器）
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlan } from '../src/core/planner.js';
import { validatePlan, ruleTarget, ruleProviderRefs } from '../src/core/validate.js';
import { AI_CHAIN_GROUPS_KEY, AI_CHAIN_KEY, BESTIP_KEY, IPV6_ENTRY_KEY, SOURCE_KEY, SOURCES_KEY } from '../src/core/meta.js';
import { generateMihomoResult } from '../src/renderers/mihomo/index.js';

const ss = (name, server, extra = {}) => ({ name, type: 'ss', server, port: 1, cipher: 'aes-128-gcm', password: 'x', ...extra });
const BASE = ['🇺🇸 美国 01', '🇭🇰 香港 01', '🇯🇵 日本 01', '🇸🇬 新加坡 01', '🇹🇼 台湾 01'].map((n, i) => ss(n, `n${i}.example`));
const KINDS = new Set(['select', 'latency', 'fallback', 'balance']);

test('createPlan：返回 nodes / groups / rules / providers，形状符合约定', () => {
  const plan = createPlan({
    proxies: [
      ...BASE.map((p) => (p.name.includes('台湾') ? { ...p, [AI_CHAIN_KEY]: true, [BESTIP_KEY]: { country_code: 'TW', usage_type: 'residential' } } : p)),
      ss('🇯🇵 日本 v6', 'jp6.example', { [IPV6_ENTRY_KEY]: true }),
    ],
    [AI_CHAIN_GROUPS_KEY]: ['日本'],
  });
  assert.deepEqual(Object.keys(plan).sort(), ['groups', 'nodes', 'providers', 'rules', 'sourceNodeCount', 'sources']);

  // 节点：原始 Mihomo 协议字段（含链式复制品），不带任何内部元数据
  for (const n of plan.nodes) {
    for (const key of [AI_CHAIN_KEY, BESTIP_KEY, IPV6_ENTRY_KEY]) assert.ok(!(key in n), `${n.name} 带着 ${key}`);
    assert.equal(typeof n.type, 'string');
  }

  // 组：kind 是内核无关的写法，成员是名称列表
  for (const g of plan.groups) {
    assert.ok(KINDS.has(g.kind), `${g.name}: ${g.kind}`);
    assert.ok(Array.isArray(g.members) && g.members.length > 0, g.name);
    if (g.kind === 'latency') {
      assert.equal(typeof g.url, 'string');
      assert.equal(typeof g.interval, 'number');
      assert.ok(Array.isArray(g.exclude.types));
      if (g.exclude.pattern) assert.doesNotThrow(() => new RegExp(g.exclude.pattern, 'i'));
    }
    assert.ok(!('type' in g) && !('proxies' in g) && !('keepHighRate' in g), `${g.name} 混进了 Mihomo 或内部字段`);
  }

  // 规则：有序字符串，兜底在最后两条；规则源都有 url
  assert.ok(plan.rules.every((r) => typeof r === 'string'));
  assert.deepEqual(plan.rules.slice(-2), ['MATCH,漏网之鱼', 'NETWORK,UDP,REJECT']);
  for (const [id, p] of Object.entries(plan.providers)) {
    assert.match(p.url, /^https:\/\//, id);
    assert.ok(['domain', 'ipcidr', 'classical'].includes(p.behavior), id);
  }
});

test('createPlan：不改输入，两次调用结果相同', () => {
  const input = { proxies: BASE.map((p) => ({ ...p, [BESTIP_KEY]: { country_code: 'JP', usage_type: 'hosting' } })), [AI_CHAIN_GROUPS_KEY]: ['日本'] };
  const before = JSON.stringify(input);
  const a = createPlan(input);
  const b = createPlan(input);
  assert.equal(JSON.stringify(input), before);
  assert.deepEqual(a, b);
});

test('validatePlan：空组、悬空引用、默认选项不存在、循环、规则目标与规则源', () => {
  const node = (name, extra = {}) => ({ name, type: 'ss', ...extra });
  const group = (name, members, extra = {}) => ({ name, kind: 'select', members, ...extra });
  const ok = { nodes: [node('a')], groups: [group('G', ['a', 'DIRECT'])], rules: ['RULE-SET,x,G,no-resolve', 'MATCH,G'], providers: { x: { url: 'https://x' } } };
  assert.doesNotThrow(() => validatePlan(ok));
  const bad = (patch, re) => assert.throws(() => validatePlan({ ...ok, ...patch }), re);
  bad({ groups: [group('G', [])] }, /空组：G/);
  bad({ groups: [group('G', ['a', '不存在'])] }, /引用了不存在的「不存在」/);
  bad({ groups: [group('G', ['a'], { defaultSelected: 'b' })] }, /默认选项「b」不在成员里/);
  bad({ groups: [group('G', ['H']), group('H', ['G'])] }, /循环引用：G → H → G/);
  bad({ nodes: [node('a', { 'dialer-proxy': 'G' })] }, /循环引用/);
  bad({ nodes: [node('a', { 'dialer-proxy': 'zz' })] }, /dialer-proxy 指向不存在的「zz」/);
  bad({ rules: ['MATCH,不存在'] }, /指向不存在的「不存在」/);
  bad({ providers: {} }, /不存在的规则源「x」/);
  bad({ nodes: [node('a'), node('a')] }, /节点重名：a/);
  bad({ groups: [group('a', ['DIRECT'])] }, /组名重复：a/);
});

const QUIC_RULE = 'AND,((NETWORK,UDP),(DST-PORT,443),(NOT,((OR,((RULE-SET,cn),(RULE-SET,cn_ip,no-resolve)))))),REJECT';

test('ruleTarget：取最后一段策略，跳过 no-resolve 等选项，逻辑规则同样取最后一段', () => {
  assert.equal(ruleTarget('RULE-SET,cn_ip,直连'), '直连');
  assert.equal(ruleTarget('RULE-SET,private_ip,DIRECT,no-resolve'), 'DIRECT');
  assert.equal(ruleTarget(QUIC_RULE), 'REJECT');
});

test('ruleProviderRefs：列出逻辑规则里嵌套引用的规则源', () => {
  assert.deepEqual(ruleProviderRefs(QUIC_RULE), ['cn', 'cn_ip']);
});

test('sourceNodeCount：名称过滤、内置类型、去重后的订阅节点数，不含内置直连与链式复制品', () => {
  const input = {
    proxies: [
      ...BASE,
      ss('剩余流量：10 GB', 'info.example'), // 信息节点：名称过滤掉
      ss('官网 https://x.com', 'site.example'),
      { name: 'DIRECT', type: 'direct' }, // 内置类型：去掉
      { name: 'rej', type: 'REJECT' },
      ss('香港 01', 'n1.example'), // 补国旗后同名、设置相同：去重
      ss('🇭🇰 香港 01', 'dup.example'), // 同名但设置不同：编号保留
      // dialer-proxy 链走不到终点：整条剔除，不改成直连
      ss('🇭🇰 香港 断链', 'b1.example', { 'dialer-proxy': '不存在' }),
      ss('🇭🇰 香港 断链下游', 'b2.example', { 'dialer-proxy': '🇭🇰 香港 断链' }),
      ss('🇭🇰 香港 环', 'b3.example', { 'dialer-proxy': '🇭🇰 香港 环' }),
      ss('🇺🇸 美国 02', 'us2.example', { [AI_CHAIN_KEY]: true }),
    ],
    [AI_CHAIN_GROUPS_KEY]: ['台湾', '美国'],
  };
  const plan = createPlan(input);
  assert.equal(plan.sourceNodeCount, 7);
  assert.ok(plan.nodes.some((n) => n.name === '🇭🇰 香港 01 2' && n.server === 'dup.example'));
  assert.ok(!plan.nodes.some((n) => /断链|环/.test(n.name)));
  const direct = plan.nodes.filter((n) => n.type === 'direct');
  const copies = plan.nodes.filter((n) => n['dialer-proxy'] === 'AI链式代理');
  assert.equal(direct.length, 5);
  // 美国 01、美国 02（整组 + 单独勾选只复制一次）、台湾 01
  assert.deepEqual(copies.map((n) => n.name).sort(), ['🔗 🇹🇼 台湾 01', '🔗 🇺🇸 美国 01', '🔗 🇺🇸 美国 02'].sort());
  assert.equal(plan.nodes.length, plan.sourceNodeCount + direct.length + copies.length);

  // 没有链式时：只多 5 个内置直连
  const plain = createPlan({ proxies: BASE });
  assert.equal(plain.sourceNodeCount, BASE.length);
  assert.equal(plain.nodes.length, BASE.length + 5);
});

test('createPlan：各机场只用自己的 hosts 改写节点，改写后 TLS 节点保留原域名作 SNI', () => {
  const tj = (name, source) => ({ name, type: 'trojan', server: 'node.example', port: 443, password: 'x', [SOURCE_KEY]: source });
  const plan = createPlan({
    proxies: [tj('🇭🇰 甲', 0), tj('🇭🇰 乙', 1)],
    hosts: { 'node.example': '10.0.0.1' },
    [SOURCES_KEY]: [{ hosts: { 'node.example': '10.0.0.1' } }, {}],
  });
  const [a, b] = plan.nodes;
  assert.deepEqual([a.server, a.sni, b.server, b.sni], ['10.0.0.1', 'node.example', 'node.example', undefined]);
});

test('generateMihomoResult：返回配置与订阅节点数，计数不进配置，不改输入', () => {
  const input = { proxies: [...BASE.map((p, i) => (i === 4 ? { ...p, [AI_CHAIN_KEY]: true } : p)), ss('剩余流量：1 GB', 'x.example')], [AI_CHAIN_GROUPS_KEY]: ['日本'] };
  const before = JSON.stringify(input);
  const result = generateMihomoResult(input);
  assert.deepEqual(Object.keys(result).sort(), ['config', 'skipped', 'sourceNodeCount']);
  assert.equal(result.sourceNodeCount, 5);
  assert.ok(!JSON.stringify(result.config).includes('sourceNodeCount'));
  assert.equal(JSON.stringify(input), before);
});

test('generateMihomoResult：没有可用节点时报错', () => {
  const empty = { proxies: [ss('剩余流量：1 GB', 'x.example'), { name: 'd', type: 'direct' }] };
  assert.throws(() => generateMihomoResult(empty), /未找到任何代理节点/);
});
