import React, { useEffect, useEffectEvent, useRef, useState, type FocusEvent, type PointerEvent } from 'react';
import type { StorefrontDirectory } from './catalog.js';
import { isStorefrontDetailReady, storefrontImage, type StorefrontCard, type StorefrontSlot } from './core.js';

export type CardPreview = {
  samples?: readonly StorefrontSlot[];
  previewRequest?: { key: string; load: () => void };
};

// One lookup per published revision, shared by a catalog's feature, shelves and grid.
export function useStorefrontPreviews(api: StorefrontDirectory, language: string) {
  const [loaded, setLoaded] = useState(() => new Map<string, readonly StorefrontSlot[]>());
  const pending = useRef(new Map<string, AbortController>());
  useEffect(() => {
    const requests = pending.current;
    return () => {
      for (const request of requests.values()) request.abort();
      requests.clear();
    };
  }, [api]);

  return (product: StorefrontCard): CardPreview => {
    if (product.blocked || product.active_revision === null) return {};
    const key = product.app_id + ':' + product.active_revision;
    const posters = loaded.get(key);
    if (posters) {
      const urls = new Set([storefrontImage(product.media.capsule_wide, language).url]);
      return { samples: posters.filter(poster => {
        const url = storefrontImage(poster, language).url;
        if (urls.has(url)) return false;
        urls.add(url);
        return true;
      }) };
    }
    async function load() {
      if (pending.current.has(key)) return;
      const request = new AbortController();
      pending.current.set(key, request);
      try {
        const detail = await api.detail(product.slug, request.signal);
        if (request.signal.aborted || !isStorefrontDetailReady(detail) || !detail.storefront || detail.app_id !== product.app_id) return;
        if (detail.active_revision !== product.active_revision || detail.storefront.rev !== product.active_revision) return;
        const samples = detail.storefront.media.showcase;
        setLoaded(previous => new Map(previous).set(key, samples));
      } catch {
        // The published cover stays visible when a preview is unavailable.
      } finally {
        if (!request.signal.aborted) pending.current.delete(key);
      }
    }
    return { previewRequest: { key, load } };
  };
}

export function usePreviewRequest(request: CardPreview['previewRequest']) {
  const load = useEffectEvent(() => request?.load());
  const key = request?.key;
  useEffect(() => { if (key) load(); }, [key]);
}

export function useCardPreview(preview: CardPreview | undefined, language: string) {
  const [active, setActive] = useState(false);
  const [index, setIndex] = useState(-1);
  const { samples, previewRequest } = preview ?? {};
  const count = samples?.length ?? 0;
  const enabled = !!previewRequest || count > 0;
  useEffect(() => {
    if (!active || !enabled) return;
    const timer = window.setTimeout(() => setIndex(0), 450);
    return () => window.clearTimeout(timer);
  }, [active, enabled]);

  const previewing = active && enabled && index >= 0;
  usePreviewRequest(previewing ? previewRequest : undefined);
  useEffect(() => {
    if (!previewing || count < 2 || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const interval = window.setInterval(() => setIndex(i => (i + 1) % count), 3000);
    return () => window.clearInterval(interval);
  }, [previewing, count]);

  const stop = () => { setActive(false); setIndex(-1); };
  const sample = previewing && count > 0 && samples?.[index % count];
  return {
    events: {
      onPointerEnter(event: PointerEvent) { if (event.pointerType === 'mouse') setActive(true); },
      onPointerLeave: stop,
      onPointerCancel: stop,
      onFocus(event: FocusEvent) { if (event.target.matches(':focus-visible')) setActive(true); },
      onBlur: stop,
    },
    stop,
    image: sample && <SampleImage slot={sample} language={language} />,
  };
}

function SampleImage({ slot, language }: { slot: StorefrontSlot; language: string }) {
  const asset = storefrontImage(slot, language);
  const src = asset.variants?.w480 ?? asset.url;
  return (
    <span className="sf-discovery-sample" aria-hidden="true">
      <img key={src} src={src} alt="" decoding="async" onError={event => { event.currentTarget.hidden = true; }}
        crossOrigin={src.startsWith('https://media.nimi.ai/') ? 'anonymous' : undefined} />
    </span>
  );
}
