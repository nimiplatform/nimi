import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  Cloud,
  Cpu,
  FileText,
  Globe,
  Lock,
  Play,
  Plug,
  Server,
  UserRound,
} from 'lucide-react';
import type { LandingLocale } from '../landing/i18n/locale.js';
import {
  DEVELOPERS_PAGE_COPY,
  type UserAModelMode,
  type UserBAccessMode,
} from './developers-copy.js';

export interface DualWindowDemoProps {
  readonly locale: LandingLocale;
  readonly onLayoutChange?: () => void;
}

type PulseState = 'idle' | 'running' | 'done';

function prefersReducedMotion(): boolean {
  return Boolean(
    typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  );
}

export function DualWindowDemo({ locale, onLayoutChange }: DualWindowDemoProps) {
  const dw = DEVELOPERS_PAGE_COPY[locale].dualWindow;
  const wA = dw.windowA;
  const wB = dw.windowB;

  const [userAMode, setUserAMode] = useState<UserAModelMode>('local');
  const [pulseState, setPulseState] = useState<PulseState>('idle');
  const [pulseHop, setPulseHop] = useState<number>(-1);
  const [userBMode, setUserBMode] = useState<UserBAccessMode>('guest');
  const [userBJustTransformed, setUserBJustTransformed] = useState(false);

  const pulseTimersRef = useRef<number[]>([]);
  const transformTimerRef = useRef<number | null>(null);

  const clearPulseTimers = useCallback(() => {
    for (const timer of pulseTimersRef.current) {
      window.clearTimeout(timer);
    }
    pulseTimersRef.current = [];
  }, []);

  useEffect(() => {
    return () => {
      clearPulseTimers();
      if (transformTimerRef.current !== null) {
        window.clearTimeout(transformTimerRef.current);
      }
    };
  }, [clearPulseTimers]);

  useEffect(() => {
    onLayoutChange?.();
  }, [locale, pulseState, userAMode, userBMode, onLayoutChange]);

  const handleSelectUserAMode = (next: UserAModelMode) => {
    if (next === userAMode) return;
    clearPulseTimers();
    setUserAMode(next);
    setPulseState('idle');
    setPulseHop(-1);
  };

  const handleSummarize = () => {
    clearPulseTimers();

    if (prefersReducedMotion()) {
      setPulseState('done');
      setPulseHop(3);
      return;
    }

    setPulseState('running');
    setPulseHop(0);

    const hopTimings = [240, 500, 760];
    hopTimings.forEach((delay, idx) => {
      pulseTimersRef.current.push(
        window.setTimeout(() => {
          setPulseHop(idx + 1);
        }, delay),
      );
    });

    pulseTimersRef.current.push(
      window.setTimeout(() => {
        setPulseState('done');
        setPulseHop(3);
      }, 1020),
    );
  };

  const triggerUserBMode = (next: UserBAccessMode) => {
    if (next === userBMode) return;
    setUserBMode(next);
    setUserBJustTransformed(true);
    if (transformTimerRef.current !== null) {
      window.clearTimeout(transformTimerRef.current);
    }
    transformTimerRef.current = window.setTimeout(() => {
      transformTimerRef.current = null;
      setUserBJustTransformed(false);
    }, 600);
  };

  const modeA = wA.modes[userAMode];
  const isBConnected = userBMode === 'connected';
  const modeB = isBConnected ? wB.connected : wB.guest;
  const showSummary = pulseState === 'done';

  return (
    <div
      className="dev-dw-shell"
      data-scene="dual-window"
      role="region"
      aria-label={dw.regionLabel}
    >
      {/* Shared Static Origin */}
      <div className="dev-dw-origin">
        <div className="dev-dw-origin-pill">
          <Globe size={14} aria-hidden="true" />
          <code className="dev-dw-origin-host">{dw.originHost}</code>
          <span className="dev-dw-origin-badge">{dw.originBadge}</span>
        </div>
        <p className="dev-dw-origin-caption">{dw.originCaption}</p>
      </div>

      {/* Origin Branch SVG */}
      <div className="dev-dw-branch">
        <svg
          className="dev-dw-branch-svg"
          viewBox="0 0 640 46"
          preserveAspectRatio="none"
          aria-hidden="true"
          focusable="false"
        >
          <path d="M320 0 V18" className="dev-dw-branch-line" fill="none" />
          <path d="M320 18 C320 28, 160 16, 160 40" className="dev-dw-branch-line is-active" fill="none" />
          <path
            d="M320 18 C320 28, 480 16, 480 40"
            className={`dev-dw-branch-line ${isBConnected ? 'is-active' : 'is-guest'}`}
            fill="none"
          />
          <circle cx="320" cy="18" r="3.5" className="dev-dw-branch-dot" />
          <circle cx="160" cy="40" r="3.5" className="dev-dw-branch-dot is-active" />
          <circle cx="480" cy="40" r="3.5" className={`dev-dw-branch-dot ${isBConnected ? 'is-active' : 'is-guest'}`} />
        </svg>
        <span className="dev-dw-branch-caption">{dw.branchCaption}</span>
      </div>

      {/* Two Browser Windows */}
      <div className="dev-dw-windows">
        {/* Window A */}
        <article
          className="dev-dw-window is-connected"
          data-window="user-a"
          data-route-mode={userAMode}
          data-pulse-state={pulseState}
          data-pulse-hop={pulseHop}
        >
          <div className="dev-dw-chrome">
            <span className="dev-dw-dots" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            <span className="dev-dw-url">
              <Lock size={12} aria-hidden="true" />
              <code>{dw.originHost}</code>
            </span>
            <span className="dev-dw-user-tag is-a">{wA.userTag}</span>
          </div>

          <div className="dev-dw-body">
            <div className="dev-dw-head-row">
              <span className="dev-dw-shelf-heading">
                <BookOpen size={14} aria-hidden="true" />
                <span>{wA.libraryHeading}</span>
              </span>
              <div className="dev-dw-seg-toggle" role="group" aria-label={wA.modeAriaLabel}>
                <button
                  type="button"
                  data-dual-a-mode="local"
                  className={userAMode === 'local' ? 'is-active' : undefined}
                  aria-pressed={userAMode === 'local'}
                  onClick={() => handleSelectUserAMode('local')}
                >
                  <Cpu size={13} aria-hidden="true" />
                  <span>{wA.modes.local.label}</span>
                </button>
                <button
                  type="button"
                  data-dual-a-mode="cloud"
                  className={userAMode === 'cloud' ? 'is-active' : undefined}
                  aria-pressed={userAMode === 'cloud'}
                  onClick={() => handleSelectUserAMode('cloud')}
                >
                  <Cloud size={13} aria-hidden="true" />
                  <span>{wA.modes.cloud.label}</span>
                </button>
              </div>
            </div>

            <ul className="dev-dw-shelf" data-shelf-kind="private-a">
              {wA.books.map((book) => (
                <li
                  key={book.id}
                  className={`dev-dw-book-item${book.active ? ' is-selected' : ''}`}
                >
                  <span className="dev-dw-book-tag">{book.tag}</span>
                  <span className="dev-dw-book-title">{book.title}</span>
                </li>
              ))}
            </ul>

            <div className="dev-dw-action-bar">
              <button
                type="button"
                className={`dev-dw-summarize-btn${pulseState === 'running' ? ' is-running' : ''}${pulseState === 'done' ? ' is-done' : ''}`}
                data-dual-a-summarize=""
                aria-busy={pulseState === 'running'}
                onClick={handleSummarize}
              >
                <Play size={12} fill="currentColor" aria-hidden="true" />
                <span className="dev-dw-summarize-label">
                  {pulseState === 'running' ? wA.summarizingButton : wA.summarizeButton}
                </span>
              </button>
              <span className="dev-dw-illustrative-tag">{wA.illustrativeBadge}</span>
            </div>

            <div className="dev-dw-pulse-track" aria-label={wA.illustrativeBadge}>
              {modeA.hops.map((hopLabel, idx) => {
                const isLit = pulseState === 'done' || (pulseState === 'running' && idx <= pulseHop);
                const isCurrent = pulseState === 'running' && idx === pulseHop;
                return (
                  <span key={`${userAMode}-${hopLabel}`} className="dev-dw-pulse-hop-wrap">
                    <span
                      className={`dev-dw-pulse-hop${isLit ? ' is-lit' : ''}${isCurrent ? ' is-current' : ''}`}
                      data-pulse-hop-idx={idx}
                    >
                      {hopLabel}
                    </span>
                    {idx < modeA.hops.length - 1 ? (
                      <span className="dev-dw-pulse-sep" aria-hidden="true">
                        <ArrowRight size={12} />
                      </span>
                    ) : null}
                  </span>
                );
              })}
            </div>

            {showSummary ? (
              <div
                className="dev-dw-summary-result"
                data-dw-summary-box=""
                data-summary-visible="true"
                aria-live="polite"
              >
                <div className="dev-dw-summary-head">
                  <strong className="dev-dw-summary-title">{modeA.summaryTitle}</strong>
                  <span className="dev-dw-summary-chip">{wA.illustrativeBadge}</span>
                </div>
                <p className="dev-dw-summary-text">{modeA.summaryText}</p>
              </div>
            ) : null}
          </div>

          <div className="dev-dw-wire is-connected">
            <span className="dev-dw-wire-line" aria-hidden="true" />
            <span className="dev-dw-wire-pill">{wA.statusBadge}</span>
          </div>

          <div className={`dev-dw-runtime-dock is-connected is-${userAMode}`}>
            <div className="dev-dw-runtime-head">
              <span className="dev-dw-runtime-title">
                {userAMode === 'local' ? <Cpu size={14} aria-hidden="true" /> : <Cloud size={14} aria-hidden="true" />}
                <strong>{modeA.runtimeTitle}</strong>
              </span>
              <span className="dev-dw-route-badge" data-live-badge="user-a">
                {modeA.routeBadge}
              </span>
            </div>
            <p className="dev-dw-runtime-detail">{modeA.detail}</p>
          </div>
        </article>

        {/* Window B */}
        <article
          className={`dev-dw-window${isBConnected ? ' is-connected' : ' is-guest'}${userBJustTransformed ? ' is-transformed' : ''}`}
          data-window="user-b"
          data-access-mode={userBMode}
        >
          <div className="dev-dw-chrome">
            <span className="dev-dw-dots" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            <span className="dev-dw-url">
              <Lock size={12} aria-hidden="true" />
              <code>{dw.originHost}</code>
            </span>
            <span className="dev-dw-user-tag is-b">{wB.userTag}</span>
          </div>

          <div className="dev-dw-body">
            <div className="dev-dw-head-row">
              <span className="dev-dw-shelf-heading">
                {isBConnected ? <FileText size={14} aria-hidden="true" /> : <BookOpen size={14} aria-hidden="true" />}
                <span>{modeB.libraryHeading}</span>
              </span>
              <div className="dev-dw-seg-toggle" role="group" aria-label={wB.modeAriaLabel}>
                <button
                  type="button"
                  data-dual-b-mode="guest"
                  className={!isBConnected ? 'is-active' : undefined}
                  aria-pressed={!isBConnected}
                  onClick={() => triggerUserBMode('guest')}
                >
                  <UserRound size={13} aria-hidden="true" />
                  <span>{wB.guest.toggleLabel}</span>
                </button>
                <button
                  type="button"
                  data-dual-b-mode="connected"
                  className={isBConnected ? 'is-active' : undefined}
                  aria-pressed={isBConnected}
                  onClick={() => triggerUserBMode('connected')}
                >
                  <Cloud size={13} aria-hidden="true" />
                  <span>{wB.connected.toggleLabel}</span>
                </button>
              </div>
            </div>

            <ul className="dev-dw-shelf" data-shelf-kind={isBConnected ? 'connected' : 'guest'}>
              {modeB.books.map((book) => (
                <li
                  key={book.id}
                  className={`dev-dw-book-item ${isBConnected ? 'is-private' : 'is-public-sample'}`}
                >
                  <span className="dev-dw-book-tag">{book.tag}</span>
                  <span className="dev-dw-book-title">{book.title}</span>
                </li>
              ))}
            </ul>

            <div className="dev-dw-action-bar dev-dw-action-bar-b">
              <button
                type="button"
                className={`dev-dw-connect-btn ${isBConnected ? 'is-connected' : 'is-guest-cta'}`}
                data-dual-b-action=""
                onClick={() => triggerUserBMode(isBConnected ? 'guest' : 'connected')}
              >
                {isBConnected ? <UserRound size={14} aria-hidden="true" /> : <Plug size={14} aria-hidden="true" />}
                <span>{modeB.actionButton}</span>
              </button>
            </div>
          </div>

          <div className={`dev-dw-wire ${isBConnected ? 'is-connected' : 'is-guest'}`}>
            <span className="dev-dw-wire-line" aria-hidden="true" />
            <span className="dev-dw-wire-pill">{modeB.statusBadge}</span>
          </div>

          <div className={`dev-dw-runtime-dock ${isBConnected ? 'is-connected is-cloud' : 'is-guest'}`}>
            <div className="dev-dw-runtime-head">
              <span className="dev-dw-runtime-title">
                {isBConnected ? <Cloud size={14} aria-hidden="true" /> : <UserRound size={14} aria-hidden="true" />}
                <strong>{modeB.runtimeTitle}</strong>
              </span>
              <span className="dev-dw-route-badge" data-live-badge="user-b">
                {modeB.routeBadge}
              </span>
            </div>
            <p className="dev-dw-runtime-detail">{modeB.detail}</p>
          </div>
        </article>
      </div>

      {/* Coexistence Strip */}
      <div className="dev-dw-coexist">
        <span className="dev-dw-coexist-badge">
          <Server size={14} aria-hidden="true" />
          <span>{dw.coexistBadge}</span>
        </span>
        <p>{dw.coexistText}</p>
      </div>
    </div>
  );
}
