// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-042c
import { app, net } from 'electron';
import type { NimiElectronIpcMainInvokeEvent } from '@nimiplatform/kit/shell/electron/main';
import { z } from 'zod';
import {
  publicationDeadline,
  storefrontDetailSchema,
  storefrontFiltersSchema,
  storefrontHomeSchema,
  storefrontPageSchema,
  storefrontSlug,
} from '@nimiplatform/storefront-ui/core';

export const PRODUCTION_STOREFRONT_ORIGIN = 'https://nimi.ai';
export const STOREFRONT_DIRECTORY_PATH = '/.well-known/nimi-apps';
export const MAX_STOREFRONT_RESPONSE_BYTES = 2 * 1024 * 1024;

const PREVIEW_ORIGIN_PATTERN = /^(?:http:\/\/(?:127\.0\.0\.1|localhost):\d+|https:\/\/(?:[a-z0-9-]+\.)?nimi-6jb\.pages\.dev)$/u;

const empty = z.strictObject({});
const detailInput = z.strictObject({
  slug: storefrontSlug,
  version: z
    .string()
    .max(128)
    .regex(/^[0-9A-Za-z.+-]+$/u)
    .optional(),
});
type Request = { readonly event: NimiElectronIpcMainInvokeEvent; readonly payload: unknown };

export type StorefrontDirectoryFetch = (
  input: string,
  init: {
    readonly method: 'GET';
    readonly credentials: 'omit';
    readonly cache: 'no-store';
    readonly redirect: 'error';
    readonly signal: AbortSignal;
    readonly headers: Readonly<Record<string, string>>;
  },
) => Promise<Response>;

export interface StorefrontDirectoryHostOptions {
  readonly isPackaged?: boolean;
  readonly previewOrigin?: string;
  readonly fetchImpl?: StorefrontDirectoryFetch;
  readonly maxResponseBytes?: number;
}

export function resolveStorefrontDirectoryEndpoint(options: {
  readonly isPackaged?: boolean;
  readonly previewOrigin?: string;
} = {}): string {
  const isPackaged = options.isPackaged ?? app?.isPackaged ?? true;
  if (isPackaged) {
    return PRODUCTION_STOREFRONT_ORIGIN + STOREFRONT_DIRECTORY_PATH;
  }
  const rawOrigin = (options.previewOrigin ?? process.env.NIMI_STOREFRONT_PREVIEW_ORIGIN ?? '').trim();
  if (!rawOrigin) {
    return PRODUCTION_STOREFRONT_ORIGIN + STOREFRONT_DIRECTORY_PATH;
  }
  if (!PREVIEW_ORIGIN_PATTERN.test(rawOrigin)) {
    throw new Error('storefront-preview-origin-invalid');
  }
  let parsed: URL;
  try {
    parsed = new URL(rawOrigin);
  } catch {
    throw new Error('storefront-preview-origin-invalid');
  }
  if (parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) {
    throw new Error('storefront-preview-origin-invalid');
  }
  if (parsed.protocol === 'http:') {
    const port = Number(parsed.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error('storefront-preview-origin-invalid');
    }
  }
  return parsed.origin + STOREFRONT_DIRECTORY_PATH;
}

async function readBoundedJson(response: Response, maxBytes: number): Promise<unknown> {
  const contentLength = response.headers?.get?.('content-length');
  if (contentLength) {
    const declared = Number(contentLength);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new Error('storefront-directory-unavailable');
    }
  }
  let text: string;
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > maxBytes) {
            await reader.cancel().catch(() => undefined);
            throw new Error('storefront-directory-unavailable');
          }
          chunks.push(value);
        }
      }
    } finally {
      reader.releaseLock();
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    text = new TextDecoder('utf-8', { fatal: false }).decode(merged);
  } else {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > maxBytes) {
      throw new Error('storefront-directory-unavailable');
    }
    text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('storefront-directory-unavailable');
  }
}

export function storefrontDirectoryCommands(
  authorize: (event: NimiElectronIpcMainInvokeEvent) => boolean,
  options: StorefrontDirectoryHostOptions = {},
) {
  const fetchImpl: StorefrontDirectoryFetch = options.fetchImpl ?? ((input, init) => net.fetch(input, init));
  const maxBytes = options.maxResponseBytes ?? MAX_STOREFRONT_RESPONSE_BYTES;

  async function read<T>(event: NimiElectronIpcMainInvokeEvent, path: string, schema: z.ZodType<T>) {
    if (!authorize(event)) throw new Error('storefront-home-sender-required');
    const endpoint = resolveStorefrontDirectoryEndpoint(options);
    const requestedAt = Date.now();
    let response: Response;
    try {
      response = await fetchImpl(endpoint + path, {
        method: 'GET',
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
        headers: { Accept: 'application/json' },
      });
    } catch {
      throw new Error('storefront-directory-unavailable');
    }
    if (!response.ok) {
      if (response.status === 404 && path.includes('?version=')) {
        const body = await readBoundedJson(response, maxBytes).catch(() => null);
        if (typeof body === 'object' && body && 'error' in body && body.error === 'version_not_found') {
          throw new Error('storefront-version-changed');
        }
      }
      if (response.status === 400 && path.startsWith('?')) {
        const body = await readBoundedJson(response, maxBytes);
        if (typeof body === 'object' && body && 'error' in body && body.error === 'invalid_cursor') {
          throw new Error('storefront-invalid-cursor');
        }
      }
      throw new Error(response.status === 404 || response.status === 410 ? 'storefront-not-found' : 'storefront-directory-unavailable');
    }
    const body = await readBoundedJson(response, maxBytes);
    try {
      return { value: schema.parse(body), headers: response.headers, freshUntil: publicationDeadline(response.headers, requestedAt, Date.now()) };
    } catch {
      throw new Error('storefront-directory-unavailable');
    }
  }
  return {
    async storefront_read_home({ event, payload }: Request) {
      empty.parse(payload);
      const { value, freshUntil } = await read(event, '/home', storefrontHomeSchema);
      for (const spot of value.hero_spotlight) Object.assign(spot.product, { freshUntil });
      for (const shelf of value.shelves) for (const card of shelf.items) Object.assign(card, { freshUntil });
      return { ...value, freshUntil };
    },
    async storefront_list_catalog({ event, payload }: Request) {
      const params = new URLSearchParams();
      for (const [k, v] of Object.entries(storefrontFiltersSchema.parse(payload)))
        if (v !== undefined) params.set(k, String(v));
      const { value, freshUntil } = await read(event, params.size ? '?' + params.toString() : '', storefrontPageSchema);
      // Cards from earlier pages keep their own deadline when the renderer appends a page.
      return { ...value, freshUntil, products: value.products.map(card => ({ ...card, freshUntil })) };
    },
    async storefront_read_detail({ event, payload }: Request) {
      const { slug, version } = detailInput.parse(payload);
      const { value: result, headers, freshUntil } = await read(
        event,
        '/' + slug + (version ? '?version=' + encodeURIComponent(version) : ''),
        storefrontDetailSchema,
      );
      if (result.slug !== slug) throw new Error('storefront-product-mismatch');
      if (version && result.technical && result.technical.version !== version) throw new Error('storefront-version-changed');
      const control = headers.get('cache-control') ?? '';
      if (/\bno-store\b/iu.test(control) && !result.blocked && result.detail_status !== 'blocked') {
        return { ...result, detail_status: 'pending' as const };
      }
      return { ...result, freshUntil };
    },
  };
}
