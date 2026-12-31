import { useEffect, useRef, useState } from 'react';
import { workAttachmentNames } from '@nimiplatform/kit/core/app-asset-media';
import { APP_CONVERSATION_ENTRY_COPY, ChatMarkdownRenderer } from '@nimiplatform/kit/features/chat/ui';
import { Download, ExternalLink, GitFork } from 'lucide-react';
import { Button, ScrollArea } from '@nimiplatform/kit/ui';
import type { HomeDesktopActions, OmniDraft, WorkSource } from './omni-draft.js';
import { workText } from './omni-draft.js';
import type { PersonalClient } from './use-home-partners.js';
import type { WorkDetail } from './use-home-work.js';

type Receiver = NonNullable<WorkDetail['handoffReceiver']>;
type Instruction = WorkDetail['instructions'][number];
type Candidate = Extract<Awaited<ReturnType<PersonalClient['submitWork']>>, { kind: 'candidates' }>['candidates'][number];
export type WorkReview = { receiver: Receiver; createNew?: boolean; candidates?: Candidate[] };

const well = 'mt-3 flex min-w-0 flex-col gap-2 rounded-2xl border border-[var(--nimi-border-subtle)] p-4 text-sm';
const muted = 'text-xs leading-relaxed text-[var(--nimi-text-secondary)]';
const body = 'whitespace-pre-wrap break-words [overflow-wrap:anywhere]';
const progress: Record<string, readonly [string, string]> = {
  queued: ['排队中', 'Queued'], received: ['已收件', 'Received'], running: ['执行中', 'Running'],
  paused: ['已暂停，请在电脑继续或停止', 'Paused. Resume or stop on PC.'],
  waiting_approval: ['待电脑批准', 'Awaiting approval on PC'], completed: ['已完成', 'Completed'],
  stopped: ['已停止', 'Stopped'], failed: ['失败', 'Failed'],
};

export function WorkConfirmation({ review, draft, zh, native, busy, partnerName, task, cancel, confirm, select }: {
  review: WorkReview; draft: OmniDraft; zh: boolean; native: boolean; busy: boolean; partnerName: string;
  task?: WorkDetail | null; cancel(): void; confirm(): void; select(ref?: string): void;
}) {
  const { receiver, candidates } = review;
  const source = draft.target;
  return <section className={well} aria-label={zh ? '确认交办' : 'Review task'}>
    {candidates ? <>
      <strong>{zh ? '继续已有工作，还是新建？' : 'Continue an existing task or start a new one?'}</strong>
      {candidates.map((item, index) => <button type="button" key={item.workSessionRef}
        className="rounded-lg bg-[var(--nimi-surface-panel)] px-3 py-2 text-left hover:bg-[var(--nimi-action-ghost-hover)]"
        onClick={() => select(item.workSessionRef)}>
        {index + 1}. {item.title} <span className={muted}>{new Date(item.updatedAt).toLocaleString(zh ? 'zh-CN' : 'en')}</span>
      </button>)}
      <div className="flex justify-end gap-2">
        <Button tone="ghost" size="sm" onClick={cancel}>{zh ? '取消' : 'Cancel'}</Button>
        <Button size="sm" onClick={() => select()}>{zh ? '新建工作' : 'New task'}</Button>
      </div>
    </> : <>
      <strong className={body}>{zh ? '交给主电脑上的 ' : 'Send to '}{receiver.displayName} · {partnerName}</strong>
      {task && <span className={body}>{zh ? '继续' : 'Continue'} · {task.title}</span>}
      <ScrollArea className="max-h-48">
        {source?.kind === 'inbox' && <p className={body + ' ' + muted}>{source.text}</p>}
        <p className={body}>{workText(draft)}</p>
        {draft.files.map((file, index) => <div className={body} key={index}>{file.name}</div>)}
      </ScrollArea>
      {!!draft.files.length && <p className={muted}>{zh ? '文件副本会随任务保存在主电脑，供接收应用只读。' : 'Read-only copies stay with this task on your PC for the receiving app.'}</p>}
      <p className={muted + ' ' + body}>{draft.workspace
        ? zh ? '允许自动编辑此文件夹内的普通文件，受保护操作仍须在本机批准。' + draft.workspace
          : 'Ordinary files in this folder can be edited automatically. Protected actions still need approval on this PC. ' + draft.workspace
        : task
          ? native
            ? zh ? '沿用原任务的工作区和编辑权限。' : 'Uses the original workspace and editing permissions.'
            : zh ? '沿用只读限制，编辑等受保护操作须在电脑上批准。' : 'Read-only limits stay in effect. Approve protected actions on your PC.'
          : zh ? '新工作只读。' : 'New tasks start read-only.'}
        {' '}{native && receiver.includedWithHome
          ? zh ? '确认后打开电脑工作台。' : 'Confirm to open the workbench.'
          : zh ? '接收端离线时将排队。' : 'Tasks queue while the receiver is offline.'}
        {' '}{zh ? '模型可能使用外部服务并产生费用。' : 'External model services may incur charges.'}</p>
      <div className="flex justify-end gap-2">
        <Button size="sm" tone="ghost" disabled={busy} onClick={cancel}>{zh ? '返回编辑' : 'Edit'}</Button>
        <Button size="sm" disabled={busy} onClick={confirm}>{busy ? zh ? '正在交办…' : 'Sending…' : zh ? '确认交办' : 'Confirm task'}</Button>
      </div>
    </>}
  </section>;
}

