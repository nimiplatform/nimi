import type { StorefrontDirectory } from '@nimiplatform/kit/features/storefront';
import type { StorefrontDetail, StorefrontHome, StorefrontPage } from '@nimiplatform/kit/core/storefront';
import { invokeChecked } from '../../bridge/runtime-bridge/invoke.js';

// The main process validates the server response before it crosses this IPC boundary.
export const homeStorefrontDirectory: StorefrontDirectory = {
  home: () => invokeChecked('storefront_read_home', {}, (value) => value as StorefrontHome),
  list: (filters) => invokeChecked('storefront_list_catalog', filters, (value) => value as StorefrontPage),
  detail: (slug) => invokeChecked('storefront_read_detail', { slug }, (value) => value as StorefrontDetail),
};
