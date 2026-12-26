import test from 'node:test';
import assert from 'node:assert/strict';
import { BESTIP_KEY, IPV6_ENTRY_KEY, attachTags, compactResult, fingerprint, ipv6Hosts, markIpv6Entry } from '../src/bestip.js';
import generateMihomo from '../src/renderers/mihomo/index.js';

test('fingerprint：跟 best-ip 的参考值一致，缺的字段当空串，uuid 优先于 password', async () => {
  assert.equal(await fingerprint({ type: 'ss', server: '8.8.8.8', port: 8388, password: 'pw' }), '55303f6a971a8366');
  assert.equal(await fingerprint({ type: 'ss', server: '8.8.8.8', port: '8388', password: 'pw' }), '55303f6a971a8366');
  assert.equal(await fingerprint({ type: 'ss', server: '8.8.8.8', port: 8388, uuid: null, password: 'pw' }), '55303f6a971a8366');
  assert.notEqual(await fingerprint({ type: 'vless', server: 'a', port: 1, uuid: 'u', password: 'pw' }), await fingerprint({ type: 'vless', server: 'a', port: 1, password: 'pw' }));
  assert.match(await fingerprint({}), /^[0-9a-f]{16}$/);
});

test('compactResult：只留 status = ok 的节点与分组用得到的字段，格式不对就报错', () => {
  const node = (name, status, extra = {}) => ({
    name, index: 0, fingerprint: 'f', status, reason: null, checked_at: 't', reused: false, exit_ip: '203.0.113.7',
    country_code: 'JP', reg_country_code: 'US', usage_type: 'mobile', usage_votes: {}, native: false, asn: 1, as_org: 'x',
    score: 50, risk: { proxy: false }, ai: { openai: 'ok' }, same_exit: [], ...extra,
  });
  const out = compactResult({
    schema_version: 1, scan_id: 's', finished_at: 'f', node_count: 8,
    nodes: [
      node('a', 'ok'), node('b', 'failed'),
      // 重名的节点一个测到、一个没测到：分不出是哪个，不留名称，只靠指纹
      node('c', 'ok', { fingerprint: 'fc' }), node('c', 'failed'),
      node(null, 'ok', { fingerprint: null }), node(null, 'ok', { fingerprint: 'fn' }),
      // 「剩余流量」信息节点复制了 d 的设置（指纹相同，best-ip 跳过）：d 只按名称对，信息节点不会沾到 d 的标签
      node('d', 'ok', { fingerprint: 'fd' }), node('剩余流量：1 GB', 'skipped', { fingerprint: 'fd' }),
    ],
  });
  const tag = { country_code: 'JP', usage_type: 'mobile', native: false, score: 50, risk: { proxy: false }, ai: { openai: 'ok' }, exit_ipv6: null, checked_at: 't' };
  assert.deepEqual(out, {
    scanId: 's', finishedAt: 'f', nodeCount: 8,
    nodes: [
      { name: 'a', fingerprint: null, tag }, // 'f' 被 b、c 共用
      { name: null, fingerprint: 'fc', tag },
      { name: null, fingerprint: 'fn', tag },
      { name: 'd', fingerprint: null, tag },
    ],
  });
  assert.ok(!JSON.stringify(out).includes('203.0.113.7'));
  assert.throws(() => compactResult({ schema_version: 2, nodes: [] }), /格式不对/);
});

test('attachTags：名称优先，指纹只用唯一的，不改原本的节点物件', async () => {
  const a = { name: 'A', type: 'ss', server: 'a', port: 1, password: 'x' };
  const b = { name: 'B 新名', type: 'ss', server: 'b', port: 1, password: 'x' };
  const c = { name: 'C 新名', type: 'ss', server: 'c', port: 1, password: 'x' };
  const proxies = [a, b, c];
  const count = await attachTags(proxies, {
    nodes: [
      { name: 'A', fingerprint: 'x', tag: { n: 'a' } },
      { name: 'B', fingerprint: await fingerprint(b), tag: { n: 'b' } },
      // 两个节点指纹一样，认不出是哪个，不用
      { name: 'C1', fingerprint: await fingerprint(c), tag: { n: 'c1' } },
      { name: 'C2', fingerprint: await fingerprint(c), tag: { n: 'c2' } },
    ],
  });
  assert.equal(count, 2);
  assert.deepEqual(proxies.map((p) => p[BESTIP_KEY]?.n), ['a', 'b', undefined]);
  assert.ok(!(BESTIP_KEY in a));
  assert.equal(await attachTags(proxies, null), 0);
});

const node = (name, i, tag) => ({ name, type: 'ss', server: `n${i}.example`, port: 1, cipher: 'aes-128-gcm', password: 'x', ...(tag && { [BESTIP_KEY]: tag }) });

