# sing-box 原生配置

`src/renderers/singbox/index.js` 默认导出同步函数 `generateSingbox(config)`，返回 `{ config, skipped }`：

- `config` 是 sing-box 原生 JSON 对象，不是 Mihomo 配置的改写。
- `skipped` 是因为 sing-box 无法表达而剔除的节点数。

输入与覆写脚本 `main` 相同：合并后的订阅，可以带 Worker 挂的 `_bestip`、`myclash-ipv6-entry`、`myclash-ai-chain` 和 `myclash-ai-chain-groups`。

目标内核为 **sing-box 1.15.0-beta.1**（见 `config/engines.json`），不兼顾更早的内核。字段已对照官方文档（`docs/configuration`、`docs/migration.md`、`docs/deprecated.md`）与源码核对，`sing-box check` 无 deprecated、无 WARN。beta.1 相对 alpha.18 的 changelog 只有 IKEv2 端点与 DNS 服务器、MASQUE 客户端的新选项；两个 tag 的源码对比，`option/` 里的配置字段只有 `masque.go` 改动与新增的 `ikev2.go`，`route/` 没有改动，这份配置用不到这些；1.15 新列的弃用项（TUN `stack`、规则动作里数字形式的 `fallback_delay`）配置里都没有。

**更早的内核**不在支持范围内，也不再测试。已知正式版 1.14.x 读到 `tls.certificate_sha256`（订阅里有带 `fingerprint` 的节点时输出）整份 FATAL（`unknown field "certificate_sha256"`）。下文各字段后括号里的版本号只说明字段从哪一版开始有。

## 流程

1. **兼容性过滤**（`filterCompatible`，在公共规划之前执行）：逐个节点试转换。转换不了的节点不收；`dialer-proxy` 指向被剔除节点的节点也不收，多层依赖会一直剔到没有新的剔除项为止。前置节点没了时不会改成直连，以免暴露落地节点。全部剔光时抛错，错误信息只列出原因和计数，不含服务器、密码、UUID。
2. **公共规划**：`createPlan`（`src/core/planner.js`）负责分组、链式复制品、有序规则和规则源。渲染器不自行决定分组，也不调用 Mihomo 渲染器。
3. **渲染**（`renderPlan`）：节点 → 出站，组 → `selector` / `urltest`，规则 → `route.rules`，规则源 → `route.rule_set`。DNS、入站和缓存使用 sing-box 自己的写法。

## 节点转换（`outbound.js`）

支持 `ss`、`vmess`、`vless`、`trojan`、`anytls`、`snell`（v4 / v5 / v6）、`hysteria2`（`hy2`）、`tuic`（v5）、`http`、`socks5`，以及规划产生的 `direct`。

