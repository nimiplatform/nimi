// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-042c
import { net } from 'electron';
import type { NimiElectronIpcMainInvokeEvent } from '@nimiplatform/kit/shell/electron/main';
import { z } from 'zod';
import {
  storefrontDetailSchema,
  storefrontFiltersSchema,
  storefrontHomeSchema,
  storefrontPageSchema,
  storefrontSlug,
} from '@nimiplatform/kit/core/storefront';

const endpoint = 'https://nimi.ai/.well-known/nimi-apps';
const empty = z.strictObject({});
const detailInput = z.strictObject({
  slug: storefrontSlug,
  version: z
    .string()
    .max(80)
    .regex(/^[0-9A-Za-z.-]+$/u)
    .optional(),
});
type Request = { readonly event: NimiElectronIpcMainInvokeEvent; readonly payload: unknown };

export function storefrontDirectoryCommands(authorize: (event: NimiElectronIpcMainInvokeEvent) => boolean) {
  async function read<T>(event: NimiElectronIpcMainInvokeEvent, path: string, schema: z.ZodType<T>) {
    if (!authorize(event)) throw new Error('storefront-home-sender-required');
    const response = await net.fetch(endpoint + path, {
      method: 'GET',
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
      headers: { Accept: 'application/json' },
    });
    if (!response.ok)
      throw new Error(response.status === 404 ? 'storefront-not-found' : 'storefront-directory-unavailable');
    return schema.parse(await response.json());
  }
  return {
    storefront_read_home({ event, payload }: Request) {
      empty.parse(payload);
      return read(event, '/home', storefrontHomeSchema);
    },
    storefront_list_catalog({ event, payload }: Request) {
      const params = new URLSearchParams();
      for (const [k, v] of Object.entries(storefrontFiltersSchema.parse(payload)))
        if (v !== undefined) params.set(k, String(v));
      return read(event, params.size ? '?' + params.toString() : '', storefrontPageSchema);
    },
    async storefront_read_detail({ event, payload }: Request) {
      const { slug, version } = detailInput.parse(payload);
      const result = await read(
        event,
        '/' + slug + (version ? '?version=' + encodeURIComponent(version) : ''),
        storefrontDetailSchema,
      );
      if (result.slug !== slug) throw new Error('storefront-product-mismatch');
      return result;
    },
  };
}
