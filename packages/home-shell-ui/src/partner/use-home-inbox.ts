import { useEffect, useRef, useState } from 'react';
import type { NimiLocalAppAgentHandle } from '@nimiplatform/kit/core/sdk-contract';
import type { HomePartner, PersonalClient } from './use-home-partners.js';

type Question = {
  agentHandle: NimiLocalAppAgentHandle;
  agentBinding: string;
  text: string;
  requestId: string;
};
type Exchange = {
  turnRef: string;
  question: string;
  text: string;
  status: 'streaming' | 'completed' | 'failed' | 'stopped';
};
type Answer = Exchange & {
  previous: Exchange[];
  workSessionRef: string;
  agentHandle: NimiLocalAppAgentHandle;
  agentBinding: string;
  // Only lastSeq may be used to hand the visible question to a task.
  lastSeq: string | null;
  afterSeq: string;
  reasonCode?: string;
};
type Event = ReturnType<PersonalClient['watchInbox']> extends AsyncIterable<infer Item> ? Item : never;

// Keep just the reference across Desktop page changes. History and handles
// always come from the current client, never from browser storage.
const lastInbox = new WeakMap<PersonalClient, { scopeKey: string; agentBinding: string; dismissed?: string }>();

function startAnswer(prev: Answer | null, question: Omit<Answer, 'previous' | 'text' | 'status'>): Answer {
  const previous = prev && prev.workSessionRef === question.workSessionRef && prev.turnRef !== question.turnRef
    ? [...prev.previous, { turnRef: prev.turnRef, question: prev.question, text: prev.text, status: prev.status }]
    : [];
  return { ...question, text: '', status: 'streaming', previous };
}

function applyEvent(previous: Answer, event: Event): Answer {
  if (event.type === 'text_delta') return { ...previous, text: previous.text + event.delta };
  const next = { ...previous, lastSeq: event.seq, afterSeq: event.seq };
  switch (event.type) {
    case 'user_message': return next;
    case 'assistant_message': return { ...next, text: event.text, status: 'completed' };
    case 'turn_stopped': return { ...next, status: 'stopped' };
    case 'turn_error': return { ...next, status: 'failed', reasonCode: event.reasonCode };
  }
}

// Inbox events have their own persisted sequence. Resume the same turn on a
// fresh connection, without submitting again or following a new default pin.
export function useHomeInbox({ personal, scopeKey, partners, target, visible = true }: {
  personal: PersonalClient | null;
  scopeKey: string;
  partners: readonly HomePartner[];
  target: HomePartner | null;
  visible?: boolean;
}) {
  const [result, setResult] = useState<Answer | null>(null);
  const active = useRef(personal);
  useEffect(() => {
    active.current = personal;
    return () => { active.current = null; };
  }, [personal, scopeKey]);
  useEffect(() => { setResult(null); }, [scopeKey]);

  const remembered = personal && lastInbox.get(personal);
  const prior = remembered?.scopeKey === scopeKey && !remembered.dismissed
    ? partners.find(p => p.agentBinding === remembered.agentBinding) : null;
  const restore = prior ?? target;
  const agentHandle = restore?.agentHandle;
  const agentBinding = restore?.agentBinding;
  const shown = result?.turnRef;
  useEffect(() => {
    if (!visible || !personal || shown || !agentHandle || !agentBinding) return;
    const controller = new AbortController();
    void personal.inbox(agentHandle, { signal: controller.signal }).then(snapshot => {
      if (!snapshot || controller.signal.aborted) return;
      let answer: Answer | null = null;
      for (const event of snapshot.events) {
        if (event.type === 'user_message') {
          answer = startAnswer(answer, { agentBinding, agentHandle, workSessionRef: snapshot.workSessionRef,
            question: event.text, turnRef: event.turnRef, lastSeq: event.seq, afterSeq: snapshot.afterSeq });
        } else if (answer?.turnRef === event.turnRef) {
          answer = applyEvent(answer, event);
        }
      }
      const hidden = lastInbox.get(personal);
      if (answer && !(hidden?.scopeKey === scopeKey && hidden.dismissed === answer.turnRef)) {
        setResult(current => current ?? answer);
      }
    }, () => { /* A failed history read must not block a new question. */ });
    return () => controller.abort();
  }, [personal, scopeKey, visible, agentHandle, agentBinding, shown]);

  async function ask({ agentBinding, ...input }: Question) {
    if (!personal) throw new Error('Partner connection is unavailable.');
    const receipt = await personal.ask(input);
    if (active.current !== personal) return;
    lastInbox.set(personal, { scopeKey, agentBinding });
    setResult(prev => startAnswer(prev, { ...receipt, agentBinding, agentHandle: input.agentHandle, question: input.text }));
  }

  const turn = result?.status === 'streaming' ? result.turnRef : null;
  useEffect(() => {
    if (!personal || !result || !turn) return;
    const controller = new AbortController();
    const { signal } = controller;
    const input = { workSessionRef: result.workSessionRef, afterSeq: result.afterSeq };
    async function observe(client: PersonalClient) {
      for await (const event of client.watchInbox(input, { signal })) {
        if (signal.aborted) return;
        if (event.turnRef !== turn) continue;
        setResult(prev => prev?.turnRef === turn ? applyEvent(prev, event) : prev);
        if (event.type !== 'text_delta' && event.type !== 'user_message') return;
      }
      if (!signal.aborted) throw new Error('Answer stream ended.');
    }
    void observe(personal).catch(error => {
      // Closing the DataChannel can reject this read before React has
      // detached the old scope. Only a turn event ends the answer on disconnect.
      if (signal.aborted || error?.reasonCode === 'SDK_RUNTIME_REMOTE_UNAVAILABLE') return;
      setResult(prev => prev?.turnRef === turn ? { ...prev, status: 'failed', reasonCode: error?.reasonCode } : prev);
    });
    return () => controller.abort();
  }, [personal, turn, scopeKey]);

  async function stop() {
    if (personal && result?.status === 'streaming') {
      await personal.stopAnswer({ workSessionRef: result.workSessionRef, turnRef: result.turnRef });
    }
  }
  function dismiss() {
    if (personal && result) lastInbox.set(personal, { scopeKey, agentBinding: result.agentBinding, dismissed: result.turnRef });
    setResult(null);
  }
  const partner = result && partners.find(item => item.agentBinding === result.agentBinding);
  const answer = result && partner?.agentHandle ? { ...result, agentHandle: partner.agentHandle } : result;
  return { answer, ask, stop, dismiss };
}
