import { parseSubscription, mergeSubscriptions, filterProxies, extractRate, sumUserinfo, parseUserinfo, isExpired, isExhausted, dumpConfig, detectAirportName, nameConflicts, safePrefix } from './parse.js';
import { cacheKey, CACHE_TTL_SECONDS } from './cache.js';
import { retainNodes, retainedNodes } from './retention.js';
import { toShadowrocket } from './rocket.js';
import { RESULT_PREFIX, resultTtl, attachTags, markIpv6Entry } from './bestip.js';
import { SOURCE_KEY, SOURCES_KEY } from './core/meta.js';
import { nameFilters as NAME_FILTERS, regionRegexes } from './policies/regions.js';
import { generateMihomoResult } from './renderers/mihomo/index.js';
import generateSingbox from './renderers/singbox/index.js';
import { resolveClient, importHash, FORMATS } from './clients/detect.js';
import engines from '../config/engines.json' with { type: 'json' };

const KEY_PREFIX = 'sub:';
const FETCH_TIMEOUT_MS = 10000;
const FETCH_UA = 'clash.meta';
// 机场订阅缓存（见 loadSource）：30 分钟内的直接用；更旧的先连机场，最多等 2.5 秒，等不到就先用旧缓存
const FRESH_MS = 30 * 60 * 1000;
const STALE_WAIT_MS = 2500;
// 抓不到又没有缓存的机场记在 Worker 的内存里（不写 KV），5 分钟内不再重抓
const FAILURE_MS = 5 * 60 * 1000;
const recentFailures = new Map();
const MAX_SOURCES = 30;
// 管理页「立即刷新缓存」：触发 GitHub Actions 的代抓 workflow
const REFRESH_WORKFLOW = 'refresh-cache.yml';
const REFRESH_COOLDOWN_KEY = 'refresh:cooldown';
const REFRESH_COOLDOWN_SECONDS = 60;
// 规则发布与 Worker 版本独立，避免复用原脚本工作流的缓存。
const SYNC_WORKFLOW = 'sync-rules.yml';
const SYNC_STATUS_KEY = 'rules:status';
const SYNC_STATUS_TTL = 300;
const SYNC_COOLDOWN_KEY = 'rules:cooldown';
const SYNC_COOLDOWN_SECONDS = 600;
// 节点前缀：name = 机场名称（自定义 > 自动识别），index = S1、S2…（自定义 > 序号），none = 不加
const PREFIX_MODES = ['name', 'index', 'none'];
// 管理页一次查多个 TOKEN 的上限
const MAX_LOOKUP = 50;
// 每个机场最多手动排除几个节点、节点名称最长几个字
const MAX_EXCLUDE = 2000;
const MAX_NODE_NAME = 200;
// 标记仅供公共规划器使用，不得进入输出。
const AI_CHAIN_KEY = 'myclash-ai-chain';
const AI_CHAIN_GROUPS_KEY = 'myclash-ai-chain-groups';
// 管理页通过 /sources 获取可选地区及节点归属。
const AI_CHAIN_REGIONS = ['台湾', '美国', '日本', '新加坡', '香港', '家宽节点'];
const CHAIN_REGION_REGEXES = AI_CHAIN_REGIONS.map((name) => [name, regionRegexes.get(name)]).filter(([, re]) => re);
// 每个机场最多勾几个落地节点
const MAX_LANDING = 20;
// 节点留存每次请求最多检测几个；免费方案一次请求 50 个子请求，抓机场也算在里面
const MAX_PROBES = 30;
const PROBE_SUBREQUESTS = 48;

export default {
  async fetch(request, env, ctx) {
    try {
      return await route(request, env, ctx);
    } catch (err) {
      if (!err.expose) logError('请求处理失败', err);
      return json({ error: err.expose ? err.message : '服务器错误' }, err.status ?? 500);
    }
  },
};

async function route(request, env, ctx) {
  const url = new URL(request.url);
  const parts = url.pathname.split('/').filter(Boolean);
  if (url.pathname === '/script-full.js') return text('全量脚本已停用，请改用 /script.js', 410);
  if (!env.SUB_STORE) return text('这个版本没有绑定 KV（预览版本），请使用正式的 Worker 地址', 503);

  if (parts.length === 0) return text('MyClash 订阅合并 Worker 运行中。合并订阅链接：/sub/<TOKEN>\n');
  if (parts[0] === 'sub' && parts.length === 2 && request.method === 'GET') {
    const client = resolveClient(url.searchParams, request.headers.get('user-agent'));
    if (!client) return text('订阅格式无效或参数冲突，请使用 format=mihomo、singbox、shadowrocket、raw 或 auto', 400);
    if (request.headers.get('sec-fetch-mode') === 'navigate' && request.headers.get('accept')?.includes('text/html')) {
      return Response.redirect(`${url.origin}/#${importHash(parts[1], client.requested)}`, 302);
    }
    return serveSubscription(env, ctx, parts[1], url.origin, client);
  }
  if (parts[0] === 'api') return api(request, env, ctx, parts.slice(1));
  return json({ error: '找不到' }, 404);
}

