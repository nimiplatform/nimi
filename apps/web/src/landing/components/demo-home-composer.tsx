import { useRef, useState, type Ref } from 'react';
import { ArrowUp, Check, ChevronDown, History, Plus } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@nimiplatform/kit/ui';
import type { HeroDemo, HeroDemoAgent } from '../content/landing-content.js';
import { DEFAULT_STORY_AGENT, storyAgent } from '../content/story-model.js';
import { demoText } from './demo-home-ui.js';
import { useHeroDemoSession } from './hero-demo-context.js';

type Shortcut = '@' | '~' | '#';

export function DemoHomeComposer({ demo, partnerId, openChatRef, onOpenChat, onAllPartners }: {
  demo: HeroDemo;
  partnerId?: string;
  openChatRef?: Ref<HTMLButtonElement>;
  onOpenChat: (id: string, text: string) => void;
  onAllPartners: () => void;
}) {
  const t = demoText(demo);
  const c = demo.home;
  const { chat } = demo;
  const { localMessages, preferences } = useHeroDemoSession();
  const [target, setTarget] = useState(() => storyAgent(demo, partnerId ?? DEFAULT_STORY_AGENT));
  const [draft, setDraft] = useState('');
  const [menu, setMenu] = useState<Shortcut | '+' | 'default' | null>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const isFriend = chat.people.includes(target);
  const isThread = chat.assistantThreads.includes(target);
  const placeholder = isFriend
    ? t(`给${target.name}写一条消息…`, `Write a message to ${target.name}…`)
    : isThread
      ? t(`继续「${target.name}」…`, `Continue “${target.name}”…`)
      : t(`想问什么，或交给${target.name}处理什么？`, `Ask ${target.name}, or hand over a task…`);
  const shortcuts = [
    { key: '@', label: c.friends, items: chat.people },
    { key: '~', label: c.partners, items: chat.agents },
    { key: '#', label: c.past, items: chat.assistantThreads.filter(
      thread => thread.messages.length || localMessages[thread.id]?.length,
    ) },
  ] as const;
  const group = shortcuts.find(item => item.key === menu);
  const choices = (items: readonly HeroDemoAgent[]) => items.map(item => (
    <button key={item.id} type="button" aria-pressed={item.id === target.id}
      onClick={() => { setTarget(item); setMenu(null); }}>
      {item.avatarUrl ? <img src={item.avatarUrl} alt="" /> : <History size={16} />}
      {item.name}
      {item.id === target.id && <Check size={14} className="ml-auto" />}
    </button>
  ));
  const focusInput = (event: Event) => {
    event.preventDefault();
    textarea.current?.focus({ preventScroll: true });
  };
  const submitLabel = isFriend ? t('打开聊天草稿', 'Open chat draft') : demo.chat.sendLabel;

  return (
    <form className="demo-home-composer" onSubmit={event => {
      event.preventDefault();
      if (draft.trim()) onOpenChat(target.id, draft.trim());
    }}>
      <textarea
        ref={textarea}
        aria-label={c.promptLabel}
        placeholder={placeholder}
        rows={2}
        value={draft}
        onChange={event => setDraft(event.target.value)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          const input = event.currentTarget;
          const shortcut = shortcuts.find(item => item.key === event.key);
          if (shortcut && !event.ctrlKey && !event.metaKey && !event.altKey
            && (input.selectionStart === 0 || /\s/.test(input.value[input.selectionStart - 1]!))) {
            event.preventDefault();
            setMenu(shortcut.key);
          } else if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            input.form!.requestSubmit();
          }
        }}
      />
      <div className="demo-home-tools">
        <Popover open={menu !== null && menu !== 'default'} onOpenChange={open => setMenu(open ? '+' : null)}>
          <PopoverTrigger asChild>
            <button type="button" className="demo-home-add" aria-label={c.more}><Plus size={16} /></button>
          </PopoverTrigger>
          <PopoverContent align="start" side="top" className="demo-home-picker" data-demo-nested-dialog
            data-demo-theme={preferences.theme} onCloseAutoFocus={focusInput}>
            {group ? (
              <>
                <strong>{group.label}</strong>
                {choices(group.items)}
              </>
            ) : shortcuts.map(({ key, label }) => (
              <button type="button" key={key} onClick={() => setMenu(key)}><kbd>{key}</kbd>{label}</button>
            ))}
          </PopoverContent>
        </Popover>
        <div className="demo-home-hints">
          {shortcuts.map(({ key, label }) => (
            <button type="button" key={key} onClick={() => setMenu(key)}><kbd>{key}</kbd> {label}</button>
          ))}
        </div>
        <Popover open={menu === 'default'} onOpenChange={open => setMenu(open ? 'default' : null)}>
          <PopoverTrigger asChild>
            <button type="button" className="demo-home-target" aria-label={`${c.choosePartner} · ${target.name}`}>
              {target.avatarUrl ? <img src={target.avatarUrl} alt="" /> : <History size={16} />}
              <span>{target.name}</span>
              <ChevronDown size={12} />
            </button>
          </PopoverTrigger>
          <PopoverContent side="top" align="end" className="demo-home-picker" data-demo-nested-dialog
            data-demo-theme={preferences.theme} onCloseAutoFocus={focusInput}>
            <strong>{c.choosePartner}</strong>
            {choices(chat.agents)}
            <button type="button" className="demo-home-manage" onClick={onAllPartners}>{c.managePartners}</button>
          </PopoverContent>
        </Popover>
        <button type="submit" disabled={!draft.trim()} className="demo-home-send"
          aria-label={submitLabel} title={submitLabel} ref={openChatRef}>
          {isFriend ? submitLabel : <ArrowUp size={16} />}
        </button>
      </div>
    </form>
  );
}
