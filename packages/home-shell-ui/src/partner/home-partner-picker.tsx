import { useEffect, useState } from 'react';
import { Bot, Check, ChevronDown, Compass, Pin, PinOff, Search } from 'lucide-react';
import { Button, Popover, PopoverContent, PopoverTrigger, ScrollArea } from '@nimiplatform/kit/ui';
import type { HomePartner, HomePartnerState } from './use-home-partners.js';

const statusText = {
  zh: { initializing: '正在建立', active: '可用', suspended: '已暂停', terminating: '正在移除', terminated: '已移除' },
  en: { initializing: 'Setting up', active: 'Available', suspended: 'Paused', terminating: 'Removing', terminated: 'Removed' },
};
const row = 'flex w-full min-w-0 items-center gap-2 rounded-xl px-2.5 py-2 text-left hover:bg-[var(--nimi-action-ghost-hover)] disabled:cursor-default';
const muted = 'text-xs text-[var(--nimi-text-secondary)]';

function Portrait({ name, url }: { name: string; url: string | null }) {
  return url ? <img src={url} alt="" referrerPolicy="no-referrer" className="size-6 shrink-0 rounded-full object-cover" />
    : <span aria-hidden="true" className="grid size-6 shrink-0 place-items-center rounded-full bg-[var(--nimi-surface-panel)]">{name[0]}</span>;
}

