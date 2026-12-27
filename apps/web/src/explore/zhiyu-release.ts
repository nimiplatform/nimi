import { hasPublishedWebEntry, type StorefrontDetail } from '@nimiplatform/storefront-ui/core';
import type { CharacterRef, ExploreLocale } from './explore-data.js';

export const OFFICIAL_ZHIYU_WEB_URL = 'https://zhiyu.nimi.xyz/';

/**
 * Dynamically gates Zhiyu Web character handoff on the live storefront directory
 * response with zero build-time CI version env lockstep.
 */
export function publishedCharacterHandoff(
  product: StorefrontDetail,
  sourceRef: CharacterRef,
  locale: ExploreLocale = 'zh',
): string | null {
  if (
    !hasPublishedWebEntry(product)
    || product.app_id !== 'nimi.zhiyu'
    || product.slug !== 'zhiyu'
    || !product.distribution_modes.includes('hosted-web')
    || product.web?.url !== OFFICIAL_ZHIYU_WEB_URL
  ) {
    return null;
  }
  const url = new URL(product.web.url);
  url.searchParams.set('nimi_launch', '1');
  url.searchParams.set('lang', locale);
  url.hash = `sourceRef=${encodeURIComponent(JSON.stringify(sourceRef))}`;
  return url.href;
}
