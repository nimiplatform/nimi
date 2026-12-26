import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Check, ChevronDown, ChevronRight, Search, Settings2 } from 'lucide-react';
import type {
  NimiLocalAppAgentHandle,
  NimiLocalAppAgentReference,
  NimiLocalAppClient,
} from '@nimiplatform/kit/core/sdk-contract';
import { Avatar, Button, InlineAlert, LoadingSkeleton, Surface, cn } from '@nimiplatform/kit/ui';
import { createAgentCenterI18n } from '../locales/index.js';
import { translateAgentCenter } from '../i18n.js';
import { createAppAgentCenterSession } from '../session.js';
import type {
  AgentCenterHostMechanics,
  AgentCenterNavigation,
  AgentCenterPlacementActions,
  AgentCenterResourcePackPlacementAdapter,
  AgentCenterSession,
} from '../types.js';
import { AgentCenter } from './AgentCenter.js';

type AppAgentCenterEntryClient = Pick<NimiLocalAppClient, 'agentConfigure'> & {
  readonly agents?: NimiLocalAppClient['agents'];
  readonly ai?: Pick<NimiLocalAppClient['ai'], 'scenarioJobs'>;
  readonly aiConfig?: NimiLocalAppClient['aiConfig'];
};

export type AgentCenterEntryNavigation = AgentCenterNavigation & {
  readonly selectedAgentHandle?: NimiLocalAppAgentHandle;
};

export type AppAgentCenterEntryProps = Readonly<{
  readonly client: AppAgentCenterEntryClient;
  /** Runtime AIConfig record for the App's optional voice.create capability. */
  readonly referenceVoiceSlotId?: string;
  readonly chrome?: 'standalone' | 'embedded';
  readonly navigationRef?: { current: AgentCenterEntryNavigation | null };
  readonly initialAgentHandle?: NimiLocalAppAgentHandle | null;
  readonly initialAgentReference?: NimiLocalAppAgentReference | null;
  readonly conversationAnchorId?: string | null;
  readonly hostMechanics?: AgentCenterHostMechanics | null;
  readonly showResourcePack?: boolean;
  readonly resourcePackPlacement?: AgentCenterResourcePackPlacementAdapter | null;
  readonly resourcePackPlacementForAgent?: (handle: NimiLocalAppAgentHandle) => AgentCenterResourcePackPlacementAdapter | null;
  readonly onSelectedAgentChange?: (handle: NimiLocalAppAgentHandle) => void;
  readonly hideSinglePartnerHeader?: boolean;
  readonly onSolePartnerChange?: (partner: Readonly<{ readonly displayName: string; readonly avatarUrl: string | null }> | null) => void;
  readonly placementActions?: AgentCenterPlacementActions;
  readonly language?: string | null;
  readonly className?: string;
}>;

type EntryCopy = Readonly<{
  title: string;
  description: string;
  loading: string;
  loadFailed: string;
  retry: string;
  empty: string;
  select: string;
  selected: string;
  allPartners: string;
  switchPartner: string;
  searchPlaceholder: string;
  noMatchingPartners: string;
}>;

const ENTRY_COPY = Object.freeze({
  en: Object.freeze({
    title: 'Agent Center',
    description: 'Manage a partner’s appearance, models, and behavior. Changes apply in every App that uses this partner.',
    loading: 'Loading current Agents…',
    loadFailed: 'Current Agents could not be loaded.',
    retry: 'Retry',
    empty: 'No current Agent is available for this App session.',
    select: 'Open Agent Center',
    selected: 'Managing',
    allPartners: 'All partners',
    switchPartner: 'Switch partner',
    searchPlaceholder: 'Search partners…',
    noMatchingPartners: 'No matching partners.',
  }),
  zh: Object.freeze({
    title: '伙伴中心',
    description: '管理伙伴的外观、模型和行为。更改会应用到使用这位伙伴的所有应用。',
    loading: '正在加载伙伴…',
    loadFailed: '无法加载伙伴。',
    retry: '重试',
    empty: '当前应用没有可管理的伙伴。',
    select: '管理此伙伴',
    selected: '正在管理',
    allPartners: '全部伙伴',
    switchPartner: '切换伙伴',
    searchPlaceholder: '搜索伙伴…',
    noMatchingPartners: '没有匹配的伙伴。',
  }),
});

