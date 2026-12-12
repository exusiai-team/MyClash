# Agent Note: 配置对齐最新预发布内核，规则改用新写法

Status: implemented

## Problem

用户要求生成的配置按两个内核最新预发布版的文档设置（Mihomo Prerelease-Alpha、sing-box 1.15.0-alpha 系列），规则也改用这些版本提供的新写法。对照前的输出有这些出入：

- Mihomo：TUN 写着 `endpoint-independent-nat: true`，而 mihomo v1.19.10 起这一项只声明、不读取；`fake-ip-filter` 用黑名单写法；零散的 `PROCESS-NAME`、`DOMAIN`、`DOMAIN-SUFFIX` 规则逐条写，正式版的 `DOMAIN` 规则区分大小写，大写的域名会落到「漏网之鱼」。
- Mihomo：本仓库 `rules` 分支的规则集没写 `proxy`。闭环测试的日志里，冷启动下载按路由规则走，规则集还没加载就落到 `MATCH` → 漏网之鱼 → 境外节点，去拉国内镜像 `cdn.jsdmirror.com`。
- sing-box：只剩拒绝选项的 AdBlock 组经 `block` 特殊出站拒绝（1.11.0 起文档列为弃用，改用规则动作）；`reject` 不写 `no_drop` 时，30 秒内超过 50 次就改成丢弃，与 Mihomo 的 REJECT 不同；22 个远程规则集各写一条；所有连接都嗅探，局域网里服务器先发数据的协议每次白等 300ms；snell、anytls 节点与 hysteria2 的 gecko 混淆没有映射，这些节点被剔除。

## Decision

只改写法，不改分流：每一项要么在改动前后的探针对比里命中结果相同，要么是下面写明的语义修正。用到的字段在正式版内核上也必须能解析，唯一的例外是 sing-box 的 `certificate_sha256`（见「客户端最低内核」）。2026-12-13 起这条兼容约束取消，见[只对照最新预发布内核](./2026-12-13-drop-stable-kernel-compat.md)。

### Mihomo（对照 Prerelease-Alpha `alpha-af0c8cd`，`src/renderers/mihomo/`）

- TUN 不写 `endpoint-independent-nat`（sing-tun 6649386 起各协议栈的 UDP 总是端点无关 NAT），保留 `stack: mips` 与 `congestion-controller: bbr3`（只对 mips 栈生效），不写 `dns-mode`（留空时 Windows、Linux 开了 auto-route 就按 hijack 处理）。
- `inlineRuleRuns`：规划里相邻、目标相同、不带参数的零散规则，两条以上就收成一个 `type: inline` 规则集，rules 里只留一条 `RULE-SET`。全是 `DOMAIN` / `DOMAIN-SUFFIX` 时用 domain 行为（`x`、`+.x`），否则用 classical 原样逐条写。名字是 `domain-<目标>` / `process-<目标>` / `rules-<目标>`，与已有规则集重名时加序号。当前规划生成 `process-直连`、`domain-直连`、`domain-AI`，rules 从 35 条变成 28 条。正则类规则（值可能带逗号）和 IP 类规则（涉及 `no-resolve`）never 收；只有一条的规则（`DOMAIN-SUFFIX,novelai.net`）不收。
- `buildDns` 返回 `{ dns, providers }`：`fake-ip-filter-mode: rule`（mihomo v1.19.19 起），`fake-ip-filter` 逐条写 `RULE-SET,private / fakeip_filter / cn,real-ip`，最后 `MATCH,fake-ip`。机场 `fake-ip-filter` 里跟节点域名有关的条目原样放进 domain 行为的 inline 规则集 `fakeip-filter-nodes`，按 `real-ip` 引用。fake-ip 规则 must 只引用 domain 行为的规则集：classical 会多打一条警告，ipcidr 直接报错（源码 `parseFakeIPRules`）。
- `withDirectMirror`：地址以 `RULES_BRANCH_BASE_URL` 开头的规则集（`sukka-reject`、`sukka-reject-classical`）写 `proxy: DIRECT`。bett-rules 的规则集在境外 CDN（`fastly.jsdelivr.net`），照旧按路由规则下载。
- `MATCH` 之后的 `NETWORK,UDP,REJECT` 保留：文档写明所选节点不支持 UDP 时匹配会继续往下走，这条挡的是 UDP 落到规则末尾后直连。