// --- 订阅输出 ---

async function serveSubscription(env, ctx, token, origin, { target, requested, retired }) {
  const override = target === 'mihomo' || target === 'singbox';
  const record = /^[a-f0-9]{32}$/.test(token) ? await env.SUB_STORE.get(KEY_PREFIX + token, 'json') : null;
  if (!record) return text('找不到这个 TOKEN（可能已删除或已更换）', 404);

  const mode = record.prefixMode ?? 'index';
  const results = await Promise.all(record.sources.map((source, i) => fetchSource(env, ctx, source, i, mode, sourceRate(source, record))));
  await addRetained(env, ctx, record, results);
  numberDuplicatePrefixes(results);
  const ok = results.filter((r) => r.parsed && r.parsed.proxies.length > 0);
  if (ok.length === 0) {
    return results.every((r) => r.blocked)
      ? text('所有机场订阅都已到期或流量用完（已自动屏蔽），请续费或在管理页更换订阅', 502)
      : results.some((r) => r.excluded)
        ? text('所有节点都被排除了（节点筛选），请在管理页调整', 502)
        : text(['所有机场订阅都抓取失败、已屏蔽或没有节点，请稍后再试', ...results.flatMap((r) => (r.parseError ? [`[${r.label}] ${r.parseError}`] : []))].join('\n'), 502);
  }

  let config = mergeSubscriptions(
    ok.map((r) => ({ prefix: r.prefix, parsed: r.parsed })),
    { rateTag: record.rateTag === true },
  );
  const userinfo = sumUserinfo(ok.map((r) => r.userinfo));
  const merged = config.proxies.length;
  const headers = {
    'Content-Type': 'text/yaml; charset=utf-8',
    'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(record.name)}`,
    'Profile-Update-Interval': '6',
    'Profile-Web-Page-Url': `${origin}/#${importHash(token, requested)}`,
    'Cache-Control': 'no-store',
    'Vary': 'User-Agent, Accept, Sec-Fetch-Mode',
    'X-MyClash-Format': target,
    // 统计口径：Source = 合并后的机场节点；Nodes = 实际输出的机场节点（不含内置直连、组与链式复制品）；
    // Skipped = 目标客户端不支持的协议；Filtered = 规划按名称剔除（信息节点等）
    'X-MyClash-Source-Nodes': String(merged),
    'X-MyClash-Nodes': String(merged),
  };
  if (retired) headers['X-MyClash-Migration'] = 'script=full retired; use format=mihomo';
  if (userinfo) headers['Subscription-Userinfo'] = userinfo;
  if (target === 'shadowrocket') return renderOutput(config, target, headers, [], userinfo);
  if (override) markSources(ok, config);
  const landing = override ? markLanding(ok, config.proxies) : 0;
  const chainGroups = override ? (record.aiChainGroups ?? []) : [];
  if (chainGroups.length) config[AI_CHAIN_GROUPS_KEY] = chainGroups;
  // best-ip 实测标签只给覆写脚本分组用；不覆写的输出（含 best-ip 每天来拿的这份）不挂
  const bestip = override ? await env.SUB_STORE.get(RESULT_PREFIX + token, 'json').catch((err) => logError('读取 best-ip 结果失败', err)) : null;
  const tagged = bestip ? await attachTags(config.proxies, bestip) : 0;
  // 本机能用 IPv6 连上的节点（每天查到 server 域名有 IPv6 地址的），覆写脚本的「IPv6」组只收这些
  if (bestip) markIpv6Entry(config.proxies, bestip.ipv6Hosts);
  const comments = [
    `MyClash 合并订阅：${record.name}${override ? '，Mihomo 配置' : ''}`,
    `更新时间：${new Date().toISOString()}`,
    ...(tagged ? [`best-ip 实测：${tagged} / ${merged} 个节点按实测标签分组（扫描完成于 ${bestip.finishedAt}）`] : []),
    ...(landing || chainGroups.length
      ? [`AI 链式代理：${[chainGroups.length && `整组 ${chainGroups.join('、')}`, landing && `${landing} 个单独勾的节点`].filter(Boolean).join('，')}，经「AI链式代理」组中转`]
      : []),
    ...results.map((r) =>
      r.blocked
        ? `[${r.label}] 已屏蔽：${r.blocked}` +
          (r.cachedAt ? `（直连失败：${r.directError}，依 ${cacheAge(r.cachedAt)}的缓存判断）` : '')
        : r.parsed
          ? `[${r.label}] ${r.parsed.proxies.length} 个节点${retentionNote(r.retention)}${r.excluded ? `（已排除 ${r.excluded} 个）` : ''}${r.parsed.skipped ? `（${r.parsed.skipped} 个无法解析已略过）` : ''}${r.parsed.duplicates ? `（${r.parsed.duplicates} 个重复已去掉）` : ''}` +
            (r.cachedAt ? `（直连失败：${r.directError}，使用 ${cacheAge(r.cachedAt)}的缓存）` : '')
          : `[${r.label}] 失败：${r.error}`,
    ),
  ];
  return renderOutput(config, target, headers, comments, userinfo);
}

