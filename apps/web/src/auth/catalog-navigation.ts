import { useLayoutEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { appCatalogQuery, exploreCatalogQuery } from '../shared/catalog-query.js';

// This scroll area belongs to the signed-in frame, not the browser window.
// Remember each catalog view independently while detail pages start at the top.
export function useCatalogNavigation(path: string, search: string) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const positions = useRef(new Map<string, { top: number; href?: string; viewKey?: string }>());
  const previousPath = useRef(path);
  const [last, setLast] = useState<Record<string, string>>({});
  const isCatalog = path === '/account/apps' || path === '/account/explore';
  const { key: entry } = useLocation();
  const world = /^\/account\/explore\/worlds\/[^/]+$/.test(path);
  const detail = world || path.startsWith('/account/explore/characters/');
  const reader = world && new URLSearchParams(search).get('view') === 'reader';
  const params = path === '/account/explore' ? exploreCatalogQuery(search)
    : path === '/account/apps' ? appCatalogQuery(search) : new URLSearchParams();
  const query = params.size ? '?' + params.toString() : '';
  // Terms saved for the other Explore tab don't change this list or its position.
  params.delete('worldQ');
  params.delete('characterQ');
  // The same world can be opened afresh from a character. Only a return to
  // the original history entry may restore that visit's position and focus.
  const key = detail ? path + '#' + entry : path + '?' + params.toString();

  useLayoutEffect(() => {
    if (isCatalog) {
      setLast((previous) => previous[path] === query ? previous : { ...previous, [path]: query });
    }
    const saved = positions.current;
    const previous = previousPath.current;
    previousPath.current = reader ? path + '?view=reader' : path;
    const viewport = scrollRef.current;
    if (!viewport) return;
    const position = saved.get(key);
    viewport.scrollTop = position?.top ?? 0;
    if (!isCatalog && !detail && path !== '/account') return;
    // The reader owns a separate viewport. Its return target is rendered
    // after the authorized world detail (and possibly its chunk) loads.
    let pending: MutationObserver | undefined;
    if (position && (position.href || position.viewKey) && (detail || previous.startsWith(path + '/'))) {
      const restore = () => {
        const target = Array.from(viewport.querySelectorAll<HTMLElement>('a[href],button[data-view-key]'))
          .find(node => (node.getAttribute('href') ?? undefined) === position.href && node.dataset.viewKey === position.viewKey);
        if (!target) return false;
        pending?.disconnect();
        pending = undefined;
        viewport.scrollTop = position.top;
        target.focus({ preventScroll: true });
        return true;
      };
      if (!restore()) {
        pending = new MutationObserver(restore);
        pending.observe(viewport, { childList: true, subtree: true });
      }
    }
    const cancelRestore = () => {
      pending?.disconnect();
      pending = undefined;
    };
    const remember = (event: Event) => {
      if (pending && (event.type === 'scroll' || (event.target instanceof Element && event.target.closest('[data-explore-back]')))) return;
      cancelRestore();
      const active = document.activeElement;
      const link = active instanceof HTMLAnchorElement && viewport.contains(active) ? active : null;
      const buttonKey = active instanceof HTMLButtonElement && viewport.contains(active) && active.dataset.viewKey;
      saved.delete(key);
      const href = link?.getAttribute('href');
      saved.set(key, {
        top: viewport.scrollTop,
        ...(href?.startsWith((detail ? '/account/explore' : path) + '/') && { href, viewKey: link?.dataset.viewKey }),
        ...(buttonKey && { viewKey: buttonKey }),
      });
      if (saved.size > 32) saved.delete(saved.keys().next().value!);
    };
    viewport.addEventListener('scroll', remember);
    viewport.addEventListener('focusin', remember);
    viewport.addEventListener('pointerdown', cancelRestore);
    viewport.addEventListener('keydown', cancelRestore);
    viewport.addEventListener('wheel', cancelRestore);
    return () => {
      cancelRestore();
      viewport.removeEventListener('scroll', remember);
      viewport.removeEventListener('focusin', remember);
      viewport.removeEventListener('pointerdown', cancelRestore);
      viewport.removeEventListener('keydown', cancelRestore);
      viewport.removeEventListener('wheel', cancelRestore);
    };
  }, [path, isCatalog, query, key, reader, detail]);

  function destination(target: string) {
    return target + (target === path ? query : last[target] ?? '');
  }
  return { scrollRef, destination, reader };
}
