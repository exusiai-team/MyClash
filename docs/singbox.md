# sing-box 原生配置

`src/renderers/singbox/index.js` 默认导出同步函数 `generateSingbox(config)`，返回 `{ config, skipped }`：

- `config` 是 sing-box 原生 JSON 对象，不是 Mihomo 配置的改写。
- `skipped` 是因为 sing-box 无法表达而剔除的节点数。

输入与覆写脚本 `main` 相同：合并后的订阅，可以带 Worker 挂的 `_bestip`、`myclash-ipv6-entry`、`myclash-ai-chain` 和 `myclash-ai-chain-groups`。

目标内核为 **sing-box 1.15.0-alpha.18**（见 `config/engines.json`）。字段已对照该 tag 的官方文档（`docs/configuration`）与源码核对。

## 流程

1. **兼容性过滤**（`filterCompatible`，在公共规划之前执行）：逐个节点试转换。转换不了的节点不收；`dialer-proxy` 指向被剔除节点的节点也不收，多层依赖会一直剔到没有新的剔除项为止。前置节点没了时不会改成直连，以免暴露落地节点。全部剔光时抛错，错误信息只列出原因和计数，不含服务器、密码、UUID。
2. **公共规划**：`createPlan`（`src/core/planner.js`）负责分组、链式复制品、有序规则和规则源。渲染器不自行决定分组，也不调用 Mihomo 渲染器。
3. **渲染**（`renderPlan`）：节点 → 出站，组 → `selector` / `urltest`，规则 → `route.rules`，规则源 → `route.rule_set`。DNS、入站和缓存使用 sing-box 自己的写法。

## 节点转换（`outbound.js`）

支持 `ss`、`vmess`、`vless`、`trojan`、`hysteria2`（`hy2`）、`tuic`（v5）、`http`、`socks5`，以及规划产生的 `direct`。

| Mihomo | sing-box |
| --- | --- |
| `udp` 未开 | `network: "tcp"`（Mihomo 默认不转发 UDP） |
| `dialer-proxy` | `detour`（可指向组，如「AI链式代理」） |
| `ip-version` | `domain_resolver: { server: "dns-direct", strategy }` |
| `tfo` / `mptcp` / `interface-name` / `routing-mark` | `tcp_fast_open` / `tcp_multi_path` / `bind_interface` / `routing_mark` |
| `servername` / `sni`、`skip-cert-verify`、`alpn` | `tls.server_name`、`tls.insecure`、`tls.alpn` |
| `fingerprint`（十六进制证书 SHA-256） | `tls.certificate_sha256`（1.15 要 base64，只比对叶子证书） |
| `client-fingerprint` | `tls.utls`；有 REALITY 而没写时按 `chrome`（sing-box 的 REALITY 依赖 uTLS） |
| `reality-opts`、`ech-opts` | `tls.reality`、`tls.ech`（ECH 配置包成 PEM） |
| `ws-opts`（含 `v2ray-http-upgrade`）、`h2-opts`、`grpc-opts` | `transport` 的 `ws` / `httpupgrade` / `http` / `grpc` |
| `smux` | `multiplex` |
| ss `plugin: obfs` / `v2ray-plugin` | `obfs-local` / `v2ray-plugin`，Mihomo 的默认 host `bing.com` 和默认 mux 写明 |
| hysteria2 `ports`、`hop-interval`、`up`/`down` | `server_ports`、`hop_interval`(`_max`)、`up_mbps`/`down_mbps` |
| tuic `ip`、`heartbeat-interval`、`reduce-rtt` | `server`（原 server 作 SNI）、`heartbeat`、`zero_rtt_handshake` |

**不收**（`skipped` 计数）：

- 其他协议：ssr、snell、hysteria v1、wireguard、anytls 等；
- vmess/vless 的 `network: http`（HTTP/1.1 头部伪装，与 sing-box 的 HTTP 传输不同）、`xhttp`；
- 不带 TLS 的 h2；
- vless 的非 vision flow、非 `none` 的 `encryption`；
- trojan 的 `ss-opts`；tuic v4 `token`；带 TLS 的 socks5；
- ss 的其他插件（shadow-tls、restls 等）和 sing-box 不支持的加密方式；
- 无效端口或指纹。

