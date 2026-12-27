import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import {
  HomeWorkMessageCard, pendingEvidence, projectWorkMessages, sourcePending, sourceUnread, useWorkMessages,
} from '../src/messages/index.js';

const session = { workSessionRef: 'original', title: 'Update itinerary', agentBinding: 'ada', archivedAt: '',
  status: 'active', updatedAt: '2026-12-01T10:00:00Z', handoffReceiver: { displayName: 'Receiver A' } };
const approval = { workSessionRef: 'original', attentionId: 'review', attentionKind: 'tool_approval',
  expiresAt: '2026-12-01T10:01:00Z', updatedAt: '2026-12-01T10:00:20Z' };

it('keeps exactly one card per visible work item with no inferred unread or completion', () => {
  const messages = projectWorkMessages({
    sessions: [session, { ...session, workSessionRef: 'archived', archivedAt: session.updatedAt },
      { ...session, workSessionRef: 'queued', status: 'queued_body_offline' }],
    attentionItems: [approval, { ...approval, attentionId: 'second' }, { ...approval, workSessionRef: 'not-visible' }],
  }, Date.parse(approval.updatedAt));
  expect(messages).toHaveLength(2);
  expect(messages.map(sourcePending)).toEqual([true, false]);
  expect(messages.some(sourceUnread)).toBe(false);
  expect(messages[0]?.time).toBe(approval.updatedAt);
  expect(pendingEvidence(0, false).known).toBe(false);
  expect(pendingEvidence(1, false)).toEqual({ count: 1, more: true, known: true });
  expect(pendingEvidence(0, true).known).toBe(true);
});

it('opens the original work and removes expired approval attention without another event', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse(approval.expiresAt) - 100);
  const work = { sessions: [session], attentionItems: [approval] };
  const host = document.createElement('div');
  const root = createRoot(host);
  const open = vi.fn();
  function Work() {
    const [message] = useWorkMessages(work);
    return <HomeWorkMessageCard zh message={message!} time={null} onOpen={() => open(message!.session.workSessionRef)} />;
  }
  try {
    act(() => root.render(<Work />));
    expect(host.textContent).toContain('请在主电脑上审批');
    expect(host.textContent).toContain('Receiver A');
    expect(host.querySelectorAll('button')).toHaveLength(1);
    act(() => host.querySelector('button')!.click());
    expect(open).toHaveBeenCalledExactlyOnceWith('original');
    act(() => vi.advanceTimersByTime(101));
    expect(host.textContent).not.toContain('审批');
    expect(host.textContent).toContain('查看最新进展');
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
