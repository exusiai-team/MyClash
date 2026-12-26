// Mihomo 节点兼容检查：内核解析任一节点失败就拒收整份配置。
// 对照 Prerelease-Alpha（alpha-a7491bf）的 adapter/parser.go、adapter/outbound、common/structure 与 transport，并用 mihomo -t 实测。
// 只拦内核确定拒收的写法：server 为空、端口越界、任意字符串的 uuid、未知 network / client-fingerprint 内核都收，这里不管。
// 原因只含字段名与类型名，不含节点内容。

/** 内核匹配键名时忽略大小写与 _ / - */
const fold = (key) => key.replaceAll('_', '-').toLowerCase();

// 字段写法「名字:种类」，带 ! 的必须出现（值为 null 也算出现）。种类对应 structure.go 的弱类型解码：
// s 字符串（收数字）、i 整数（收数字与整数字符串）、b 布尔（收数字，不收字符串）、l 字符串数组、m 任意对象、h 值为字符串的对象、a 任意
const fields = (spec) =>
  spec.split(' ').map((item) => {
    const [name, kind] = item.split(':');
    const bare = name.replace('!', '');
    return { name: bare, folded: fold(bare), required: name.endsWith('!'), kind };
  });

const BASIC = 'name!:s tfo:b mptcp:b interface-name:s routing-mark:i ip-version:s dialer-proxy:s';
const ADDR = 'server!:s port!:i';
const TLS = 'alpn:l skip-cert-verify:b name-cert-verify:s fingerprint:s certificate:s private-key:s';
const V_TRANSPORT = 'network:s ech-opts:m shadow-tls-opts:m restls-opts:m jls-opts:m reality-opts:m grpc-opts:m ws-opts:m';

const SCHEMAS = new Map(
  Object.entries({
    ss: `${ADDR} password!:s cipher!:s udp:b plugin:s plugin-opts:m udp-over-tcp:b udp-over-tcp-version:i client-fingerprint:s`,
    ssr: `${ADDR} password!:s cipher!:s obfs!:s obfs-param:s protocol!:s protocol-param:s udp:b`,
    socks5: `${ADDR} username:s password:s tls:b udp:b skip-cert-verify:b name-cert-verify:s fingerprint:s certificate:s private-key:s`,
    http: `${ADDR} username:s password:s tls:b sni:s skip-cert-verify:b name-cert-verify:s fingerprint:s certificate:s private-key:s headers:h`,
    vmess: `${ADDR} uuid!:s alterId!:i cipher!:s udp:b tls:b servername:s ${TLS} ${V_TRANSPORT} http-opts:m h2-opts:m packet-addr:b xudp:b packet-encoding:s global-padding:b authenticated-length:b client-fingerprint:s`,
    vless: `${ADDR} uuid!:s flow:s tls:b udp:b servername:s ${TLS} ${V_TRANSPORT} http-opts:m h2-opts:m xhttp-opts:m ws-headers:h packet-addr:b xudp:b packet-encoding:s encryption:s client-fingerprint:s`,
    trojan: `${ADDR} password!:s sni:s udp:b ${TLS} ${V_TRANSPORT} ss-opts:m client-fingerprint:s`,
    snell: `${ADDR} psk!:s userkey:s udp:b version:i reuse:b mode:s obfs-opts:m client-fingerprint:s`,
    hysteria: `server!:s port:i ports:s protocol:s obfs-protocol:s up!:s up-speed:i down!:s down-speed:i auth:s auth-str:s obfs:s sni:s ech-opts:m ${TLS} recv-window-conn:i recv-window:i disable-mtu-discovery:b fast-open:b hop-interval:i`,
    hysteria2: `server!:s port:i ports:s hop-interval:s up:s down:s password:s obfs:s obfs-password:s sni:s ech-opts:m ${TLS} cwnd:i udp-mtu:i`,
    wireguard: 'server:s port:i ip:s ipv6:s private-key!:s public-key:s pre-shared-key:s reserved:a allowed-ips:l workers:i mtu:i udp:b persistent-keepalive:i ip-stack:m peers:a dns:l remote-dns-resolve:b',
    tuic: `${ADDR} token:s uuid:s password:s ip:s heartbeat-interval:i reduce-rtt:b request-timeout:i udp-relay-mode:s congestion-controller:s disable-sni:b fast-open:b sni:s ech-opts:m ${TLS} udp-over-stream:b udp-over-stream-version:i`,
    anytls: `${ADDR} password!:s sni:s ech-opts:m shadow-tls-opts:m restls-opts:m jls-opts:m client-fingerprint:s ${TLS} udp:b idle-session-check-interval:i idle-session-timeout:i min-idle-session:i`,
    ssh: `${ADDR} username!:s password:s`,
    mieru: 'server!:s port:i port-range:s transport!:s username!:s password!:s udp:b',
  }).map(([type, spec]) => [type, fields(`${BASIC} ${spec}`)]),
);

