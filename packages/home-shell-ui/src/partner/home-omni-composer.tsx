import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowUp, FolderOpen, Hash, LoaderCircle, MessageCircle, Paperclip, Plus, Square, X } from 'lucide-react';
import { Button } from '@nimiplatform/kit/ui';
import { HOME_TASK_FIELD_CLASS_NAME, HomeTaskPanel } from '../overview.js';
import { HomePartnerPicker } from './home-partner-picker.js';
import type { HomePartner, HomePartnerState, PersonalClient } from './use-home-partners.js';
import { homePartnerDraftKey, nextMode, parseOmniTriggerToken, stripOmniTriggerToken, type HomeDesktopActions, type OmniDraft, type OmniTarget } from './omni-draft.js';

type Option = { id: string; label: string; hint?: string; choose(): void };
type WorkOption = { label: string; archived: boolean; target: Extract<OmniTarget, {kind: 'work' | 'app'}> };
const labels = {
  zh: { ask: '提问', work: '办事', companion: '陪伴' },
  en: { ask: 'Ask', work: 'Work', companion: 'Chat' },
};
const pill = 'inline-flex max-w-full items-center gap-1 rounded-xl bg-[var(--nimi-surface-panel)] px-2 py-1 text-xs';
const icon = 'grid size-8 shrink-0 place-items-center rounded-full hover:bg-[var(--nimi-action-ghost-hover)]';

