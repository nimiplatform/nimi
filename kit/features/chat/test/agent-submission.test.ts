import { describe, expect, it } from 'vitest';
import { asNimiError, NIMI_LOCAL_OUTCOME_UNCERTAIN_ACTION_HINT, NIMI_OUTCOME_UNCERTAIN_ACTION_HINT } from '@nimiplatform/kit/core/sdk-contract';
import { createAgentComposerPersistence, type AgentPendingSubmission } from '../src/headless/local-app-conversation-draft.js';
import { agentSubmissionRejection, isUncertainAgentSubmissionError } from '../src/headless/local-app-conversation-submission.js';

const request = { requestId: 'request-a', conversationAnchorId: 'anchor', text: 'question', artifactIds: [] };

it('uses direct Runtime and protected App refusals, never infers rejection from diagnostic text', () => {
  for (const reasonCode of ['AGENT_BUSY', 'agent-busy', 'ai-config-not-found', 'AI_CONFIG_NOT_FOUND']) {
    expect(agentSubmissionRejection({ reasonCode })).toBe(reasonCode.toUpperCase().replaceAll('-', '_'));
  }
  const diagnostic = new Error('AGENT_BUSY: acknowledgement missing');
  for (const reason of [
    diagnostic, asNimiError(diagnostic), { reasonCode: 'AGENT_UNAVAILABLE' },
    { reasonCode: 'agent-busy', interruption: { cause: 'unspecified', resubmitDisposition: 'outcome-uncertain' } },
    { reasonCode: 'AI_CONFIG_NOT_FOUND', actionHint: NIMI_OUTCOME_UNCERTAIN_ACTION_HINT },
    { reasonCode: 'AGENT_BUSY', details: { route: 'local', outcomeStatus: 'unknown' } },
  ]) expect(agentSubmissionRejection(reason)).toBeUndefined();
  expect(isUncertainAgentSubmissionError({ actionHint: NIMI_OUTCOME_UNCERTAIN_ACTION_HINT })).toBe(true);
  expect(isUncertainAgentSubmissionError({ actionHint: NIMI_LOCAL_OUTCOME_UNCERTAIN_ACTION_HINT })).toBe(true);
  expect(isUncertainAgentSubmissionError({ details: { route: 'local', outcomeStatus: 'unknown' } })).toBe(true);
  expect(isUncertainAgentSubmissionError({ reasonCode: 'AGENT_BUSY' })).toBe(false);
});

function composer() {
  let change = () => {};
  let failure = false;
  let pending: AgentPendingSubmission | null = null;
  const draft = { current: request.text, revision: 1 };
  const writes: unknown[] = [];
  const persistence = createAgentComposerPersistence({
    agentBinding: 'agent_binding_' + 'a'.repeat(43), draft, isCurrent: () => true,
    subscribe: listener => { change = listener; return () => {}; },
    onState: () => {}, onRestored: () => {}, onSubmission: next => { pending = next; },
    storage: {
      readJson: async () => ({ value: { version: 1, draft: '', submission: null }, sizeBytes: 1 }),
      writeJson: async (_path, value) => {
        writes.push(structuredClone(value));
        if (failure) throw new Error('disk unavailable');
        return { value, sizeBytes: 1 };
      },
    },
  });
  return {
    persistence, writes, pending: () => pending,
    failWrites: () => { failure = true; },
    edit(text: string) { draft.current = text; draft.revision++; change(); },
  };
}

