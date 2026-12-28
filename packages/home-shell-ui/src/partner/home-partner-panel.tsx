import { lazy, Suspense, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { X } from 'lucide-react';
import { Button } from '@nimiplatform/kit/ui';
import type { NimiAppRuntimeClient } from '@nimiplatform/kit/core/sdk-contract';
import { HomeInboxTranscript } from './home-inbox-transcript.js';
import { HomeOmniComposer } from './home-omni-composer.js';
import type { PendingSend } from './partner-conversation.js';
import { useHomeInbox } from './use-home-inbox.js';
import { useHomePartners, type HomePartner, type HomePartnerClient, type HomePartnerState, type PersonalClient } from './use-home-partners.js';
import { useWorkDetail, type HomeWorkOverview } from './use-home-work.js';
import { useWorkDelivery } from './use-work-delivery.js';
import { emptyDraft, homePartnerDraftKey, type HomeChatRequest, type HomeDesktopActions, type HomeDraftMemory, type HomeWorkRequest,
  type OmniDraft, type PendingDelivery, type WorkSource } from './omni-draft.js';

const Conversation = lazy(() => import('./partner-conversation.js'));
const TaskDetails = lazy(() => import('./work-delivery.js').then(module => ({ default: module.TaskDetails })));
const WorkConfirmation = lazy(() => import('./work-delivery.js').then(module => ({ default: module.WorkConfirmation })));

// A retained draft can outlive its connection and its mounted view. A picker
// change keeps the draft object but changes the recipient of a submission.
const unconfirmed = new WeakMap<OmniDraft, { agentBinding: string; requestId: string }>();

function requestFor(draft: OmniDraft, agentBinding: string) {
  const pending = unconfirmed.get(draft);
  if (pending?.agentBinding === agentBinding) return pending.requestId;
  const requestId = crypto.randomUUID();
  unconfirmed.set(draft, { agentBinding, requestId });
  return requestId;
}

type Props = {
  client: NimiAppRuntimeClient | HomePartnerClient | null;
  scopeKey: string;
  connectionKey?: string;
  visible?: boolean;
  locale: 'zh' | 'en';
  connecting: boolean;
  onConnect(): void;
  desktop?: HomeDesktopActions;
  work?: HomeWorkOverview | null;
  workRequest?: HomeWorkRequest | null;
  chatRequest?: HomeChatRequest | null;
  onRequestHandled?(): void;
  memory?: { current: HomeDraftMemory | null };
};

function ExecutionNotice({ personal, zh }: { personal: PersonalClient; zh: boolean }) {
  const [route, setRoute] = useState<Awaited<ReturnType<PersonalClient['readiness']>>[number]>();
  useEffect(() => {
    let current: AbortController;
    const refresh = async () => {
      current?.abort();
      const request = new AbortController();
      current = request;
      setRoute(undefined);
      const items = await personal.readiness({ signal: request.signal }).catch(() => []);
      if (!request.signal.aborted) setRoute(items.find(item => item.capabilityContract === 'text.generate'));
    };
    void refresh();
    window.addEventListener('focus', refresh);
    return () => {
      current.abort();
      window.removeEventListener('focus', refresh);
    };
  }, [personal]);
  return <p className="mt-2 text-center text-xs text-[var(--nimi-text-secondary)]">
    {route?.route === 'cloud' || route?.route === 'external'
      ? zh ? '消息可能发往主电脑配置的外部服务，并产生费用。' : 'Messages may go to an external service configured on your PC. Charges may apply.'
      : route?.state === 'missing' || route?.state === 'blocked' || route?.state === 'unavailable'
        ? zh ? '请在主电脑检查伙伴的文字模型。' : 'Check your partner’s text model on your primary PC.'
        : route?.route === 'local' ? zh ? '文字模型配置在主电脑上运行。' : 'The text model is configured to run on your PC.'
          : zh ? '主电脑的模型设置可能使用收费的外部服务。' : 'Your PC’s model settings may use a paid external service.'}
  </p>;
}

export function HomePartnerPanel(props: Props) {
  return <PartnerWorkspace key={props.scopeKey} {...props} />;
}

function PartnerWorkspace(props: Props) {
  const { client, scopeKey, visible, memory } = props;
  const [draft, setDraft] = useState(memory?.current?.draft ?? emptyDraft);
  const [previous, setPrevious] = useState(memory?.current?.previous);
  const [pending, setPending] = useState(memory?.current?.pending);
  const [chatDrafts, setChatDrafts] = useState<Record<string, string>>({});
  const draftActive = Boolean(draft.text || draft.target || draft.files.length || draft.workspace || draft.mode !== 'ask');
  const state = useHomePartners({ client, scopeKey, visible, draftActive, initialDraftTarget: memory?.current?.partner });
  useLayoutEffect(() => {
    if (!memory) return;
    memory.current = { draft, previous, pending, partner: draftActive ? state.draftTarget : undefined };
  }, [memory, draft, previous, draftActive, pending, state.draftTarget]);
  return <PartnerView key={props.connectionKey} {...props} state={state} draft={draft} setDraft={setDraft}
    previous={previous} setPrevious={setPrevious}
    pending={pending} setPending={setPending} chatDrafts={chatDrafts} setChatDrafts={setChatDrafts} />;
}

function PartnerView({ client, scopeKey, locale, visible = true, connecting, onConnect, state, draft, setDraft, chatDrafts, setChatDrafts,
  work, pending, setPending, desktop, workRequest, chatRequest, onRequestHandled, previous, setPrevious }: Props & {
  state: HomePartnerState;
  draft: OmniDraft;
  setDraft: Dispatch<SetStateAction<OmniDraft>>;
  previous?: HomeDraftMemory['previous'];
  setPrevious(value?: HomeDraftMemory['previous']): void;
  pending?: PendingDelivery;
  setPending(value?: PendingDelivery): void;
  chatDrafts: Record<string, string>;
  setChatDrafts: Dispatch<SetStateAction<Record<string, string>>>;
}) {
  const zh = locale === 'zh';
  const [busy, setBusy] = useState(false);
  const [picker, setPicker] = useState(false);
  const [error, setError] = useState('');
  const [chat, setChat] = useState<HomePartner>();
  // The authorized view outlives a trip back to questions, but not a grant change.
  const [chatSubmissions] = useState(() => new Map<string, PendingSend>());
  const personal = client?.personal ?? null;
  const { target, text, mode } = draft;
  const { task, refresh } = useWorkDetail(personal, target?.kind === 'work' ? target.workSessionRef : undefined, work ?? null, visible);
  const binding = target?.kind === 'work' ? task?.agentBinding : target && 'agentBinding' in target ? target.agentBinding : null;
  const partner = target ? state.partners.find(p => p.agentBinding === binding && p.agentHandle) ?? null : state.target;
  const { answer, ask, stop, dismiss } = useHomeInbox({ personal, scopeKey, partners: state.partners, target: state.target, visible });
  const active = useRef(client);
  useEffect(() => {
    active.current = client;
    setBusy(false);
    return () => { active.current = null; };
  }, [client]);

  function bindChatDraft(key: string, binding: string) {
    if (key === binding) return;
    setChatDrafts(prev => {
      const { [key]: value, ...other } = prev;
      return value && !prev[binding] ? { ...other, [binding]: value } : prev;
    });
  }
  const resolve: HomePartnerState['resolve'] = async (choice = partner) => {
    const current = await state.resolve(choice);
    if (choice && choice.agentBinding === null && active.current === client) {
      bindChatDraft(homePartnerDraftKey(choice), current.agentBinding);
      desktop?.established();
    }
    return current;
  };
  const delivery = useWorkDelivery({ personal, state, draft, setDraft, partner, resolve, pending, setPending,
    busy, setBusy, connecting, task, refresh, error: setError, zh, dismiss, openWorkbench: desktop?.openReceiver });
  const waiting = answer?.status === 'streaming';
  const checkingWork = mode === 'work' && target?.kind !== 'app' && Boolean(personal && pending && delivery.checking);
  const disabled = busy || connecting || state.status === 'loading' || Boolean(client && !personal) || checkingWork;
  const choose = () => { setError(''); setPicker(true); };
  const noPartner = zh ? '原伙伴暂不可用，请检查伙伴状态。' : 'Check the original partner’s availability.';

  function update(value: OmniDraft) {
    delivery.cancel();
    setError('');
    setDraft(value);
  }
  function openWork(source: WorkSource | { kind: 'work'; workSessionRef: string }) {
    if (draft.text || draft.files.length || draft.workspace || draft.target && 'text' in draft.target) {
      setPrevious({ draft, partner: state.draftTarget });
    }
    setChat(undefined);
    update({ ...emptyDraft, mode: 'work', target: source });
  }
  useEffect(() => {
    if (!visible || !workRequest) return;
    openWork('workSessionRef' in workRequest ? { kind: 'work', ...workRequest } : { kind: 'excerpt', ...workRequest });
    onRequestHandled?.();
  }, [visible, workRequest]);

  // A message can arrive for a partner just established on the other device.
  // Read the current inventory once on a miss, without reopening on each refresh.
  const findChatPartner = useEffectEvent(async (binding: string) => {
    const matches = (partner: HomePartner) => partner.agentBinding === binding && partner.agentHandle;
    return state.partners.find(matches) ?? (await state.refresh())?.find(matches);
  });
  useEffect(() => {
    if (!visible || !client || !chatRequest || state.status !== 'ready') return;
    let cancelled = false;
    const source = chatRequest;
    const open = async () => {
      if (typeof source === 'string') return findChatPartner(source);
      const page = await client.agents.listCharacters({ sourceRef: source.sourceRef });
      const match = page.items[0];
      if (cancelled || !match) return;
      if (!match.existingPartner) return match.connectable ? source : undefined;
      return findChatPartner(match.existingPartner.agentBinding);
    };
    void open().catch(() => undefined).then(current => {
      if (cancelled) return;
      if (current) { setChat(current); setError(''); delivery.cancel(); }
      else setError(noPartner);
      onRequestHandled?.();
    });
    return () => { cancelled = true; };
  }, [client, chatRequest, state.status, visible]);

  function openChat() {
    if (!client) { onConnect(); return; }
    if (!partner || state.status !== 'ready') { choose(); return; }
    if (desktop) {
      setBusy(true);
      void resolve().then(async current => {
        if (active.current === client) await desktop.openChat(current, text.trim());
      }).catch(() => { if (active.current === client) setError(noPartner); })
        .finally(() => { if (active.current === client) setBusy(false); });
      return;
    }
    const key = homePartnerDraftKey(partner);
    if (text && !chatDrafts[key] && !chatSubmissions.has(key)) {
      setChatDrafts({ ...chatDrafts, [key]: text });
      setDraft(emptyDraft);
    }
    setChat(partner);
    setError('');
  }

  async function submit() {
    if (disabled) return;
    const value = text.trim();
    if (target?.kind === 'human') {
      desktop?.openHumanDraft(target.human.contactId, value);
      setDraft(emptyDraft);
      return;
    }
    if (!client) { onConnect(); return; }
    if (target?.kind !== 'app' && !partner) {
      if (target) setError(noPartner);
      else choose();
      return;
    }
    if (mode === 'companion') { openChat(); return; }
    if (mode === 'work' && target?.kind !== 'app') {
      if (!value && !draft.files.length && target?.kind !== 'split' && target?.kind !== 'excerpt') return;
      await delivery.prepare();
      return;
    }
    if (!value || waiting && !target) return;
    setBusy(true);
    setError('');
    try {
      if (target?.kind === 'app' && desktop) {
        await desktop.appendAppWork(target.task, value, requestFor(draft, target.task.agentBinding));
      } else {
        const current = await resolve();
        if (active.current !== client) return;
        const requestId = requestFor(draft, current.agentBinding);
        await ask({ agentBinding: current.agentBinding, agentHandle: current.agentHandle, text: value, requestId });
      }
      if (active.current !== client) return;
      unconfirmed.delete(draft);
      setDraft(current => current === draft ? emptyDraft : current);
    } catch (cause) {
      if (active.current !== client) return;
      if (target?.kind === 'app') {
        const unknown = (cause as { isOutcomeUncertain?: boolean }).isOutcomeUncertain;
        if (!unknown) unconfirmed.delete(draft);
        setError(unknown
          ? zh ? '未能确认收件。再次发送相同草稿会继续原申请。' : 'Receipt unknown. Resending the same draft continues the original request.'
          : zh ? '无法追加要求，请检查原应用和工作。' : 'Check the original app and task before continuing.');
        return;
      }
      const unavailable = (cause as { reasonCode?: string }).reasonCode === 'HOME_CHARACTER_UNAVAILABLE';
      setError(unavailable
        ? zh ? '暂时无法建立 nimi，请选择其他伙伴。' : 'nimi is unavailable. Choose another partner.'
        : zh ? '未能确认发送，请检查伙伴和主电脑上的模型设置。' : 'Could not confirm sending. Check the partner and your PC’s model settings.');
    } finally {
      if (active.current === client) setBusy(false);
    }
  }

  const chatKey = chat && homePartnerDraftKey(chat);
  const title = target?.kind === 'human' ? '@' + target.human.displayName
    : target?.kind === 'app' ? '#' + target.task.title
    : target?.kind === 'work' ? task?.title ?? (zh ? '原工作' : 'Original task')
    : target?.kind === 'split' ? zh ? '拆为新工作' : 'Separate task'
    : target?.kind === 'inbox' ? zh ? '带入最近问答' : 'Recent questions and answers'
    : zh ? '所选对话片段' : 'Selected messages';
  const canHandOff = answer && answer.lastSeq !== null && !waiting && !target && !busy;
  const loading = <p role="status">{zh ? '正在打开…' : 'Opening…'}</p>;
  return <section data-testid="home-omni-composer" className="w-full min-w-0 text-left text-[var(--nimi-text-primary)]" aria-label={zh ? '个人伙伴' : 'My partners'}>
    {chat && chatKey ? <Suspense fallback={loading}>
      <Conversation client={client && 'conversation' in client ? client : null} partner={chat} partners={state} locale={locale} visible={visible}
        draft={chatDrafts[chatKey] ?? ''} onDraft={value => setChatDrafts(prev => ({ ...prev, [chatKey]: value }))}
        onEstablished={partner => { bindChatDraft(chatKey, partner.agentBinding); setChat(partner); }}
        submissions={chatSubmissions}
        back={binding => {
          if (binding) bindChatDraft(chatKey, binding);
          setChat(undefined);
        }}
        onCreateWork={(partner, text) => openWork({ kind: 'excerpt', agentBinding: partner.agentBinding, text })} />
    </Suspense> : <>
      {chatRequest && !personal && <p className="mb-2 text-sm">{zh ? '连接主电脑后打开对话' : 'Connect to open chat'}
        {typeof chatRequest !== 'string' && ' · ' + chatRequest.displayName}</p>}
      {delivery.review ? <Suspense fallback={loading}>
        <WorkConfirmation review={delivery.review} draft={draft} task={task} partnerName={partner?.displayName ?? ''} zh={zh}
          native={!!desktop} busy={busy} cancel={delivery.cancel} confirm={() => void delivery.confirm()} select={delivery.chooseCandidate} />
      </Suspense> : <>
        <HomeOmniComposer locale={locale} personal={personal} state={state} desktop={desktop} visible={visible} draft={draft}
          update={update} disabled={disabled} busy={busy || connecting} waiting={waiting} targetLabel={title}
          partnerName={partner?.displayName} picker={picker} setPicker={setPicker} connect={onConnect} submit={() => void submit()}
          openChat={openChat} error={setError} stop={() => {
            void stop().catch(() => setError(zh ? '未能停止这一轮回答。' : 'Could not stop this answer.'));
          }} />
        {previous && <Button size="sm" tone="ghost" onClick={() => {
          state.restoreDraftTarget(previous.partner);
          update(previous.draft);
          setPrevious(undefined);
        }}>
          {zh ? '回到原草稿' : 'Return to previous draft'}
        </Button>}
      </>}
      {pending && !busy && <div role="status" className="mt-2 flex flex-wrap items-center gap-2 text-sm">
        {delivery.checking ? zh ? '正在核对受理记录…' : 'Checking receipt…'
          : zh ? '上次交办结果不明。重新交办可能重复执行。' : 'Last task unconfirmed. A new submission could run twice.'}
        {!delivery.checking && pending.draft === draft && pending.agentBinding === partner?.agentBinding && personal && !delivery.review &&
          <Button size="sm" disabled={disabled} onClick={() => void delivery.confirm(pending)}>{zh ? '继续同一申请' : 'Retry same request'}</Button>}
      </div>}
      {error && <p role="alert" className="mt-2 text-sm" data-testid="home-omni-error">{error}</p>}
      {personal && work?.retry && <Button type="button" size="sm" tone="ghost" onClick={work.retry}>
        {zh ? '工作状态已中断，重新加载' : 'Task updates stopped. Reload'}
      </Button>}
      {target?.kind === 'work' && personal && !delivery.review && !work?.retry && (task === undefined ? loading : task ? <Suspense fallback={loading}>
        <TaskDetails key={task.workSessionRef} task={task} personal={personal} zh={zh} partnerName={partner?.displayName}
          desktop={desktop} split={openWork} refresh={refresh} />
      </Suspense> : <Button size="sm" tone="ghost" onClick={refresh}>{zh ? '未能读取工作，重新加载' : 'Task unavailable. Reload'}</Button>)}
      {answer && !target && !delivery.review && <div className="mt-3 rounded-2xl border border-[var(--nimi-border-subtle)] p-4 text-sm" data-testid="home-omni-light-qa-card">
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <strong className="flex-1">{state.partners.find(item => item.agentBinding === answer.agentBinding)?.displayName ?? (zh ? '回答' : 'Answer')}</strong>
          {canHandOff && <>
            <Button tone="ghost" size="sm" onClick={() => {
              const turns = [...answer.previous, answer].slice(-6);
              const context = turns.flatMap(a => [a.question, a.status === 'completed' ? a.text : '']).filter(Boolean).join('\n');
              update({ ...draft, mode: 'work', target: { kind: 'inbox', agentBinding: answer.agentBinding, text: context, turnRefs: turns.map(t => t.turnRef),
                workSessionRef: answer.workSessionRef, maxSeq: answer.lastSeq! } });
            }}>{zh ? '带上问答办事' : 'Use in task'}</Button>
            <Button tone="ghost" size="sm" data-testid="home-omni-light-qa-split" onClick={() => openWork({
              kind: 'split', workSessionRef: answer.workSessionRef, agentBinding: answer.agentBinding,
              eventSeq: answer.lastSeq!, text: answer.question,
            })}>{zh ? '单独交办这条问题' : 'Split question'}</Button>
          </>}
          {!waiting && <button type="button" aria-label={zh ? '收起回答' : 'Dismiss answer'} onClick={dismiss}><X size={16} /></button>}
        </div>
        <HomeInboxTranscript answer={answer} stopped={zh ? '已停止回复' : 'Reply stopped'} />
        <span role="status" className="text-xs text-[var(--nimi-text-secondary)]" data-testid={answer.status === 'failed' ? 'home-omni-light-qa-error' : undefined}>
          {waiting ? zh ? '正在回答…' : 'Answering…' : answer.status === 'failed'
            ? answer.reasonCode === 'AI_CONFIG_NOT_FOUND'
              ? zh ? '尚未为这位伙伴配置可用模型，请在主电脑检查模型设置。' : 'No model is configured for this partner. Check the model settings on your PC.'
              : zh ? '回答中断，请检查连接或主电脑的模型设置。' : 'Answer interrupted. Check your connection and PC model settings.'
            : null}
        </span>
      </div>}
    </>}
    {desktop ? desktop.modelControl : visible && personal && <ExecutionNotice personal={personal} zh={zh} />}
  </section>;
}
