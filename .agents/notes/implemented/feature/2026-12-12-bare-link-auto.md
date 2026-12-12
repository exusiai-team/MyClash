# Agent Note: 无 format 的订阅链接按自动识别处理

Status: implemented

## Problem

管理页生成的链接带 `?format=auto`，而手写、转贴、早先导入的裸链接（`/sub/<TOKEN>`，没有 `format`）固定得到只含节点的原始 YAML。同一个订阅因为带不带参数而拿到两种东西：贴进 Mihomo、sing-box 客户端的裸链接得不到分组与规则，用户必须记得补 `?format=…`；`raw` 是默认、`auto` 要额外写，与管理页的默认相反。

[原生配置笔记](../architecture/2026-12-11-native-engine.md)曾为保护原始订阅的消费者（best-ip 实测、客户端自己加脚本覆写）否掉过这个改动。现在要求裸链接与 `format=auto` 一致，原始订阅只通过 `format=raw` 取得。

## Decision

`resolveClient`（`src/clients/detect.js`）对没有 `format`、也没有 `script` 的请求，与 `format=auto` 走同一条 User-Agent 识别：

- 含 `Shadowrocket` → `shadowrocket`。
- 含 `sing-box`、`SFA`、`SFI`、`SFM` → `singbox`。
- 含 `mihomo`、`clash`、`clash.meta`、`clashmeta`、`clashverge` → `mihomo`。
- 其余，包括浏览器和没有 User-Agent 的请求 → `raw`。

其他规则不变：

- 显式的 `format` 优先于 User-Agent；参数冲突返回 400；`script=lite|full` 仍是 `format=mihomo` 的别名。
- 裸链接的 `requested` 仍是 `null`：`Profile-Web-Page-Url` 与浏览器导航跳转的 `#import=<TOKEN>` 不带 `format`，管理页导入时落到订阅卡片的默认「自动识别」。
- 响应一直带 `Vary: User-Agent`，不需要另加。
- 原始订阅只有 `?format=raw` 一种取法。`scripts/classify.mjs` 向 best-ip 交付节点时已显式带 `?format=raw`；`docs/bestip-interface.md` 里 `subscription_url` 的示例同样带它。

## Alternatives considered

- **裸链接固定为原始订阅，只让管理页生成 `?format=auto`**（[原生配置笔记](../architecture/2026-12-11-native-engine.md)的原决定）— 最强的理由是不破坏已有链接：自己在客户端加脚本覆写的人拿到的内容不变。被否：仓库内唯一依赖原始订阅的消费者（`scripts/classify.mjs`）已显式写 `?format=raw`，当初的阻碍只剩外部手贴的裸链接；而管理页以外的入口（手写、转贴）因此永远拿不到完整配置，与用户要求的「直接链接默认自动识别」相反。
- **裸链接固定给 Mihomo 完整配置，不看 User-Agent** — 链接最短、不依赖 User-Agent 猜测，最常见的客户端直接可用。被否：sing-box 与小火箭客户端读不了 Mihomo YAML，浏览器和实测服务也会拿到不是它们要的内容；按 User-Agent 识别能同时覆盖这些客户端，认不出的回落到原始订阅。

## Consequences

- **收益**：一个链接跨客户端使用；裸链接、`?format=auto`、管理页默认生成的链接三者行为一致，不必再区分「原始订阅是默认」。
- **代价与已知上限**：
  - 已贴进 Mihomo、Clash、sing-box 客户端的裸链接，部署后下一次更新拿到的是完整配置而不是原始节点。给这些订阅加了脚本覆写的用户会被覆写两次，需要把链接改成 `?format=raw`（TOKEN 不变，只改链接）。
  - 自建的实测或转换服务如果带 clash、mihomo 类 User-Agent 去拉裸链接，同样拿到完整配置；它们要改用 `?format=raw`。
  - User-Agent 识别是启发式：自定义 User-Agent 的客户端认不出，回落到原始订阅，和 `format=auto` 一样。
  - 出现覆写重复的反馈，或需要给旧链接过渡期时，应重新评估：给裸链接加迁移提示头，或恢复固定原始订阅。

## Verification

- `npm test`：130 项，125 通过、5 跳过、0 失败，与改动前一致。`test/worker.test.mjs` 的「显式格式覆盖 UA」表覆盖裸链接 × User-Agent（sing-box → singbox、clash.meta → mihomo、Shadowrocket → shadowrocket、Mozilla → raw）与 `?format=raw` × clash.meta、sing-box → raw；小火箭用例断言 clash.meta 的裸链接给 Mihomo 配置、`?format=raw` 给 4 个节点的原始 YAML。
- 本机预览（`npm run preview:local`）实际请求同一个订阅：裸链接配 `clash-verge/v2 mihomo/1.19` → `X-MyClash-Format: mihomo`；配 `sing-box/1.15 SFA` → `singbox`；配 `Shadowrocket/2070` → `shadowrocket`；配 `Mozilla/5.0` → `raw`；`?format=raw` 配 mihomo 的 User-Agent → `raw`。
- `npm run verify:worker`（`wrangler deploy --dry-run`）通过；`node scripts/local-preview.mjs --check` 全部通过。