| Mihomo | sing-box |
| --- | --- |
| `udp` 未开 | `network: "tcp"`（Mihomo 默认不转发 UDP） |
| `dialer-proxy` | `detour`（可指向组，如「AI链式代理」） |
| `ip-version` | `domain_resolver: { server: "dns-direct", strategy }` |
| `tfo` / `mptcp` / `interface-name` / `routing-mark` | `tcp_fast_open` / `tcp_multi_path` / `bind_interface` / `routing_mark` |
| `servername` / `sni`、`skip-cert-verify`、`alpn` | `tls.server_name`、`tls.insecure`、`tls.alpn`；vmess / vless 的 ws（含 httpupgrade）没写 `servername` 时取 Host 头，ALPN 固定 `http/1.1`，trojan 的 ws 没写 `alpn` 时才用 `http/1.1`；tuic 没写时用 `h3`（都同 Mihomo） |
| `fingerprint`（十六进制整张证书 SHA-256） | `tls.certificate_sha256`（1.15.0-alpha.7 起，base64，只比对叶子证书）；同时有 `ca` / `ca-str` 时不收（sing-box 不许两者并存，启动报错） |
| `client-fingerprint` | `tls.utls`；有 REALITY 而没写时按 `chrome`（sing-box 的 REALITY 依赖 uTLS）；hysteria2 / tuic 走 QUIC，不输出 uTLS 与 REALITY |
| `reality-opts`、`ech-opts` | `tls.reality`、`tls.ech`（ECH 配置包成 PEM） |
| `ws-opts`（含 `v2ray-http-upgrade`）、`h2-opts`、`grpc-opts` | `transport` 的 `ws` / `httpupgrade` / `http` / `grpc` |
| `smux` | `multiplex` |
| ss `plugin: obfs` / `v2ray-plugin` | `obfs-local` / `v2ray-plugin`，Mihomo 的默认 host `bing.com` 和默认 mux 写明 |
| hysteria2 `ports`、`hop-interval`、`up`/`down` | `server_ports`、`hop_interval`(`_max`)、`up_mbps`/`down_mbps`（`up` / `down` 为 0 当没写） |
| hysteria2 `obfs: gecko`、`obfs-min/max-packet-size`、`bbr-profile` | `obfs.type: gecko`、`obfs.min/max_packet_size`、`bbr_profile`（均 1.14.0 起） |
| tuic `ip`、`heartbeat-interval`、`reduce-rtt` | `server`（原 server 作 SNI）、`heartbeat`、`zero_rtt_handshake` |
| anytls `idle-session-*`（秒）、`min-idle-session`、`client-metadata` | `idle_session_*`（时长）、`min_idle_session`、`client_metadata`；`tfo` 丢掉（sing-box 的 anytls 拒绝 `tcp_fast_open`，启动报错） |
| snell `version` 4 / 5、`obfs-opts`（http / tls） | `version: 4`（v5 的线上协议同 v4）、`obfs_mode` / `obfs_host`（默认 `bing.com` 写明） |
| snell `version` 6、`mode`、`userkey`、`reuse` | `version: 6`、`mode`、`userkey`、`reuse` |
| http 节点 | 不写 `version`：1.15 起默认 HTTP/2（TLS 的 ALPN 协商不到 h2 就回落 HTTP/1.1；明文或带 `Host` 头时用 HTTP/1.1），Mihomo 只用 HTTP/1.1 |

**不收**（`skipped` 计数）：

- 其他协议：ssr、hysteria v1、wireguard 等；snell v1–v3（含没写 `version` 的，Mihomo 按 v1）、snell v6 带 `obfs-opts`、snell 的 shadow-tls / restls / jls 插件；
- anytls 没开 `udp`（sing-box 的 anytls 总会经 UoT 转发 UDP，表达不了只走 TCP）；
- vmess/vless 的 `network: http`（HTTP/1.1 头部伪装，与 sing-box 的 HTTP 传输不同）、`xhttp`；
- 不带 TLS 的 h2；
- vless 的非 vision flow、非 `none` 的 `encryption`；
- trojan 的 `ss-opts`；tuic v4 `token`；带 TLS 的 socks5；
- ss 的其他插件（shadow-tls、restls 等）和 sing-box 不支持的加密方式；
- 无效端口或指纹；
- 会让内核拒收整份配置的参数：REALITY 公钥或 short-id 格式不对、ss 2022 密钥不是标准 base64 或长度不符、tuic 的 uuid 无法解析、hysteria2 混淆没有密码、传输 `path` 含非法的百分号转义、`ca` 本地路径、无效的 `ca-str` 或 ECH 配置、ECH 与 REALITY 并存。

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
- **只剩拒绝的选择组**（渲染后成员只有 `REJECT`，如 AdBlock）在面板上换不了选项。指向它的规则直接写成组默认选项（`defaultSelected`，没有时取第一个成员）对应的动作：`REJECT` → `reject` + `no_drop`，`REJECT-DROP` → `reject` + `method: drop`，`PASS` → 不输出该规则（与 Mihomo 选 PASS 时一致；原来经 `block` 出站会一律拒绝）。用的是 1.11.0 起替代 `block` 特殊出站的规则动作（`docs/deprecated.md`「Legacy special outbounds」）。组本身照常输出，面板上仍能看到。

组的 `timeout`、`maxFailedTimes`、`expectedStatus`、`icon`、`hidden` 在 sing-box 中没有对应字段，不输出。

## 规则（`rules.js`）

支持以下规则，并支持 `AND` / `OR` / `NOT` 嵌套（`NOT` → `invert`）：

