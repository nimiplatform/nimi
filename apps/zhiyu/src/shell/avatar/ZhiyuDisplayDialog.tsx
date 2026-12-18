import { Button, OverlayShell } from '@nimiplatform/kit/ui';
import { AppWindow, ChevronRight, Monitor } from 'lucide-react';
import { displayChoice, displayMaterial, receiverAccess, receiverName, receiverSource, supportsWork } from './avatar-launch';
import type { DisplayPrompt } from './avatar-launch-handoff';

export function ZhiyuDisplayDialog({ prompt, partner, onResolve }: {
  prompt: DisplayPrompt | null;
  partner: string;
  onResolve: (ref: string | null) => void;
}) {
  const selection = prompt?.selection;
  const recipient = prompt?.step === 'confirm'
    ? prompt.selection.receivers.find(item => item.receiverRef === prompt.selection.receiverRef) : undefined;
  const preferred = selection && displayChoice(selection);
  const choices = [...(selection?.receivers ?? [])]
    .sort((a, b) => Number(b.receiverRef === preferred) - Number(a.receiverRef === preferred));
  const primary = choices.filter(item => item.source !== 'local_development'
    || [selection?.currentReceiver, selection?.agentReceiver, selection?.defaultReceiver].includes(item.receiverRef));
  const development = choices.filter(item => !primary.includes(item));
  const shown = selection?.receivers.find(item => item.receiverRef === selection.currentReceiver);
  const currentStatus = selection?.state === 'idle' ? '窗口已隐藏'
    : selection?.state === 'recalling' ? '正在唤回' : '正在显示';
  const close = () => onResolve(null);
  return <OverlayShell
    open={Boolean(prompt)}
    size="sm"
    title={<span className="[overflow-wrap:anywhere]">
      {selection && recipient ? `用 ${receiverName(selection, recipient)} 显示${partner}？` : `在桌面显示${partner}`}
    </span>}
    closeLabel="取消"
    onClose={close}
    footer={recipient && <div className="flex justify-end gap-2">
      <Button tone="secondary" size="sm" onClick={close}>取消</Button>
      <Button tone="primary" size="sm" onClick={() => onResolve(recipient.receiverRef)}>确认展示</Button>
    </div>}
  >
    {selection && <div className="grid min-w-0 gap-3 text-sm leading-6 [overflow-wrap:anywhere]">
      {recipient ? <>
        <p className="text-xs text-[var(--nimi-text-secondary)]">{receiverAccess(recipient)} · 仅本次</p>
        {(selection.currentReceiver || selection.replacesOther) && <div className="grid gap-1 font-semibold">
          {selection.currentReceiver && selection.currentReceiver !== recipient.receiverRef && <p>
            原窗口{shown && `（${receiverName(selection, shown)} · ${receiverSource(shown)}）`}将停止显示这位伙伴。
          </p>}
          {selection.replacesOther && <p>新窗口中正在显示的另一位伙伴会被替换。</p>}
        </div>}
        <p>{selection.format === 'self' && displayMaterial(selection) + '。'}应用将收到伙伴名称、
          {selection.format !== 'self' && displayMaterial(selection) + '、'}动作提示和获准播放的语音。已发送的资料无法收回。</p>
        {selection.quiet && <p>这位伙伴会继续保持安静。</p>}
        <details className="text-xs text-[var(--nimi-text-secondary)]">
          <summary className="cursor-pointer">应用标识</summary>
          <p className="mt-1 break-all">{recipient.appId}</p>
        </details>
      </> : <>
        <p className="text-[var(--nimi-text-secondary)]">仅本次选择，不更改默认应用。</p>
        {primary.map(option)}
        {development.length > 0 && (primary.length === 0 ? development.map(option) : <details>
          <summary className="cursor-pointer text-xs text-[var(--nimi-text-secondary)]">开发版（{development.length}）</summary>
          <div className="mt-2 grid gap-2">{development.map(option)}</div>
        </details>)}
      </>}
    </div>}
  </OverlayShell>;

  function option(item: DisplayPrompt['selection']['receivers'][number]) {
    if (!selection) return null;
    const ref = item.receiverRef;
    const current = selection.currentReceiver === ref;
    const supported = supportsWork(selection, item);
    const status = current ? currentStatus
      : ref === selection.agentReceiver ? '为这位伙伴固定' : ref === selection.defaultReceiver ? '本机默认' : '';
    const Icon = current ? Monitor : AppWindow;
    return <button key={ref} type="button" disabled={!supported} onClick={() => onResolve(ref)}
      className="flex min-w-0 items-center gap-3 rounded-xl border border-[var(--nimi-border-subtle)] px-3 py-3 text-start transition-colors hover:enabled:bg-[var(--nimi-surface-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--nimi-action-primary-bg)] disabled:cursor-default">
      <Icon size={19} aria-hidden="true" className="shrink-0 text-[var(--nimi-text-secondary)]" />
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="flex flex-wrap items-center gap-x-2 font-semibold">
          {receiverName(selection, item)}
          {status && <span className="text-xs font-normal text-[var(--nimi-text-secondary)]">{status}</span>}
        </span>
        <span className="text-xs text-[var(--nimi-text-secondary)]">{receiverAccess(item)}</span>
      </span>
      {supported ? <span className="flex shrink-0 items-center gap-1 text-xs font-semibold text-[var(--nimi-text-primary)]">
        {current ? '唤回窗口' : selection.currentReceiver ? '切换' : '打开'}
        <ChevronRight aria-hidden="true" size={14} />
      </span> : <span className="text-xs text-[var(--nimi-text-secondary)]">不支持当前形象</span>}
    </button>;
  }
}