describe('partner draft and request persistence', () => {
  it.each(['while saving', 'after saving'])('persists identical text typed again %s the original request', async timing => {
    const { persistence, writes, edit } = composer();
    await persistence.ready;
    const saved = persistence.prepare(request);
    if (timing === 'after saving') await saved;
    edit(request.text);
    await saved;
    await persistence.flush();
    expect(writes.at(-2)).toMatchObject({ draft: '', submission: request });
    expect(writes.at(-1)).toMatchObject({ draft: request.text, submission: request });
    await persistence.acknowledge(request.requestId);
    expect(writes.at(-1)).toMatchObject({ draft: request.text, submission: null });
    persistence.close();
  });

  it('does not rewrite the pending request when clearing only its submitted text', async () => {
    const { persistence, writes, edit } = composer();
    await persistence.ready;
    await persistence.prepare(request);
    const count = writes.length;
    edit('');
    await persistence.flush();
    expect(writes).toHaveLength(count);
    expect(writes.at(-1)).toMatchObject({ draft: '', submission: request });
    persistence.close();
  });

  it('saves a request prepared just as a previous draft write completes', async () => {
    const { persistence, writes, edit } = composer();
    await persistence.ready;
    edit('edited');
    await Promise.resolve();
    const next = { ...request, text: 'edited' };
    await persistence.prepare(next);
    expect(writes.at(-1)).toMatchObject({ draft: '', submission: next });
    persistence.close();
  });

  it('finishes an acknowledgement that arrives at the end of a newer draft write', async () => {
    const { persistence, writes, pending, edit } = composer();
    await persistence.ready;
    await persistence.prepare(request);
    edit('new draft');
    await Promise.resolve();
    await persistence.acknowledge(request.requestId);
    expect(pending()).toBeNull();
    expect(writes.at(-1)).toMatchObject({ draft: 'new draft', submission: null });
    persistence.close();
  });

  it('does not retry a failed joined write or report a prepared request', async () => {
    const { persistence, writes, pending, edit, failWrites } = composer();
    await persistence.ready;
    failWrites();
    const before = writes.length;
    edit('edited');
    await Promise.resolve();
    await expect(persistence.prepare({ ...request, text: 'edited' })).rejects.toThrow(/not been sent/);
    expect(writes).toHaveLength(before + 1);
    expect(pending()).toBeNull();
    persistence.close();
  });

  it('clears an aborted submission from storage and restores consumed quoteDraft even if persistence closes while writeJson is in flight', async () => {
    const stored = new Map<string, { version: number; draft: string; quoteDraft: unknown; submission: null }>();
    let releaseWrite!: () => void;
    let blocked = false;
    const draft = { current: 'kept draft', revision: 1 };
    const quoteInput = { sourceMessageId: 'msg-1', format: 'nimi.quote-text.v1' as const, startByte: 0, endByte: 5 };
    const initialQuote = {
      conversationAnchorId: request.conversationAnchorId,
      input: quoteInput,
      preview: { text: 'hello', sourceRole: 'assistant' as const, sourcePartial: false },
    };
    const quoteDraft = { current: initialQuote, revision: 2 };
    const binding = 'agent_binding_' + 'b'.repeat(43);
    const path = `agent-chat/drafts/${binding}.json`;
    stored.set(path, { version: 1, draft: 'kept draft', quoteDraft: initialQuote, submission: null });
    const persistence = createAgentComposerPersistence({
      agentBinding: binding,
      draft,
      quoteDraft,
      isCurrent: () => true,
      subscribe: () => () => {},
      onState: () => {},
      onRestored: () => {},
      storage: {
        readJson: async (key) => ({ value: structuredClone(stored.get(key) ?? null) as never, sizeBytes: 1 }),
        writeJson: async (key, value) => {
          const cloned = structuredClone(value);
          if (cloned && typeof cloned === 'object' && !Array.isArray(cloned) && 'submission' in cloned && cloned.submission && !blocked) {
            blocked = true;
            await new Promise<void>((resolve) => { releaseWrite = resolve; });
          }
          stored.set(key, cloned as { version: number; draft: string; quoteDraft: unknown; submission: null });
          return { value: cloned, sizeBytes: 1 };
        },
      },
    });
    await persistence.ready;
    const controller = new AbortController();
    const preparePromise = persistence.prepare(
      { ...request, requestId: 'voice-cancelled-1', text: 'spoken text', quote: quoteInput },
      { preserveDraft: true, quoteRevision: 2, signal: controller.signal },
    );
    await Promise.resolve();
    expect(blocked).toBe(true);
    controller.abort('cancelled');
    persistence.close();
    releaseWrite();
    await preparePromise;
    expect(stored.get(path)).toMatchObject({ draft: 'kept draft', quoteDraft: initialQuote, submission: null });
  });
});
