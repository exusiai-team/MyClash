// Mihomo 节点 → sing-box 出站（按 sing-box 1.15.0-alpha.18 官方文档与源码核对；目标 1.15.0-beta.1 的 option/ 相对 alpha.18 只改了 MASQUE、新增 IKEv2）。
// 只做无损转换：遇到 sing-box 表达不了、但会改变连接行为的参数，整条节点不收（返回 reason），
// 不悄悄丢参数生成一个连不上或行为不同的节点。reason 只写字段名和类型，不带服务器、密码等内容。

/** 渲染器内部 DNS 服务器的 tag（render.js 同名使用） */
export const DNS_DIRECT = 'dns-direct';

/** 不改变连接行为、sing-box 也没有对应项的调优字段：忽略 */
const TUNING_KEYS = new Set([
  // 测速、统计类
  'benchmark-url',
  'benchmark-timeout',
  // QUIC / TUIC / Hysteria 窗口与包大小调优
  'request-timeout',
  'max-udp-relay-packet-size',
  'max-open-streams',
  'fast-open',
  'cwnd',
  'recv-window',
  'recv-window-conn',
  'max-datagram-frame-size',
  'udp-mtu',
  'initial-stream-receive-window',
  'max-stream-receive-window',
  'initial-connection-receive-window',
  'max-connection-receive-window',
  // ws 的 http-upgrade 首包优化，不影响能否连通
  'v2ray-http-upgrade-fast-open',
]);

const COMMON_KEYS = ['name', 'type', 'server', 'port', 'udp', 'ip-version', 'tfo', 'mptcp', 'interface-name', 'routing-mark', 'dialer-proxy'];
const TLS_KEYS = ['tls', 'servername', 'sni', 'skip-cert-verify', 'alpn', 'fingerprint', 'client-fingerprint', 'reality-opts', 'ech-opts', 'ca', 'ca-str'];
const TRANSPORT_KEYS = ['network', 'ws-opts', 'h2-opts', 'grpc-opts', 'http-opts'];

const PROTOCOL_KEYS = {
  ss: [...COMMON_KEYS, 'cipher', 'password', 'plugin', 'plugin-opts', 'udp-over-tcp', 'udp-over-tcp-version', 'smux', 'client-fingerprint'],
  vmess: [...COMMON_KEYS, ...TLS_KEYS, ...TRANSPORT_KEYS, 'uuid', 'alterId', 'cipher', 'packet-encoding', 'xudp', 'packet-addr', 'global-padding', 'authenticated-length', 'smux'],
  // alterId、cipher：Xboard 等面板给 vless 也写上（alterId: 0、cipher: auto），Mihomo 的 VlessOption 没有这两个字段、直接忽略，这里同样忽略
  vless: [...COMMON_KEYS, ...TLS_KEYS, ...TRANSPORT_KEYS, 'uuid', 'flow', 'encryption', 'packet-encoding', 'xudp', 'packet-addr', 'smux', 'alterId', 'cipher'],
  trojan: [...COMMON_KEYS, ...TLS_KEYS, ...TRANSPORT_KEYS, 'password', 'ss-opts', 'smux'],
  // 只列 Mihomo 的 AnyTLSOption 会读的字段；shadow-tls-opts、restls-opts、jls-opts、证书双向认证、disable-reuse 在 sing-box 里没有对应项
  anytls: [...COMMON_KEYS, 'password', 'sni', 'alpn', 'skip-cert-verify', 'fingerprint', 'client-fingerprint', 'ech-opts', 'client-metadata', 'idle-session-check-interval', 'idle-session-timeout', 'min-idle-session'],
  // Mihomo 的 SnellOption；client-fingerprint 只给 shadow-tls 等插件用，没有插件时 Mihomo 也不用
  snell: [...COMMON_KEYS, 'psk', 'version', 'userkey', 'reuse', 'mode', 'obfs-opts', 'client-fingerprint'],
  hysteria2: [...COMMON_KEYS, ...TLS_KEYS, 'ports', 'password', 'auth', 'up', 'down', 'obfs', 'obfs-password', 'obfs-min-packet-size', 'obfs-max-packet-size', 'bbr-profile', 'hop-interval'],
  tuic: [...COMMON_KEYS, ...TLS_KEYS, 'uuid', 'password', 'token', 'ip', 'heartbeat-interval', 'disable-sni', 'reduce-rtt', 'udp-relay-mode', 'congestion-controller', 'udp-over-stream', 'udp-over-stream-version'],
  http: [...COMMON_KEYS, ...TLS_KEYS, 'username', 'password', 'headers'],
  socks5: [...COMMON_KEYS, 'tls', 'skip-cert-verify', 'fingerprint', 'username', 'password'],
  direct: [...COMMON_KEYS],
};
PROTOCOL_KEYS.hy2 = PROTOCOL_KEYS.hysteria2;