### sing-box（对照 1.15.0-alpha.18 写成，现在的目标见[只对照最新预发布内核](./2026-12-13-drop-stable-kernel-compat.md)，`src/renderers/singbox/`）

- 节点：`fingerprint` → `tls.certificate_sha256`（1.15.0-alpha.7 起，只比对叶子证书），同时有 `ca` / `ca-str` 的节点不收；新增 anytls、snell v4 / v5 / v6、hysteria2 的 gecko 混淆、包大小与 `bbr_profile`。
- DNS：`dns.optimistic: true` 加 `cache_file.store_dns`（1.14.0）；PCDN 的 DNS 动作是 `predefined` + `rcode: NXDOMAIN`。
- 规则集：更新间隔相同、id 不需要 URL 转义的远程规则集合成一条多 tag 条目（url 用 `{tag}`）；不写 `format`（按 `.srs` 扩展名推断）；PCDN 列表是内联规则集 `pcdn`，DNS 规则与路由规则共用。
- 规则：`mergeAdjacentRules` 合并相邻、动作相同、匹配项同组的规则（规则集不与其他字段合并，`ip_cidr` 不与域名合并，不跨 `resolve`）；REJECT → `reject` + `no_drop`；只剩拒绝选项的组按默认选项直接写规则动作，默认是 PASS 时不输出这条规则；`sniff` 跳过局域网与保留地址段（同 Mihomo 的 `skip-dst-address`）。
- 字段级的依据、没采用的新字段及原因都在 [docs/singbox.md](../../../../docs/singbox.md)。

### 客户端最低内核

已被[只对照最新预发布内核](./2026-12-13-drop-stable-kernel-compat.md)取代：不再给出最低内核，只支持 `config/engines.json` 的两个预发布版。当时核实的事实留作参考：正式版 1.14.x 读到 `certificate_sha256` 整份配置 FATAL（`unknown field "certificate_sha256"`）；Mihomo v1.19.30 的源码没有 mips 栈，报 `invalid tun stack`。

## 未决事项

以下事项等用户决定，当前代码保持原样（原第 1 条「sing-box 1.14.x 遇到 `fingerprint` 节点整份 FATAL」已由[只对照最新预发布内核](./2026-12-13-drop-stable-kernel-compat.md)结案：不兼容旧版本，不做 User-Agent 识别）：

- Mihomo `lan-allowed-ips`：现在 `allow-lan: true`、`bind-address: '*'`、开着 IPv6，不限来源地址；机器有公网 IPv6 又没开防火墙时，7890 端口对公网开放。候选是只放行私网段与回环（回环要含 `127.0.0.0/8` 与 `::1/128`），代价是局域网设备用公网 IPv6 地址连代理会被拒。
- Mihomo `keep-alive-idle`：只写了 `keep-alive-interval: 60`，idle 按 Go 默认 15 秒开始探测；候选是 300（与 sing-box 默认的 5 分钟一致）。耗电与 NAT 超时在本机测不了。

## Alternatives considered

