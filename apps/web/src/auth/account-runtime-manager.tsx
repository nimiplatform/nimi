import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Activity,
  AppWindow,
  ArrowRight,
  KeyRound,
  Laptop,
  LoaderCircle,
  Lock,
  Power,
  Radio,
  RefreshCw,
  Shield,
  ShieldCheck,
  SlidersHorizontal,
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
import type { RuntimeLivePhase, RuntimeLiveSummary } from './account-runtime.js';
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

export function deriveLivePhase(connected: boolean, state: ManagerState): RuntimeLivePhase {
  if (connected) {
    if (state === 'maintenance' || state === 'running') return state;
    return 'connected';
  }
  if (state === 'awaiting-pc-approval') {
    return 'awaiting-pc-approval';
  }
  if (state === 'gathering' || state === 'waiting-for-pc' || state === 'connecting') {
    return 'connecting';
  }
  if (state === 'stop') {
    return 'stopped';
  }
  return 'idle';
}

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
  onRequestToggleSource: (clientId: string, currentlyPaused: boolean, isCurrentManager: boolean) => void;
  onConfirmPauseSelf: (clientId: string) => void;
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
  const unavailableId = useId();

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
      <section
        className="ac-host-connect-card"
        data-manager-mode="standby"
        data-manager-ready={ready ? 'true' : 'false'}
        aria-labelledby="ac-host-remote-title"
      >
        <div className="ac-host-connect-head ac-host-connect-head--inline">
          <div className="ac-host-connect-head-main">
            <span className="ac-host-section-icon" aria-hidden="true">
              <Radio size={18} />
            </span>
            <div className="ac-host-connect-head-copy">
              <h2 id="ac-host-remote-title">{say('连接我的主电脑', 'Connect to your primary PC')}</h2>
              <p>
                {say(
                  '建立直连后可查看服务运行状态、管理网页应用接入权限并调整各应用 AI 模型。',
                  'Connect directly to inspect live host status, manage Web App access, and adjust per-app AI models.',
                )}
              </p>
            </div>
          </div>

          {ready ? (
            <button
              type="button"
              className="ac-button ac-button--pill"
              disabled={busy || activationPending}
              onClick={onConnect}
            >
              <span>{activationPending
                ? accountCopyForLocale(locale)('runtimeActivationPending')
                : busy ? say('正在连接…', 'Connecting…') : say('连接主电脑', 'Connect to primary PC')}</span>
              {busy ? (
                <LoaderCircle size={15} aria-hidden="true" className="is-spinning" />
              ) : (
                <ArrowRight size={15} aria-hidden="true" />
              )}
            </button>
          ) : null}
        </div>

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
              <LoaderCircle size={16} aria-hidden="true" className="is-spinning" />
            )}
            <span>{labels[state]}</span>
          </div>
        ) : null}

        {!ready ? (
          <div className="ac-host-action-bar ac-host-action-bar--unavailable" role="note" id={unavailableId}>
            <div className="ac-host-unavailable-copy">
              <span className="ac-host-unavailable-icon" aria-hidden="true">
                <Lock size={16} />
              </span>
              <div>
                <strong>{say('当前环境暂不可建立网页直连', 'Direct browser management is unavailable here')}</strong>
                <p>
                  {say(
                    '此部署尚未配置 HTTPS 官方管理来源。主设备绑定信息仍可查看；如需调整应用接入或 AI 模型，请直接在电脑端 Nimi Home 操作。',
                    'This deployment has no configured HTTPS official manager origin. Primary binding details remain available; manage access and models directly in Nimi Home on your PC.',
                  )}
                </p>
              </div>
            </div>
          </div>
        ) : (
          <div className="ac-host-prereqs">
            <ul className="ac-host-prereqs-list">
              <li>
                <Laptop size={15} aria-hidden="true" />
                <span>
                  {say(
                    '首次审批或唤醒应用时，请打开主电脑上的 Nimi Home。已批准的直连只需 Runtime 在线，macOS 上可以单独退出 Home。',
                    'Open Nimi Home on your primary PC for initial approval or to wake an app. Approved direct connections need only Runtime online. On macOS, you can quit Home and leave Runtime running.',
                  )}
                </span>
              </li>
            </ul>
          </div>
        )}
      </section>
    );
  }

  const activeConnectionsByClient = new Map<string, number>();
  for (const conn of access?.connections ?? []) {
    activeConnectionsByClient.set(conn.clientId, (activeConnectionsByClient.get(conn.clientId) ?? 0) + 1);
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
  const sources = access?.sources ?? [];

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
          <button
            type="button"
            className="ac-button ac-button--secondary ac-button--small ac-button--pill"
            disabled={busy}
            onClick={onRefreshState}
          >
            <RefreshCw size={14} aria-hidden="true" className={busy ? 'is-spinning' : undefined} />
            <span>{say('刷新状态', 'Refresh state')}</span>
          </button>
          <button
            type="button"
            className="ac-button ac-button--secondary ac-button--small ac-button--pill"
            disabled={busy}
            onClick={onDisconnect}
          >
            <Unplug size={14} aria-hidden="true" />
            <span>{say('断开此客户端', 'Disconnect this client')}</span>
          </button>
        </div>
      </div>

      <AccountFeedback error={error} />

      <section className="ac-host-panel" aria-labelledby="ac-host-sources-title">
        <div className="ac-host-panel-head">
          <span className="ac-host-section-icon" aria-hidden="true">
            <ShieldCheck size={17} />
          </span>
          <div className="ac-host-panel-head-copy">
            <div className="ac-host-panel-title-row">
              <h2 id="ac-host-sources-title">{say('应用与管理端接入', 'Application & manager access')}</h2>
              <span className="ac-launchpad-count">{sources.length}</span>
            </div>
            <p>
              {say(
                '暂停或恢复已授权来源的远程访问；新来源或版本变化仍需在 PC 端 Nimi Home 确认。',
                'Pause or resume approved remote sources. New or changed sources still require confirmation in PC Nimi Home.',
              )}
            </p>
          </div>
        </div>

        {sources.length === 0 ? (
          <div className="ac-host-sub-empty">
            <p>{say('尚无远程接入记录。', 'No remote access sources are recorded yet.')}</p>
          </div>
        ) : (
          <ul className="ac-host-source-list">
            {sources.map((source) => {
              const isPaused = source.state === RemoteSourceAccessState.PAUSED;
              const isPending =
                source.state === RemoteSourceAccessState.PENDING
                || source.state === RemoteSourceAccessState.CHANGED;
              const isCurrentManager = Boolean(currentClientId && source.clientId === currentClientId);
              const activeCount = activeConnectionsByClient.get(source.clientId) ?? 0;
              const confirmingSelfPause = pendingPauseClientId === source.clientId;

              const stateBadge =
                source.state === RemoteSourceAccessState.ALLOWED
                  ? { label: say('允许接入', 'Allowed'), tone: 'allowed' }
                  : source.state === RemoteSourceAccessState.PAUSED
                    ? { label: say('已暂停', 'Paused'), tone: 'paused' }
                    : source.state === RemoteSourceAccessState.CHANGED
                      ? { label: say('来源已变更', 'Source changed'), tone: 'pending' }
                      : { label: say('待 PC 确认', 'Pending PC'), tone: 'pending' };

              return (
                <li className="ac-host-source-item" key={source.clientId}>
                  <div className="ac-host-source-row">
                    <div className="ac-host-source-main">
                      <span
                        className={`ac-host-source-icon${source.officialManager ? ' is-manager' : ''}`}
                        aria-hidden="true"
                      >
                        {source.officialManager ? <Shield size={16} /> : <AppWindow size={16} />}
                      </span>
                      <div className="ac-host-source-copy">
                        <div className="ac-host-source-name-row">
                          <strong>{source.displayName}</strong>
                          {source.officialManager ? (
                            <span className="ac-pill ac-pill--neutral">
                              {say('官方管理端', 'Official manager')}
                            </span>
                          ) : null}
                          {isCurrentManager ? (
                            <span className="ac-pill ac-pill--brand">
                              {say('当前会话', 'This session')}
                            </span>
                          ) : null}
                          {activeCount > 0 ? (
                            <span className="ac-host-live-chip">
                              {say(`${activeCount} 活跃`, `${activeCount} active`)}
                            </span>
                          ) : null}
                        </div>
                        <p className="ac-host-source-origin">{source.origin}</p>
                      </div>
                    </div>

                    <div className="ac-host-source-controls">
                      <span className={`ac-host-source-badge is-${stateBadge.tone}`}>
                        {stateBadge.label}
                      </span>
                      {isPending ? (
                        <span className="ac-host-source-hint">{say('在 PC Home 确认', 'Confirm in PC Home')}</span>
                      ) : (
                        <button
                          type="button"
                          className="ac-button ac-button--secondary ac-button--small ac-button--pill"
                          disabled={busy}
                          onClick={() => onRequestToggleSource(source.clientId, isPaused, isCurrentManager)}
                        >
                          {isPaused ? say('恢复访问', 'Resume access') : say('暂停访问', 'Pause access')}
                        </button>
                      )}
                    </div>
                  </div>

                  {confirmingSelfPause ? (
                    <div className="ac-host-inline-confirm" role="alert">
                      <p>
                        {say(
                          '暂停此管理来源将立即断开当前连接。之后需要在 PC Home 或其他已获准管理端恢复访问。是否确认暂停？',
                          'Pausing this management source disconnects you immediately. Resume access in PC Home or another approved manager. Pause this source?',
                        )}
                      </p>
                      <div className="ac-actions">
                        <button
                          type="button"
                          className="ac-button ac-button--danger ac-button--small ac-button--pill"
                          disabled={busy}
                          onClick={() => onConfirmPauseSelf(source.clientId)}
                        >
                          {say('确认暂停并断开', 'Pause and disconnect')}
                        </button>
                        <button
                          type="button"
                          className="ac-button ac-button--secondary ac-button--small ac-button--pill"
                          disabled={busy}
                          onClick={onCancelPauseSelf}
                        >
                          {say('取消', 'Cancel')}
                        </button>
                      </div>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="ac-host-panel" aria-labelledby="ac-host-ai-title">
        <div className="ac-host-panel-head">
          <span className="ac-host-section-icon" aria-hidden="true">
            <SlidersHorizontal size={17} />
          </span>
          <div className="ac-host-panel-head-copy">
            <h2 id="ac-host-ai-title">{say('远程应用 AI 配置', 'Remote application AI configuration')}</h2>
            <p>
              {say(
                '主电脑管理本地模型和云连接。这里只更改所选应用的一个配置槽，账号默认值和伙伴设置保持不变。',
                'Your primary PC manages local models and cloud connections. Changes apply to one slot in this app. Account defaults and companion settings stay the same.',
              )}
            </p>
          </div>
        </div>

        {apps.size === 0 ? (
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
                  <button
                    key={id}
                    type="button"
                    className={`ac-category-pill ac-host-app-pill${active ? ' is-active' : ''}`}
                    aria-pressed={active}
                    disabled={busy}
                    onClick={() => onSelectApp(id)}
                  >
                    <span>{app.name}</span>
                    {app.capabilities.size > 0 ? (
                      <span className="ac-category-count">
                        {say(`${app.capabilities.size} 项能力`, `${app.capabilities.size}`)}
                      </span>
                    ) : null}
                  </button>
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
            <button
              type="button"
              className="ac-button ac-button--danger-outline ac-button--small ac-button--pill"
              disabled={busy}
              onClick={onRequestStop}
            >
              {say('停止服务', 'Stop service')}
            </button>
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
              <button
                type="button"
                className="ac-button ac-button--danger ac-button--small ac-button--pill"
                disabled={busy}
                onClick={onConfirmStop}
              >
                {busy ? say('正在停止…', 'Stopping…') : say('确认停止服务', 'Confirm stop')}
              </button>
              <button
                type="button"
                className="ac-button ac-button--secondary ac-button--small ac-button--pill"
                disabled={busy}
                onClick={onCancelStop}
              >
                {say('取消', 'Cancel')}
              </button>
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
          <button key={id} type="button" aria-pressed={id === slotId} disabled={busy}
            className={`ac-category-pill ac-host-app-pill${id === slotId ? ' is-active' : ''}`}
            onClick={() => choose(id)}>{id}</button>
        ))}
      </div>
      <form className="ac-host-app-picker ac-host-slot-form" onSubmit={event => {
        event.preventDefault();
        let id: string;
        try { id = validateAIConfigSlotId(draft.trim()); }
        catch { setInvalid(true); return; }
        choose(id);
      }}>
        <label className="ac-field">
          <span>{zh ? '应用使用的配置槽名称' : 'Slot ID used by the app'}</span>
          <input value={draft} onChange={event => { setDraft(event.target.value); setInvalid(false); }}
            aria-invalid={invalid} spellCheck={false} autoCapitalize="none" disabled={busy} />
        </label>
        <button className="ac-button ac-button--secondary ac-button--small ac-button--pill" type="submit"
          disabled={busy || !draft.trim()}>{zh ? '打开配置槽' : 'Open slot'}</button>
      </form>
      {invalid && <p role="alert">{zh ? '请输入 1–32 位，以小写字母开头，仅含小写字母、数字、短横线或下划线。'
        : 'Use 1–32 characters starting with a lowercase letter. Only lowercase letters, digits, hyphens and underscores are allowed.'}</p>}
      {conflict && <p role="alert">{zh ? '此配置槽已在其他位置修改，本次未保存。请核对最新设置后重试。'
        : 'This slot changed elsewhere. Your changes were not saved. Review the latest settings before trying again.'}</p>}
      {failed && !slotId ? <div role="alert">{error} <button className="ac-button ac-button--small" onClick={() => void load(null)}>{zh ? '重试' : 'Retry'}</button></div>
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
  onLiveSummaryChange,
}: {
  accountId: string;
  onLiveSummaryChange?: (summary: RuntimeLiveSummary) => void;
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

  useEffect(() => {
    if (!onLiveSummaryChange) return;
    const phase = deriveLivePhase(manager.connected, manager.state);
    const connectedPeers = manager.connected && manager.access ? manager.access.connectedPeers : null;
    onLiveSummaryChange({ phase, connectedPeers });
  }, [manager.access, manager.connected, manager.state, onLiveSummaryChange]);

  useEffect(() => {
    return () => {
      onLiveSummaryChange?.({ phase: 'idle', connectedPeers: null });
    };
  }, [onLiveSummaryChange]);

  async function applyToggleSource(targetClientId: string, pause: boolean) {
    const current = manager.connection;
    if (!current || current.closed) {
      throw new Error(locale === 'zh' ? '请先连接你的主电脑。' : 'Connect to your primary PC first.');
    }
    setPendingPauseClientId(null);
    await manager.pauseSource(current, targetClientId, pause);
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
      onRequestToggleSource={(targetClientId, currentlyPaused, isCurrentManager) => {
        if (!currentlyPaused && isCurrentManager) {
          setPendingPauseClientId(targetClientId);
          return;
        }
        void manager.action(() => applyToggleSource(targetClientId, !currentlyPaused));
      }}
      onConfirmPauseSelf={(targetClientId) => void manager.action(() => applyToggleSource(targetClientId, true))}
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