const SS_METHODS = new Set([
  'none',
  'aes-128-gcm',
  'aes-192-gcm',
  'aes-256-gcm',
  'chacha20-ietf-poly1305',
  'xchacha20-ietf-poly1305',
  '2022-blake3-aes-128-gcm',
  '2022-blake3-aes-256-gcm',
  '2022-blake3-chacha20-poly1305',
  'aes-128-ctr',
  'aes-192-ctr',
  'aes-256-ctr',
  'aes-128-cfb',
  'aes-192-cfb',
  'aes-256-cfb',
  'rc4-md5',
  'chacha20-ietf',
  'xchacha20',
]);
const SS_METHOD_ALIASES = { 'chacha20-poly1305': 'chacha20-ietf-poly1305', 'xchacha20-poly1305': 'xchacha20-ietf-poly1305', dummy: 'none', plain: 'none' };

const UTLS_FINGERPRINTS = new Set(['chrome', 'firefox', 'edge', 'safari', '360', 'qq', 'ios', 'android', 'random', 'randomized']);
const VMESS_SECURITY = new Set(['auto', 'none', 'zero', 'aes-128-gcm', 'chacha20-poly1305', 'aes-128-ctr']);
const IP_STRATEGY = { ipv4: 'ipv4_only', ipv6: 'ipv6_only', 'ipv4-prefer': 'prefer_ipv4', 'ipv6-prefer': 'prefer_ipv6' };

class Unsupported extends Error {}
const fail = (reason) => {
  throw new Unsupported(reason);
};

/** 值是否「没开」：未设置、false、空串、空数组、空对象 */
function isEmpty(v) {
  if (v === undefined || v === null || v === false || v === '') return true;
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === 'object') return Object.keys(v).length === 0;
  return false;
}

function toPort(v, field = 'port') {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 65535) fail(`invalid ${field}`);
  return n;
}

function toStr(v, field) {
  if (typeof v !== 'string' && typeof v !== 'number') fail(`invalid ${field}`);
  return String(v);
}

function toList(v) {
  if (v === undefined || v === null || v === '') return [];
  if (Array.isArray(v)) return v.map(String).filter(Boolean);
  return String(v)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Mihomo 的带宽写法（数字 = Mbps，或 "100 Mbps"、"1 Gbps"、"10 MB/s"）→ 整数 Mbps */
export function parseMbps(v, field) {
  if (typeof v === 'number') {
    if (!(v > 0)) fail(`invalid ${field}`);
    return Math.max(1, Math.round(v));
  }
  const m = /^\s*(\d+(?:\.\d+)?)\s*([kmgt]?)(bps|b\/s|b)?\s*$/i.exec(String(v));
  if (!m) fail(`invalid ${field}`);
  const scale = { '': 1, k: 1e-3, m: 1, g: 1e3, t: 1e6 }[m[2].toLowerCase()];
  // 大写 B 是字节
  const bytes = m[3] && m[3][0] === 'B' ? 8 : 1;
  const mbps = Number(m[1]) * scale * (m[2] || m[3] ? bytes : 1);
  if (!(mbps > 0)) fail(`invalid ${field}`);
  return Math.max(1, Math.round(mbps));
}

/** 证书指纹：Mihomo 是十六进制（可带冒号），sing-box 要 base64 */
function fingerprintToBase64(v) {
  const hex = String(v).replace(/:/g, '').trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hex)) fail('invalid fingerprint');
  let bin = '';
  for (let i = 0; i < 64; i += 2) bin += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16));
  return btoa(bin);
}

/** sing-box（Go）按标准 base64 解密钥：要带填充、不认 URL 安全字母表，忽略换行；返回字节数，解不开给 -1 */
function base64Length(v) {
  const s = String(v).replace(/[\r\n]/g, '');
  return s.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(s) ? atob(s).length : -1;
}

/** shadowsocks 2022 密钥：长度按方法固定；只有 AES 方法能用冒号串多级密钥（EIH） */
function checkSs2022Key(method, password) {
  const size = method.endsWith('aes-128-gcm') ? 16 : 32;
  const keys = password.split(':');
  if (keys.length > 1 && !method.includes('-aes-')) fail('invalid password');
  if (keys.some((k) => base64Length(k) !== size)) fail('invalid password');
}

