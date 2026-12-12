# Agent Note: 规则集全部走国内镜像

Status: implemented

## Problem

Mihomo 的 20 个 bett-rules 规则集在境外 CDN（fastly.jsdelivr.net）。冷启动时规则集还没加载，其中 19 个下载请求落到「漏网之鱼」节点，闭环里出现一次超时、一次下载失败：首次启动依赖节点可用。

## Decision

- 规则快照构建把每个远程 mrs 原样写入 `rules/<provider id>.mrs`（字节与上游一致），manifest 的 provider 记录 `mihomo` 路径；校验脚本要求每个远程 mrs 都有镜像文件。
- Mihomo 渲染器的 `withDirectMirror` 把这些规则集的地址改写成 `RULES_BRANCH_BASE_URL + encodeURIComponent(id) + '.mrs'`，并写 `proxy: DIRECT`。`path-in-bundle` 保留。
- 发布顺序：rules 分支先发布，Worker 后部署；否则 Mihomo 对这 20 个规则集得到 404。
- 改写与镜像各为 O(provider 数) 时间与空间。

## Alternatives considered

- 只给 bett-rules 地址加 `proxy: DIRECT`：fastly 在国内直连不稳定，否定。
- 去掉 `path-in-bundle` 消除 BundleMRS 警告：Bettbox 靠它定位内置规则包，否定。

## Consequences

- 首次启动不再依赖节点；规则集由本仓库每天同步，和上游有最多一天的延迟。
- rules 分支多 20 个文件。
- 推翻[配置对齐最新预发布内核](2026-12-12-prerelease-kernel-config.md)里「bett-rules 照旧按路由规则下载」的决定。