/**
 * 合并后的订阅 → 目标格式的回应。
 * headers 由调用者备好通用项；这里补内容类型与节点统计（口径见 X-MyClash-Source-Nodes 处的说明）
 */
function renderOutput(config, target, headers, comments, userinfo) {
  const merged = config.proxies.length;
  headers['X-MyClash-Format'] = target;
  headers['X-MyClash-Source-Nodes'] = String(merged);
  headers['X-MyClash-Nodes'] = String(merged);
  if (target === 'shadowrocket') {
    const { body, skipped } = toShadowrocket(config.proxies, userinfo);
    if (skipped === merged) return text('没有可供 Shadowrocket 使用的节点', 502);
    headers['Content-Type'] = 'text/plain; charset=utf-8';
    headers['X-MyClash-Nodes'] = String(merged - skipped);
    if (skipped) headers['X-MyClash-Skipped'] = String(skipped);
    return new Response(body, { headers });
  }
  if (target === 'mihomo' || target === 'singbox') {
    try {
      let nodes;
      let skipped = 0;
      let body;
      // 节点数取规划给出的 sourceNodeCount（过滤、去重后的订阅节点，不含内置直连与链式复制品），不按名称猜
      if (target === 'singbox') {
        const result = generateSingbox(config);
        skipped = result.skipped;
        nodes = result.sourceNodeCount;
        body = JSON.stringify(result.config, null, 2);
        headers['Content-Type'] = 'application/json; charset=utf-8';
      } else {
        const result = generateMihomoResult(config);
        config = result.config;
        skipped = result.skipped ?? 0;
        nodes = result.sourceNodeCount;
      }
      // 全部被跳过或过滤时不给只剩直连的「成功」配置，让客户端保留上次的
      if (!nodes) return text(`没有可供 ${target === 'singbox' ? 'sing-box' : 'Mihomo'} 使用的节点（全部不支持或被过滤）`, 502);
      headers['X-MyClash-Nodes'] = String(nodes);
      if (skipped) headers['X-MyClash-Skipped'] = String(skipped);
      const filtered = merged - skipped - nodes;
      if (filtered > 0) headers['X-MyClash-Filtered'] = String(filtered);
      if (body !== undefined) return new Response(body, { headers });
    } catch (err) {
      // 解析错误可能含节点凭据；异常原文不交给客户端，日志也只记类型与调用位置
      console.error(`生成 ${target} 配置失败：${err?.name}\n${String(err?.stack).split('\n').filter((line) => /^\s+at .+:\d+:\d+\)?$/.test(line)).join('\n')}`);
      return text('配置生成失败，请检查节点协议、可用节点及链式设置', 502);
    }
  }
  headers['Content-Type'] ??= 'text/yaml; charset=utf-8';
  return new Response(dumpConfig(config, comments), { headers });
}

/**
 * 各机场的 dns / hosts 分开交给规划器：节点标上机场下标，配置顶层按同一下标列出。
 * 节点顺序与 markLanding 同理（mergeSubscriptions 依序合并、只改名称）。O(节点数)
 */
function markSources(results, config) {
  let k = 0;
  results.forEach((r, i) => {
    for (let n = r.parsed.proxies.length; n > 0; n--, k++) config.proxies[k] = { ...config.proxies[k], [SOURCE_KEY]: i };
  });
  config[SOURCES_KEY] = results.map((r) => ({ dns: r.parsed.dns, hosts: r.parsed.hosts }));
}

