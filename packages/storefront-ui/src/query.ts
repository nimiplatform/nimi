// Navigation needs the same URL vocabulary as the directory reader, but it
// does not consume catalog records or their schemas.
export const storefrontSlugPattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
export const storefrontCursorPattern = /^[A-Za-z0-9_-]{1,2048}$/u;
export const STOREFRONT_SEARCH_MAX_LENGTH = 160;
export const STOREFRONT_PAGE_LIMIT = 50;

export const storefrontChoices = {
  carrier: ['desktop', 'hosted-web', 'bundled'],
  os: ['windows', 'macos'],
  origin: ['nimi-official', 'open-source-adapted', 'community'],
  sort: ['featured', 'updated', 'name'],
} as const;