/** 规划按类型名（不分大小写）去掉这几类，进不了配置：不必查，也不算剔除 */
const PLANNER_DROPPED = new Set(['direct', 'reject', 'rematch']);

/** 内核认得、这里不逐项检查的类型（订阅里少见）：放行 */
const UNCHECKED_TYPES = new Set(['dns', 'sudoku', 'masque', 'trusttunnel', 'naive', 'openvpn', 'tailscale', 'zerotier', 'easytier', 'shadowquic', 'gost-relay']);

const NESTED = new Map(
  Object.entries({
    'reality-opts': 'public-key!:s short-id:s',
    'shadow-tls-opts': 'password:s version:i',
    'restls-opts': 'password:s version-hint:s restls-script:s',
    'jls-opts': 'username!:s password!:s',
    'ech-opts': 'enable:b config:s query-server-name:s',
    'ws-opts': 'path:s headers:h max-early-data:i early-data-header-name:s v2ray-http-upgrade:b v2ray-http-upgrade-fast-open:b',
    'grpc-opts': 'grpc-service-name:s grpc-user-agent:s ping-interval:i max-connections:i min-streams:i max-streams:i',
    'h2-opts': 'host:l path:s',
    'http-opts': 'method:s path:l headers:m',
    'ss-opts': 'enabled:b method:s password:s',
    smux: 'enabled:b protocol:s max-connections:i min-streams:i max-streams:i padding:b statistic:b only-tcp:b',
  }).map(([name, spec]) => [name, fields(spec)]),
);

const PLUGINS = new Map(
  Object.entries({
    obfs: 'mode:s host:s',
    'v2ray-plugin': 'mode!:s host:s path:s tls:b headers:h skip-cert-verify:b mux:b v2ray-http-upgrade:b v2ray-http-upgrade-fast-open:b',
    'gost-plugin': 'mode!:s host:s path:s tls:b headers:h skip-cert-verify:b mux:b',
    'shadow-tls': 'password:s host!:s version:i alpn:l skip-cert-verify:b',
    restls: 'password!:s host!:s version-hint!:s restls-script:s skip-cert-verify:b',
    'jls-plugin': 'host!:s username!:s password!:s alpn:l',
    jls: 'host!:s username!:s password!:s alpn:l',
  }).map(([name, spec]) => [name, fields(spec)]),
);

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isText = (v) => typeof v === 'string' || typeof v === 'number';
// Go strconv.ParseInt(s, 0, …) 认的写法
const INTEGER = /^[+-]?(0[xX](_?[0-9a-fA-F])+|0[bB](_?[01])+|0[oO](_?[0-7])+|0(_?[0-7])*|[1-9](_?\d)*)$/;

const KINDS = {
  s: isText,
  i: (v) => typeof v === 'number' || (typeof v === 'string' && INTEGER.test(v)),
  b: (v) => typeof v === 'boolean' || typeof v === 'number',
  l: (v) => Array.isArray(v) && v.every((x) => x === null || isText(x)),
  m: isObject,
  h: (v) => isObject(v) && Object.values(v).every(isText),
  a: () => true,
};

