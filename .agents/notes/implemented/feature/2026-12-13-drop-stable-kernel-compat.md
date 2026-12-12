# Agent Note: 配置只对照最新预发布内核，不再兼容旧版本

Status: implemented

## Problem

用户要求（2026-12-13）直接按最新预发布版的新特性写配置，不需要兼容旧版本。此前的[配置对齐最新预发布内核](./2026-12-12-prerelease-kernel-config.md)带着一条兼容约束：用到的字段在正式版内核上也必须能解析（唯一例外是 sing-box 的 `certificate_sha256`）。这条约束带来这些负担：

- `verify:config` 要多跑一次正式版 v1.19.34 的 `mihomo -t`。
- README 与 docs/singbox.md 写着客户端最低内核（Mihomo v1.19.31，sing-box 1.14.0）。
- 「sing-box 1.14.x 遇到带 `fingerprint` 的节点整份 FATAL」一直挂在未决事项里。

同时 sing-box 在 2026-12-12 发布了 v1.15.0-beta.1，比原目标 alpha.18 新；Mihomo Prerelease-Alpha 仍是 `alpha-af0c8cd`（Alpha 分支最新提交是 2026-12-11）。

## Decision

- **目标版本**：`config/engines.json` 只记两个预发布版，`mihomo` 为 `alpha-af0c8cd`，`singbox` 为 `1.15.0-beta.1`；原来的 `mihomoAlpha` 键并入 `mihomo`，正式版不再出现在这个文件里。更早的内核不在支持范围内，不测试也不保证能用。管理页显示这两个版本，并注明不兼顾更早的内核。
- **取消兼容约束**：写法只按目标版本的文档与源码选，不再要求正式版能解析。sing-box 1.14.x 客户端不做 User-Agent 版本识别，也不剔除节点：带 `fingerprint` 的节点照常输出 `certificate_sha256`。旧笔记的未决事项第 1 条就此结案。
- **校验只认目标版本**：
  - `scripts/verify-config.mjs` 只用 `MIHOMO_ALPHA` 跑 `mihomo -t`、用 `SING_BOX` 跑 `sing-box check`，两者版本都 must 与 `config/engines.json` 一致，不一致或没设都算未通过。
  - `test/mihomo-kernel.test.mjs` 改读 `MIHOMO_ALPHA`（原来读 `MIHOMO`）。它与 `test/singbox-kernel.test.mjs` 各加一项版本核对，拿错二进制就失败。
- **规则构建**：mihomo 正式版只当构建 .mrs 的工具（`scripts/rules/constants.mjs` 的 `MIHOMO_VERSION`，环境变量 `MIHOMO`），原因见 [Mihomo 版本钉](../process/2026-12-12-mihomo-version-pin.md)。sing-box 跟目标走：`constants.mjs` 与 `.github/workflows/sync-rules.yml` 的 `SING_BOX_VERSION` 都改成 `1.15.0-beta.1`。

### 去掉兼容约束后，重新审视以前没用的新功能

只剩与兼容无关的理由，结论不变：

- **Mihomo `fake-ip-disable-mapping`**（#3496）：仍不用。PR 原文说它适合「被过滤、拿真实 IP 的域名很少」的配置；这份配置的 `cn`、`private`、`fakeip_filter` 都拿真实 IP，量很大。关掉映射后，连向这些真实 IP 的连接只带 IP，在不嗅探的端口上匹配不到域名规则（如 `cn` → 直连）。
- **Mihomo alpha 相对 v1.19.34 的其他新功能**：领先 31 个提交，其中的 feat 是 Snell v6 的 `userkey`（节点字段，原样透传）、GOST relay 的 WebSocket、XHTTP 的 HTTP/2 接收窗口，以及上面的 #3496，都不属于渲染器生成的部分。fc3bd70 让 `DOMAIN` 匹配不再区分大小写，inline 规则集「正式版上大写域名也能命中」的附带收益随之没有意义，inline 规则集照旧保留。
- **sing-box beta.1 相对 alpha.18**：changelog 只有 IKEv2 端点与 DNS 服务器、MASQUE 客户端的新选项。两个 tag 的源码对比（`diff -ru`），`option/` 里的配置字段只有 `masque.go` 改动与新增的 `ikev2.go`，`route/` 没有改动，这些都用不到。1.15 新列的弃用项（TUN `stack`、规则动作里数字形式的 `fallback_delay`）配置里都没有；`domain_label_count` 在 beta.1 的 Go 源码里仍然没有。
- **FlClash 的 Concord 内核**：照旧写 `stack: mips` 与 `congestion-controller: bbr3`。目标是 Mihomo Prerelease-Alpha，Concord 属于另一个内核。
- 其余没用的新写法（Mihomo `DOMAIN-WILDCARD`、`SUB-RULE`、`respect-rules`，sing-box TLS `engine` / `spoof` 等）的理由本来就与兼容无关，见旧笔记与 docs/singbox.md。

## Alternatives considered

