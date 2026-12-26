# MyClash 订阅合并

把多个机场订阅合并成**一个**订阅链接（节点并集），服务端按客户端生成完整配置（Mihomo YAML / sing-box JSON / 小火箭），分组与规则策略取自 [AIsouler/MyClash](https://github.com/AIsouler/MyClash) 覆写脚本，客户端导入就能用。

- **一键合并**：Worker 地址就是管理页，粘贴多个机场订阅即生成合并链接，流量自动加总
- **快且稳**：每个机场一份缓存，30 分钟内抓过的直接用；更旧的才连机场，最多等 2.5 秒，等不到就先用旧缓存、背景更新
- **不怕屏蔽**：机场屏蔽 Cloudflare（`HTTP 403`）时用 GitHub Actions 每 24 小时代抓的缓存
- **到期屏蔽**：机场订阅到期或流量用完就自动跳过，流量与到期日也不计入；编辑页显示每个机场的到期日、流量与是否屏蔽
- **倍率标注**：节点统一命名为 `飞云 | 2x | 香港 01`，1 倍不标
- **节点留存**（每个机场可选开启）：上游轮换节点后保留旧节点，每次更新订阅时检测，连得上才返回，3 天连不上就剔除
- **去掉重复节点**：除了名称以外设置完全相同的节点只留第一个；「剩余流量」「套餐到期」等信息节点常复制真节点的设置，不参与比较，免得顶掉真节点
- **节点筛选**：全局「倍率 ≥ X 的节点不导入」，每个机场也可以单独设门槛（跟随全局 / 不限 / 自定义），再逐个勾选要导入的节点（可搜索、全选 / 全不选、Shift 连选）
- **服务端生成配置**：同一个订阅可选 Mihomo、sing-box、小火箭、原始订阅或自动识别，客户端不用再加脚本；分流组按服务测速，HuggingFace 不走「AI」组
- **AI 链式代理**：整个地区组或勾选的机场节点经「AI链式代理」组选的地区中转，「AI」组默认选它们（例如只能经香港中转才连得上的台湾家宽）
- **实测分组**：每天交给 [best-ip](https://best-ip.silverwolfx.workers.dev) 实测每个节点的落地，按实测结果修正地区组与家宽组；节点名称不改
- **自动导入**：订阅链接贴进浏览器网址栏、或按客户端的「首页」按钮，就会打开管理页并导入，换设备也能马上管理
- **多种格式**：Mihomo YAML、sing-box JSON（[docs/singbox.md](docs/singbox.md)）、小火箭的 base64 节点链接，以及只合并节点的原始订阅

```mermaid
flowchart LR
  C[Clash 客户端] -- 每次更新订阅 --> W[Cloudflare Worker]
  W -- 先读 --> K[(KV 缓存<br/>每个机场一份)]
  W -- 缓存超过 30 分钟才连，抓成功就写回 --> A[各机场订阅]
  G[GitHub Actions<br/>非 Cloudflare IP 代抓] -- 每 24 小时 / 管理页「立即刷新缓存」写入 --> K
  G -- 代抓 --> A
```

## 部署

**1. 部署 Worker**：[Cloudflare](https://dash.cloudflare.com/?to=/:account/workers-and-pages/create) → **导入存储库** → 选本仓库，
项目名称 `myclash`（须与 `wrangler.jsonc` 的 `name` 一致）、生产分支 `main`、部署命令 `npx wrangler deploy`，其余默认。
KV（`myclash-sub-store`）会自动创建。部署后打开 `https://myclash.<账号>.workers.dev` 就是管理页。

**2. 代抓缓存**（机场屏蔽 Cloudflare 时需要）：

1. Cloudflare [API 令牌](https://dash.cloudflare.com/profile/api-tokens) → 创建自定义令牌，权限 `账户 / Workers KV 存储 / 编辑`
2. 仓库 **Settings → Secrets → Actions** 新增 `CLOUDFLARE_API_TOKEN`
3. **Actions → 代抓订阅缓存 → Run workflow** 执行一次；之后每 24 小时自动执行，缓存保留 3 天

> 若提示「请在 Secrets 里直接指定」，再加 `CLOUDFLARE_ACCOUNT_ID` 与 `KV_NAMESPACE_ID`。日志不会印出订阅链接或节点。

**3. 管理页「立即刷新缓存」「更新规则」**（选做）：建 GitHub [Fine-grained token](https://github.com/settings/personal-access-tokens/new)
（只选本仓库，`Actions: Read and write`），在 Cloudflare 的 myclash → 设置 → 变量和机密，加**密钥** `GITHUB_TOKEN`。
fork 后请把 `wrangler.jsonc` 的 `vars.GITHUB_REPO` 改成自己的仓库。部署后还要做一次规则首发，见下方「规则发布」。

**4. best-ip 实测分组**（选做，需先完成第 2 步）：仓库 **Settings → Secrets → Actions** 新增 `BESTIP_SERVICE_TOKEN`（best-ip 的服务令牌），
**Variables** 新增 `MYCLASH_URL`（Worker 地址，如 `https://myclash.<账号>.workers.dev`；不设时用 API 令牌查 workers.dev 子域名拼出来，令牌没有这个权限就会失败）。
再按 **Actions → best-ip 实测节点 → Run workflow** 执行一次，之后每天自动执行。不用 best-ip 的正式地址时，另设 Variable `BESTIP_URL`。

## 使用

1. 打开管理页，按「新建订阅」，贴入每个机场的订阅链接并保存（前缀、倍率标注、节点筛选、AI 链式代理在同一页设置）
2. 在「我的合并订阅」的卡片上选客户端（默认「自动识别」），按「复制链接」或一键导入；卡片上还能预览、编辑、换 TOKEN、删除
3. 在客户端加成**远程订阅**并开启自动更新（客户端里的「首页」按钮会打开管理页并自动导入这个订阅）
4. **关闭客户端的 DNS 覆写**（完整配置自带 DNS 设置）

**订阅格式**：同一个 TOKEN，按 `format` 参数输出不同格式。显式的 `format` 优先于 User-Agent；参数非法或互相冲突返回 400。

| 订阅链接 | 输出 | 适用 |
| --- | --- | --- |
| `/sub/<TOKEN>?format=mihomo` | Mihomo YAML 完整配置（分组、规则、DNS、TUN；写法只对照 `config/engines.json` 的 Mihomo Prerelease-Alpha，不兼顾正式版内核：客户端请用 Prerelease-Alpha 内核，正式版内核不再测试、不保证能用） | Clash Verge Rev、Mihomo Party、FlClash、Bettbox 等；分流组：NovelAI、AI、Google、Apple、AdBlock |
| `/sub/<TOKEN>?format=singbox` | sing-box JSON 完整配置（只对照 `config/engines.json` 的 sing-box 预发布版，不兼顾更早的内核：正式版 1.14.x 遇到带 `fingerprint` 的节点会整份 FATAL，见 [docs/singbox.md](docs/singbox.md)） | sing-box 官方客户端（SFA / SFI / SFM）；转换规则与限制见 [docs/singbox.md](docs/singbox.md) |
| `/sub/<TOKEN>?format=shadowrocket` | 小火箭的 base64 节点链接 | iPhone 小火箭，分流另导入 `/shadowrocket.conf`，见下方「iPhone：小火箭」 |
| `/sub/<TOKEN>?format=raw` | 只合并节点的 YAML（原本的样子） | 想在客户端自己加脚本覆写（`/script.js`）时用；best-ip 每天来拿的节点也是这份 |
| `/sub/<TOKEN>?format=auto` | 按 User-Agent：小火箭 → 小火箭格式，含 `sing-box` 或 `SFA` / `SFI` / `SFM` / `SFT` → JSON，含 `mihomo` 或 `clash`（如 ClashMetaForAndroid、FlClash）→ YAML，其他（含浏览器）→ 原始订阅 | 同一个链接给多种客户端；管理页默认生成这种链接 |
| `/sub/<TOKEN>`（不带参数） | 与 `?format=auto` 相同 | 最短的写法。**旧的无参数链接在 Mihomo / sing-box 客户端里会改拿完整配置**；要原始订阅请改成 `?format=raw` |

> 完整配置（Mihomo / sing-box）的链接，**客户端就不要再加脚本覆写**，否则会覆写两次。
> 旧链接 `?script=lite` 等同 `format=mihomo`；全量版已停用，`?script=full` 也改给 Mihomo 精简配置（回应标头带 `X-MyClash-Migration`），`/script-full.js` 返回 410。
> 回应标头 `X-MyClash-Source-Nodes` / `X-MyClash-Nodes` / `X-MyClash-Skipped` / `X-MyClash-Filtered` 分别是来源节点、实际输出的机场节点（不含内置直连与链式复制品）、目标客户端收不下而跳过的（协议不支持，或参数有误会让内核拒收整份配置）、规划时去掉的（信息节点、完全重复、`dialer-proxy` 前置不可用）节点数；输出 0 个节点时返回错误，客户端保留上次的配置。

哪些功能来自上游、哪些是本仓库加的，以及完整的 DNS、规则集与规则顺序，见 [FEATURES.md](FEATURES.md)。分组与规则由 `src/core/planner.js` 统一规划，各格式的渲染器（`src/renderers/`）只做写法转换。

相对原版的改动：
- 分流组用各自服务的测速网址，取自 [Bettbox](https://github.com/appshubcc/Bettbox) 的服务检测（如 Google → `https://www.google.com/generate_204`）。
  AI 改用 `https://api.anthropic.com/v1/models`：Bettbox 的 `/cdn-cgi/trace` 由 Cloudflare 边缘节点直接回应，只测到节点到就近 Cloudflare 的延迟，到不了 Anthropic 源站，地区被封也照样通；`/v1/models` 不带 key 由源站回 401，测的是到源站的整条路径。
  同样的原因，Twitter、Crypto、EHentai 不用 Bettbox 的 `/cdn-cgi/trace`，改用由源站回应的 API（`api.x.com`、`api.coinbase.com/v2/time`、`api.e-hentai.org/api.php`），Meta、PikPak、Patreon 也补上各自 API 的测速网址；NovelAI 用生图 API `https://image.novelai.net/ai/generate-image`（GET 由源站回 405）。
  Telegram 改用 `https://api.telegram.org/`：Bettbox 的 `http://91.108.56.100/` 不支持 keep-alive，开了 unified-delay 测速常报错且延迟失准；Bettbox 没检测的服务与地区、倍率组用通用测速网址 `https://connectivitycheck.gstatic.com/generate_204`（原版为 Apple 的测速网址），测速间隔从原版的 600 秒改为 300 秒。完整对照见 `src/policies/testing.js` 的 `TEST_URLS`
- 用 [bett-rules](https://github.com/appshubcc/bett-rules) 的 `huggingface` 规则集把 HuggingFace 从「AI」组分出来，改走「默认代理」
- 去掉原版的「Telegram」「Steam」分流组，这些流量按其余规则走（一般是「默认代理」）；不再提供全量版
- 新增「NovelAI」分流组，排在「AI」前面：bett-rules 没有单独的 novelai 规则集，从「AI」组用的 `category-ai-!cn.list` 挑出 NovelAI 的域名（目前是 `+.novelai.net`）写成规则（`src/policies/services.js`）
- 「Google」排在「AI」后面（原版在前面）：google 规则集含整个 `google.com`、`googleapis.com`，排前面会抢走 Gemini、AI Studio、NotebookLM，这些就到不了「AI」组
- 「AI」组默认选「台湾」（原版为「美国」），订阅里没有台湾节点时选「美国」，都没有才由客户端退回第一项
- 分流组都加上「直连」选项（原版只有 Apple、Steam 等少数几个），AdBlock 除外
- AI 链式代理：Worker 传入的节点与整组各复制一份，经新增的「AI链式代理」组中转，原节点不动，见下方「AI 链式代理」
- 「台湾」地区组与「台湾-自动选择」改用 Claude 的测速网址 `https://api.anthropic.com/v1/models`（同「AI」组），按 Claude 的连通性挑节点
- 「AdBlock」组（默认 `REJECT`）的广告规则集由 bett-rules 的 `category-ads` 换成 [Sukka 的 Reject Base](https://ruleset.skk.moe/Clash/domainset/reject.txt)（约 14 万个域名：广告、跟踪，以及小米反诈 `flash.sec.miui.com`、`fraud-detection.engine.miui.com`、云扫描等）。
  Sukka 只发布文本清单，规则快照构建时用 mihomo 转成 mrs 规则集 `rules/sukka-reject.mrs`（约 1.4 MB，清单原文有 3 MB），放在 `rules` 分支；客户端跟其他规则集一样经 CDN 下载、每天更新，不必重新拉订阅。
  Sukka 另有 mrs 放不下的关键词、通配、IP 规则（`non_ip/reject`）与 PCDN 清单（`non_ip/reject-no-drop`）：其中的纯域名也并进上面的 mrs，其余放进 classical 规则集 `rules/sukka-reject-classical.txt`（规则带 `no-resolve`）。推送 SDK 清单 `reject-drop` 不取，免得国内 App 收不到通知。
  清单比 `category-ads` 激进，碰到误杀可在 AdBlock 组改选 `PASS`（连同广告规则一起放行）
- 新增「IPv6」节点组：本机用 IPv6 连节点时用，只看入口，收本机能用 IPv6 连上的节点：server 本身是 IPv6 地址，或 server 的域名有 IPv6 地址（GitHub Actions 每天随实测用阿里 DoH 查，机场域名常按地区给不同地址，所以不带子网与带电信、联通、移动网段各查一次、查得到的视角都有 IPv6 地址才算（只在部分地区有的不算，免得你那边的 DNS 不给 IPv6 地址时连不上），没查到答案的域名沿用上次的结论，结果存在 `res:<TOKEN>` 的 `ipv6Hosts`）。
  节点落地有没有 IPv6 不管（名称写「(IPv6)」的专线节点多半只有 IPv4 落地，也会进来），所以目标是 IPv6 地址的连接不特地分到这个组，照常按规则走。
  组里的节点设 `ip-version: ipv6`，本机只用 IPv6 连节点，连不上就测速失败、不退回 IPv4；节点名称不变（不改名就复制不了，所以直接设在节点上，它们在其他组里也只用 IPv6）。
  `src/policies/regions.js` 里 `IPV6_CLASS` 的 `ipVersion` 改成 `'ipv6-prefer'` 就是 IPv6 优先、连不上退回 IPv4。节点同时保留在原地区组，附「IPv6-自动选择」，图标为本仓库仿上游风格画的 `public/icons/IPv6.svg`（上游没有 IPv6 图标），并加进「默认代理」、各分流组与「漏网之鱼」；订阅里没有 IPv6 节点就不生成
- 「直连」组改用 vivo 的测速网址 `https://wifi.vivo.com.cn/generate_204`（同时有 IPv4 与 IPv6 地址）。通用测速网址 `connectivitycheck.gstatic.com` 在国内 DNS 只有 IPv4 地址，「🇨🇳 直连 | 仅IPv6」解析不到 IPv6 地址，测速会一直超时；默认选「🇨🇳 直连 | IPv6优先」（原版默认「双栈」）
- 省内存：日志级别 `info` → `warning`（info 会逐条记录连接）；本机 `xray` / `sing-box` 进程（如 v2rayN 的核心）最先直连，不经节点再代理一次。
  Sparkle 会把配置文件里的日志级别强制写成 `info`、启动后再按它自己的设置调整，用 Sparkle 时请在 Sparkle 里设日志级别
- `default-nameserver` 与 `proxy-server-nameserver` 由「114 明文 + 阿里 DoT + 腾讯 DoH」改为阿里、腾讯两个 DoH（`https://223.5.5.5/dns-query`、`https://1.12.12.12/dns-query`）。
  原本 114 总是先回，DoT / DoH 连接还没建好就被取消，每次记一条 `dial DIRECT ... operation was canceled`，测速时成簇刷屏；DoH 连接可复用，本机实测 warning 归零、解析也更快。
  `hosts` 里原本给 `doh.pub` 写死的 IP 用不到了，一并删掉。完整的 DNS 设置见 [FEATURES.md](FEATURES.md#3-dns)
- 开启 sniffer（原版没有，mihomo 默认关闭）：fake-ip 只能还原走系统 DNS 的连接，浏览器的安全 DNS、自带 DoH 的 App、直接连 IP 的流量进来只有 IP，`ai`、`google` 等域名规则全部失效。嗅探 HTTP / TLS / QUIC，目标地址换成嗅探到的域名（`override-destination: true`），由 mihomo 重新解析：浏览器安全 DNS 经代理查到的是 B 站等国内站的海外 CDN IP，原样直连会很慢。HTTP 只匹配不改地址；局域网与保留地址不嗅探，向日葵、小米设备跳过
- TUN 不写 `endpoint-independent-nat`：mihomo v1.19.10 起 TUN 的 UDP 总是端点无关 NAT（游戏、P2P 的 NAT 类型本来就好），这一项不再被读取；打开上游的「屏蔽代理 QUIC」：节点多是 TCP 协议，QUIC 经代理常连不上，拒绝后浏览器马上退回 TCP；测速网址是 `generate_204` 的组要求回 204，劫持页、认证页不算通
- 「geolocation-!cn」之后加 `RULE-SET,cn,直连`：bett-rules 的 `geolocation-cn` 缺了 B 站、腾讯、阿里、京东、字节等 34 家的域名（上游转换工具把 v2fly 的 `include:xxx @-!cn` 整份丢掉，见 [meta-rules-dat#180](https://github.com/MetaCubeX/meta-rules-dat/issues/180)），平时靠 `cn_ip` 兜底；浏览器安全 DNS 解析到海外 CDN（如 B 站 `ov-gotcha` 节点）时就落到「漏网之鱼」走代理。`cn` 规则集里有这些域名，排在分流组与国外域名之后，只接住剩下的国内域名
- 广告规则排在「私有网络直连」之后、国内直连（`geolocation-cn`）之前（原版排在所有规则最前面，连本机代理核心直连、私有网络直连都在它后面）。`geolocation-cn` 按 `baidu.com`、`miui.com` 等整个域名后缀匹配，排在它后面的话国内厂商的广告、统计与小米反诈域名（如 `hm.baidu.com`、`flash.sec.miui.com`）先被直连，到不了 AdBlock。AdBlock 关闭或极简模式时不加这条规则
- 规则用 Mihomo Prerelease-Alpha 文档里的新写法，命中结果与逐条写相同：相邻、去往同一个组的零散规则收进 `type: inline` 规则集（如本机代理核心直连的 4 条 `PROCESS-NAME` 收成 `process-直连`），`fake-ip-filter` 改用规则模式（`fake-ip-filter-mode: rule`，mihomo v1.19.19 起）。sing-box 的对应写法见 [docs/singbox.md](docs/singbox.md)
- 代理端口 7890 照旧监听所有地址给局域网设备用，但只接受回环、私网、链路本地来源（`lan-allowed-ips`，sing-box 用一条拒绝规则做同样的事，地址段在 `src/policies/lan.js`）：不限来源时，机器有公网 IPv6 又没开防火墙，7890 对整个互联网开放。TCP 保活空闲 300 秒才开始探测（原来按 Go 默认 15 秒），与 sing-box 一致
- 本仓库 `rules` 分支的规则集（国内镜像 `cdn.jsdmirror.com`）写 `proxy: DIRECT` 直连下载：不写时下载也按路由规则走，冷启动时规则集还没加载，请求落到「漏网之鱼」，经境外节点去拉国内镜像。bett-rules 的 20 个 mrs 规则集同样同步进 `rules` 分支（`rules/<规则源 ID>.mrs`，与上游字节一致），Mihomo 配置里也指向国内镜像并直连下载，首次启动不依赖节点。**发布顺序：先发布 rules 分支，再部署 Worker**，否则这 20 个规则集会 404
- 「默认代理」可选「直连」（排最后），「漏网之鱼」可选「手动选择」「自动选择」，默认选择都不变。「默认代理」选「直连」时，境外 DNS（`1.1.1.1`、`dns.google`）也跟着直连，解析可能被污染，只适合临时关代理
- 自动选择组（url-test）只看延迟，所以：
  - 不选 HTTP / SOCKS5 节点（`exclude-type: DIRECT|Http|Socks5`）：机场混进来的这类节点多是公开代理，有的还是明文
  - 不选高倍率与「勿跑大流量」节点（`exclude-filter`）：倍率沿用原版「高倍率节点」组的判断，「高倍率节点-自动选择」本身不排除；手动选择组照样列出这些节点
  - 排除后一个节点都不剩的组不加排除条件，免得组变空被 `empty-fallback` 设成 `REJECT`

### 规则发布

GitHub Actions「发布规则快照」（`.github/workflows/sync-rules.yml`，每天 UTC+8 04:30，也可手动运行）用 `scripts/build-rules.mjs` 构建规则快照，`scripts/verify-rules.mjs` 校验通过才推到 `rules` 分支（不进 `main`，也不重新部署 Worker：规则只由客户端经 CDN 下载）。快照**只有规则文件，不含任何脚本**：

- `rules/sukka-reject.mrs`、`rules/sukka-reject-classical.txt`：Mihomo 用的 Sukka 规则集，路径与旧版相同，已下发的配置不用改
- `rules/<规则源 ID>.mrs`：bett-rules 规则集的镜像（20 个），Mihomo 配置直接下载
- `singbox/<规则源 ID>.srs`：规划里每个规则源一份 sing-box 二进制规则集，内容由同一份 mrs 经 mihomo 解码后转换，与 Mihomo 加载的一致
- `manifest.json`：每个文件的大小、SHA-256、规则条数与内核版本

发布的防护：上游抓取失败、拿到 HTML 或空内容、条数不够、转换或内核回读不一致、文件消失、条数比上一版突降（阈值见 `scripts/rules/constants.mjs`）任一发生就不推送，线上保持原样；内容没变化不推送；推送用 `--force-with-lease`，期间 `rules` 被改过就失败。新快照进 `rules`、线上当前版本进 `rules-previous`，两个分支一次原子推送，要么都更新要么都不动；每次构建的快照另存为 Actions artifact 30 天。CI 下载固定版本的官方 mihomo 正式版与 sing-box（版本见 `scripts/rules/constants.mjs`），版本不符直接失败。mihomo 正式版只是构建 .mrs 的工具：Prerelease-Alpha 每次更新都替换整批下载文件，CI 钉不住；同一份规则它与正式版转出的 mrs 字节相同。生成的配置只对照 `config/engines.json` 的 Mihomo Prerelease-Alpha 与 sing-box 预发布版，在本机用 `verify:config` 校验。

**首发**（第一次部署这个版本时做一次）：

1. 合并到 `main`，等 Cloudflare 部署好 Worker
2. **Actions → 发布规则快照 → Run workflow**，`action` 选 `publish`；完成后打开 `https://cdn.jsdmirror.com/gh/<你的仓库>@rules/manifest.json` 与任一 `singbox/<ID>.srs` 确认能下载（CDN 可能要几分钟才更新）
3. 确认后再把 sing-box 链接给客户端用

**首发前的限制**：sing-box 配置里的规则集（`singbox/*.srs`）在首发前不存在，sing-box 客户端下载不到规则集会报错、无法启动（已有缓存的除外）；Mihomo 与小火箭不受影响（Mihomo 的 Sukka 路径不变，其余规则集来自 bett-rules）。另外首发会把旧 `rules` 分支上的 `script.js`、`script-full.js` 换掉：客户端若直接引用 `…@rules/script.js`，请改用 Worker 的 `/script.js`（本地由 `scripts/build-standalone.mjs` 从 `src/standalone/mihomo.js` 打包）。

**回滚**：

- 规则：**Actions → 发布规则快照 → Run workflow**，`action` 选 `restore`，把 `rules` 与 `rules-previous` 对调（新格式快照先做结构校验；首发后的上一版是旧格式，没有 `singbox/`，会直接恢复并给出警告，此时 sing-box 规则集又会缺失）；再运行一次就换回来。回滚后会打 `rules-hold` 标签暂停定时发布，免得第二天被覆盖；再 `restore` 一次，或手动 `publish` 成功后解除
- Worker：Cloudflare → Workers → myclash → 部署，回滚到上一版；KV 的订阅记录格式没变，新旧版本可以互相回滚

管理页「客户端怎么用」下方显示规则最后一次更新（`rules` 分支 `manifest.json` 的提交）与最近一次执行结果（成功 / 失败 / 执行中，点时间可打开 GitHub 查看），设了 `GITHUB_TOKEN` 时还可按「更新规则」。在本机（`localhost` / `127.0.0.1`）打开的管理页不读这项状态，也不显示触发线上任务的按钮。

**节点前缀**：区分不同机场。

- **机场名称**（默认）：读订阅返回的文件名，读不到用域名，再按规则缩成简称，例如 `飞云 | 香港 01`
  - 去掉网址、emoji、括号与 `|`、` - ` 后面的口号；去掉「机场、订阅、Cloud、Network、VPN、Clash」这类通用词（`MNKCloud` → `MNK`、`猫熊网络加速器` → `猫熊`）；结尾的「云」剩 2 个字以上才去掉（`良心云` → `良心`，`念云` 不动）
  - 中英并列只留中文（`Nexitally 奶昔` → `奶昔`）；中文域名转回中文
  - 去掉会让覆写脚本误判的字（香港、US、免费、永久…），免得整个机场的节点被删掉或分错组
  - 缩完不剩东西（`clash.yaml`）就用域名；同一家机场两份订阅，第二份加序号（`飞云2`）
- **S1、S2…**：按顺序编号
- **不加前缀**：保留原名，同名自动加 `2`、`3`

可为单个机场填自定义前缀，但避免「香港、日本、美国、HK、US、JP、机场、订阅」等字样，以免干扰脚本的地区分组与节点过滤。

**倍率标注**（新建订阅默认勾选）：认得 `2x`、`2.0X`、`x2`、`×1.5`、`*3`、`2倍`、`2倍率`、`倍率:2`（可带括号），
去掉原字样后改写为 `前缀 | 2x | 原名`，例如 `美国04-1.5x |4837` → `MNKCloud | 1.5x | 美国04|4837`。
1 倍不标；「剩余流量 / 到期」等信息节点不处理。标注后仍会被脚本归入高/低倍率组。

**节点筛选**（编辑页第 3 区）：「倍率 ≥ X 的节点不导入」是规则，机场之后新增的高倍率节点也会自动排除；没标倍率的节点算 1 倍。全局门槛下方的倍率标签列出节点里实际出现的倍率，点一下就设成门槛。
每个机场一组，可以单独设门槛：「跟随全局」「不限」或「自定义」（展开后点这个机场的倍率标签也会设成自定义），适合各家倍率标准不同的情况。机场订阅列的「导入 x / y 个节点」会跳到对应的机场。
「选择节点」逐个勾选，保存的是**不导入**的节点（按机场原本的节点名称，不受前缀与倍率标注影响），所以机场新增的节点默认导入；机场改了节点名称，就要重新取消勾选。
被排除的节点若是别的节点的 `dialer-proxy`，依赖它的节点也一并去掉；某个机场的节点全被排除时，它的流量与到期日不计入。

**节点留存**（机场订阅列的开关，默认关）：适合经常轮换节点、旧节点还能用一阵子的机场。

- 机场现在给的节点照常返回；从订阅里消失的节点记在 KV 的 `retain:<链接的 SHA-256>`，每次更新订阅时做一次 TCP 连接检测，1 秒内连上才返回。连不上的先隔离（不返回），连续 3 天连不上就剔除。
- 机场给了同名节点，或同 server 加端口的节点时，旧记录直接被取代。留存节点同样受节点筛选约束。
- 一次请求最多检测 30 个（机场越多越少，免费方案一次请求 50 个子请求），最久没检测的先测；每个机场最多留 100 个旧节点。
- 限制：连得上 TCP 不代表代理能用（客户端的自动选择组会再测速）；Hysteria、Hysteria2、TUIC、WireGuard 等 UDP 协议与带 `dialer-proxy` 的节点不留存；Cloudflare IP 上的节点 Worker 连不上，轮换后不会回来；两次更新之间出现又消失的节点记不到。

**AI 链式代理**（编辑页第 4 区，选填，只对 Mihomo / sing-box 配置生效）：让 Claude 等 AI 服务看到的是落地节点（例如台湾家宽）的 IP，而不是多人共用、常换的机场 IP；有些家宽节点也只能经中转才连得上。

```
AI（默认选「台湾-链式」）
  台湾-链式   ← 选了整组「台湾」：台湾节点的复制品（🔗 开头）都经中转
  默认代理  手动选择  自动选择  香港  日本  台湾 …  直连   ← 原本的选项不变，「台湾」是直接连的原节点
AI链式代理（默认选香港）
  默认代理  手动选择  自动选择  香港  日本  台湾 …  直连   ← 同 AI 组原本的选项；选「直连」就是不中转
```

- **整组**：点地区组（台湾、美国、日本、新加坡、香港、家宽节点），组里的节点各复制一份经中转，放进新的「<地区>-链式」组（附自动选择组，测速网址同「AI」组），「AI」组默认选第一个。
  有 best-ip 实测数据时只复制实测是家宽（住宅 / 移动网络）的节点，机房不复制，没有实测数据的照样复制；一个家宽都没有就整组复制
- **单个节点**：搜索勾选机场节点，复制一份经中转；放在「AI」组最前面（整组的链式组之后），没选整组时设为默认。被节点筛选排除的节点勾了也不会生效
- 为什么复制而不是直接改原节点：mihomo 的中转（`dialer-proxy`）只能设在节点上，原节点挂了中转，从哪个组选到它都得绕一趟，
  还得从手动选择、家宽节点等组拿掉（不然那些组当中转时会绕回自己，mihomo 运行时不检查，内核直接栈溢出崩溃）。
  复制一份后原节点照常留在所有组里直接连接（台湾家宽也在家宽节点组），复制品只在「<地区>-链式」组与「AI」组，「AI链式代理」组连不到它们，不会绕回
- 「AI链式代理」默认选香港，客户端里改选后会记住
- 落地节点断了不会自动退回机场节点（悄悄换掉出口 IP 就失去意义），请在 AI 组手动改选
- 选择存在 KV 的订阅记录里，不进公开的 `/script.js`；Worker 给勾选的节点加 `myclash-ai-chain` 标记、把整组放在 `config['myclash-ai-chain-groups']` 交给公共规划，输出的配置不会带着它们。sing-box 用出站的 `detour` 实现同样的中转

**best-ip 实测分组**（部署第 4 步，只对 Mihomo / sing-box 配置生效）：节点名称写的地区、「家宽」常与实际落地不符。
GitHub Actions 每天（UTC+8 03:47，在代抓缓存之后）把每个合并订阅不覆写的节点内联交给 best-ip 的 `/api/v1/classify` 实测
（不交出带 TOKEN 的订阅链接），一个订阅扫完再交下一个；节点设置没变、20 小时内测过的直接复用，不重测。
结果只留测到落地 IP 的节点与分组用得到的字段（落地国家、usage_type、原生、健康分、风险、AI 可用性），写进 KV 的 `res:<TOKEN>`，保留 7 天；
扫描失败时改用 best-ip 上这个订阅最近一次成功的结果（不覆盖 KV 里更新的，有效期按扫描完成时间算，不续期）；一个节点都没测通时保留旧结果。Worker 生成配置前按节点名称（逐字一致）对上结果，对不上的再按节点指纹（`type|server|port|uuid 或 password` 的 SHA-256 前 16 位，机场改名也认得），给节点挂 `_bestip` 标签，输出的配置不会带着它：

- 地区组：实测落地国家与名称推断的地区不同时以实测为准（名称写香港、实测落地日本的节点放进「日本」）；落在五个地区以外的归到「其他节点」
- 家宽节点组：名称命中，或实测为住宅（`residential`）、移动网络（`mobile`）；名称写了家宽但实测是机房（`hosting`）的拿掉
- 没有标签的节点（还没扫过、没测到落地 IP、客户端自己套 `/script.js`）照旧只看名称；三条规则可在 `src/core/bestip.js` 的 `BESTIP_OPTIONS` 关掉
- 配置开头注释 `# best-ip 实测：N / M 个节点按实测标签分组（扫描完成于 …）`；换 TOKEN 时还没过期的标签跟着搬（搬失败不影响换 TOKEN，下次实测会补上），删除订阅时一起删

## iPhone：小火箭

小火箭（Shadowrocket）读不了 mihomo 的 `.mrs` 规则集，也不执行覆写脚本，所以节点和分流分开导入：

- **节点**：`/sub/<TOKEN>?format=shadowrocket`（不带参数的旧链接也行，Worker 认得小火箭的 User-Agent）加为小火箭的订阅，Worker 照样合并机场、屏蔽到期的机场。
  Worker 认出小火箭的 User-Agent 时，改给小火箭自己的节点链接（base64 的 URI 列表，写法照 Xboard 给小火箭的订阅，`src/rocket.js`），
  不给 mihomo YAML：小火箭读 YAML 的解析器读不到 `reality-opts`、`client-fingerprint` 等字段时，节点能导入却连不上。
  不加 Xboard 默认的 `tfo=1`（蜂窝网络常丢 TFO 包）。订阅上的 `STATUS=` 行显示合并后的流量与到期日；WireGuard 等小火箭链接写不出的节点略过
- **分流**：`/shadowrocket.conf`（由 `src/renderers/shadowrocket/` 从公共策略生成，`public/shadowrocket.conf` 不进 git），对标 Mihomo 配置：默认代理、自动选择、手动选择，香港 / 日本 / 美国 / 新加坡 / 台湾地区组（按节点名称归组，正则同 Mihomo 配置；同样分两层：「<地区>」默认选「<地区>-自动选择」测速挑最快的；
  要固定用某个节点，在「<地区>」里选「<地区>-节点」再点节点，重连 VPN 不会被测速结果改掉。
  节点另放「<地区>-节点」组，是因为小火箭在同一行混写正则与手写策略时只显示正则筛出的节点，「<地区>-自动选择」会丢，变成固定用第一个节点），
  Google、AI、Apple（都可选 `DIRECT`）、AdBlock（默认 `REJECT`，可改选 `DIRECT` 关闭）与漏网之鱼，测速网址同 Mihomo 配置。
  AI 默认选「台湾」，**订阅里没有台湾节点时手动改选「美国」**（第二项）。不用 fallback 组自动切换：小火箭手册不建议在 fallback / url-test 组里套其他分组。
  DNS 用阿里、腾讯 DoH，失败或超过 2 秒才用系统 DNS（原本只用系统 DNS）。
  AI 规则排在 Google 前面（不然 Gemini 会被 Google 规则抢走、走香港）；Apple 默认走代理。
  隧道不接管 IPv6（`ipv6 = false`，局域网的 IPv6 组播才不会进隧道断掉）；节点不支持 UDP 时拒绝 UDP（`udp-policy-not-supported-behaviour = REJECT`），QUIC 马上退回 TCP，不会直连被墙卡住。
  小火箭不做 AI 链式代理：中转只能在 App 里给节点设「代理通过」（例如把台湾家宽节点的「代理通过」设成「香港」组），配置文件设不了
  规则集用 [blackmatrix7/ios_rule_script](https://github.com/blackmatrix7/ios_rule_script) 的 Shadowrocket `.list`（经 `cdn.jsdmirror.com`），
  与精简版的 bett-rules 不完全相同：没有 HuggingFace 分流，广告只用 blackmatrix7 的 AdvertisingLite，国内用 blackmatrix7 的 China（规则加约 3700 个域名）、`DOMAIN-SUFFIX,cn` 与 `GEOIP,CN` 判断直连。
  先按域名判断，不在表里的才走 `GEOIP`，少在本地解析

地区正则、测速网址与组的顺序取自公共策略（`src/policies/`），跟 Mihomo 配置同步变化；小火箭专属的部分（`[General]`、规则集、测速间隔）在 `src/renderers/shadowrocket/index.js`。

### 从头设置

1. 用非中国区的 Apple ID 在 App Store 购买安装 Shadowrocket
2. iPhone 的 Safari 打开管理页，导入你的订阅（粘贴 TOKEN 或订阅链接），订阅卡片的客户端选「**小火箭**」
3. 按「**导入节点到小火箭**」，跳到小火箭后确认添加订阅。
   也可以手动添加：复制订阅链接，在小火箭首页按右上角「+」，类型选 `Subscribe`，URL 贴上订阅链接后保存
4. 回到管理页，按「**导入分流配置**」，跳到小火箭后在「配置」页点 `shadowrocket.conf` →「使用配置」。
   也可以手动添加：在「配置」页按右上角「+」，贴上 `https://<你的 Worker 地址>/shadowrocket.conf` 并下载，再点它 →「使用配置」
5. 首页的「全局路由」选「**配置**」，打开连接开关，第一次连接时允许添加 VPN 配置
6. 自动更新：
   - 先在系统「设置 → 通用 → 后台 App 刷新」允许 Shadowrocket（自动更新靠后台任务；重启手机或划掉 App 后要等下次打开才恢复）
   - 节点：小火箭「设置 → 自动更新 → 订阅」（小火箭把节点叫「服务器」，「更新服务器」就是更新节点订阅），间隔选 24 小时即可
   - 分流配置**不自动更新**：配置里没写 `update-url`，自动更新只会刷新规则集（`.list`），不会覆盖配置本身，手选结果不会被重置。
     本仓库改了 `shadowrocket.conf` 时，在「配置」页长按或左滑它，删掉后重新按管理页的「导入分流配置」（重新导入后手选结果会回到默认）
   - 规则集：跟着配置更新

导入后如果首页少了节点，或某些节点连不上，可能是该协议的链接写法小火箭读不了。请回报机场的节点类型（略过的节点数在回应标头 `X-MyClash-Skipped`）。

### 开着小火箭时 LocalSend 找不到电脑

以 LocalSend 1.18.2（目前最新）为准。配置已把局域网与组播排除在隧道外，问题不在分流规则。
LocalSend 先用 UDP 组播（`224.0.0.167:53317`）广播自己，收到的一方再向它发 HTTPS 注册请求（TCP 53317），**注册成功才列出设备**（任一方向成功即可）；1 秒内找到任何设备就不再扫描子网。
所以能看到安卓、看不到电脑，是跟电脑之间两个方向的注册都失败了，而安卓那边至少有一个方向是通的。
（1.18.0、1.18.1 会把局域网请求交给系统代理、报 `TLS info not found`，1.18.2 已修，两边都是最新版就不是这个原因。）

先看卡在哪：LocalSend「设置 → 关于 → Debugging → Discovery Debugging」记录了每次发现。`[DISCOVER]` 是本机注册到对方成功，`[DISCOVER/TCP]` 是对方注册到本机。

- 开着小火箭时在 iPhone 上按「Announce」，电脑的 Debugging 页没有出现 iPhone：电脑收不到 iPhone 的组播，或收到后连不上 iPhone
- 开着小火箭时在 iPhone 上手动按扫描（会扫子网）：扫得到电脑，就是组播那一段断了；扫不到，就是 iPhone 连不上电脑的 53317 端口

依序试：

1. iPhone 的 LocalSend 里按 IP 手动添加电脑并加入收藏（路由器给电脑固定 IP）：每次扫描都会先用 TCP 直接探测收藏的设备，不靠组播，最稳
2. 小火箭「设置 → 隧道」关掉「包括所有网络」「包括本地网络」（开了局域网流量全进隧道，隧道只处理 TCP，组播会断）
3. Windows 把当前网络设为「专用」，防火墙允许 LocalSend 入站（扫描也扫不到电脑时查这条）
4. 电脑开着 Clash 的 TUN（精简版开了 `strict-route`）时，临时关掉 TUN 再试一次，排除电脑这边

### 省电设置

**息屏断开、亮屏自动连上**：iOS 不允许 App 监听锁屏，快捷指令也没有「锁屏 / 解锁」触发条件。最接近的做法是用 iOS 自带的 VPN 按需连接：

1. 小火箭「设置 → 按需求连接」：打开，添加规则「Wi-Fi」与「蜂窝网络」，动作都选「连接」。
   **不要**打开「始终开启」：它让 VPN 任何时候都保持连接、断了就自动重连，跟息屏断开省电的目的相反
2. 打开「睡眠时断开」：设备睡眠时断开 VPN；亮屏后有 App 联网，iOS 会按上面的按需规则自动重新连上

限制：小火箭只能响应系统的睡眠指令，息屏后 iOS 不一定马上进入睡眠，有后台流量时也可能被唤醒重连。所以这不是「一锁屏就断」，只是尽量少连。
如果反而频繁断线，例如推送收不到，就关掉「睡眠时断开」。

**只在用某些 App 时开 VPN**：比按需连接更省电。在「快捷指令 → 自动化」新建「App」自动化，选要翻墙的 App（如 Claude、Telegram、X），勾选「已打开」并设为「立即运行」，动作选小火箭的「启动 Shadowrocket」。
再建一个选同一批 App、勾选「已关闭」的自动化，动作选「停止 Shadowrocket」。
用快捷指令控制时，就**不要**同时开按需求连接，两者会互相抢着开关。

**其他省电建议**：

- 全局路由用「配置」，不要用「代理」（全部走节点）
- 不装模块、不开 MitM / 脚本（HTTPS 解密很耗电）
- 配置里的自动测速间隔为 600 秒（小火箭默认值；精简版为 300 秒），不要改小；首页也别开自动测延迟
- 系统「设置 → 电池」里，小火箭的后台耗电主要来自连接时长。用按需连接或快捷指令减少连接时间，比任何参数都有效

## 管理订阅

每个订阅卡片可以「编辑」（名称、机场、前缀、倍率标注、节点筛选）、「换 TOKEN」（旧链接立即失效）、「删除」（使用这个链接的客户端无法再更新）。

**到期屏蔽**：机场返回的 `subscription-userinfo` 标头里 `expire`（到期日）已过，或已用流量（`upload + download`）达到 `total` 的，合并时整个跳过，
不解析节点，流量与到期日也不计入合并后的订阅（否则客户端会把整个合并订阅显示成已到期）；续费或流量重置后下次更新就自动恢复。
资料来自缓存时依缓存里的标头判断。没有提供到期日或总流量（`total=0`）的机场不受影响。

打开「编辑」时读每个机场的缓存（30 分钟内抓过的不再连机场，很快），按「重新检查」才重新连机场；每一列显示：

| 标签 | 说明 |
| --- | --- |
| 正常 | 到期日与剩余天数、已用 / 总流量、资料多久前更新 |
| 即将到期 | 7 天内到期（仍会合并） |
| 已屏蔽 | 已到期或流量用完，合并时自动跳过 |
| 缓存 | 这次连机场失败或太慢，资料来自旧缓存；机场拒绝时附上原因，例如 `HTTP 403：token is error` 表示订阅链接已失效，要到机场复制新链接 |
| 失败 | 抓不到且没有缓存，合并时跳过 |

前缀栏会显示自动识别出的机场名称；新加或改过的链接要保存后才会检查。

管理页清单**只存在这个浏览器里**：Worker 没有管理密码，所以不提供列出所有订阅的功能。换设备、换浏览器或清除浏览器数据后清单会是空的，
但订阅仍然有效。只要手上还有订阅链接（客户端的订阅设置里都有），用以下任一方式就能找回来管理：

- 把订阅链接贴进浏览器网址栏打开
- 在客户端的订阅卡片按「首页」
- 贴到管理页清单下方的输入框

> 链接完全找不到时，到 Cloudflare → **存储和数据库 → Workers KV → `myclash-sub-store`**，`sub:` 开头的每一笔就是一个订阅（内容含名称与机场清单），直接删除即可。

## 注意事项

- **TOKEN 等同密码**：拿到链接的人能用节点，也能编辑或删除订阅。外流时按「换 TOKEN」，旧链接立即失效。
- **抓取失败**：失败且无缓存、已到期或流量用完的机场会被跳过并在配置开头注释原因
  （`# [名称] 失败：…`、`# [名称] 已屏蔽：订阅已于 2026-10-01 到期`、`# [名称] 已屏蔽：流量已用完（50.0 GB / 50.0 GB）`）；
  全部跳过时返回错误，客户端保留上次的配置。
- 合并结果**不含** `proxy-providers`（脚本会报错），保留各机场的 `dns` / `hosts`；完整配置里每个机场的 DNS 与 `hosts` 只用在它自己的节点上。
- 订阅内容由自带的精简 YAML 输出（`src/parse.js` 的 `dumpYaml`，节点一行一个）：比 js-yaml 快 4～6 倍，避免超过 Workers 免费方案每次请求 10 ms 的 CPU 时间。
- **免费额度**个人使用绰绰有余：

  | 项目 | 免费额度（每天） | 用量 |
  | --- | --- | --- |
  | Worker 请求 | 10 万次 | 客户端每次更新订阅算 1 次；打开编辑页也算 1 次（管理页是静态文件，不计） |
  | KV 读取 | 10 万次 | 每次更新读订阅 1 次，加每个机场的缓存各 1 次 |
  | KV 写入 | 1000 次 | 添加、编辑、换 TOKEN；机场缓存每个机场最多每 30 分钟 1 次，加代抓每次每个机场 1 次；开了节点留存且有旧节点要检测的机场，每次更新订阅 1 次 |

  没人使用的旧订阅只占 KV 约 1 KB，不消耗请求。可能超额的情况有两种，都是当天请求失败（台湾时间 08:00 重置，免费方案不会扣款），客户端保留上次的配置：
  - 链接外流被大量请求：按「换 TOKEN」即可止血。
  - Worker 地址外流：添加订阅（`POST /api/subs`）不需要任何凭据，知道地址的人就能反复添加，用完每天 1000 次 KV 写入，换 TOKEN 挡不住，目前也没有内建防护，不要公开 Worker 地址。

  实际用量可在 Cloudflare → Workers → myclash → 指标查看。

## 自动化

| 项目 | 时间 | 内容 |
| --- | --- | --- |
| 代抓订阅缓存 | 每 24 小时，或管理页触发 | `.github/workflows/refresh-cache.yml`，抓不到的机场在日志里按序号给警告，全部抓不到时任务失败 |
| best-ip 实测节点 | 每天 UTC+8 03:47 | `.github/workflows/classify.yml`，没设 `BESTIP_SERVICE_TOKEN` 就跳过 |
| 测试 | PR 与 `main` 有更新时（只改文档不跑） | `pnpm run check`：单元测试 + `wrangler deploy --dry-run` |
| 发布规则快照 | 每天 UTC+8 04:30，或手动 | `.github/workflows/sync-rules.yml`，见上方「规则发布」 |
| 依赖更新 | 每月 1 号 | Dependabot 合成一个 PR，测试通过后自动合并 |
| 部署 | `main` 有更新时 | Cloudflare 自动重新部署 |

## 开发

```bash
pnpm install
pnpm test                # 单元测试（先由 scripts/build-standalone.mjs 生成 public/script.js 与 public/shadowrocket.conf）
pnpm run check           # 单元测试 + wrangler deploy --dry-run
pnpm run preview:local   # 本机预览，见下方
MIHOMO_ALPHA=<mihomo Prerelease-Alpha 路径> SING_BOX=<sing-box 路径> pnpm run verify:config   # 用真实内核检查生成的配置
MIHOMO=… SING_BOX=… pnpm run build:rules --out rules-out           # 本机构建规则快照
MIHOMO=… SING_BOX=… pnpm run verify:rules rules-out                # 校验规则快照
```

设了内核变量时，`pnpm test` 还会跑需要内核的测试，没设就跳过：`MIHOMO_ALPHA`（Prerelease-Alpha）跑 Mihomo `-t`，`SING_BOX` 跑 sing-box check 与无特权冷启动，这两个的版本须与 `config/engines.json` 一致，不一致算失败；`MIHOMO`（正式版，版本见 `scripts/rules/constants.mjs`）与 `SING_BOX` 一起跑规则构建。`verify:config` 走完整的 Worker 流程（本机模拟订阅 → 合并 → best-ip 标签 → AI 链式），对生成的 Mihomo 配置用 Prerelease-Alpha（`MIHOMO_ALPHA`）跑 `mihomo -t`、sing-box 配置跑 `sing-box check`；日志里有 warn / error / deprecated 也算失败；没设或版本不符的内核标为「未验证」并以非零退出。

**本机预览**：`pnpm run preview:local` 在 `http://127.0.0.1:8790/demo.yaml` 提供脱敏的示例订阅源，并用 wrangler dev 的本地模式在 `http://127.0.0.1:8787/`（被占用就往后找）跑真实的 Worker 与管理页：

- KV 放在临时目录，退出即删，不碰 `.wrangler/state` 与线上 KV；不读 `.dev.vars` / `.env`，`GITHUB_REPO`、`GITHUB_TOKEN` 置空，不会查询 GitHub 或触发 Actions
- 在管理页「新建订阅」里把 `http://127.0.0.1:8790/demo.yaml` 当机场订阅贴进去；示例节点只用来验证格式转换，不能联网。也可以贴自己的订阅，由本机 Worker 去抓，只存在这次预览的临时 KV
- 终端输出会把 TOKEN 与网址打码；加 `-- --check` 启动后自检（静态资源 + 示例转换成 YAML / JSON / 小火箭）后退出
- sing-box 配置引用的 `singbox/*.srs` 来自线上 `rules` 分支，首发前本机生成的 sing-box 配置同样下载不到规则集（见「规则发布」）

| 路径 | 说明 |
| --- | --- |
| `GET /sub/<TOKEN>` | 合并后的订阅；`?format=mihomo\|singbox\|shadowrocket\|raw\|auto` 见上方「订阅格式」（旧参数 `?script=lite\|full` 当作 `format=mihomo`）；浏览器网址栏打开时跳到管理页 `/#import=<TOKEN>&format=…` 自动导入 |
| `GET /script.js` | Mihomo 覆写脚本（静态文件，由 `src/standalone/mihomo.js` 打包，与服务端用同一套规划） |
| `GET /script-full.js` | 410：全量版已停用 |
| `GET /shadowrocket.conf` | 小火箭分流配置（静态文件） |
| `GET /api/meta` | 管理页公共选项：`{ formats, chainRegions, engines }`（`engines` 是生成配置对照的内核版本，不代表已在客户端实测） |
| `POST /api/subs` | 添加：`{ name, prefixMode: "name"\|"index"\|"none", rateTag: true, excludeRate: 2 \| null, aiChainGroups: ["台湾"], sources: [{ name, url, exclude: ["原本的节点名称"], excludeRate?: 3 \| null, aiChain: ["原本的节点名称"] }] }`（全局 `excludeRate`：倍率 ≥ 这个值的节点不导入；机场的 `excludeRate`：没有这个键就跟随全局，`null` 为不限；`exclude`：这个机场不导入的节点） |
| `POST /api/subs/lookup` | 一次查多个 TOKEN：`{ tokens: [...] }`（最多 50 个，查不到的不返回） |
| `GET` / `PUT` / `DELETE /api/subs/<TOKEN>` | 查找、编辑、删除 |
| `GET /api/subs/<TOKEN>/sources` | 每个机场的状态与原本的节点（未筛选），跟合并订阅用同一份缓存；`?refresh=1` 不用新鲜缓存、重新连机场：`{ checkedAt, chainRegions, sources: [{ url, name, error, directError, cachedAt, fetchedAt, info: { upload, download, total, expire }, blocked: null \| "expired" \| "exhausted", nodes: [{ name, rate, regions }] }] }`；`cachedAt` 有值表示这次连机场失败或太慢、用的是旧缓存，`rate` 为 null 表示没标倍率 |
| `POST /api/subs/<TOKEN>/rotate` | 换新 TOKEN |
| `POST /api/subs/<TOKEN>/refresh` | 触发代抓缓存（需 `GITHUB_TOKEN`，1 分钟限一次） |
| `GET /api/rules` | 规则发布状态：`{ run: { status, conclusion, event, createdAt, url } \| null, updated: { at, message, url } \| null, canTrigger }`（「发布规则快照」最近一次执行，与 `rules` 分支 `manifest.json` 最后一次更新的提交；只读 GitHub API，不触发 Actions；在 KV 存 5 分钟；没设 `GITHUB_REPO` 时返回 501） |
| `POST /api/subs/<TOKEN>/sync-rules` | 触发「发布规则快照」（需 `GITHUB_TOKEN`，10 分钟限一次） |

| 文件 | 说明 |
| --- | --- |
| `src/worker.js` | 路由、订阅输出、管理 API |
| `src/clients/detect.js` | `format` / `script` 参数与 User-Agent → 输出格式 |
| `src/core/` | 公共规划：节点过滤与命名、分组、AI 链式、best-ip、hosts、规划自检（`planner.js` 的 `createPlan`） |
| `src/policies/` | 策略数据：地区正则、分流组、规则顺序、规则源、测速网址、DNS |
| `src/renderers/mihomo/`、`src/renderers/singbox/`、`src/renderers/shadowrocket/` | 各格式的渲染器（sing-box 见 [docs/singbox.md](docs/singbox.md)） |
| `src/standalone/mihomo.js` | 独立覆写脚本的入口（打包成 `/script.js`） |
| `src/parse.js` | 订阅解析、倍率提取、流量与到期日、合并、YAML 输出 |
| `src/rocket.js` | 小火箭的节点链接 |
| `src/cache.js` | 代抓缓存的 KV 键名 |
| `src/bestip.js` | best-ip 实测标签：KV 键名、节点指纹、结果精简与挂标签 |
| `config/engines.json` | 生成配置对照的内核版本，只有预发布版：Mihomo Prerelease-Alpha 的提交号（`mihomo`）、sing-box（`singbox`）。规则构建用的内核版本在 `scripts/rules/constants.mjs` |
| `public/index.html` | 管理页 |
| `public/script.js`、`public/shadowrocket.conf` | 生成物（不进 git），由 `scripts/build-standalone.mjs` 离线生成，`pnpm test` 与 wrangler 构建前自动执行 |
| `scripts/build-rules.mjs`、`scripts/verify-rules.mjs`、`scripts/rules/` | 构建与校验规则快照（`rules` 分支的内容） |
| `scripts/verify-config.mjs` | 用真实内核检查生成的配置 |
| `scripts/local-preview.mjs` | 本机预览 |
| `scripts/refresh-cache.mjs` | GitHub Actions 代抓脚本 |
| `scripts/classify.mjs` | GitHub Actions 交 best-ip 实测、写 `res:<TOKEN>`（接口见 `docs/bestip-interface.md`） |
| `scripts/cloudflare.mjs` | 上面两个脚本共用的 Cloudflare KV API |

提交信息遵循 [Conventional Commits](https://www.conventionalcommits.org/zh-hans/v1.0.0/)。

## 致谢

- [AIsouler/MyClash](https://github.com/AIsouler/MyClash)：覆写脚本
- [Kwisma/cf-SubCloud](https://github.com/Kwisma/cf-SubCloud)：架构参考
- [SukkaW/Surge](https://github.com/SukkaW/Surge)：Reject Base 广告与跟踪域名集（含小米反诈）
