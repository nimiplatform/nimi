import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronDown,
  Clipboard,
  Code2,
  Globe,
  Languages,
  ShieldCheck,
  Terminal,
  Wand2,
  Wrench,
} from 'lucide-react';
import { withLocaleQuery } from '../landing/config/landing-links.js';
import { useCopyFeedback, type CopyFeedbackStatus } from '../landing/components/use-copy-command.js';
import { Matrix2DScene, ReaderOrbitScene } from './developers-backend-stage.js';
import {
  DEVELOPERS_CODE_EXAMPLES,
  DEVELOPERS_PAGE_COPY,
  LAUNCHPAD_PROMPTS,
  LAUNCHPAD_TAB_ORDER,
  TOOLCHAIN_INDEX,
  type CodeFlavor,
  type LaunchpadTab,
  type ProofIconId,
} from './developers-copy.js';
import { DualWindowDemo } from './developers-dual-window.js';
import {
  PublicSiteLink,
  PublicSiteShell,
  usePublicDocumentMetadata,
  useResolvedPublicLinks,
} from './public-site-shell.js';
import { usePublicPageLocale } from './use-page-locale.js';

export function buildLaunchpadContentKey(
  locale: 'zh' | 'en',
  tab: LaunchpadTab,
  codeFlavor: CodeFlavor,
): string {
  return tab === 'code' ? `${locale}:code:${codeFlavor}` : `${locale}:${tab}`;
}