/** 按内核的键匹配（先精确，再忽略大小写与 _ / -）取字段并核对类型；null 解码成零值，这里记作 undefined */
function decode(source, schema, prefix = '') {
  // 只有写法不标准的键才要折叠后再找，绝大多数节点没有
  let odd = null;
  for (const key of Object.keys(source)) if (/[A-Z_]/.test(key)) (odd ??= new Map()).set(fold(key), key);
  const values = {};
  for (const { name, folded, required, kind } of schema) {
    const key = Object.hasOwn(source, name) ? name : odd?.get(folded);
    if (key === undefined) {
      if (required) return { error: `缺少 ${prefix}${name}` };
      continue;
    }
    const value = source[key];
    if (value === null || value === undefined) continue;
    if (!KINDS[kind](value)) return { error: `${prefix}${name} 类型不对` };
    values[name] = value;
  }
  return { values };
}

const text = (v) => (v === undefined ? '' : String(v));
const int = (v) => (v === undefined ? 0 : Math.trunc(Number(String(v).replaceAll('_', ''))));

// Go base64 解码忽略换行；std 要求补齐，REALITY / VLESS 用的 RawURL 不带 =
const STD_BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
/** 解码后的字节数，不是合法 base64 给 -1 */
function stdBytes(value) {
  const s = value.replace(/[\r\n]/g, '');
  return STD_BASE64.test(s) ? (s.length / 4) * 3 - (s.endsWith('==') ? 2 : s.endsWith('=') ? 1 : 0) : -1;
}
function rawUrlBytes(value) {
  const s = value.replace(/[\r\n]/g, '');
  return /^[A-Za-z0-9_-]*$/.test(s) && s.length % 4 !== 1 ? Math.floor((s.length * 3) / 4) : -1;
}

const words = (s) => new Set(s.split(' '));
// ss 区分大小写
const SS_CIPHERS = words(
  'none aes-128-gcm aes-192-gcm aes-256-gcm chacha20-ietf-poly1305 xchacha20-ietf-poly1305 chacha8-ietf-poly1305 xchacha8-ietf-poly1305 ' +
    'aes-128-ccm aes-192-ccm aes-256-ccm aes-128-gcm-siv aes-256-gcm-siv aes-128-cfb aes-192-cfb aes-256-cfb aes-128-ctr aes-192-ctr aes-256-ctr ' +
    'rc4-md5 chacha20 chacha20-ietf xchacha20 lea-128-gcm lea-192-gcm lea-256-gcm rabbit128-poly1305 aegis-128l aegis-256 aez-384 deoxys-ii-256-128 ascon128 ascon128a',
);
const SS2022_KEY_BYTES = new Map(
  Object.entries({ 'aes-128-gcm': 16, 'aes-256-gcm': 32, 'chacha20-poly1305': 32, 'chacha8-poly1305': 32, 'aes-128-ccm': 16, 'aes-256-ccm': 32 }).map(([k, n]) => [`2022-blake3-${k}`, n]),
);
// ssr 只认流加密（不分大小写）与 none / dummy（须小写）
const SSR_STREAM = words('aes-128-cfb aes-192-cfb aes-256-cfb aes-128-ctr aes-192-ctr aes-256-ctr rc4-md5 chacha20 chacha20-ietf xchacha20');
const SSR_OBFS = words('plain http_simple http_post random_head tls1.2_ticket_auth tls1.2_ticket_fastauth');
const SSR_PROTOCOLS = words('origin auth_sha1_v4 auth_aes128_md5 auth_aes128_sha1 auth_chain_a auth_chain_b');
const VMESS_CIPHERS = words('auto none zero aes-128-gcm chacha20-poly1305 aes-128-cfb');
// trojan 的 ss-opts 用另一套实现，名字不分大小写
const TROJAN_SS = words('aes-128-gcm aes-192-gcm aes-256-gcm chacha20-ietf-poly1305 dummy');

