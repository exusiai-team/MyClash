import { isShadowrocket } from '../rocket.js';

/** 订阅链接 format= 可选值（管理页通过 /api/meta 读取） */
export const FORMATS = ['auto', 'mihomo', 'singbox', 'shadowrocket', 'raw'];
const formats = new Set(FORMATS);

// 没写 format 的链接按 auto 处理：小火箭、sing-box、Mihomo / Clash 各拿自己的格式，认不出的（含浏览器）给原始订阅。
// 要固定拿原始订阅（best-ip 实测、客户端自己加脚本覆写）必须写 format=raw。
export function resolveClient(params, ua = '') {
  const values = new Set(params.getAll('format'));
  const aliases = new Set(params.getAll('script'));
  const [format] = values;
  const [script] = aliases;
  if (values.size > 1 || aliases.size > 1 || (values.size && !formats.has(format)) ||
      (aliases.size && (!['lite', 'full'].includes(script) || (format && format !== 'mihomo')))) return null;
  const requested = format ?? (script ? 'mihomo' : null);
  let target = requested;
  if (!requested || requested === 'auto') {
    ua ??= '';
    if (isShadowrocket(ua)) target = 'shadowrocket';
    // sing-box 排在前面；内核名常和客户端名连写（ClashMetaForAndroid、FlClash），Mihomo 不要求词边界
    else if (/sing[- ]?box|\bSF[AIMT]\b/i.test(ua)) target = 'singbox';
    else if (/mihomo|clash/i.test(ua)) target = 'mihomo';
    else target = 'raw';
  }
  return { target, requested, retired: script === 'full' };
}

export function importHash(token, requested) {
  const params = new URLSearchParams({ import: token });
  if (requested) params.set('format', requested);
  return params.toString();
}
