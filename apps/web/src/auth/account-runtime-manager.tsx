import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  HomeAccessEmpty,
  HomeAccessSection,
  HomeAccessSourceHeader,
  HomeRecessedWell,
  useHomeAccessSources,
} from '@nimiplatform/home-shell-ui';
import { Button, NimiText, TextField } from '@nimiplatform/kit/ui';
import {
  ArrowRight,
  KeyRound,
  LoaderCircle,
  Power,
  RefreshCw,
  TriangleAlert,
  Unplug,
} from 'lucide-react';
import {
  RemoteSourceAccessState,
  type GetRemoteAccessStateResponse,
} from '@nimiplatform/sdk/runtime/wire-types';
import { validateAIConfigSlotId, type NimiAIConfigOverwriteInput, type NimiAIConfigSnapshot } from '@nimiplatform/sdk/ai';
import { ModelConfigAIConfigSurface, type ModelConfigCopy } from '@nimiplatform/kit/features/model-config';
import { AccountFeedback } from './account-center-layout.js';
import { accountCopyForLocale } from './account-center-copy.js';
import {
  useAccountManager,
  type ManagerConnection,
  type ManagerState,
} from './account-manager-session.js';

const remoteModelConfigCopy: ModelConfigCopy = {
  localChoiceDescription: 'Use the model selected on your primary PC.',
  localSelectedLabel: 'Selected on your primary PC',
  localMissingLabel: 'No on-device model is selected for this capability on your primary PC.',
  cloudNoticeDescription:
    'Your primary PC sends requests to the selected cloud provider, which may charge for usage.',
};

const remoteModelConfigCopyZh: ModelConfigCopy = {
  localLabel: '主电脑本地',
  localChoiceDescription: '使用主电脑为这项能力选择的本地模型。',
  localSelectedLabel: '主电脑当前选择',
  localMissingLabel: '主电脑尚未为这项能力选择本地模型。',
  localBrokenLabel: '主电脑选定的本地模型不可用。',
  localUnavailableLabel: '无法读取主电脑的本地模型选择。',
  cloudNoConnectorsLabel: '主电脑暂无可用的云连接。',
  cloudLoadFailed: '无法读取主电脑的云连接或模型选项。',
  cloudNoticeDescription: '你的主电脑会向所选云服务商发送请求，服务商可能收费。',
};

type AccessSource = GetRemoteAccessStateResponse['sources'][number];

export type AccountRuntimeManagerViewProps = {
  locale?: 'zh' | 'en';
  ready: boolean;
  activationPending?: boolean;
  connected: boolean;
  busy: boolean;
  state: ManagerState;
  error: string | null;
  access: GetRemoteAccessStateResponse | null;
  currentClientId?: string | null;
  selectedAppId: string;
  pendingPauseClientId: string | null;
  confirmingStop: boolean;
  onConnect: () => void;
  onRefreshState: () => void;
  onDisconnect: () => void;
  onRequestToggleSource: (source: AccessSource) => void;
  onConfirmPauseSelf: (source: AccessSource) => void;
  onCancelPauseSelf: () => void;
  onSelectApp: (appId: string) => void;
  onRequestStop: () => void;
  onConfirmStop: () => void;
  onCancelStop: () => void;
  modelConfigSlot?: ReactNode;
};