function resolveEntryCopy(language: string | null | undefined): EntryCopy {
  return language?.trim().toLowerCase().startsWith('zh') ? ENTRY_COPY.zh : ENTRY_COPY.en;
}

// @nimi-authority: rule.nimi.platform.ui-design-system.p-agent-center-001a
// @nimi-authority: rule.nimi.platform.ui-design-system.p-agent-center-010
export function AppAgentCenterEntry(props: AppAgentCenterEntryProps) {
  const copy = useMemo(() => resolveEntryCopy(props.language), [props.language]);
  const embedded = props.chrome === 'embedded';
  const i18n = useMemo(() => createAgentCenterI18n({ language: props.language }), [props.language]);
  const navigationRef = useRef<AgentCenterNavigation | null>(null);
  const initialHandle = props.initialAgentReference?.agentHandle ?? props.initialAgentHandle ?? null;
  const [references, setReferences] = useState<readonly NimiLocalAppAgentReference[] | null>(
    props.initialAgentReference ? [props.initialAgentReference] : null,
  );
  const [selectedHandle, setSelectedHandle] = useState<NimiLocalAppAgentHandle | null>(
    props.client.agents ? null : initialHandle,
  );
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState<{ message?: string } | null>(null);
  const [session, setSession] = useState<AgentCenterSession | null>(null);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const switcherRef = useRef<HTMLDivElement | null>(null);
  const sessionRef = useRef<AgentCenterSession | null>(null);
  const loadEpochRef = useRef(0);

  useEffect(() => {
    if (!switcherOpen) return undefined;
    const onPointerDown = (event: PointerEvent) => {
      const container = switcherRef.current;
      if (!container) return;
      const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
      const target = event.target as Node | null;
      if (path.includes(container) || (target && container.contains(target))) return;
      setSwitcherOpen(false);
      setSearchQuery('');
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setSwitcherOpen(false);
        setSearchQuery('');
      }
    };
    const rootNode = switcherRef.current?.getRootNode() ?? document;
    rootNode.addEventListener('pointerdown', onPointerDown as EventListener, true);
    rootNode.addEventListener('keydown', onKeyDown as EventListener, true);
    return () => {
      rootNode.removeEventListener('pointerdown', onPointerDown as EventListener, true);
      rootNode.removeEventListener('keydown', onKeyDown as EventListener, true);
    };
  }, [switcherOpen]);

  const loadReferences = useCallback(async () => {
    if (initialHandle && !props.client.agents) {
      loadEpochRef.current += 1;
      setReferences(props.initialAgentReference ? [props.initialAgentReference] : null);
      setSelectedHandle(initialHandle);
      setLoading(false);
      setFailure(null);
      return;
    }
    const epoch = ++loadEpochRef.current;
    setLoading(true);
    setFailure(null);
    try {
      const next = await props.client.agents?.listReferences();
      if (loadEpochRef.current !== epoch) return;
      if (!next || (initialHandle && !next.some((entry) => entry.agentHandle === initialHandle))) {
        setReferences(null);
        setSelectedHandle(null);
        setFailure({});
        return;
      }
      setReferences(next);
      setSelectedHandle((current) => {
        if (current && next.some((entry) => entry.agentHandle === current)) return current;
        if (initialHandle) return initialHandle;
        const soleReference = next.length === 1 ? next.at(0) : undefined;
        return soleReference?.agentHandle ?? null;
      });
    } catch (error) {
      if (loadEpochRef.current !== epoch) return;
      setReferences(null);
      setSelectedHandle(null);
      setFailure(error instanceof Error ? { message: error.message.trim() } : {});
    } finally {
      if (loadEpochRef.current === epoch) setLoading(false);
    }
  }, [initialHandle, props.client, props.initialAgentReference]);

  useEffect(() => {
    void loadReferences();
    return () => { loadEpochRef.current += 1; };
  }, [loadReferences]);

  useEffect(() => {
    sessionRef.current?.invalidate();
    sessionRef.current?.dispose();
    const next = selectedHandle
      ? createAppAgentCenterSession({
        handle: selectedHandle,
        client: props.client.agentConfigure,
        ...(props.client.agents && props.client.ai && props.client.aiConfig ? {
          referenceVoiceClient: { agentConfigure: props.client.agentConfigure, agents: props.client.agents, ai: props.client.ai, aiConfig: props.client.aiConfig },
          referenceVoiceSlotId: props.referenceVoiceSlotId,
        } : {}),
        ...(props.conversationAnchorId
          && initialHandle === selectedHandle
          ? { conversationAnchorId: props.conversationAnchorId }
          : {}),
        hostMechanics: props.hostMechanics ?? null,
        resourcePackPlacement: props.resourcePackPlacementForAgent?.(selectedHandle) ?? props.resourcePackPlacement ?? null,
      })
      : null;
    sessionRef.current = next;
    setSession(next);
    return () => {
      if (sessionRef.current === next) sessionRef.current = null;
      next?.invalidate();
      next?.dispose();
    };
  }, [
    props.client,
    props.referenceVoiceSlotId,
    props.conversationAnchorId,
    props.hostMechanics,
    props.resourcePackPlacement,
    props.resourcePackPlacementForAgent,
    initialHandle,
    selectedHandle,
  ]);

  useImperativeHandle(props.navigationRef, () => ({
    selectedAgentHandle: selectedHandle ?? undefined,
    requestLeave(proceed: () => void) {
      if (navigationRef.current) navigationRef.current.requestLeave(proceed);
      else proceed();
    },
  }), [selectedHandle]);

  const selected = references?.find((entry) => entry.agentHandle === selectedHandle) ?? null;
  const label = (reference: NimiLocalAppAgentReference) => references && references.filter(entry => entry.displayName === reference.displayName).length > 1
    ? `${reference.displayName} · ${reference.agentBinding.slice(-6)}` : reference.displayName;
  const solePartnerDisplayName = !loading && !failure && references?.length === 1 && selected ? label(selected) : null;
  const solePartnerAvatarUrl = !loading && !failure && references?.length === 1 && selected ? (selected.avatarUrl ?? null) : null;
  const onSolePartnerChangeRef = useRef(props.onSolePartnerChange);
  onSolePartnerChangeRef.current = props.onSolePartnerChange;

  useEffect(() => {
    onSolePartnerChangeRef.current?.(
      solePartnerDisplayName !== null
        ? { displayName: solePartnerDisplayName, avatarUrl: solePartnerAvatarUrl }
        : null,
    );
  }, [solePartnerDisplayName, solePartnerAvatarUrl]);

  useEffect(() => () => {
    onSolePartnerChangeRef.current?.(null);
  }, []);
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredReferences = references
    ? (normalizedQuery
      ? references.filter((ref) => label(ref).toLowerCase().includes(normalizedQuery))
      : references)
    : [];
  const compactEmbeddedSwitcher = embedded && Boolean(session) && Boolean(references && references.length > 1);
  const selectReference = (reference: NimiLocalAppAgentReference) => {
    if (reference.agentHandle === selectedHandle) {
      setSwitcherOpen(false);
      setSearchQuery('');
      return;
    }
    const commit = () => {
      setSwitcherOpen(false);
      setSearchQuery('');
      setSelectedHandle(reference.agentHandle);
      props.onSelectedAgentChange?.(reference.agentHandle);
    };
    if (navigationRef.current) navigationRef.current.requestLeave(commit);
    else commit();
  };

  return (
    <div className={cn('@container mx-auto max-w-[76rem] space-y-5', props.className)} data-nimi-app-agent-center-entry="true">
      {!embedded && (
        <header className="flex items-start gap-4 py-2">
          <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-[var(--nimi-surface-active)] text-[var(--nimi-action-primary-bg)]">
            <Settings2 className="size-5" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h1 className="m-0 text-2xl font-semibold tracking-tight text-[var(--nimi-text-primary)]">{copy.title}</h1>
            <p className="m-0 mt-1 max-w-xl text-sm leading-relaxed text-[var(--nimi-text-secondary)]">{copy.description}</p>
          </div>
        </header>
      )}
      <div className={cn('grid items-start gap-4', !compactEmbeddedSwitcher && session && references && references.length > 1 && '@min-[50rem]:grid-cols-[14rem_minmax(0,1fr)]')}>
        {loading ? <LoadingSkeleton lines={2} label={copy.loading} /> : null}
        {failure ? (
          <div className="space-y-2">
            <InlineAlert tone="warning">
              {copy.loadFailed}
              {failure.message ? (
                <details className="mt-1 text-xs">
                  <summary className="cursor-pointer">{translateAgentCenter(i18n, 'AgentCenter.error.details', 'Technical details')}</summary>
                  <span className="break-all font-mono">{failure.message}</span>
                </details>
              ) : null}
            </InlineAlert>
            <Button size="sm" tone="secondary" onClick={() => { void loadReferences(); }}>{copy.retry}</Button>
          </div>
        ) : null}
        {!loading && !failure && references?.length === 0 ? <InlineAlert tone="warning">{copy.empty}</InlineAlert> : null}
        {!loading && !failure && references && references.length > 1 && !compactEmbeddedSwitcher ? (
          <div className="space-y-2.5">
            {embedded && references.length > 3 ? (
              <label className="relative flex items-center">
                <Search className="pointer-events-none absolute left-3 size-4 text-[var(--nimi-text-muted)]" aria-hidden="true" />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(event) => setSearchQuery(event.target.value)}
                  placeholder={copy.searchPlaceholder}
                  aria-label={copy.searchPlaceholder}
                  className="h-9 w-full rounded-[var(--nimi-radius-md)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-field-bg)] pl-9 pr-3 text-sm text-[var(--nimi-text-primary)] outline-none focus:border-[var(--nimi-field-focus)]"
                />
              </label>
            ) : null}
            <div className={cn('grid gap-2', session
              ? 'grid-cols-[repeat(auto-fill,minmax(min(100%,10rem),1fr))] @min-[50rem]:grid-cols-1'
              : 'grid-cols-[repeat(auto-fill,minmax(min(100%,13rem),1fr))]')} data-nimi-app-agent-center-selector="true">
              {filteredReferences.length > 0 ? filteredReferences.map((reference) => (
                <Button
                  key={reference.agentHandle}
                  tone={reference.agentHandle === selectedHandle ? 'primary' : 'secondary'}
                  aria-pressed={reference.agentHandle === selectedHandle}
                  aria-label={`${label(reference)} · ${reference.agentHandle === selectedHandle ? copy.selected : copy.select}`}
                  title={label(reference)}
                  className="min-h-14 min-w-0 justify-start gap-3 px-3 text-left [&>span]:w-full [&>span]:justify-start"
                  onClick={() => selectReference(reference)}
                  data-nimi-app-agent-center-agent-handle={reference.agentHandle}
                >
                  <Avatar
                    size="md"
                    src={reference.avatarUrl || undefined}
                    alt=""
                    fallback={reference.displayName.slice(0, 1)}
                  />
                  <span className="min-w-0 flex-1 truncate">{label(reference)}</span>
                  {reference.agentHandle === selectedHandle
                    ? <Check className="size-4 shrink-0" aria-hidden="true" />
                    : <ChevronRight className="size-4 shrink-0 opacity-60" aria-hidden="true" />}
                </Button>
              )) : (
                <p className="m-0 py-4 text-center text-sm text-[var(--nimi-text-muted)]">{copy.noMatchingPartners}</p>
              )}
            </div>
          </div>
        ) : null}
        {session ? (
          <Surface tone="panel" className={embedded ? 'agent-details min-w-0' : 'min-w-0 px-3 pb-3 @min-[36rem]:px-5 @min-[36rem]:pb-5'}>
            {selected && !embedded && (
              <p className="m-0 border-b border-[var(--nimi-border-subtle)] px-1.5 py-4 text-base font-semibold" role="status">{label(selected)}</p>
            )}
            {selected && embedded && references?.length === 1 && !props.hideSinglePartnerHeader && (
              <div className="flex min-w-0 items-center gap-3 px-1.5 pb-3 text-base font-semibold" role="status">
                <Avatar size="md" src={selected.avatarUrl ?? undefined} alt="" fallback={Array.from(selected.displayName)[0]} />
                <span className="truncate">{label(selected)}</span>
              </div>
            )}
            {selected && compactEmbeddedSwitcher && references && (
              <div className="mb-3 flex items-center justify-between gap-2 border-b border-[var(--nimi-border-subtle)] pb-2.5" ref={switcherRef}>
                <Button
                  size="sm"
                  tone="ghost"
                  className="gap-1.5 px-2 text-xs text-[var(--nimi-text-secondary)]"
                  data-nimi-app-agent-center-back="true"
                  onClick={() => {
                    const goBack = () => {
                      setSwitcherOpen(false);
                      setSearchQuery('');
                      setSelectedHandle(null);
                    };
                    if (navigationRef.current) navigationRef.current.requestLeave(goBack);
                    else goBack();
                  }}
                >
                  <ArrowLeft className="size-3.5 shrink-0" aria-hidden="true" />
                  <span>{copy.allPartners}</span>
                </Button>
                <div className="relative min-w-0">
                  <Button
                    size="sm"
                    tone="secondary"
                    className="max-w-full gap-2 px-2.5"
                    aria-expanded={switcherOpen}
                    aria-haspopup="listbox"
                    aria-label={`${copy.switchPartner}: ${label(selected)}`}
                    data-nimi-app-agent-center-switcher="true"
                    onClick={() => {
                      setSwitcherOpen((open) => {
                        if (open) setSearchQuery('');
                        return !open;
                      });
                    }}
                  >
                    <Avatar size="sm" src={selected.avatarUrl ?? undefined} alt="" fallback={Array.from(selected.displayName)[0]} />
                    <span className="max-w-[12rem] truncate font-medium">{label(selected)}</span>
                    <span className="text-xs text-[var(--nimi-text-muted)]">({references.length})</span>
                    <ChevronDown className="size-3.5 shrink-0 opacity-70" aria-hidden="true" />
                  </Button>
                  {switcherOpen ? (
                    <div
                      role="listbox"
                      aria-label={copy.switchPartner}
                      data-nimi-app-agent-center-selector="true"
                      className="absolute right-0 top-[calc(100%+0.375rem)] z-30 w-64 rounded-[var(--nimi-radius-md)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] p-2 shadow-lg"
                    >
                      {references.length > 3 ? (
                        <label className="relative mb-2 flex items-center">
                          <Search className="pointer-events-none absolute left-2.5 size-3.5 text-[var(--nimi-text-muted)]" aria-hidden="true" />
                          <input
                            type="search"
                            value={searchQuery}
                            onChange={(event) => setSearchQuery(event.target.value)}
                            placeholder={copy.searchPlaceholder}
                            aria-label={copy.searchPlaceholder}
                            className="h-8 w-full rounded-[var(--nimi-radius-sm)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-field-bg)] pl-8 pr-2.5 text-xs text-[var(--nimi-text-primary)] outline-none focus:border-[var(--nimi-field-focus)]"
                          />
                        </label>
                      ) : null}
                      <div className="max-h-60 space-y-1 overflow-y-auto">
                        {filteredReferences.length > 0 ? filteredReferences.map((reference) => (
                          <Button
                            key={reference.agentHandle}
                            size="sm"
                            tone={reference.agentHandle === selectedHandle ? 'primary' : 'ghost'}
                            aria-pressed={reference.agentHandle === selectedHandle}
                            aria-label={`${label(reference)} · ${reference.agentHandle === selectedHandle ? copy.selected : copy.select}`}
                            title={label(reference)}
                            className="w-full justify-start gap-2.5 px-2 text-left [&>span]:w-full [&>span]:justify-start"
                            onClick={() => selectReference(reference)}
                            data-nimi-app-agent-center-agent-handle={reference.agentHandle}
                          >
                            <Avatar
                              size="sm"
                              src={reference.avatarUrl || undefined}
                              alt=""
                              fallback={reference.displayName.slice(0, 1)}
                            />
                            <span className="min-w-0 flex-1 truncate">{label(reference)}</span>
                            {reference.agentHandle === selectedHandle
                              ? <Check className="size-3.5 shrink-0" aria-hidden="true" />
                              : null}
                          </Button>
                        )) : (
                          <p className="m-0 py-3 text-center text-xs text-[var(--nimi-text-muted)]">{copy.noMatchingPartners}</p>
                        )}
                      </div>
                    </div>
                  ) : null}
                </div>
              </div>
            )}
            <AgentCenter
              key={selectedHandle}
              navigationRef={navigationRef}
              session={session}
              i18n={i18n}
              identity={selected ? { displayName: selected.displayName, avatarUrl: selected.avatarUrl } : null}
              chrome="embedded"
              placementActions={props.placementActions}
              showResourcePack={props.showResourcePack}
            />
          </Surface>
        ) : null}
      </div>
    </div>
  );
}