`DOMAIN`、`DOMAIN-SUFFIX`、`DOMAIN-KEYWORD`、`DOMAIN-REGEX`、`IP-CIDR(6)`、`SRC-IP-CIDR`、`DST-PORT` / `SRC-PORT`（含区间）、`NETWORK`、`PROCESS-NAME`、`PROCESS-PATH(-REGEX)`、`RULE-SET`。

- 其他类型（如 `GEOIP`）直接报错，不会跳过，避免分流结果被悄悄改变。
- `MATCH` → `route.final`，`MATCH` 之后的规则不再翻译（Mihomo 也走不到）。
- 目标 `REJECT` → `reject` + `no_drop: true`；`REJECT-DROP` → `reject` + `method: drop`；`PASS` → 跳过该规则。不写 `no_drop` 时，内核在 30 秒内触发超过 50 次后会把 `reject` 临时改成丢弃（源码 `route/rule/rule_action.go` 的 `RuleActionReject.Error`）；TUN 预匹配里 UDP 会因此收不到 ICMP 不可达（`route/route.go` 的 `PreMatch`）。Mihomo 的 REJECT 没有这种降级，写 `no_drop` 让「拒绝」和「丢弃」两种目标保持区分。
- **相邻规则合并**（`mergeAdjacentRules`）：相邻、动作相同、匹配项同组的规则合成一条，列表取并集。同一字段的列表是「或」；`domain` / `domain_suffix` / `domain_keyword` / `domain_regex` 同属目标地址组，`port` / `port_range` 同属目标端口组，组内任一项命中即可（源码 `route/rule/rule_default.go`、`rule_abstract.go`）；`rule_set` 列表任一规则集命中即可。按顺序首个命中生效，所以 A → X 紧接 B → X 与「A 或 B → X」结果相同。不合并的情况：`rule_set` 与其他字段（1.14.0 起，规则集不是单条无 `invert` 的默认规则时与其他字段是「且」，changelog 1.14.0 第 14 条）、`ip_cidr` 与域名（alpha.18 里 `ip_cidr` 单列）、带 `invert` 或逻辑规则、中间隔着 `resolve` 等其他规则。当前规划译出的 34 条（含 `resolve`）合成 19 条，例如进程直连 4 条 → 1 条，`private` + `private_ip`、AdBlock 两个规则集、国内直连 7 个规则集各合成一条。
- **解析时机**：Mihomo 遇到第一条不带 `no-resolve` 的 IP 类规则（IP-CIDR，或 behavior 为 ipcidr / classical 的规则源）时才解析域名。渲染器在同一位置插入一条 `resolve` 动作。差异：sing-box 的 `resolve` 失败会中止该连接（源码 `route.go` 中的 `fatalErr`），而 Mihomo 会跳过 IP 规则，落到 MATCH。
- 规则前面固定加：
  - `sniff`，但目标在局域网与保留地址段时不嗅探（`ip_cidr` + `invert`，地址段同 Mihomo sniffer 的 `skip-dst-address`，fake-ip 段照常嗅探）。sing-box 对 TCP 嗅探要等客户端先发数据，服务器先说话的协议会白等 `timeout`（默认 300ms）；内核只对 SMTP / IMAP / POP3 端口免检（`common/sniff/sniff.go` 的 `Skip`）。这些目标都落到 `private_ip` → DIRECT，分流不变；
  - 仅对 TUN 入站的 DNS 劫持（协议 dns 或 53 端口，对应 `dns-hijack any:53`）。两条不合成 `logical` `or`：语义相同，JSON 反而多 20 字节；
  - 哔哩哔哩 PCDN 拒绝（引用内联规则集 `pcdn`），以及 `services.googleapis.cn` 改连 `services.googleapis.com`（取自覆写脚本 hosts）。

规则集：