function checkPassword(cipher, password) {
  if (cipher.startsWith('2022-')) {
    const size = SS2022_KEY_BYTES.get(cipher);
    if (!size) return 'ss cipher 不支持';
    const keys = password.split(':');
    // 多用户密钥（EIH）只有 AES 支持
    if (keys.length > 1 && !cipher.includes('-aes-')) return 'ss2022 密钥不对';
    return keys.every((key) => stdBytes(key) === size) ? null : 'ss2022 密钥不对';
  }
  if (!SS_CIPHERS.has(cipher)) return 'ss cipher 不支持';
  return cipher === 'none' || password ? null : '密码为空';
}

function checkPlugin(plugin, opts) {
  const schema = PLUGINS.get(plugin);
  if (!schema) return null;
  const { values, error } = decode(opts ?? {}, schema, 'plugin-opts.');
  if (error) return error;
  const mode = text(values.mode);
  if (plugin === 'obfs' && mode !== 'tls' && mode !== 'http') return 'obfs mode 不支持';
  if ((plugin === 'v2ray-plugin' || plugin === 'gost-plugin') && mode !== 'websocket') return 'plugin mode 不支持';
  if (plugin === 'restls' && !/^tls1[23]$/i.test(text(values['version-hint']))) return 'restls version-hint 不对';
  return null;
}

function checkEncryption(encryption) {
  if (encryption === '' || encryption === 'none') return true;
  const [scheme, mode, rtt, ...rest] = encryption.split('.');
  if (scheme !== 'mlkem768x25519plus' || !rest.length) return false;
  if (!['native', 'xorpub', 'random'].includes(mode) || !['1rtt', '0rtt'].includes(rtt)) return false;
  // 短段是 padding 参数，长段是 X25519（32 字节）或 ML-KEM-768（1184 字节）公钥
  return rest.every((part) => part.length < 20 || [32, 1184].includes(rawUrlBytes(part)));
}

/** ech / reality / shadow-tls / restls / jls / ws 等子结构。vless、vmess 开了伪装层时还要求 tls */
function checkTransport(type, node) {
  const sub = {};
  for (const [name, schema] of NESTED) {
    if (node[name] === undefined || name === 'smux' || (name === 'ss-opts' && type !== 'trojan')) continue;
    const { values, error } = decode(node[name], schema, `${name}.`);
    if (error) return error;
    sub[name] = values;
  }
  const ech = sub['ech-opts'];
  if (ech?.enable && ech.config && stdBytes(text(ech.config)) < 0) return 'ech-opts.config 不是 base64';

  const reality = sub['reality-opts'];
  const publicKey = text(reality?.['public-key']);
  if (publicKey) {
    if (rawUrlBytes(publicKey) !== 32) return 'REALITY public-key 不对';
    if (!/^(?:[0-9a-fA-F]{2}){0,8}$/.test(text(reality['short-id']))) return 'REALITY short-id 不对';
  }
  const restls = sub['restls-opts'];
  const hasRestls = Boolean(restls && (text(restls.password) || text(restls['version-hint']) || text(restls['restls-script'])));
  if (hasRestls && !/^tls1[23]$/i.test(text(restls['version-hint']))) return 'restls version-hint 不对';
  const shadowTls = sub['shadow-tls-opts'];
  const jls = sub['jls-opts'];
  const layers = [publicKey, hasRestls, text(shadowTls?.password) || int(shadowTls?.version), text(jls?.username) || text(jls?.password)].filter(Boolean).length;
  if (layers > 1) return '多种 TLS 伪装同时启用';
  if (layers && (type === 'vless' || type === 'vmess') && !node.tls) return 'TLS 伪装要求 tls: true';

  const ss = sub['ss-opts'];
  if (ss?.enabled) {
    if (!text(ss.password)) return 'ss-opts 密码为空';
    if (ss.method && !TROJAN_SS.has(text(ss.method).toLowerCase())) return 'ss-opts method 不支持';
  }
  return null;
}

// 这几类在解析节点时就建 TLS 配置：fingerprint 是证书 SHA-256，写错整份拒收；其余类型握手时才读
function checkPin(node) {
  const pin = text(node.fingerprint).replaceAll(':', '').trim();
  return text(node.fingerprint) && !/^[0-9a-fA-F]{64}$/.test(pin) ? 'fingerprint 不是证书 SHA-256' : null;
}

