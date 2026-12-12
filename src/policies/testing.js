// 测速：网址、间隔与自动选择组的排除条件（与内核无关的语义，渲染器各自换成内核写法）

/** 通用测速网址与自动选择组的测速间隔（秒） */
export const BASE_TEST_URL = 'https://connectivitycheck.gstatic.com/generate_204';
export const BASE_TEST_INTERVAL = 300;

/**
 * 分流组的测速网址，基本取自 Bettbox 的服务检测。不用 Cloudflare 边缘直接回应的 /cdn-cgi/trace：
 * 测不到源站；改用不带凭据由源站回 4xx 的 API，测到源站的整条路径
 */
export const TEST_URLS = {
  Google: 'https://www.google.com/generate_204',
  // /v1/models 不带 key 由源站回 401，测的是 Claude Code 实际走的整条路径
  AI: 'https://api.anthropic.com/v1/models',
  Apple: 'https://gspe1-ssl.ls.apple.com/pep/gcc',
  // NovelAI 的生图 API（POST），GET 由源站回 405
  NovelAI: 'https://image.novelai.net/ai/generate-image',
};

/** 「直连」组：要有 IPv4 和 IPv6 地址的测速网址，「仅IPv6」才测得通 */
export const DIRECT_TEST_URL = 'https://wifi.vivo.com.cn/generate_204';

/** 所有组共用的测速参数（毫秒 / 次） */
export const GROUP_DEFAULTS = { timeout: 5000, maxFailedTimes: 3, emptyFallback: 'REJECT' };

/** 自动选择（latency）组的参数 */
export const LATENCY_DEFAULTS = { interval: BASE_TEST_INTERVAL, lazy: true, tolerance: 50 };

/**
 * 自动选择组不测的节点：HTTP / SOCKS5（多是公开代理）、高倍率与「勿跑大流量」节点。
 * 排除后组里没有能测的节点时不加对应的排除条件，免得整组变空
 */
export const AUTO_EXCLUDE_TYPES = ['http', 'socks5'];
export const AUTO_EXCLUDE_EXTRA = '勿跑大流量';

/** 测速网址以 /generate_204 结尾的组要求回 204：劫持页、认证页回的 200 不算通 */
export const expectedStatusOf = (url) => (/\/generate_204$/.test(url ?? '') ? 204 : undefined);
