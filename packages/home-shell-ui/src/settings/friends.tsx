import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode, type Ref } from 'react';
import {
  Button, EmptyState, FieldShell, IconButton, NimiTabs, SegmentedControl, TextareaField, TextField, Tooltip,
} from '@nimiplatform/kit/ui';
import { AtSign, Ban, Check, Copy, Inbox, LockKeyhole, Send, UserPlus, UserRound, X } from 'lucide-react';

export type HomeFriendsView = 'add' | 'received' | 'sent' | 'blocked';

export function HomeFriendsTabs({
  view, setView, requestCount, total, onClose, closeDisabled, actions, labels,
}: {
  view: HomeFriendsView;
  setView: (view: HomeFriendsView) => void;
  requestCount?: number | null;
  total?: number;
  onClose?: () => void;
  closeDisabled?: boolean;
  actions?: ReactNode;
  labels: { title: string; add: string; requests: string; blocked: string; close: string };
}) {
  return (
    <div className="flex min-w-0 items-center gap-2 border-b border-[var(--nimi-border-subtle)]">
      <NimiTabs
        ariaLabel={labels.title}
        value={view === 'sent' ? 'received' : view}
        onValueChange={value => {
          if (value === 'received') setView(view === 'sent' ? 'sent' : 'received');
          else if (value === 'add' || value === 'blocked') setView(value);
        }}
        className="min-w-0 flex-1 gap-0 border-0 sm:gap-2"
        items={[
          {
            value: 'add',
            dataTestId: 'contacts-manage-tab-add',
            label: <>
              <UserPlus size={15} aria-hidden="true" className="hidden sm:block" />
              {labels.add}
            </>,
          },
          {
            value: 'received',
            dataTestId: 'contacts-manage-tab-requests',
            label: <>
              <Inbox size={15} aria-hidden="true" className="hidden sm:block" />
              {labels.requests}
              {requestCount ? (
                <span className="rounded-full bg-[var(--nimi-action-primary-bg)] px-1.5 py-px text-[10px] font-semibold tabular-nums text-[var(--nimi-action-primary-text)]">
                  {requestCount > 99 ? '99+' : requestCount}
                </span>
              ) : null}
            </>,
          },
          {
            value: 'blocked',
            dataTestId: 'contacts-manage-tab-blocked',
            label: <>
              <Ban size={15} aria-hidden="true" className="hidden sm:block" />
              {labels.blocked}
              {view === 'blocked' && total !== undefined && <span className="tabular-nums">{total}</span>}
            </>,
          },
        ]}
      />
      {actions}
      <Tooltip content={labels.close} placement="bottom">
        <IconButton
          size="sm"
          icon={<X size={16} aria-hidden="true" />}
          aria-label={labels.close}
          data-testid="contacts-manage-back"
          onClick={onClose}
          disabled={closeDisabled}
        />
      </Tooltip>
    </div>
  );
}

export function HomeFriendRequestSwitch({
  view, setView, requestCount, sentCount, labels,
}: {
  view: 'received' | 'sent';
  setView: (view: 'received' | 'sent') => void;
  requestCount?: number | null;
  sentCount?: number;
  labels: { title: string; received: string; sent: string };
}) {
  return (
    <SegmentedControl
      size="sm"
      className="grid w-full max-w-sm grid-cols-2"
      ariaLabel={labels.title}
      value={view}
      onValueChange={value => setView(value as 'received' | 'sent')}
      items={[
        {
          value: 'received',
          label: requestCount ? (
            <span className="inline-flex items-center gap-1.5">
              <span>{labels.received}</span>
              <span className="rounded-full bg-[var(--nimi-action-primary-bg)] px-1.5 py-px text-[10px] font-semibold tabular-nums text-[var(--nimi-action-primary-text)]">
                {requestCount > 99 ? '99+' : requestCount}
              </span>
            </span>
          ) : labels.received,
        },
        {
          value: 'sent',
          label: sentCount ? (
            <span className="inline-flex items-center gap-1.5">
              <span>{labels.sent}</span>
              <span className="rounded-full bg-[var(--nimi-surface-card)] px-1.5 py-px text-[10px] font-semibold tabular-nums text-[var(--nimi-text-secondary)]">
                {sentCount > 99 ? '99+' : sentCount}
              </span>
            </span>
          ) : labels.sent,
        },
      ]}
    />
  );
}

