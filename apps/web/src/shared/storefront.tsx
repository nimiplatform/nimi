import { readStorefrontFilters } from './catalog-query.js';
import type { ReactElement } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { StorefrontDirectory } from '@nimiplatform/storefront-ui';
import {
  storefrontCardSchema,
  publicationDeadline,
  storefrontDetailSchema,
  storefrontFiltersSchema,
  storefrontHomeSchema,
  storefrontPageSchema,
  storefrontText,
  isStorefrontDetailReady,
  type StorefrontDetail,
  type StorefrontFilters,
} from '@nimiplatform/storefront-ui/core';
import type { WebLocale } from './locale.js';
import { observeProducts, startPublicationRead, withdrawProduct } from './publication.js';

export const DIRECTORY_ENDPOINT = '/.well-known/nimi-apps';

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function readProductSummary(value: unknown) {
  const parsed = storefrontCardSchema.safeParse(value);
  if (!parsed.success) return null;
  const p = parsed.data;
  return {
    storefront: p,
    slug: p.slug,
    display_name: p.display_name,
    summary: {
      en: storefrontText(p.summaries, 'en', p.default_locale),
      zh: storefrontText(p.summaries, 'zh', p.default_locale),
    },
    blocked: p.blocked,
    web: p.web,
    icon_url: p.media.icon.default.url,
  };
}

async function getStorefrontJson(path: string, signal: AbortSignal) {
  const sequence = startPublicationRead();
  const requestedAt = Date.now();
  const response = await fetch(DIRECTORY_ENDPOINT + path, {
    signal,
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-cache',
    headers: { Accept: 'application/json' },
  });
  if (response.status === 400 && (await response.json()).error === 'invalid_cursor') {
    throw new Error('storefront-invalid-cursor');
  }
  if (!response.ok)
    throw new Error(response.status === 404 || response.status === 410 ? 'storefront-not-found' : 'storefront-unavailable');
  const until = publicationDeadline(response.headers, requestedAt, Date.now());
  const data: unknown = await response.json();
  signal.throwIfAborted();
  return { data, until, sequence };
}

// Home and Apps can request the same public directory on the same route
// transition. An abort from the outgoing view must not cancel the new reader.
const pending = new Map<string, { request: ReturnType<typeof getStorefrontJson>; controller: AbortController; readers: number }>();

async function readDirectory(path: string, signal: AbortSignal) {
  signal.throwIfAborted();
  let entry = pending.get(path);
  if (!entry) {
    const controller = new AbortController();
    const request = getStorefrontJson(path, controller.signal).finally(() => {
      if (pending.get(path)?.controller === controller) pending.delete(path);
    });
    entry = { request, controller, readers: 0 };
    pending.set(path, entry);
  }
  const current = entry;
  current.readers++;
  const release = () => {
    current.readers--;
    if (!current.readers) queueMicrotask(() => {
      if (!current.readers && pending.get(path) === current) {
        pending.delete(path);
        current.controller.abort();
      }
    });
  };
  signal.addEventListener('abort', release, { once: true });
  try {
    const result = await current.request;
    signal.throwIfAborted();
    return result;
  } finally {
    signal.removeEventListener('abort', release);
    if (!signal.aborted) release();
  }
}

export const publicStorefrontDirectory: StorefrontDirectory = {
  async home(signal) {
    const { data, until, sequence } = await readDirectory('/home', signal);
    const home = storefrontHomeSchema.parse(data);
    observeProducts([...home.hero_spotlight.map((spot) => spot.product), ...home.shelves.flatMap((shelf) => shelf.items)], until, sequence);
    return home;
  },
  async list(filters: StorefrontFilters, signal) {
    const p = new URLSearchParams();
    for (const [key, value] of Object.entries(filters))
      if (value !== undefined && value !== '') p.set(key, String(value));
    const { data, until, sequence } = await readDirectory(p.size ? '?' + p.toString() : '', signal);
    const page = storefrontPageSchema.parse(data);
    observeProducts(page.products, until, sequence);
    return page;
  },
  async detail(slug, signal, version) {
    const query = version === undefined ? '' : '?version=' + encodeURIComponent(version);
    const { data, until, sequence } = await getStorefrontJson('/' + encodeURIComponent(slug) + query, signal).catch((error) => {
      if (!version && error.message === 'storefront-not-found') withdrawProduct(slug);
      throw error;
    });
    const result = storefrontDetailSchema.safeParse(data);
    if (!result.success || result.data.slug !== slug) throw new Error('storefront-product-mismatch');
    const detail = result.data;
    if (!isStorefrontDetailReady(detail)) withdrawProduct(slug);
    else if (!version) observeProducts([detail], until, sequence);
    return detail;
  },
};