**不认识的字段**：值为空（`false`、空串、空对象）时忽略；值非空时不收这个节点，避免悄悄丢掉会改变连接行为的参数。只有 QUIC 窗口、包大小、`benchmark-*` 这类调优字段会被明确忽略（列表见 `TUNING_KEYS`）。

## 组

| 规划 `kind` | sing-box | 说明 |
| --- | --- | --- |
| `select` | `selector` | `defaultSelected` → `default` |
| `latency` | `urltest` | 渲染时展开规划的 `exclude`（类型 / 名称正则），`interval`、`tolerance`、`url` 照搬 |
| `fallback` | `urltest`，`tolerance: 30000` | sing-box 没有 fallback。按源码 `URLTestGroup.Select` 的逻辑，容差够大时会选第一个测通的出站，并一直用到它不通为止。与 Mihomo 的差异：优先级更高的节点恢复后不会自动切回 |
| `balance` | `urltest` | sing-box 没有负载均衡，退化成按延迟选 |

组成员里的内置策略：

- `DIRECT` → `direct` 出站；
- `REJECT` / `REJECT-DROP` → 同一个 `block` 出站（1.15 中作为出站仍可用，`check` 不报弃用）；
- `PASS` / `COMPATIBLE` 无法表达，不输出。例如「AdBlock」组在 sing-box 里只剩拒绝。

组的 `timeout`、`maxFailedTimes`、`expectedStatus`、`icon`、`hidden` 在 sing-box 中没有对应字段，不输出。

## 规则（`rules.js`）

支持以下规则，并支持 `AND` / `OR` / `NOT` 嵌套（`NOT` → `invert`）：

`DOMAIN`、`DOMAIN-SUFFIX`、`DOMAIN-KEYWORD`、`DOMAIN-REGEX`、`IP-CIDR(6)`、`SRC-IP-CIDR`、`DST-PORT` / `SRC-PORT`（含区间）、`NETWORK`、`PROCESS-NAME`、`PROCESS-PATH(-REGEX)`、`RULE-SET`。

- 其他类型（如 `GEOIP`）直接报错，不会跳过，避免分流结果被悄悄改变。
- `MATCH` → `route.final`，`MATCH` 之后的规则不再翻译（Mihomo 也走不到）。
- 目标 `REJECT` → `reject` 动作；`REJECT-DROP` → `reject` + `method: drop`；`PASS` → 跳过该规则。
- **解析时机**：Mihomo 遇到第一条不带 `no-resolve` 的 IP 类规则（IP-CIDR，或 behavior 为 ipcidr / classical 的规则源）时才解析域名。渲染器在同一位置插入一条 `resolve` 动作。差异：sing-box 的 `resolve` 失败会中止该连接（源码 `route.go` 中的 `fatalErr`），而 Mihomo 会跳过 IP 规则，落到 MATCH。
- 规则前面固定加：`sniff`、仅对 TUN 入站的 DNS 劫持（协议 dns 或 53 端口，对应 `dns-hijack any:53`）、哔哩哔哩 PCDN 拒绝，以及 `services.googleapis.cn` 改连 `services.googleapis.com`（取自覆写脚本 hosts）。

规则集：

- 规划里的每个被引用的规则源 id 对应一个 remote binary 规则集，下载地址为 `https://cdn.jsdmirror.com/gh/exusiai-team/MyClash@rules/singbox/<id>.srs`（id 经 `encodeURIComponent`，`!` 保留）。这些文件由规则会话构建。
- 规则集通过显式 `http_clients` + `route.default_http_client` 直连下载。1.14 起隐式默认客户端和 `download_detour` 已弃用。
- `update_interval` 取规则源的 `interval`。

## DNS、入站与其他