/** tuic 的 uuid 必须能解析（vless / vmess 任意字符串都行，sing-box 会派生 UUID） */
const UUID_HEX = '(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})';
const UUID_RE = new RegExp(`^(?:${UUID_HEX}|\\{${UUID_HEX}\\}|urn:uuid:${UUID_HEX})$`, 'i');

/** ws / httpupgrade / h2 的 path：非法的百分号转义会让内核拒收整份配置 */
function pathString(v) {
  const path = String(v);
  if (/%(?![0-9a-f]{2})/i.test(path)) fail('invalid path');
  return path;
}

function isIp(host) {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':');
}

/** 不认识的字段：没开就忽略，开了就不收这个节点 */
function checkKeys(node, type) {
  const allowed = new Set(PROTOCOL_KEYS[type]);
  for (const [k, v] of Object.entries(node)) {
    if (allowed.has(k) || TUNING_KEYS.has(k) || k.startsWith('_') || k.startsWith('myclash-')) continue;
    if (!isEmpty(v)) fail(`unsupported field ${k}`);
  }
}

function dialFields(node) {
  const out = {};
  if (!isEmpty(node['dialer-proxy'])) out.detour = String(node['dialer-proxy']);
  if (node.tfo === true) out.tcp_fast_open = true;
  if (node.mptcp === true) out.tcp_multi_path = true;
  if (!isEmpty(node['interface-name'])) out.bind_interface = String(node['interface-name']);
  if (!isEmpty(node['routing-mark'])) {
    const mark = Number(node['routing-mark']);
    if (!Number.isInteger(mark) || mark < 0) fail('invalid routing-mark');
    out.routing_mark = mark;
  }
  const ipVersion = node['ip-version'];
  if (!isEmpty(ipVersion) && ipVersion !== 'dual') {
    const strategy = IP_STRATEGY[ipVersion];
    if (!strategy) fail('unsupported ip-version');
    out.domain_resolver = { server: DNS_DIRECT, strategy };
  }
  return out;
}

function serverFields(node) {
  if (typeof node.server !== 'string' || !node.server.trim()) fail('missing server');
  return { server: node.server.trim(), server_port: toPort(node.port) };
}

/**
 * TLS 块。force = 协议本身必须 TLS（trojan / hysteria2 / tuic）；quic = 走 QUIC（hysteria2 / tuic）
 */
