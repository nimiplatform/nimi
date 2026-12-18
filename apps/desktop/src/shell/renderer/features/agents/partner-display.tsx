import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Monitor, Moon } from 'lucide-react';
import type { NimiDisplaySelection, NimiLocalAppAgentHandle } from '@nimiplatform/sdk/app';
import type { AgentCenterSession } from '@nimiplatform/kit/features/agent-center';
import { recallDesktopDisplay, requestDesktopDisplay } from '@nimiplatform/kit/features/avatar/headless';
import { Button, IconButton, InlineAlert, LoadingSkeleton, OverlayShell, Toggle, Tooltip } from '@nimiplatform/kit/ui';
import { useHomeNavigation } from '../../app-shell/providers/app-store.js';
import { useDesktopRendererSdk } from '../../renderer/binding-context.js';
import { receiverName, supportsAppearance } from './partner-display-model.js';

const P = 'runtimeConfig.partners.avatar';
const Choices = lazy(() => import('./display-choices.js').then(module => ({ default: module.DisplayChoices })));

type Partner = { handle: NimiLocalAppAgentHandle; name: string };

export function PartnerDisplay({ handle, name, session }: { handle: string; name: string; session: AgentCenterSession }) {
  const appearance = useSyncExternalStore(session.subscribe, session.getSnapshot).state.appearance;
  return <DesktopDisplay key={handle} handle={handle as NimiLocalAppAgentHandle} name={name} revision={appearance.workRevision ?? undefined} />;
}

