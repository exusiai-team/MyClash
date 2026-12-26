# Agent Note: 单策略原生配置与规则独立发布

Status: implemented

## Problem

Worker 的构建、节点名称判断与测试，都依赖 rules 分支上的可执行脚本（`script.js`、`script-full.js`）和对两套上游源码打的补丁；上游改版时补丁失效，整条流程跟着失败。删除全量版还会影响前缀清洗与已发出的旧订阅。另外，覆写脚本只能产出 Mihomo 配置，没法为 sing-box 等其他内核输出原生配置。

基线：main `6d3bffc`；线上 rules `6af54e18ee85aeff353ca27a4851c50c25d30821` 的 `script.js`，SHA-256 `41222546492084e2d625cc0ff671a6d17c48a3d08734c669cb641fb47c97e39b`。

## Decision

只保留一套策略，所有输出格式由同一份规划渲染；rules 分支只发布规则数据，不发布任何脚本。

- **规划与渲染分离**：`src/policies/` 放策略数据（地区、分流组、规则顺序、规则源、测速），`src/core/planner.js` 的 `createPlan(config)` 同步返回 `{ nodes, groups, rules, providers, sourceNodeCount }`。
  - `nodes` 已含链式复制品，内部元数据已清除。
  - `groups` 的 `kind` 取 `select`、`latency`、`fallback` 或 `balance`。
  - `rules` 是有序的 Mihomo 写法字符串。
  - `sourceNodeCount` 是过滤、去重后的订阅节点数。
- **各格式只做写法转换**：
  - `src/renderers/mihomo/` 默认导出 `generateMihomo`，另有 `generateMihomoResult`。
  - `src/renderers/singbox/` 先过滤 sing-box 不支持的节点、再调用规划，返回 `{ config, skipped, sourceNodeCount }`，细节见 `docs/singbox.md`。
  - `src/renderers/shadowrocket/` 生成小火箭分流配置。
  - `src/standalone/mihomo.js` 离线打包成 `/script.js`，与 Worker 共用本地源码。
- **订阅参数契约**（`src/clients/detect.js`）：
  - `format=mihomo|singbox|shadowrocket|raw|auto` 显式指定，优先于 User-Agent；参数冲突返回 400。
  - 转换向导和没有客户端偏好的订阅卡片默认选「自动识别」，生成 `?format=auto`，让同一链接可跨客户端使用；已保存的选择和旧链接按原模式迁移，不改变无参数 API（无参数链接的处理已由[无参数链接按自动识别处理](../feature/2026-12-12-bare-link-auto.md)取代；转换向导已移除，见[移除首页转换向导](../simplification/2026-12-12-remove-wizard.md)，订阅卡片仍默认「自动识别」）。
  - 订阅链接默认遮蔽。内置浏览器可能拒绝剪贴板写入，故复制失败时提供全选的只读完整链接；不能把调用备用复制命令当作成功。关闭手动复制窗口后清空字段。
  - 不带参数时行为不变：小火箭给小火箭格式，其余给原始订阅（best-ip 实测依赖原始订阅）。（已取代：不带参数现按 `format=auto` 处理，原始订阅只通过 `format=raw` 取得，见[无参数链接按自动识别处理](../feature/2026-12-12-bare-link-auto.md)。）
  - `script=lite|full` 只是 `format=mihomo` 的别名，`full` 回应 `X-MyClash-Migration`；`/script-full.js` 返回 410。
- **节点统计契约**：`X-MyClash-Source-Nodes`、`X-MyClash-Nodes`（取规划的 `sourceNodeCount`）、`X-MyClash-Skipped`、`X-MyClash-Filtered`。输出 0 个节点时返回 502，客户端保留上次的配置。
- **规则发布**：
  - `.github/workflows/sync-rules.yml` 调用 `scripts/build-rules.mjs` 与 `scripts/verify-rules.mjs`，产出 `rules/sukka-reject.mrs`、`rules/sukka-reject-classical.txt`（路径不变）、`singbox/<规则源 ID>.srs` 与 `manifest.json`。
  - 校验失败、条数突降或内容没变化都不推送；线上版本与新快照一次原子推送到 `rules-previous` 与 `rules`，`restore` 时两者对调，并打 `rules-hold` 标签暂停定时发布（再 `restore` 或手动 `publish` 解除）。
  - 不执行任何远程 JS。旧的 `sync-scripts.yml`、`build-overrides.mjs`、`sync-scripts.mjs` 已删除。