function tlsFields(node, { force = false, quic = false, sniKeys = ['sni', 'servername'] } = {}) {
  const enabled = force || node.tls === true;
  if (!enabled) {
    // 这些字段说明节点本该走 TLS，却没开：不猜，不收。
    // alpn、client-fingerprint、sni 在没开 TLS 时 Mihomo 也不用，订阅里常随手带上，忽略
    for (const k of ['reality-opts', 'ech-opts', 'fingerprint', 'ca', 'ca-str']) {
      if (!isEmpty(node[k])) fail(`${k} without tls`);
    }
    return undefined;
  }
  const tls = { enabled: true };
  const sni = sniKeys.map((k) => node[k]).find((v) => !isEmpty(v));
  if (sni !== undefined) tls.server_name = toStr(sni, 'sni');
  if (node['skip-cert-verify'] === true) tls.insecure = true;
  const alpn = toList(node.alpn);
  if (alpn.length) tls.alpn = alpn;
  // Mihomo 的 fingerprint 是整张证书的 SHA-256 → certificate_sha256（1.15.0-alpha.7 起；1.14 只有公钥指纹，值不同）。
  // sing-box 只比对叶子证书（common/tls/std_client.go 的 VerifyPinnedCertificate），Mihomo 指纹对上中间 / 根证书也认：
  // 钉 CA 的节点在 sing-box 上会握手失败（不会放宽校验）
  if (!isEmpty(node.fingerprint)) {
    // sing-box 不许指纹与 certificate / certificate_path 同时出现（std_client.go），启动会报错：不收
    if (!isEmpty(node['ca-str']) || !isEmpty(node.ca)) fail('fingerprint with ca');
    tls.certificate_sha256 = [fingerprintToBase64(node.fingerprint)];
  }
  // ca 是生成端看不到的本地文件路径，客户端上没有这个文件内核就拒收整份配置
  if (!isEmpty(node['ca-str'])) {
    if (!String(node['ca-str']).includes('-----BEGIN CERTIFICATE-----')) fail('invalid ca-str');
    tls.certificate = String(node['ca-str']);
  } else if (!isEmpty(node.ca)) fail('unsupported ca path');

  // QUIC 上没有 uTLS / REALITY：Mihomo 的 hysteria2 / tuic 不用这两项，sing-box 带上会连不上
  const fp = quic ? undefined : node['client-fingerprint'];
  if (!isEmpty(fp) && fp !== 'none') {
    if (!UTLS_FINGERPRINTS.has(fp)) fail('unsupported client-fingerprint');
    tls.utls = { enabled: true, fingerprint: fp };
  }
  const reality = quic ? undefined : node['reality-opts'];
  if (!isEmpty(reality)) {
    // X25519 公钥：32 字节的无填充 URL 安全 base64
    if (typeof reality['public-key'] !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(reality['public-key'].replace(/[\r\n]/g, ''))) fail('invalid reality-opts');
    // short-id：最多 8 字节的十六进制
    if (!/^(?:[0-9a-f]{2}){0,8}$/i.test(String(reality['short-id'] ?? ''))) fail('invalid reality-opts.short-id');
    for (const k of Object.keys(reality)) {
      if (!['public-key', 'short-id', 'support-x25519mlkem768'].includes(k) && !isEmpty(reality[k])) fail(`unsupported reality-opts.${k}`);
    }
    tls.reality = { enabled: true, public_key: reality['public-key'], short_id: String(reality['short-id'] ?? '') };
    // sing-box 的 REALITY 要求 uTLS；Mihomo 没写 client-fingerprint 时同样按 chrome
    tls.utls ??= { enabled: true, fingerprint: 'chrome' };
  }
  const ech = node['ech-opts'];
  if (!isEmpty(ech) && ech.enable) {
    for (const k of Object.keys(ech)) {
      if (!['enable', 'config', 'query-server-name'].includes(k) && !isEmpty(ech[k])) fail(`unsupported ech-opts.${k}`);
    }
    if (tls.reality) fail('ech with reality');
    if (!isEmpty(ech.config) && base64Length(String(ech.config).replace(/\s/g, '')) < 0) fail('invalid ech-opts.config');
    tls.ech = { enabled: true };
    if (!isEmpty(ech.config)) tls.ech.config = ['-----BEGIN ECH CONFIGS-----', String(ech.config), '-----END ECH CONFIGS-----'];
    if (!isEmpty(ech['query-server-name'])) tls.ech.query_server_name = String(ech['query-server-name']);
  }
  return tls;
}

function wsHeaders(headers) {
  if (isEmpty(headers)) return undefined;
  if (typeof headers !== 'object' || Array.isArray(headers)) fail('invalid ws-opts.headers');
  return Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, String(v)]));
}

/** v2ray 传输层；tlsOn 用于 h2（只能跑在 TLS 上） */
function transportFields(node, tlsOn) {
  const network = node.network ?? 'tcp';
  switch (network) {
    case 'tcp':
      if (!isEmpty(node['http-opts'])) fail('unsupported http-opts');
      return undefined;
    case 'ws': {
      const o = node['ws-opts'] ?? {};
      for (const k of Object.keys(o)) {
        if (!['path', 'headers', 'max-early-data', 'early-data-header-name', 'v2ray-http-upgrade', 'v2ray-http-upgrade-fast-open'].includes(k) && !isEmpty(o[k])) {
          fail(`unsupported ws-opts.${k}`);
        }
      }
      const headers = wsHeaders(o.headers);
      if (o['v2ray-http-upgrade']) {
        const t = { type: 'httpupgrade' };
        if (o.path) t.path = pathString(o.path);
        if (headers) {
          const { Host, host, ...rest } = headers;
          if (Host ?? host) t.host = Host ?? host;
          if (Object.keys(rest).length) t.headers = rest;
        }
        return t;
      }
      const t = { type: 'ws' };
      if (o.path) t.path = pathString(o.path);
      if (headers) t.headers = headers;
      if (!isEmpty(o['max-early-data'])) t.max_early_data = Number(o['max-early-data']);
      if (!isEmpty(o['early-data-header-name'])) t.early_data_header_name = String(o['early-data-header-name']);
      return t;
    }
    case 'h2': {
      if (!tlsOn) fail('h2 without tls');
      const o = node['h2-opts'] ?? {};
      const t = { type: 'http' };
      const host = toList(o.host);
      if (host.length) t.host = host;
      if (o.path) t.path = pathString(o.path);
      return t;
    }
    case 'grpc': {
      const o = node['grpc-opts'] ?? {};
      for (const k of Object.keys(o)) if (k !== 'grpc-service-name' && !isEmpty(o[k])) fail(`unsupported grpc-opts.${k}`);
      const t = { type: 'grpc' };
      if (o['grpc-service-name']) t.service_name = String(o['grpc-service-name']);
      return t;
    }
    // Mihomo 的 network: http 是 HTTP/1.1 头部伪装的裸 TCP，与 sing-box 的 HTTP 传输不是一回事
    default:
      return fail(`unsupported network ${network}`);
  }
}