/** hysteria2 的 ports / hop-interval：「443,8443-9000」，数值不超过 65535 */
const isRanges = (value) =>
  value
    .split(/[,/]/)
    .filter(Boolean)
    .every((range) => {
      const parts = range.trim().split('-');
      return parts.length <= 2 && parts.every((p) => /^\d+$/.test(p.replace(/^[[ \]]+|[[ \]]+$/g, '')) && Number(p.replace(/[[ \]]/g, '')) <= 65535);
    });

// 与 common/utils/mbps.go 一致：纯数字按 Mbps，否则要带单位；换算结果为 0 视为没写
const hasSpeed = (value) => /^(?:[+-]?\d+|\d+\s*[KMGT]?[Bb]ps)$/.test(value) && Number.parseInt(value, 10) > 0;

const CHECKS = {
  ss(n) {
    const bad = checkPassword(text(n.cipher), text(n.password));
    if (bad) return bad;
    if (![0, 1, 2].includes(int(n['udp-over-tcp-version']))) return 'udp-over-tcp-version 不支持';
    return checkPlugin(text(n.plugin), n['plugin-opts']);
  },
  ssr(n) {
    const cipher = text(n.cipher);
    if (cipher !== 'none' && cipher !== 'dummy') {
      if (!SSR_STREAM.has(cipher.toLowerCase())) return 'ssr cipher 不支持';
    }
    if (!SSR_OBFS.has(text(n.obfs))) return 'ssr obfs 不支持';
    return SSR_PROTOCOLS.has(text(n.protocol)) ? null : 'ssr protocol 不支持';
  },
  vmess: (n) => (VMESS_CIPHERS.has(text(n.cipher).toLowerCase()) ? null : 'vmess cipher 不支持'),
  vless(n) {
    const flow = text(n.flow);
    // 短于 16 个字符的 flow 内核当没写；更长的只看前 16 个
    if (flow.length >= 16 && !flow.startsWith('xtls-rprx-vision')) return 'vless flow 不支持';
    return checkEncryption(text(n.encryption)) ? null : 'vless encryption 不对';
  },
  snell(n) {
    const version = int(n.version) || 1;
    if (version < 0 || version > 6) return 'snell version 不支持';
    if (n.udp && version < 3) return 'snell 版本不支持 udp';
    const { values, error } = decode(n['obfs-opts'] ?? {}, fields('mode:s'), 'obfs-opts.');
    if (error) return error;
    const mode = text(values.mode);
    if (!['', 'tls', 'http', 'shadow-tls', 'restls', 'jls', 'jls-plugin'].includes(mode)) return 'snell obfs mode 不支持';
    if (version !== 6) return text(n.mode) || text(n.userkey) ? 'snell mode / userkey 只用于 v6' : null;
    const psk = encodeURIComponent(text(n.psk)).replace(/%../g, '_').length;
    if (psk < 12 || psk > 255) return 'snell v6 psk 长度不对';
    if (mode === 'tls' || mode === 'http') return 'snell v6 不支持该 obfs';
    return ['', 'default', 'unshaped', 'unsafe-raw'].includes(text(n.mode)) ? null : 'snell mode 不支持';
  },
  hysteria(n) {
    if (!hasSpeed(text(n.up)) || !hasSpeed(text(n.down))) return 'hysteria up / down 不对';
    if (n.auth && stdBytes(text(n.auth)) < 0) return 'hysteria auth 不是 base64';
    return checkPin(n);
  },
  hysteria2(n) {
    const obfs = text(n.obfs);
    if (obfs && !text(n['obfs-password'])) return '缺少 obfs-password';
    if (obfs && obfs !== 'salamander' && obfs !== 'gecko') return 'hysteria2 obfs 不支持';
    const ports = text(n.ports);
    // 空与 * 等于没写端口段
    const ranged = !['', '*'].includes(ports.trim());
    if (ranged && !isRanges(ports)) return 'ports 不对';
    if (ranged && !isRanges(text(n['hop-interval']))) return 'hop-interval 不对';
    if (!ranged && !int(n.port)) return '端口为空';
    return checkPin(n);
  },
  tuic(n) {
    if (![0, 1, 2].includes(int(n['udp-over-stream-version']))) return 'udp-over-stream-version 不支持';
    return checkPin(n);
  },
  http: (n) => (n.tls ? checkPin(n) : null),
  socks5: (n) => (n.tls ? checkPin(n) : null),
  mieru(n) {
    if (![n.name, n.server, n.username, n.password].every((v) => text(v))) return 'mieru 必填项为空';
    if (!['TCP', 'UDP'].includes(text(n.transport))) return 'mieru transport 不支持';
    const port = int(n.port);
    return (port ? port > 0 && port <= 65535 : text(n['port-range'])) ? null : 'mieru 端口不对';
  },
  wireguard(n) {
    const isKey = (v) => stdBytes(text(v)) >= 0;
    if (!isKey(n['private-key'])) return 'wireguard 密钥不是 base64';
    if (n.peers !== undefined && !Array.isArray(n.peers)) return 'peers 类型不对';
    let peers = [n];
    if (n.peers?.length) {
      peers = [];
      for (const peer of n.peers) {
        const { values, error } = decode(isObject(peer) ? peer : {}, fields('public-key:s pre-shared-key:s reserved:a allowed-ips:l'), 'peers.');
        if (error) return error;
        if (!values['allowed-ips']?.length) return 'peers 缺少 allowed-ips';
        peers.push(values);
      }
    }
    if (!peers.every((p) => isKey(p['public-key']) && isKey(p['pre-shared-key']))) return 'wireguard 密钥不是 base64';
    const size = (r) => (r === undefined ? 0 : Array.isArray(r) ? r.length : typeof r === 'string' ? stdBytes(r) : -1);
    if (![n, ...peers].every((p) => [0, 3].includes(size(p.reserved)))) return 'reserved 须为 3 字节';
    const ip = text(n.ip).split('/')[0];
    const ipv6 = text(n.ipv6).split('/')[0];
    if (!ip && !ipv6) return '缺少本地地址';
    if (ip && !ip.includes(':') && !/^((25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(25[0-5]|2[0-4]\d|1?\d?\d)$/.test(ip)) return 'ip 不对';
    if (ipv6 && !ipv6.includes(':')) return 'ipv6 不对';
    const { values, error } = decode(n['ip-stack'] ?? {}, fields('mode:s'), 'ip-stack.');
    if (error) return error;
    return ['', 'auto', 'gvisor', 'mips'].includes(text(values.mode).toLowerCase()) ? null : 'ip-stack mode 不支持';
  },
};

/**
 * mihomo 收不下这个节点时给原因，能用给 null。O(节点内容长度) 时间与空间
 * @param {object} node
 * @returns {string | null}
 */
export function checkNode(node) {
  if (!isObject(node) || typeof node.type !== 'string') return '缺少 type';
  const { type } = node;
  if (UNCHECKED_TYPES.has(type) || PLANNER_DROPPED.has(type.toLowerCase())) return null;
  const schema = SCHEMAS.get(type);
  // 类型名来自订阅，像样的才写进原因
  if (!schema) return /^[a-z0-9-]{1,20}$/i.test(type) ? `不支持的类型 ${type}` : '不支持的类型';
  const { values, error } = decode(node, schema);
  if (error) return error;
  const bad = CHECKS[type]?.(values) ?? checkTransport(type, values);
  if (bad) return bad;
  // smux 只在写成对象时解析
  if (!isObject(node.smux)) return null;
  const smux = decode(node.smux, NESTED.get('smux'), 'smux.');
  if (smux.error) return smux.error;
  return smux.values.enabled && !['', 'smux', 'yamux', 'h2mux'].includes(text(smux.values.protocol)) ? 'smux protocol 不支持' : null;
}