export function HomeOmniComposer({
  locale, personal, state, desktop, visible, draft, update, disabled, busy, waiting, targetLabel, partnerName,
  picker, setPicker, connect, submit, openChat, stop, error,
}: {
  locale: 'zh' | 'en'; personal: PersonalClient | null; state: HomePartnerState; desktop?: HomeDesktopActions;
  visible: boolean; draft: OmniDraft; update(value: OmniDraft): void; disabled: boolean; busy: boolean; waiting: boolean;
  targetLabel?: string; partnerName?: string; picker: boolean; setPicker(value: boolean): void;
  connect(): void; submit(): void; openChat(): void; stop(): void; error(message: string): void;
}) {
  const zh = locale === 'zh';
  const { text, target, files, workspace, mode } = draft;
  const input = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [composing, setComposing] = useState<'draft' | 'search'>();
  const [plus, setPlus] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [caret, setCaret] = useState(0);
  const [index, setIndex] = useState(0);
  const [works, setWorks] = useState<WorkOption[] | null>(null);
  const [searchFailed, setSearchFailed] = useState<'personal' | 'app' | 'both'>();
  const [search, setSearch] = useState<string>();
  const [shortcut, setShortcut] = useState<string>();
  const hasFiles = Boolean(files.length || workspace);
  const mayChoose = !target && !busy;
  const split = target?.kind === 'split';
  const fileAllowed = !busy && target?.kind !== 'human' && target?.kind !== 'app';
  const match = mayChoose && composing !== 'draft' ? parseOmniTriggerToken(text, caret) : null;
  const token = match?.kind === 'human' && (!desktop || hasFiles) ? null : match;
  const workQuery = token?.kind === 'session' ? search ?? token.query : undefined;
  const searchAppWork = desktop?.searchAppWork;
  const cycling = !!(visible && personal && mayChoose && !hasFiles && state.target && shortcut === homePartnerDraftKey(state.target));
  useEffect(() => {
    if (!cycling) setShortcut(undefined);
  }, [cycling]);

  useEffect(() => {
    setSearchFailed(undefined);
    setWorks(null);
    if (workQuery === undefined || !personal || !visible || composing) return;
    const controller = new AbortController();
    const { signal } = controller;
    const query = workQuery.trim();
    void Promise.allSettled([
      personal.list({ workOnly: true, includeArchived: true, searchQuery: query, pageSize: 12 }, { signal }),
      !hasFiles && searchAppWork ? searchAppWork(query, signal) : [],
    ]).then(([mine, apps]) => {
      if (signal.aborted) return;
      if (mine.status === 'rejected') setSearchFailed(apps.status === 'rejected' ? 'both' : 'personal');
      else if (apps.status === 'rejected') setSearchFailed('app');
      setWorks([
        ...(mine.status === 'fulfilled' ? mine.value.items : []).map(item => ({ label: item.title, archived: !!item.archivedAt,
          target: { kind: 'work' as const, workSessionRef: item.workSessionRef } })),
        ...(apps.status === 'fulfilled' ? apps.value : []).map(task => ({ label: task.title, archived: task.archived, target: { kind: 'app' as const, task } })),
      ]);
    });
    return () => controller.abort();
  }, [personal, workQuery, searchAppWork, visible, hasFiles, composing]);

  const focus = () => input.current?.focus();
  function selectPartner(partner: HomePartner) {
    state.select(partner);
    if (!hasFiles) setShortcut(homePartnerDraftKey(partner));
  }
  function change(value: string, pos: number) {
    setCaret(pos);
    setIndex(0);
    setSearch(undefined);
    update({ ...draft, text: value });
  }
  function insert(value: string) {
    setPlus(false);
    const next = text + (text && !/\s$/u.test(text) ? ' ' : '') + value;
    change(next, next.length);
    focus();
  }
  function select(next?: OmniTarget) {
    if (!token) return;
    const cleaned = stripOmniTriggerToken(text, token);
    setCaret(0);
    setSearch(undefined);
    update({ ...draft, text: cleaned, target: next, mode: next ? 'work' : mode, workspace: next ? undefined : workspace });
    focus();
  }
  const query = token?.query.toLowerCase() ?? '';
  let options: Option[] = [];
  if (token?.kind === 'human' && desktop) {
    options = desktop.humanContacts.filter(item => [item.displayName, item.handle].some(str => str?.toLowerCase().includes(query)))
      .slice(0, 8).map(human => ({ id: 'human:' + human.contactId, label: human.displayName,
        hint: human.handle ? '@' + human.handle.replace(/^@/, '') : undefined, choose: () => select({ kind: 'human', human }) }));
  } else if (token?.kind === 'partner') {
    options = state.partners.filter(item => item.agentHandle && item.displayName.toLowerCase().includes(query))
      .slice(0, 8).map(partner => ({ id: 'partner:' + partner.agentBinding, label: partner.displayName,
        choose() { selectPartner(partner); select(); } }));
  } else if (token?.kind === 'session') {
    options = (works ?? []).map(item => ({ id: 'session:' + (item.target.kind === 'app' ? item.target.task.workSessionRef : item.target.workSessionRef),
      label: item.label, hint: item.archived ? zh ? '已归档' : 'Archived' : item.target.kind === 'app' ? 'App' : 'PC',
      choose: () => select(item.target) }));
  }
  function addFiles(items: FileList) {
    if (!fileAllowed || !items.length) return;
    const incoming = Array.from(items);
    if (files.length + incoming.length > 8 || incoming.some(file => !file.size || file.size > 32 * 1024 * 1024)) {
      error(zh ? '每次最多添加 8 个非空文件，每个不超过 32 MiB。' : 'Choose up to 8 non-empty files, 32 MiB each at most.');
      return;
    }
    update({ ...draft, mode: 'work', files: [...files, ...incoming] });
  }
  async function chooseWorkspace() {
    setPlus(false);
    try {
      const folder = await desktop?.chooseWorkspace();
      if (folder) update({ ...draft, mode: 'work', workspace: folder });
    } catch {
      error(zh ? '无法打开文件夹选择器。' : 'Could not open the folder picker.');
    }
  }
  function cycle() {
    if (!mayChoose || hasFiles) return;
    update({ ...draft, mode: nextMode[mode] });
    focus();
  }
  function keyDown(e: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) {
    if (composing || e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (token) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (options.length) setIndex((index + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length);
        return;
      }
      if (e.key === 'Enter') { e.preventDefault(); options[index]?.choose(); return; }
      if (e.key === 'Escape') { e.preventDefault(); setCaret(0); focus(); return; }
    }
    if (cycling && e.key === 'Escape') { e.preventDefault(); setShortcut(undefined); return; }
    if (cycling && !token && e.key === 'Tab' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
      e.preventDefault();
      cycle();
    }
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); }
  }
  const chat = mode === 'companion' && !target;
  const ask = mode === 'ask' && !target;
  const canSubmit = !disabled && !token && !composing && (text.trim() || files.length || chat || target?.kind === 'human' || split || target?.kind === 'excerpt');
  const send = target?.kind === 'human' ? zh ? '带入草稿' : 'Open draft'
    : chat ? zh ? '打开对话' : 'Open chat'
    : ask || target?.kind === 'app' ? zh ? '发送' : 'Send'
    : zh ? '交办' : 'Review task';
  return <HomeTaskPanel data-testid="home-quick-start-bar" className="relative gap-2 px-3 pb-3 pt-4" draggingFiles={dragging}
    onSubmit={e => { e.preventDefault(); if (canSubmit) submit(); }}
    onDragOver={e => { e.preventDefault(); if (fileAllowed) setDragging(true); }}
    onDragLeave={() => setDragging(false)}
    onDrop={e => { e.preventDefault(); setDragging(false); addFiles(e.dataTransfer.files); }}>
    {(target || hasFiles) && <div className="flex flex-wrap gap-1.5">
      {target && <span className={pill} data-testid={'home-omni-target-pill:' + (target.kind === 'human' ? 'human' : 'session')}>
        <span className="truncate">{targetLabel}</span>
        <button type="button" aria-label={zh ? '清除目标' : 'Clear target'} disabled={busy} onClick={() => {
          update({ ...draft, target: undefined, mode: hasFiles ? 'work' : 'ask' }); focus();
        }}><X size={14} /></button>
      </span>}
      {files.map((file, i) => <button className={pill} key={i} type="button" disabled={busy}
        aria-label={(zh ? '移除 ' : 'Remove ') + file.name} onClick={() => update({ ...draft, files: files.filter((_, j) => i !== j) })}>
        <Paperclip size={13} /><span className="truncate">{file.name}</span><X size={13} />
      </button>)}
      {workspace && <button className={pill} type="button" disabled={busy} onClick={() => update({ ...draft, workspace: undefined })}>
        <FolderOpen size={13} /><span className="truncate">{workspace}</span><X size={13} />
      </button>}
    </div>}
    {split ? <p className="max-h-28 overflow-auto whitespace-pre-wrap break-words px-1 text-sm">{target.text}</p>
      : <textarea data-testid="home-quick-start-input" ref={input} rows={2} className={HOME_TASK_FIELD_CLASS_NAME + ' flex-1 resize-none px-1'}
        aria-label={target?.kind === 'human' ? zh ? '真人聊天草稿' : 'Chat draft' : ask ? zh ? '向伙伴提问' : 'Ask a partner'
          : chat ? zh ? '与伙伴聊天' : 'Chat with a partner' : zh ? '工作要求' : 'Task instructions'}
        placeholder={target?.kind === 'human' ? zh ? '只带到聊天草稿，不会发送' : 'Draft only. Nothing will be sent.'
          : ask ? (partnerName ? (zh ? '问问 ' : 'Ask ') + partnerName + '…' : zh ? '选择伙伴，开始提问…' : 'Choose a partner to ask…')
          : chat ? zh ? '写下想聊的内容…' : 'Write a chat draft…' : zh ? '希望伙伴在电脑上做什么？' : 'What should your partner do on the PC?'}
        value={text} onChange={e => change(e.currentTarget.value, e.currentTarget.selectionStart)}
        onCompositionStart={() => setComposing('draft')} onCompositionEnd={e => {
          setComposing(undefined);
          setCaret(e.currentTarget.selectionStart);
        }}
        onClick={e => setCaret(e.currentTarget.selectionStart)} onKeyDown={keyDown} />}
    {token && <div className="max-h-52 overflow-y-auto rounded-xl border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] p-1 text-sm">
      {token.kind === 'session' && <input type="search" aria-label={zh ? '搜索全部工作' : 'Search all tasks'}
        className="w-full rounded-lg bg-transparent px-2 py-1 text-sm" value={workQuery} onKeyDown={keyDown}
        onCompositionStart={() => setComposing('search')} onCompositionEnd={() => setComposing(undefined)}
        placeholder={zh ? '搜索工作，含归档' : 'Search tasks, including archived'}
        onChange={e => { setIndex(0); setSearch(e.currentTarget.value); }} />}
      {options.map((option, i) => <button type="button" key={option.id} data-testid={'home-omni-trigger:' + option.id}
        onClick={option.choose} className={'flex w-full items-center justify-between gap-2 rounded-lg px-2 py-2 text-left hover:bg-[var(--nimi-surface-panel)] ' +
          (i === index ? 'bg-[var(--nimi-surface-panel)]' : '')}>
        <span className="truncate">{option.label}</span><span className="shrink-0 text-xs">{option.hint}</span>
      </button>)}
      {token.kind === 'session' && searchFailed ? <span className="px-2 text-xs" role="status">
        {searchFailed === 'app' ? zh ? '暂时无法搜索应用工作' : 'Could not search app tasks'
          : searchFailed === 'personal' ? zh ? '暂时无法搜索个人工作' : 'Could not search personal tasks'
            : zh ? '暂时无法搜索工作' : 'Could not search tasks'}
      </span> : !options.length && <span className="px-2 text-xs" role="status" data-testid={'home-omni-trigger-empty:' + token.kind}>
        {!personal && token.kind !== 'human' ? zh ? '请先连接伙伴' : 'Connect first'
            : token.kind === 'session' && !works ? zh ? '正在搜索…' : 'Searching…'
              : zh ? '没有匹配项' : 'No matches'}
        {token.kind === 'partner' && desktop?.explorePartners &&
          <Button type="button" tone="ghost" size="sm" onClick={desktop.explorePartners}>{zh ? '探索角色' : 'Explore characters'}</Button>}
      </span>}
    </div>}
    <div className="flex flex-wrap items-center gap-1.5">
      {fileAllowed && <>
        <button data-testid="home-omni-plus-button" type="button" className={icon} aria-expanded={plus}
          aria-label={zh ? '添加资料' : 'Add files'} onClick={() => setPlus(!plus)}><Plus size={17} /></button>
        <input ref={fileInput} hidden type="file" multiple onChange={e => {
          if (e.currentTarget.files) addFiles(e.currentTarget.files);
          e.currentTarget.value = '';
        }} />
      </>}
      {mayChoose && <>
        {desktop && !hasFiles && <button type="button" className={icon} aria-label={zh ? '选择联系人' : 'Choose a contact'} onClick={() => insert('@')}>@</button>}
        {!workspace && <button type="button" className={icon} aria-label={zh ? '查找工作' : 'Find a task'} onClick={() => insert('#')}><Hash size={15} /></button>}
        {!hasFiles && <button type="button" data-testid="home-omni-partner-mode-toggle" onClick={() => { setShortcut(undefined); cycle(); }} className={pill}
          aria-label={(zh ? '切换到' : 'Switch to ') + labels[locale][nextMode[mode]]}>
          {labels[locale][mode]}{cycling && <kbd>Tab</kbd>}</button>}
        {cycling && <button type="button" className={pill} onClick={() => { setShortcut(undefined); focus(); }}>
          {zh ? '退出快捷切换' : 'Exit Tab mode'} <kbd>Esc</kbd>
        </button>}
      </>}
      <div className="flex-1" />
      {!personal ? <Button type="button" size="sm" tone="ghost" disabled={busy} onClick={() => { setPicker(true); connect(); }}>
        {zh ? '连接伙伴' : 'Connect partners'}
      </Button> : !target ? <HomePartnerPicker locale={locale} state={state} onSelect={selectPartner} onManage={desktop?.managePartners}
        open={visible && picker} onOpenChange={next => { setPicker(next); if (!next) focus(); }} />
        : target.kind !== 'human' && partnerName && <span className={pill}>~{partnerName}</span>}
      {ask && <Button type="button" size="sm" tone="ghost" disabled={disabled} data-testid="home-omni-open-partner-chat" onClick={openChat}>
        <MessageCircle size={15} />{zh ? '打开对话' : 'Open chat'}
      </Button>}
      {ask && waiting ? <Button type="button" size="sm" data-testid="home-omni-light-qa-stop" disabled={!personal} onClick={stop}>
        <Square size={13} />{zh ? '停止回答' : 'Stop'}
      </Button> : <Button type="submit" data-testid="home-quick-start-submit" size="sm" disabled={!canSubmit}
        aria-label={ask ? zh ? '发送问题' : 'Send question' : send}>
        {busy ? <LoaderCircle className="animate-spin" size={16} /> : <ArrowUp size={16} />}{send}
      </Button>}
    </div>
    {fileAllowed && plus && <div className="flex flex-wrap gap-2">
      <Button type="button" size="sm" tone="ghost" data-testid="home-omni-menu-attach-readonly"
        onClick={() => { setPlus(false); fileInput.current?.click(); }}><Paperclip size={14} />{zh ? '添加只读文件' : 'Attach read-only files'}</Button>
      <span className="self-center text-xs text-[var(--nimi-text-secondary)]">{zh ? '最多 8 个，每个不超过 32 MiB' : 'Up to 8 files, 32 MiB each'}</span>
      {desktop && target?.kind !== 'work' && <Button type="button" size="sm" tone="ghost" data-testid="home-omni-menu-authorize-workspace"
        onClick={() => void chooseWorkspace()}><FolderOpen size={14} />{zh ? '选择可编辑文件夹' : 'Choose editable folder'}</Button>}
    </div>}
  </HomeTaskPanel>;
}