/**
 * Mihomo 的 ws（含 httpupgrade）握手（adapter/outbound 的 vmess.go、vless.go、trojan.go）：
 * vmess / vless 没写 servername 时拿 Host 头当 SNI，ALPN 固定 http/1.1；trojan 只在没写 alpn 时默认 http/1.1
 */
function wsTls(node, tls) {
  if (!tls || node.network !== 'ws') return;
  if (String(node.type).toLowerCase() === 'trojan') {
    tls.alpn ??= ['http/1.1'];
    return;
  }
  const host = Object.entries(node['ws-opts']?.headers ?? {}).find(([k]) => k.toLowerCase() === 'host')?.[1];
  if (!tls.server_name && !isEmpty(host)) tls.server_name = String(host);
  tls.alpn = ['http/1.1'];
}

function multiplexFields(smux) {
  if (isEmpty(smux) || !smux.enabled) return undefined;
  const m = { enabled: true };
  const protocol = smux.protocol ?? 'h2mux';
  if (!['smux', 'yamux', 'h2mux'].includes(protocol)) fail('unsupported smux.protocol');
  m.protocol = protocol;
  if (!isEmpty(smux['max-connections'])) m.max_connections = Number(smux['max-connections']);
  if (!isEmpty(smux['min-streams'])) m.min_streams = Number(smux['min-streams']);
  if (!isEmpty(smux['max-streams'])) m.max_streams = Number(smux['max-streams']);
  if (smux.padding) m.padding = true;
  const brutal = smux['brutal-opts'];
  if (!isEmpty(brutal) && brutal.enabled) {
    m.brutal = { enabled: true, up_mbps: parseMbps(brutal.up, 'brutal up'), down_mbps: parseMbps(brutal.down, 'brutal down') };
  }
  return m;
}

/** Mihomo 默认不开 UDP（udp: true 才转发），sing-box 默认两种都开：没开就只放 TCP */
const tcpOnly = (node) => (node.udp === true ? {} : { network: 'tcp' });

function pluginFields(node) {
  const plugin = node.plugin;
  if (isEmpty(plugin)) return {};
  const o = node['plugin-opts'] ?? {};
  if (plugin === 'obfs' || plugin === 'simple-obfs') {
    for (const k of Object.keys(o)) if (!['mode', 'host'].includes(k) && !isEmpty(o[k])) fail(`unsupported plugin-opts.${k}`);
    const mode = o.mode ?? 'http';
    if (!['http', 'tls'].includes(mode)) fail('unsupported obfs mode');
    // Mihomo 的 obfs 默认 host 是 bing.com，sing-box 的默认不同，写明
    return { plugin: 'obfs-local', plugin_opts: `obfs=${mode};obfs-host=${o.host || 'bing.com'}` };
  }
  if (plugin === 'v2ray-plugin') {
    for (const k of Object.keys(o)) if (!['mode', 'host', 'path', 'tls', 'mux'].includes(k) && !isEmpty(o[k])) fail(`unsupported plugin-opts.${k}`);
    if ((o.mode ?? 'websocket') !== 'websocket') fail('unsupported v2ray-plugin mode');
    for (const v of [o.host, o.path]) if (typeof v === 'string' && /[;=\\]/.test(v)) fail('unsupported v2ray-plugin value');
    const parts = ['mode=websocket'];
    if (o.tls) parts.push('tls');
    // Mihomo 的 v2ray-plugin 默认 host bing.com、默认开 mux
    parts.push(`host=${o.host || 'bing.com'}`);
    parts.push(`path=${o.path || '/'}`);
    parts.push(`mux=${o.mux === false ? 0 : 1}`);
    return { plugin: 'v2ray-plugin', plugin_opts: parts.join(';') };
  }
  return fail(`unsupported plugin ${plugin}`);
}