export function useStorefrontFilters(): [StorefrontFilters, (next: StorefrontFilters) => void] {
  const [params, setParams] = useSearchParams();
  function setFilters(next: StorefrontFilters) {
    // The URL controls the search input. Commit it before the next keystroke.
    setParams((current) => {
      const result = new URLSearchParams(current);
      for (const key of Object.keys(storefrontFiltersSchema.shape)) result.delete(key);
      for (const [key, value] of Object.entries(next)) if (value !== undefined && value !== '') result.set(key, String(value));
      return result;
    }, { replace: true, preventScrollReset: true, flushSync: true });
  }
  return [readStorefrontFilters(params), setFilters];
}

export function formatDesktopAvailability(product: StorefrontDetail, locale: WebLocale): string | null {
  const releases = product.pc_target_releases;
  const universal = releases['desktop-universal']?.version;
  const mac = releases['macos-aarch64']?.version ?? universal;
  const win = releases['windows-x86_64']?.version ?? universal;
  const zh = locale === 'zh';
  const desktop = zh ? '桌面版' : 'Desktop';
  if (mac && win) {
    if (mac === win) return `${desktop} v${mac} · macOS · Windows`;
    return `${desktop} · macOS arm64 v${mac} · Windows x64 v${win}`;
  }
  if (win) return `${desktop} v${win} · ${zh ? '仅支持 Windows x64' : 'Windows x64 only'}`;
  if (mac) return `${desktop} v${mac} · ${zh ? '仅支持 macOS arm64' : 'macOS arm64 only'}`;
  return null;
}

export function BundledInstallActions({ product, locale }: {
  product: StorefrontDetail;
  locale: WebLocale;
}) {
  if (!product.bundled_target || !product.distribution_modes.includes('bundled')) return null;
  if (!product.storefront || product.blocked || !['published', 'storefront_only'].includes(product.detail_status)) {
    return <p>{locale === 'zh' ? '此应用尚未发布商店介绍。' : 'This App has no published storefront yet.'}</p>;
  }
  const name = storefrontText(product.names, locale, product.default_locale) || product.display_name;
  return product.bundled_target.installers.map(installer => {
    const mac = installer.target === 'macos-arm64';
    const target = mac ? 'macOS · Apple Silicon' : 'Windows · x64';
    return (
      <a
        key={installer.target}
        className={'sf-action ' + (product.web ? 'sf-secondary' : 'sf-primary')}
        href={installer.url}
      >
        {locale === 'zh'
          ? `下载 Nimi v${installer.version}（${target}，含${name}）`
          : `Download Nimi v${installer.version} for ${target} (includes ${name})`}
      </a>
    );
  });
}

function renderInertInline(text: string): Array<string | ReactElement> {
  const nodes: Array<string | ReactElement> = [];
  const tokenPattern = /(\*\*([^*]+)\*\*|`([^`]+)`|\[([^\]]+)\]\((https:\/\/[^\s)]+)\))/gu;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = tokenPattern.exec(text)) !== null) {
    if (match.index > lastIndex) nodes.push(text.slice(lastIndex, match.index));
    if (match[2] !== undefined) {
      nodes.push(<strong key={key++} className="font-semibold">{match[2]}</strong>);
    } else if (match[3] !== undefined) {
      nodes.push(<code key={key++} className="public-inline-code rounded px-1.5 py-0.5 text-[0.9em]">{match[3]}</code>);
    } else if (match[4] !== undefined && match[5] !== undefined) {
      nodes.push(
        <a key={key++} href={match[5]} target="_blank" rel="noreferrer" className="underline underline-offset-2">
          {match[4]}
        </a>,
      );
    }
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < text.length) nodes.push(text.slice(lastIndex));
  return nodes;
}

export function InertMarkdownBlocks({ content }: { content: string }) {
  if (!content.trim()) return null;
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const blocks: Array<{ kind: 'h2' | 'h3' | 'li' | 'p'; text: string }> = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line === '---') continue;
    if (line.startsWith('### ')) blocks.push({ kind: 'h3', text: line.slice(4) });
    else if (line.startsWith('## ')) blocks.push({ kind: 'h2', text: line.slice(3) });
    else if (line.startsWith('# ')) blocks.push({ kind: 'h2', text: line.slice(2) });
    else if (/^[-*]\s+/u.test(line)) blocks.push({ kind: 'li', text: line.replace(/^[-*]\s+/u, '') });
    else blocks.push({ kind: 'p', text: line });
  }
  return (
    <div className="space-y-3 text-sm leading-7">
      {blocks.map((b, idx) => {
        if (b.kind === 'h2') return <h2 key={idx} className="mt-5 text-lg font-semibold">{renderInertInline(b.text)}</h2>;
        if (b.kind === 'h3') return <h3 key={idx} className="mt-4 text-base font-semibold">{renderInertInline(b.text)}</h3>;
        if (b.kind === 'li') return <p key={idx} className="pl-4">• {renderInertInline(b.text)}</p>;
        return <p key={idx}>{renderInertInline(b.text)}</p>;
      })}
    </div>
  );
}