export function HomeFriendSearchEmpty({
  query, handleLimit, onAdd, onClear, labels,
}: {
  query: string;
  handleLimit?: number;
  onAdd: (prefill: string) => void;
  onClear: () => void;
  labels: { empty: string; add: string; addHandle: (handle: string) => string; clear: string };
}) {
  const handle = query.replace(/^@+/, '');
  const prefill = handle && !/\s/.test(handle) && (!handleLimit || handle.length + 1 <= handleLimit)
    ? `@${handle}` : '';
  return (
    <div className="flex flex-col items-center gap-3 px-3 py-8 text-center" data-testid="friends-search-empty">
      <p className="text-sm leading-relaxed text-[var(--nimi-text-secondary)] [overflow-wrap:anywhere]">
        {labels.empty}
      </p>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <Button
          size="sm"
          tone="secondary"
          leadingIcon={<UserPlus size={14} />}
          onClick={() => onAdd(prefill)}
        >
          {prefill ? labels.addHandle(prefill) : labels.add}
        </Button>
        <Button size="sm" tone="ghost" onClick={onClear}>{labels.clear}</Button>
      </div>
    </div>
  );
}

export function HomeFriendListEmpty({ children }: { children: ReactNode }) {
  return (
    <p className="px-3 py-6 text-center text-sm leading-relaxed text-[var(--nimi-text-secondary)]">
      {children}
    </p>
  );
}

export function HomeFriendsEmpty({
  title, description, action, onAdd, children,
}: {
  title: string;
  description: string;
  action: string;
  onAdd: () => void;
  children?: ReactNode;
}) {
  return (
    <div className="space-y-3 px-1 pt-2" data-testid="friends-empty-state">
      <EmptyState
        className="border-0 bg-transparent px-2 py-4 shadow-none"
        icon={<UserPlus size={20} />}
        title={title}
        description={description}
        action={(
          <Button size="sm" tone="primary" leadingIcon={<UserPlus size={14} />} onClick={onAdd}>
            {action}
          </Button>
        )}
      />
      {children}
    </div>
  );
}

export function HomeFriendRequestActions({
  view, busy, deleted, labels, onAction,
}: {
  view: 'received' | 'sent';
  busy: boolean;
  deleted: boolean;
  labels: { accept: string; reject: string; awaiting: string; cancel: string };
  onAction: (action: 'accept' | 'reject' | 'cancel') => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 px-3 pb-2.5 pl-[62px]">
      {view === 'received' ? (
        <>
          <Button size="sm" tone="primary" disabled={busy || deleted} onClick={() => onAction('accept')}>
            {labels.accept}
          </Button>
          <Button size="sm" tone="secondary" disabled={busy} onClick={() => onAction('reject')}>
            {labels.reject}
          </Button>
        </>
      ) : (
        <>
          <span className="text-xs text-[var(--nimi-text-secondary)]">{labels.awaiting}</span>
          <Button size="sm" tone="secondary" disabled={busy} onClick={() => onAction('cancel')}>
            {labels.cancel}
          </Button>
        </>
      )}
    </div>
  );
}

export function HomeBlockedActions({
  busy, label, onUnblock, children,
}: {
  busy: boolean;
  label: string;
  onUnblock: (button: HTMLButtonElement) => void;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button size="sm" tone="secondary" disabled={busy} onClick={(event) => onUnblock(event.currentTarget)}>
        {label}
      </Button>
      {children}
    </div>
  );
}

function FriendGreeting() {
  return (
    <svg viewBox="0 0 124 88" aria-hidden="true" className="hidden w-28 shrink-0 sm:block">
      <g fill="var(--nimi-action-primary-bg)">
        <path opacity=".1" d="M7 42a38 32 0 1 1 76 0 38 32 0 1 1-76 0" />
        <path d="M16 39c0-15 12-25 29-25s30 10 30 25-12 25-30 25c-4 0-8-.5-11-1.5L21 69l2-14c-4-4-7-10-7-16Z" />
        <path d="M96 5q1 8 8 9-7 1-8 9-1-8-8-9 7-1 8-9Z" />
        <circle cx="114" cy="29" r="2.5" opacity=".5" />
      </g>
      <path d="M58 58c0-12 10-21 25-21s26 9 26 21q0 8-6 14l2 11-12-5q-5 1-10 1c-15 0-25-9-25-21Z"
        fill="var(--nimi-status-success)" stroke="var(--nimi-surface-canvas)" strokeWidth="3" />
      <g stroke="var(--nimi-action-primary-text)" strokeWidth="3" strokeLinecap="round" fill="none">
        <path d="M36 34v3m18-3v3M39 44q6 7 12 0M75 55q2.5-4 5 0m8 0q2.5-4 5 0m-14 7q5 6 10 0" />
      </g>
      <path d="M9 11v10M4 16h10" stroke="var(--nimi-status-success)" strokeLinecap="round" strokeWidth="3" />
    </svg>
  );
}