const converters = {
  ss(node) {
    const raw = String(node.cipher ?? '');
    const method = SS_METHOD_ALIASES[raw] ?? raw;
    if (!SS_METHODS.has(method)) fail('unsupported cipher');
    if (method !== 'none' && isEmpty(node.password)) fail('missing password');
    if (method.startsWith('2022-')) checkSs2022Key(method, String(node.password));
    const out = { type: 'shadowsocks', ...serverFields(node), method, password: String(node.password ?? ''), ...pluginFields(node) };
    if (node['udp-over-tcp'] === true) {
      out.udp_over_tcp = { enabled: true, version: Number(node['udp-over-tcp-version'] ?? 1) };
    } else {
      Object.assign(out, tcpOnly(node));
    }
    const mux = multiplexFields(node.smux);
    if (mux) out.multiplex = mux;
    return out;
  },

  vmess(node) {
    if (isEmpty(node.uuid)) fail('missing uuid');
    const security = node.cipher ?? 'auto';
    if (!VMESS_SECURITY.has(security)) fail('unsupported cipher');
    const tls = tlsFields(node, { sniKeys: ['servername', 'sni'] });
    const out = { type: 'vmess', ...serverFields(node), uuid: String(node.uuid), security, alter_id: Number(node.alterId ?? 0), ...tcpOnly(node) };
    if (node['global-padding']) out.global_padding = true;
    if (node['authenticated-length']) out.authenticated_length = true;
    const enc = packetEncoding(node);
    if (enc) out.packet_encoding = enc;
    if (tls) out.tls = tls;
    const transport = transportFields(node, Boolean(tls));
    if (transport) out.transport = transport;
    wsTls(node, tls);
    const mux = multiplexFields(node.smux);
    if (mux) out.multiplex = mux;
    return out;
  },

  vless(node) {
    if (isEmpty(node.uuid)) fail('missing uuid');
    if (!isEmpty(node.encryption) && node.encryption !== 'none') fail('unsupported encryption');
    const tls = tlsFields(node, { sniKeys: ['servername', 'sni'] });
    const out = { type: 'vless', ...serverFields(node), uuid: String(node.uuid), ...tcpOnly(node) };
    if (!isEmpty(node.flow)) {
      if (node.flow !== 'xtls-rprx-vision') fail('unsupported flow');
      out.flow = node.flow;
    }
    const enc = packetEncoding(node);
    if (enc) out.packet_encoding = enc;
    if (tls) out.tls = tls;
    const transport = transportFields(node, Boolean(tls));
    if (transport) out.transport = transport;
    wsTls(node, tls);
    const mux = multiplexFields(node.smux);
    if (mux) out.multiplex = mux;
    return out;
  },

  trojan(node) {
    if (isEmpty(node.password)) fail('missing password');
    if (!isEmpty(node['ss-opts']) && node['ss-opts'].enabled) fail('unsupported ss-opts');
    const tls = tlsFields(node, { force: true });
    const out = { type: 'trojan', ...serverFields(node), password: String(node.password), ...tcpOnly(node), tls };
    const transport = transportFields(node, true);
    if (transport) out.transport = transport;
    wsTls(node, tls);
    const mux = multiplexFields(node.smux);
    if (mux) out.multiplex = mux;
    return out;
  },

  anytls(node) {
    if (isEmpty(node.password)) fail('missing password');
    // sing-box 的 anytls 出站固定支持 TCP 与 UDP（UDP 走 UoT），没有只放 TCP 的写法；Mihomo 没写 udp: true 就不转发 UDP，行为不同，不收
    if (node.udp !== true) fail('anytls without udp');
    const out = { type: 'anytls', ...serverFields(node), password: String(node.password) };
    const seconds = (k) => {
      const n = Number(node[k]);
      if (!Number.isInteger(n) || n < 0) fail(`invalid ${k}`);
      return `${n}s`;
    };
    if (!isEmpty(node['idle-session-check-interval'])) out.idle_session_check_interval = seconds('idle-session-check-interval');
    if (!isEmpty(node['idle-session-timeout'])) out.idle_session_timeout = seconds('idle-session-timeout');
    if (!isEmpty(node['min-idle-session'])) {
      const n = Number(node['min-idle-session']);
      if (!Number.isInteger(n) || n < 0) fail('invalid min-idle-session');
      out.min_idle_session = n;
    }
    if (!isEmpty(node['client-metadata'])) out.client_metadata = String(node['client-metadata']);
    out.tls = tlsFields(node, { force: true, sniKeys: ['sni'] });
    return out;
  },

  // Snell（sing-box 1.14.0 起）：sing-box 只有 v4（v5 的线上协议与 v4 相同，不含 QUIC 代理）和 v6
  snell(node) {
    if (isEmpty(node.psk)) fail('missing psk');
    // Mihomo 没写 version 时按 v1；v5 服务端兼容 v4 客户端，Mihomo 自己也把 v5 当 v4 连
    const raw = Number(node.version ?? 1);
    const version = raw === 5 ? 4 : raw;
    if (version !== 4 && version !== 6) fail('unsupported snell version');
    const out = { type: 'snell', ...serverFields(node), version, psk: String(node.psk), ...tcpOnly(node) };
    if (node.reuse === true) out.reuse = true;
    const obfs = node['obfs-opts'] ?? {};
    if (typeof obfs !== 'object' || Array.isArray(obfs)) fail('invalid obfs-opts');
    const mode = obfs.mode ?? '';
    if (version === 4) {
      // 以下两项 Mihomo 也只认 v6，v4 带上它会报错
      if (!isEmpty(node.userkey)) fail('userkey without snell v6');
      if (!isEmpty(node.mode)) fail('mode without snell v6');
      for (const k of Object.keys(obfs)) if (!['mode', 'host'].includes(k) && !isEmpty(obfs[k])) fail(`unsupported obfs-opts.${k}`);
      if (mode === 'http' || mode === 'tls') {
        out.obfs_mode = mode;
        // Mihomo 的默认 host 是 bing.com，写明
        out.obfs_host = String(obfs.host || 'bing.com');
      } else if (mode !== '') fail('unsupported obfs-opts.mode');
      return out;
    }
    // v6 去掉了 simple-obfs，shadow-tls 等插件 sing-box 没有
    if (!isEmpty(obfs)) fail('obfs-opts with snell v6');
    const psk = new TextEncoder().encode(String(node.psk)).length;
    if (psk < 12 || psk > 255) fail('invalid psk');
    if (!isEmpty(node.userkey)) out.userkey = String(node.userkey);
    if (!isEmpty(node.mode)) {
      if (!['default', 'unshaped', 'unsafe-raw'].includes(node.mode)) fail('unsupported mode');
      out.mode = node.mode;
    }
    return out;
  },

  hysteria2(node) {
    const password = node.password ?? node.auth;
    if (isEmpty(password)) fail('missing password');
    if (typeof node.server !== 'string' || !node.server.trim()) fail('missing server');
    const out = { type: 'hysteria2', server: node.server.trim() };
    if (!isEmpty(node.ports)) {
      const ranges = String(node.ports)
        .split(/[,/]/)
        .map((s) => s.trim())
        .filter(Boolean)
        .map((part) => {
          const [a, b = a] = part.split('-').map((x) => toPort(x, 'ports'));
          if (a > b) fail('invalid ports');
          return `${a}:${b}`;
        });
      if (!ranges.length) fail('invalid ports');
      out.server_ports = ranges;
    } else {
      out.server_port = toPort(node.port);
    }
    if (!isEmpty(node['hop-interval'])) {
      const [lo, hi] = String(node['hop-interval']).split('-').map(Number);
      if (!(lo > 0) || (hi !== undefined && !(hi >= lo))) fail('invalid hop-interval');
      out.hop_interval = `${lo}s`;
      if (hi !== undefined && hi !== lo) out.hop_interval_max = `${hi}s`;
    }
    // Mihomo 里 0 等于没写（走 BBR）
    const set = (v) => !isEmpty(v) && !/^\s*0+(\.0+)?(?![\d.])/.test(String(v));
    if (set(node.up)) out.up_mbps = parseMbps(node.up, 'up');
    if (set(node.down)) out.down_mbps = parseMbps(node.down, 'down');
    if (!isEmpty(node.obfs)) {
      if (node.obfs !== 'salamander' && node.obfs !== 'gecko') fail('unsupported obfs');
      if (isEmpty(node['obfs-password'])) fail('missing obfs-password');
      out.obfs = { type: node.obfs, password: String(node['obfs-password']) };
      // gecko（1.14.0）的包长上下限；salamander 用不到，Mihomo 也忽略
      if (node.obfs === 'gecko') {
        for (const [k, field] of [['obfs-min-packet-size', 'min_packet_size'], ['obfs-max-packet-size', 'max_packet_size']]) {
          if (isEmpty(node[k])) continue;
          const n = Number(node[k]);
          if (!Number.isInteger(n) || n <= 0) fail(`invalid ${k}`);
          out.obfs[field] = n;
        }
      }
    }
    // BBR 档位（1.14.0）：只在没写带宽、走 BBR 时起作用，Mihomo 同样
    if (!isEmpty(node['bbr-profile'])) {
      if (!['standard', 'conservative', 'aggressive'].includes(node['bbr-profile'])) fail('unsupported bbr-profile');
      out.bbr_profile = node['bbr-profile'];
    }
    out.password = String(password);
    out.tls = tlsFields(node, { force: true, quic: true });
    return out;
  },

  tuic(node) {
    if (!isEmpty(node.token)) fail('unsupported tuic v4 token');
    if (isEmpty(node.uuid) || isEmpty(node.password)) fail('missing uuid or password');
    if (!UUID_RE.test(String(node.uuid))) fail('invalid uuid');
    const { server, server_port } = serverFields(node);
    const tls = tlsFields(node, { force: true, quic: true });
    // Mihomo 的 TuicOption：没写 alpn 默认 h3
    if (node.alpn === undefined || node.alpn === null) tls.alpn = ['h3'];
    // Mihomo 的 ip：连这个地址，server 仍当 SNI
    const out = { type: 'tuic', server, server_port, uuid: String(node.uuid), password: String(node.password) };
    if (!isEmpty(node.ip)) {
      out.server = String(node.ip);
      if (!tls.server_name && !isIp(server)) tls.server_name = server;
    }
    if (node['disable-sni']) tls.disable_sni = true;
    if (!isEmpty(node['congestion-controller'])) {
      if (!['cubic', 'new_reno', 'bbr'].includes(node['congestion-controller'])) fail('unsupported congestion-controller');
      out.congestion_control = node['congestion-controller'];
    }
    if (!isEmpty(node['udp-relay-mode'])) {
      if (!['native', 'quic'].includes(node['udp-relay-mode'])) fail('unsupported udp-relay-mode');
      out.udp_relay_mode = node['udp-relay-mode'];
    }
    if (node['udp-over-stream']) out.udp_over_stream = true;
    if (node['reduce-rtt']) out.zero_rtt_handshake = true;
    if (!isEmpty(node['heartbeat-interval'])) {
      const ms = Number(node['heartbeat-interval']);
      if (!(ms > 0)) fail('invalid heartbeat-interval');
      out.heartbeat = `${ms}ms`;
    }
    out.tls = tls;
    return out;
  },

  http(node) {
    const out = { type: 'http', ...serverFields(node) };
    if (!isEmpty(node.username)) out.username = String(node.username);
    if (!isEmpty(node.password)) out.password = String(node.password);
    if (!isEmpty(node.headers)) {
      if (typeof node.headers !== 'object') fail('invalid headers');
      out.headers = Object.fromEntries(Object.entries(node.headers).map(([k, v]) => [k, String(v)]));
    }
    const tls = tlsFields(node);
    if (tls) out.tls = tls;
    return out;
  },

  socks5(node) {
    // sing-box 的 SOCKS 出站没有 TLS
    if (node.tls === true) fail('socks5 over tls');
    if (!isEmpty(node.fingerprint)) fail('fingerprint without tls');
    const out = { type: 'socks', ...serverFields(node), version: '5', ...tcpOnly(node) };
    if (!isEmpty(node.username)) out.username = String(node.username);
    if (!isEmpty(node.password)) out.password = String(node.password);
    return out;
  },

  direct() {
    return { type: 'direct' };
  },
};
converters.hy2 = converters.hysteria2;

