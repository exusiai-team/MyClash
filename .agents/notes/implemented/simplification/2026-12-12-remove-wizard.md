# Agent Note: 移除首页转换向导

Status: implemented

## Problem

首页顶部的「订阅转换」向导（`public/converter.js`、`public/converter.css`，共 624 行）和管理页的「新建订阅」编辑页做同一件事：贴入机场订阅、创建订阅、拿到链接。两套入口各有一套来源校验、TOKEN 记录（浏览器里的 `myclash.converter.tokens`）、格式选择和导入按钮，要同步维护；向导里的预览与下载还和订阅卡片的「预览」重复。使用者不需要这个向导。

## Decision

- 首页只有订阅清单和使用说明。新订阅从「新建订阅」编辑页创建，客户端在订阅卡片上选，默认「自动识别」。
- `public/converter.js`、`public/converter.css`、`index.html` 里的挂载点、样式引用和 `myclash:created` 监听都删除；订阅卡片的「预览」对话框保留。
- 复制逻辑直接放在 `index.html` 的脚本里：`copyLink` 先用 Clipboard API，被拒绝时退回选中复制，只有明确成功才提示已复制；`manualCopy` 在复制失败时弹出全选的只读完整链接，关闭后清空字段。
- 本机预览（`scripts/local-preview.mjs`）的示例源仍在 `127.0.0.1:8790`，在「新建订阅」里把它当机场订阅贴进去；自检改为检查管理页的清单视图与 `/script.js`、`/shadowrocket.conf`，不再检查向导。
- 浏览器里已有的 `myclash.converter.tokens` 没有人读，留着无害。

## Alternatives considered

- **保留向导，只去掉预览与下载，第 3 步只出链接** — 首页一屏就能从贴链接走到复制，对新用户最快；这个版本曾经实现并验证过（生成时试取一次 `?format=raw` 确认来源可用）。被否：使用者明确不要向导，而「新建订阅」已经能完成同样的事，保留只是多一份要同步的前端代码。

## Consequences

- **收益**：创建入口只有一个；少 509 行脚本和 115 行样式；首页不再有第二套 TOKEN 记录和格式选择。
- **代价与已知上限**：
  - 新用户要先进「新建订阅」编辑页，比向导多一步；首页没有「使用示例」按钮，本机预览要手动贴示例源地址。
  - 向导生成时试取来源、提前报错的检查随之消失，来源是否可用要在保存后看卡片的「预览」或客户端的更新结果。
  - 新用户反馈首页空白、不知从何开始时，应重新评估是否加首页引导。
- 无参数链接按 `format=auto` 处理的决定与向导无关，见[无参数链接按自动识别处理](../feature/2026-12-12-bare-link-auto.md)。

## Verification

- `npm test`：130 项，125 通过、5 跳过（需要 `MIHOMO`、`SING_BOX` 的内核测试）、0 失败，与移除前一致；`node scripts/local-preview.mjs --check` 全部通过（管理页清单视图、`/script.js`、`/shadowrocket.conf`、三种格式的示例转换）。
- `public/` 下已没有 `converter`、`cv-`、`myclash:created` 的引用（用 Grep 核对）；`index.html` 的复制按钮仍走 `copyLink`/`manualCopy`。