- **内核版本**：`config/engines.json` 记录生成配置所对照的版本，只有预发布版：`mihomo`（Prerelease-Alpha 提交号）、`singbox`；更早的内核不在支持范围内（见[只对照最新预发布内核](../feature/2026-12-13-drop-stable-kernel-compat.md)）。CI 构建 .mrs 用的正式版 mihomo 钉在 `scripts/rules/constants.mjs`。管理页只当「目标版本」展示，不算已在客户端验证。版本怎么钉见 [Mihomo 版本钉](../process/2026-12-12-mihomo-version-pin.md)；配置按这些版本的哪些新写法生成见[配置对齐最新预发布内核](../feature/2026-12-12-prerelease-kernel-config.md)。

## Alternatives considered

- **继续用上游独立脚本并打补丁**：最容易对齐现有输出，迁移成本最低。但节点分类与路由会长期绑定 Mihomo 一个内核，上游改版会让补丁失效、流程停摆，sing-box 也只能在 Mihomo 结果上二次转换，丢参数。因此否决。
- **保留精简、全量两套预设**：全量用户可以无损继续使用。但这与删除全量版的决定冲突，而且每种内核都要维护两套策略。因此否决，`script=full` 改为迁移到 Mihomo 精简配置。
- **改变无参数链接的默认输出（例如默认给 Mihomo 配置）**：链接更短，新用户不用选。但这会破坏原始订阅的消费者（best-ip 实测、自己在客户端覆写的用户），所以只有显式的 `format=auto` 才扩大 User-Agent 识别。（后来仍改为无参数链接按 `format=auto` 处理，理由见[无参数链接按自动识别处理](../feature/2026-12-12-bare-link-auto.md)。）

## Consequences

- **收益**：
  - 一份策略供 Mihomo、sing-box、小火箭与 `/script.js` 共用，不再随上游改版失败。
  - 规则快照先经内核回读与上一版比对，才会发布；回滚只需对调分支，KV 订阅记录格式没变，Worker 可以回退到任一版本。
- **代价与已知上限**：
  - 上游的新策略要手动移植。原版脚本的运行时开关（`ruleOptionsEnable`）不再提供。
  - sing-box 的规则集要等首发后才存在；首发前，或回滚到旧格式快照后，sing-box 无法启动（1.15.0-alpha.18 实测在 `initialize rule-set` 处 FATAL）。
  - 首发会移除 rules 分支上的 `script.js`，直接引用 `@rules/script.js` 的客户端要改用 Worker 的 `/script.js`。
  - 规则发布与 sing-box 只在 Windows 上用官方二进制做过 check 与无特权冷启动，没有实际启用 TUN，也没有验证图形客户端的导入能力与真实节点的连通性。
  - 以下情况须重新评估这个决定：要支持新内核时的规划字段不够用、上游策略分歧扩大，或 sing-box 正式版改动了规则集或 DNS 格式。

## Verification

- `MIHOMO=<1.19.34> MIHOMO_ALPHA=<alpha-af0c8cd> SING_BOX=<1.15.0-beta.1> npm run check`（2026-12-13，140 项）：全部单元测试（含 sing-box check 与冷启动、规则构建、Worker 格式与统计口径）通过，`wrangler deploy --dry-run` 成功。
- `MIHOMO_ALPHA=<alpha-af0c8cd> SING_BOX=<1.15.0-beta.1> npm run verify:config`：对完整 Worker 流程生成的 Mihomo 配置用 Prerelease-Alpha 跑 `mihomo -t`，对 sing-box 配置跑 `sing-box check`，日志里有 warn / error / deprecated 也算失败；两项都通过。
- `npm run preview:local -- --check`：本机示例源 + wrangler dev 本地模式自检，不调用 GitHub。
