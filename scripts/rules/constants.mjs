// 规则发布的常量：上游地址、输出路径、发布地址、内核版本与防护阈值。
// 规则快照只放规则文件与 manifest.json，不放任何脚本（没有全量版，也不执行远程 JS）。

// 构建与校验用的内核版本（CI 下载这两个官方二进制；本地用别的版本要显式加 --any-tool-version）。
// mihomo 只是构建 .mrs 的工具，用正式版：Prerelease-Alpha 每次更新整批替换下载文件，CI 钉不住；同一份规则两者转出的
// .mrs 字节相同。生成的配置只对照 config/engines.json 的 Prerelease-Alpha，不再兼顾正式版。
export const MIHOMO_VERSION = 'v1.19.34';
export const SING_BOX_VERSION = '1.15.0-beta.1';

// 规则快照发布在本仓库 rules 分支，客户端经 CDN 下载
export const RULES_REPO = 'exusiai-team/MyClash';
export const RULES_BRANCH = 'rules';
export const RULES_CDN_BASE = `https://cdn.jsdmirror.com/gh/${RULES_REPO}@${RULES_BRANCH}/`;

// Sukka 的 Reject Base 域名集（广告、跟踪、小米反诈 / 云扫描等，每天重新生成）只发布文本，转成 mrs
export const SUKKA_REJECT_URL = 'https://ruleset.skk.moe/Clash/domainset/reject.txt';
export const SUKKA_MIN_DOMAINS = 50000; // 少于这个数说明上游改版或抓到的不是清单
// 域名集放不下的关键词、通配、IP 规则（non_ip/reject）与 PCDN 域名（non_ip/reject-no-drop）。
// 不取 non_ip/reject-drop：里面有极光、个推等推送 SDK，国内 App 会收不到通知
export const SUKKA_NON_IP_URLS = [
  'https://ruleset.skk.moe/Clash/non_ip/reject.txt',
  'https://ruleset.skk.moe/Clash/non_ip/reject-no-drop.txt',
];
export const SUKKA_MIN_NON_IP_RULES = 200;

// 原有的 Mihomo 路径保持不变（相对快照根目录），已经下发的订阅不用改
export const SUKKA_RULESET = 'rules/sukka-reject';
export const SUKKA_CLASSICAL = 'rules/sukka-reject-classical';
export const SUKKA_RULESET_FILE = `${SUKKA_RULESET}.mrs`;
export const SUKKA_CLASSICAL_FILE = `${SUKKA_CLASSICAL}.txt`;
export const SUKKA_RULESET_URL = `${RULES_CDN_BASE}${SUKKA_RULESET_FILE}`;
export const SUKKA_CLASSICAL_URL = `${RULES_CDN_BASE}${SUKKA_CLASSICAL_FILE}`;

// Mihomo：境外 CDN 上的 mrs（bett-rules）原样镜像成 rules/<provider 原 ID>.mrs，客户端改从国内镜像直连下载
export const mihomoFileOf = (id) => `rules/${id}.mrs`;

// sing-box：每个规则 provider 一份 singbox/<provider 原 ID>.srs
export const SINGBOX_DIR = 'singbox';
export const singboxFileOf = (id) => `${SINGBOX_DIR}/${id}.srs`;
export const SINGBOX_SOURCE_VERSION = 3;

export const MANIFEST_FILE = 'manifest.json';
export const MANIFEST_SCHEMA = 1;

// 数量突降保护：单个文件少了超过 MAX_DROP_RATIO 且至少 MIN_DROP_ABS 条，或总数少了超过 MAX_TOTAL_DROP_RATIO，就不发布
export const MAX_DROP_RATIO = 0.3;
export const MIN_DROP_ABS = 20;
export const MAX_TOTAL_DROP_RATIO = 0.1;
