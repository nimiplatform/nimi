import { describe, expect, it } from 'vitest';
import { asNimiError, NIMI_OUTCOME_UNCERTAIN_ACTION_HINT } from '@nimiplatform/kit/core/sdk-contract';
import { createAgentComposerPersistence, type AgentPendingSubmission } from '../src/headless/local-app-conversation-draft.js';
import { agentSubmissionRejection } from '../src/headless/local-app-conversation-submission.js';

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
});
