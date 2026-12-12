# Agent Note: 代理端口只接受局域网来源，TCP 保活空闲 300 秒

Status: implemented

## Problem

[配置对齐最新预发布内核](./2026-12-12-prerelease-kernel-config.md)的未决事项里留着两条，用户在 2026-12-13 按建议拍板：

- **代理端口不限来源**：Mihomo 写 `allow-lan: true`、`bind-address: '*'`、`ipv6: true`，不写 `lan-allowed-ips` 时内核默认放行 `0.0.0.0/0`、`::/0`（alpha-af0c8cd 的 `config/config.go` 第 490 行）。sing-box 的 mixed 入站监听 `::`:7890，也不限来源。机器有公网 IPv6 又没开防火墙时，7890 对整个互联网开放，别人可以拿它当免费代理。本机 WLAN 就有运营商下发的公网 IPv6。
- **TCP 保活**：Mihomo 只写了 `keep-alive-interval: 60`，idle 是 0；Go 的 `net.KeepAliveConfig` 里 `Idle` 为 0 时用默认的 15 秒（mihomo `component/keepalive/tcp_keepalive_go123.go` 原样传进去），空闲连接 15 秒就开始探测。sing-box 默认空闲 5 分钟才探测。

## Decision

- **来源白名单**：`src/policies/lan.js` 的 `LAN_SOURCE_CIDRS` 是两个渲染器共用的来源白名单：`127.0.0.0/8`、`10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`、`169.254.0.0/16`、`::1/128`、`fc00::/7`、`fe80::/10`。回环 must 在里面：Mihomo 核对来源时不给回环开例外（`adapter/inbound/ipfilter.go` 只看名单），名单里没有回环，本机应用也连不上。
- **Mihomo**：输出 `lan-allowed-ips: LAN_SOURCE_CIDRS`。`allow-lan` 与 `bind-address: '*'` 不变，局域网设备照常共用代理。
- **sing-box**：`route.rules` 第一条是 logical and 规则：`inbound: [mixed-in]` 且 `source_ip_cidr` 不在白名单里（`invert: true`）时 `reject`（带 `no_drop`，与其他拒绝规则一致；对非 TUN 连接只是关闭，这个字段不起作用）。这条排在 sniff 之前，只管 mixed 入站，TUN 入站不受影响。
- **TCP 保活**：Mihomo 加 `keep-alive-idle: 300`，`keep-alive-interval: 60` 不变，与 sing-box 默认的 5 分钟一致。sing-box 不用改。

## Alternatives considered

- **维持现状，不限来源** — 最强的理由：多数 Windows 机器的防火墙默认挡入站，局域网设备用公网 IPv6 连代理也能用。被否：配置也给路由器、Linux 主机、手机热点用，这些设备不一定有防火墙；本机实测公网 IPv6 来源在改动前能直接用代理（见 Verification）。
- **只监听 127.0.0.1** — 最强的理由：彻底不对外，不用维护地址段。被否：局域网设备（电视、手机）共用这台机器的代理是 `allow-lan` 本来的用途。
- **要求用户名密码（Mihomo `authentication` + `skip-auth-prefixes`，sing-box mixed `users`）** — 最强的理由：在外面也能安全连回来。被否：密码要写进订阅配置，配置会经 CDN 缓存、导入多个客户端；局域网设备也得逐个填密码。
- **sing-box 用 `source_ip_is_private`** — 最强的理由：一个字段，不用列地址段。被否：它的「私网」判定与 Mihomo 的地址段不一定相同；两边用同一份 `LAN_SOURCE_CIDRS`，行为一致、一处维护。
- **白名单加上 `100.64.0.0/10`** — 最强的理由：Tailscale 的地址在这一段，经 Tailscale 连回家用代理会被拒。被否：这是运营商级 NAT 的地址段，同一运营商的其他用户也在里面。
- **保活维持 Go 默认的 15 秒** — 最强的理由：断线发现得早。被否：手机上空闲连接每 15 秒就开始探测，耗电；两个内核行为也不一致。

## Consequences

- **收益**：代理端口不再对公网开放，两个内核同一份白名单；空闲连接的保活探测从 15 秒后开始推迟到 300 秒后，与 sing-box 一致。
- **代价与已知上限**：
  - 局域网设备如果用这台机器的公网 IPv6 地址连代理，会被拒（Mihomo 直接重置连接，sing-box 的 HTTP 代理回 502）；Tailscale 等 100.64.0.0/10 来源也会被拒。
  - 运营商 NAT 回收空闲连接如果比 5 分钟还快，空闲连接可能在第一次探测前被断开。耗电与 NAT 超时在本机测不了，300 秒只有「与 sing-box 默认一致」的依据。
  - 白名单只写在生成的配置里，用户在客户端里改了监听或 `allow-lan` 时不受这份名单约束。

## Verification

- 运行时核对（`alpha-af0c8cd` 与 sing-box 1.15.0-beta.1，最小配置只取渲染器生成的监听设置与第一条规则，只放行到本机测试目标的请求）：
  - 改动前：127.0.0.1、::1、192.168.5.x、本机 WLAN 的公网 IPv6、198.18.0.1 五个来源都能经代理拿到 200。
  - 改动后：前三个仍是 200；公网 IPv6 与 198.18.0.1 在 Mihomo 上连接被重置（ECONNRESET），在 sing-box 上回 502，日志 `inbound/mixed[mixed-in]: process connection from …: rejected`。
- 回环必须在名单里：Mihomo 的 `lan-allowed-ips` 只写 `192.168.0.0/16` 时，127.0.0.1 与 ::1 的连接都被重置，192.168.5.x 仍是 200。
- `MIHOMO=<v1.19.34> MIHOMO_ALPHA=<alpha-af0c8cd> SING_BOX=<1.15.0-beta.1> npm run check`：140 项全部通过，`wrangler deploy --dry-run` 成功；`npm run verify:config` 两项通过，`mihomo -t` 与 `sing-box check` 都没有 warning。
- `test/baseline.test.mjs` 把这两项写进「基线之后有意的改动」并断言基线里原本没有；`test/singbox.test.mjs` 断言第一条路由规则的完整内容。
