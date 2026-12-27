import { Button, StatusBadge } from '@nimiplatform/kit/ui';
import { ArrowUpRight, BriefcaseBusiness } from 'lucide-react';
import type { ReactNode } from 'react';
import type { HomeWorkMessage } from './model.js';

/** Full message row shared by the Desktop center and the Web drawer. */
export function HomeMessageRow({ id, icon, source, title, time, unreadLabel, summary, details, badges, busy,
  markRead, open, notice, children }: {
  id: string;
  icon: ReactNode;
  source: string;
  title: string;
  time: ReactNode;
  unreadLabel?: string;
  summary?: string | null;
  details?: ReactNode;
  badges?: ReactNode;
  busy?: boolean;
  markRead?: { label: string; onClick: () => void };
  open?: { label: string; onClick: () => void; external?: boolean };
  notice?: { tone: 'warning' | 'info'; text: string };
  children?: ReactNode;
}) {
  return (
    <article aria-label={title} data-testid={`home-message:${id}`} data-unread={Boolean(unreadLabel)}
      className="group/message relative flex gap-3 rounded-[var(--nimi-radius-md)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] px-4 py-3">
      {icon}
      <div className="min-w-0 flex-1">
        <p className="flex min-w-0 items-center gap-1.5 text-xs text-[var(--nimi-text-muted)]">
          {unreadLabel && <span className="size-1.5 shrink-0 rounded-full bg-[var(--nimi-status-info)]" aria-hidden="true" />}
          <span className="truncate">{source}</span>
        </p>
        <div className="mt-0.5 flex flex-wrap items-baseline gap-x-2">
          <h3 className={`min-w-0 flex-1 break-words text-sm ${unreadLabel ? 'font-semibold' : 'font-medium'}`}>
            {unreadLabel && <span className="sr-only">{unreadLabel} </span>}{title}
          </h3>
          {time}
        </div>
        {summary && <p className="mt-0.5 whitespace-pre-line break-words text-[13px] text-[var(--nimi-text-secondary)]">{summary}</p>}
        {details}
        {(badges || markRead || open) && (
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            {badges}
            <span className="min-w-2 flex-1" />
            {markRead && <Button tone="ghost" size="sm" disabled={busy} onClick={markRead.onClick}>{markRead.label}</Button>}
            {open && <Button tone="ghost" size="sm" disabled={busy} onClick={open.onClick}
              trailingIcon={open.external ? <ArrowUpRight size={13} /> : undefined}
              className="text-[var(--nimi-action-primary-bg)]">{open.label}</Button>}
          </div>
        )}
        {notice && <p role="status" className={`mt-1 text-xs ${notice.tone === 'warning' ? 'text-[var(--nimi-status-warning)]' : 'text-[var(--nimi-text-secondary)]'}`}>
          {notice.text}
        </p>}
        {children}
      </div>
    </article>
  );
}

export function HomeWorkMessageCard({ message, zh, time, onOpen }: {
  message: HomeWorkMessage;
  zh: boolean;
  time: ReactNode;
  onOpen: () => void;
}) {
  const { session, attention } = message;
  const approval = attention.some(item => item.attentionKind === 'tool_approval' || item.attentionKind === 'pending_approval');
  const label = approval ? zh ? '请在主电脑上审批' : 'Review on your primary PC'
    : zh ? '需要处理' : 'Needs attention';
  const queued = session.status === 'queued_body_offline';
  const detail = queued ? zh ? '已排队，等待接收应用上线' : 'Queued until the receiving app connects'
    : session.status === 'paused' ? zh ? '已暂停，请在主电脑继续或停止' : 'Paused. Resume or stop on the PC.'
    : session.handoffReceiver && session.receiverOnline === false ? zh ? '接收应用当前离线' : 'The receiving app is offline'
      : null;
  const work = zh ? '个人工作' : 'Personal work';
  return <HomeMessageRow
    id={message.key}
    icon={<span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-[var(--nimi-status-info-soft-bg)] text-[var(--nimi-status-info-soft-text)]">
      <BriefcaseBusiness size={18} aria-hidden="true" />
    </span>}
    source={[work, session.handoffReceiver?.displayName].filter(Boolean).join(' · ')}
    title={session.title || work}
    time={time}
    badges={attention.length ? <StatusBadge tone="warning">{label}</StatusBadge> : null}
    summary={detail}
    open={{ label: attention.length || queued ? zh ? '查看工作' : 'Open work' : zh ? '查看最新进展' : 'View latest progress', onClick: onOpen }}
  />;
}