function run(proxies) {
  const out = generateMihomo({ proxies });
  return { out, groups: new Map(out['proxy-groups'].map((g) => [g.name, g.proxies])) };
}

test(`Mihomo：按 best-ip 实测标签修正地区与家宽`, () => {
  const t = (country_code, usage_type, native = null, ai = {}) => ({ country_code, usage_type, native, ai });
  const { groups } = run([
    node('🇺🇸 美国 01', 0),
    node('🇭🇰 香港 01', 1, t('HK', 'mobile', true, { openai: 'ok', claude: 'unknown' })),
    node('🇭🇰 香港 02', 2, t('KR', 'business', false, { openai: 'blocked' })),
    node('🇯🇵 日本 家宽 01', 3, t('JP', 'hosting', null, { openai: 'unknown' })),
    node('🇯🇵 日本 家宽 02', 4),
    node('🇸🇬 新加坡 01', 5, t(null, null)),
  ]);
  const members = (name) => [...(groups.get(name) ?? [])].slice(1);
  // 落地韩国的「香港 02」归到其他节点；实测国家缺的新加坡照名称
  assert.deepEqual(members('香港'), ['🇭🇰 香港 01']);
  assert.deepEqual(members('其他节点'), ['🇭🇰 香港 02']);
  assert.deepEqual(members('新加坡'), ['🇸🇬 新加坡 01']);
  // 家宽：移动网络算，名称写家宽但实测机房的拿掉，没标签的照名称
  assert.deepEqual(members('家宽节点'), ['🇭🇰 香港 01', '🇯🇵 日本 家宽 02']);

  // 没有任何标签时跟原本一样
  const plain = run([node('🇭🇰 香港 02', 2), node('🇯🇵 日本 家宽 01', 3)]).groups;
  assert.deepEqual([...plain.get('香港')].slice(1), ['🇭🇰 香港 02']);
  assert.deepEqual([...plain.get('家宽节点')].slice(1), ['🇯🇵 日本 家宽 01']);
});

// ipv6Hosts 与 markIpv6Entry 的测试共用：重复的域名、只有 IPv4 的域名、IPv4 / IPv6 地址、查询失败的域名、只有部分视角有 IPv6 的域名
const HOST_PROXIES = [
  { name: 'a', server: 'v6.example' }, { name: 'b', server: 'v6.example' }, { name: 'c', server: 'v4.example' },
  { name: 'd', server: '203.0.113.1' }, { name: 'e', server: '2001:db8::1' }, { name: 'f', server: 'bad.example' },
  { name: 'g', server: 'mixed.example' },
];

test('ipv6Hosts：只查域名、去重，答了的视角都有 AAAA 才算，查询全失败的列进 unanswered', async () => {
  const asked = [];
  const fetchImpl = async (url) => {
    const name = new URL(url).searchParams.get('name');
    asked.push(name);
    assert.equal(new URL(url).searchParams.get('type'), '28');
    const subnet = new URL(url).searchParams.get('edns_client_subnet');
    const v6 = { Status: 0, Answer: [{ type: 5 }, { type: 28 }] };
    const v4 = { Status: 0, Answer: [{ type: 5 }] };
    if (name === 'bad.example') throw new TypeError('fetch failed');
    // mixed.example 只在不带子网时有 IPv6 地址（按地区给不同地址）
    return { json: async () => ({ 'v6.example': v6, 'mixed.example': subnet ? v4 : v6 }[name] ?? v4) };
  };
  assert.deepEqual(await ipv6Hosts(HOST_PROXIES, { fetchImpl }), { hosts: ['v6.example'], unanswered: ['bad.example'] });
  // 每个视角都要有 IPv6 地址：有的要查完四个视角，一个视角没有就不再查；查询全失败的进 unanswered
  assert.deepEqual([...new Set(asked)].sort(), ['bad.example', 'mixed.example', 'v4.example', 'v6.example']);
  assert.equal(asked.filter((h) => h === 'v6.example').length, 4);
  assert.equal(asked.filter((h) => h === 'v4.example').length, 1);
  assert.equal(asked.filter((h) => h === 'mixed.example').length, 2);
});

test('markIpv6Entry：server 在名单里的节点打标记（直接改 proxies），回传打了几个；没有名单就不打', () => {
  const copy = HOST_PROXIES.map((p) => ({ ...p }));
  assert.equal(markIpv6Entry(copy, ['v6.example']), 2);
  assert.deepEqual(copy.filter((p) => p[IPV6_ENTRY_KEY]).map((p) => p.name), ['a', 'b']);
  assert.equal(markIpv6Entry(copy, undefined), 0);
});
