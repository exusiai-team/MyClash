// Worker 挂在输入上的内部元数据：只用来规划，不会出现在 createPlan 的 nodes 与任何渲染结果里

/** best-ip 实测标签（src/bestip.js 同名常量） */
export const BESTIP_KEY = '_bestip';
/** 本机能用 IPv6 连上（server 的域名有 IPv6 地址） */
export const IPV6_ENTRY_KEY = 'myclash-ipv6-entry';
/** 单独勾选走 AI 链式代理的节点 */
export const AI_CHAIN_KEY = 'myclash-ai-chain';
/** 配置顶层：整组走 AI 链式代理的组名 */
export const AI_CHAIN_GROUPS_KEY = 'myclash-ai-chain-groups';

/** 节点来自哪个机场：SOURCES_KEY 数组的下标 */
export const SOURCE_KEY = 'myclash-source';
/** 配置顶层：各机场自己的 { dns, hosts }，没有时全部节点共用配置顶层的 dns / hosts */
export const SOURCES_KEY = 'myclash-sources';

export const NODE_META_KEYS = [BESTIP_KEY, IPV6_ENTRY_KEY, AI_CHAIN_KEY, SOURCE_KEY];

/** 去掉节点上的元数据，返回新物件 */
export function stripMeta(node) {
  const out = { ...node };
  for (const key of NODE_META_KEYS) delete out[key];
  return out;
}
