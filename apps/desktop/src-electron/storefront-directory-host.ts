// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-042c
import { app, net } from 'electron';
import type { NimiElectronIpcMainInvokeEvent } from '@nimiplatform/kit/shell/electron/main';
import { z } from 'zod';
import {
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
    .max(80)
    .regex(/^[0-9A-Za-z.-]+$/u)
    .optional(),
});
type Request = { readonly event: NimiElectronIpcMainInvokeEvent; readonly payload: unknown };

export type StorefrontDirectoryFetch = (
  input: string,
  init: {
    readonly method: 'GET';
    readonly credentials: 'omit';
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
    let response: Response;
    try {
      response = await fetchImpl(endpoint + path, {
        method: 'GET',
        credentials: 'omit',
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
        headers: { Accept: 'application/json' },
      });
    } catch {
      throw new Error('storefront-directory-unavailable');
    }
    if (!response.ok) {
      throw new Error(response.status === 404 ? 'storefront-not-found' : 'storefront-directory-unavailable');
    }
    const body = await readBoundedJson(response, maxBytes);
    try {
      return schema.parse(body);
    } catch {
      throw new Error('storefront-directory-unavailable');
    }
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
