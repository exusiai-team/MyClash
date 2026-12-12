// 按 best-ip 实测标签（Worker 挂在 node[BESTIP_KEY]，见 src/bestip.js）修正名称推断出的分类；没有标签时照旧只看名称
import { HOME, REGIONS } from '../policies/regions.js';
import { BESTIP_KEY } from './meta.js';

export const BESTIP_OPTIONS = {
  correctRegion: true, // 实测落地国家与名称推断的地区不同时以实测为准
  mobileIsHome: true, // usage_type = mobile 也算家宽
  dropHostingHome: true, // 名称写了家宽、实测是机房（hosting）的不算家宽
};

/** 实测是家宽：住宅，或移动网络 */
export function isBestIpHome(tag) {
  return tag.usage_type === 'residential' || (BESTIP_OPTIONS.mobileIsHome && tag.usage_type === 'mobile');
}

/** 节点没有实测标签，或实测是家宽 */
export function isHomeOrUntagged(node) {
  const tag = node[BESTIP_KEY];
  return !tag || isBestIpHome(tag);
}

/** 按实测标签调整分类：地区换成实测国家（不在地区组里就没有地区），家宽按实测加入或去掉 */
export function adjustByBestIp(node, classes) {
  const tag = node[BESTIP_KEY];
  if (!tag) return classes;
  let result = classes;
  if (BESTIP_OPTIONS.correctRegion && tag.country_code) {
    const measured = REGIONS.find((r) => r.country === tag.country_code);
    result = [...(measured ? [measured] : []), ...result.filter((c) => c.kind !== 'region')];
  }
  if (isBestIpHome(tag)) {
    result = [...result.filter((c) => c.kind !== 'home'), HOME];
  } else if (BESTIP_OPTIONS.dropHostingHome && tag.usage_type === 'hosting') {
    result = result.filter((c) => c.kind !== 'home');
  }
  return result;
}
