import { describe, expect, it } from 'vitest';
import { createNimiLocalAppTextModel } from '@nimiplatform/sdk/ai';
import { createAppBusinessServices } from '../src/main/app-business-services.js';
import type { NimiElectronLocalAppHost } from '../src/main/local-app-host.js';

describe('App-owned Node services on the existing protected Host', () => {
  it('preserves the digest for conditional asset replacement and propagates a commit conflict without retrying', async () => {
    const path = 'designs/draft.json';
    const digest = 'sha256:' + 'a'.repeat(64);
    const opened: unknown[] = [];
    const aborted: string[] = [];
    let conflict = false;
    const conflictError = Object.assign(new Error('Asset changed'), { reasonCode: 'content-conflict' });
    const owner = createAppBusinessServices({
      assetWriteOpen: async (input: unknown) => { opened.push(input); return { streamId: 'stream' }; },
      assetWriteChunk: async () => ({ accepted: true }),
      assetWriteCommit: async () => {
        if (conflict) throw conflictError;
        return { relativePath: path, mediaType: 'application/json', sizeBytes: 2, sha256: digest,
          createdAt: '2026-09-12T00:00:00Z', updatedAt: '2026-09-12T00:00:00Z' };
      },
      assetWriteAbort: async ({ streamId }: {streamId: string}) => { aborted.push(streamId); return { aborted: true }; },
    } as unknown as NimiElectronLocalAppHost);
    const input = { relativePath: path, body: new Uint8Array([123, 125]), mediaType: 'application/json' };
    const metadata = { relativePath: path, mediaType: input.mediaType, overwrite: false };
    try {
      await owner.services.storage.assets.write(input);
      await owner.services.storage.assets.write({ ...input, expectedSha256: digest });
      conflict = true;
      await expect(owner.services.storage.assets.write({ ...input, expectedSha256: digest })).rejects.toBe(conflictError);
      expect(opened).toEqual([metadata, { ...metadata, expectedSha256: digest }, { ...metadata, expectedSha256: digest }]);
      expect(aborted).toEqual(['stream']);
    } finally {
      owner.close();
    }
  });
  it('projects the public preset voice query to the native Host input without App-owned selectors', async () => {
    const requests: unknown[] = [];
    const voices = [{ voiceId: 'serena', name: 'Serena', supportedLangs: ['en', 'zh'] }];
    const owner = createAppBusinessServices({
      aiConfigLocalOptions: async (input: Record<string, unknown>) => {
        requests.push(input);
        // NativeAIConfigLocalOptionsInput requires this string even for the
        // owner-free SDK query, whose only public field is kind.
        if (typeof input.capabilityContract !== 'string') throw new TypeError('Missing native capabilityContract');
        return { kind: 'preset-voices', options: voices, truncated: false };
      },
    } as unknown as NimiElectronLocalAppHost);
    await expect(owner.services.aiConfig.listOptions({ kind: 'preset-voices' })).resolves.toEqual({
      kind: 'preset-voices', options: voices, truncated: false,
    });
    expect(requests).toEqual([{ kind: 'preset-voices', capabilityContract: '', search: '' }]);
    owner.close();
  });

  it('preserves AIConfig option scopes and an explicit search while filling an omitted search', async () => {
    const requests: unknown[] = [];
    const owner = createAppBusinessServices({
      aiConfigLocalOptions: async (input: Record<string, unknown>) => {
        requests.push(input);
        return { kind: input.kind, options: [], truncated: false };
      },
    } as unknown as NimiElectronLocalAppHost);
    await owner.services.aiConfig.listOptions({ kind: 'local-loadouts', capabilityContract: 'audio.synthesize' });
    await owner.services.aiConfig.listOptions({ kind: 'cloud-connectors', capabilityContract: 'audio.synthesize', search: 'speech' });
    await owner.services.aiConfig.listOptions({ kind: 'cloud-targets', capabilityContract: 'audio.synthesize', connectorRef: 'connector-1' });
    await owner.services.aiConfig.listOptions({ kind: 'external-executors', capabilityContract: 'image.generate' });
    await owner.services.aiConfig.listOptions({ kind: 'external-targets', capabilityContract: 'image.generate', executorRef: 'executor-1', search: 'sdxl' });
    expect(requests).toEqual([
      { kind: 'local-loadouts', capabilityContract: 'audio.synthesize', search: '' },
      { kind: 'cloud-connectors', capabilityContract: 'audio.synthesize', search: 'speech' },
      { kind: 'cloud-targets', capabilityContract: 'audio.synthesize', connectorRef: 'connector-1', search: '' },
      { kind: 'external-executors', capabilityContract: 'image.generate', search: '' },
      { kind: 'external-targets', capabilityContract: 'image.generate', executorRef: 'executor-1', search: 'sdxl' },
    ]);
    owner.close();
  });

  it('preserves generic action identity through submit and pure lookup', async () => {
    const calls: unknown[] = [];
    const job = { jobId: 'locate-job', scenarioType: 'vision-locate', status: 'submitted', submissionOutcome: 'not-dispatched',
      progressPercent: 0, progressCurrentStep: 0, progressTotalSteps: 0, reasonCode: '', reasonDetail: '',
      artifacts: [], traceId: '', createdAt: null, updatedAt: null, transcriptionText: '' };
    const owner = createAppBusinessServices({
      scenarioJobSubmit: async (input: unknown) => { calls.push(['submit', input]); return { job }; },
      scenarioJobGet: async (input: unknown) => { calls.push(['get', input]); return { job, asset: null, voiceReference: null }; },
    } as unknown as NimiElectronLocalAppHost);
    const spec = { type: 'vision-locate' as const, imageArtifactId: 'image-input', query: 'center', geometry: 'point' as const };
    await owner.services.ai.scenarioJobs.submit(spec, { clientSubmissionId: 'locate-action' });
    await owner.services.ai.scenarioJobs.lookupSubmission('locate-action');
    expect(calls).toEqual([['submit', { spec, timeoutMs: 0, clientSubmissionId: 'locate-action' }], ['get', { clientSubmissionId: 'locate-action' }]]);
    owner.close();
  });
  it('permanently retires captured services, rejects late reads and permits only a new owner to read the fresh scope', async () => {
    let finish!: (value: Record<string, unknown>) => void;
    let reads = 0; let writes = 0;
    const host = {
      storageReadJson: async () => { if (++reads === 1) return new Promise<Record<string, unknown>>(resolve => { finish = resolve; }); return { value: { account: 'B' }, sizeBytes: 15 }; },
      storageWriteJson: async () => { writes++; return { value: {}, sizeBytes: 2 }; },
    } as unknown as NimiElectronLocalAppHost;
    const old = createAppBusinessServices(host); const captured = old.services;
    const pending = captured.storage.readJson('saved.json');
    const rejected = expect(pending).rejects.toMatchObject({ reasonCode: 'session-invalid' });
    old.close();
    const fresh = createAppBusinessServices(host);
    await expect(captured.storage.readJson('saved.json')).rejects.toMatchObject({ reasonCode: 'session-invalid' });
    await expect(captured.storage.writeJson('saved.json', {})).rejects.toMatchObject({ reasonCode: 'session-invalid' });
    finish({ value: { account: 'A' }, sizeBytes: 15 }); await rejected;
    await expect(fresh.services.storage.readJson('saved.json')).resolves.toEqual({ value: { account: 'B' }, sizeBytes: 15 });
    expect(reads).toBe(2); expect(writes).toBe(0);
    fresh.close();
  });
  it('drops old work and provider results when the protected session changes', async () => {
    let finishWork!: (value: Record<string, unknown>) => void;
    let finishProvider!: (value: Record<string, unknown>) => void;
    const owner = createAppBusinessServices({
      agentWorkStart: () => new Promise(resolve => { finishWork = resolve; }),
      integrationPollProvider: () => new Promise(resolve => { finishProvider = resolve; }),
    } as unknown as NimiElectronLocalAppHost);
    const work = owner.services.agentWork.start({
      agentHandle: `agent_ref_${'a'.repeat(43)}` as never,
      requestId: 'request-1', prompt: 'Analyze.',
      work: { workId: 'work-1', instructions: '', sources: [], tools: [] },
    });
    const poll = owner.services.integration.pollProvider({ waitMs: 25000 });
    const rejectedWork = expect(work).rejects.toMatchObject({ reasonCode: 'session-invalid' });
    const rejectedPoll = expect(poll).rejects.toMatchObject({ reasonCode: 'session-invalid' });
    owner.invalidate();
    finishWork({ executionId: 'old-execution' });
    finishProvider({ calls: [{ callId: 'late-call' }], canceledCallIds: [] });
    await Promise.all([rejectedWork, rejectedPoll]);
    owner.close();
  });

  it('finishes an asset read without closing an EOF-retired Host resource', async () => {
    let next = 0;
    let closes = 0;
    const owner = createAppBusinessServices({
      assetReadOpen: async () => ({ streamId: 'read-1',
        asset: { relativePath: 'audio/result.wav', mediaType: 'audio/wav', sizeBytes: 3,
          sha256: `sha256:${'a'.repeat(64)}`, createdAt: '2026-09-12T00:00:00Z', updatedAt: '2026-09-12T00:00:00Z' },
        range: { offset: 0, length: 3, totalSize: 3 } }),
      assetReadNext: async () => next++ === 0
        ? { completed: false, bodyChunk: new Uint8Array([1, 2, 3]) }
        : { completed: true },
      // Scoped Host ownership retires the stream when next returns EOF.
      assetReadClose: async () => { closes++; throw new Error('not-found'); },
    } as unknown as NimiElectronLocalAppHost);
    const read = await owner.services.storage.assets.read({ relativePath: 'audio/result.wav' });
    const received: number[] = [];
    for await (const chunk of read.body) received.push(...chunk);
    expect(received).toEqual([1, 2, 3]);
    owner.invalidate();
    owner.close();
    expect(closes).toBe(0);
  });

  it('does not close a subscription whose Host has already returned EOF', async () => {
    let closes = 0;
    const owner = createAppBusinessServices({
      scenarioJobSubscribe: async () => ({ streamId: 'job-stream-1' }),
      scenarioJobStreamNext: async () => ({ completed: true }),
      scenarioJobStreamClose: async () => { closes++; throw new Error('not-found'); },
    } as unknown as NimiElectronLocalAppHost);
    const subscription = await owner.services.ai.scenarioJobs.subscribe('job-1');
    const events = [];
    for await (const event of subscription) events.push(event);
    await subscription.cancel();
    owner.close();
    expect(events).toEqual([]);
    expect(closes).toBe(0);
  });

  it('maps SDK asset move paths to the native Host contract', async () => {
    const requests: unknown[] = [];
    const owner = createAppBusinessServices({
      assetMove: async (input: unknown) => {
        requests.push(input);
        return { relativePath: 'saved/result.json', mediaType: 'application/json', sizeBytes: 2,
          sha256: `sha256:${'a'.repeat(64)}`, createdAt: '2026-09-12T00:00:00Z', updatedAt: '2026-09-12T00:00:00Z' };
      },
    } as unknown as NimiElectronLocalAppHost);
    await owner.services.storage.assets.move({ from: 'draft/result.json', to: 'saved/result.json' });
    expect(requests).toEqual([{ fromRelativePath: 'draft/result.json', toRelativePath: 'saved/result.json', overwrite: false }]);
    owner.close();
  });

  it('uses the common model binding and preserves complete ordered tool output', async () => {
    const requests: unknown[] = [];
    let closed = 0;
    const events = [
      { type: 'delta', sequence: '1', traceId: 'trace-1', itemIndex: 0, text: 'Searching.' },
      { type: 'tool-call', sequence: '2', traceId: 'trace-1', itemIndex: 1, toolCall: { id: 'call-1', name: 'search', arguments: { subject: 'trees' } } },
      { type: 'completed', sequence: '3', traceId: 'trace-1', finishReason: 'tool-calls' },
    ];
    const owner = createAppBusinessServices({
      textTurnSubscribe: async (input: unknown) => { requests.push(input); return { streamId: 's-1' }; },
      textTurnStreamNext: async () => events.length ? { completed: false, event: events.shift() } : { completed: true },
      textTurnStreamClose: async () => { closed++; return { closed: true }; },
    } as unknown as NimiElectronLocalAppHost);
    const model = createNimiLocalAppTextModel(owner.services.ai);
    const result = await model.generateText({
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Find sources.' }] }],
      tools: [{ name: 'search', inputSchema: { type: 'object', properties: { subject: { type: 'string' } } } }],
    });
    expect(result.finishReason).toBe('tool-calls');
    expect(result.outputItems).toEqual([
      { type: 'text', text: 'Searching.' },
      { type: 'tool-call', toolCall: { id: 'call-1', name: 'search', arguments: { subject: 'trees' } } },
    ]);
    expect(requests).toHaveLength(1);
    expect(closed).toBe(0); // The Host already retired this stream when it returned EOF.
    owner.close();
  });

  it('cancels a model request while the protected stream is waiting', async () => {
    let finishNext!: (value: { completed: true }) => void;
    let entered!: () => void;
    const waiting = new Promise<void>((resolve) => { entered = resolve; });
    let closes = 0;
    const owner = createAppBusinessServices({
      textTurnSubscribe: async () => ({ streamId: 's-1' }),
      textTurnStreamNext: () => { entered(); return new Promise((resolve) => { finishNext = resolve; }); },
      textTurnStreamClose: async () => { closes++; finishNext({ completed: true }); return { closed: true }; },
    } as unknown as NimiElectronLocalAppHost);
    const signal = new AbortController();
    const result = createNimiLocalAppTextModel(owner.services.ai).generateText({
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Find sources.' }] }], signal: signal.signal,
    });
    const rejected = expect(result).rejects.toThrow();
    await waiting;
    signal.abort();
    await rejected;
    expect(closes).toBe(1);
    owner.close();
  });

  it('stops a pending asset write at session invalidation before it can publish a commit', async () => {
    let finishChunk!: () => void;
    let entered!: () => void;
    const waiting = new Promise<void>((resolve) => { entered = resolve; });
    let commits = 0;
    let aborts = 0;
    const owner = createAppBusinessServices({
      assetWriteOpen: async () => ({ streamId: 'write-1' }),
      assetWriteChunk: () => { entered(); return new Promise((resolve) => { finishChunk = () => resolve({ accepted: true }); }); },
      assetWriteCommit: async () => { commits++; throw new Error('old write must not commit'); },
      assetWriteAbort: async () => { aborts++; return { closed: true }; },
    } as unknown as NimiElectronLocalAppHost);
    const write = owner.services.storage.assets.write({ relativePath: 'research/body.json', body: new Uint8Array([1, 2, 3]) });
    const rejected = expect(write).rejects.toMatchObject({ reasonCode: 'session-invalid' });
    await waiting;
    owner.invalidate();
    finishChunk();
    await rejected;
    expect(commits).toBe(0);
    expect(aborts).toBe(1);
    owner.close();
    await expect(owner.services.storage.readJson('config.json')).rejects.toMatchObject({ reasonCode: 'session-invalid' });
  });

  describe('synchronous Scenario call control', () => {
    const decideSpec = {
      type: 'text-decide' as const,
      state: { json: { hand: ['A', 'K'], pot: 12 } },
      questions: [
        { id: 'bet', instructions: { text: 'Choose the action.' }, kind: 'choice' as const, candidates: [{ id: 'fold' }, { id: 'call' }] },
      ],
    };
    const decision = {
      output: { type: 'text-decide', answers: [{ questionId: 'bet', kind: 'choice', selectedCandidateId: 'call',
        probabilities: [{ candidateId: 'fold', probability: 0.25 }, { candidateId: 'call', probability: 0.75 }] }] },
      traceId: 'trace-bet',
    };

    it('carries the canonical text decision, caller deadline and signal to the Host', async () => {
      const requests: Array<{ input: unknown; signal?: AbortSignal }> = [];
      const owner = createAppBusinessServices({
        scenarioExecute: async (input: unknown, options?: { signal?: AbortSignal }) => {
          requests.push({ input, signal: options?.signal });
          return decision;
        },
      } as unknown as NimiElectronLocalAppHost);
      await expect(owner.services.ai.scenario.execute(decideSpec, { timeoutMs: 4_000 })).resolves.toEqual(decision);
      expect(requests).toHaveLength(1);
      expect(requests[0]?.input).toEqual({
        spec: { type: 'text-decide', state: { json: '{"hand":["A","K"],"pot":12}' }, questions: decideSpec.questions },
        timeoutMs: 4_000,
      });
      expect(requests[0]?.signal?.aborted).toBe(false);
      owner.close();
    });

    it('settles an abort as the typed canceled failure and drops the Host call', async () => {
      let hostSignal: AbortSignal | undefined;
      let finish: ((value: unknown) => void) | undefined;
      const owner = createAppBusinessServices({
        scenarioExecute: (_input: unknown, options?: { signal?: AbortSignal }) => {
          hostSignal = options?.signal;
          return new Promise((resolve) => { finish = resolve; });
        },
      } as unknown as NimiElectronLocalAppHost);
      const controller = new AbortController();
      const pending = owner.services.ai.scenario.execute(decideSpec, { signal: controller.signal });
      await Promise.resolve();
      controller.abort();
      await expect(pending).rejects.toMatchObject({ reasonCode: 'OPERATION_ABORTED', source: 'sdk' });
      expect(hostSignal?.aborted).toBe(true);
      finish?.(decision);
      owner.close();
    });

    it('settles an elapsed caller deadline as a typed timeout without invalidating the services', async () => {
      let calls = 0;
      const owner = createAppBusinessServices({
        scenarioExecute: (_input: unknown, options?: { signal?: AbortSignal }) => {
          calls += 1;
          if (calls > 1) return Promise.resolve(decision);
          return new Promise((_resolve, reject) => {
            options?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('canceled'), { reasonCode: 'canceled' })));
          });
        },
      } as unknown as NimiElectronLocalAppHost);
      await expect(owner.services.ai.scenario.execute(decideSpec, { timeoutMs: 15 })).rejects.toMatchObject({ reasonCode: 'OPERATION_TIMEOUT' });
      await expect(owner.services.ai.scenario.execute(decideSpec)).resolves.toEqual(decision);
      owner.close();
    });

    it('cancels every outstanding call on invalidation', async () => {
      const signals: AbortSignal[] = [];
      const owner = createAppBusinessServices({
        scenarioExecute: (_input: unknown, options?: { signal?: AbortSignal }) => {
          if (options?.signal) signals.push(options.signal);
          return new Promise((_resolve, reject) => {
            options?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('canceled'), { reasonCode: 'canceled' })));
          });
        },
      } as unknown as NimiElectronLocalAppHost);
      const first = owner.services.ai.scenario.execute(decideSpec);
      const second = owner.services.ai.scenario.execute({ type: 'text-embed', inputs: ['hello'] }, { timeoutMs: 60_000 });
      await Promise.resolve();
      owner.invalidate();
      await expect(first).rejects.toMatchObject({ reasonCode: 'session-invalid' });
      await expect(second).rejects.toMatchObject({ reasonCode: 'session-invalid' });
      expect(signals.map((signal) => signal.aborted)).toEqual([true, true]);
      owner.close();
    });
  });
});