- **DNS 服务器**：
  - `dns-local`：系统 DNS，用于单标签名和 `private`；
  - `dns-direct`：阿里 DoH 223.5.5.5，用于 `cn`、`geolocation-cn`、节点域名和直连出站，也是 `route.default_domain_resolver`。1.15 不设置时会直接 FATAL；
  - `dns-douyin`：180.184.1.1；
  - `dns-remote`：Cloudflare DoH 1.1.1.1，经「默认代理」，作为 final；
  - `dns-fakeip`：198.18.0.0/15，2001:2::/48。
- **DNS 规则顺序**：PCDN 拒绝 → 单标签 / private → douyin → cn → fakeip_filter（拿真实地址）→ A/AAAA 走 FakeIP → geolocation-cn。sing-box 的内部解析（`resolve` 动作、出站解析域名）会跳过 FakeIP 规则（源码 `dns/router.go` 的 `allowFakeIP=false`），所以内部解析会按国内 / 境外规则拿到真实地址。引用的规则源在规划里不存在时，对应的 DNS 规则不输出。
- **入站**：
  - TUN：`auto_route` + `strict_route`。DNS 默认走 hijack 模式。不输出 `stack`（1.15 已弃用）；不输出 `auto_redirect`，因为它只能用于 Linux，在 Windows 上会 FATAL。
  - mixed：`::`:7890，与覆写脚本的 allow-lan 一致。
- **其他**：
  - `route.auto_detect_interface: true`；
  - `cache_file`：开启 `store_fakeip`，不使用已弃用的 `store_rdrc`；
  - clash_api：`127.0.0.1:9090`，zashboard 面板；
  - NTP：ntp.aliyun.com。

## 已知限制

- **规则集首发前不能用**：配置引用的 `singbox/<id>.srs` 由「发布规则快照」发布到 `rules` 分支（见 README「规则发布」）。首发前或回滚到旧格式快照后这些文件不存在，sing-box 启动时下载不到规则集会直接退出（本机实测 1.15.0-alpha.18：`FATAL start service: start router: initialize rule-set[0]: …`，已有缓存的除外）。
- 节点域名的私有 DNS（覆写脚本的 `proxy-server-nameserver-policy`）没有迁移，节点域名统一用 `dns-direct` 解析。
- 境外 DNS 只配一个（Cloudflare DoH）。国内 DNS 用阿里 DoH，替代 Mihomo 的两个 UDP 服务器。
- fallback / balance 只是近似实现，见上文「组」。`PASS` 选项会丢失。
- 证书指纹只比对叶子证书；Mihomo 的 `fingerprint` 在自签证书场景下效果相同。
- `resolve` 失败会中止连接，见上文「规则」。
- 只在 Windows amd64 上用官方二进制做了 check 和冷启动验证。TUN 没有实际启用（需要管理员权限并会修改系统路由），因此 TUN 只经过了 `check`。其他平台、图形客户端的导入能力、真实节点的连通性都未验证。

## 测试与证据

- `node --test test/singbox.test.mjs`：覆盖节点转换（各协议、拒收原因脱敏）、依赖剔除、规则解析与 `resolve` 插入、组渲染（exclude / fallback / balance / 内置策略），以及与真实 `createPlan` 联调的端到端生成。端到端会检查所有出站、规则集、DNS 引用的一致性，并确认输出不含内部元数据。
- `SING_BOX=<sing-box.exe> node --test test/singbox-kernel.test.mjs`（未设置环境变量时跳过）：
  - `sing-box check`：生成的完整配置（含 TUN、FakeIP、链式 detour、hysteria2 端口跳跃、REALITY 等）退出码为 0，输出中没有 deprecated；
  - 冷启动：去掉 TUN 和 TUN 专用的劫持规则，改用本机端口；用 `sing-box rule-set compile` 编译的本地规则集替身通过本机 HTTP 下载；启动后 clash API 能列出组和链式复制品；通过 mixed 入站访问本机 HTTP 服务时命中 `private_ip` → DIRECT 并拿到响应。
- 本机结果（2026-12-11）：官方 `sing-box-1.15.0-alpha.18-windows-amd64.zip`（SHA-256 `680fb9650f31edb2a445b2b59c8907ae7bf7983e6810dcb0d4e9e2264d065135`，`sing-box version` 显示 revision `d23e153a`）。两个测试文件全部通过。