// @nimi-authority: rule.nimi.platform.product-lifecycle.remote-runtime-management
export function AccountRuntimeManagerView({
  locale = 'zh',
  ready,
  activationPending = false,
  connected,
  busy,
  state,
  error,
  access,
  currentClientId = null,
  selectedAppId,
  pendingPauseClientId,
  confirmingStop,
  onConnect,
  onRefreshState,
  onDisconnect,
  onRequestToggleSource,
  onConfirmPauseSelf,
  onCancelPauseSelf,
  onSelectApp,
  onRequestStop,
  onConfirmStop,
  onCancelStop,
  modelConfigSlot,
}: AccountRuntimeManagerViewProps) {
  const zh = locale === 'zh';
  const say = (cn: string, en: string) => (zh ? cn : en);
  const accessHeading = {
    title: say('外部应用与连接', 'Application access'),
    helpLabel: say('授权说明', 'About access'),
    help: say(
      '授权与账号、主电脑及应用来源版本绑定。新来源或版本变化需在主电脑的 Nimi Home 确认。网页端可暂停或恢复已授权来源的访问。',
      'Approval applies to your account, primary PC and source version. Confirm new or changed sources in Nimi Home on your PC. You can pause or resume approved sources here.',
    ),
  };
  const sources = access?.sources ?? [];
  const { controls, visibleManaged, visiblePending, connectionsBySource } =
    useHomeAccessSources(sources, access?.connections ?? [], RemoteSourceAccessState, locale);

  const labels: Partial<Record<ManagerState, string>> = {
    gathering: say('正在联系你的主电脑…', 'Contacting your primary PC…'),
    'waiting-for-pc': say(
      '正在等待主电脑回应…',
      'Waiting for your PC to respond…',
    ),
    'awaiting-pc-approval': say(
      '请在电脑上的 Nimi Home 确认这次连接，确认后将自动接通。',
      'Approve this connection in Nimi Home on your computer. Your browser will connect automatically once approved.',
    ),
    connecting: say('正在建立加密直连…', 'Connecting directly to your PC…'),
    connected: say('已直连主设备，服务状态尚未确认。', 'Connected to your PC. Checking service status…'),
    running: say('已直连主设备，Nimi 正在正常运行。', 'Connected to your PC. Nimi is ready.'),
    closed: say('连接已断开，需要时可重新连接。', 'Connection closed. Connect again whenever you need it.'),
    'self-paused': say(
      '此管理端已暂停访问并断开连接。请在主电脑的 Nimi Home 或其他已获准的管理端恢复访问。',
      'Access for this manager is paused. Resume access in Nimi Home on your PC or from another approved manager.',
    ),
    maintenance: say('主电脑当前处于维护模式。', 'Your primary PC is currently in maintenance mode.'),
    stop: say(
      '停止请求已发送。连接断开并不保证电脑上的进程已完全退出；停止后请在电脑上重新打开 Nimi。',
      'Stop request sent. A closed connection alone does not confirm process exit. Reopen Nimi on your PC when you want it back.',
    ),
  };

  const isAwaitingApproval = !connected && state === 'awaiting-pc-approval';
  const isConnecting =
    !connected
    && (state === 'gathering'
      || state === 'waiting-for-pc'
      || state === 'awaiting-pc-approval'
      || state === 'connecting');

  if (!connected) {
    return (
      <div data-manager-mode="standby" data-manager-ready={ready}>
        <HomeAccessSection {...accessHeading}>
          <AccountFeedback error={error} message={isConnecting || (state === 'closed' && error) ? null : labels[state]} />
          {isConnecting ? (
            <div
              className={`ac-host-connecting-bar${isAwaitingApproval ? ' ac-host-connecting-bar--approval' : ''}`}
              data-live-state={state}
              role="status"
            >
              {isAwaitingApproval ? (
                <KeyRound size={16} aria-hidden="true" />
              ) : (
                <LoaderCircle size={16} aria-hidden="true" className="animate-spin motion-reduce:animate-none" />
              )}
              <span>{labels[state]}</span>
            </div>
          ) : null}
          {ready ? (
            <HomeAccessEmpty
              kind="locked"
              title={say('直连主电脑后管理外部应用', 'Connect to your primary PC to manage applications')}
              description={say(
                '请保持主电脑唤醒并运行本地 AI 服务。首次批准接入或唤醒应用时，请打开主电脑上的 Nimi Home。已获准的直连在 macOS 上退出 Home 后仍可使用。',
                'Keep your PC awake and its local AI service running. Open Nimi Home on your PC for initial approval or to wake an app. On macOS, approved connections can continue after you quit Home.',
              )}
            >
              <Button
                tone="primary"
                size="sm"
                disabled={busy || activationPending}
                onClick={onConnect}
                trailingIcon={busy
                  ? <LoaderCircle size={15} aria-hidden="true" className="animate-spin motion-reduce:animate-none" />
                  : <ArrowRight size={15} aria-hidden="true" />}
              >
                {activationPending
                  ? accountCopyForLocale(locale)('runtimeActivationPending')
                  : busy ? say('正在连接…', 'Connecting…') : say('连接主电脑', 'Connect to primary PC')}
              </Button>
            </HomeAccessEmpty>
          ) : (
            <HomeAccessEmpty
              kind="locked"
              title={say('当前环境暂不可建立网页直连', 'Direct browser management is unavailable here')}
              description={say(
                '此部署尚未配置 HTTPS 官方管理来源。你可以查看绑定信息。如需管理应用接入或 AI 模型，请在主电脑上打开 Nimi Home。',
                'This deployment has no configured HTTPS official manager origin. You can still see the binding. Manage access and models in Nimi Home on your PC.',
              )}
            />
          )}
        </HomeAccessSection>
      </div>
    );
  }

  const apps = new Map<string, { name: string; capabilities: Set<string> }>();
  for (const source of access?.sources ?? []) {
    if (
      source.officialManager
      || (source.state !== RemoteSourceAccessState.ALLOWED
        && source.state !== RemoteSourceAccessState.PAUSED)
    ) {
      continue;
    }
    const app = apps.get(source.appId) ?? { name: source.displayName, capabilities: new Set<string>() };
    for (const capability of source.capabilityContractRefs) app.capabilities.add(capability);
    apps.set(source.appId, app);
  }

  const selected = apps.get(selectedAppId);

  return (
    <div className="ac-host-console" data-manager-mode="connected">
      <div className="ac-host-session-bar">
        <div className="ac-host-session-meta">
          <strong role="status">{labels[state] ?? labels.connected}</strong>
          <span>
            {say('断开此客户端不会停止主设备运行。', 'Disconnecting this client does not stop the primary host.')}
          </span>
        </div>
        <div className="ac-actions">
          <Button
            tone="secondary"
            size="sm"
            disabled={busy}
            onClick={onRefreshState}
            leadingIcon={<RefreshCw size={14} aria-hidden="true" className={busy ? 'animate-spin motion-reduce:animate-none' : undefined} />}
          >
            {say('刷新状态', 'Refresh state')}
          </Button>
          <Button
            tone="secondary"
            size="sm"
            disabled={busy}
            onClick={onDisconnect}
            leadingIcon={<Unplug size={14} aria-hidden="true" />}
          >
            {say('断开此客户端', 'Disconnect this client')}
          </Button>
        </div>
      </div>

      <AccountFeedback error={error} />

      <HomeAccessSection
        {...accessHeading}
        controls={controls}
        labels={{
          all: say('全部', 'All'),
          pending: say('待确认', 'Pending'),
          connected: say('连接中', 'Connected'),
          paused: say('已暂停', 'Paused'),
          filterByAccessStatus: say('按接入状态筛选', 'Filter by access status'),
          clearSearch: say('清除搜索', 'Clear search'),
          searchAppsOrOrigins: say('搜索应用或域名', 'Search apps or origins'),
          searchAccessSources: say('搜索接入来源', 'Search access sources'),
        }}
      >
        {!access ? (
          <div role="status" className="ac-host-sub-empty">
            {say('接入记录暂不可用，请刷新状态。', 'Access records are unavailable. Refresh the status to try again.')}
          </div>
        ) : !sources.length ? (
          <HomeAccessEmpty kind="empty" title={say('尚无远程接入记录。', 'No remote access sources are recorded yet.')} />
        ) : !visiblePending.length && !visibleManaged.length ? (
          <HomeAccessEmpty
            kind="no-match"
            title={say('没有找到匹配的应用', 'No matching sources')}
            description={say('尝试更换关键词，或清除筛选查看全部应用。', 'Try another search or view all sources.')}
          >
            <Button tone="ghost" size="sm" onClick={() => {
              controls.setSearch('');
              controls.setFilter('all');
            }}>
              {say('清除筛选', 'Clear filters')}
            </Button>
          </HomeAccessEmpty>
        ) : null}
        {visiblePending.length > 0 && (
          <div className="space-y-3">
            {visiblePending.map((source) => (
              <article key={source.clientId} className="home-access-request" aria-label={source.displayName}>
                <HomeAccessSourceHeader
                  source={source}
                  pending
                  status={source.state === RemoteSourceAccessState.CHANGED
                    ? say('来源已更新，需重新确认', 'Source changed — confirm again')
                    : say('请求首次接入', 'First-time request')}
                  managerLabel={say('官方管理端', 'Official manager')}
                  appLabel={say('生态应用', 'Ecosystem app')}
                >
                  <span className="text-xs text-[var(--nimi-text-secondary)]">{say('在 PC Home 确认', 'Confirm in PC Home')}</span>
                </HomeAccessSourceHeader>
              </article>
            ))}
          </div>
        )}
        {visibleManaged.length > 0 && (
          <HomeRecessedWell padding="none" className="divide-y divide-[var(--nimi-border-subtle)] overflow-hidden">
            {visibleManaged.map((source) => {
              const paused = source.state === RemoteSourceAccessState.PAUSED;
              const allowed = source.state === RemoteSourceAccessState.ALLOWED;
              const isCurrentManager = source.clientId === currentClientId;
              const activeCount = connectionsBySource.get(source.clientId)?.length ?? 0;
              const action = paused ? say('恢复访问', 'Resume access') : say('暂停访问', 'Pause access');
              const status = paused ? say('已暂停', 'Paused')
                : activeCount ? say(`${activeCount} 条实时连接`, `${activeCount} live`)
                  : allowed ? say('已允许', 'Allowed') : say('接入状态未知', 'Access status unknown');

              return (
                <article className="home-access-source" key={source.clientId} aria-label={source.displayName}>
                  <HomeAccessSourceHeader
                    source={source}
                    paused={paused}
                    live={activeCount > 0}
                    status={status}
                    managerLabel={say('官方管理端', 'Official manager')}
                    sessionLabel={isCurrentManager ? say('当前会话', 'This session') : undefined}
                  >
                    {allowed || paused ? (
                      <Button
                        tone="ghost"
                        size="sm"
                        aria-label={`${action} · ${source.displayName}`}
                        className={paused ? 'text-[var(--home-device-accent)]' : 'text-[var(--nimi-text-secondary)]'}
                        disabled={busy}
                        onClick={() => onRequestToggleSource(source)}
                      >
                        {action}
                      </Button>
                    ) : null}
                  </HomeAccessSourceHeader>
                  {allowed && isCurrentManager && pendingPauseClientId === source.clientId ? (
                    <div className="ac-host-inline-confirm" role="alert">
                      <p>
                        {say(
                          '暂停此管理来源将立即断开当前连接。之后需要在 PC Home 或其他已获准管理端恢复访问。是否确认暂停？',
                          'Pausing this management source disconnects you immediately. Resume access in PC Home or another approved manager. Pause this source?',
                        )}
                      </p>
                      <div className="ac-actions">
                        <Button tone="danger" size="sm" disabled={busy} onClick={() => onConfirmPauseSelf(source)}>
                          {say('确认暂停并断开', 'Pause and disconnect')}
                        </Button>
                        <Button tone="secondary" size="sm" disabled={busy} onClick={onCancelPauseSelf}>
                          {say('取消', 'Cancel')}
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </article>
              );
            })}
          </HomeRecessedWell>
        )}
      </HomeAccessSection>

      <section className="ac-host-panel" aria-labelledby="ac-host-ai-title">
        <div className="ac-host-panel-head">
          <div className="ac-host-panel-head-copy">
            <NimiText as="h2" role="section-title" id="ac-host-ai-title" className="text-[0.9375rem]">
              {say('远程应用 AI 配置', 'Remote application AI configuration')}
            </NimiText>
            <p>
              {say(
                '主电脑管理本地模型和云连接。这里只更改所选应用的一个配置槽，账号默认值和伙伴设置保持不变。',
                'Your primary PC manages local models and cloud connections. Changes apply to one slot in this app. Account defaults and companion settings stay the same.',
              )}
            </p>
          </div>
        </div>

        {!access ? (
          <p className="ac-host-sub-empty">
            {say('获取接入记录后才能选择应用。', 'Read access records before selecting an application.')}
          </p>
        ) : apps.size === 0 ? (
          <div className="ac-host-sub-empty">
            <p>
              {say(
                '暂无可配置的已接入应用。在 PC 端 Nimi Home 确认远程应用后，即可在此调整它的 AI 配置。',
                'No admitted remote applications yet. Confirm an application in PC Nimi Home to configure its AI routing here.',
              )}
            </p>
          </div>
        ) : (
          <>
            <div
              className="ac-host-app-picker"
              role="group"
              aria-label={say('选择已接入应用', 'Choose an admitted application')}
            >
              {Array.from(apps, ([id, app]) => {
                const active = selectedAppId === id;
                return (
                  <Button
                    key={id}
                    tone={active ? 'secondary' : 'ghost'}
                    size="sm"
                    className="ac-host-app-pill"
                    aria-pressed={active}
                    disabled={busy}
                    onClick={() => onSelectApp(id)}
                  >
                    <span className="truncate">{app.name}</span>
                    {app.capabilities.size > 0 ? (
                      <span className="text-xs tabular-nums text-[var(--nimi-text-muted)]">
                        {say(`${app.capabilities.size} 项能力`, `${app.capabilities.size}`)}
                      </span>
                    ) : null}
                  </Button>
                );
              })}
            </div>

            {selected ? (
              <div className="ac-host-model-stage">{modelConfigSlot}</div>
            ) : (
              <p className="ac-host-picker-hint">
                {say(
                  '选择一个已接入应用，读取并调整它的 AI 模型路由。',
                  'Choose an admitted application above to inspect and update its AI routing.',
                )}
              </p>
            )}
          </>
        )}
      </section>

      <section className="ac-host-danger-card" aria-labelledby="ac-host-stop-title">
        <div className="ac-host-danger-row">
          <div className="ac-host-danger-copy">
            <span className="ac-host-danger-icon" aria-hidden="true">
              <Power size={17} />
            </span>
            <div>
              <h2 id="ac-host-stop-title">{say('停止主设备服务', 'Stop the primary host')}</h2>
              <p>
                {say(
                  '所有远程连接将立即关闭。网页端无法再次启动已停止的服务，需要在主电脑上重新启动 Nimi。',
                  'All remote connections will close. This website cannot restart a stopped host; start Nimi again on the PC.',
                )}
              </p>
            </div>
          </div>

          {!confirmingStop ? (
            <Button tone="danger" size="sm" disabled={busy} onClick={onRequestStop}>
              {say('停止服务', 'Stop service')}
            </Button>
          ) : null}
        </div>

        {confirmingStop ? (
          <div className="ac-host-inline-confirm ac-host-inline-confirm--danger" role="alert">
            <div className="ac-host-inline-confirm-title">
              <TriangleAlert size={15} aria-hidden="true" />
              <strong>
                {say(
                  '确认停止主设备服务并关闭所有远程连接？',
                  'Stop the primary host and close all remote connections?',
                )}
              </strong>
            </div>
            <div className="ac-actions">
              <Button tone="danger" size="sm" disabled={busy} onClick={onConfirmStop}>
                {busy ? say('正在停止…', 'Stopping…') : say('确认停止服务', 'Confirm stop')}
              </Button>
              <Button tone="secondary" size="sm" disabled={busy} onClick={onCancelStop}>
                {say('取消', 'Cancel')}
              </Button>
            </div>
          </div>
        ) : null}
      </section>
    </div>
  );
}

function RemoteAppModels({ connection, appId, capabilities }: {
  connection: ManagerConnection;
  appId: string;
  capabilities: readonly string[];
}) {
  const { i18n } = useTranslation();
  const { busy, verifyOwner } = useAccountManager();
  const zh = i18n.language.startsWith('zh');
  const [slotId, setSlotId] = useState<string | null>(null);
  const [records, setRecords] = useState<NimiAIConfigSnapshot['records']>();
  const [loaded, setLoaded] = useState<{ request: number; snapshot: NimiAIConfigSnapshot }>();
  const config = loaded?.snapshot;
  const [draft, setDraft] = useState('');
  const [invalid, setInvalid] = useState(false);
  const [failed, setFailed] = useState(false);
  const [conflict, setConflict] = useState(false);
  const read = useRef(0);

  const load = useCallback(async (id: string | null, refresh = false) => {
    const request = ++read.current;
    setFailed(false);
    if (!refresh) {
      setConflict(false);
      setSlotId(id);
      setLoaded(undefined);
    }
    try {
      const next = await connection.management.appAIConfig(appId).get({
        includeRecords: true, ...(id ? { slotId: id } : {}),
      });
      if (request !== read.current || connection.closed) return;
      setRecords(next.records);
      // An initial directory read may return an existing default. A capability
      // list alone cannot identify an App's slot or authorize a first write.
      const selected = id ?? next.record?.slotId;
      if (selected && (id || next.config)) {
        setSlotId(selected);
        setLoaded({ request, snapshot: next });
      }
    } catch {
      if (request === read.current && !connection.closed) setFailed(true);
    }
  }, [connection, appId]);

  useEffect(() => {
    void load(null);
    return () => { read.current++; };
  }, [load]);

  async function overwrite(input: NimiAIConfigOverwriteInput) {
    // Kit may read the machine selection before asking us to commit. A slot
    // switch during that read must also invalidate its original save callback.
    const isCurrent = () => loaded?.request === read.current && !connection.closed;
    const changed = zh ? '连接或所选配置已变更。' : 'The connection or selected configuration changed.';
    if (!slotId || !isCurrent()) throw new Error(changed);
    await verifyOwner();
    if (!isCurrent()) throw new Error(changed);
    const result = await connection.management.appAIConfig(appId).overwrite({ ...input, slotId });
    if (isCurrent()) {
      setConflict(result.outcome === 'conflict');
      await load(slotId, true);
    }
    return result;
  }

  const slots = new Set(records?.map(record => record.slotId));
  if (slotId) slots.add(slotId);
  const choose = (id: string) => {
    setDraft('');
    setInvalid(false);
    if (id !== slotId) void load(id);
  };
  const error = zh ? '无法读取最新的应用配置，请重试。' : 'Could not read the latest app configuration. Try again.';
  return (
    <>
      <div className="ac-host-app-picker" role="group" aria-label={zh ? '选择配置槽' : 'Choose a configuration slot'}>
        {[...slots].map(id => (
          <Button key={id} size="sm" tone={id === slotId ? 'secondary' : 'ghost'} aria-pressed={id === slotId}
            disabled={busy} className="ac-host-app-pill" onClick={() => choose(id)}>{id}</Button>
        ))}
      </div>
      <form className="ac-host-app-picker ac-host-slot-form" onSubmit={event => {
        event.preventDefault();
        let id: string;
        try { id = validateAIConfigSlotId(draft.trim()); }
        catch { setInvalid(true); return; }
        choose(id);
      }}>
        <div className="grid min-w-0 flex-[1_1_12rem] gap-1.5 text-sm">
          <span>{zh ? '应用使用的配置槽名称' : 'Slot ID used by the app'}</span>
          <TextField aria-label={zh ? '应用使用的配置槽名称' : 'Slot ID used by the app'}
            tone={invalid ? 'danger' : 'default'} value={draft} onChange={event => { setDraft(event.target.value); setInvalid(false); }}
            aria-invalid={invalid} spellCheck={false} autoCapitalize="none" disabled={busy} />
        </div>
        <Button tone="secondary" size="sm" type="submit"
          disabled={busy || !draft.trim()}>{zh ? '打开配置槽' : 'Open slot'}</Button>
      </form>
      {invalid && <p role="alert">{zh ? '请输入 1–32 位，以小写字母开头，仅含小写字母、数字、短横线或下划线。'
        : 'Use 1–32 characters starting with a lowercase letter. Only lowercase letters, digits, hyphens and underscores are allowed.'}</p>}
      {conflict && <p role="alert">{zh ? '此配置槽已在其他位置修改，本次未保存。请核对最新设置后重试。'
        : 'This slot changed elsewhere. Your changes were not saved. Review the latest settings before trying again.'}</p>}
      {failed && !slotId ? <div role="alert">{error} <Button tone="secondary" size="sm" onClick={() => void load(null)}>{zh ? '重试' : 'Retry'}</Button></div>
        : !slotId ? <p className="ac-host-picker-hint">{zh ? '选择已有配置槽，或按应用说明输入准确名称。保存模型后才会创建新配置。'
          : 'Select a saved slot or enter the exact ID from the app. A new slot is created only when you save a model.'}</p>
          : <>
            {config && !config.config && <p className="ac-host-picker-hint">{zh ? `保存模型后将创建配置槽 “${slotId}”。`
              : `Saving a model will create the “${slotId}” slot.`}</p>}
            <ModelConfigAIConfigSurface
              key={slotId}
              context={{ owner: 'app-ai-config', appId }}
              capabilityContracts={capabilities}
              capabilities={config ? config.config?.capabilities ?? null : undefined}
              allowedRoutes={config?.allowedRoutes}
              revision={config?.revision}
              effectiveSelections={config?.effectiveSelections}
              loading={!failed && !config}
              loadError={failed ? error : null}
              onRetry={() => void load(slotId, true)}
              listOptions={query => connection.management.appAIConfig(appId).listOptions(
                query.kind === 'preset-voices' ? { ...query, slotId } : query,
              )}
              onOverwrite={overwrite}
              disabled={busy || failed}
              copy={zh ? remoteModelConfigCopyZh : remoteModelConfigCopy}
              language={i18n.language}
              showTitle={false}
            />
          </>}
    </>
  );
}

// @nimi-authority: rule.nimi.platform.product-lifecycle.remote-runtime-management
export function AccountRuntimeManager({
  accountId,
}: {
  accountId: string;
}) {
  const { i18n } = useTranslation();
  const locale: 'zh' | 'en' = i18n.language.startsWith('zh') ? 'zh' : 'en';
  const manager = useAccountManager();

  const [appId, setAppId] = useState('');
  const [pendingPauseClientId, setPendingPauseClientId] = useState<string | null>(null);
  const [confirmingStop, setConfirmingStop] = useState(false);

  useEffect(() => {
    if (!manager.connected) {
      setPendingPauseClientId(null);
      setConfirmingStop(false);
      setAppId('');
    }
  }, [manager.connected]);

  async function applyToggleSource(source: AccessSource) {
    const current = manager.connection;
    if (!current || current.closed) {
      throw new Error(locale === 'zh' ? '请先连接你的主电脑。' : 'Connect to your primary PC first.');
    }
    setPendingPauseClientId(null);
    await manager.pauseSource(current, source.clientId, source.state !== RemoteSourceAccessState.PAUSED, source);
  }

  const apps = new Map<string, { name: string; capabilities: Set<string> }>();
  for (const source of manager.access?.sources ?? []) {
    if (
      source.officialManager
      || (source.state !== RemoteSourceAccessState.ALLOWED
        && source.state !== RemoteSourceAccessState.PAUSED)
    ) {
      continue;
    }
    const app = apps.get(source.appId) ?? { name: source.displayName, capabilities: new Set<string>() };
    for (const capability of source.capabilityContractRefs) app.capabilities.add(capability);
    apps.set(source.appId, app);
  }
  const selected = apps.get(appId);

  const modelConfigSlot =
    manager.connection && selected ? (
      <RemoteAppModels key={JSON.stringify([accountId, appId])} connection={manager.connection}
        appId={appId} capabilities={[...selected.capabilities]} />
    ) : null;

  return (
    <AccountRuntimeManagerView
      locale={locale}
      ready={manager.ready}
      activationPending={manager.activationPending}
      connected={manager.connected}
      busy={manager.busy}
      state={manager.state}
      error={manager.error}
      access={manager.access}
      currentClientId={manager.connected ? manager.clientId : null}
      selectedAppId={selected ? appId : ''}
      pendingPauseClientId={pendingPauseClientId}
      confirmingStop={confirmingStop}
      onConnect={() => void manager.connect()}
      onRefreshState={() => void manager.action(() => manager.readState())}
      onDisconnect={manager.disconnect}
      onRequestToggleSource={(source) => {
        if (source.state === RemoteSourceAccessState.ALLOWED && source.clientId === manager.clientId) {
          setPendingPauseClientId(source.clientId);
          return;
        }
        void manager.action(() => applyToggleSource(source));
      }}
      onConfirmPauseSelf={(source) => void manager.action(() => applyToggleSource(source))}
      onCancelPauseSelf={() => setPendingPauseClientId(null)}
      onSelectApp={setAppId}
      onRequestStop={() => setConfirmingStop(true)}
      onConfirmStop={() => {
        setConfirmingStop(false);
        void manager.action(() => manager.stop());
      }}
      onCancelStop={() => setConfirmingStop(false)}
      modelConfigSlot={modelConfigSlot}
    />
  );
}