export function HomePartnerPicker({ state, locale, onSelect, onManage, open, onOpenChange }: {
  state: HomePartnerState;
  locale: 'zh' | 'en';
  onSelect(partner: HomePartner): void;
  onManage?: () => void;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const zh = locale === 'zh';
  const [expanded, setExpanded] = useState(false);
  const [browse, setBrowse] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const { target, partners, pinnedAgentBinding, status, preparation } = state;
  const label = status === 'loading' ? (zh ? '读取伙伴…' : 'Loading partners…')
    : status === 'error' ? (zh ? '伙伴读取失败' : 'Partners unavailable')
    : target ? '~' + target.displayName
    : preparation === 'preparing' ? (zh ? '正在准备 Nimi…' : 'Preparing Nimi…')
    : preparation === 'unavailable' ? (zh ? 'Nimi 暂不可用' : 'Nimi unavailable')
    : (zh ? '选择伙伴' : 'Choose a partner');
  const update = (next: boolean) => {
    setExpanded(next);
    onOpenChange?.(next);
    setBrowse(false);
    setFailed(false);
    if (next) void state.refresh();
  };
  const select = (partner: HomePartner) => {
    onSelect(partner);
    update(false);
  };
  const pin = async (partner: HomePartner | null) => {
    setSaving(true);
    setFailed(false);
    try { await state.pin(partner); } catch { setFailed(true); } finally { setSaving(false); }
  };
  return (
    <Popover open={open ?? expanded} onOpenChange={update}>
      <PopoverTrigger asChild>
        <button type="button" disabled={status === 'offline'} data-testid="home-omni-default-partner-picker"
          aria-label={(zh ? '选择伙伴，当前' : 'Choose partner, current ') + label}
          className="inline-flex h-8 max-w-48 items-center gap-1.5 rounded-full border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] px-2 text-xs font-medium hover:bg-[var(--nimi-action-ghost-hover)]">
          {target?.avatarUrl ? <Portrait name={target.displayName} url={target.avatarUrl} /> : <Bot size={16} aria-hidden="true" />}
          <span className="truncate">{label}</span>
          {target?.agentBinding && target.agentBinding === pinnedAgentBinding && <Pin size={12} aria-hidden="true" />}
          {status !== 'offline' && <ChevronDown size={13} aria-hidden="true" />}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" sideOffset={8} onCloseAutoFocus={event => event.preventDefault()}
        className="w-80 max-w-[calc(100vw-2rem)] rounded-2xl p-2 text-sm">
        {browse ? <CharacterChoices state={state} zh={zh} choose={select} back={() => setBrowse(false)} /> : (
          <>
            <div className="flex items-center justify-between px-2.5 py-1">
              <strong>{zh ? '我的伙伴' : 'My partners'}</strong>
              {onManage && <Button type="button" tone="ghost" size="sm" onClick={() => { update(false); onManage(); }}>
                {zh ? '管理伙伴' : 'Manage partners'}
              </Button>}
            </div>
            {status === 'error' ? <Button type="button" size="sm" tone="ghost" onClick={() => void state.refresh()}>
              {zh ? '未能读取全部伙伴，重试' : 'Could not load all partners. Retry'}
            </Button> : status !== 'ready' ? <p className={muted}>{label}</p> : (
              <>
                {!partners.length && <p className={'px-2.5 py-2 ' + muted}>{preparation === 'preparing'
                  ? zh ? '你可以先输入问题，或选择其他角色。' : 'Start typing or choose a different character.'
                  : preparation === 'unavailable'
                    ? zh ? '主电脑暂时无法建立 Nimi。你可以选择其他角色。' : 'Your PC couldn’t set up Nimi. You can choose another character.'
                    : zh ? '还没有建立伙伴。' : 'No partners yet.'}</p>}
                <ScrollArea className="max-h-64">
                  {partners.map(partner => {
                    const pinned = partner.agentBinding === pinnedAgentBinding;
                    const selected = partner.agentBinding === target?.agentBinding;
                    const pinLabel = (pinned ? (zh ? '取消固定 ' : 'Unpin ') : (zh ? '固定为新输入的伙伴 ' : 'Pin for new messages ')) + partner.displayName;
                    return <div className="flex items-center gap-1" key={partner.agentBinding}>
                      <button type="button" className={row} disabled={!partner.agentHandle} aria-pressed={selected} onClick={() => select(partner)}>
                        <Portrait name={partner.displayName} url={partner.avatarUrl} />
                        <span className="min-w-0 flex-1 truncate">{partner.displayName}</span>
                        {!partner.agentHandle && <span className={muted}>{statusText[locale][partner.lifecycleStatus]}</span>}
                        {selected && <Check size={14} aria-hidden="true" />}
                      </button>
                      <button type="button" className="grid size-9 shrink-0 place-items-center rounded-lg hover:bg-[var(--nimi-surface-panel)]"
                        aria-label={pinLabel} title={pinLabel} disabled={saving || (!partner.agentHandle && !pinned)}
                        onClick={() => void pin(pinned ? null : partner)}>
                        {pinned ? <PinOff size={15} /> : <Pin size={15} />}
                      </button>
                    </div>;
                  })}
                </ScrollArea>
                {partners.length > 0 && <p className={'px-2.5 py-1 ' + muted}>{zh ? '固定后，两端的新输入都使用该伙伴。' : 'Pin a partner for new messages on both devices.'}</p>}
                {failed && <p role="alert" className="px-2.5">{zh ? '未能更新固定伙伴，请重试。' : 'Could not update the pin. Try again.'}</p>}
                <button type="button" className={row} onClick={() => setBrowse(true)}><Compass size={16} />{zh ? '选择新角色' : 'Choose a new character'}</button>
              </>
            )}
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}

function CharacterChoices({ state, zh, choose, back }: {
  state: HomePartnerState; zh: boolean; choose: (partner: HomePartner) => void; back: () => void;
}) {
  const [query, setQuery] = useState('');
  const [page, setPage] = useState<Awaited<ReturnType<HomePartnerState['characters']>>>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => { void search(); }, []);
  async function search(cursor?: string) {
    setBusy(true);
    setFailed(false);
    try {
      const next = await state.characters(query.trim(), cursor);
      setPage(cursor && page ? { ...next, items: [...page.items, ...next.items] } : next);
    } catch { setFailed(true); } finally { setBusy(false); }
  }
  return <>
    <Button type="button" size="sm" tone="ghost" onClick={back}>{zh ? '返回我的伙伴' : 'Back to my partners'}</Button>
    <div className="my-2 flex gap-1">
      <input type="search" autoFocus value={query} maxLength={256} disabled={busy}
        className="min-w-0 flex-1 rounded-lg bg-[var(--nimi-surface-panel)] px-2 text-sm"
        placeholder={zh ? '搜索角色，留空浏览' : 'Search or browse all'}
        aria-label={zh ? '搜索角色' : 'Search characters'}
        onChange={e => { setQuery(e.target.value); setPage(undefined); }}
        onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); void search(); } }} />
      <Button type="button" size="sm" tone="ghost" disabled={busy} aria-label={zh ? '搜索' : 'Search'} onClick={() => void search()}><Search size={16} /></Button>
    </div>
    <ScrollArea className="max-h-56">
      {page?.items.map(item => <button type="button" key={item.sourceRef.worldId + '/' + item.sourceRef.id}
        className={row} disabled={!item.existingPartner && !item.connectable}
        onClick={() => choose(item.existingPartner ? { ...item.existingPartner, lifecycleStatus: 'active' }
          : { ...item, agentBinding: null, agentHandle: null, lifecycleStatus: 'available' })}>
        <Portrait name={item.displayName} url={item.avatarUrl} />
        <span className="min-w-0"><span className="block truncate">{item.displayName}</span><span className={muted}>{item.worldName}</span></span>
      </button>)}
      {page?.nextCursor && <Button type="button" tone="ghost" size="sm" disabled={busy} onClick={() => void search(page.nextCursor)}>{zh ? '更多' : 'More'}</Button>}
    </ScrollArea>
    <p className={'px-2.5 py-1 ' + muted} role="status">{failed ? (zh ? '未能读取角色，请重试。' : 'Could not load characters. Try again.')
      : busy ? (zh ? '正在读取…' : 'Loading…') : page && !page.items.length ? (zh ? '没有找到角色。' : 'No matches.')
      : (zh ? '选好角色后，发送第一条消息时建立伙伴。' : 'Your first message will connect the character as a partner.')}</p>
  </>;
}