/**
 * AI 链式代理：勾选的机场节点在合并后的节点上打标记，由覆写脚本复制一份挂上中转，返回打了几个。
 * 按机场原本的节点名称勾选；mergeSubscriptions 按顺序合并、只改名称，所以合并后第 k 个节点就是各机场节点依序排下来的第 k 个。
 * 被节点筛选排除的节点不在 parsed.proxies 里，勾了也不会生效
 */
function markLanding(results, merged) {
  let count = 0;
  let k = 0;
  for (const r of results) {
    const picked = new Set(r.landing);
    for (const p of r.parsed.proxies) {
      if (picked.has(p.name)) {
        merged[k] = { ...merged[k], [AI_CHAIN_KEY]: true };
        count++;
      }
      k++;
    }
  }
  return count;
}

// 开了节点留存的机场：把检测通过的旧节点接在现在的节点后面，同样受节点筛选约束
async function addRetained(env, ctx, record, results) {
  const wanted = record.sources.flatMap((source, i) => (source.retain && results[i].current ? [{ source, result: results[i] }] : []));
  if (!wanted.length) return;
  const found = await retainNodes(
    env,
    wanted.map(({ source, result }) => ({ url: source.url, current: result.current, fetchedAt: result.fetchedAt })),
    Math.min(MAX_PROBES, PROBE_SUBREQUESTS - record.sources.length),
    (promise) => background(ctx, promise),
  );
  wanted.forEach(({ source, result }, i) => {
    const { healthy, quarantined, error } = found[i];
    if (error) {
      result.retention = { error };
      return;
    }
    const { proxies } = filterProxies(healthy, { exclude: source.exclude, excludeRate: sourceRate(source, record) });
    result.parsed = { ...result.parsed, proxies: [...result.parsed.proxies, ...proxies] };
    result.retention = { healthy: proxies.length, quarantined };
  });
}

function retentionNote(retention) {
  if (!retention) return '';
  return retention.error ? `（节点留存失败：${retention.error}）` : `（含留存 ${retention.healthy} 个，隔离 ${retention.quarantined} 个）`;
}

// 同一家机场有两份订阅时简称会一样，第二份起加序号（良心云、良心云2），免得节点名称分不出来
function numberDuplicatePrefixes(results) {
  const seen = new Map();
  for (const r of results) {
    if (!r.prefix) continue;
    const n = (seen.get(r.prefix) ?? 0) + 1;
    seen.set(r.prefix, n);
    if (n > 1) {
      if (r.label === r.prefix) r.label += n;
      // 直接接序号可能拼成倍率写法（Fox → Fox2 像 x2），这时隔一个「-」
      r.prefix = nameConflicts(`${r.prefix}${n}`, NAME_FILTERS) ? `${r.prefix}-${n}` : `${r.prefix}${n}`;
    }
  }
}

async function fetchSource(env, ctx, source, index, mode, excludeRate) {
  const fallback = source.name || `S${index + 1}`;
  let label = fallback;
  // 自定义名称照样显示，当前缀时去掉会让覆写脚本误判的部分（美国专线 → 专线），去光了用序号
  let prefix = mode === 'none' ? '' : (source.name && safePrefix(source.name, NAME_FILTERS)) || `S${index + 1}`;
  const got = await loadSource(env, ctx, source.url);
  if (!source.name) {
    const detected = detectAirportName(got.disposition, source.url, NAME_FILTERS);
    if (detected) {
      label = detected;
      if (mode === 'name') prefix = detected;
    }
  }
  if (got.error) return { label, prefix, error: got.error, parseError: got.parseError };
  // 到期或流量用完：节点多半已不能用，整个机场跳过（不解析节点），流量与到期日也不计入合并后的订阅
  if (got.blocked) return { label, prefix, blocked: blockReason(got), cachedAt: got.cachedAt, directError: got.directError };
  const all = got.parsed ?? parseSubscription(got.body);
  if (all.proxies.length === 0) return { label, prefix, error: all.error || '没有可用节点', parseError: all.error };
  const { proxies, excluded } = filterProxies(all.proxies, { exclude: source.exclude, excludeRate });
  const parsed = { ...all, proxies };
  // 节点全被排除、也没有留存节点的机场不进合并结果，流量与到期日也不计入
  return { label, prefix, parsed, excluded, current: all.proxies, fetchedAt: got.fetchedAt, landing: source.aiChain, userinfo: got.userinfo, cachedAt: got.cachedAt, directError: got.directError };
}

