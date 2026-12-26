# 功能与来源对照

本仓库输出的配置由三层组成，每层的功能来自不同地方：

```
机场订阅 ──► Worker 合并（全部是本仓库写的）
          ──► 公共规划 + 各格式渲染器（策略取自 AIsouler/MyClash 原版脚本，本仓库移植并修改）
          ──► 规则集（bett-rules、Sukka 等第三方数据，客户端自己下载）
```

来源标记：

| 标记 | 含义 | 在哪里改 |
| --- | --- | --- |
| **上游** | [AIsouler/MyClash](https://github.com/AIsouler/MyClash)（MIT）原版脚本就有的策略，本仓库照搬到本地代码 | `src/policies/`、`src/core/` |
| **本仓库** | 本仓库新增或改过 | Worker：`src/`；分组与规则：`src/policies/`、`src/core/`；各格式写法：`src/renderers/` |
| **数据** | 第三方数据，本仓库只是引用或转换格式 | 见文末「第三方数据」 |

不再每天抓上游脚本套补丁：策略直接写在本仓库（`src/policies/` 的数据 + `src/core/planner.js` 的规划），Mihomo、sing-box、小火箭与独立脚本 `/script.js` 共用同一份；上游有值得跟进的改动时手动移植。下表最后一列的补丁函数名是旧版（`scripts/sync-scripts.mjs`）的叫法，留着方便对照 git 历史。

## 1. Worker：合并订阅（全部是本仓库写的）

| 功能 | 说明 | 位置 |
| --- | --- | --- |
| 合并订阅 | 多个机场订阅合成一个链接，节点取并集，流量加总（有限量机场时只加限量的，不限量的不计入）、到期日取最早 | `src/parse.js` |
| 缓存 | 每个机场一份 KV 缓存，30 分钟内直接用；更旧的才连机场，最多等 2.5 秒，超时先用旧缓存、背景更新 | `src/worker.js` |
| 代抓缓存 | 机场屏蔽 Cloudflare（HTTP 403）时由 GitHub Actions 每 24 小时代抓，写进 KV | `scripts/refresh-cache.mjs` |
| 节点留存 | 每个机场可选开启：从订阅里消失的节点保留在 KV，更新订阅时做 TCP 检测，连得上才返回，3 天连不上剔除 | `src/retention.js` |
| 到期屏蔽 | `subscription-userinfo` 显示已到期或流量用完的机场整个跳过，流量、到期日不计入 | `src/parse.js` |
| 节点前缀 | 机场简称（文件名 / 域名缩写）、S1/S2 编号或不加前缀；简称与自定义名称都去掉会让脚本误删、误分组的字（直接拿打包进 Worker 的覆写脚本正则核对，上游加词不用改代码），自定义名称去光了用编号 | `src/parse.js`、`src/worker.js` |
| 倍率标注 | 认得 `2x`、`×1.5`、`2倍` 等写法，统一改成 `前缀 \| 2x \| 原名`，1 倍不标 | `src/parse.js` |
| 去重 | 除名称外设置完全相同的节点只留第一个，信息节点不参与比较 | `src/parse.js` |
| 节点筛选 | 全局 / 每个机场的倍率门槛，再逐个排除节点；被排除节点的 `dialer-proxy` 依赖者一并去掉 | `src/parse.js`、`public/index.html` |
| 服务端生成配置 | `?format=mihomo\|singbox\|shadowrocket\|raw\|auto`（旧 `?script=lite\|full` 当作 `mihomo`）；显式参数优先于 User-Agent，不写 `format` 等同 `auto`，冲突返回 400 | `src/worker.js`、`src/clients/detect.js` |
| AI 链式代理（传参） | 订阅记录里存勾选的节点与整组；输出时给节点加 `myclash-ai-chain` 标记、整组放进 `config['myclash-ai-chain-groups']`，规划读完就删 | `src/worker.js`、`src/core/chain.js` |
| best-ip 实测标签（传参） | GitHub Actions 每天交 best-ip 实测，结果精简后存 KV `res:<TOKEN>`；输出时按名称（对不上按指纹）给节点挂 `_bestip`，规划读完就删 | `scripts/classify.mjs`、`src/bestip.js`、`src/core/bestip.js` |
| 自动导入 | 浏览器打开订阅链接或按客户端「首页」跳到管理页并导入 | `src/worker.js`、`public/index.html` |
| 多种格式 | 输入认得 mihomo / Clash YAML 与 base64 的 ss / vmess / vless / trojan / hysteria2；输出 Mihomo YAML、sing-box JSON（[docs/singbox.md](docs/singbox.md)）、小火箭节点链接、原始订阅 | `src/parse.js`、`src/renderers/` |
| 节点统计 | 回应标头分开给来源节点、实际输出节点（不含直连与链式复制品）、目标内核收不下（协议不支持或参数有误）与规划时去掉的数量；输出 0 个节点时报错。Mihomo 与 sing-box 都先逐个检查节点，坏节点只跳过自己，不会让整份配置被拒收（`src/core/compat.js`、`src/renderers/mihomo/compat.js`） | `src/worker.js` |
| 精简 YAML 输出 | 自带 `dumpYaml`，比 js-yaml 快 4～6 倍，不超过免费方案 10 ms CPU | `src/parse.js` |
| 保留机场 DNS | 合并结果保留各机场的 `dns` / `hosts`，交给脚本挑出节点域名要用的私有 DNS（见 3.1） | `src/parse.js` |

## 2. 策略组与节点（公共规划）

### 2.1 上游原有

| 功能 | 说明 |
| --- | --- |
| 节点清理 | 去掉零宽 / 不可见字符、补地区国旗、去重；剔除名称含「官网、剩余、到期、群…」的信息节点；设置不同但补国旗后重名、或与组名 / 内置策略同名的节点加编号保留；`dialer-proxy` 的目标改名时跟着改，目标不存在、被过滤或成环时整条剔除，不改成直连，以免暴露真实 IP |
| 地区组 | 香港、日本、美国、新加坡、台湾，按名称正则归组，各带「<地区>-自动选择」 |
| 倍率组 | 低倍率节点、高倍率节点（按名称里的倍率字样） |
| 家宽节点组 | 名称含家宽、住宅、原生 IP、ISP 等 |
| 其他节点组 | 不属于任何地区的节点 |
| 基础组 | 手动选择、自动选择 |
| 分流组 | 原版精简脚本：Google、AI、Telegram、Steam、AdBlock（原版全量脚本另有 FCM、YouTube、Netflix 等十几个，本仓库已不提供；本仓库改动后见下表） |
| 默认代理 / 漏网之鱼 / GLOBAL | 未命中分流规则的海外流量走「默认代理」，最后兜底走「漏网之鱼」 |
| 直连组 | 双栈、IPv4优先、IPv6优先、仅IPv4、仅IPv6 五个 direct 节点 |
| 开关 | 原版脚本开头的 `ruleOptionsEnable`（极简模式、过滤倍率、自定义节点等）没有移植，输出固定为默认值对应的配置；屏蔽代理 QUIC 固定打开 |
| 其他设置 | Mihomo：`mixed-port: 7890`（监听所有地址，`lan-allowed-ips` 只接受回环、私网、链路本地来源，`src/policies/lan.js`）、TCP 保活（`keep-alive-idle: 300`、`keep-alive-interval: 60`）、`unified-delay`、`tcp-concurrent`、`find-process-mode: strict`、`store-selected`、`store-fake-ip`、NTP（阿里云）、TUN（`stack: mips`、`congestion-controller: bbr3`（只对 mips 栈生效）、`auto-route`、`strict-route`、`auto-redirect`、劫持 53 端口）、zashboard 面板（`src/renderers/mihomo/index.js`）。sing-box 的对应设置见 [docs/singbox.md](docs/singbox.md) |

### 2.2 本仓库的改动

| 改动 | 原版 | 现在 | 补丁函数 |
| --- | --- | --- | --- |
| 通用测速 | Apple 测速网址，自动选择组 600 秒 | `connectivitycheck.gstatic.com/generate_204`，自动选择组 300 秒 | `setBaseTestOption` |
| 分流组测速 | 全部共用通用测速网址 | 各用自己服务的网址（数据：Bettbox 服务检测）；AI 用 `api.anthropic.com/v1/models`，NovelAI 用生图 API `image.novelai.net/ai/generate-image`，Telegram 用 `api.telegram.org`；不用 Cloudflare 边缘直接回应的 `/cdn-cgi/trace`（Twitter、Crypto、EHentai 改用源站 API），Meta、PikPak、Patreon 补上 API 测速网址 | `TEST_URLS`、`patchScript` |
| 台湾组测速 | 通用测速网址 | 同 AI 组，按 Claude 连通性挑节点 | `addRegionTestUrls` |
| 直连组测速与默认 | 通用测速网址，默认「双栈」 | vivo 测速网址（有 IPv6 地址），默认「IPv6优先」 | `addDirectTestUrl` |
| HuggingFace | 在「AI」组里 | 用 bett-rules `huggingface` 规则集抢先分到「默认代理」 | `patchScript` |
| AI 默认选择 | 美国 | 台湾，没有台湾节点选美国 | `patchScript` |
| 分流组「直连」 | 只有 Apple、Steam 等少数几个 | AdBlock 以外全部都有 | `directForAllServices` |
| Apple 组 | 只有全量版有 | 也有 | `addAppleGroup` |
| Telegram、Steam 组 | 有 | 去掉，流量按其余规则走 | `removeGroups` |
| NovelAI 组 | 在「AI」组里（category-ai-!cn） | 新增「NovelAI」分流组，排在「AI」前面；域名取自 bett-rules 的 `category-ai-!cn.list`（bett-rules 没有单独的 novelai 规则集），图标 `public/icons/NovelAI.svg` | `addNovelAiGroup` |
| Google 与 AI 的先后 | Google 在前，Gemini、AI Studio、NotebookLM 等被 google 规则集抢走 | AI 在前，这些走「AI」；小火箭原本就是这个顺序 | — |
| IPv6 节点组 | 无 | 只看入口：收本机能用 IPv6 连上（server 是 IPv6 地址，或每天从各运营商视角查到域名都有 IPv6 地址）的节点，落地有没有 IPv6 不管；组里的节点设 `ip-version: ipv6`（只用 IPv6 连）。附自动选择组，图标 `public/icons/IPv6.svg` | `addIpv6Group` |
| 默认选自动选择 | 地区组默认选第一个节点，默认代理默认选第一个地区 | 地区组默认「<地区>-自动选择」，默认代理默认全局「自动选择」 | `defaultToAuto` |
| 固定组的选项 | 「默认代理」没有「直连」，「漏网之鱼」没有手动 / 自动选择 | 「默认代理」末尾加「直连」，「漏网之鱼」加「手动选择」「自动选择」；默认选择不变（sing-box 相同，小火箭原本就有） | `planGroups` |
| 自动选择组排除 | 只排除 DIRECT | 另排除 HTTP / SOCKS5、高倍率与「勿跑大流量」节点；排除后为空的组不排除 | `excludeFromAutoGroups` |
| AI 链式代理 | 无（上游的链式代理只给自定义节点用） | Worker 传入的节点与整组（有实测标签时只取实测家宽）各复制一份（🔗 开头），复制品经新增的「AI链式代理」组中转、放进「<地区>-链式」组；原节点不动，中转组连不到复制品，不会绕回 | `addAiChain` |
| 实测分组 | 地区组、家宽节点组只看名称 | 有 best-ip 实测标签时：地区以实测落地国家为准；家宽加上实测住宅 / 移动网络、拿掉实测机房。没有标签照旧 | `addBestIp` |
| 日志级别 | info | warning | `reduceMemory` |
| 本机代理核心直连 | 无 | xray / sing-box 进程最先直连 | `reduceMemory` |
| sniffer | 关闭 | 开启，嗅探 HTTP / TLS / QUIC，用域名匹配规则并按域名重新解析目标地址（HTTP 只匹配不改地址）；不嗅探局域网与保留地址，跳过向日葵、小米设备 | `addSniffer` |
| TUN UDP NAT | 不写 | 也不写：mihomo v1.19.10 起（sing-tun 6649386）各协议栈的 UDP 总是端点无关 NAT，`endpoint-independent-nat` 只声明、不读取，游戏、P2P、语音的 NAT 类型由内核保证 | `addEndpointIndependentNat`（已删） |
| 屏蔽代理 QUIC | 默认关闭 | 打开：非国内目标的 UDP 443 拒绝，浏览器马上退回 TCP。Helium 实测（新加坡 Trojan 节点）允许时 h3 一次没连上，Google 首字节 572–1294 ms → 586–621 ms，YouTube 首页 DOMContentLoaded 平均 2.01 s → 1.77 s | `blockProxyQuic` |
| 测速状态码 | 任何状态码都算通 | 测速网址是 `generate_204` 的组要求回 204，劫持页、认证页回的 200 不算通 | `addExpected204` |
| 广告规则 | category-ads，排在所有规则最前面 | Sukka Reject Base（域名转 mrs + 关键词 / 通配 / IP 的 classical 规则集）与 Sukka 的 PCDN 清单，排在「私有网络直连」之后、国内直连之前 | `useSukkaReject`、`adBlockAfterPrivate` |
| 国内域名兜底直连 | 只有 `geolocation-cn` 直连，B 站、腾讯、阿里、京东、字节等域名缺失（上游转换丢了 v2fly `include:xxx @-!cn` 的子列表，见 [meta-rules-dat#180](https://github.com/MetaCubeX/meta-rules-dat/issues/180)），浏览器安全 DNS 解析到海外 CDN 时落到「漏网之鱼」 | `geolocation-!cn` 之后加 `RULE-SET,cn,直连` | `addCnDirect` |
| 零散规则的写法 | 逐条写 `PROCESS-NAME`、`DOMAIN`、`DOMAIN-SUFFIX` | Mihomo：相邻、同目标的零散规则（两条以上）收成 `type: inline` 规则集，rules 里只留一条 `RULE-SET`（`process-直连`、`domain-直连`、`domain-AI`，规则 35 条 → 28 条）；sing-box：相邻、同动作的规则合成一条（34 条 → 19 条，见 [docs/singbox.md](docs/singbox.md)）。命中结果不变 | `inlineRuleRuns`、`mergeAdjacentRules` |
| 规则集下载 | 不写 `proxy`，下载按路由规则走 | 本仓库 `rules` 分支的规则集（国内镜像）写 `proxy: DIRECT`，冷启动不再经「漏网之鱼」绕境外节点；bett-rules 的照旧。sing-box 的规则集全部经 `http_clients` 直连下载 | `withDirectMirror` |
| DNS 引导 | 见第 3 节 | 见第 3 节 | `useDohBootstrap` |

## 3. DNS

### 3.1 现在输出的设置

机场的 `dns` 里没有节点专用 DNS 时，Mihomo 配置输出的 `dns` 与 `hosts` 就是下面这样（`src/renderers/mihomo/dns.js`）；行尾注释是来源。sing-box 没有 `nameserver-policy` 这套写法，改用 DNS 规则实现同样的分流，见 [docs/singbox.md](docs/singbox.md)：

```yaml
dns:
  enable: true                       # 上游
  ipv6: true                         # 上游
  use-hosts: true                    # 上游
  use-system-hosts: true             # 上游
  cache-algorithm: arc               # 上游
  enhanced-mode: fake-ip             # 上游
  fake-ip-range: 198.18.0.1/15       # 上游
  fake-ip-range6: 2001:2::1/48       # 上游
  fake-ip-filter-mode: rule          # 本仓库：规则模式（mihomo v1.19.19 起），命中结果同上游黑名单
  fake-ip-filter:                    # 上游：这些域名回真 IP
    - RULE-SET,private,real-ip
    - RULE-SET,fakeip_filter,real-ip
    - RULE-SET,cn,real-ip
    - MATCH,fake-ip
  default-nameserver:                # 本仓库（原版：114 明文 + 阿里 DoT + 腾讯 DoH）
    - https://223.5.5.5/dns-query#DIRECT
    - https://1.12.12.12/dns-query#DIRECT
  proxy-server-nameserver:           # 本仓库（原版：114 明文 + 阿里 DoT + doh.pub）
    - https://223.5.5.5/dns-query#DIRECT
    - https://1.12.12.12/dns-query#DIRECT
  nameserver:                        # 上游
    - 1.1.1.1#默认代理
    - https://dns.google/dns-query#默认代理
  nameserver-policy:                 # 上游
    '*': system                      # 单标签名（如内网主机名）
    rule-set:private: system
    rule-set:douyin: [180.184.1.1#DIRECT, 180.184.2.2#DIRECT]
    rule-set:cn: [223.5.5.5#DIRECT, 119.29.29.29#DIRECT]
  direct-nameserver: [223.5.5.5#DIRECT, 119.29.29.29#DIRECT]   # 上游
  direct-nameserver-follow-policy: true                         # 上游
hosts:                               # 上游；本仓库删掉了用不到的 doh.pub
  dns.google: [8.8.8.8, 8.8.4.4]
  services.googleapis.cn: services.googleapis.com   # Google Play 下载
  +.mcdn.bilivideo.com: [0.0.0.0]                   # 以下 4 条屏蔽 B 站 PCDN
  +.mcdn.bilivideo.cn: [0.0.0.0]
  +.edge.mountaintoys.cn: [0.0.0.0]
  +.h2.smtcdns.net: [0.0.0.0]
```

机场订阅自带 DNS 时，上游还会多做两件事（Worker 合并时保留了机场的 `dns` / `hosts`，所以拿得到）：

- `proxy-server-nameserver-policy`：从机场 `dns` 里挑出解析节点域名用的私有 DNS（阿里、腾讯、Google 等公共 DNS 不算），只用在节点域名上；机场 `fake-ip-filter` 里跟节点域名有关的条目原样放进 domain 行为的 inline 规则集 `fakeip-filter-nodes`，在 `fake-ip-filter` 里按 `real-ip` 引用（排在 `MATCH,fake-ip` 前面）
- 机场 DNS 是本机监听的写法时，直接按机场 `hosts` 改写节点 server；TLS 节点没写 SNI 的，补上原域名

多个机场时（本仓库），每个机场的 `dns` / `hosts` 只用在自己的节点上：机场写的通配域名展开成它自己的节点域名，没有私有 DNS 的机场照旧用阿里、腾讯 DoH。原始订阅（`format=raw`）仍输出合并后的一份 `dns` / `hosts`。

### 3.2 每种查询用哪个 DNS

| 查询 | 用哪个 | 经过 |
| --- | --- | --- |
| 单标签名（如内网主机名）、私有域名（`rule-set:private`） | 系统 DNS | 直连 |
| 国内域名（`rule-set:cn`，约 10.7 万条），系统查到就回真 IP | 阿里 `223.5.5.5`、腾讯 `119.29.29.29`（UDP） | 直连 |
| 抖音 | 火山引擎 `180.184.1.1`、`180.184.2.2` | 直连 |
| 其他域名，系统来查 | 不查，直接回假 IP；连接按域名走规则，走代理时由节点那边解析 | — |
| 其他域名，规则走到 IP 规则还没命中（见第 5 节） | Cloudflare `1.1.1.1`、Google DoH | 经「默认代理」 |
| 规则判为直连的连接，要拿真实 IP | 跟 `nameserver-policy` 一样（`direct-nameserver-follow-policy`），没命中就用阿里、腾讯 UDP | 直连 |
| 节点的服务器域名 | 机场的私有 DNS（有的话），否则阿里、腾讯 DoH | 直连 |
| DNS 服务器本身的域名（`dns.google`） | 先查 `hosts`（写死了 IP）；查不到才用 `default-nameserver` | 直连 |
| 浏览器安全 DNS、App 自带 DoH、直接连 IP | sniffer 从 TLS / HTTP / QUIC 里取出域名再走规则，目标地址按域名重新解析（同上面几行），不用浏览器查到的 IP | 按规则 |

### 3.3 本仓库改了什么、为什么

- `default-nameserver` / `proxy-server-nameserver` 改成两个 DoH：原版 114 明文总是先回，DoT / DoH 连接还没建好就被取消，每次记一条 `dial DIRECT ... operation was canceled`，测速时节点域名集中解析就成簇刷屏。DoH 连接可复用，本机实测同样 120 次查询，warning 由 18 条降到 0，中位延迟 48 ms → 18 ms（`useDohBootstrap`）
- 删掉 `hosts` 里的 `doh.pub`：只有原版的 `proxy-server-nameserver` 用它，改成用 IP 的 DoH 后用不到了（`useDohBootstrap`）
- 开启 sniffer（`addSniffer`）：`force-dns-mapping`、`parse-pure-ip`，`override-destination: true`（目标地址换成嗅探到的域名，由 mihomo 按规则重新解析。浏览器安全 DNS 经代理查询，B 站等国内站拿到海外 CDN 的 IP，原样直连时实测 B 站首页 DOMContentLoaded 0.6 s → 60 s；HTTP 的 Host 头不可靠，只匹配不改地址），跳过 `Mijia Cloud`、`+.push.apple.com`、`dlg.io.mi.com`、`+.oray.com`（SNI 与实际服务器不符），`skip-dst-address` 排除局域网与保留地址（用 IP 连 NAS 时 SNI 常是公网域名，改地址会绕到公网）

国内 DNS（`nameserver-policy`、`direct-nameserver`）沿用原版的 UDP：一个包就回，取消也不会记 warning，换成 DoH 只多一点防运营商劫持 53 端口的好处。

## 4. 规则集

Mihomo 配置里的远程规则集除 `sukka-reject-classical`（text）外都是 `format: mrs`，全部 `interval: 86400`（每天更新）：全部经本仓库 `rules` 分支的国内镜像 `cdn.jsdmirror.com` 下载，写 `proxy: DIRECT` 直连（bett-rules 的 mrs 由规则快照原样镜像成 `rules/<规则源 ID>.mrs`，渲染器改写下载地址；首次启动不依赖节点）。表末的 inline 规则集由渲染器生成，内容直接写在配置里，不用下载。大小为 2026-11 的约值。sing-box 配置里每个规则集都换成 `rules` 分支上的 `singbox/<规则源 ID>.srs`（由同一份 mrs 解码后转换，见 README「规则发布」）。

| 规则集 | 内容 | 用途 | 来源 |
| --- | --- | --- | --- |
| `private`、`private_ip` | 私有网络 | 直连；DNS 交给系统 | 上游（数据：bett-rules） |
| `geolocation-cn` | 国内常用域名，约 5,400 条、34 KB | 直连 | 上游（数据：bett-rules） |
| `cn` | 国内域名大表（含 `.cn` 与 dnsmasq-china-list），约 10.7 万条、500 KB | **只用于 DNS**：`fake-ip-filter`、`nameserver-policy` | 上游（数据：bett-rules） |
| `games_cn`、`synology`、`apple_cn`、`microsoft_cn` | 国内可直连的游戏下载、群晖、苹果、微软 | 直连 | 上游（数据：bett-rules） |
| `geolocation-!cn` | 海外域名，约 3.5 万条、220 KB | 默认代理 | 上游（数据：bett-rules） |
| `cn_ip` | 国内 IP | 兜底直连 | 上游（数据：bett-rules） |
| `fakeip_filter` | 不能给假 IP 的域名（NTP、连通性检测等） | DNS | 上游（数据：bett-rules） |
| `douyin` | 抖音 | DNS 走火山引擎 | 上游（数据：bett-rules） |
| 各分流组的 geosite / geoip | Google、AI、Telegram… | 对应分流组 | 上游（数据：bett-rules） |
| `huggingface` | HuggingFace | 默认代理（抢在 AI 前面） | **本仓库**（数据：bett-rules） |
| NovelAI 规则（非规则集） | `category-ai-!cn.list` 里 NovelAI 的域名（目前是 `+.novelai.net`），写成 `DOMAIN-SUFFIX` 规则 | NovelAI（抢在 AI 前面） | **本仓库**写在 `src/policies/services.js`（数据：bett-rules） |
| `sukka-reject` | Sukka Reject Base 的域名集 `domainset/reject`，加上 `non_ip/reject` 与 `non_ip/reject-no-drop`（PCDN）里的 DOMAIN / DOMAIN-SUFFIX，约 14.8 万条；转成 mrs 约 1.4 MB | AdBlock（默认 REJECT） | **本仓库**每天由「发布规则快照」用 mihomo 转换，放 `rules` 分支（数据：Sukka） |
| `sukka-reject-classical` | 同上两份 non_ip 清单里 mrs 放不下的：约 146 条关键词（`adserver`、`umeng`、`admob`…）、22 条通配（`ads-*.tiktok.com`）、51 条 IP 段；classical 文本，约 7 KB | AdBlock，规则带 `no-resolve` | **本仓库**每天由「发布规则快照」生成，放 `rules` 分支（数据：Sukka） |
| `process-直连`、`domain-直连`、`domain-AI`（inline，只在 Mihomo） | 规划里相邻、同目标的零散规则：xray / sing-box 进程 4 条；`fsend.cn` 等 3 个直连域名；`cdn.usefathom.com`、`intercom.io` 等 3 个 AI 域名 | 直连 / AI | **本仓库**：渲染时由 `inlineRuleRuns` 生成，原来的规则逐条写（上游） |
| `fakeip-filter-nodes`（inline，只在 Mihomo） | 机场 `fake-ip-filter` 里跟节点域名有关的条目，原样照抄；机场没有这类条目时不生成 | DNS：`fake-ip-filter` 里回真 IP | 上游；**本仓库**改成 inline 规则集 |

原版的 `category-ads`（约 15 KB）被换掉，不再下载。

Sukka 的清单没有全取：

- 不取 `non_ip/reject-drop`：里面有极光（jpush）、个推（getui）等推送 SDK，屏蔽后国内 App 会收不到通知
- 不取 `ip/reject`：大多是运营商劫持「查无此域名」时回的 IP（本配置用公共 DNS，碰不到）与僵尸网络控制端 IP，跟广告无关；其中的 IP-ASN 规则 mrs 也放不下
- 不取 `domainset/reject_extra`：多 8 万条，误杀风险更高

`sukka-reject-classical` 里有 IP 规则，又排在国内直连前面，所以规则带 `no-resolve`：只拦本来就是 IP 的连接，不会让每个域名连接走到这里都先解析一次。

Sukka 也拦部分 AI 与 Google 的遥测域名（如 `statsig.anthropic.com`、`bzr.openai.com`、`gvt2.com`），AdBlock 排在 AI 规则前面，这些一定会被拒绝。碰到 App 异常时，把 AdBlock 组改选 `PASS` 试试。

## 5. 规则顺序

从上到下匹配，括号是来源：

1. xray / sing-box 进程 → 直连（本仓库）
2. `private` → 直连（上游）
3. `sukka-reject`、`sukka-reject-classical`（`no-resolve`）→ AdBlock（本仓库：换了规则集，也从分流规则搬到这里）
4. `geolocation-cn`、`games_cn`、`games_download_cn`、`synology`、`nvidia_cn`、`apple_cn`、`microsoft_cn` 与几个固定域名 → 直连（上游）
5. 屏蔽代理 QUIC：非国内目标的 UDP 443 → REJECT（上游规则，默认关闭，本仓库打开）
6. `huggingface` → 默认代理（本仓库）
7. 各分流组域名规则，依序为 NovelAI、AI、Google、Apple（上游；本仓库把 Google 移到 AI 后面）
8. `geolocation-!cn` → 默认代理（上游）
9. `cn` → 直连（本仓库）
10. `cn_ip`、`private_ip` → 直连（上游）
11. 各分流组 IP 规则（上游）
12. `MATCH` → 漏网之鱼（上游）

顺序定义在 `src/policies/rules.js` 的 `orderRules`，Mihomo、sing-box 共用。渲染时相邻、同目标的规则会合并，顺序与命中结果不变：Mihomo 把第 1 条的进程、第 4 条的固定域名、第 7 条里 AI 的几个域名各收成一个 inline 规则集（见第 4 节表末）；sing-box 把相邻、同动作的规则合成一条（见 [docs/singbox.md](docs/singbox.md)）。

第 10 条起是 IP 规则：域名走到这里还没命中，mihomo 会先解析出 IP（sing-box 在同一位置插入 `resolve` 动作）。`cn` 里的域名经阿里、腾讯解析，很快；两张表都没有的域名经「默认代理」查 Cloudflare（`1.1.1.1`）/ Google DoH，第一次访问会慢一点，之后有缓存。

## 6. iPhone 小火箭（本仓库）

节点：`/sub/<TOKEN>?format=shadowrocket`，或小火箭（User-Agent 含 `Shadowrocket`）不带参数拿 `/sub/<TOKEN>` 时，Worker 把合并后的节点转成小火箭自己的节点链接（`src/rocket.js`，写法照 Xboard，不加 `tfo=1`），不给 mihomo YAML。

`/shadowrocket.conf` 由 `src/renderers/shadowrocket/` 从公共策略生成（地区正则、测速网址、组的顺序与 Mihomo 配置相同）：地区组两层（默认「<地区>-自动选择」，可改选「<地区>-节点」手选；正则组不混写手写策略，小火箭混写会丢掉手写项）、Google、AI、Apple、AdBlock（`REJECT` / `DIRECT`）、漏网之鱼；AI 默认台湾，没有台湾节点时手动改选美国（不用 fallback 组套分组）。DNS 用阿里、腾讯 DoH，系统 DNS 兜底。AI 规则排在 Google 前（防 Gemini 被 Google 规则抢走），Apple 默认走代理；`ipv6 = false`（排除路由只写得了 IPv4，局域网 IPv6 组播才不进隧道）、`udp-policy-not-supported-behaviour = REJECT`（对应 Mihomo 配置拒绝走代理的 QUIC）。规则集用 blackmatrix7 的 Shadowrocket `.list`（小火箭读不了 mrs），国内直连加 China 规则与域名集，没有 HuggingFace、NovelAI 分流，不做 AI 链式代理。

## 7. 自动化（本仓库）

| 流程 | 内容 |
| --- | --- |
| 发布规则快照（每天 UTC+8 04:30） | 构建 Sukka 规则集与每个规则源的 sing-box `.srs`，内核回读、跟上一版比数量，通过才推到 `rules` 分支；上一版存 `rules-previous`，可手动 restore 回滚，回滚期间暂停定时发布（见 README「规则发布」） |
| 代抓订阅缓存（每 24 小时） | 非 Cloudflare IP 代抓机场订阅写进 KV |
| best-ip 实测节点（每天 UTC+8 03:47） | 每个合并订阅交 best-ip 实测落地标签，写进 KV `res:<TOKEN>` |
| 测试 | PR 与 `main` 有更新时跑 `pnpm run check`（单元测试与 `wrangler deploy --dry-run`） |
| 依赖更新 | Dependabot 每月合成一个 PR，测试通过自动合并 |

## 第三方数据

| 来源 | 用在哪里 | 许可 |
| --- | --- | --- |
| [AIsouler/MyClash](https://github.com/AIsouler/MyClash) | 分组与规则策略的来源、图标 | MIT（`licenses/AIsouler-MyClash.txt`） |
| [appshubcc/bett-rules](https://github.com/appshubcc/bett-rules) | Sukka 以外的全部 mrs 规则集 | 见原仓库 |
| [Bettbox](https://github.com/appshubcc/Bettbox) | 分流组测速网址（服务检测） | 见原仓库 |
| [SukkaW/Surge](https://github.com/SukkaW/Surge)（ruleset.skk.moe） | `sukka-reject` 广告、跟踪、小米反诈域名 | AGPL-3.0（数据） |
| [blackmatrix7/ios_rule_script](https://github.com/blackmatrix7/ios_rule_script) | 小火箭规则集 | 见原仓库 |
| [Kwisma/cf-SubCloud](https://github.com/Kwisma/cf-SubCloud) | Worker 架构参考 | 见原仓库 |
