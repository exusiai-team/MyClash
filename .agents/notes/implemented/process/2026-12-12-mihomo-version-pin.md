# Agent Note: Mihomo 版本钉：正式版构建 .mrs，Prerelease-Alpha 只做配置校验

Status: implemented

## Problem

Mihomo 配置按 Prerelease-Alpha 的文档设置（见[配置对齐最新预发布内核](../feature/2026-12-12-prerelease-kernel-config.md)），但 CI 的「发布规则快照」要下载固定版本的 mihomo，用它把 Sukka 清单转成 `rules/sukka-reject.mrs` 并回读校验。Prerelease-Alpha 是滚动发布：下载文件名带提交号（如 `mihomo-linux-amd64-alpha-af0c8cd.gz`），每次推送整批替换，旧提交的二进制下载不到，CI 钉不住。

本机校验也看不到 alpha 的意见：`scripts/verify-config.mjs` 的版本正则只认 `v1.19.34` 这种写法，拿 alpha 二进制会报「二进制版本是 未知」而失败；`mihomo -t` 只看退出码与 `test is successful`，日志里有 warning 或 deprecated 也算通过；`sing-box check` 只拦 deprecated 与 FATAL，不拦 WARN。

## Decision

- `config/engines.json` 只记配置对照的两个预发布版：`mihomo`（Prerelease-Alpha 的提交号，2026-12-26 起为 `alpha-a7491bf`；原来的 `alpha-af0c8cd` 已从发布页下架）、`singbox`（`1.15.0-beta.1`），管理页显示这两个。正式版只出现在规则构建的版本钉里（下一条）。为什么不再对照正式版，见[只对照最新预发布内核](../feature/2026-12-13-drop-stable-kernel-compat.md)。
- CI 构建与校验 .mrs 只用正式版：`scripts/rules/constants.mjs` 与 `.github/workflows/sync-rules.yml` 的 `MIHOMO_VERSION` 都是 `v1.19.34`。`scripts/rules/tools.mjs` 按 `constants.mjs` 核对内核版本，误把 alpha 交给构建会报错（读不出版本号，或版本不符），不会悄悄用错内核。sing-box 的预发布版有固定 tag（`v1.15.0-beta.1`），CI 照常下载这个版本。
- `scripts/verify-config.mjs`：
  - 只用 `MIHOMO_ALPHA`（Prerelease-Alpha）跑 `mihomo -t`；`versionOf` 认 `vX.Y.Z` 与 `alpha-<提交号>`，版本必须与 `config/engines.json` 的 `mihomo` 一致。`MIHOMO` 留给规则构建用的正式版。
  - mihomo 通过的条件：exit 0、输出含 `test is successful`、没有 `level=warn|warning|error|fatal` 也没有 `deprecated`。sing-box `check` 有 deprecated、WARN、ERROR、FATAL 都算失败。
  - 没设变量或版本不符的内核标「未验证」，整个脚本以非零退出；spawn 出错时错误信息写进失败详情。
- `test/mihomo-kernel.test.mjs` 读 `MIHOMO_ALPHA`，有一项测试核对它的版本与 `config/engines.json` 一致；`test/rules-build.test.mjs` 读 `MIHOMO`（正式版）。

## Alternatives considered

- **CI 钉 Mihomo Prerelease-Alpha** — 最强的理由：构建 .mrs 的内核与配置对照的内核是同一个，只维护一个版本号。被否：alpha 的下载文件整批替换，CI 下一次运行可能就拿不到钉住的提交；而同一份规则文本 alpha 与 v1.19.34 转出的 .mrs 字节相同，换成 alpha 得不到任何差异。
- **只用正式版校验配置** — 最强的理由：本机少准备一个二进制，CI 与本机用同一个内核。被否：配置按 alpha 文档设置，只有 alpha 能指出哪些写法在新版里弃用；v1.19.34 遇到 alpha 才有的字段（如 `fake-ip-disable-mapping`）不报错、直接忽略，看不出问题。
- **不设 `MIHOMO_ALPHA` 时只记「跳过」并以 0 退出** — 最强的理由：只装了正式版的人也能让 `verify:config` 通过。被否：这个脚本的约定是「没验证」不能当成「通过」，没设或版本不符的内核一律非零退出，alpha 也照此处理。

## Consequences

- **收益**：.mrs 的构建可复现；同一份配置在两个 Mihomo 内核上都要求零警告；alpha 按提交号核对，拿错二进制会失败而不是悄悄通过。
- **代价与已知上限**：
  - 本机要有 alpha 与 sing-box 两个内核，`verify:config` 才能以 0 退出；跑规则构建测试还要正式版。alpha 滚动更新后要手动改 `config/engines.json` 的 `mihomo`，旧提交号的二进制可能已经下载不到。
  - CI 不跑 alpha，alpha 的检查只在本机发生。
  - 以下情况须重访：alpha 改动了 mrs 编码（两版转出的 .mrs 不再字节相同）；Mihomo 发出包含当前 alpha 改动的正式版（规则构建可以跟着换版本）；MetaCubeX 开始给 alpha 发固定 tag。
- 内核版本在整个规则发布流程里的位置，见[单策略原生配置](../architecture/2026-12-11-native-engine.md)。

## Verification

- 2026-12-26：换成 `alpha-a7491bf` 后，`MIHOMO=<v1.19.34> MIHOMO_ALPHA=<alpha-a7491bf> SING_BOX=<1.15.0-beta.1> pnpm test` 153 项全部通过、0 跳过，`pnpm run verify:config` 两项通过。
- 2026-12-13：`MIHOMO_ALPHA=<alpha-af0c8cd> SING_BOX=<1.15.0-beta.1> npm run verify:config` 两项通过；把 `MIHOMO_ALPHA` 换成 v1.19.34 时报版本不符，exit 1。
- 同一份规则文本，alpha-af0c8cd 与 v1.19.34 转出的 .mrs sha256 相同（domain `45229026…`，ipcidr `e8c90021…`），两边互相解码的结果也一致。
- `MIHOMO=<v1.19.34> MIHOMO_ALPHA=<alpha-af0c8cd> SING_BOX=<1.15.0-alpha.18> npm run verify:config`：三项都通过，exit 0。
- 不设任何内核变量时 `npm run verify:config` 输出三行「未验证」和「3 项未通过或未验证」，exit 1。
- 校验确实能抓到警告：把 sniffer 换成旧写法后，两个 Mihomo 内核都打出 `level=warning msg="Deprecated: Use Sniff instead"`；sing-box alpha.18 的配置加上 `stack` 时 `check` 打出 WARN，加上 `store_rdrc` 时 FATAL。