/**
 * 取得机场订阅的唯一方式：每个机场一份 KV 缓存（Worker 抓成功就写回，GitHub Actions 定时代抓屏蔽 Cloudflare 的机场）。
 * 缓存不到 FRESH_MS 就直接用，不连机场；更旧的先连机场，有旧缓存时最多等 STALE_WAIT_MS，
 * 等不到或失败就用旧缓存（并标出 cachedAt 与 directError），背景继续抓完写回缓存。
 * refresh = true（编辑页「重新检查」）时不用新鲜缓存。顺便解析流量与到期日，blocked 为 expired / exhausted 时由调用者屏蔽
 */
async function loadSource(env, ctx, url, { refresh = false } = {}) {
  const key = await cacheKey(url);
  const cached = await env.SUB_STORE.get(key, 'json').catch((err) => logError('读取订阅缓存失败', err));
  if (cached?.body && !refresh && Date.now() - cached.fetchedAt < FRESH_MS) return withStatus(cached);

  // 没有缓存又刚失败过的机场，5 分钟内直接回报同一个错误，不再每次等它失败或超时
  const failed = recentFailures.get(url);
  if (!cached?.body && !refresh && failed && Date.now() - failed.at < FAILURE_MS) return withStatus(failed.got);

  const live = fetchUpstream(url).then((got) => {
    // 只缓存解析得出节点的内容，避免把错误页存进去
    const parsed = got.error ? null : parseSubscription(got.body);
    if (!parsed?.proxies.length) {
      const failure = { disposition: got.disposition, error: got.error ?? (parsed.error || '没有可用节点'), parseError: parsed?.error };
      recentFailures.set(url, { at: Date.now(), got: failure });
      return failure;
    }
    recentFailures.delete(url);
    const entry = { body: got.body, disposition: got.disposition, userinfo: got.userinfo, fetchedAt: Date.now() };
    background(ctx, env.SUB_STORE.put(key, JSON.stringify(entry), { expirationTtl: CACHE_TTL_SECONDS }));
    return { ...entry, parsed };
  });
  if (!cached?.body) return withStatus(await live);

  const got = await Promise.race([live, sleep(STALE_WAIT_MS)]);
  if (got && !got.error) return withStatus(got);
  if (!got) background(ctx, live);
  return withStatus({ ...cached, cachedAt: cached.fetchedAt, directError: got?.error ?? '机场回应太慢' });
}

function withStatus(got) {
  const info = parseUserinfo(got.userinfo);
  return { ...got, info, blocked: isExpired(info) ? 'expired' : isExhausted(info) ? 'exhausted' : null };
}

async function fetchUpstream(url) {
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': FETCH_UA },
      redirect: 'follow',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    const disposition = res.headers.get('content-disposition');
    if (!res.ok) return { disposition, error: `HTTP ${res.status}${await refusal(res)}` };
    return { disposition, userinfo: res.headers.get('subscription-userinfo'), body: await res.text() };
  } catch (err) {
    return { error: err?.name === 'TimeoutError' ? '超时' : '连接失败' };
  }
}

// 机场面板拒绝时常回 JSON 说明原因（例如 MNKCloud 的 {"message":"token is error"} 表示订阅链接已失效），附在错误后面
async function refusal(res) {
  try {
    const data = JSON.parse((await res.text()).slice(0, 2000));
    const reason = data?.message ?? data?.msg ?? data?.error;
    if (typeof reason !== 'string') return '';
    // 机场给的文字会进订阅注释：控制字符、换行与落单的代理对换成空格；按码点截断，不切开表情符号
    const clean = [...reason.replace(/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]+/gu, ' ').trim()].slice(0, 60).join('');
    return clean ? `：${clean}` : '';
  } catch {
    return '';
  }
}

// 回应送出后继续执行（背景更新缓存）；测试没有 ctx 时直接让它跑完
function background(ctx, promise) {
  const settled = promise.catch((err) => logError('背景任务失败', err));
  ctx?.waitUntil?.(settled);
}

// JSON 解析错误的原文带着内容（订阅链接、节点凭据），不进日志
function logError(what, err) {
  console.error(`${what}：${err instanceof SyntaxError ? '记录格式错误' : String(err?.message ?? err)}`);
  return null;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(() => resolve(null), ms));

function blockReason({ blocked, info }) {
  return blocked === 'expired'
    ? `订阅已于 ${fmtDate(info.expire)} 到期`
    : `流量已用完（${fmtGb(info.upload + info.download)} / ${fmtGb(info.total)}）`;
}