- **内联规则集**（1.10.0）：PCDN 域名列表写成一个 `type: inline` 的规则集 `pcdn`，DNS 规则与路由规则共用，列表只出现一次（比两处各写一遍小 17 字节）。规则源 id 若与它重名会报错。
- 规划里的每个被引用的规则源 id 对应一个 remote binary 规则集，下载地址为 `https://cdn.jsdmirror.com/gh/exusiai-team/MyClash@rules/singbox/<id>.srs`（id 经 `encodeURIComponent`，`!` 保留）。这些文件由规则会话构建。
- 规则集通过显式 `http_clients` + `route.default_http_client` 直连下载。1.14 起隐式默认客户端和 `download_detour` 已弃用。
- `update_interval` 取规则源的 `interval`。
- 不写 `format`：地址以 `.srs` 结尾时内核按扩展名取 binary（文档 rule-set「Optional when path or url uses json or srs as extension」，源码 `option/rule_set.go` 的 `ruleSetDefaultFormat`）。
- **多 tag 合并**（1.14.0）：更新间隔相同、id 原样放进地址就等于上面地址的规则源合成一条，`tag` 写成列表，`url` 用 `…/singbox/{tag}.srs`。源码 `route/rule/rule_set_remote.go` 对 `{tag}` 原样替换、不转义，所以需要转义的 id 仍单独一条（`ruleSetEntries`）。
- **.srs 版本**：规则会话用 `scripts/rules/constants.mjs` 钉的 sing-box（当前 1.15.0-beta.1）的 `sing-box rule-set compile` 编译（源文件 `version: 3`）。规则里没有 3 版起的字段时，编译会降到二进制 **版本 2**（源码 `cmd/sing-box/cmd_rule_set_compile.go` 的 `downgradeRuleSetVersion`）。本机用 1.15.0-alpha.18 编译 `version: 3` 与 `version: 5` 的纯域名 / IP 源文件，文件头都是 `SRS\x02`；1.15.0-beta.1 构建的快照（`cn`、`google_ip`、`sukka-reject`）文件头同样是 `SRS\x02`。版本 2 从 sing-box 1.10.0 起可读（`docs/configuration/rule-set/source-format.md`）。

## DNS、入站与其他

- **DNS 服务器**：
  - `dns-local`：系统 DNS，用于单标签名和 `private`；
  - `dns-direct`：阿里 DoH 223.5.5.5，用于 `cn`、`geolocation-cn`、节点域名和直连出站，也是 `route.default_domain_resolver`。1.15 不设置时会直接 FATAL；
  - `dns-douyin`：180.184.1.1；
  - `dns-remote`：Cloudflare DoH 1.1.1.1，经「默认代理」，作为 final；
  - `dns-fakeip`：198.18.0.0/15，2001:2::/48。
- **DNS 规则顺序**：PCDN（`predefined` 回 NXDOMAIN）→ 单标签 / private → douyin → cn → fakeip_filter（拿真实地址）→ A/AAAA 走 FakeIP → geolocation-cn。sing-box 的内部解析（`resolve` 动作、出站解析域名）会跳过 FakeIP 规则（源码 `dns/router.go` 的 `allowFakeIP=false`），所以内部解析会按国内 / 境外规则拿到真实地址。引用的规则源在规划里不存在时，对应的 DNS 规则不输出。
- **PCDN 的 DNS 动作**：`predefined` + `rcode: NXDOMAIN`（1.12.0），原来是 `reject`（回 REFUSED）。REFUSED 的意思是「这台服务器不肯答」，NXDOMAIN 是「没有这个域名」，更接近覆写脚本 hosts 把它们指向 0.0.0.0 的意图。没有写成 0.0.0.0：`predefined` 不分查询类型，A 记录会原样回给 AAAA 等查询。
- **DNS 缓存**：`dns.optimistic: true`（1.14.0）：缓存过期后先回旧结果，同时在后台刷新，最长回旧 3 天（默认值）。配合 `cache_file.store_dns`，重启后缓存还在。FakeIP 的回应不进缓存（源码 `dns/router.go` 遇到 FakeIP 服务器时设 `DisableCache`），因此不会回出过期的假 IP。
- **入站**：
  - TUN：`auto_route` + `strict_route`。DNS 默认走 hijack 模式（1.14 起在 Windows 上设置网卡 DNS，并配合 `strict_route` 用 WFP 拦截其他网卡的 53 端口）。不输出 `stack`：1.15 起用 sing-tun 自带的协议栈，`stack` 已弃用。不输出 `auto_redirect` 与 `multi_queue`：两者都只能用于 Linux，在 Windows 上会 FATAL（`multi_queue` 见源码 `protocol/tun/inbound.go`）。
  - mixed：`::`:7890，与 Mihomo 的 `allow-lan` 一致。路由第一条规则拒绝回环、私网、链路本地以外的来源（同 Mihomo 的 `lan-allowed-ips`，地址段在 `src/policies/lan.js`），机器有公网 IPv6 时 7890 不会对公网开放。
