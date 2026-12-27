import type { StorefrontDirectory } from '@nimiplatform/storefront-ui';
import type { StorefrontDetail, StorefrontHome, StorefrontPage } from '@nimiplatform/storefront-ui/core';
import { invokeChecked } from '../../bridge/runtime-bridge/invoke.js';

// The main process validates responses. Preserve the directory's named
// outcomes when Electron wraps IPC errors in a shell error.
async function readDirectory<T>(command: string, payload: unknown): Promise<T> {
  try {
    return await invokeChecked(command, payload, value => value as T);
  } catch (error) {
    const message = (error as { details?: { rawMessage?: string } }).details?.rawMessage ?? String(error);
    const code = message.match(/storefront-(invalid-cursor|version-changed|not-found|product-mismatch)/u)?.[0];
    if (code) throw new Error(code, { cause: error });
    throw error;
  }
}

export const homeStorefrontDirectory: StorefrontDirectory = {
  home: () => readDirectory<StorefrontHome>('storefront_read_home', {}),
  list: filters => readDirectory<StorefrontPage>('storefront_list_catalog', filters),
  detail: (slug, _signal, version) => readDirectory<StorefrontDetail>('storefront_read_detail', { slug, version }),
};
