import React, { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ComponentProps, type ReactNode, type RefObject } from 'react';
import { ArrowRight, List } from 'lucide-react';
import { Button, OverlayShell, ScrollArea, SidebarShell } from '@nimiplatform/kit/ui';
import { useNimiReducedMotion } from '@nimiplatform/kit/ui/motion';
import { HomeStageContent, HomeStageLayout } from '../../stage.js';
import { ExploreWorldArticle } from './world-article.js';
import { readerCopy } from './copy.js';
import {
  loadReaderPreferences,
  ReaderContents,
  ReaderSettings,
  saveReaderPreferences,
  type ReaderOutlineItem,
  type ReaderPreferences,
  type ReaderWidth,
} from './world-reader-controls.js';

const READER_MEASURE: Record<ReaderWidth, string> = {
  narrow: '580px',
  standard: '680px',
  wide: '800px',
};

type WorldReaderProps = Omit<ComponentProps<typeof ExploreWorldArticle>, 'articleRef'> & {
  as?: 'main' | 'section';
  storageKey: string;
  navigation?: ReactNode;
  scrollViewportRef?: RefObject<HTMLDivElement | null>;
};

export function ExploreWorldReader({ as: Root = 'section', storageKey, navigation, scrollViewportRef, ...article }: WorldReaderProps) {
  const { title, locale, story, sections } = article;
  const copy = readerCopy(locale);
  const reducedMotion = useNimiReducedMotion();
  const rootRef = useRef<HTMLElement | null>(null);
  const headerRef = useRef<HTMLDivElement | null>(null);
  const articleRef = useRef<HTMLElement | null>(null);
  const internalViewportRef = useRef<HTMLDivElement | null>(null);
  const progressBarRef = useRef<HTMLDivElement | null>(null);
  const pendingAnchor = useRef<{ node: HTMLElement; top: number } | null>(null);
  const [outline, setOutline] = useState<ReaderOutlineItem[]>([]);
  const [activeId, setActiveId] = useState('');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [preferences, setPreferences] = useState<ReaderPreferences>(() => loadReaderPreferences(storageKey));
  const [contentsHidden, setContentsHidden] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [geometry, setGeometry] = useState({ narrow: false, height: 0, headerHeight: 0, left: 0, top: 0 });
  const setViewportRef = useCallback((node: HTMLDivElement | null) => {
    internalViewportRef.current = node;
    if (scrollViewportRef) {
      scrollViewportRef.current = node;
    }
  }, [scrollViewportRef]);
  useLayoutEffect(() => {
    const root = rootRef.current;
    const viewport = internalViewportRef.current;
    if (!root || !viewport) return;
    const measure = () => {
      const bounds = root.getBoundingClientRect();
      const headerHeight = headerRef.current?.getBoundingClientRect().height ?? 0;
      const narrow = root.clientWidth > 0 && root.clientWidth < 980;
      setGeometry({
        narrow,
        height: bounds.height || viewport.clientHeight,
        headerHeight,
        left: bounds.left,
        top: bounds.top,
      });
      if (!narrow) setDrawerOpen(false);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    if (headerRef.current) observer.observe(headerRef.current);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, []);

  // Anchor the visible paragraph before changing typography or column width.
  // Reflow should never move the reader to a different part of the document.
  const rememberPosition = () => {
    const top = (internalViewportRef.current?.getBoundingClientRect().top ?? 0) + 16;
    const node = [...(articleRef.current?.querySelectorAll<HTMLElement>('p, li, th, td, h1, h2, h3, h4, h5, h6') ?? [])]
      .find((element) => !element.querySelector('p, li, th, td') && element.getBoundingClientRect().bottom > top);
    pendingAnchor.current = node ? { node, top: node.getBoundingClientRect().top } : null;
  };
  useLayoutEffect(() => {
    const anchor = pendingAnchor.current;
    const viewport = internalViewportRef.current;
    if (anchor && viewport) viewport.scrollTop += anchor.node.getBoundingClientRect().top - anchor.top;
    pendingAnchor.current = null;
  }, [preferences, contentsHidden]);

  const changePreferences = (next: ReaderPreferences | ((previous: ReaderPreferences) => ReaderPreferences)) => {
    rememberPosition();
    setPreferences((previous) => {
      const resolved = typeof next === 'function' ? next(previous) : next;
      saveReaderPreferences(storageKey, resolved);
      return resolved;
    });
  };
  const toggleContents = () => { rememberPosition(); setContentsHidden((value) => !value); };

  useEffect(() => {
    const article = articleRef.current;
    if (!article) return;
    // Read the rendered Markdown headings, not lines that merely resemble
    // headings inside a fenced example. Offsets keep duplicate titles unique.
    const headings = [...article.querySelectorAll<HTMLElement>('[data-world-heading]')]
      .filter((node) => Number(node.dataset.worldHeading) <= 3);
    const supplemental = [...article.querySelectorAll<HTMLElement>('[data-reading-section]')];
    const nodes = [...headings, ...supplemental];
    if (story && !headings.length) {
      const storySection = article.querySelector<HTMLElement>('#world-reader-story');
      if (storySection) nodes.unshift(storySection);
    }
    const items = nodes.map((node) => ({
      id: node.id,
      label: node.dataset.tocLabel || node.textContent?.trim() || '',
      depth: Number(node.dataset.worldHeading || 1),
    }));
    setOutline(items);
    setActiveId(items[0]?.id || '');
    const viewport = internalViewportRef.current;
    if (!viewport) return;
    const update = () => {
      const top = viewport.getBoundingClientRect().top + 120;
      let active = items[0]?.id || '';
      for (const node of nodes) if (node.getBoundingClientRect().top <= top) active = node.id;
      setActiveId(active);
      if (progressBarRef.current) {
        const maxScroll = viewport.scrollHeight - viewport.clientHeight;
        const ratio = maxScroll > 0 ? Math.min(1, Math.max(0, viewport.scrollTop / maxScroll)) : 0;
        progressBarRef.current.style.transform = `scaleX(${ratio})`;
      }
    };
    viewport.addEventListener('scroll', update, { passive: true });
    update();
    return () => viewport.removeEventListener('scroll', update);
  }, [story, sections, preferences, contentsHidden, geometry.height]);

  const selectHeading = (id: string, moveFocus = true) => {
    const node = articleRef.current?.querySelector<HTMLElement>('[id="' + id + '"]');
    if (!node) return;
    const preferInstant = reducedMotion || document.documentElement?.dataset.nimiReducedMotion === 'true';
    node.scrollIntoView({ behavior: preferInstant ? 'auto' : 'smooth', block: 'start' });
    if (moveFocus) node.focus({ preventScroll: true });
    setActiveId(id);
    // Reveal the selected heading without closing chapters opened by the user.
    const ancestors: ReaderOutlineItem[] = [];
    for (const item of outline) {
      while (ancestors.length && ancestors.at(-1)!.depth >= item.depth) ancestors.pop();
      if (item.id === id) break;
      ancestors.push(item);
    }
    setExpanded((previous) => ({ ...previous, ...Object.fromEntries(ancestors.map((item) => [item.id, true])) }));
  };
  const contents = (inDrawer = false) => <ReaderContents locale={locale} items={outline} activeId={activeId} expanded={expanded}
    onExpand={(id, open) => setExpanded((previous) => ({ ...previous, [id]: open }))}
    onSelect={(id) => {
      // The modal owns focus until its exit finishes; let Kit restore the
      // directory trigger instead of focusing an aria-hidden document.
      if (inDrawer) { setDrawerOpen(false); selectHeading(id, false); }
      else selectHeading(id);
    }} />;
  const activeIndex = outline.findIndex((item) => item.id === activeId);
  const current = outline[activeIndex];
  const next = outline[activeIndex + 1];
  const sidebarVisible = outline.length > 0 && !contentsHidden && !geometry.narrow;
  const readerStyle = {
    '--world-reader-font-size': `${preferences.fontSize}px`,
    '--world-reader-line-height': preferences.lineHeight,
    '--world-reader-measure': READER_MEASURE[preferences.width],
    '--world-reader-header-height': `${geometry.headerHeight}px`,
  } as CSSProperties;
  return (
    <Root
      ref={rootRef}
      style={readerStyle}
      className="world-detail-content world-reader"
      data-sidebar={sidebarVisible}
      data-reader-theme={preferences.theme}
      data-reader-layout={preferences.layout}
      data-testid="world-detail-reader"
      data-nimi-density="regular"
    >
      <HomeStageLayout
        sidebar={(
          <>
            {sidebarVisible ? (
              <SidebarShell
                aria-label={copy.contents}
                data-testid="world-reader-contents"
                className="world-reader-sidebar @container h-full min-h-0 w-[var(--nimi-home-sidebar-w)] rounded-none border-0 border-r border-[var(--nimi-sidebar-border)] bg-[var(--nimi-sidebar-canvas)] text-sm shadow-none"
              >
                <div className="world-reader-sidebar-heading">
                  <h2 className="world-reader-sidebar-title">{copy.contents}</h2>
                  <Button tone="ghost" size="sm" onClick={toggleContents}>{copy.hideContents}</Button>
                </div>
                <ScrollArea className="min-h-0 flex-1" contentClassName="px-3 pb-8">{contents()}</ScrollArea>
              </SidebarShell>
            ) : null}
          </>
        )}
      >
        <HomeStageContent
          className="world-reader-page"
          scrollRef={setViewportRef}
          headerClassName="world-reader-header"
          footerClassName="world-reader-footer"
          header={(
            <div ref={headerRef} className="world-reader-header-inner">
              <div className="world-reader-heading-row">
                <div className="world-reader-running-head">
                  {navigation}
                  {!sidebarVisible && outline.length ? (
                    <Button
                      tone="ghost"
                      size="sm"
                      leadingIcon={<List size={16} />}
                      aria-expanded={geometry.narrow ? drawerOpen : !contentsHidden}
                      onClick={() => geometry.narrow ? setDrawerOpen(true) : toggleContents()}
                      data-testid="world-reader-show-contents"
                    >
                      <span className="@max-[360px]:sr-only">{copy.contents}</span>
                    </Button>
                  ) : null}
                  <div className="world-reader-running-crumbs">
                    <span className="world-reader-running-title" title={title}>{title}</span>
                    {current?.label && current.label !== title ? (
                      <>
                        <span className="world-reader-running-sep" aria-hidden="true">/</span>
                        <span className="world-reader-running-current" title={current.label} aria-live="polite">{current.label}</span>
                      </>
                    ) : null}
                  </div>
                </div>
                <ReaderSettings locale={locale} value={preferences} onChange={changePreferences} />
              </div>
              <div className="world-reader-progress" aria-hidden="true">
                <div ref={progressBarRef} className="world-reader-progress-bar" />
              </div>
            </div>
          )}
          footer={current ? (
            <div
              className="world-reader-footer-inner"
              role="navigation"
              aria-label={copy.sectionNavigation}
            >
              <span className="world-reader-current" title={current.label}>{current.label}</span>
              {next ? (
                <button type="button" className="world-reader-next" onClick={() => selectHeading(next.id)} data-testid="world-reader-next">
                  <span>
                    <span className="world-reader-next-label">{copy.next}</span>
                    <span className="world-reader-next-title">{next.label}</span>
                  </span>
                  <ArrowRight size={15} className="shrink-0" />
                </button>
              ) : null}
            </div>
          ) : undefined}
        >
          <ExploreWorldArticle {...article} articleRef={articleRef} />
        </HomeStageContent>
      </HomeStageLayout>
      <OverlayShell open={drawerOpen} kind="drawer" side="left" onClose={() => setDrawerOpen(false)} data-testid="world-reader-drawer"
        title={copy.contents}
        closeLabel={copy.closeContents}
        panelClassName="flex flex-col rounded-none" contentClassName="min-h-0 flex-1 px-0 pb-0"
        panelStyle={{ left: geometry.left, right: 'auto', top: geometry.top, height: geometry.height || '100dvh', width: 'min(280px, calc(100vw - 32px))', maxWidth: 'calc(100vw - 32px)' }}>
        <div className="world-reader-drawer h-full" data-reader-theme={preferences.theme}>
          <ScrollArea className="h-full" contentClassName="px-4 pb-6">{contents(true)}</ScrollArea>
        </div>
      </OverlayShell>
    </Root>
  );
}