function packetEncoding(node) {
  const pe = node['packet-encoding'];
  if (!isEmpty(pe)) {
    if (pe === 'packetaddr' || pe === 'packet') return 'packetaddr';
    if (pe === 'xudp') return 'xudp';
    fail('unsupported packet-encoding');
  }
  if (node.xudp === true) return 'xudp';
  if (node['packet-addr'] === true) return 'packetaddr';
  return undefined;
}

/**
 * 转一个 Mihomo 节点。
 * @returns {{ ok: true, outbound: object } | { ok: false, reason: string }}
 */
export function convertNode(node) {
  try {
    if (!node || typeof node !== 'object') fail('not an object');
    if (typeof node.name !== 'string' || !node.name) fail('missing name');
    const type = String(node.type ?? '').toLowerCase();
    const convert = converters[type];
    if (!convert) fail(`unsupported type ${type || '(none)'}`);
    checkKeys(node, type);
    const body = convert(node);
    const dial = dialFields(node);
    // sing-box 的 anytls 出站拒绝 tcp_fast_open（1.15.0-beta.1 源码 protocol/anytls/outbound.go 第 53 行，启动报错）。
    // TFO 只省一次往返，不影响能否连通，按调优字段处理
    if (type === 'anytls') delete dial.tcp_fast_open;
    return { ok: true, outbound: { ...body, tag: node.name, ...dial } };
  } catch (e) {
    if (e instanceof Unsupported) return { ok: false, reason: e.message };
    throw e;
  }
}

export const SUPPORTED_TYPES = Object.keys(converters);
