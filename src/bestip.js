// best-ip 实测标签（家宽 / 机房、原生、落地国家、AI 可用性）：GitHub Actions 每天把合并后的订阅交给 best-ip 扫描
// （scripts/classify.mjs），结果精简后写进 KV 的 res:<TOKEN>；Worker 生成配置前按节点名称（对不上再按指纹）
// 把标签挂在 proxy[BESTIP_KEY] 上，公共规划据此细化分组（src/core/bestip.js），输出的配置不会带着它。
// 接口说明见 docs/bestip-interface.md
export const RESULT_PREFIX = 'res:';
// 扫描停了（令牌失效、best-ip 下线）就让旧标签自然过期，不一直按几天前的落地分组
export const RESULT_TTL_SECONDS = 7 * 24 * 3600;
export const BESTIP_KEY = '_bestip';
// 本机能用 IPv6 连上的节点（server 的域名有 IPv6 地址）：Worker 打这个标记，公共规划据此组「IPv6」组（不带进输出）
export const IPV6_ENTRY_KEY = 'myclash-ipv6-entry';
/** 结果写进 KV 的剩余秒数：从扫描完成时间起算，不给旧结果续期。过期或没有完成时间给 0，否则最少 60（KV 的下限） */
export function resultTtl(finishedAt, now = Date.now()) {
  const left = RESULT_TTL_SECONDS - (now - Date.parse(finishedAt)) / 1000;
  return left > 0 ? Math.max(60, Math.floor(left)) : 0;
}

// 查节点域名有没有 IPv6 地址：阿里 DoH 的 JSON 接口。机场域名常按地区、运营商给不同的地址
// （实测良心有 8 个节点的域名北京视角有 IPv6、广东电信视角没有），GitHub Actions 又在海外，
// 所以不带子网与带国内三家运营商的客户端子网各查一次，每个查得到的视角都有 IPv6 地址才算：
// 「IPv6」组的节点强制只用 IPv6 连（ip-version: ipv6，设在节点上，其他组里也一样），
// 只在部分地区有 IPv6 地址的节点放进去，本机的 DNS 恰好不给 IPv6 地址时它在所有组里都会连不上
const DOH_URL = 'https://223.5.5.5/resolve';
const DOH_SUBNETS = [null, '202.96.128.0/24', '123.125.81.0/24', '211.136.192.0/24']; // 不带、广东电信、北京联通、广东移动

/**
 * 节点 server 里各视角都有 IPv6 地址（AAAA 记录）的域名 hosts；所有视角都没查到答案的域名放在 unanswered（由调用方决定沿用旧值）。
 * IP 地址本身不查（脚本自己认得 IPv6 地址）
 */