- **其他**：
  - `route.auto_detect_interface: true`；
  - `cache_file`：开启 `store_fakeip` 与 `store_dns`（1.14.0，替代已弃用的 `store_rdrc`）；写缓冲 `buffer_size` / `flush_interval`（1.15）用默认值；
  - clash_api：`127.0.0.1:9090`，zashboard 面板；
  - NTP：ntp.aliyun.com。

## 已知限制

- **规则集首发前不能用**：配置引用的 `singbox/<id>.srs` 由「发布规则快照」发布到 `rules` 分支（见 README「规则发布」）。首发前或回滚到旧格式快照后这些文件不存在，sing-box 启动时下载不到规则集会直接退出（本机实测 1.15.0-alpha.18：`FATAL start service: start router: initialize rule-set[0]: …`，已有缓存的除外）。
- 节点域名的私有 DNS（覆写脚本的 `proxy-server-nameserver-policy`）没有迁移，节点域名统一用 `dns-direct` 解析。
- 境外 DNS 只配一个（Cloudflare DoH）。国内 DNS 用阿里 DoH，替代 Mihomo 的两个 UDP 服务器。
- fallback / balance 只是近似实现，见上文「组」。`PASS` 不能作为可切换的选项；只剩拒绝的组按默认选项固定成动作，运行时不能改。
- 证书指纹只比对叶子证书。Mihomo 的 `fingerprint` 对上中间证书或根证书也认（`component/ca/fingerprint.go`）。自签证书的场景下两者效果相同；钉 CA 的节点在 sing-box 上会握手失败，校验不会因此放宽。
- hysteria2：1.14 起默认模仿 Chrome 的 QUIC 握手，服务端用 Ed25519 证书时会握手失败。Mihomo 没有这个行为。渲染器不写 `disable_chrome_parrot`。
- 未采用的新功能：
  - `$schema`：订阅配置每次更新都会被覆盖，没人手改；
  - TLS `engine` / `spoof`：要平台支持或管理员权限；
  - DNS `neighbor_domain`：只支持 Linux / macOS；
  - `domain_label_count`：changelog 提到了，但 1.15.0-alpha.18 与 1.15.0-beta.1 的 Go 源码里都没有这个字段；
  - 零散域名规则改成内联规则集再并进相邻的 `rule_set` 规则：匹配结果相同，但当前规划下 JSON 多 46 字节（两条域名规则 244 字节 → 两个内联规则集加引用 290 字节）；
  - 远程规则集内联：渲染器同步执行、手里没有规则内容，规则源每天更新；
  - `initial_path`（1.14.0）：订阅配置无法附带客户端本地文件；
  - `resolve` 的 `timeout`、`disable_optimistic_cache`（1.14.0）：解析结果只用来匹配 IP 规则，用 DNS 的默认值即可；
  - DNS `evaluate` / `match_response` / `race`（1.14.0）：会改变 DNS 结果（按回应的 IP 再选服务器），超出「只改写法」的范围；
  - `dns_server_address` / `dns_search_domain`（1.15.0-alpha.8）、`source_mac_address` 等新匹配项：规划里没有对应的规则；
  - 嗅探只限 Mihomo 的端口（80、8080-8880、443、8443）：非标准端口上用真实 IP 的 TLS 连接会拿不到域名，改变现有 sing-box 配置的分流结果。
- `resolve` 失败会中止连接，见上文「规则」。
- 只在 Windows amd64 上用官方二进制做了 check 和冷启动验证。TUN 没有实际启用（需要管理员权限并会修改系统路由），因此 TUN 只经过了 `check`。其他平台、图形客户端的导入能力、真实节点的连通性都未验证。

## 测试与证据