export function HomeAddFriendForm({
  autoFocus, handleInputRef, handle, handleLimit, required, onHandleChange,
  requestMessage, messageLimit, onMessageChange, pending, locked, submitted, onSubmit,
  labels, children, shareCard,
}: {
  autoFocus?: boolean;
  handleInputRef?: Ref<HTMLInputElement>;
  handle: string;
  handleLimit?: number;
  required?: boolean;
  onHandleChange: (value: string) => void;
  requestMessage: string;
  messageLimit: number;
  onMessageChange: (value: string) => void;
  pending: boolean;
  locked?: boolean;
  submitted?: boolean;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  labels: {
    title: string; username: string; handlePlaceholder: string; message: string;
    messagePlaceholder: string; send: string; privacyNote: string;
  };
  children?: ReactNode;
  shareCard?: ReactNode;
}) {
  const privacyNoteId = useId();
  const messageCountId = useId();
  return (
    <div className="mx-auto w-full max-w-[32rem] px-1 pt-4 sm:pt-10" data-testid="friend-handle-lookup">
      <header className="mb-6 flex items-center justify-between gap-5">
        <h1 className="text-2xl font-semibold tracking-tight text-[var(--nimi-text-primary)]">{labels.title}</h1>
        <FriendGreeting />
      </header>
      <form onSubmit={onSubmit} className="flex flex-col gap-5">
        <FieldShell label={labels.username}>
          <TextField
            ref={handleInputRef}
            maxLength={handleLimit}
            required={required}
            autoFocus={autoFocus}
            leading={<UserRound size={16} aria-hidden="true" />}
            className="min-h-11"
            spellCheck={false}
            autoCapitalize="none"
            value={handle}
            onChange={(event) => onHandleChange(event.target.value)}
            placeholder={labels.handlePlaceholder}
            autoComplete="off"
            disabled={pending || locked}
          />
        </FieldShell>

        <FieldShell label={(
          <span className="flex items-baseline justify-between gap-2">
            {labels.message}
            <span id={messageCountId} aria-hidden="true" className="text-xs font-normal tabular-nums text-[var(--nimi-text-muted)]">
              {requestMessage.length}/{messageLimit}
            </span>
          </span>
        )}>
          <TextareaField
            aria-describedby={messageCountId}
            value={requestMessage}
            rows={4}
            textareaClassName="text-sm leading-6"
            maxLength={messageLimit}
            placeholder={labels.messagePlaceholder}
            disabled={pending || locked}
            onChange={(event) => onMessageChange(event.target.value)}
          />
        </FieldShell>

        <div className="space-y-3">
          <Button
            type="submit"
            tone="primary"
            fullWidth
            className="min-h-10"
            leadingIcon={!pending && <Send size={16} aria-hidden="true" />}
            aria-describedby={privacyNoteId}
            disabled={pending || locked || submitted || !handle.trim().replace(/^@+/, '')}
            loading={pending}
          >
            {labels.send}
          </Button>
          <p id={privacyNoteId} className="flex items-start gap-2 text-xs leading-5 text-[var(--nimi-text-secondary)]">
            <LockKeyhole size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
            {labels.privacyNote}
          </p>
        </div>
        {children}
      </form>
      {shareCard && <div className="mt-7 border-t border-[var(--nimi-border-subtle)] pt-6">{shareCard}</div>}
    </div>
  );
}

export function HomeHandleShareCard({
  handle, title, labels, onCopy,
}: {
  handle: string;
  title: string;
  labels: { copy: string; copied: string; failed: string };
  onCopy: (handle: string) => Promise<void>;
}) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const normalized = handle.trim().replace(/^@+/, '');
  if (!normalized) return null;
  const displayHandle = `@${normalized}`;

  const copyHandle = async () => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    try {
      await onCopy(displayHandle);
      setStatus('copied');
      timer.current = setTimeout(() => {
        timer.current = null;
        setStatus('idle');
      }, 2000);
    } catch {
      setStatus('failed');
    }
  };

  return (
    <div
      data-testid="my-handle-share-card"
      className="flex items-center gap-3 rounded-[var(--nimi-radius-md)] bg-[var(--nimi-surface-panel)] p-4"
    >
      <span className="hidden size-10 shrink-0 items-center justify-center rounded-full bg-[var(--nimi-surface-active)] text-[var(--nimi-status-info-soft-text)] sm:flex">
        <AtSign size={20} aria-hidden="true" />
      </span>
      <div className="min-w-0 flex-1 text-left">
        <p className="text-xs text-[var(--nimi-text-secondary)]">
          {title}
        </p>
        <p className="mt-0.5 select-text break-all text-sm font-semibold text-[var(--nimi-text-primary)]">
          {displayHandle}
        </p>
        {status === 'failed' ? (
          <p role="alert" className="mt-1 text-[11px] text-[var(--nimi-status-danger-soft-text)]">
            {labels.failed}
          </p>
        ) : null}
      </div>
      <Button
        type="button"
        size="sm"
        tone="secondary"
        leadingIcon={status === 'copied' ? <Check size={13} /> : <Copy size={13} />}
        onClick={() => { void copyHandle(); }}
      >
        <span aria-live="polite">{status === 'copied' ? labels.copied : labels.copy}</span>
      </Button>
    </div>
  );
}
