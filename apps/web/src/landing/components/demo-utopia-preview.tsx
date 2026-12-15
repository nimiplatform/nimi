import { useContext, useRef, useState } from 'react';
import { resolvePlacement, UtopiaMiniChibiSvg, useUtopiaWalkers, type HeadwearKind } from './demo-utopia-walkers.js';
import {
  ArrowRight,
  BookOpen,
  Check,
  Compass,
  DoorClosed,
  Lock,
  MapPin,
  MessageCircle,
  PackageCheck,
  Send,
  Sliders,
  Sparkles,
  Users,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { createLocalAgentDemoData } from '../content/local-agent-demo-data.js';
import { DemoSessionContext } from './hero-demo-context.js';
import { useAppPreviewLocale } from '../i18n/app-preview-locale.js';
import {
  createUtopiaPreviewContent,
  type UtopiaHabitatId,
  type UtopiaPreviewContent,
} from '../content/landing-content.utopia.js';

type DrawerTab = 'journal' | 'residents' | 'tuner';

export function DemoUtopiaPreview({
  content: providedContent,
}: {
  content?: UtopiaPreviewContent;
}) {
  const { previewLocale } = useAppPreviewLocale();
  const session = useContext(DemoSessionContext);
  const content = providedContent ?? createUtopiaPreviewContent(previewLocale);

  const [habitatId, setHabitatId] = useState<UtopiaHabitatId>('seaside-island');
  const [tunedByHabitat, setTunedByHabitat] = useState<Partial<Record<UtopiaHabitatId, boolean>>>({});
  const [solitudeAll, setSolitudeAll] = useState(false);
  const [zoomed, setZoomed] = useState(false);
  const [relocatedOnce, setRelocatedOnce] = useState(false);
  const [activeTab, setActiveTab] = useState<DrawerTab>('residents');
  const [selectedResidentId, setSelectedResidentId] = useState<string>('heguan');
  const [wardrobeOverrides, setWardrobeOverrides] = useState<
    Record<string, { cloak?: string; headwear?: HeadwearKind }>
  >({});
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [sentReplies, setSentReplies] = useState<Record<string, string>>({});
  const [selectedWishIndex, setSelectedWishIndex] = useState(0);
  const [wishAppliedId, setWishAppliedId] = useState<string | null>(null);
  const [sampleValidated, setSampleValidated] = useState(false);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const actorRefs = useRef<Map<string, HTMLElement>>(new Map());
  const habitat = content.habitats.find((item) => item.id === habitatId) ?? content.habitats[0]!;
  const isTuned = Boolean(tunedByHabitat[habitat.id]);
  useUtopiaWalkers(habitat.id, habitat.residents, isTuned, solitudeAll, false, {
    stageRef,
    actorRefs,
    zBase: 4,
    zScale: 0.1,
  });

  const selectedResident =
    habitat.residents.find((item) => item.id === selectedResidentId) ?? habitat.residents[0]!;
  const draftText = drafts[selectedResident.id] ?? '';
  const setDraftText = (text: string) => setDrafts(previous => ({ ...previous, [selectedResident.id]: text }));
  const selectedPlacement = resolvePlacement(selectedResident, isTuned, solitudeAll);
  const selectedWish = habitat.wishes[selectedWishIndex] ?? habitat.wishes[0]!;

  const currentOutfit = {
    cloak: wardrobeOverrides[selectedResident.id]?.cloak ?? selectedResident.defaultCloak,
    headwear: wardrobeOverrides[selectedResident.id]?.headwear ?? selectedResident.defaultHeadwear,
  };

  const switchHabitat = (nextId: UtopiaHabitatId) => {
    if (nextId !== habitat.id) {
      setRelocatedOnce(true);
      setHabitatId(nextId);
      setSelectedWishIndex(0);
      setWishAppliedId(null);
    }
  };

  const toggleEnvironment = () => {
    setTunedByHabitat((prev) => ({
      ...prev,
      [habitat.id]: !prev[habitat.id],
    }));
    setWishAppliedId(null);
  };

  const sendDoorstepNote = () => {
    const text = draftText.trim();
    if (!text) return;
    setSentReplies((prev) => ({
      ...prev,
      [`${habitat.id}:${selectedResident.id}`]: selectedPlacement.doorstepReply,
    }));
    setDraftText('');
  };

  const handoffToZhiyu = () => {
    if (session) {
      const partnerId = selectedResident.id === 'heguan'
        ? 'demo:emberware-court:character-0'
        : 'demo:meridian-archipelago:character-0';
      // The discovery showcase may not have met this island resident yet.
      if (!session.demo.chat.agents.some(agent => agent.id === partnerId)) {
        const resident = createLocalAgentDemoData(previewLocale).find(agent => agent.id === partnerId)!;
        session.addPartner(resident);
      }
      if (draftText.trim()) {
        session.setZhiyuDrafts(previous => ({
          ...previous,
          [partnerId]: [previous[partnerId], draftText].filter(Boolean).join('\n'),
        }));
      }
      session.openPreview('nimi.zhiyu', 'companion', partnerId);
    }
  };

  const sentReply = sentReplies[`${habitat.id}:${selectedResident.id}`];

  return (
    <div className="demo-utopia-root" data-demo-utopia-root="true">
      {/* Top Storybook Parchment Horizon Ribbon */}
      <header className="demo-utopia-horizon">
        <div className="demo-utopia-horizon-left">
          <span className="demo-utopia-seal" aria-hidden="true">
            <Compass size={14} />
          </span>
          <strong className="demo-utopia-title">{habitat.title}</strong>
          <span className="demo-utopia-theme">{habitat.themeLabel}</span>
          <span className="demo-utopia-pill is-clock">{habitat.clockLabel}</span>

          <button
            type="button"
            className={`demo-utopia-pill is-interactive${isTuned ? ' is-tuned' : ''}`}
            aria-pressed={isTuned}
            title={content.horizonHint}
            onClick={toggleEnvironment}
          >
            <Sparkles size={13} aria-hidden="true" />
            <span>{isTuned ? habitat.tunedEnvLabel : habitat.normalEnvLabel}</span>
          </button>
        </div>

        <div className="demo-utopia-horizon-right">
          <button type="button" className="demo-utopia-pill is-action" aria-expanded={drawerOpen} onClick={() => setDrawerOpen(!drawerOpen)}>
            {drawerOpen ? (previewLocale === 'zh' ? '收起侧栏' : 'Hide sidebar') : (previewLocale === 'zh' ? '展开侧栏' : 'Show sidebar')}
          </button>
          <button
            type="button"
            className={`demo-utopia-pill is-action${solitudeAll ? ' is-active' : ''}`}
            aria-pressed={solitudeAll}
            onClick={() => setSolitudeAll((prev) => !prev)}
          >
            {solitudeAll ? <DoorClosed size={13} aria-hidden="true" /> : <Users size={13} aria-hidden="true" />}
            <span>{solitudeAll ? content.solitudeToggleOn : content.solitudeToggleOff}</span>
          </button>

          <button
            type="button"
            className="demo-utopia-pill is-action"
            aria-pressed={zoomed}
            onClick={() => setZoomed((prev) => !prev)}
          >
            {zoomed ? <ZoomOut size={13} aria-hidden="true" /> : <ZoomIn size={13} aria-hidden="true" />}
            <span>{zoomed ? content.zoomCloseup : content.zoomOverview}</span>
          </button>
        </div>
      </header>

      <div className="demo-utopia-workspace" data-drawer={drawerOpen}>
        {/* Left: Hand-Drawn 2.5D Habitat Scroll Viewport */}
        <div className="demo-utopia-stage-col">
          <div className={`demo-utopia-canvas${zoomed ? ' is-zoomed' : ''}`}>
            <div
              ref={stageRef}
              className="demo-utopia-canvas-inner"
              style={
                zoomed
                  ? {
                      transform: `translate3d(${(-0.28 * selectedPlacement.x).toFixed(2)}%, ${(-0.28 * selectedPlacement.y).toFixed(2)}%, 0) scale(1.28)`,
                    }
                  : undefined
              }
            >
              <img
                src={habitat.baseImageSrc}
                alt={habitat.title}
                className="demo-utopia-base-img"
                decoding="async"
              />
              <img
                src={habitat.overlayImageSrc}
                alt=""
                aria-hidden="true"
                className={`demo-utopia-overlay-img${isTuned ? ' is-visible' : ''}`}
                decoding="async"
              />

              {/* Courtyard Place Markers (hide when occupied by a resident pin to avoid badge overlap) */}
              {(() => {
                const occupiedPlaceIds = new Set(
                  habitat.residents.map((resident) => resolvePlacement(resident, isTuned, solitudeAll).placeId),
                );
                return habitat.places
                  .filter((place) => !occupiedPlaceIds.has(place.id))
                  .map((place) => {
                    const closed = Boolean(isTuned && place.closedWhenTuned);
                    return (
                      <span
                        key={place.id}
                        className={`demo-utopia-place-tag${closed ? ' is-closed' : ''}`}
                        style={{ left: `${place.x}%`, top: `${place.y}%` }}
                      >
                        <MapPin size={10} aria-hidden="true" />
                        <span>{place.name}</span>
                      </span>
                    );
                  });
              })()}

              {/* Living Walking Chibi Companion Pins */}
              {habitat.residents.map((resident, idx) => {
                const placement = resolvePlacement(resident, isTuned, solitudeAll);
                const outfit = {
                  cloak: wardrobeOverrides[resident.id]?.cloak ?? resident.defaultCloak,
                  headwear: wardrobeOverrides[resident.id]?.headwear ?? resident.defaultHeadwear,
                };
                const isSelected = resident.id === selectedResident.id;
                return (
                  <button
                    key={resident.id}
                    ref={(node) => {
                      if (node) actorRefs.current.set(resident.id, node);
                      else actorRefs.current.delete(resident.id);
                    }}
                    type="button"
                    aria-pressed={isSelected}
                    className={`demo-utopia-actor${isSelected ? ' is-selected' : ''}`}
                    style={{
                      left: `${placement.x.toFixed(2)}%`,
                      top: `${placement.y.toFixed(2)}%`,
                      zIndex: 4 + Math.round(placement.y * 0.1),
                    }}
                    onClick={() => {
                      setDrawerOpen(true);
                      setSelectedResidentId(resident.id);
                      setActiveTab('residents');
                    }}
                  >
                    <UtopiaMiniChibiSvg
                      cloakColor={outfit.cloak}
                      headwear={outfit.headwear}
                      size={44}
                      walking={false}
                      facing={idx % 2 === 0 ? 'right' : 'left'}
                    />
                    <span className="demo-utopia-actor-label">
                      <strong>{resident.name}</strong>
                      <small>{placement.placeName}</small>
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Bottom Habitat Scroll Switcher Dock */}
            <div className="demo-utopia-habitat-dock" role="group" aria-label={content.packSectionHeading}>
              {content.habitats.map((item) => {
                const active = item.id === habitat.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={active}
                    className={`demo-utopia-habitat-chip${active ? ' is-active' : ''}`}
                    onClick={() => switchHabitat(item.id)}
                  >
                    <span>{item.shortTitle}</span>
                  </button>
                );
              })}
              <span className="demo-utopia-pack-tag">{content.packBadge}</span>
            </div>
          </div>

          <p className="demo-utopia-consequence-bar">
            <Sparkles size={13} aria-hidden="true" />
            <span>{isTuned ? habitat.tunedConsequence : habitat.normalConsequence}</span>
          </p>
        </div>

        {/* Right: Storybook Parchment Drawer */}
        <aside className="demo-utopia-drawer">
          <div className="demo-utopia-tabs" role="tablist">
            {(
              [
                ['residents', content.drawerTabs.residents, MessageCircle],
                ['journal', content.drawerTabs.journal, BookOpen],
                ['tuner', content.drawerTabs.tuner, Sliders],
              ] as const
            ).map(([id, label, Icon]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={activeTab === id}
                className={`demo-utopia-tab${activeTab === id ? ' is-active' : ''}`}
                onClick={() => setActiveTab(id)}
              >
                <Icon size={13.5} aria-hidden="true" />
                <span>{label}</span>
              </button>
            ))}
          </div>

          <div className="demo-utopia-drawer-body">
            {activeTab === 'residents' && (
              <div className="demo-utopia-panel">
                <div className="demo-utopia-resident-pills">
                  {habitat.residents.map((resident) => (
                    <button
                      key={resident.id}
                      type="button"
                      aria-pressed={resident.id === selectedResident.id}
                      className={`demo-utopia-resident-chip${resident.id === selectedResident.id ? ' is-active' : ''}`}
                      onClick={() => setSelectedResidentId(resident.id)}
                    >
                      <img src={resident.avatarSrc} alt="" width={22} height={22} />
                      <span>{resident.name}</span>
                    </button>
                  ))}
                </div>

                <div className="demo-utopia-profile-card">
                  <div className="demo-utopia-profile-head">
                    <img src={selectedResident.avatarSrc} alt="" width={44} height={44} />
                    <div>
                      <span className="demo-utopia-world-pill">{selectedResident.worldName}</span>
                      <strong>{selectedResident.name}</strong>
                      <small>{selectedResident.role}</small>
                    </div>
                    <UtopiaMiniChibiSvg
                      cloakColor={currentOutfit.cloak}
                      headwear={currentOutfit.headwear}
                      size={42}
                      walking={false}
                    />
                  </div>
                  <div className="demo-utopia-status-box">
                    <strong>
                      {selectedPlacement.placeName} · {selectedPlacement.activityTitle}
                    </strong>
                    <p>{selectedPlacement.detail}</p>
                  </div>

                  {/* Chibi Wardrobe Quick Customizer */}
                  <div className="demo-utopia-wardrobe">
                    <span className="demo-utopia-label">{content.wardrobeLabel}</span>
                    <div className="demo-utopia-wardrobe-row">
                      <div className="demo-utopia-swatches">
                        {content.cloakColors.map((swatch) => (
                          <button
                            key={swatch.hex}
                            type="button"
                            aria-label={swatch.label}
                            aria-pressed={currentOutfit.cloak === swatch.hex}
                            title={swatch.label}
                            className={`demo-utopia-swatch${currentOutfit.cloak === swatch.hex ? ' is-active' : ''}`}
                            style={{ backgroundColor: swatch.hex }}
                            onClick={() =>
                              setWardrobeOverrides((prev) => ({
                                ...prev,
                                [selectedResident.id]: {
                                  ...prev[selectedResident.id],
                                  cloak: swatch.hex,
                                },
                              }))
                            }
                          />
                        ))}
                      </div>
                      <div className="demo-utopia-headwear-pills">
                        {content.headwearOptions.map((hw) => (
                          <button
                            key={hw.id}
                            type="button"
                            aria-pressed={currentOutfit.headwear === hw.id}
                            className={`demo-utopia-mini-btn${currentOutfit.headwear === hw.id ? ' is-active' : ''}`}
                            onClick={() =>
                              setWardrobeOverrides((prev) => ({
                                ...prev,
                                [selectedResident.id]: {
                                  ...prev[selectedResident.id],
                                  headwear: hw.id,
                                },
                              }))
                            }
                          >
                            {hw.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Zero-Side-Effect Doorstep Note & Zhiyu Handoff */}
                <div className="demo-utopia-doorstep">
                  <strong>{content.doorstepHeading}</strong>
                  <p className="demo-utopia-hint">{content.doorstepHint}</p>
                  <div className="demo-utopia-quick-notes">
                    {content.doorstepQuickNotes.map((note) => (
                      <button
                        key={note}
                        type="button"
                        className="demo-utopia-quick-chip"
                        onClick={() => setDraftText(note)}
                      >
                        {note}
                      </button>
                    ))}
                  </div>
                  <textarea
                    rows={2}
                    maxLength={8000}
                    value={draftText}
                    onChange={(event) => setDraftText(event.target.value)}
                    aria-label={content.doorstepPlaceholder}
                    placeholder={content.doorstepPlaceholder}
                    className="demo-utopia-textarea"
                  />
                  {sentReply ? (
                    <div className="demo-utopia-reply-bubble">
                      <span>{content.doorstepSentBadge}</span>
                      <p>{sentReply}</p>
                    </div>
                  ) : null}
                  <div className="demo-utopia-doorstep-actions">
                    <button
                      type="button"
                      className="demo-utopia-btn is-primary"
                      disabled={!draftText.trim()}
                      onClick={sendDoorstepNote}
                    >
                      <Send size={13} aria-hidden="true" />
                      <span>{content.doorstepSendAction}</span>
                    </button>
                    {session ? (
                      <button
                        type="button"
                        className="demo-utopia-btn is-handoff"
                        onClick={handoffToZhiyu}
                      >
                        <img src="/demo/zhiyu-icon.png" alt="" width={15} height={15} />
                        <span>{content.zhiyuHandoffAction}</span>
                        <ArrowRight size={13} aria-hidden="true" />
                      </button>
                    ) : null}
                  </div>
                </div>
              </div>
            )}

            {activeTab === 'journal' && (
              <div className="demo-utopia-panel">
                <div className="demo-utopia-section-head">
                  <strong>{content.journalHeading}</strong>
                  <p>{content.journalSubheading}</p>
                </div>

                {relocatedOnce ? (
                  <div className="demo-utopia-relocation-banner">
                    <Check size={14} aria-hidden="true" />
                    <span>{content.relocationGraceNote}</span>
                  </div>
                ) : null}

                <div className="demo-utopia-shared-card">
                  <span className="demo-utopia-badge">{content.sharedActivityBadge}</span>
                  <p>{habitat.sharedMomentLabel}</p>
                </div>

                <ul className="demo-utopia-place-list">
                  {habitat.places.map((place) => {
                    const closed = Boolean(isTuned && place.closedWhenTuned);
                    return (
                      <li key={place.id} className={closed ? 'is-closed' : undefined}>
                        <div>
                          <strong>{place.name}</strong>
                          <p>{place.sensory}</p>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}

            {activeTab === 'tuner' && (
              <div className="demo-utopia-panel">
                <div className="demo-utopia-section-head">
                  <strong>{content.tunerHeading}</strong>
                  <p className="demo-utopia-privacy-line">
                    <Lock size={12.5} aria-hidden="true" />
                    <span>{content.tunerPrivacyNote}</span>
                  </p>
                </div>

                <div className="demo-utopia-wishes">
                  {habitat.wishes.map((wish, idx) => (
                    <button
                      key={wish.id}
                      type="button"
                      aria-pressed={idx === selectedWishIndex}
                      className={`demo-utopia-wish-chip${idx === selectedWishIndex ? ' is-active' : ''}`}
                      onClick={() => {
                        setSelectedWishIndex(idx);
                        setWishAppliedId(null);
                      }}
                    >
                      {wish.prompt}
                    </button>
                  ))}
                </div>

                <div className="demo-utopia-diff-box">
                  <span className="demo-utopia-label">{content.tunerPreviewLabel}</span>
                  <strong>{selectedWish.summary}</strong>
                  <code>{selectedWish.parameterDiff}</code>
                  <small>{selectedWish.placeDiff}</small>
                  <button
                    type="button"
                    className="demo-utopia-btn is-primary"
                    onClick={() => {
                      setTunedByHabitat((prev) => ({
                        ...prev,
                        [habitat.id]: selectedWish.targetTuned,
                      }));
                      setWishAppliedId(selectedWish.id);
                    }}
                  >
                    <Sparkles size={13} aria-hidden="true" />
                    <span>
                      {wishAppliedId === selectedWish.id
                        ? content.tunerAppliedNote
                        : content.tunerApplyAction}
                    </span>
                  </button>
                </div>

                <div className="demo-utopia-pack-card">
                  <span className="demo-utopia-label">{content.packSectionHeading}</span>
                  <strong>{content.creatorSampleTitle}</strong>
                  <small>{content.creatorSampleMeta}</small>
                  <ul>
                    {content.creatorSampleChecks.map((line) => (
                      <li key={line}>
                        <Check size={12.5} aria-hidden="true" />
                        <span>{line}</span>
                      </li>
                    ))}
                  </ul>
                  <button
                    type="button"
                    className="demo-utopia-btn"
                    onClick={() => setSampleValidated(true)}
                  >
                    <PackageCheck size={13.5} aria-hidden="true" />
                    <span>
                      {sampleValidated ? content.validatedSampleBadge : content.validateSampleAction}
                    </span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