- **sing-box 目标降到正式版 1.14.9** — 最强的理由：SFA / SFI / SFM 的正式版内核是 1.14.x，降级后带 `fingerprint` 节点的订阅在这些客户端上不会整份 FATAL。被否：1.14.9 不认 `certificate_sha256`，降级的唯一做法是拒收这些节点，节点直接丢失；用户要求按最新预发布版设置；其余新写法 1.14.9 都能解析（`check` 通过，36 个探针结果与 alpha.18 相同），降级换不来别的兼容性。这一版本钉曾经实施，后撤回到 1.15.0-alpha.18。
- **Mihomo 用 `fake-ip-disable-mapping`**（只有 alpha 有，#3496）— 最强的理由：它是 alpha 相对 v1.19.34 唯一新增的相关配置项，用上它才算把 alpha 的新功能用全。被否：`cn`、`private`、`fakeip_filter` 里的域名拿的是真实 IP，连接要靠这份映射还原出域名才能匹配域名规则；而 v1.19.34 对这个字段不报错、直接忽略，两个内核的行为会分叉。
- **Mihomo 保持逐条规则与 `fake-ip-filter` 黑名单** — 最强的理由：配置更小（同一份样本 YAML 17924 字节，新写法 18222 字节，多 298 字节），v1.19.19 以前的内核也能读。被否：用户要求用新写法；inline 规则集让正式版上大写域名也能命中；兼容下限已经由 `stack: mips` 定在 v1.19.31，规则模式不增加损失。
- **删掉 `MATCH` 之后的 `NETWORK,UDP,REJECT`** — 最强的理由：闭环测试里 UDP 1.1.1.1:53 命中 `MATCH` 走漏网之鱼并收到回包，这条看起来永远不会命中，sing-box 侧也没有对应规则。被否：见 Decision，它在节点不支持 UDP 时生效。
- **sing-box 嗅探只限 Mihomo 的端口**（80、8080-8880、443、8443）— 最强的理由：两个内核的嗅探范围一致。被否：非标准端口上用真实 IP 的 TLS 连接会拿不到域名，分流结果会变；跳过局域网已经去掉了白等的 300ms。
- **其他新写法**：Mihomo 的 `DOMAIN-WILDCARD`（`*` 跨越点号，规划里也没有通配规则）、`SUB-RULE`（拒绝 QUIC 的 AND 规则已经是一条，改写只多一个 sub-rules 块）、`respect-rules` / `prefer-h3`（每个 DNS 已写明走 DIRECT 还是默认代理；h3 走 UDP，经 TCP 节点不通）；sing-box 的同类项见 docs/singbox.md「未采用的新功能」。

## Consequences

- **收益**：
  - Mihomo：rules 35 条 → 28 条；正式版 v1.19.34 上 `FSEND.CN`、`API.Intercom.io` 两个大写域名由落到漏网之鱼变为命中正确的组；规则集冷启动直连下载，闭环测试副本里给本地快照的规则集加上 `proxy: DIRECT` 后，就绪时间从 20140ms 降到 4186ms。
  - sing-box（模拟订阅）：规则集条目 22 条 3697 字节 → 1 条 429 字节，`route.rules` 34 条 → 19 条，整份配置 10574 字节 → 10037 字节；AdBlock 用规则动作，不依赖弃用的特殊出站；REJECT 在高频时不会变成丢弃；连本机「服务器先发 banner」的 TCP 服务，15 次中位数从 301.9ms 降到 0.5ms；snell、anytls、gecko 节点可以使用。
  - 两个内核的 `-t` / `check` 都没有 warning、deprecated。
- **代价与已知上限**：
  - Mihomo YAML 多 298 字节；连接日志里的规则名变成 `RuleSet/process-直连`、`RuleSet/domain-直连`、`RuleSet/domain-AI`，按规则名排查要先看 inline 规则集的内容。
  - sing-box 正式版 1.14.x 加 `fingerprint` 节点 → 整份 FATAL（不再兼容，见[只对照最新预发布内核](./2026-12-13-drop-stable-kernel-compat.md)）。证书指纹只比对叶子证书，钉 CA 的节点在 sing-box 上握手失败（校验不会因此放宽）。hysteria2 默认模仿 Chrome 的 QUIC 握手，服务端用 Ed25519 证书时握手失败，渲染器不写 `disable_chrome_parrot`。
  - 只有源码依据、没有实测的：`no_drop` 只在 TUN 预匹配里起作用；mips 栈与 `bbr3` 是否生效。原因相同：TUN 没有实际启用（`-t` / `check` 不建 TUN，实际启用会和本机已在运行的代理客户端冲突）。
  - FlClash v0.9.6 预发布版换成 Concord 内核；据上游 AIsouler 的文档（转述，未实测），Concord 忽略 `stack`，`bbr3` 退回 CUBIC 并告警。
  - 以下情况须重访：sing-box 发布新的预发布版或 1.15 正式版（目标跟着最新版走，见[只对照最新预发布内核](./2026-12-13-drop-stable-kernel-compat.md)）；Mihomo alpha 增删 TUN、DNS、rule-providers 的字段；FlClash 正式版换 Concord 内核；Mihomo 正式版合入 alpha 的 `DOMAIN` 大小写修复（fc3bd70）后，inline 规则集的收益只剩条数。
- 版本怎么钉、怎么校验，见 [Mihomo 版本钉](../process/2026-12-12-mihomo-version-pin.md)；规划与渲染的分工见 [单策略原生配置](../architecture/2026-12-11-native-engine.md)。

