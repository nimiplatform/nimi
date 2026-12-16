import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowRight,
  BookOpen,
  Cloud,
  Cpu,
  Info,
  Languages,
  Layers,
  Lock,
  Server,
  ShieldCheck,
  Sparkles,
  Volume2,
} from 'lucide-react';
import type { LandingLocale } from '../landing/i18n/locale.js';
import {
  DAILY_RUNS_PER_USER,
  DEVELOPERS_PAGE_COPY,
  SCALE_LEVELS,
  type MatrixMode,
  type OrbitSatelliteCopy,
  type OrbitSatelliteId,
  type OrbitStepIndex,
  type ScaleTier,
} from './developers-copy.js';

export interface Matrix2DSceneProps {
  readonly locale: LandingLocale;
  readonly onLayoutChange?: () => void;
}

export function Matrix2DScene({ locale, onLayoutChange }: Matrix2DSceneProps) {
  const m = DEVELOPERS_PAGE_COPY[locale].matrix2d;
  const [matrixMode, setMatrixMode] = useState<MatrixMode>('coexist');
  const [scaleTier, setScaleTier] = useState<ScaleTier>(3);

  useEffect(() => {
    onLayoutChange?.();
  }, [locale, matrixMode, scaleTier, onLayoutChange]);

  const scale = SCALE_LEVELS[scaleTier];
  const visibleUsers = m.users.slice(0, scale.visibleUserCount);
  const overflowCount = Math.max(0, scale.users - scale.visibleUserCount);
  const overflowLabel = overflowCount.toLocaleString('en-US');

  const spreadSummaryText = scale.hasOverflow
    ? `${m.coexist.horizontalTotalPrefix} ${scale.userCountLabel} ${m.coexist.horizontalTotalSuffix}`
    : m.coexist.horizontalFormula;

  return (
    <div
      className="dev-m2d-shell"
      data-scene="matrix-2d"
      data-active-scale={scale.compactCount}
      data-user-count={visibleUsers.length}
    >
      <div className="dev-m2d-toolbar">
        <div className="dev-m2d-mode-switch" role="group" aria-label={m.modeAriaLabel}>
          <button
            type="button"
            data-m2d-mode="legacy"
            className={matrixMode === 'legacy' ? 'is-active' : undefined}
            aria-pressed={matrixMode === 'legacy'}
            onClick={() => setMatrixMode('legacy')}
          >
            {m.modes.legacy}
          </button>
          <button
            type="button"
            data-m2d-mode="coexist"
            className={matrixMode === 'coexist' ? 'is-active' : undefined}
            aria-pressed={matrixMode === 'coexist'}
            onClick={() => setMatrixMode('coexist')}
          >
            {m.modes.coexist}
          </button>
        </div>

        <div className="dev-m2d-scale-group" role="group" aria-label={m.scaleAriaLabel}>
          {SCALE_LEVELS.map((lvl) => {
            const active = lvl.id === scaleTier;
            return (
              <button
                key={lvl.id}
                type="button"
                data-scale-tier={lvl.id}
                data-scale-option={lvl.compactCount}
                className={`dev-m2d-pill${active ? ' is-active' : ''}`}
                aria-pressed={active}
                onClick={() => setScaleTier(lvl.id)}
              >
                {lvl.label[locale]}
              </button>
            );
          })}
        </div>
      </div>

      <p className="dev-m2d-assumption">{m.assumption}</p>

      {matrixMode === 'legacy' ? (
        <div
          className="dev-m2d-panel is-legacy"
          data-matrix-mode="legacy"
          data-axis="vertical"
          data-visible-users={visibleUsers.length}
        >
          <div className="dev-m2d-panel-top">
            <span className="dev-m2d-mode-badge is-legacy">{m.legacy.badge}</span>
            <span className="dev-m2d-ratio-badge is-legacy">{scale.compactCount} → 1</span>
          </div>
          <h3 className="dev-m2d-panel-title">{m.legacy.title}</h3>

          <div className="dev-m2d-legacy-layout">
            <div className="dev-m2d-v-stage">
              <p className="dev-m2d-axis-note">{m.legacy.axisNote}</p>
              <div className="dev-m2d-v-grid">
                <div className="dev-m2d-v-users">
                  <span className="dev-m2d-corner" aria-hidden="true">↓ 1:M</span>
                  {visibleUsers.map((user, idx) => (
                    <span
                      key={user}
                      className="dev-m2d-user-chip"
                      data-user-node="legacy"
                      data-user-index={idx}
                    >
                      {user}
                    </span>
                  ))}
                  {scale.hasOverflow ? (
                    <span className="dev-m2d-user-chip is-overflow">+{overflowLabel}</span>
                  ) : null}
                </div>

                {m.apps.map((appName, colIdx) => (
                  <div
                    key={appName}
                    className={`dev-m2d-v-col${colIdx === 0 ? ' is-primary' : ''}`}
                  >
                    <span className="dev-m2d-app-head">{appName}</span>
                    <div className="dev-m2d-v-spine" aria-hidden="true">
                      {visibleUsers.map((user) => (
                        <span key={`${appName}-${user}`} className="dev-m2d-dot" />
                      ))}
                      {scale.hasOverflow ? <span className="dev-m2d-dot is-overflow" /> : null}
                    </div>
                    <span className="dev-m2d-v-arrow" aria-hidden="true">
                      <ArrowDown size={13} />
                    </span>
                  </div>
                ))}
              </div>
              <div className="dev-m2d-hub is-legacy">
                <Server size={14} aria-hidden="true" />
                <span>{m.legacy.hubLabel}</span>
              </div>
            </div>

            <div className="dev-m2d-volume-card is-legacy" data-daily-runs={scale.dailyRuns}>
              <span className="dev-m2d-volume-label">{m.legacy.infraLabel}</span>
              <div className="dev-m2d-volume-big">
                <strong>{scale.dailyRunsLabel}</strong>
                <span>{m.legacy.runsUnit}</span>
              </div>
              <p className="dev-m2d-volume-math">
                {scale.userCountLabel} × {DAILY_RUNS_PER_USER}
              </p>
              <p className="dev-m2d-scale-note">{m.legacy.notes[scaleTier]}</p>
            </div>
          </div>
        </div>
      ) : (
        <div
          className="dev-m2d-panel is-coexist"
          data-matrix-mode="coexist"
          data-visible-users={visibleUsers.length}
        >
          <div className="dev-m2d-panel-top">
            <span className="dev-m2d-mode-badge is-coexist">{m.coexist.badge}</span>
            <span className="dev-m2d-ratio-badge is-coexist">
              {scale.compactCount} × (1:N) + 1:M
            </span>
          </div>
          <h3 className="dev-m2d-panel-title">{m.coexist.title}</h3>

          <div className="dev-m2d-2d-grid">
            {/* Horizontal Axis: Personal Runtimes */}
            <div className="dev-m2d-axis-card is-horizontal" data-axis="horizontal">
              <div className="dev-m2d-axis-head">
                <span className="dev-m2d-axis-kicker is-personal">
                  <Layers size={14} aria-hidden="true" />
                  <span>{m.coexist.horizontalTitle}</span>
                </span>
                <span className="dev-m2d-axis-runs" data-daily-runs={scale.dailyRuns}>
                  <strong>{scale.dailyRunsLabel}</strong> {m.legacy.runsUnit}
                </span>
              </div>

              <div className="dev-m2d-h-header">
                <span className="dev-m2d-corner is-personal" aria-hidden="true">→ 1:N</span>
                <div className="dev-m2d-h-apps">
                  {m.apps.map((appName, idx) => (
                    <span
                      key={appName}
                      className={`dev-m2d-app-head is-personal${idx === 0 ? ' is-primary' : ''}`}
                    >
                      {appName}
                    </span>
                  ))}
                </div>
                <span className="dev-m2d-rt-col-head" aria-hidden="true">Runtime</span>
              </div>

              <div className="dev-m2d-h-rows">
                {visibleUsers.map((user, rowIdx) => {
                  const isCloudOnly = rowIdx === 1;
                  return (
                    <div
                      key={user}
                      className="dev-m2d-h-row"
                      data-user-node="personal"
                      data-user-index={rowIdx}
                    >
                      <span className="dev-m2d-user-chip is-personal">{user}</span>
                      <div className="dev-m2d-h-rail" aria-hidden="true">
                        <span className="dev-m2d-h-line" />
                        {m.apps.map((appName) => (
                          <span key={`${user}-${appName}`} className="dev-m2d-dot is-personal" />
                        ))}
                      </div>
                      <span className={`dev-m2d-rt-chip ${isCloudOnly ? 'is-cloud' : 'is-hybrid'}`}>
                        <ArrowRight size={12} aria-hidden="true" />
                        {isCloudOnly ? <Cloud size={13} aria-hidden="true" /> : <Cpu size={13} aria-hidden="true" />}
                        <span>{isCloudOnly ? m.coexist.runtimeCloud : m.coexist.runtimeHybrid}</span>
                      </span>
                    </div>
                  );
                })}

                {scale.hasOverflow ? (
                  <div className="dev-m2d-h-row is-overflow">
                    <span className="dev-m2d-user-chip is-personal is-overflow">+{overflowLabel}</span>
                    <div className="dev-m2d-h-rail is-overflow" aria-hidden="true">
                      <span className="dev-m2d-h-line is-dashed" />
                      <span className="dev-m2d-overflow-text">{m.overflowLabel}</span>
                    </div>
                    <span className="dev-m2d-rt-chip is-summary">
                      <ArrowRight size={12} aria-hidden="true" />
                      <span>
                        {scale.userCountLabel} {m.coexist.horizontalTotalSuffix}
                      </span>
                    </span>
                  </div>
                ) : null}
              </div>

              <div className="dev-m2d-h-summary">
                <span>{m.coexist.horizontalFormula}</span>
                {scale.hasOverflow ? <strong>{spreadSummaryText}</strong> : null}
              </div>
            </div>

            {/* Orthogonal Coexistence Bridge */}
            <div className="dev-m2d-axis-bridge" aria-hidden="true">
              <span className="dev-m2d-bridge-plus">+</span>
            </div>

            {/* Vertical Axis: Developer's Own Servers */}
            <div className="dev-m2d-axis-card is-vertical" data-axis="vertical">
              <div className="dev-m2d-axis-head">
                <span className="dev-m2d-axis-kicker is-vertical">
                  <Server size={14} aria-hidden="true" />
                  <span>{m.coexist.verticalTitle}</span>
                </span>
              </div>
              <p className="dev-m2d-v-subtitle">{m.coexist.verticalSubtitle}</p>
              <div className="dev-m2d-v-pillars">
                {m.coexist.verticalPillars.map((pillar, idx) => (
                  <div key={pillar.title} className="dev-m2d-v-pillar" data-pillar-index={idx}>
                    <strong>{pillar.title}</strong>
                    <span>{pillar.detail}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="dev-m2d-coexist-foot">
            <p className="dev-m2d-scale-note">{m.coexist.notes[scaleTier]}</p>
            <p className="dev-m2d-hardware-note">{m.coexist.hardwareNote}</p>
          </div>
        </div>
      )}
    </div>
  );
}

function renderSatelliteIcon(id: OrbitSatelliteId) {
  switch (id) {
    case 'model':
      return <Cloud size={15} aria-hidden="true" />;
    case 'translator':
      return <Languages size={15} aria-hidden="true" />;
    case 'voice':
      return <Volume2 size={15} aria-hidden="true" />;
    case 'companion':
      return <Sparkles size={15} aria-hidden="true" />;
  }
}

export interface ReaderOrbitSceneProps {
  readonly locale: LandingLocale;
  readonly onLayoutChange?: () => void;
}

type OrbitVeinGeometry = {
  readonly width: number;
  readonly height: number;
  readonly paths: Readonly<Record<OrbitSatelliteId | 'chain-tv', string>>;
};

const EMPTY_VEINS: OrbitVeinGeometry = {
  width: 0,
  height: 0,
  paths: {
    model: '',
    translator: '',
    voice: '',
    companion: '',
    'chain-tv': '',
  },
};

export function ReaderOrbitScene({ locale, onLayoutChange }: ReaderOrbitSceneProps) {
  const ro = DEVELOPERS_PAGE_COPY[locale].readerOrbit;
  const [orbitStep, setOrbitStep] = useState<OrbitStepIndex>(0);
  const [veins, setVeins] = useState<OrbitVeinGeometry>(EMPTY_VEINS);
  const visualRef = useRef<HTMLDivElement>(null);

  const activeStep = ro.steps[orbitStep];
  const attachedSet = new Set<OrbitSatelliteId>(activeStep.attachedIds);

  const recomputeVeins = useCallback(() => {
    const visual = visualRef.current;
    if (!visual) return;
    const vRect = visual.getBoundingClientRect();
    if (vRect.width < 10 || vRect.height < 10) return;

    const hub = visual.querySelector<HTMLElement>('[data-orbit-hub]');
    if (!hub) return;
    const hRect = hub.getBoundingClientRect();
    const hx = hRect.left - vRect.left + hRect.width * 0.5;
    const hy = hRect.top - vRect.top + hRect.height * 0.5;

    const satCoords: Partial<Record<OrbitSatelliteId, { x: number; y: number }>> = {};
    const nextPaths: Record<OrbitSatelliteId | 'chain-tv', string> = {
      model: '',
      translator: '',
      voice: '',
      companion: '',
      'chain-tv': '',
    };

    const sats = visual.querySelectorAll<HTMLElement>('[data-satellite-id]');
    sats.forEach((sat) => {
      const id = sat.dataset.satelliteId as OrbitSatelliteId | undefined;
      if (!id) return;
      const sRect = sat.getBoundingClientRect();
      const sx = sRect.left - vRect.left + sRect.width * 0.5;
      const sy = sRect.top - vRect.top + sRect.height * 0.5;
      satCoords[id] = { x: sx, y: sy };

      const isAbove = sy < hy;
      const startY = isAbove ? hRect.top - vRect.top + 4 : hRect.bottom - vRect.top - 4;
      const endY = isAbove ? sRect.bottom - vRect.top - 2 : sRect.top - vRect.top + 2;
      const midY = (startY + endY) * 0.5;

      nextPaths[id] =
        `M ${hx.toFixed(1)} ${startY.toFixed(1)} ` +
        `C ${hx.toFixed(1)} ${midY.toFixed(1)}, ${sx.toFixed(1)} ${midY.toFixed(1)}, ${sx.toFixed(1)} ${endY.toFixed(1)}`;
    });

    if (satCoords.translator && satCoords.voice) {
      const t = satCoords.translator;
      const v = satCoords.voice;
      const cx = (t.x + v.x) * 0.5;
      const cy = (t.y + v.y) * 0.5;
      nextPaths['chain-tv'] =
        `M ${t.x.toFixed(1)} ${t.y.toFixed(1)} ` +
        `Q ${(cx + 28).toFixed(1)} ${cy.toFixed(1)} ${v.x.toFixed(1)} ${v.y.toFixed(1)}`;
    }

    setVeins({
      width: Math.round(vRect.width),
      height: Math.round(vRect.height),
      paths: nextPaths,
    });
  }, []);

  useLayoutEffect(() => {
    const raf = window.requestAnimationFrame(recomputeVeins);
    return () => window.cancelAnimationFrame(raf);
  }, [locale, orbitStep, recomputeVeins]);

  useEffect(() => {
    onLayoutChange?.();
  }, [locale, orbitStep, onLayoutChange]);

  useEffect(() => {
    const visual = visualRef.current;
    if (!visual || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      window.requestAnimationFrame(recomputeVeins);
    });
    observer.observe(visual);
    return () => observer.disconnect();
  }, [recomputeVeins]);

  const renderSatelliteCard = (sat: OrbitSatelliteCopy) => {
    const isAttached = attachedSet.has(sat.id);
    const isNew = sat.unlockedAt === orbitStep && orbitStep > 0;
    return (
      <div
        key={sat.id}
        className={`dev-orbit-sat-card${isAttached ? ' is-attached' : ' is-locked'}${isNew ? ' is-new' : ''}`}
        data-satellite-id={sat.id}
        data-tone={sat.tone}
        data-attached={isAttached ? 'true' : 'false'}
      >
        <div className="dev-orbit-sat-top">
          <span className="dev-orbit-sat-icon">{renderSatelliteIcon(sat.id)}</span>
          <code className="dev-orbit-sat-contract">{sat.contract}</code>
        </div>
        <strong className="dev-orbit-sat-label">{sat.label}</strong>
        {sat.isPrivateIsolated ? (
          <span className="dev-orbit-sat-isolation">
            <Lock size={12} aria-hidden="true" />
            <span>{sat.sublabel}</span>
          </span>
        ) : (
          <small>{sat.sublabel}</small>
        )}
      </div>
    );
  };

  const [satModel, satTranslator, satVoice, satCompanion] = ro.satellites;
  const showChain = orbitStep >= 2;

  return (
    <div className="dev-orbit-shell" data-scene="reader-orbit" data-active-step={activeStep.step}>
      {/* Horizontal Step Pills (always directly above canvas on mobile) */}
      <div className="dev-orbit-pills" role="group" aria-label={ro.selectorAriaLabel}>
        {ro.steps.map((st) => {
          const active = st.id === orbitStep;
          return (
            <button
              key={st.step}
              type="button"
              className={`dev-orbit-pill${active ? ' is-active' : ''}`}
              data-orbit-step={st.id}
              data-orbit-pill={st.step}
              aria-pressed={active}
              onClick={() => setOrbitStep(st.id)}
            >
              <span className="dev-orbit-pill-num">{st.step}</span>
              <span className="dev-orbit-pill-label">{st.shortLabel}</span>
            </button>
          );
        })}
      </div>

      <div className="dev-orbit-layout">
        {/* Desktop Step Rail */}
        <div className="dev-orbit-step-rail">
          {ro.steps.map((st) => {
            const active = st.id === orbitStep;
            return (
              <button
                key={st.step}
                type="button"
                className={`dev-orbit-step-card${active ? ' is-active' : ''}`}
                data-orbit-step={st.id}
                data-orbit-card={st.step}
                aria-pressed={active}
                onClick={() => setOrbitStep(st.id)}
              >
                <span className="dev-orbit-step-num">{st.step}</span>
                <span className="dev-orbit-step-copy">
                  <strong>{st.title}</strong>
                  <small>{st.detail}</small>
                </span>
              </button>
            );
          })}
        </div>

        {/* Live Orbit Constellation Canvas */}
        <div className="dev-orbit-canvas" data-orbit-canvas="" data-active-step={activeStep.step}>
          <div className="dev-orbit-canvas-head">
            <div className="dev-orbit-canvas-meta">
              <span className="dev-orbit-stage-badge">
                {ro.stagePrefix} {activeStep.step} / 04
              </span>
              <code className="dev-orbit-contract-badge">{activeStep.contractBadge}</code>
            </div>
            <h3 className="dev-orbit-canvas-title">{activeStep.title}</h3>
            <p className="dev-orbit-active-detail">{activeStep.detail}</p>
          </div>

          <div className="dev-orbit-visual" ref={visualRef}>
            <svg
              className="dev-orbit-veins-svg"
              viewBox={veins.width > 0 ? `0 0 ${veins.width} ${veins.height}` : undefined}
              width={veins.width || undefined}
              height={veins.height || undefined}
              aria-hidden="true"
              focusable="false"
            >
              {ro.satellites.map((sat) => {
                const isAct = attachedSet.has(sat.id);
                return (
                  <path
                    key={sat.id}
                    className={`dev-orbit-vein ${isAct ? 'is-active' : 'is-locked'}`}
                    data-vein={sat.id}
                    data-tone={sat.tone}
                    d={veins.paths[sat.id]}
                    fill="none"
                  />
                );
              })}
              <path
                className={`dev-orbit-vein is-chain ${showChain ? 'is-active' : 'is-locked'}`}
                data-vein="chain-tv"
                data-tone="sky"
                d={veins.paths['chain-tv']}
                fill="none"
              />
            </svg>

            <div className="dev-orbit-row dev-orbit-row-top">
              {renderSatelliteCard(satModel)}
              {renderSatelliteCard(satTranslator)}
            </div>

            <div className="dev-orbit-core-band">
              <div className="dev-orbit-core-card" data-orbit-core="">
                <span className="dev-orbit-core-icon">
                  <BookOpen size={14} aria-hidden="true" />
                </span>
                <span className="dev-orbit-core-copy">
                  <strong>{ro.centerNode.label}</strong>
                  <small>{ro.centerNode.sublabel}</small>
                </span>
              </div>
              <span className="dev-orbit-core-link" aria-hidden="true">
                <ArrowRight size={14} />
              </span>
              <div className="dev-orbit-hub-card" data-orbit-hub="">
                <span className="dev-orbit-core-icon is-hub">
                  <Cpu size={14} aria-hidden="true" />
                </span>
                <span className="dev-orbit-core-copy">
                  <strong>{ro.hubNode.label}</strong>
                  <small>{ro.hubNode.sublabel}</small>
                </span>
              </div>
            </div>

            <div className="dev-orbit-row dev-orbit-row-bottom">
              {renderSatelliteCard(satVoice)}
              {renderSatelliteCard(satCompanion)}
            </div>
          </div>

          <div className="dev-orbit-flow-strip">
            <ArrowRight size={14} aria-hidden="true" />
            <span>{activeStep.flowLine}</span>
          </div>

          <div className="dev-orbit-output-preview" data-orbit-output="">
            <span className="dev-orbit-output-label">{activeStep.outputLabel}</span>
            <p className="dev-orbit-output-text">{activeStep.outputPreview}</p>
          </div>

          {activeStep.note ? (
            <div className={`dev-orbit-note-box ${activeStep.isPrivacyNote ? 'is-privacy' : 'is-illustration'}`}>
              {activeStep.isPrivacyNote ? (
                <ShieldCheck size={15} aria-hidden="true" />
              ) : (
                <Info size={15} aria-hidden="true" />
              )}
              <span>{activeStep.note}</span>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