- `node --test test/singbox.test.mjs`：覆盖节点转换（各协议、拒收原因脱敏）、依赖剔除、规则解析与 `resolve` 插入、相邻规则合并（含不合并的情况）、组渲染（exclude / fallback / balance / 内置策略 / 只剩拒绝的组），以及与真实 `createPlan` 联调的端到端生成。端到端会检查所有出站、规则集、DNS 引用的一致性，并确认输出不含内部元数据。
- `SING_BOX=<sing-box.exe> node --test test/singbox-kernel.test.mjs`（未设置环境变量时跳过）：
  - `sing-box check`：生成的完整配置退出码为 0，输出中没有 deprecated，也没有 WARN。配置包含 TUN、FakeIP、链式 detour、hysteria2 端口跳跃与 gecko、REALITY、证书指纹、anytls、snell v4 / v6、HTTPS 代理和多 tag 规则集；
  - 冷启动：去掉 TUN 和 TUN 专用的劫持规则，改用本机端口；用 `sing-box rule-set compile` 编译的本地规则集替身通过本机 HTTP 下载，多 tag 条目保留 `{tag}`，并检查每个规则集都按自己的 tag 请求过；启动后 clash API 能列出组和链式复制品；通过 mixed 入站访问本机 HTTP 服务时命中合并后的 `private` / `private_ip` → DIRECT、不嗅探，并拿到响应；访问 PCDN 域名命中内联规则集 `pcdn` 被拒；本机 UDP 入站上 PCDN 查询回 NXDOMAIN，普通域名的 A 查询拿到 198.18.0.0/15 的 FakeIP。
- 本机结果（2026-12-12）：
  - 官方 `sing-box-1.15.0-beta.1-windows-amd64.zip`（SHA-256 `9a851c98a1e85f3bd19248c2a1f080c423632d0a92c1860d45117164aec3232f`，与 GitHub 发布页的 digest 一致，revision `f2f39e66`，2026-12-13）：`singbox.test.mjs`、`singbox-kernel.test.mjs` 与 `mihomo-kernel.test.mjs` 共 21 项全部通过（含版本核对），没有跳过。
  - 官方 `sing-box-1.15.0-alpha.18-windows-amd64.zip`（SHA-256 `680fb9650f31edb2a445b2b59c8907ae7bf7983e6810dcb0d4e9e2264d065135`，revision `d23e153a`，2026-12-12）：两个测试文件 16 项全部通过，没有跳过。
  - 正式版 1.14.9（revision `45705f2f`）：两项内核测试都失败，原因只有 `unknown field "certificate_sha256"`；这是不支持更早内核的直接原因之一。
  - 规则写法改动前后的探针对比：同一份模拟订阅分别按改动前、改动后渲染，去掉 TUN，规则集用规则会话编译的真实 `.srs`，经 mixed 入站发 27 个 TCP 探针（域名与 IP）、3 个 UDP 443 探针，经本机 UDP 入站发 6 个 DNS 查询，读 debug 日志里每个连接最终命中的动作。alpha.18 上 36 个探针中，路由结果只有 AdBlock 两个由 `route(AdBlock)` 变成 `reject`（客户端都是连接被重置），DNS 只有 PCDN 由 REFUSED 变成 NXDOMAIN，其余相同；局域网目标不再出现 `sniff`。
  - 嗅探的等待：经 mixed 入站连本机一个「服务器先发 banner」的 TCP 服务，各 15 次取中位数：不嗅探 0.4ms，全部嗅探 301.9ms，跳过局域网 0.5ms。
  - PCDN 的 DNS：连续 60 次查询，`reject` 与 `reject` + `no_drop` 都是 60 次 REFUSED（客户端查询不计入 50 次降级，只有内部解析计入，`dns/router.go` 的 `lookupWithRulesType`），`predefined` 是 60 次 NXDOMAIN。mixed 入站上连续 60 次被 `reject` 的连接，有无 `no_drop` 都是立即关闭（非 TUN 连接只关闭，文档 rule_action「For non-tun connections … will just be closed」）；`no_drop` 只影响 TUN 预匹配，TUN 没有实际启用，这一点只有源码依据。