## Verification

- `npm test`（不设内核环境变量）：138 项，132 通过，6 跳过（都需要内核），0 失败。`MIHOMO=<v1.19.34> SING_BOX=<1.15.0-alpha.18> npm test`：138 项全部通过，0 跳过。
- `MIHOMO=<alpha-af0c8cd> node --test test/mihomo-kernel.test.mjs`：3/3；换成 v1.19.34 也是 3/3。这个测试检查：没有已弃用或不起作用的写法、没有可合并的相邻规则、引用的规则集都存在、fake-ip 规则只引用 domain 行为的规则集，设了 `MIHOMO` 时 `-t` 通过且日志没有 warning / error / deprecated。
- `SING_BOX=<1.15.0-alpha.18> node --test test/singbox.test.mjs test/singbox-kernel.test.mjs`：16 项全部通过，0 跳过。
- `MIHOMO=<v1.19.34> MIHOMO_ALPHA=<alpha-af0c8cd> SING_BOX=<1.15.0-alpha.18> npm run verify:config`：三项通过，exit 0。
- `test/baseline.test.mjs` 的 `expandNewSyntax` 按文档的等价关系把 inline 规则集展开回单条规则、把规则模式换回黑名单，再与旧脚本基线逐项比较；它不调用渲染器的合并逻辑。
- 改动前后的规则对比（真实内核、模拟订阅）：
  - sing-box alpha.18：27 个 TCP 探针、3 个 UDP 443 探针、6 个 DNS 查询，读 debug 日志里每个连接最终命中的动作。只有 AdBlock 两个由 `route(AdBlock)` 变成 `reject`（客户端都是连接被重置），PCDN 的 DNS 由 REFUSED 变成 NXDOMAIN，其余相同；1.14.9 跑改动后的配置，36 个结果与 alpha.18 相同。
  - Mihomo alpha：17 个域名经 CONNECT 走到的目标组、8 个 DNS 名字的 fake-ip / 真实 IP 判定、进程规则全部相同；v1.19.34 上 15/17 相同，不同的 2 个就是上面的大写域名。
- 闭环测试台基线（真实订阅，规则写法改动之前的配置）：mihomo alpha-af0c8cd 与 sing-box 1.15.0-alpha.18 各 28/28 条探测符合预期，11 个测速组在两个内核里都有可用成员，DNS 9/9；对照的 v1.19.34、1.14.9 也是 28/28。
- 最终闭环（真实订阅，最终代码，37 个节点）：
  - 规则快照按版本钉（mihomo v1.19.34、sing-box 1.15.0-alpha.18）重建，`verify-rules` 通过（22 个 provider、24 个文件）。
  - mihomo alpha-af0c8cd、v1.19.34 与 sing-box 1.15.0-alpha.18、1.14.9 四个内核都是 28/28 条探测符合预期、11/11 个测速组有可用成员、DNS 9/9。这份订阅没有带 `fingerprint` 的节点，1.14.9 跑的是同一份配置。
  - sing-box 的 22 个远程规则集经一条多 tag 条目全部从本地快照取到，约 0.6 秒就绪，运行日志 0 条 WARN。mihomo 的两个本仓库规则集冷启动经 DIRECT 下载（日志 `using DIRECT`）；bett-rules 的 20 个规则集按路由规则经「漏网之鱼」下载，就绪 8.5～10.6 秒。
  - 两个 Mihomo 内核冷启动时，每个 bett-rules 规则集各有一条 `read bundle file error` 警告：内核先找工作目录下的 `BundleMRS.7z`，找不到才下载。两版输出相同；查找由规则集的 `path-in-bundle` 触发：去掉该字段即可消除警告，但 Bettbox 要靠它定位内置规则包，所以保留。
  - 个别节点失败与配置无关。3 个节点的域名 NXDOMAIN，四个内核相同。1 个 hysteria2 节点在 sing-box 上一直超时，在 mihomo 上时好时坏（一次 6/6 但要 1.6～7.2 秒，另一次 0/2）。它与一个正常的 hysteria2 节点字段结构相同，域名只解析到 IPv4。测试副本设 `disable_chrome_parrot: true` 后，alpha.18 与 1.14.9 仍各 0/6，所以不是 Chrome 握手模仿造成的，原因未查明。