export function TaskDetails({ task, personal, zh, partnerName, desktop, split, refresh }: {
  task: WorkDetail; personal: PersonalClient; zh: boolean; partnerName?: string; desktop?: HomeDesktopActions;
  split(source: WorkSource): void; refresh(): void;
}) {
  const [error, setError] = useState(false);
  const { workSessionRef, handoffReceiver, instructions, attentionItems } = task;
  const read = useRef<AbortController | null>(null);
  useEffect(() => () => {
    read.current?.abort();
    read.current = null;
  }, [personal, workSessionRef]);
  async function download(file: Instruction['attachments'][number]) {
    const controller = read.current ??= new AbortController();
    setError(false);
    try {
      const bytes = await personal.readAttachment(workSessionRef, file.artifactId, { signal: controller.signal });
      if (controller.signal.aborted) return;
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'application/octet-stream' }));
      link.download = workAttachmentNames(file.displayName).downloadName;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30_000);
    } catch { if (!controller.signal.aborted) setError(true); }
  }
  return <section className={well} aria-label={zh ? '工作详情' : 'Task details'}>
    <div className="flex flex-wrap items-center gap-2">
      <strong className={body + ' min-w-0 flex-1'}>{task.title}</strong>
      {desktop && handoffReceiver?.displayName && <Button size="sm" tone="ghost" onClick={() => desktop.openReceiver(workSessionRef)}>
        <ExternalLink size={14} />{zh ? '在接收应用中打开' : 'Open in app'}
      </Button>}
      <Button size="sm" tone="ghost" onClick={refresh}>{zh ? '刷新' : 'Refresh'}</Button>
    </div>
    <p className={muted}>{partnerName ?? (zh ? '原伙伴不可用' : 'Partner unavailable')} · {handoffReceiver?.displayName
      ? handoffReceiver.displayName + ' · ' + (task.receiverOnline ? zh ? '在线' : 'Online' : zh ? '离线' : 'Offline')
      : zh ? '原接收应用不可用' : 'Receiver unavailable'}</p>
    {task.archivedAt && <p className={muted}>{zh ? '这项工作已归档，继续时将恢复。' : 'Continuing will reopen this archived task.'}</p>}
    {(attentionItems.length > 0 || instructions.some(item => item.status === 'waiting_approval')) &&
      <p role="status">{zh ? '需要在主电脑的接收应用中处理。' : 'Action needed in the receiving app on your primary PC.'}</p>}
    <ScrollArea className="max-h-80" contentClassName="space-y-3 pr-2">
      {instructions.map((item, index) => <article key={item.outboxId} className="border-t border-[var(--nimi-border-subtle)] pt-2">
        <div className="mb-1 flex items-center justify-between gap-2">
          <span className={muted}>{zh ? '指令 ' : 'Instruction '}{index + 1}</span>
          <strong className="text-xs">{!task.receiverOnline && item.status === 'running' && (zh ? '上次报告 · ' : 'Last reported · ')}
            {progress[item.status]?.[zh ? 0 : 1] ?? (zh ? '状态未知' : 'Status unavailable')}</strong>
        </div>
        <p className={body}>{item.text}</p>
        {item.attachments.map(file => <button key={file.artifactId} type="button" onClick={() => void download(file)}
          className="mr-2 inline-flex max-w-full items-center gap-2 py-1 text-xs underline">
          <Download size={13} /><bdi className="truncate">{workAttachmentNames(file.displayName).displayName}</bdi>
        </button>)}
        {item.resultText && <div className="my-1 min-w-0 rounded-xl bg-[var(--nimi-surface-panel)] px-3 py-2 [overflow-wrap:anywhere]">
          <ChatMarkdownRenderer content={item.resultText} copy={APP_CONVERSATION_ENTRY_COPY[zh ? 'zh' : 'en'].chatCopy} />
        </div>}
        {item.status === 'completed' && !item.resultText && <p className={muted}>
          {zh ? '请在主电脑的接收应用中查看结果。' : 'View the result in the receiving app on your primary PC.'}
        </p>}
        {item.text && partnerName && <Button size="sm" tone="ghost" onClick={() => split({
          kind: 'split', workSessionRef, outboxId: item.outboxId, agentBinding: task.agentBinding, text: item.text,
        })}><GitFork size={13} />{zh ? '用这条要求新建工作' : 'Start a task from this instruction'}</Button>}
      </article>)}
    </ScrollArea>
    {error && <p role="alert">{zh ? '无法读取这份文件。' : 'Could not read this file.'}</p>}
  </section>;
}
