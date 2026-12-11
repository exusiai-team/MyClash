import { isShadowrocket } from '../rocket.js';

/** 订阅链接 format= 可选值（管理页通过 /api/meta 读取） */
export const FORMATS = ['auto', 'mihomo', 'singbox', 'shadowrocket', 'raw'];
const formats = new Set(FORMATS);

// 无参数链接仍然可能被本地覆写脚本或外部实测服务消费；只有显式 auto 才扩大 UA 识别范围。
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
    if (isShadowrocket(ua)) target = 'shadowrocket';
    else if (requested && /\b(?:sing[- ]?box|SFA|SFI|SFM)\b/i.test(ua)) target = 'singbox';
    else if (requested && /\b(?:mihomo|clash(?:\.meta|meta|verge)?)\b/i.test(ua)) target = 'mihomo';
    else target = 'raw';
  }
  return { target, requested, retired: script === 'full' };
}

export function importHash(token, requested) {
  const params = new URLSearchParams({ import: token });
  if (requested) params.set('format', requested);
  return params.toString();
}