export function resolveScopedCopyStatus(
  status: CopyFeedbackStatus,
  copiedKey: string | null,
  activeKey: string,
): CopyFeedbackStatus {
  return copiedKey === activeKey ? status : 'idle';
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function clamp01(v: number): number {
  return clamp(v, 0, 1);
}

function prefersReducedMotion(): boolean {
  return Boolean(
    typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  );
}

/** Pure JSX TypeScript syntax highlighter (zero dangerouslySetInnerHTML). */
function renderHighlightedTs(code: string): ReactNode[] {
  const tokenRe =
    /(\/\/[^\n]*)|('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`[^`]*`)|\b(import|from|export|async|function|const|let|var|return|if|else|await|as|new|true|false|null)\b|\b([A-Za-z_$][A-Za-z0-9_$]*)(?=\s*\()/g;
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null = tokenRe.exec(code);

  while (match !== null) {
    if (match.index > lastIndex) {
      nodes.push(code.slice(lastIndex, match.index));
    }
    const [full, comment, str, kw, fn] = match;
    const key = `${match.index}-${full.length}`;
    if (comment) {
      nodes.push(<span key={key} className="dev-tok-com">{comment}</span>);
    } else if (str) {
      nodes.push(<span key={key} className="dev-tok-str">{str}</span>);
    } else if (kw) {
      nodes.push(<span key={key} className="dev-tok-kw">{kw}</span>);
    } else if (fn) {
      nodes.push(<span key={key} className="dev-tok-fn">{fn}</span>);
    } else {
      nodes.push(full);
    }
    lastIndex = match.index + full.length;
    match = tokenRe.exec(code);
  }

  if (lastIndex < code.length) {
    nodes.push(code.slice(lastIndex));
  }
  return nodes;
}

function renderProofIcon(icon: ProofIconId) {
  switch (icon) {
    case 'book':
      return <BookOpen size={18} aria-hidden="true" />;
    case 'languages':
      return <Languages size={18} aria-hidden="true" />;
    case 'terminal':
      return <Terminal size={18} aria-hidden="true" />;
    case 'globe':
      return <Globe size={18} aria-hidden="true" />;
  }
}

function renderLaunchpadTabIcon(tabId: LaunchpadTab) {
  switch (tabId) {
    case 'audit':
      return <ShieldCheck size={15} aria-hidden="true" />;
    case 'adapt':
      return <Wrench size={15} aria-hidden="true" />;
    case 'create':
      return <Wand2 size={15} aria-hidden="true" />;
    case 'code':
      return <Code2 size={15} aria-hidden="true" />;
  }
}

type RibbonWaypoint = {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly frac: number;
};

// @nimi-authority: rule.nimi.platform.core-protocol.p-arch-001a
// @nimi-authority: rule.nimi.platform.governance-release.p-gov-026-positioning
// @nimi-authority: rule.nimi.platform.governance-release.p-gov-026-owner-boundary
// @nimi-authority: rule.nimi.platform.governance-release.p-gov-026-supported-completeness
export function DevelopersPage() {
  const [locale, setLocale] = usePublicPageLocale();
  const copy = DEVELOPERS_PAGE_COPY[locale];
  const links = useResolvedPublicLinks(locale);

  const [activeTab, setActiveTab] = useState<LaunchpadTab>('audit');
  const [codeFlavor, setCodeFlavor] = useState<CodeFlavor>('sdk');
  const [copyStateKey, setCopyStateKey] = useState<string | null>(null);
  const { copyText, status: rawCopyStatus } = useCopyFeedback(2200);
  const { copyText: copyGlassCode, status: glassCopyStatus } = useCopyFeedback(2200);

  // Scroll choreography refs (native scroll only — zero wheel hijacking)
  const heroStageRef = useRef<HTMLElement>(null);
  const storySheetRef = useRef<HTMLDivElement>(null);
  const ribbonStageRef = useRef<HTMLDivElement>(null);
  const ribbonSvgRef = useRef<SVGSVGElement>(null);
  const ribbonTrackRef = useRef<SVGPathElement>(null);
  const ribbonSignalRef = useRef<SVGPathElement>(null);
  const ribbonHeadRef = useRef<SVGCircleElement>(null);
  const beatDemoRef = useRef<HTMLElement>(null);
  const beatMatrixRef = useRef<HTMLElement>(null);
  const beatOrbitRef = useRef<HTMLElement>(null);
  const splitzViewportRef = useRef<HTMLDivElement>(null);

  const ribbonTotalLengthRef = useRef(0);
  const ribbonWaypointsRef = useRef<readonly RibbonWaypoint[]>([]);
  const [ribbonWaypoints, setRibbonWaypoints] = useState<readonly RibbonWaypoint[]>([]);
  const [ribbonCompact, setRibbonCompact] = useState(false);

  const scrollRafRef = useRef(0);
  const geoRafRef = useRef(0);

  usePublicDocumentMetadata(copy.metaTitle, copy.metaDescription, '/developers', locale);

  const activeContentKey = buildLaunchpadContentKey(locale, activeTab, codeFlavor);
  const copyStatus = resolveScopedCopyStatus(rawCopyStatus, copyStateKey, activeContentKey);

  const activeContent = activeTab === 'code'
    ? (codeFlavor === 'sdk' ? DEVELOPERS_CODE_EXAMPLES.sdk : DEVELOPERS_CODE_EXAMPLES.vercel)
    : LAUNCHPAD_PROMPTS[locale][activeTab];

  const highlightedGlass = useMemo(
    () => renderHighlightedTs(DEVELOPERS_CODE_EXAMPLES.glass),
    [],
  );

  const highlightedLaunchpadCode = useMemo(
    () => (activeTab === 'code' ? renderHighlightedTs(activeContent) : null),
    [activeTab, activeContent],
  );

  const copyLabel = copyStatus === 'copied'
    ? copy.launchpad.copiedButton
    : copyStatus === 'error'
      ? copy.launchpad.copyFailedButton
      : copy.launchpad.copyButton;

  const glassCopyLabel = glassCopyStatus === 'copied'
    ? copy.splitZ.copiedButton
    : glassCopyStatus === 'error'
      ? copy.splitZ.copyFailedButton
      : copy.splitZ.copyButton;

  const handleSelectTab = (tabId: LaunchpadTab) => {
    if (tabId === activeTab) return;
    setActiveTab(tabId);
    setCopyStateKey(null);
  };

  const handleSelectCodeFlavor = (flavor: CodeFlavor) => {
    if (flavor === codeFlavor) return;
    setCodeFlavor(flavor);
    setCopyStateKey(null);
  };

  const handleCopy = () => {
    setCopyStateKey(activeContentKey);
    void copyText(activeContent);
  };

  const updateScrollChoreography = useCallback(() => {
    scrollRafRef.current = 0;
    if (typeof window === 'undefined') return;
    const vh = window.innerHeight || 900;
    const scrollY = window.scrollY || window.pageYOffset || 0;
    const reduced = prefersReducedMotion();

    // 1. Sticky Hero Sheet-Over-Sheet Continuity
    const heroStage = heroStageRef.current;
    const storySheet = storySheetRef.current;
    if (heroStage && storySheet) {
      const sheetTop = storySheet.getBoundingClientRect().top;
      const heroProgress = reduced ? 0 : clamp01(1 - sheetTop / Math.max(1, vh));
      heroStage.style.setProperty('--dev-hero-progress', heroProgress.toFixed(4));
      heroStage.style.setProperty('--dev-hero-dim', (heroProgress * 0.42).toFixed(4));
      heroStage.style.setProperty('--dev-hero-scale', (1 - heroProgress * 0.04).toFixed(4));
      heroStage.style.setProperty('--dev-hero-lift', `${(-heroProgress * 22).toFixed(1)}px`);
    }

    // 2. Flanking Hero Parallax Depth Cards
    if (heroStage) {
      const depthCards = heroStage.querySelectorAll<HTMLElement>('[data-parallax-depth]');
      depthCards.forEach((card) => {
        const factor = Number(card.dataset.parallaxDepth) || 0;
        const shift = reduced ? 0 : clamp(scrollY * factor, -80, 80);
        card.style.setProperty('--dev-px-y', `${shift.toFixed(1)}px`);
      });
    }

    // 3. Continuous Scroll-Driven Signal Ribbon
    const ribbonStage = ribbonStageRef.current;
    const signal = ribbonSignalRef.current;
    const head = ribbonHeadRef.current;
    const totalLength = ribbonTotalLengthRef.current;
    if (ribbonStage && signal && totalLength > 0) {
      const rRect = ribbonStage.getBoundingClientRect();
      const span = Math.max(1, rRect.height - vh * 0.28);
      const rProg = reduced ? 1 : clamp01((vh * 0.62 - rRect.top) / span);
      const drawnLen = totalLength * rProg;
      const dashOffset = totalLength - drawnLen;

      signal.style.strokeDashoffset = dashOffset.toFixed(2);
      ribbonStage.setAttribute('data-ribbon-progress', rProg.toFixed(3));

      if (head) {
        if (reduced || rProg <= 0.005 || rProg >= 0.998) {
          head.style.opacity = '0';
        } else {
          try {
            const pt = signal.getPointAtLength(drawnLen);
            head.setAttribute('cx', pt.x.toFixed(1));
            head.setAttribute('cy', pt.y.toFixed(1));
            head.style.opacity = '1';
          } catch {
            head.style.opacity = '0';
          }
        }
      }

      const wps = ribbonStage.querySelectorAll<SVGCircleElement>('.dev-ribbon-waypoint');
      wps.forEach((wp, idx) => {
        const wpData = ribbonWaypointsRef.current[idx];
        const reached = reduced || (wpData !== undefined && rProg >= wpData.frac - 0.04);
        wp.classList.toggle('is-reached', Boolean(reached));
      });
    }

    // 4. Split-Z Multi-Plane Parallax Pause
    const splitz = splitzViewportRef.current;
    if (splitz) {
      const sRect = splitz.getBoundingClientRect();
      const centerOffset = (vh * 0.5 - (sRect.top + sRect.height * 0.5)) / Math.max(1, vh);
      const p = reduced ? 0 : clamp(centerOffset, -1, 1);
      splitz.style.setProperty('--dev-z-bg-y', `${(p * -24).toFixed(1)}px`);
      splitz.style.setProperty('--dev-z-ribbon-x', `${(p * -110).toFixed(1)}px`);
      splitz.style.setProperty('--dev-z-card-y', `${(p * 24).toFixed(1)}px`);
    }
  }, []);

  const rebuildRibbonGeometry = useCallback(() => {
    const stage = ribbonStageRef.current;
    const svg = ribbonSvgRef.current;
    const track = ribbonTrackRef.current;
    const signal = ribbonSignalRef.current;
    if (!stage || !svg || !track || !signal) return;

    const stageRect = stage.getBoundingClientRect();
    const w = Math.max(320, Math.round(stageRect.width));
    const h = Math.max(400, Math.round(stage.scrollHeight));

    svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    svg.setAttribute('width', String(w));
    svg.setAttribute('height', String(h));

    const compact = w <= 860;
    setRibbonCompact(compact);

    const yOffset = compact ? 52 : 72;
    const y1 = beatDemoRef.current ? beatDemoRef.current.offsetTop + yOffset : h * 0.14;
    const y2 = beatMatrixRef.current ? beatMatrixRef.current.offsetTop + yOffset : h * 0.48;
    const y3 = beatOrbitRef.current ? beatOrbitRef.current.offsetTop + yOffset : h * 0.8;
    const yEnd = Math.max(y3 + 220, h - 24);

    let d = '';
    let points: RibbonWaypoint[] = [];

    if (compact) {
      const xGutter = w <= 360 ? w - 6 : w <= 640 ? w - 8 : w - 14;
      d = [
        'M', xGutter.toFixed(1), '18',
        'L', xGutter.toFixed(1), y1.toFixed(1),
        'L', xGutter.toFixed(1), y2.toFixed(1),
        'L', xGutter.toFixed(1), y3.toFixed(1),
        'L', xGutter.toFixed(1), yEnd.toFixed(1),
      ].join(' ');
      points = [
        { id: 1, x: xGutter, y: y1, frac: clamp01(y1 / Math.max(1, yEnd)) },
        { id: 2, x: xGutter, y: y2, frac: clamp01(y2 / Math.max(1, yEnd)) },
        { id: 3, x: xGutter, y: y3, frac: clamp01(y3 / Math.max(1, yEnd)) },
      ];
    } else {
      const xStart = w * 0.5;
      const x1 = w * 0.84;
      const x2 = w * 0.16;
      const x3 = w * 0.84;
      const xEnd = w * 0.5;

      d = [
        'M', xStart.toFixed(1), '18',
        'C', xStart.toFixed(1), ((18 + y1) * 0.55).toFixed(1),
        x1.toFixed(1), ((18 + y1) * 0.45).toFixed(1),
        x1.toFixed(1), y1.toFixed(1),
        'C', x1.toFixed(1), (y1 + (y2 - y1) * 0.62).toFixed(1),
        x2.toFixed(1), (y1 + (y2 - y1) * 0.38).toFixed(1),
        x2.toFixed(1), y2.toFixed(1),
        'C', x2.toFixed(1), (y2 + (y3 - y2) * 0.62).toFixed(1),
        x3.toFixed(1), (y2 + (y3 - y2) * 0.38).toFixed(1),
        x3.toFixed(1), y3.toFixed(1),
        'C', x3.toFixed(1), (y3 + (yEnd - y3) * 0.55).toFixed(1),
        xEnd.toFixed(1), (y3 + (yEnd - y3) * 0.55).toFixed(1),
        xEnd.toFixed(1), yEnd.toFixed(1),
      ].join(' ');
      points = [
        { id: 1, x: x1, y: y1, frac: clamp01(y1 / Math.max(1, yEnd)) },
        { id: 2, x: x2, y: y2, frac: clamp01(y2 / Math.max(1, yEnd)) },
        { id: 3, x: x3, y: y3, frac: clamp01(y3 / Math.max(1, yEnd)) },
      ];
    }

    track.setAttribute('d', d);
    signal.setAttribute('d', d);

    let totalLen = h;
    try {
      totalLen = signal.getTotalLength();
    } catch {
      totalLen = h;
    }
    ribbonTotalLengthRef.current = totalLen;
    signal.style.strokeDasharray = totalLen.toFixed(2);
    ribbonWaypointsRef.current = points;
    setRibbonWaypoints(points);

    updateScrollChoreography();
  }, [updateScrollChoreography]);

  const scheduleGeometryRefresh = useCallback(() => {
    if (typeof window === 'undefined' || geoRafRef.current) return;
    geoRafRef.current = window.requestAnimationFrame(() => {
      geoRafRef.current = 0;
      rebuildRibbonGeometry();
    });
  }, [rebuildRibbonGeometry]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const scheduleScrollTick = () => {
      if (!scrollRafRef.current) {
        scrollRafRef.current = window.requestAnimationFrame(updateScrollChoreography);
      }
    };

    window.addEventListener('scroll', scheduleScrollTick, { passive: true });
    window.addEventListener('resize', scheduleGeometryRefresh, { passive: true });

    const mq = typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)')
      : null;
    mq?.addEventListener?.('change', scheduleScrollTick);

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && ribbonStageRef.current) {
      observer = new ResizeObserver(scheduleGeometryRefresh);
      observer.observe(ribbonStageRef.current);
    }

    scheduleGeometryRefresh();

    return () => {
      window.removeEventListener('scroll', scheduleScrollTick);
      window.removeEventListener('resize', scheduleGeometryRefresh);
      mq?.removeEventListener?.('change', scheduleScrollTick);
      observer?.disconnect();
      if (scrollRafRef.current) window.cancelAnimationFrame(scrollRafRef.current);
      if (geoRafRef.current) window.cancelAnimationFrame(geoRafRef.current);
      scrollRafRef.current = 0;
      geoRafRef.current = 0;
    };
  }, [scheduleGeometryRefresh, updateScrollChoreography]);

  const doubledToolchain = useMemo(() => [...TOOLCHAIN_INDEX, ...TOOLCHAIN_INDEX], []);

  return (
    <PublicSiteShell
      locale={locale}
      onLocaleChange={setLocale}
      activePath="/developers"
      shellClassName="public-developers-page"
    >
      {/* Chapter 1: Sticky Pinned Atmospheric Jade-Aurora Hero */}
      <section className="dev-story-hero" ref={heroStageRef} aria-labelledby="dev-hero-title">
        <div className="dev-story-hero-pinned">
          <div className="dev-story-hero-aurora" aria-hidden="true">
            <span className="dev-story-hero-orb is-orb-1" />
            <span className="dev-story-hero-orb is-orb-2" />
            <span className="dev-story-hero-grid" />
          </div>

          <div className="dev-story-hero-depth" aria-hidden="true">
            {copy.hero.depthCards.map((card, idx) => (
              <div
                key={card.label}
                className={`dev-story-depth-card is-pos-${idx + 1}`}
                data-parallax-depth={idx === 0 ? '0.14' : idx === 1 ? '-0.16' : '0.2'}
                data-tone={card.tone}
              >
                <span className="dev-story-depth-label">{card.label}</span>
                <code className="dev-story-depth-value">{card.value}</code>
              </div>
            ))}
          </div>

          <div className="dev-story-hero-inner">
            <span className="dev-story-eyebrow">{copy.hero.eyebrow}</span>
            <h1 id="dev-hero-title" className="dev-story-hero-title">
              {copy.hero.titleLines.map((line) => (
                <span key={line} className="dev-story-hero-line">{line}</span>
              ))}
            </h1>
            <p className="dev-story-hero-lead">{copy.hero.lead}</p>

            <div className="dev-story-hero-actions">
              <a href="#start-with-ai" className="dev-story-btn dev-story-btn-primary">
                <span>{copy.hero.primaryCta}</span>
                <ArrowRight size={16} aria-hidden="true" />
              </a>
              <a href="#scene-demo" className="dev-story-btn dev-story-btn-ghost">
                <span>{copy.hero.secondaryCta}</span>
              </a>
            </div>

            <a href="#story-sheet" className="dev-story-scroll-cue">
              <span>{copy.hero.scrollCue}</span>
              <ChevronDown size={15} aria-hidden="true" />
            </a>
          </div>
        </div>
      </section>

      {/* Chapter 2: Main Warm Alabaster Sheet Sliding Over Pinned Hero */}
      <div className="dev-story-sheet" id="story-sheet" ref={storySheetRef}>
        {/* Continuous Scroll-Driven Signal Ribbon Connecting 3 Story Beats */}
        <div className="dev-story-ribbon-stage" ref={ribbonStageRef} data-ribbon-progress="0">
          <svg
            className="dev-story-ribbon-svg"
            ref={ribbonSvgRef}
            aria-hidden="true"
            focusable="false"
          >
            <path className="dev-ribbon-track" ref={ribbonTrackRef} d="" fill="none" />
            <path className="dev-ribbon-signal" ref={ribbonSignalRef} d="" fill="none" />
            <g className="dev-ribbon-nodes">
              {ribbonWaypoints.map((pt) => (
                <circle
                  key={pt.id}
                  className="dev-ribbon-waypoint"
                  data-waypoint={pt.id}
                  cx={pt.x.toFixed(1)}
                  cy={pt.y.toFixed(1)}
                  r={ribbonCompact ? 4.5 : 8}
                />
              ))}
            </g>
            <circle
              className="dev-ribbon-head"
              ref={ribbonHeadRef}
              cx="-20"
              cy="-20"
              r={ribbonCompact ? 4 : 6}
            />
          </svg>

          {/* Beat 1: Dual-Window Interactive Demo */}
          <section
            className="dev-story-beat dev-beat-demo"
            id="scene-demo"
            ref={beatDemoRef}
            data-story-beat="1"
            aria-labelledby="beat-demo-title"
          >
            <div className="dev-story-container">
              <header className="dev-beat-header">
                <span className="dev-beat-tag">{copy.dualWindow.stepTag}</span>
                <h2 className="dev-beat-title" id="beat-demo-title">{copy.dualWindow.title}</h2>
                <p className="dev-beat-lead">{copy.dualWindow.lead}</p>
              </header>
              <DualWindowDemo locale={locale} onLayoutChange={scheduleGeometryRefresh} />
            </div>
          </section>

          {/* Beat 2: 2D Coexistence Matrix (#architecture) */}
          <section
            className="dev-story-beat dev-beat-matrix"
            id="architecture"
            ref={beatMatrixRef}
            data-story-beat="2"
            aria-labelledby="beat-matrix-title"
          >
            <div className="dev-story-container">
              <header className="dev-beat-header is-right">
                <span className="dev-beat-tag">{copy.matrix2d.stepTag}</span>
                <h2 className="dev-beat-title" id="beat-matrix-title">{copy.matrix2d.title}</h2>
                <p className="dev-beat-lead">{copy.matrix2d.lead}</p>
              </header>
              <Matrix2DScene locale={locale} onLayoutChange={scheduleGeometryRefresh} />
            </div>
          </section>

          {/* Beat 3: Evolving Reader Orbit */}
          <section
            className="dev-story-beat dev-beat-orbit"
            id="scene-orbit"
            ref={beatOrbitRef}
            data-story-beat="3"
            aria-labelledby="beat-orbit-title"
          >
            <div className="dev-story-container">
              <header className="dev-beat-header">
                <div className="dev-beat-tag-row">
                  <span className="dev-beat-tag">{copy.readerOrbit.stepTag}</span>
                  <span className="dev-beat-scenario-badge">{copy.readerOrbit.scenarioBadge}</span>
                </div>
                <h2 className="dev-beat-title" id="beat-orbit-title">{copy.readerOrbit.title}</h2>
                <p className="dev-beat-lead">{copy.readerOrbit.lead}</p>
              </header>
              <ReaderOrbitScene locale={locale} onLayoutChange={scheduleGeometryRefresh} />
            </div>
          </section>
        </div>

        {/* Chapter 3: Mid-Page Full-Bleed Rounded Mint Callout Sheet */}
        <section className="dev-callout-band" id="scene-callout" aria-labelledby="dev-callout-title">
          <div className="dev-callout-sheet">
            <div className="dev-story-container">
              <header className="dev-callout-header">
                <span className="dev-section-eyebrow">{copy.callout.eyebrow}</span>
                <h2 className="dev-section-title" id="dev-callout-title">{copy.callout.title}</h2>
              </header>
              <div className="dev-callout-pillars">
                {copy.callout.pillars.map((pillar) => (
                  <article key={pillar.id} className="dev-callout-pillar" data-pillar-id={pillar.id}>
                    <span className="dev-callout-pillar-num">{pillar.number}</span>
                    <h3>{pillar.title}</h3>
                    <p>{pillar.body}</p>
                  </article>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* Chapter 4: Split-Z Multi-Plane Depth Pause */}
        <section className="dev-splitz-section" id="scene-splitz" aria-labelledby="dev-splitz-title">
          <div className="dev-story-container">
            <header className="dev-splitz-header">
              <span className="dev-section-eyebrow">{copy.splitZ.eyebrow}</span>
              <h2 className="dev-section-title" id="dev-splitz-title">{copy.splitZ.title}</h2>
              <p className="dev-section-lead">{copy.splitZ.caption}</p>
            </header>
          </div>

          <div className="dev-splitz-viewport" ref={splitzViewportRef} data-scene="split-z">
            <div className="dev-splitz-plane dev-splitz-plane-bg" data-z-plane="bg" aria-hidden="true">
              <div className="dev-splitz-grid" />
              <div className="dev-splitz-aura" />
            </div>

            <div className="dev-splitz-plane dev-splitz-plane-ribbon" data-z-plane="ribbon" aria-hidden="true">
              <div className="dev-splitz-ribbon-band">
                <div className="dev-splitz-ribbon-track">
                  <span>{copy.splitZ.ribbonText}</span>
                  <span>{copy.splitZ.ribbonText}</span>
                  <span>{copy.splitZ.ribbonText}</span>
                  <span>{copy.splitZ.ribbonText}</span>
                </div>
              </div>
            </div>

            <div className="dev-splitz-plane dev-splitz-plane-glass" data-z-plane="glass">
              <div className="dev-splitz-glass-frame">
                <div className="dev-splitz-glass-bar">
                  <span className="dev-dw-dots" aria-hidden="true">
                    <i />
                    <i />
                    <i />
                  </span>
                  <code className="dev-splitz-filename">{copy.splitZ.fileName}</code>
                  <div className="dev-splitz-bar-actions">
                    <span className="dev-splitz-badge">{copy.splitZ.badge}</span>
                    <button
                      type="button"
                      data-splitz-copy=""
                      data-copy-status={glassCopyStatus}
                      className={`dev-splitz-copy-btn${glassCopyStatus === 'copied' ? ' is-copied' : glassCopyStatus === 'error' ? ' is-error' : ''}`}
                      onClick={() => void copyGlassCode(DEVELOPERS_CODE_EXAMPLES.glass)}
                    >
                      {glassCopyStatus === 'copied' ? (
                        <Check size={13} aria-hidden="true" />
                      ) : (
                        <Clipboard size={13} aria-hidden="true" />
                      )}
                      <span>{glassCopyLabel}</span>
                    </button>
                  </div>
                </div>
                <div className="dev-splitz-code-wrap">
                  <pre tabIndex={0}><code>{highlightedGlass}</code></pre>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Chapter 5: Sticky Thesis + 4 Alternating-Tilt Proof Cards (#proof) */}
        <section className="dev-proof-section" id="proof" aria-labelledby="dev-proof-title">
          <div className="dev-story-container">
            <div className="dev-proof-layout">
              <div className="dev-proof-sticky-col">
                <div className="dev-proof-sticky-inner">
                  <span className="dev-section-eyebrow">{copy.proof.eyebrow}</span>
                  <h2 className="dev-section-title" id="dev-proof-title">{copy.proof.title}</h2>
                  <p className="dev-section-lead">{copy.proof.body}</p>

                  <div className="dev-proof-boundaries">
                    <div className="dev-proof-boundary-group is-keep">
                      <h3>{copy.proof.keepTitle}</h3>
                      <ul>
                        {copy.proof.keepItems.map((line) => (
                          <li key={line}>
                            <Check size={15} aria-hidden="true" />
                            <span>{line}</span>
                          </li>
                        ))}
                      </ul>
                    </div>

                    <div className="dev-proof-boundary-group is-limits">
                      <h3>{copy.proof.limitsTitle}</h3>
                      <ul>
                        {copy.proof.limitsItems.map((line) => (
                          <li key={line}>
                            <ShieldCheck size={15} aria-hidden="true" />
                            <span>{line}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>

                  <PublicSiteLink
                    to={withLocaleQuery('/platform#capabilities', locale)}
                    className="dev-proof-platform-link"
                  >
                    <span>{copy.proof.platformLinkLabel}</span>
                    <ArrowRight size={15} aria-hidden="true" />
                  </PublicSiteLink>
                </div>
              </div>

              <div className="dev-proof-cards-col">
                {copy.proof.cases.map((item) => (
                  <article
                    key={item.id}
                    className="dev-proof-card"
                    data-proof={item.id}
                    data-accent={item.accent}
                    style={{ '--dev-card-tilt': `${item.tilt}deg` } as CSSProperties}
                  >
                    <div className="dev-proof-card-top">
                      <span className="dev-proof-card-icon">{renderProofIcon(item.icon)}</span>
                      <span className="dev-proof-card-badge">{item.badge}</span>
                    </div>
                    <h3 className="dev-proof-card-name">{item.name}</h3>
                    <p className="dev-proof-card-summary">{item.summary}</p>
                    <div className="dev-proof-card-links">
                      {item.links.map((lnk) => (
                        <a
                          key={lnk.href}
                          className="dev-proof-source-link"
                          href={lnk.href}
                          target="_blank"
                          rel="noreferrer"
                          aria-label={`${item.name} · ${lnk.label} (${copy.proof.sourceActionLabel})`}
                        >
                          <code>{lnk.label}</code>
                          <ArrowUpRight size={13} aria-hidden="true" />
                        </a>
                      ))}
                    </div>
                  </article>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* Chapter 6: Opposing Marquee Ecosystem Rails */}
        <section className="dev-marquee-section" id="scene-marquee" aria-labelledby="dev-marquee-label">
          <div className="dev-story-container">
            <p className="dev-marquee-label" id="dev-marquee-label">{copy.marquee.label}</p>
          </div>
          <div className="dev-marquee-rails">
            <div className="dev-marquee-rail is-forward">
              {[false, true].map((isDup) => (
                <div
                  key={isDup ? 'apps-dup' : 'apps-main'}
                  className="dev-marquee-track"
                  aria-hidden={isDup ? 'true' : undefined}
                >
                  {copy.marquee.topApps.map((app) => (
                    <span key={`${isDup ? 'd-' : ''}${app.name}`} className="dev-marquee-chip is-app">
                      <strong>{app.name}</strong>
                      <span>{app.tag}</span>
                    </span>
                  ))}
                </div>
              ))}
            </div>

            <div className="dev-marquee-rail is-reverse">
              {[false, true].map((isDup) => (
                <div
                  key={isDup ? 'pkgs-dup' : 'pkgs-main'}
                  className="dev-marquee-track"
                  aria-hidden={isDup ? 'true' : undefined}
                >
                  {doubledToolchain.map((pkg, idx) => (
                    <a
                      key={`${isDup ? 'd-' : ''}${pkg.id}-${idx}`}
                      className="dev-marquee-chip is-pkg"
                      href={pkg.href}
                      target="_blank"
                      rel="noreferrer"
                      tabIndex={isDup || idx >= TOOLCHAIN_INDEX.length ? -1 : undefined}
                    >
                      <code>{pkg.name}</code>
                      <small>{pkg.license}</small>
                    </a>
                  ))}
                </div>
              ))}
            </div>
          </div>
        </section>
      </div>

      {/* Chapter 7: Rounded-Top High-Contrast Finale Launchpad (#start-with-ai) */}
      <section className="dev-story-finale" id="start-with-ai" aria-labelledby="dev-lp-title">
        <div className="dev-story-container">
          <div className="dev-launchpad-layout">
            <div className="dev-launchpad-intro">
              <span className="dev-finale-eyebrow">{copy.launchpad.eyebrow}</span>
              <h2 className="dev-finale-title" id="dev-lp-title">{copy.launchpad.title}</h2>
              <p className="dev-finale-body">{copy.launchpad.body}</p>

              <div className="dev-launchpad-guides">
                <a
                  className="dev-story-btn dev-btn-finale-primary"
                  href={links.developWithAiUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  <span>{copy.launchpad.guides.aiGuide}</span>
                  <ArrowUpRight size={15} aria-hidden="true" />
                </a>

                <div className="dev-launchpad-secondary-links">
                  <a
                    className="dev-finale-link"
                    href={links.agentBootstrapUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <span>{copy.launchpad.guides.agent}</span>
                    <ArrowUpRight size={14} aria-hidden="true" />
                  </a>
                  <a
                    className="dev-finale-link"
                    href={links.createGuideUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <span>{copy.launchpad.guides.manual}</span>
                    <ArrowUpRight size={14} aria-hidden="true" />
                  </a>
                </div>
              </div>
            </div>

            <div className="dev-launchpad-card">
              <div className="dev-lp-tabs" role="tablist" aria-label={copy.launchpad.tabsAriaLabel}>
                {LAUNCHPAD_TAB_ORDER.map((tabId, index) => {
                  const active = tabId === activeTab;
                  return (
                    <button
                      key={tabId}
                      id={`dev-launchpad-tab-${tabId}`}
                      type="button"
                      role="tab"
                      data-launchpad-tab={tabId}
                      className={`dev-lp-tab-btn${active ? ' is-active' : ''}`}
                      aria-selected={active}
                      aria-controls="dev-launchpad-panel"
                      tabIndex={active ? 0 : -1}
                      onKeyDown={(event) => {
                        const count = LAUNCHPAD_TAB_ORDER.length;
                        let next: number;
                        switch (event.key) {
                          case 'ArrowLeft': next = (index + count - 1) % count; break;
                          case 'ArrowRight': next = (index + 1) % count; break;
                          case 'Home': next = 0; break;
                          case 'End': next = count - 1; break;
                          default: return;
                        }
                        event.preventDefault();
                        const tab = LAUNCHPAD_TAB_ORDER[next]!;
                        handleSelectTab(tab);
                        document.getElementById(`dev-launchpad-tab-${tab}`)?.focus();
                      }}
                      onClick={() => handleSelectTab(tabId)}
                    >
                      {renderLaunchpadTabIcon(tabId)}
                      <span>{copy.launchpad.tabs[tabId]}</span>
                    </button>
                  );
                })}
              </div>

              <div
                id="dev-launchpad-panel"
                role="tabpanel"
                aria-labelledby={`dev-launchpad-tab-${activeTab}`}
              >
                <div className="dev-lp-meta">
                  <span className="dev-lp-badge">{copy.launchpad.badges[activeTab]}</span>
                  <div className="dev-lp-meta-actions">
                    {activeTab === 'code' ? (
                      <div
                        className="dev-lp-flavor-group"
                        role="group"
                        aria-label={copy.launchpad.codeFlavorAriaLabel}
                      >
                        {(['sdk', 'vercel'] as const).map((flavor) => (
                          <button
                            key={flavor}
                            type="button"
                            data-code-flavor={flavor}
                            className={`dev-lp-flavor-btn${codeFlavor === flavor ? ' is-active' : ''}`}
                            aria-pressed={codeFlavor === flavor}
                            onClick={() => handleSelectCodeFlavor(flavor)}
                          >
                            {copy.launchpad.codeFlavors[flavor]}
                          </button>
                        ))}
                      </div>
                    ) : null}

                    <button
                      type="button"
                      data-copy-status={copyStatus}
                      className={`dev-lp-copy-btn${copyStatus === 'copied' ? ' is-copied' : copyStatus === 'error' ? ' is-error' : ''}`}
                      onClick={handleCopy}
                    >
                      {copyStatus === 'copied' ? (
                        <Check size={14} aria-hidden="true" />
                      ) : (
                        <Clipboard size={14} aria-hidden="true" />
                      )}
                      <span>{copyLabel}</span>
                    </button>
                  </div>
                </div>

                <div className={`dev-lp-content${activeTab === 'code' ? ' is-code' : ' is-prompt'}`}>
                  <pre tabIndex={0}>
                    <code>
                      {activeTab === 'code' ? (
                        <Fragment>{highlightedLaunchpadCode}</Fragment>
                      ) : (
                        activeContent
                      )}
                    </code>
                  </pre>
                </div>

                <div className="dev-lp-foot">
                  <p className="dev-lp-hint">{copy.launchpad.hints[activeTab]}</p>
                  {copyStatus === 'error' ? (
                    <p role="status" className="dev-lp-copy-status is-error">
                      {copy.launchpad.copyError}
                    </p>
                  ) : (
                    <span role="status" className="sr-only">
                      {copyStatus === 'copied' ? copy.launchpad.copiedButton : ''}
                    </span>
                  )}
                </div>
              </div>
            </div>
          </div>

          <div id="surfaces" className="dev-finale-toolchain">
            <div className="dev-finale-toolchain-head">
              <span className="dev-finale-toolchain-label">{copy.launchpad.toolchainLabel}</span>
              <div className="dev-finale-community-links">
                <PublicSiteLink
                  to={withLocaleQuery('/apps#apps-catalog', locale)}
                  className="dev-finale-link"
                >
                  <span>{copy.launchpad.guides.catalog}</span>
                  <ArrowRight size={14} aria-hidden="true" />
                </PublicSiteLink>
                <a
                  className="dev-finale-link"
                  href={links.githubUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  <span>{copy.launchpad.guides.github}</span>
                  <ArrowUpRight size={14} aria-hidden="true" />
                </a>
                <a
                  className="dev-finale-link"
                  href={links.discordUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  <span>{copy.launchpad.guides.discord}</span>
                  <ArrowUpRight size={14} aria-hidden="true" />
                </a>
              </div>
            </div>

            <div className="dev-finale-toolchain-chips">
              {TOOLCHAIN_INDEX.map((pkg) => (
                <a
                  key={pkg.id}
                  href={pkg.href}
                  target="_blank"
                  rel="noreferrer"
                  className="dev-finale-toolchain-chip"
                >
                  <code>{pkg.name}</code>
                  <small>{pkg.license}</small>
                  <ArrowUpRight size={13} aria-hidden="true" />
                </a>
              ))}
            </div>
          </div>

          <div className="dev-finale-closing">
            <p className="dev-finale-wordmark">{copy.launchpad.closingWordmark}</p>
            <p className="dev-finale-caption">{copy.launchpad.closingCaption}</p>
          </div>
        </div>
      </section>
    </PublicSiteShell>
  );
}