export async function ipv6Hosts(proxies, { concurrency = 8, fetchImpl = fetch } = {}) {
  const hosts = [...new Set(proxies.map((p) => String(p?.server ?? '')))].filter((h) => h && !h.includes(':') && !/^\d+(\.\d+){3}$/.test(h));
  const found = [];
  const unanswered = [];
  let next = 0;
  const worker = async () => {
    while (next < hosts.length) {
      const host = hosts[next++];
      let answered = 0;
      let missing = false;
      for (const subnet of DOH_SUBNETS) {
        try {
          const url = `${DOH_URL}?name=${encodeURIComponent(host)}&type=28${subnet ? `&edns_client_subnet=${subnet}` : ''}`;
          const data = await (await fetchImpl(url, { signal: AbortSignal.timeout(10000) })).json();
          if (data?.Status !== 0) continue;
          answered++;
          if (!data.Answer?.some((a) => a.type === 28)) {
            missing = true;
            break;
          }
        } catch (err) {
          // 这个视角不算数，看其他视角；四个都失败会进 unanswered
          console.warn(`DoH 查询失败：${err?.name ?? 'error'}`);
        }
      }
      // 至少一个视角答了、答了的都有 IPv6 地址才算
      if (!answered) unanswered.push(host);
      else if (!missing) found.push(host);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  return { hosts: found.sort(), unanswered: unanswered.sort() };
}

/** 合并后的节点里，server 在 ipv6Hosts 名单里的打上 IPV6_ENTRY_KEY，返回打了几个；直接改 proxies */
export function markIpv6Entry(proxies, hosts) {
  const set = new Set(hosts ?? []);
  let count = 0;
  for (const [i, p] of proxies.entries()) {
    if (!set.has(String(p.server ?? ''))) continue;
    proxies[i] = { ...p, [IPV6_ENTRY_KEY]: true };
    count++;
  }
  return count;
}

/** 节点指纹：sha256(type|server|port|(uuid ?? password ?? "")) 的十六进制前 16 位，跟 best-ip 的算法一样；改名后靠它对上 */
export async function fingerprint(proxy) {
  const str = (v) => (v === null || v === undefined ? '' : String(v));
  const input = [proxy.type, proxy.server, proxy.port, proxy.uuid ?? proxy.password].map(str).join('|');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest).slice(0, 8), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** best-ip 的扫描结果（schema_version 1）精简成写进 KV 的内容：只留测到落地 IP（status = ok）的节点与分组用得到的字段 */
export function compactResult(result) {
  if (result?.schema_version !== 1 || !Array.isArray(result.nodes)) throw new Error('best-ip 结果格式不对');
  // 输入里重名的节点（可能一个测到、一个没测到）按名称分不出是哪个，不留名称；
  // 指纹相同的也一样（「剩余流量」等信息节点常复制真节点的设置），不留指纹
  const count = (key) => {
    const seen = new Map();
    for (const n of result.nodes) seen.set(n?.[key], (seen.get(n?.[key]) ?? 0) + 1);
    return (n) => (typeof n[key] === 'string' && seen.get(n[key]) === 1 ? n[key] : null);
  };
  const uniqueName = count('name');
  const uniquePrint = count('fingerprint');
  const nodes = result.nodes
    .filter((n) => n?.status === 'ok' && (uniqueName(n) !== null || uniquePrint(n) !== null))
    .map((n) => ({
      name: uniqueName(n),
      fingerprint: uniquePrint(n),
      tag: {
        country_code: n.country_code ?? null,
        usage_type: n.usage_type ?? null,
        native: n.native ?? null,
        score: n.score ?? null,
        risk: n.risk ?? null,
        ai: n.ai ?? {},
        // 经这个节点访问 IPv6 地址时的出口；null 是带不出 IPv6 或没测
        exit_ipv6: n.exit_ipv6 ?? null,
        checked_at: n.checked_at ?? null,
      },
    }));
  return { scanId: result.scan_id, finishedAt: result.finished_at, nodeCount: result.node_count, nodes };
}

/**
 * 按名称（逐字一致）给节点挂上标签，对不上的再按指纹找，返回挂了几个。扫描时重名、重指纹的 compactResult 已经去掉；
 * 这里再防一次指纹重复（旧格式的 KV 内容），免得认错。
 * 直接改 proxies（合并后的节点，覆写脚本之前）
 */
export async function attachTags(proxies, stored) {
  const byName = new Map();
  const byPrint = new Map();
  for (const n of stored?.nodes ?? []) {
    if (n.name !== null) byName.set(n.name, n.tag);
    if (n.fingerprint) byPrint.set(n.fingerprint, byPrint.has(n.fingerprint) ? null : n.tag);
  }
  if (!byName.size && !byPrint.size) return 0;
  let count = 0;
  for (const [i, p] of proxies.entries()) {
    const tag = byName.get(p.name) ?? (byPrint.size ? byPrint.get(await fingerprint(p)) : null);
    if (!tag) continue;
    proxies[i] = { ...p, [BESTIP_KEY]: tag };
    count++;
  }
  return count;
}
