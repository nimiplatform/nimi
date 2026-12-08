import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTargetAppSession } from '../shell/workbench-target-adapter.js';
import { openDesktopIntent } from '@nimiplatform/kit/shell/renderer/bridge';
import { AnimatePresence, Button, Popover, PopoverContent, PopoverTrigger } from '@nimiplatform/kit/ui';
import {
  AlertTriangle,
  ChevronDown,
  ExternalLink,
  Folder,
  FolderOpen,
  Gauge,
  PanelLeft,
  PanelRight,
  Pencil,
  RotateCcw,
} from 'lucide-react';
import { localizeDefaultSessionTitle, useI18n } from '../i18n.js';
import { ModelSettings } from '../shell/model-settings.js';
import { draftsForScope } from './session-drafts.js';
import { errorText, type HarnessView } from './harness-types.js';
import { SessionSidebar } from './session-sidebar.js';
import { TranscriptThread } from './transcript-thread.js';
import { ToolDecision } from './tool-decision.js';
import { TaskComposer } from './task-composer.js';
import { InspectorDrawer, type InspectorTab } from './inspector-drawer.js';

function formatCompactTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return String(tokens);
}

export function Conversations({
  sidebarVisible,
  activeDestination,
  openModels,
  openConversations,
}: {
  sidebarVisible: boolean;
  activeDestination: 'conversations' | 'models';
  openModels(): void;
  openConversations(): void;
}) {
  const { t } = useI18n();
  const [snapshot, setView] = useState<HarnessView>();
  const [viewMode, setViewMode] = useState<'matters' | 'workspace'>('matters');
  const [openingSession, setOpeningSession] = useState(false);
  const [newlyCreated, setNewlyCreated] = useState<string>();
  const view = openingSession ? undefined : snapshot;
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('files');
  const [selectedFile, setSelectedFile] = useState<string>();
  const [workspacePopoverOpen, setWorkspacePopoverOpen] = useState(false);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [focusToken, setFocusToken] = useState(0);
  const [error, setError] = useState('');
  const [connectionError, setConnectionError] = useState('');
  const [isNarrowViewport, setIsNarrowViewport] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(max-width: 768px)').matches
      : false,
  );
  const [narrowDrawerOpen, setNarrowDrawerOpen] = useState(false);
  const prevSidebarVisibleRef = useRef(sidebarVisible);
  const threadPanelRef = useRef<HTMLDivElement>(null);
  const mattersTabRef = useRef<HTMLButtonElement>(null);
  const workspaceTabRef = useRef<HTMLButtonElement>(null);
  const { snapshot: access } = useTargetAppSession();
  const modelScope = access.runtime.status === 'connected' ? access.runtime.scope : undefined;
  const bridge = window.nimiHarness;

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia('(max-width: 768px)');
    const sync = () => {
      const narrow = mql.matches;
      setIsNarrowViewport(narrow);
      setNarrowDrawerOpen(false);
    };
    sync();
    mql.addEventListener('change', sync);
    return () => mql.removeEventListener('change', sync);
  }, []);

  useEffect(() => {
    if (prevSidebarVisibleRef.current === sidebarVisible) return;
    prevSidebarVisibleRef.current = sidebarVisible;
    if (isNarrowViewport) {
      setNarrowDrawerOpen(prev => !prev);
    }
  }, [sidebarVisible, isNarrowViewport]);

  useEffect(() => {
    if (!isNarrowViewport || !narrowDrawerOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        setNarrowDrawerOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isNarrowViewport, narrowDrawerOpen]);

  useEffect(() => {
    if (openingSession) return;
    let cancelled = false;
    let reading = false;
    let changedDuringRead = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    async function refresh() {
      if (cancelled || document.hidden) return;
      if (reading) { changedDuringRead = true; return; }
      clearTimeout(retry);
      reading = true;
      try {
        const next = await bridge.snapshot();
        if (!cancelled) { setView(next); setConnectionError(''); }
      } catch (cause) {
        if (!cancelled) {
          setView(undefined);
          setConnectionError(errorText(cause));
          retry = setTimeout(refresh, 1000);
        }
      } finally {
        reading = false;
        if (changedDuringRead && !cancelled) { changedDuringRead = false; void refresh(); }
      }
    }
    const unsubscribe = bridge.onViewChanged(() => { void refresh(); });
    const unsubscribeFocus = bridge.onFocusSession?.(() => {
      openConversations();
      void refresh();
    });
    document.addEventListener('visibilitychange', refresh);
    void refresh();
    return () => {
      cancelled = true;
      clearTimeout(retry);
      unsubscribe();
      unsubscribeFocus?.();
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [bridge, openingSession, openConversations]);

  const act = useCallback(async (action: () => Promise<void>) => {
    try { setError(''); await action(); return true; }
    catch (cause) { setError(errorText(cause)); return false; }
  }, []);

  const openPartnersInHome = useCallback(async () => {
    await act(async () => {
      const result = await openDesktopIntent({ intent: { kind: 'open-partners' } });
      if (result.status !== 'accepted') throw new Error(result.reasonCode);
    });
  }, [act]);

  async function openSession(id?: string, pickFolder?: boolean) {
    setOpeningSession(true);
    setSelectedFile(undefined);
    setEditingTitle(false);
    openConversations();
    await act(async () => {
      if (id) {
        await bridge.select(id);
      } else {
        let workspaceDir: string | undefined;
        if (pickFolder) {
          const chosen = await bridge.chooseWorkspace();
          if (!chosen) return;
          workspaceDir = chosen;
        }
        await bridge.create(undefined, workspaceDir);
      }
      const next = await bridge.snapshot();
      setNewlyCreated(id ? undefined : next.sessionId);
      setView(next);
    });
    setOpeningSession(false);
  }

  async function bindWorkspaceFolder() {
    if (!view) return;
    await act(async () => {
      const chosen = await bridge.chooseWorkspace();
      if (!chosen) return;
      await bridge.setWorkspace(view.sessionId, chosen);
      setSelectedFile(undefined);
      setWorkspacePopoverOpen(false);
      setView(await bridge.snapshot());
    });
  }

  async function exportSessionMarkdown(sessionId: string) {
    await act(async () => {
      const markdown = await bridge.exportMarkdown(sessionId);
      const item = snapshot?.sessions.find(s => s.id === sessionId);
      const slug = (item?.title || 'session').replace(/[^a-zA-Z0-9\u4e00-\u9fff-_]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'session';
      const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${slug}.md`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
  }

  function openFileInInspector(ref: string) {
    setSelectedFile(ref);
    setInspectorTab('files');
    setInspectorOpen(true);
    setViewMode('workspace');
  }

  function selectViewMode(nextMode: 'matters' | 'workspace', moveFocus = false) {
    setViewMode(nextMode);
    if (nextMode === 'workspace') {
      setInspectorTab('files');
      setInspectorOpen(true);
    } else {
      setInspectorOpen(false);
    }
    if (moveFocus) {
      (nextMode === 'matters' ? mattersTabRef : workspaceTabRef).current?.focus();
    }
  }

  function applyStarterPrompt(prompt: string) {
    if (!view || !modelScope) return;
    const store = draftsForScope(modelScope);
    const current = store.current(view.sessionId) ?? { text: '', files: [], requestId: crypto.randomUUID() };
    store.put(view.sessionId, { ...current, text: prompt, requestId: crypto.randomUUID() });
    void store.flush(view.sessionId).catch(cause => setError(errorText(cause)));
    setFocusToken(n => n + 1);
  }

  const displaySessions = useMemo(
    () => (snapshot?.sessions ?? []).map(item => ({
      ...item,
      title: localizeDefaultSessionTitle(item.title, t),
    })),
    [snapshot?.sessions, t],
  );
  const selectedSession = view?.sessions.find(item => item.id === view.sessionId);
  const selectedTitle = selectedSession
    ? localizeDefaultSessionTitle(selectedSession.title, t)
    : t('app.conversations');
  const isConflict = view?.failure === 'ai-config-revision-conflict';
  const invalidConfig = view?.failureReasonCode === 'AI_CONFIG_INVALID';
  const genericFailure = isConflict || invalidConfig ? undefined : view?.failure;
  const lastRequest = view?.failure
    ? view?.entries.filter(entry => entry.role === 'user' && !entry.fromHome).at(-1)?.text
    : undefined;
  const isEmptyThread = Boolean(view && view.entries.length === 0 && !view.partial && !view.partialThinking);

  useEffect(() => {
    if (!isEmptyThread) return;
    const panelRoot = threadPanelRef.current;
    if (!panelRoot) return;
    const resetTop = () => {
      const scroller = panelRoot.querySelector<HTMLElement>('.harness-transcript');
      if (scroller && scroller.scrollTop !== 0) {
        scroller.scrollTop = 0;
      }
    };
    resetTop();
    const rafId = requestAnimationFrame(resetTop);
    const scroller = panelRoot.querySelector<HTMLElement>('.harness-transcript');
    const inner = panelRoot.querySelector<HTMLElement>('.harness-transcript__inner');
    if (typeof ResizeObserver === 'undefined' || !scroller) {
      return () => cancelAnimationFrame(rafId);
    }
    const observer = new ResizeObserver(() => {
      resetTop();
      requestAnimationFrame(resetTop);
    });
    observer.observe(scroller);
    if (inner) observer.observe(inner);
    return () => {
      cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, [isEmptyThread, view?.sessionId]);

  const rawBannerError = connectionError || error || genericFailure;
  const sanitizedBannerError = rawBannerError
    ? errorText(rawBannerError).replace(/^Error invoking remote method '[^']+':\s*(?:[A-Za-z]*Error:\s*)?/, '').trim()
    : '';
  const isMissingPartnerError = Boolean(sanitizedBannerError && /no authorized nimi partner/i.test(sanitizedBannerError));
  const bannerErrorText = isMissingPartnerError ? t('partner.missingMessage') : sanitizedBannerError;
  const showErrorHomeCta = Boolean(bannerErrorText && (isMissingPartnerError || !view?.model));
  const effectiveSidebarVisible = isNarrowViewport ? narrowDrawerOpen : sidebarVisible;

  const totalTokens = view?.usage ? view.usage.inputTokens + view.usage.outputTokens : 0;
  const contextPct = view?.usage && view.contextWindowTokens && view.contextWindowTokens > 0
    ? Math.min(100, Math.round((view.usage.inputTokens / view.contextWindowTokens) * 100))
    : undefined;

  return (
    <div
      className="harness-workbench"
      data-testid="nimi-app-workbench"
      data-sidebar-visible={effectiveSidebarVisible}
      data-narrow-viewport={isNarrowViewport}
    >
      {isNarrowViewport && narrowDrawerOpen && (
        <button
          type="button"
          className="harness-sidebar-backdrop"
          aria-label={t('sidebar.title')}
          onClick={() => setNarrowDrawerOpen(false)}
        />
      )}
      {effectiveSidebarVisible && (
        <SessionSidebar
          sessions={displaySessions}
          activeSessionId={snapshot?.sessionId}
          activeDestination={activeDestination}
          disabled={!snapshot || openingSession}
          onSelectSession={id => {
            setNarrowDrawerOpen(false);
            if (activeDestination !== 'conversations') openConversations();
            if (id !== snapshot?.sessionId) void openSession(id);
          }}
          onCreateSession={pickFolder => {
            setNarrowDrawerOpen(false);
            void openSession(undefined, pickFolder);
          }}
          onPinSession={(id, pinned) => void act(() => bridge.pinSession(id, pinned))}
          onRenameSession={(id, title) => void act(() => bridge.rename(id, title))}
          onExportSession={id => void exportSessionMarkdown(id)}
          onDeleteSession={id => void act(async () => {
            await bridge.deleteSession(id);
            setSelectedFile(undefined);
            setView(await bridge.snapshot());
          })}
          onOpenModels={() => {
            setNarrowDrawerOpen(false);
            openModels();
          }}
        />
      )}

      <div className="harness-center">
        {activeDestination === 'models' ? (
          <ModelSettings onBack={openConversations} />
        ) : (
          <section className="harness-workspace-pane" aria-label={t('app.conversations')}>
            {/* Crisp Workspace Top Bar */}
            <header className="harness-topbar">
              <div className="harness-topbar__title">
                {isNarrowViewport && (
                  <button
                    type="button"
                    className={`harness-chip-btn harness-sidebar-drawer-toggle ${narrowDrawerOpen ? 'harness-chip-btn--active' : ''}`}
                    data-testid="harness-sidebar-drawer-toggle"
                    aria-label={t('sidebar.title')}
                    title={t('sidebar.title')}
                    aria-expanded={narrowDrawerOpen}
                    onClick={() => setNarrowDrawerOpen(prev => !prev)}
                  >
                    <PanelLeft size={14} aria-hidden="true" />
                  </button>
                )}
                {editingTitle && view ? (
                  <form
                    onSubmit={e => {
                      e.preventDefault();
                      const nextTitle = titleDraft.trim();
                      setEditingTitle(false);
                      if (nextTitle && nextTitle !== selectedTitle) {
                        void act(() => bridge.rename(view.sessionId, nextTitle));
                      }
                    }}
                  >
                    <input
                      autoFocus
                      className="harness-input harness-input--title"
                      maxLength={120}
                      value={titleDraft}
                      placeholder={t('workspace.renamePlaceholder')}
                      onChange={e => setTitleDraft(e.target.value)}
                      onBlur={() => {
                        const nextTitle = titleDraft.trim();
                        setEditingTitle(false);
                        if (nextTitle && nextTitle !== selectedTitle) {
                          void act(() => bridge.rename(view.sessionId, nextTitle));
                        }
                      }}
                      onKeyDown={e => { if (e.key === 'Escape') setEditingTitle(false); }}
                    />
                  </form>
                ) : (
                  <button
                    type="button"
                    className="harness-title-btn"
                    title={selectedTitle}
                    disabled={!view}
                    onClick={() => { setTitleDraft(selectedTitle); setEditingTitle(true); }}
                  >
                    <h1>{selectedTitle}</h1>
                    <Pencil size={12} className="harness-title-btn__edit-icon" aria-hidden="true" />
                  </button>
                )}
              </div>

              <div className="harness-topbar__controls">
                {/* Parallel Workspace Mode Controls: Transcript stays visible while Project Workspace opens as a complementary drawer */}
                <div
                  className="harness-view-switch"
                  role="group"
                  aria-label={t('workspace.viewSwitch')}
                  data-testid="harness-view-switch"
                  onKeyDown={event => {
                    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
                      event.preventDefault();
                      selectViewMode(viewMode === 'matters' ? 'workspace' : 'matters', true);
                    } else if (event.key === 'Home') {
                      event.preventDefault();
                      selectViewMode('matters', true);
                    } else if (event.key === 'End') {
                      event.preventDefault();
                      selectViewMode('workspace', true);
                    }
                  }}
                >
                  <button
                    ref={mattersTabRef}
                    id="harness-view-tab-matters"
                    type="button"
                    aria-pressed={viewMode === 'matters'}
                    aria-controls="harness-view-panel-matters"
                    className={`harness-chip-btn ${viewMode === 'matters' ? 'harness-chip-btn--active' : ''}`}
                    onClick={() => selectViewMode('matters')}
                  >
                    {t('workspace.viewMatters')}
                  </button>
                  <button
                    ref={workspaceTabRef}
                    id="harness-view-tab-workspace"
                    type="button"
                    aria-expanded={inspectorOpen}
                    aria-pressed={inspectorOpen}
                    aria-controls="harness-inspector-drawer"
                    className={`harness-chip-btn ${inspectorOpen ? 'harness-chip-btn--active' : ''}`}
                    onClick={() => selectViewMode(inspectorOpen ? 'matters' : 'workspace')}
                  >
                    {t('workspace.viewWorkspace')}
                  </button>
                </div>

                {/* Workspace Chip */}
                {view && (
                  <Popover open={workspacePopoverOpen} onOpenChange={setWorkspacePopoverOpen}>
                    <PopoverTrigger asChild>
                      <button
                        type="button"
                        className={`harness-chip-btn ${view.workspaceDir ? 'harness-chip-btn--bound' : ''}`}
                        title={view.workspace}
                      >
                        <Folder size={13} aria-hidden="true" />
                        <span className="harness-chip-btn__label">
                          {view.workspaceLabel ?? t('workspace.sandbox')}
                        </span>
                        <ChevronDown size={12} aria-hidden="true" />
                      </button>
                    </PopoverTrigger>
                    <PopoverContent align="end" side="bottom" className="harness-popover harness-popover--wide">
                      <div className="harness-popover__section">
                        <div className="harness-popover__title">
                          {view.workspaceDir ? t('workspace.localFolder') : t('workspace.sandboxFull')}
                        </div>
                        <code className="harness-path-preview">{view.workspace}</code>
                        {view.running && <p className="harness-muted harness-muted--xs">{t('workspace.stopBeforeSwitch')}</p>}
                      </div>
                      <div className="harness-popover__list">
                        <button
                          type="button"
                          className="harness-popover__item"
                          disabled={view.running}
                          onClick={() => void bindWorkspaceFolder()}
                        >
                          <span className="harness-popover__item-lead">
                            <FolderOpen size={14} aria-hidden="true" />
                            <span>{view.workspaceDir ? t('workspace.switchFolder') : t('workspace.bindFolder')}</span>
                          </span>
                        </button>
                        {view.workspaceDir && (
                          <button
                            type="button"
                            className="harness-popover__item"
                            disabled={view.running}
                            onClick={() => void act(async () => {
                              await bridge.setWorkspace(view.sessionId, null);
                              setSelectedFile(undefined);
                              setWorkspacePopoverOpen(false);
                              setView(await bridge.snapshot());
                            })}
                          >
                            <span className="harness-popover__item-lead">
                              <RotateCcw size={14} aria-hidden="true" />
                              <span>{t('workspace.resetSandbox')}</span>
                            </span>
                          </button>
                        )}
                        <button
                          type="button"
                          className="harness-popover__item"
                          onClick={() => {
                            setWorkspacePopoverOpen(false);
                            void act(() => bridge.revealWorkspace(view.sessionId));
                          }}
                        >
                          <span className="harness-popover__item-lead">
                            <ExternalLink size={14} aria-hidden="true" />
                            <span>{t('workspace.revealFolder')}</span>
                          </span>
                        </button>
                      </div>
                    </PopoverContent>
                  </Popover>
                )}

                {/* Context Usage Micro-Pill */}
                {view && totalTokens > 0 && (
                  <button
                    type="button"
                    className={`harness-chip-btn harness-chip-btn--subtle ${(contextPct ?? 0) > 80 ? 'harness-chip-btn--warn' : ''}`}
                    title={t('settings.usageTitle')}
                    onClick={() => {
                      setInspectorTab('session');
                      setInspectorOpen(true);
                      setViewMode('workspace');
                    }}
                  >
                    <Gauge size={13} aria-hidden="true" />
                    <span>
                      {contextPct !== undefined
                        ? `${formatCompactTokens(totalTokens)} · ${contextPct}%`
                        : t('workspace.contextPill', { used: formatCompactTokens(totalTokens) })}
                    </span>
                  </button>
                )}

                {/* Inspector Drawer Toggle */}
                <button
                  type="button"
                  className={`harness-chip-btn harness-inspector-toggle-btn ${inspectorOpen ? 'harness-chip-btn--active' : ''}`}
                  aria-expanded={inspectorOpen}
                  aria-controls="harness-inspector-drawer"
                  aria-label={t('workspace.inspectorToggle')}
                  title={t('workspace.inspectorToggle')}
                  onClick={() => {
                    setInspectorOpen(prev => {
                      const next = !prev;
                      setViewMode(next ? 'workspace' : 'matters');
                      return next;
                    });
                  }}
                >
                  <PanelRight size={14} aria-hidden="true" />
                  <span>{t('workspace.inspectorToggle')}</span>
                </button>
              </div>
            </header>

            {openingSession && (
              <div className="harness-loading-strip" role="status">{t('transcript.openingSession')}</div>
            )}

            {/* Main Streaming Transcript */}
            {view && (
              <div
                ref={threadPanelRef}
                id="harness-view-panel-matters"
                aria-label={t('workspace.viewMatters')}
                className="harness-thread-panel"
              >
                <TranscriptThread
                  key={view.sessionId}
                  view={view}
                  openFile={ref => openFileInInspector(ref)}
                  onBindWorkspace={() => void bindWorkspaceFolder()}
                  onUseStarterPrompt={modelScope ? applyStarterPrompt : undefined}
                />
              </div>
            )}

            {/* Pre-Write File Recovery Bar (Matters & Deliverables view — typed file edits only) */}
            {view && viewMode === 'matters' && (view.snapshots?.length ?? 0) > 0 && (
              <div className="harness-snapshots-strip" role="region" aria-label={t('workspace.snapshotsRegion')}>
                <span className="harness-muted harness-muted--xs">{t('workspace.snapshotsLabel')}</span>
                {(view.snapshots ?? []).slice(-3).reverse().map(snap => (
                  <button
                    key={snap.snapshotId}
                    type="button"
                    className="harness-chip-btn harness-chip-btn--subtle"
                    disabled={Boolean(snap.restoredAt) || view.running}
                    title={snap.relativePath}
                    onClick={() => void act(async () => {
                      await bridge.restoreSnapshot(view.sessionId, snap.snapshotId);
                      setView(await bridge.snapshot());
                    })}
                  >
                    <RotateCcw size={12} aria-hidden="true" />
                    <span>
                      {snap.restoredAt
                        ? t('workspace.snapshotRestored', { path: snap.relativePath })
                        : t('workspace.snapshotRestore', { path: snap.relativePath })}
                    </span>
                  </button>
                ))}
              </div>
            )}

            {/* Pending Tool Approval Cards */}
            {view && view.decisions.length > 0 && (
              <div className="harness-decisions-dock">
                {view.decisions.map(item => (
                  <ToolDecision
                    key={view.sessionId + ':' + item.id}
                    name={item.name}
                    args={item.args}
                    allowSessionPermitted={item.allowSessionPermitted}
                    isControlPlane={item.isControlPlane}
                    isFreeShell={item.isFreeShell}
                    recentAiEditedWarning={item.recentAiEditedWarning}
                    effect={item.effect}
                    targetDisplayName={item.targetDisplayName}
                    operationDisplayName={item.operationDisplayName}
                    decide={(allow, feedback, allowForSession) =>
                      act(() => bridge.decide(view.sessionId, item.id, allow, feedback, allowForSession, item.revision))
                    }
                  />
                ))}
              </div>
            )}

            {view && (isConflict || invalidConfig || !view.model) && (
              <div className="harness-conflict-banner" role="alert" data-testid="harness-partner-notice">
                <AlertTriangle size={16} aria-hidden="true" />
                <div className="harness-conflict-banner__copy">
                  <strong>
                    {isConflict
                      ? t('model.conflictTitle')
                      : invalidConfig
                        ? t('model.choose')
                        : t('partner.missingTitle')}
                  </strong>
                  <p>
                    {invalidConfig
                      ? t('model.invalidPartnerConfig')
                      : isConflict
                        ? t('model.conflictMessage')
                        : t('partner.missingMessage')}
                  </p>
                </div>
                <div className="harness-conflict-banner__actions">
                  {(!view.model || invalidConfig) && (
                    <Button size="sm" tone="primary" leadingIcon={<ExternalLink size={13} />} onClick={() => void openPartnersInHome()}>
                      {t('partner.manageInHome')}
                    </Button>
                  )}
                  <Button size="sm" tone="ghost" onClick={openModels}>
                    {t('model.openSettings')}
                  </Button>
                </div>
              </div>
            )}

            {bannerErrorText && (
              <div className="harness-error-banner" role="alert">
                <span>{bannerErrorText}</span>
                {showErrorHomeCta && (
                  <Button size="sm" tone="secondary" leadingIcon={<ExternalLink size={13} />} onClick={() => void openPartnersInHome()}>
                    {t('partner.manageInHome')}
                  </Button>
                )}
              </div>
            )}

            {/* Unified Floating Composer Card */}
            {view && modelScope && (
              <TaskComposer
                key={modelScope.viewKey + ':' + view.sessionId}
                sessionId={view.sessionId}
                store={draftsForScope(modelScope)}
                focusOnOpen={view.sessionId === newlyCreated}
                focusToken={focusToken}
                lastRequest={lastRequest}
                canSend={Boolean(view.model) && !view.needsResume}
                queue={view.running && !view.needsResume}
                running={view.running}
                needsResume={view.needsResume}
                hasDecisions={view.decisions.length > 0}
                stopped={view.stopped}
                queued={view.queued}
                modelLabel={view.model}
                reasoningChoices={view.reasoningChoices}
                reasoningEffort={view.reasoningEffort}
                permissionMode={view.permissionMode}
                report={setError}
                openFile={ref => openFileInInspector(ref)}
                onSelectReasoningEffort={async effort => {
                  await act(async () => {
                    await bridge.setReasoningEffort(view.sessionId, effort === 'default' ? null : effort);
                    setView(await bridge.snapshot());
                  });
                }}
                onSelectPermissionMode={async mode => {
                  await act(async () => {
                    await bridge.setPermissionMode(view.sessionId, mode);
                    setView(await bridge.snapshot());
                  });
                }}
                onOpenModels={openModels}
                onStop={() => void act(() => bridge.stop(view.sessionId))}
                onResume={() => void act(() => bridge.resume(view.sessionId))}
                onWithdraw={inputId => void act(() => bridge.withdraw(view.sessionId, inputId))}
              />
            )}
          </section>
        )}
      </div>

      {/* Collapsible Right Inspector Drawer (never replaces transcript) */}
      <AnimatePresence initial={false}>
        {activeDestination === 'conversations' && inspectorOpen && view && (
          <InspectorDrawer
            key="harness-inspector-drawer"
            id="harness-inspector-drawer"
            tab={inspectorTab}
            onTabChange={setInspectorTab}
            onClose={() => {
              setInspectorOpen(false);
              setViewMode('matters');
            }}
            view={view}
            selectedFile={selectedFile}
            onSelectFile={setSelectedFile}
            scope={modelScope}
            drafts={modelScope && draftsForScope(modelScope)}
            report={setError}
          />
        )}
      </AnimatePresence>
    </div>
  );
}