// 订阅注释里的日期用 UTC+8（台湾时间）
function fmtDate(sec) {
  return new Date(sec * 1000 + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

function fmtGb(bytes) {
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

function cacheAge(ms) {
  const minutes = Math.max(0, Math.round((Date.now() - ms) / 60000));
  return minutes < 60 ? `${minutes} 分钟前` : `${Math.round(minutes / 60)} 小时前`;
}

// --- 管理 API ---

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
    this.expose = true;
  }
}

async function api(request, env, ctx, parts) {
  const { method } = request;
  if (parts.length === 1 && parts[0] === 'rules' && method === 'GET') return syncStatus(env);
  // 管理页的公共选项：新建订阅（还没有 TOKEN）也要能选整组链式的地区；内核版本是生成目标，不代表客户端已验证
  if (parts.length === 1 && parts[0] === 'meta' && method === 'GET') {
    return json({ formats: FORMATS, chainRegions: CHAIN_REGION_REGEXES.map(([region]) => region), engines });
  }
  if (parts[0] !== 'subs') throw new HttpError(404, '找不到');

  if (parts.length === 1) {
    if (method === 'POST') {
      const input = validate(await readJson(request));
      const now = Date.now();
      const record = { ...input, createdAt: now, updatedAt: now };
      const token = newToken();
      await putRecord(env, token, record);
      return json({ token, ...record }, 201);
    }
  }

  // 管理页一次查完自己记得的 TOKEN；只查调用者给的，不提供列出全部订阅
  if (parts.length === 2 && parts[1] === 'lookup' && method === 'POST') {
    const { tokens } = (await readJson(request)) ?? {};
    if (!Array.isArray(tokens)) throw new HttpError(400, 'tokens 必须是数组');
    if (tokens.length > MAX_LOOKUP) throw new HttpError(400, `一次最多查 ${MAX_LOOKUP} 个 TOKEN`);
    const valid = [...new Set(tokens)].filter((t) => /^[a-f0-9]{32}$/.test(t));
    const records = await Promise.all(valid.map((t) => env.SUB_STORE.get(KEY_PREFIX + t, 'json')));
    return json({ items: valid.flatMap((t, i) => (records[i] ? [{ token: t, ...records[i] }] : [])) });
  }

  const token = parts[1];
  if (!/^[a-f0-9]{32}$/.test(token ?? '')) throw new HttpError(404, '找不到这个 TOKEN');
  const record = await env.SUB_STORE.get(KEY_PREFIX + token, 'json');
  if (!record) throw new HttpError(404, '找不到这个 TOKEN');

  if (parts.length === 2) {
    if (method === 'GET') return json({ token, ...record });
    if (method === 'PUT') {
      const updated = { ...record, ...validate(await readJson(request)), updatedAt: Date.now() };
      await putRecord(env, token, updated);
      return json({ token, ...updated });
    }
    if (method === 'DELETE') {
      await env.SUB_STORE.delete(KEY_PREFIX + token);
      await env.SUB_STORE.delete(RESULT_PREFIX + token);
      return json({ ok: true });
    }
  }

  if (parts.length === 3 && parts[2] === 'refresh' && method === 'POST') return triggerRefresh(env);
  if (parts.length === 3 && parts[2] === 'sync-rules' && method === 'POST') return triggerSync(env);
  if (parts.length === 3 && parts[2] === 'sources' && method === 'GET') {
    return sourceDetails(env, ctx, record, new URL(request.url).searchParams.get('refresh') === '1');
  }

  if (parts.length === 3 && parts[2] === 'rotate' && method === 'POST') {
    const next = newToken();
    const updated = { ...record, updatedAt: Date.now() };
    // 先写新记录、最后删旧记录：中途失败时旧 TOKEN 还在，数据不丢
    await putRecord(env, next, updated);
    await copyResult(env, token, next).catch((err) => logError('换 TOKEN 时复制 best-ip 结果失败', err));
    await env.SUB_STORE.delete(KEY_PREFIX + token);
    // 旧记录删掉后不能再报错，否则调用者拿不到新 TOKEN
    await env.SUB_STORE.delete(RESULT_PREFIX + token).catch((err) => logError('换 TOKEN 时删除旧 best-ip 结果失败', err));
    return json({ token: next, ...updated });
  }

  throw new HttpError(405, '不支持的操作');
}

// best-ip 实测标签跟着搬到新 TOKEN，不用等下次扫描；有效期按扫描完成时间算剩下的，过期的不搬
async function copyResult(env, from, to) {
  const raw = await env.SUB_STORE.get(RESULT_PREFIX + from);
  if (!raw) return;
  const ttl = resultTtl(JSON.parse(raw).finishedAt);
  if (ttl > 0) await env.SUB_STORE.put(RESULT_PREFIX + to, raw, { expirationTtl: ttl });
}

function githubHeaders(env) {
  return {
    ...(env.GITHUB_TOKEN && { Authorization: `Bearer ${env.GITHUB_TOKEN}` }),
    Accept: 'application/vnd.github+json',
    'User-Agent': 'myclash-worker',
  };
}

// 触发 GitHub Actions 的 workflow，冷却期间不再触发
async function dispatchWorkflow(env, { workflow, cooldownKey, cooldownSeconds, what, busy }) {
  if (!env.GITHUB_TOKEN || !env.GITHUB_REPO) {
    throw new HttpError(501, `还没设置 GITHUB_TOKEN，无法从管理页${what}（设置方法见 README）`);
  }
  if (await env.SUB_STORE.get(cooldownKey)) throw new HttpError(429, busy);
  const res = await fetch(`https://api.github.com/repos/${env.GITHUB_REPO}/actions/workflows/${workflow}/dispatches`, {
    method: 'POST',
    headers: githubHeaders(env),
    body: JSON.stringify({ ref: 'main' }),
  });
  if (!res.ok) throw new HttpError(502, `触发 GitHub Actions 失败：HTTP ${res.status}（检查 GITHUB_TOKEN 的权限）`);
  await env.SUB_STORE.put(cooldownKey, '1', { expirationTtl: cooldownSeconds });
  return json({ ok: true });
}

function triggerRefresh(env) {
  return dispatchWorkflow(env, {
    workflow: REFRESH_WORKFLOW,
    cooldownKey: REFRESH_COOLDOWN_KEY,
    cooldownSeconds: REFRESH_COOLDOWN_SECONDS,
    what: '刷新缓存',
    busy: '刚刷新过，请 1 分钟后再试',
  });
}

async function triggerSync(env) {
  const res = await dispatchWorkflow(env, {
    workflow: SYNC_WORKFLOW,
    cooldownKey: SYNC_COOLDOWN_KEY,
    cooldownSeconds: SYNC_COOLDOWN_SECONDS,
    what: '更新规则数据',
    busy: '刚同步过，请 10 分钟后再试',
  });
  // 让管理页下次读到新的执行状态
  await env.SUB_STORE.delete(SYNC_STATUS_KEY);
  return res;
}

// 以 manifest 提交为准，不将工作流执行时间当作规则内容更新时间。
async function syncStatus(env) {
  if (!env.GITHUB_REPO) throw new HttpError(501, '没有设置 GITHUB_REPO');
  const cached = await env.SUB_STORE.get(SYNC_STATUS_KEY, 'json');
  if (cached) return json(cached);

  const base = `https://api.github.com/repos/${env.GITHUB_REPO}`;
  const get = async (path) => {
    const res = await fetch(base + path, { headers: githubHeaders(env) });
    if (!res.ok) throw new HttpError(502, `读取 GitHub 失败：HTTP ${res.status}`);
    return res.json();
  };
  const [runs, commits] = await Promise.all([
    get(`/actions/workflows/${SYNC_WORKFLOW}/runs?per_page=1`),
    get('/commits?sha=rules&path=manifest.json&per_page=1'),
  ]);
  const run = runs.workflow_runs?.[0];
  const commit = commits[0];
  const status = {
    run: run
      ? { status: run.status, conclusion: run.conclusion, event: run.event, createdAt: Date.parse(run.created_at), url: run.html_url }
      : null,
    updated: commit
      ? { at: Date.parse(commit.commit.committer.date), message: commit.commit.message.split('\n')[0], url: commit.html_url }
      : null,
    canTrigger: Boolean(env.GITHUB_TOKEN),
  };
  // 还在执行时只存 1 分钟（KV 最短），好让管理页尽快看到结果
  const ttl = run && run.status !== 'completed' ? 60 : SYNC_STATUS_TTL;
  await env.SUB_STORE.put(SYNC_STATUS_KEY, JSON.stringify(status), { expirationTtl: ttl });
  return json(status);
}

// 编辑页：每个机场的流量、到期日、是否屏蔽与原本的节点名称和倍率（未筛选；已屏蔽的机场也列出，续费后就照这里的选择）。
// 跟合并订阅用同一份缓存；refresh 为「重新检查」，不用新鲜缓存
async function sourceDetails(env, ctx, record, refresh) {
  const sources = await Promise.all(
    record.sources.map(async ({ url, retain }) => {
      const got = await loadSource(env, ctx, url, { refresh });
      // 同名节点在筛选时一起处理，只列一次
      const current = got.body ? (got.parsed ?? parseSubscription(got.body)).proxies : [];
      const names = [...new Set(current.map((p) => String(p.name)))];
      const kept = retain ? await retainedNodes(env, url, current) : null;
      const retained = new Set((kept?.healthy ?? []).map((p) => String(p.name)));
      const describe = (name) => ({
        name,
        rate: extractRate(name).rate,
        regions: CHAIN_REGION_REGEXES.filter(([, re]) => re.test(name)).map(([region]) => region),
      });
      return {
        url,
        name: detectAirportName(got.disposition, url, NAME_FILTERS),
        error: got.error ?? null,
        directError: got.directError ?? null,
        cachedAt: got.cachedAt ?? null,
        fetchedAt: got.fetchedAt ?? null,
        info: got.info,
        blocked: got.blocked,
        nodes: [...names.map(describe), ...[...retained].map((name) => ({ ...describe(name), retained: true }))],
        ...(kept && { retention: kept.error ? { error: kept.error } : { healthy: kept.healthy.length, quarantined: kept.quarantined } }),
      };
    }),
  );
  return json({ checkedAt: Date.now(), chainRegions: CHAIN_REGION_REGEXES.map(([region]) => region), sources });
}

function putRecord(env, token, record) {
  return env.SUB_STORE.put(KEY_PREFIX + token, JSON.stringify(record));
}

async function readJson(request) {
  try {
    return await request.json();
  } catch {
    throw new HttpError(400, '内容不是有效的 JSON');
  }
}

function validate(input) {
  const name = String(input?.name ?? '').trim();
  if (!name || name.length > 60) throw new HttpError(400, '名称必填，且不能超过 60 字');
  if (!Array.isArray(input.sources) || input.sources.length === 0) {
    throw new HttpError(400, '至少要有一个机场订阅');
  }
  if (input.sources.length > MAX_SOURCES) throw new HttpError(400, `最多 ${MAX_SOURCES} 个机场订阅`);

  const sources = input.sources.map((s, i) => {
    const url = String(s?.url ?? '').trim();
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      throw new HttpError(400, `第 ${i + 1} 个订阅链接格式错误`);
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new HttpError(400, `第 ${i + 1} 个订阅链接必须是 http(s)`);
    }
    const sourceName = String(s?.name ?? '').trim().slice(0, 20);
    const exclude = nodeNames(s?.exclude);
    if (exclude.length > MAX_EXCLUDE) throw new HttpError(400, `第 ${i + 1} 个机场最多排除 ${MAX_EXCLUDE} 个节点`);
    // AI 链式代理：这个机场勾作落地的节点（按原本的节点名称）
    const landing = nodeNames(s?.aiChain);
    if (landing.length > MAX_LANDING) throw new HttpError(400, `第 ${i + 1} 个机场最多勾 ${MAX_LANDING} 个落地节点`);
    const source = { name: sourceName, url };
    if (exclude.length) source.exclude = exclude;
    if (landing.length) source.aiChain = landing;
    if (s?.retain === true) source.retain = true;
    // 这个机场自己的倍率门槛：没有这个键就跟随全局，null 表示不限
    if (s?.excludeRate === null) source.excludeRate = null;
    else if (validRate(s?.excludeRate) !== null) source.excludeRate = validRate(s.excludeRate);
    return source;
  });
  const prefixMode = PREFIX_MODES.includes(input.prefixMode) ? input.prefixMode : 'name';
  // AI 链式代理：整组走链式的地区组，按 AI_CHAIN_REGIONS 的顺序
  const aiChainGroups = Array.isArray(input.aiChainGroups) ? AI_CHAIN_REGIONS.filter((r) => input.aiChainGroups.includes(r)) : [];
  // 全局：倍率 ≥ excludeRate 的节点不导入；null 表示不限
  return { name, prefixMode, rateTag: input.rateTag === true, excludeRate: validRate(input.excludeRate), aiChainGroups, sources };
}

function nodeNames(list) {
  return Array.isArray(list) ? [...new Set(list.filter((n) => typeof n === 'string' && n && n.length <= MAX_NODE_NAME))] : [];
}

function validRate(v) {
  const rate = typeof v === 'number' || (typeof v === 'string' && v.trim()) ? Number(v) : NaN;
  return Number.isFinite(rate) && rate > 0 ? rate : null;
}

// 机场的倍率门槛：自己设了就用自己的（null 表示不限），否则跟随全局
function sourceRate(source, record) {
  return Object.hasOwn(source, 'excludeRate') ? source.excludeRate : (record.excludeRate ?? null);
}

function newToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'},
  });
}

function text(body, status = 200) {
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store'},
  });
}