- **保留正式版兼容** — 最强的理由：Clash Verge Rev、FlClash、SFA / SFI / SFM 等客户端默认带的是正式版内核；2026-12-12 的闭环里 v1.19.34 与 1.14.9 也是 28/28（那份订阅没有 `fingerprint` 节点）。被否：用户明确要求不兼容旧版本；为兼容要多维护一个内核的校验，还要为 1.14.x 的 FATAL 再写一套 User-Agent 处理。
- **按 User-Agent 给 sing-box 1.15 以下的客户端剔除带 `fingerprint` 的节点** — 最强的理由：正式版客户端不会整份 FATAL。被否：这是为不支持的版本写的兼容代码，而且会让节点悄悄消失。
- **sing-box 留在 alpha.18** — 最强的理由：12-12 的探针对比与闭环都跑在 alpha.18 上。被否：beta.1 是最新的预发布版，changelog 没有涉及这份配置的改动；单元测试、内核测试与真实订阅闭环在 beta.1 上都通过（见 Verification）。
- **规则构建也换成 Mihomo alpha，全仓只用一个 mihomo 版本** — 最强的理由：版本号只维护一个。被否：理由同[Mihomo 版本钉](../process/2026-12-12-mihomo-version-pin.md)，alpha 的下载文件会整批替换，CI 钉不住，而两版转出的 .mrs 字节相同。
- **兼容约束取消后启用 `fake-ip-disable-mapping`** — 最强的理由：它是 alpha 相对 v1.19.34 唯一新增的配置级选项。被否：理由见上文，它会让大量拿真实 IP 的域名失去域名匹配。

## Consequences

- **收益**：
  - 每个内核只有一个目标版本，本机校验配置只要两个内核，`verify:config` 只检查 2 项（原来 3 项）。
  - 版本核对能抓到拿错的二进制，不会拿别的版本跑了还算通过。
  - 未决事项里不再有兼容问题。
- **代价与已知上限**：
  - 用正式版内核的客户端（多数图形客户端的默认内核）不在支持范围内。今天的配置在 v1.19.34 上也许还能用，但已经没有任何检查守着；sing-box 1.14.x 遇到带 `fingerprint` 的节点会整份 FATAL。
  - Mihomo alpha 滚动更新，要手动改 `config/engines.json` 的 `mihomo`，旧提交的二进制可能下载不到。
  - 以下情况须重访：Mihomo Alpha 出新提交；sing-box 发布新的预发布版或 1.15.0 正式版；Mihomo 正式版合入当前 alpha 的改动。

## Verification

- 内核都是官方压缩包，SHA-256 与 GitHub 发布页的 digest 一致：`mihomo-windows-amd64-alpha-af0c8cd.zip`（`77ef223c…`）、`sing-box-1.15.0-beta.1-windows-amd64.zip`（`9a851c98…`，revision `f2f39e66`）、`mihomo-windows-amd64-v1.19.34.zip`（`f6b855de…`，只用于规则构建）。
- `MIHOMO=<v1.19.34> MIHOMO_ALPHA=<alpha-af0c8cd> SING_BOX=<1.15.0-beta.1> npm run check`：140 项全部通过、0 跳过，`wrangler deploy --dry-run` 成功，exit 0。
- `npm run verify:config`：mihomo alpha-af0c8cd `-t`（13 个节点）与 sing-box 1.15.0-beta.1 `check`（12 个节点，略过 1 个不支持的）两项通过。
- 反向检查：把 `MIHOMO_ALPHA` 指向 v1.19.34 后，`verify:config` 报「二进制版本是 1.19.34，与 config/engines.json 不符」，exit 1；内核测试 7 项中版本核对那一项失败，exit 1。
- 规则快照用 v1.19.34 与 1.15.0-beta.1 重建：`verify-rules` 通过（22 个 provider、24 个文件、458988 条规则），sing-box 规则集文件头仍是 `SRS\x02`。
- 真实订阅闭环（42 个节点，输出 37 个）：
  - mihomo alpha-af0c8cd 与 sing-box 1.15.0-beta.1 都是 28/28 条探测符合预期、11/11 个测速组有可用成员、DNS 9/9。`dns.google` 预期是 hosts 或 fake-ip 二选一，mihomo 回 hosts、sing-box 回 fake-ip。
  - sing-box：22 个规则集全部从本地快照取到，约 0.6 秒就绪，运行日志 0 条 WARN。
  - mihomo：本仓库的 2 个规则集经 DIRECT 下载，bett-rules 的 20 个从 fastly 下载（19 个经漏网之鱼，1 个经默认代理），就绪约 10.9 秒。日志有 20 条 `BundleMRS.7z` 警告、1 条 fastly 连接超时、1 条 `apple_cn` 首次下载 EOF；之后 `apple_cn` 加载成功，`www.apple.com` 的探测命中了 `RuleSet(apple_cn)`。
  - 26 个节点域名都至少解析成功一次（12-12 那次有 3 个 NXDOMAIN）。12-12 那个 hysteria2 节点在两个内核上仍是 0/2。