export function DisplayShortcut({ handle, name, anchor }: Partner & { anchor: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return <>
    <Tooltip content={t(`${P}.show`)} placement="top">
      <IconButton size="sm" tone="ghost" icon={<Monitor size={17} />} aria-label={t(`${P}.show`)} onClick={() => setOpen(true)} />
    </Tooltip>
    {open && <DesktopDisplay handle={handle} name={name} anchor={anchor} onClose={() => setOpen(false)} />}
  </>;
}

function DesktopDisplay({ handle, name, revision, anchor, onClose }: Partner & {
  revision?: string;
  anchor?: string;
  onClose?: () => void;
}) {
  const { t } = useTranslation();
  const navigation = useHomeNavigation();
  const sdk = useDesktopRendererSdk();
  const [pending, setPending] = useState<'saving' | 'opening' | null>(null);
  const [opening, setOpening] = useState('');
  const [awaiting, setAwaiting] = useState('');
  const [issue, setIssue] = useState('');
  const [prompt, setPrompt] = useState<NimiDisplaySelection>();
  const confirmation = useRef<((accepted: boolean) => void) | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      confirmation.current?.(false);
      confirmation.current = null;
    };
  }, []);
  const client = () => sdk.appProduct().embodiment;
  const query = useQuery({
    queryKey: ['partner-display', handle, revision, anchor],
    queryFn: () => client().request({ action: 'list', agentHandle: handle, conversationAnchorId: anchor }),
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: 'always',
    refetchInterval: q => q.state.data?.state === 'recalling' ? 500
      : q.state.data?.state === 'visible-awaiting-release' ? 2000
      : q.state.data?.currentReceiver ? 5000 : false,
    refetchIntervalInBackground: false,
  });
  const data = query.data;
  useEffect(() => {
    if (awaiting && data?.currentReceiver === awaiting && data.state === 'visible' && !query.isError) onClose?.();
  }, [awaiting, data, onClose, query.isError]);
  const busy = pending !== null;
  const refresh = () => { setIssue(''); void query.refetch(); };
  const update = async (action: 'default' | 'override' | 'quiet', value: string | boolean) => {
    setPending('saving');
    setIssue('');
    try {
      await client().request({ action, agentHandle: handle, ...(typeof value === 'boolean' ? { quiet: value } : { receiverRef: value }) });
      if (mounted.current) await query.refetch();
    } catch { if (mounted.current) setIssue(t(`${P}.saveFailed`)); }
    finally { if (mounted.current) setPending(null); }
  };
  const finish = (accepted: boolean) => {
    confirmation.current?.(accepted);
    confirmation.current = null;
    setPrompt(undefined);
  };
  const close = () => {
    finish(false);
    onClose?.();
  };
  async function show(ref: string) {
    const current = ref === data?.currentReceiver;
    setAwaiting('');
    setOpening(data?.receivers.find(item => item.receiverRef === ref)?.displayName ?? '');
    setPending('opening');
    setIssue('');
    try {
      const target = { agentHandle: handle, conversationAnchorId: anchor, receiverRef: ref };
      const result = current ? await recallDesktopDisplay(client(), target)
        : await requestDesktopDisplay(client(), target, selection => {
          const receiver = selection.receivers.find(item => item.receiverRef === ref);
          if (!mounted.current || selection.receiverRef !== ref || !receiver || !supportsAppearance(selection, receiver)) return Promise.resolve(false);
          setPrompt(selection);
          return new Promise(resolve => { confirmation.current = resolve; });
        });
      if (!mounted.current) return;
      if (result.state === 'visible' || result.state === 'visible-awaiting-release') {
        if ((current ? result.currentReceiver : result.receiverRef) !== ref) setIssue(t(`${P}.gone`));
        else if (result.state === 'visible') close();
        else if (onClose) setAwaiting(ref);
      } else if (result.state !== 'cancelled') {
        const key = result.state === 'invalid-work' ? 'broken'
          : result.state === 'released' || (current && result.state === 'unavailable') ? 'gone'
          : ['unsupported', 'unavailable', 'timeout'].includes(result.state) ? result.state : 'failed';
        setIssue(t(`${P}.${key}`));
      }
    } catch { if (mounted.current) setIssue(t(`${P}.failed`)); }
    finally {
      if (mounted.current) { setPending(null); setOpening(''); void query.refetch(); }
    }
  }
  const recipient = prompt?.receivers.find(item => item.receiverRef === prompt.receiverRef);
  const installed = Boolean(data?.receivers.length);
  const apps = <Button size="sm" tone="secondary" onClick={() => { close(); void navigation.push({ id: 'apps' }); }}>{t(`${P}.apps`)}</Button>;
  const retry = <Button size="sm" tone="secondary" disabled={query.isFetching} onClick={refresh}>{t('Common.retry')}</Button>;
  const warning = issue && <InlineAlert tone="warning">{issue}</InlineAlert>;
  const empty = query.isPending ? <LoadingSkeleton lines={1} /> : query.isError || !data
    ? <InlineAlert tone="warning" action={retry}>{t(`${P}.listFailed`)}</InlineAlert>
    : !installed && <InlineAlert tone="info" action={apps}>{t(`${P}.empty`)}</InlineAlert>;
  const choices = <>
    {empty}
    {warning}
    {data && !query.isError && <>
      {(installed || data.agentReceiver || data.defaultReceiver) && <Suspense fallback={<LoadingSkeleton lines={2} />}>
        <Choices key={data.currentReceiver} data={data} name={name} busy={pending} quick={Boolean(onClose)} onChoose={ref => void show(ref)} onSave={update} onRefresh={refresh} />
      </Suspense>}
      {data.state === 'visible-awaiting-release' && <InlineAlert tone="info">{t(`${P}.awaitingRelease`)}</InlineAlert>}
    </>}
  </>;
  return <>
    {!onClose && <section aria-label={t(`${P}.title`)} className="grid min-w-0 gap-3 border-t border-[var(--nimi-border-subtle)] pt-3 text-sm">
      {choices}
      {data && !query.isError && <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-2">
          <Moon size={16} aria-hidden="true" className="shrink-0 text-[var(--nimi-text-secondary)]" />
          <div>{t(`${P}.quiet`)}<p className="mt-0.5 text-xs text-[var(--nimi-text-secondary)]">{t(`${P}.quietHint`)}</p></div>
        </div>
        <Toggle ariaLabel={t(`${P}.quiet`)} checked={data.quiet} disabled={busy} onValueChange={value => void update('quiet', value)} />
      </div>}
    </section>}
    <OverlayShell size="sm" open={Boolean(onClose || prompt)}
      title={<span className="[overflow-wrap:anywhere]">{prompt && recipient
        ? t(`${P}.confirmation`, { receiver: receiverName(prompt, recipient), partner: name })
        : t(`${P}.pickTitle`, { partner: name })}</span>}
      onClose={close} closeLabel={t(`${P}.cancel`)}
      footer={prompt ? <div className="flex w-full justify-end gap-2">
        <Button size="sm" tone="secondary" onClick={() => finish(false)}>{t(onClose ? `${P}.otherApp` : `${P}.cancel`)}</Button>
        <Button size="sm" tone="primary" onClick={() => finish(true)}>{t(`${P}.confirm`)}</Button>
      </div> : undefined}>
      {prompt && recipient ? <div className="grid min-w-0 gap-2 text-sm leading-6 [overflow-wrap:anywhere]">
        <p className="text-xs text-[var(--nimi-text-secondary)]">{t(`${P}.${recipient.source}`)} · {t(recipient.interactive ? `${P}.interactive` : `${P}.passive`)}</p>
        {prompt.currentReceiver && prompt.currentReceiver !== prompt.receiverRef && <strong>{t(`${P}.switchReceiver`, { partner: name })}</strong>}
        {prompt.replacesOther && <strong>{t(`${P}.conflict`)}</strong>}
        <p>{t(prompt.format === 'self' ? `${P}.shareSelf` : `${P}.shareFile`, {
          partner: name, receiver: recipient.displayName, format: [prompt.format.toUpperCase(), prompt.hasMotion && 'VRMA'].filter(Boolean).join(' + '),
        })}</p>
        <p>{t(`${P}.shareInfo`)}</p>
        {prompt.quiet && <p>{t(`${P}.quietOn`)}</p>}
        <details className="text-xs text-[var(--nimi-text-secondary)]">
          <summary className="cursor-pointer">{t(`${P}.identity`)}</summary>
          <p className="mt-1 break-all">{recipient.appId}</p>
        </details>
      </div> : onClose && (pending === 'opening' ? <p role="status" className="pb-4 [overflow-wrap:anywhere]">
        {t(`${P}.busyLaunching`, { app: opening })}
      </p> : <div className="grid min-w-0 gap-3">{choices}</div>)}
    </OverlayShell>
  </>;
}
