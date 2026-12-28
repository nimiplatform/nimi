import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { resolveObjectURL } from 'node:buffer';
import { integrationTools } from '../dist-electron/integration-tools.js';
import {
  ambiguousTarget,
  loadDeliveries,
  loadReceipts,
  loadPendingDeliveries,
  observeCall,
  receiptChoices,
  requireReceipt,
  runOperation,
  saveDelivery,
  savePendingDelivery,
  settlePendingDelivery,
} from '../dist-electron/shared/transfer.js';
import {
  extensionForMediaType,
  isPreviewableImageMediaType,
  mediaTypeForFileName,
} from '../dist-electron/shared/media-types.js';
import {
  attachmentSummary,
  composeRequest,
  createSessionDrafts,
  emptyDraft,
} from '../src/product/session-drafts.ts';
import { localAttachments, publishWorkspaceFile } from '../dist-electron/session-files.js';
const signal = new AbortController().signal;
test('private copies have distinct, visible numbers and never read or name a workspace path', async () => {
  const picks = localAttachments(() => assert.fail('private copy touched the workspace'));
  const first = Uint8Array.of(1, 2),
    second = Uint8Array.of(3, 4);
  const a = picks.select({ ref: 'hidden-a', name: 'same.csv' }, first, true);
  const b = picks.select({ ref: 'hidden-b', name: 'same.csv' }, second, true);
  first.fill(0);
  assert.notEqual(picks.label(a.attachmentId), picks.label(b.attachmentId));
  const text = composeRequest({ ...emptyDraft(), text: 'inspect', files: [a, b] });
  assert.doesNotMatch(text, /workspaceFile|hidden-/);
  assert.deepEqual(attachmentSummary(text).names, ['#1 · same.csv', '#2 · same.csv']);
  assert.deepEqual([...(await picks.snapshot(a.attachmentId)).bytes], [1, 2]);
  // Releasing one private copy frees its quota and prevents snapshotting it while keeping other picks intact.
  const hugeA = new Uint8Array(32 * 1024 * 1024);
  const hugeB = new Uint8Array(32 * 1024 * 1024);
  const limited = localAttachments(() => assert.fail('private copy touched the workspace'));
  const big1 = limited.select({ ref: 'big-1', name: 'a.bin' }, hugeA, true);
  const big2 = limited.select({ ref: 'big-2', name: 'b.bin' }, hugeB, true);
  assert.throws(() => limited.select({ ref: 'big-3', name: 'c.bin' }, Uint8Array.of(9), true), /64 MiB/);
  assert.equal(limited.release(big1.attachmentId), true);
  await assert.rejects(limited.snapshot(big1.attachmentId), /select/i);
  const big3 = limited.select({ ref: 'big-3', name: 'c.bin' }, hugeA, true);
  assert.equal(limited.label(big3.attachmentId)?.includes('c.bin'), true);
  assert.equal(limited.label(big2.attachmentId)?.includes('b.bin'), true);
  picks.clear();
  await assert.rejects(picks.snapshot(b.attachmentId), /again|select/i);
});
test('draft folder change detaches relative paths but leaves text and the original file intact', async () => {
  let saved;
  const drafts = createSessionDrafts({
    client: {
      storage: {
        writeJson: async (k, d) => {
          saved = d;
        },
      },
    },
    signal,
  });
  const original = { ...emptyDraft(), text: 'please compare', files: [{ ref: 'file.zip', name: 'file.zip' }] };
  drafts.put('work', original);
  await drafts.detachForWorkspaceChange('work');
  assert.notEqual(saved.requestId, original.requestId);
  assert.equal(saved.text, original.text);
  assert.deepEqual(saved.files, []);
  assert.equal(original.files.length, 1);
  const zip = await publishWorkspaceFile(
    { write: async (r) => ({ mediaType: r.mediaType, sha256: 'test' }) },
    'main',
    'file.ZIP',
    signal,
    async () => Uint8Array.of(1),
    () => {}
  );
  assert.equal(zip.source.mediaType, 'application/zip');
});

function sample() {
  const op = {
    name: 'compute',
    effect: 'write',
    inputSchemaJson: '{}',
    outputSchemaJson: '{}',
    files: { minInputs: 2, maxInputs: 2, inputMediaType: 'text/csv', outputMediaType: 'application/pdf' },
  };
  const target = {
    available: true,
    targetRef: 'chosen',
    integrationId: 'files',
    displayName: 'Analysis',
    operations: [op],
    permittedOperations: [op.name],
  };
  const calls = [],
    records = new Map();
  const digest = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
  const assets = {
    async write({ relativePath, body, mediaType, overwrite, expectedSha256 }) {
      const bytes = [];
      for await (const part of body) bytes.push(...part);
      const previous = records.get(relativePath);
      if (expectedSha256 !== undefined) {
        assert.ok(!overwrite);
        if (!previous || expectedSha256 !== digest(previous.bytes))
          throw Object.assign(Error('Changed asset.'), { code: 'content-conflict' });
      } else if (previous && !overwrite) throw Error('ALREADY_EXISTS');
      records.set(relativePath, { bytes: Uint8Array.from(bytes), mediaType });
      return this.stat(relativePath);
    },
    async move({ from, to }) {
      if (records.has(to)) throw Error('ALREADY_EXISTS');
      if (!records.has(from)) throw Object.assign(Error('Missing asset.'), { code: 'not-found' });
      records.set(to, records.get(from));
      records.delete(from);
      return this.stat(to);
    },
    async remove(path) {
      records.delete(path);
    },
    async stat(path) {
      if (!records.has(path)) throw Object.assign(Error('Missing asset.'), { code: 'not-found' });
      const { bytes, mediaType } = records.get(path);
      return { mediaType, sizeBytes: bytes.length, sha256: digest(bytes) };
    },
    async list({ prefix }) {
      return {
        assets: [...records.keys()]
          .filter((k) => k.startsWith(prefix))
          .map((relativePath) => ({ relativePath })),
        nextCursor: '',
      };
    },
    async read({ relativePath }) {
      const record = records.get(relativePath);
      return { asset: await this.stat(relativePath), body: [record.bytes] };
    },
  };
  const client = {
    listCatalog: async () => [target],
    async invoke(request) {
      calls.push(request);
      assert.deepEqual(
        request.files.inputs.map((m) => records.get(m.relativePath).bytes[0]),
        [2, 1]
      );
      records.set(request.files.outputPath, {
        bytes: Uint8Array.of(37, 80, 68, 70),
        mediaType: 'application/pdf',
      });
      return {
        callId: randomUUID(),
        targetRef: target.targetRef,
        operation: op.name,
        status: 'completed',
        receivedInputs: 2,
        resultJson: '{"ok":true}',
      };
    },
  };
  const files = [2, 1].map((i) => ({
    label: '#' + i + ' same.csv',
    bytes: Uint8Array.of(i),
    mediaType: 'text/csv',
  }));
  const run = () => runOperation(client, assets, 'main', target, op, {}, files, signal, () => {}, () => {});
  return { client, assets, records, calls, run, files, op, target };
}

test('direct calls use one ordered invocation, verify delivery, reopen in the original session without a catalog', async () => {
  const { client, assets, run, calls } = sample();
  const scope = { client: { storage: { assets } } };
  const { entry, call } = await run();
  assert.equal(calls.length, 1);
  await assert.rejects(saveDelivery(assets, 'main', entry, { ...call, operation: 'changed' }), /mismatch/);
  await assert.rejects(saveDelivery(assets, 'main', entry, { ...call, receivedInputs: 1 }), /Incomplete/);
  await assert.rejects(
    saveDelivery(assets, 'main', entry, { ...call, resultJson: '' }),
    /Missing operation result/
  );
  await saveDelivery(assets, 'main', entry, call);
  client.listCatalog = async () => {
    throw Error('offline');
  };
  assert.deepEqual((await loadDeliveries(scope.client.storage.assets, 'main', signal))[0].files, [
    '#2 same.csv',
    '#1 same.csv',
  ]);
  assert.deepEqual(await loadDeliveries(scope.client.storage.assets, randomUUID(), signal), []);
});

test('no delivery for an ambiguous grant, changed format or withdrawn access', async () => {
  const { client, run, records, calls, target, op } = sample();
  for (const items of [
    [target, { ...target, targetRef: 'other' }],
    [{ ...target, permittedOperations: [] }],
    [{ ...target, operations: [{ ...op, files: { ...op.files, outputMediaType: 'image/png' } }] }],
  ]) {
    client.listCatalog = async () => items;
    await assert.rejects(run(), /permission/);
    assert.equal(calls.length, 0);
    assert.equal(records.size, 0);
  }
});

test('partner uses the same unseen operation, exact attachment order, approval and receipt scope', async () => {
  const { client, assets, calls, files, target, op } = sample();
  const picks = localAttachments(() => assert.fail('read private attachment from disk'));
  const attachmentIds = files.map(
    (f) => picks.select({ ref: 'hidden', name: 'same.csv' }, f.bytes, true).attachmentId
  );
  const args = { targetRef: target.targetRef, operation: op.name, input: {}, attachmentIds };
  const approved = [];
  const open = () =>
    integrationTools(client, signal, (id, parameters) => approved.push([id, parameters]), {
      id: 'main',
      assets,
      picks,
    }).tools;
  const tools = open();
  const invoke = (input) =>
    tools.find((t) => t.name === 'invoke_nimi_integration').execute(input, { callId: 'approval' }, {});
  const discovered = await tools.find((t) => t.name === 'find_nimi_integrations').execute({}, {}, {});
  assert.deepEqual(JSON.parse(discovered.output[0].text).items[0].files, op.files);
  await assert.rejects(invoke({ ...args, attachmentIds: [attachmentIds[1], randomUUID()] }), /session/);
  const result = await invoke(args);
  assert.deepEqual(approved, [['approval', args]]);
  assert.equal(calls.length, 1);
  assert.equal(JSON.parse(result.output[0].text).attachmentSource, target.displayName);
  await assert.rejects(
    open()
      .find((t) => t.name === 'read_nimi_receipt')
      .execute({ callId: result.details.callId }, {}, {}),
    /session/
  );
});

test('lost observation is distinct from rejection and never invokes again', async () => {
  const call = { callId: 'bound', targetRef: 'one', operation: 'lookup', status: 'accepted' };
  const result = await observeCall(
    {
      getCall: async () => {
        throw Error('offline');
      },
    },
    call,
    signal,
    5000
  );
  assert.equal(result.call, call);
  assert.equal(result.unavailable, true);
});

test('only a matching delivery can supply a follow-up identifier to the panel or the partner', async () => {
  const { assets, client, target, run } = sample();
  const { entry, call } = await run();
  const input = { handle: 'abc' };
  const lookup = {
    name: 'lookup',
    effect: 'read',
    inputSchemaJson: JSON.stringify({
      type: 'object',
      properties: { handle: { type: 'string', 'x-receipt-from': entry.operation } },
    }),
  };
  target.operations.push(lookup);
  target.permittedOperations.push(lookup.name);
  await saveDelivery(assets, 'main', entry, { ...call, resultJson: JSON.stringify(input) });
  await requireReceipt(assets, 'main', entry.targetRef, lookup, input, signal);
  await assert.rejects(requireReceipt(assets, 'main', 'another', lookup, input, signal), /work session/);
  await assert.rejects(
    requireReceipt(assets, 'main', entry.targetRef, lookup, { handle: 'guessed' }, signal),
    /work session/
  );
  let sends = 0;
  client.invoke = async () => {
    sends++;
    throw Error('foreign lookup reached provider');
  };
  const tools = integrationTools(client, signal, undefined, { id: randomUUID(), assets }).tools;
  for (const name of ['read_nimi_integration', 'invoke_nimi_integration']) {
    await assert.rejects(
      tools
        .find((t) => t.name === name)
        .execute({ targetRef: entry.targetRef, operation: 'lookup', input }, {}, {}),
      /work session/
    );
  }
  assert.equal(sends, 0);
});

test('a stopped observer cannot accept a late result or start new work', async () => {
  const controller = new AbortController();
  const call = { callId: 'original', targetRef: 'chosen', operation: 'compute', status: 'accepted' };
  const client = {
    getCall: async () => {
      controller.abort();
      return { ...call, status: 'completed' };
    },
  };
  await assert.rejects(observeCall(client, call, controller.signal, 5000), { name: 'AbortError' });
});

test('zero-input no-output file-contract operations omit files instead of sending an empty files object', async () => {
  const { assets, calls } = sample();
  const op = {
    name: 'optional_attach',
    effect: 'write',
    inputSchemaJson: '{}',
    outputSchemaJson: '{}',
    files: { minInputs: 0, maxInputs: 4, inputMediaType: 'image/png', outputMediaType: '' },
  };
  const target = {
    available: true,
    targetRef: 'chosen',
    integrationId: 'files',
    displayName: 'Analysis',
    operations: [op],
    permittedOperations: [op.name],
  };
  const client = {
    listCatalog: async () => [target],
    async invoke(request) {
      calls.push(request);
      assert.equal('files' in request, false, 'empty files object must be omitted');
      return {
        callId: randomUUID(),
        targetRef: target.targetRef,
        operation: op.name,
        status: 'completed',
        receivedInputs: 0,
        resultJson: '{"ok":true}',
      };
    },
  };
  const { call, entry } = await runOperation(client, assets, 'main', target, op, {}, [], signal, () => {}, () => {});
  assert.equal(calls.length, 1);
  assert.equal(call.status, 'completed');
  const { delivery: saved } = await saveDelivery(assets, 'main', entry, call);
  assert.equal(saved.operation, op.name);
});

test('pending deliveries survive observer abort, settle idempotently, and clear on terminal failure', async () => {
  const { assets, records, files, target, op } = sample();
  let outputPath = '';
  let status = 'accepted';
  const callId = randomUUID();
  const observer = new AbortController();
  const client = {
    listCatalog: async () => [target],
    async invoke(request) {
      outputPath = request.files.outputPath;
      return {
        callId,
        targetRef: target.targetRef,
        operation: op.name,
        status: 'accepted',
        receivedInputs: 0,
        resultJson: '',
      };
    },
    async getCall() {
      if (status === 'accepted') {
        observer.abort();
        return { callId, targetRef: target.targetRef, operation: op.name, status: 'accepted', receivedInputs: 2, resultJson: '' };
      }
      return {
        callId,
        targetRef: target.targetRef,
        operation: op.name,
        status,
        receivedInputs: 2,
        resultJson: status === 'completed' ? '{"summary":"done"}' : '',
        errorCode: status === 'failed' ? 'PROVIDER_FAILED' : '',
      };
    },
  };
  let admittedEntry;
  await assert.rejects(
    runOperation(client, assets, 'main', target, op, {}, files, observer.signal, (entry) => {
      admittedEntry = entry;
    }, () => {}),
    { name: 'AbortError' }
  );
  assert.ok(admittedEntry);
  const pendingBefore = await loadPendingDeliveries(assets, 'main', signal);
  assert.equal(pendingBefore.length, 1);
  assert.equal(pendingBefore[0].callId, callId);
  assert.equal(pendingBefore[0].id, admittedEntry.id);

  // Provider delivers output file after panel unmount.
  records.set(outputPath, { bytes: Uint8Array.of(37, 80, 68, 70), mediaType: 'application/pdf' });
  status = 'completed';

  const settled = await settlePendingDelivery(client, assets, 'main', pendingBefore[0], signal);
  assert.equal(settled.pending, false);
  assert.equal(settled.delivery?.id, admittedEntry.id);
  assert.deepEqual(await loadPendingDeliveries(assets, 'main', signal), []);
  const savedRows = await loadDeliveries(assets, 'main', signal);
  assert.equal(savedRows.length, 1);
  assert.equal(savedRows[0].callId, callId);

  // Repeating the same observation after settlement is idempotent.
  const { delivery: replay } = await saveDelivery(assets, 'main', pendingBefore[0], settled.call);
  assert.equal(replay.id, settled.delivery.id);

  // Terminal failure clears its persisted pending entry without leaving stale records.
  const failCallId = randomUUID();
  const failEntry = { ...admittedEntry, id: randomUUID(), callId: failCallId };
  records.set(`sessions/main/pending/${failEntry.id}`, {
    bytes: new TextEncoder().encode(JSON.stringify(failEntry)),
    mediaType: 'application/json',
  });
  const failOutcome = await settlePendingDelivery(
    {
      getCall: async () => ({
        callId: failCallId,
        targetRef: target.targetRef,
        operation: op.name,
        status: 'failed',
        errorCode: 'PROVIDER_FAILED',
        resultJson: '',
      }),
    },
    assets,
    'main',
    failEntry,
    signal
  );
  assert.equal(failOutcome.pending, false);
  assert.equal(failOutcome.delivery, undefined);
  assert.deepEqual(await loadPendingDeliveries(assets, 'main', signal), []);
});

test('reopened work session recovers a pending file delivery via read_nimi_receipt when issuedCall matches', async () => {
  const { assets, records, files, target, op } = sample();
  const picks = localAttachments(() => assert.fail('read private attachment from disk'));
  const attachmentIds = files.map(
    (f) => picks.select({ ref: 'hidden', name: 'same.csv' }, f.bytes, true).attachmentId
  );
  const callId = randomUUID();
  let outputPath = '';
  let phase = 'offline';
  const client = {
    listCatalog: async () => [target],
    async invoke(request) {
      outputPath = request.files.outputPath;
      return {
        callId,
        targetRef: target.targetRef,
        operation: op.name,
        status: 'accepted',
        receivedInputs: 0,
        resultJson: '',
      };
    },
    async getCall() {
      if (phase === 'offline') throw Error('transient disconnect');
      return {
        callId,
        targetRef: target.targetRef,
        operation: op.name,
        status: 'completed',
        receivedInputs: 2,
        resultJson: '{"summary":"recovered"}',
      };
    },
  };
  const initialTools = integrationTools(client, signal, () => {}, { id: 'main', assets, picks }).tools;
  const acceptedResult = await initialTools
    .find((t) => t.name === 'invoke_nimi_integration')
    .execute({ targetRef: target.targetRef, operation: op.name, input: {}, attachmentIds }, { callId: 'approval' }, {});
  assert.equal(acceptedResult.details.status, 'accepted');
  assert.equal((await loadPendingDeliveries(assets, 'main', signal)).length, 1);

  // Provider completes and writes the file after Harness restarts (new integrationTools instance, empty in-memory Map).
  records.set(outputPath, { bytes: Uint8Array.of(37, 80, 68, 70), mediaType: 'application/pdf' });
  phase = 'completed';

  // Without issuedCall verification, a foreign session still cannot read the receipt.
  const foreignTools = integrationTools(client, signal, undefined, { id: 'main', assets }).tools;
  await assert.rejects(
    foreignTools.find((t) => t.name === 'read_nimi_receipt').execute({ callId }, {}, {}),
    /session/
  );

  // In the issuing session (verified by transcript issuedCall), read_nimi_receipt hydrates the pending record and saves the delivery.
  const issuedCall = id => id === callId && { targetRef: target.targetRef, operation: op.name };
  const reopenedTools = integrationTools(client, signal, undefined, {
    id: 'main',
    assets,
    issuedCall,
  }).tools;
  const recovered = await reopenedTools
    .find((t) => t.name === 'read_nimi_receipt')
    .execute({ callId }, {}, {});
  const payload = JSON.parse(recovered.output[0].text);
  assert.equal(payload.status, 'completed');
  assert.equal(payload.deliveredTo, 'conversation');
  assert.equal(payload.attachmentSource, target.displayName);
  assert.ok(payload.attachmentId);
  assert.deepEqual(await loadPendingDeliveries(assets, 'main', signal), []);
  assert.equal((await loadDeliveries(assets, 'main', signal)).length, 1);

  // Reading the same receipt again after restart (now in receipts/ rather than pending/) still succeeds idempotently.
  const secondReopen = integrationTools(client, signal, undefined, {
    id: 'main',
    assets,
    issuedCall,
  }).tools;
  const again = await secondReopen
    .find((t) => t.name === 'read_nimi_receipt')
    .execute({ callId }, {}, {});
  assert.equal(JSON.parse(again.output[0].text).attachmentId, payload.attachmentId);
});

async function withExchangePanel(run) {
  const { JSDOM } = await import('jsdom');
  const { register } = await import('tsx/esm/api');
  const { fileURLToPath } = await import('node:url');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' });
  const prev = {};
  const globals = ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'HTMLSelectElement', 'HTMLButtonElement', 'Element', 'Node', 'Event', 'CustomEvent', 'MutationObserver'];
  for (const key of globals) {
    prev[key] = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value: dom.window[key], configurable: true, writable: true });
  }
  const prevAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const unregister = register({ tsconfig: fileURLToPath(new URL('../tsconfig.json', import.meta.url)) });
  try {
    const { act, createElement: h } = await import('react');
    const { createRoot } = await import('react-dom/client');
    const { DeliveryHistory, OperationPanel } = await import('../src/product/file-exchange-panel.tsx');
    await run({ dom, act, h, createRoot, DeliveryHistory, OperationPanel });
  } finally {
    unregister();
    globalThis.IS_REACT_ACT_ENVIRONMENT = prevAct;
    for (const key of globals) {
      if (prev[key]) Object.defineProperty(globalThis, key, prev[key]);
      else Reflect.deleteProperty(globalThis, key);
    }
    dom.window.close();
  }
}

test('a Home task file is fetched only on Save and a late read cannot download after leaving the task', async t => {
  await withExchangePanel(async ({ dom, act, h, createRoot }) => {
    const { TaskAttachment } = await import('../src/product/received-attachment.tsx');
    const { resolveObjectURL } = await import('node:buffer');
    const root = createRoot(dom.window.document.getElementById('root'));
    const scope = { signal: new AbortController().signal };
    const file = { artifactId: 'artifact', displayName: 'notes.pdf' };
    const response = { attachment: file, content: new Uint8Array([0, 10, 255]) };
    const late = Promise.withResolvers();
    const calls = [], downloads = [];
    dom.window.nimiHarness = {
      async readWorkAttachment(...args) { calls.push(args); return calls.length === 1 ? response : late.promise; },
    };
    dom.window.HTMLAnchorElement.prototype.click = function () {
      downloads.push({ name: this.download, href: this.href });
    };
    await act(async () => root.render(h(TaskAttachment, { scope, session: 'my-task', file })));
    const button = dom.window.document.querySelector('button');
    assert.match(button.textContent, /Save a copy.*notes.pdf/);
    assert.equal(calls.length, 0);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    await act(async () => button.click());
    assert.deepEqual(calls, [['my-task', 'artifact']]);
    assert.equal(downloads[0].name, 'notes.pdf');
    await act(async () => button.click());
    await act(async () => root.unmount());
    await act(async () => late.resolve(response));
    assert.equal(downloads.length, 1);
    t.mock.timers.tick(29_999);
    assert.deepEqual(new Uint8Array(await resolveObjectURL(downloads[0].href).arrayBuffer()), response.content);
    t.mock.timers.tick(1);
    assert.equal(resolveObjectURL(downloads[0].href), undefined);
  });
});

test('saved task names cannot change text direction or obscure the downloaded extension', async t => {
  await withExchangePanel(async ({ dom, act, h, createRoot }) => {
    const { TaskAttachment } = await import('../src/product/received-attachment.tsx');
    const root = createRoot(dom.window.document.getElementById('root'));
    const scope = { signal: new AbortController().signal };
    const file = { artifactId: 'saved', displayName: '报告👩‍💻\u200e\u061c\u202efdp.exe' };
    dom.window.nimiHarness = {
      async readWorkAttachment() { return { attachment: file, content: new Uint8Array([1]) }; },
    };
    let download;
    dom.window.HTMLAnchorElement.prototype.click = function () { download = this.download; };
    await act(async () => root.render(h(TaskAttachment, { scope, session: 'my-task', file })));
    const button = dom.window.document.querySelector('button');
    assert.equal(button.querySelector('bdi').textContent, '报告👩‍💻___fdp.exe');
    assert.equal(button.getAttribute('aria-label'), button.textContent);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    await act(async () => button.click());
    assert.equal(download, '报告👩‍💻___fdp.exe.bin');
    t.mock.timers.tick(30_000);
    await act(async () => root.unmount());
  });
});

test('task pictures decode on demand and release the original preview when closed or access ends', async t => {
  await withExchangePanel(async ({ dom, act, h, createRoot }) => {
    const { TaskAttachment } = await import('../src/product/received-attachment.tsx');
    const { resolveObjectURL } = await import('node:buffer');
    const { default: sharp } = await import('sharp');
    const root = createRoot(dom.window.document.getElementById('root'));
    const account = new AbortController();
    const scope = { signal: account.signal };
    const file = { artifactId: 'photo', displayName: 'work picture', mimeType: 'image/png' };
    const content = await sharp({ create: { width: 3, height: 2, channels: 3, background: 'green' } }).png().toBuffer();
    const calls = [];
    dom.window.nimiHarness = {
      async readWorkAttachment(...args) { calls.push(args); return { attachment: file, content }; },
    };
    const previous = globalThis.createImageBitmap;
    t.after(() => {
      if (previous) globalThis.createImageBitmap = previous;
      else delete globalThis.createImageBitmap;
    });
    let decoded;
    globalThis.createImageBitmap = async blob => {
      await sharp(Buffer.from(await blob.arrayBuffer())).raw().toBuffer();
      return { close() { decoded.resolve(); } };
    };
    const dialog = dom.window.HTMLDialogElement.prototype;
    dialog.showModal = function () { this.open = true; };
    dialog.close = function () { this.open = false; this.dispatchEvent(new dom.window.Event('close')); };
    try {
      await act(async () => root.render(h(TaskAttachment, { scope, session: 'my-task', file })));
      const document = dom.window.document;
      const preview = document.querySelector('button');
      assert.match(preview.textContent, /Preview image.*work picture/);
      assert.match(document.body.textContent, /Save a copy/);
      assert.equal(calls.length, 0);
      for (const end of ['close', 'revoke']) {
        decoded = Promise.withResolvers();
        await act(async () => {
          preview.click();
          await decoded.promise;
        });
        assert.deepEqual(calls.at(-1), ['my-task', 'photo']);
        const image = document.querySelector('dialog[open] img');
        assert.equal(image.alt, 'work picture');
        const url = image.src;
        const blob = resolveObjectURL(url);
        assert.equal(blob.type, 'image/png');
        assert.deepEqual(Buffer.from(await blob.arrayBuffer()), content);
        await act(async () => end === 'close' ? document.querySelector('dialog button').click() : account.abort());
        assert.equal(document.querySelector('dialog'), null);
        assert.equal(resolveObjectURL(url), undefined);
      }
      await act(async () => preview.click());
      assert.equal(calls.length, 2);
    } finally {
      await act(async () => root.unmount());
    }
  });
});

test('unmounting OperationPanel preserves pending call in DeliveryHistory and recovers delivered file', async () => {
  await withExchangePanel(async ({ dom, act, h, createRoot, DeliveryHistory, OperationPanel }) => {
    const { assets, records } = sample();
    const op = {
      name: 'export_pdf',
      displayName: 'Export PDF',
      description: 'Generate PDF',
      effect: 'write',
      inputSchemaJson: '{}',
      outputSchemaJson: '{}',
      files: { minInputs: 0, maxInputs: 0, inputMediaType: '', outputMediaType: 'application/pdf' },
    };
    const target = {
      available: true,
      targetRef: 'app-exporter',
      integrationId: 'exporter',
      displayName: 'Exporter',
      operations: [op],
      permittedOperations: [op.name],
    };
    const callId = randomUUID();
    let outputPath = '';
    let completed = false;
    let invocations = 0;
    const scope = {
      signal: new AbortController().signal,
      client: {
        storage: { assets },
        integration: {
          listCatalog: async () => [target],
          async invoke(request) {
            invocations++;
            outputPath = request.files.outputPath;
            return { callId, targetRef: target.targetRef, operation: op.name, status: 'accepted', receivedInputs: 0, resultJson: '' };
          },
          async getCall() {
            return {
              callId,
              targetRef: target.targetRef,
              operation: op.name,
              status: completed ? 'completed' : 'accepted',
              receivedInputs: 0,
              resultJson: completed ? '{"summary":"PDF ready"}' : '',
            };
          },
        },
      },
    };
    const root = createRoot(dom.window.document.getElementById('root'));
    try {
      let revision = 0;
      const renderTree = (showOperation) =>
        act(async () => {
          root.render(
            h('div', null,
              h(DeliveryHistory, { scope, session: 'main', revision, onSettled: () => { revision++; } }),
              showOperation
                ? h(OperationPanel, {
                    scope,
                    session: 'main',
                    target,
                    readOnly: false,
                    revision,
                    onPendingChange: () => { revision++; },
                    onSaved: () => { revision++; },
                  })
                : null
            )
          );
        });

      await renderTree(true);
      const select = dom.window.document.querySelector('select');
      assert.ok(select);
      await act(async () => {
        select.value = 'export_pdf';
        select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
      });
      const runBtn = [...dom.window.document.querySelectorAll('button')].find((b) =>
        b.textContent.includes('Run with Exporter')
      );
      assert.ok(runBtn);
      await act(async () => {
        runBtn.click();
        await new Promise((r) => setTimeout(r, 20));
      });
      // Immediately collapse / unmount OperationPanel while the call is still accepted!
      await renderTree(false);
      assert.equal((await loadPendingDeliveries(assets, 'main', signal)).length, 1);

      // Re-render DeliveryHistory with updated revision to confirm pending call is visible even while OperationPanel is unmounted.
      await renderTree(false);
      assert.match(dom.window.document.getElementById('root').textContent, /Exporter.*Export PDF.*Accepted/u);

      // Provider finishes and delivers the PDF file while OperationPanel is unmounted.
      records.set(outputPath, { bytes: Uint8Array.of(37, 80, 68, 70), mediaType: 'application/pdf' });
      completed = true;

      // Clicking "Check receipt" in DeliveryHistory recovers and persists the delivery!
      const checkBtn = [...dom.window.document.querySelectorAll('button')].find((b) =>
        b.textContent === 'Check receipt'
      );
      assert.ok(checkBtn);
      await act(async () => {
        checkBtn.click();
        await new Promise((r) => setTimeout(r, 20));
      });
      assert.match(dom.window.document.getElementById('root').textContent, /PDF ready/u);
      assert.match(dom.window.document.getElementById('root').textContent, /View delivered file/u);
      assert.deepEqual(await loadPendingDeliveries(assets, 'main', signal), []);
      assert.equal((await loadDeliveries(assets, 'main', signal)).length, 1);
      const id = randomUUID();
      const damaged = {
        id, callId: randomUUID(), targetRef: target.targetRef, source: target.displayName,
        title: 'Earlier export', operation: op.name, media: 'application/pdf', files: ['compare.csv'],
        receivedAt: 1, result: '{"broken":',
      };
      const file = Uint8Array.of(37, 80, 68, 70, 45);
      records.set(`sessions/main/in/${id}`, { bytes: file, mediaType: 'application/pdf' });
      records.set(`sessions/main/receipts/${id}`, {
        bytes: new TextEncoder().encode(JSON.stringify(damaged)), mediaType: 'application/json',
      });
      revision++;
      await renderTree(false);
      const damagedRow = [...dom.window.document.querySelectorAll('details')].find(
        (row) => row.querySelector(':scope > summary')?.textContent.includes('Earlier export')
      );
      assert.match(damagedRow.textContent, /saved result is damaged/u);
      assert.match(damagedRow.textContent, /compare.csv/u);
      assert.match(dom.window.document.getElementById('root').textContent, /PDF ready/u);
      await act(async () => { damagedRow.querySelector('button').click(); });
      const attachment = resolveObjectURL(damagedRow.querySelector('a[download]').href);
      assert.deepEqual(new Uint8Array(await attachment.arrayBuffer()), file);
      assert.equal(invocations, 1, 'reopening a damaged receipt must not repeat the operation');
    } finally {
      await act(async () => root.unmount());
    }
  });
});

test('focus and manual recovery identify original receipts and preserve each disclosed prefix without resubmitting', async () => {
  await withExchangePanel(async ({ dom, act, h, createRoot, DeliveryHistory }) => {
    const { I18nProvider, LOCALE_STORAGE_KEY } = await import('../src/i18n.ts');
    const { assets, client, calls, run } = sample();
    const success = await run();
    await saveDelivery(assets, 'main', success.entry, success.call);
    const outcomes = new Map();
    const pending = async (status, receivedInputs) => {
      const entry = { ...success.entry, id: randomUUID(), callId: randomUUID() };
      await savePendingDelivery(assets, 'main', entry);
      outcomes.set(entry.callId, {
        ...success.call, callId: entry.callId, status, receivedInputs, errorCode: 'INTEGRATION_SCOPE_ENDED', resultJson: '',
      });
      return entry;
    };
    const failed = await pending('failed', 1);
    const canceled = await pending('canceled', 0);
    const unknown = await pending('unconfirmed', undefined);
    const queries = [];
    let online = false;
    client.getCall = async ({ callId }) => {
      queries.push(callId);
      if (!online) throw Error('offline');
      return outcomes.get(callId);
    };
    const scope = { signal, client: { storage: { assets }, integration: client } };
    const container = dom.window.document.getElementById('root');
    const root = createRoot(container);
    const render = (locale) => act(async () => {
      dom.window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
      root.render(h(I18nProvider, { key: locale, hostLocaleSource: null },
        h(DeliveryHistory, { scope, session: 'main', revision: 0 })));
    });
    const row = (entry) => [...container.querySelectorAll('p[role="status"]')]
      .find((p) => p.parentElement.textContent.includes(entry.callId));
    const focus = () => act(async () => { dom.window.dispatchEvent(new dom.window.Event('focus')); });
    try {
      await render('en');
      assert.match(row(failed).textContent, /Receipt unavailable.*unknown.*\?\/2/u);
      assert.equal((await loadPendingDeliveries(assets, 'main', signal)).length, 3);
      online = true;
      await act(async () => { row(canceled).parentElement.querySelector('button').click(); });
      assert.equal(queries.at(-1), canceled.callId);
      assert.match(row(canceled).textContent, /Analysis.*compute.*Operation canceled.*Received 0\/2/u);
      await focus();
      assert.match(row(failed).textContent, /Analysis.*compute.*Operation failed.*Received 1\/2.*#2 same.csv/u);
      assert.doesNotMatch(row(failed).textContent, /#1 same.csv/u);
      assert.match(row(unknown).textContent, /Outcome unconfirmed.*unknown.*\?\/2/u);
      assert.equal(container.querySelectorAll('button').length, 1);
      assert.match(container.querySelector('button').textContent, /View delivered file/u);
      assert.equal((await loadDeliveries(assets, 'main', signal)).length, 1);
      assert.deepEqual(await loadPendingDeliveries(assets, 'main', signal), []);
      const checked = queries.length;
      await focus();
      await render('zh');
      assert.match(row(failed).textContent, /操作失败.*已确认收到 1\/2.*#2 same.csv/u);
      assert.match(row(canceled).textContent, /操作已取消.*已确认收到 0\/2/u);
      assert.match(row(unknown).textContent, /结果未确认.*接收数量未知/u);
      assert.equal(queries.length, checked);
      assert.equal(calls.length, 1);
    } finally {
      await act(async () => root.unmount());
    }
  });
});

test('OperationPanel checks the original file call after disconnect and ignores foreign or impossible counts', async () => {
  await withExchangePanel(async ({ dom, act, h, createRoot, OperationPanel }) => {
    const { assets, client, calls, run, target, op } = sample();
    const original = { callId: randomUUID(), targetRef: target.targetRef, operation: op.name, resultJson: '', errorCode: '' };
    client.invoke = async (request) => {
      calls.push(request);
      return { ...original, status: 'accepted' };
    };
    client.getCall = async () => { throw Error('offline'); };
    assert.equal((await run()).unavailable, true);
    const scope = { signal, client: { storage: { assets }, integration: client } };
    const container = dom.window.document.getElementById('root');
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(h(OperationPanel, { scope, session: 'main', target, readOnly: false, onSaved: assert.fail }));
      });
      const queries = [];
      const check = async (response) => {
        client.getCall = async ({ callId }) => {
          queries.push(callId);
          return { ...original, ...response };
        };
        const button = container.querySelector('.harness-exchange-primary');
        assert.equal(button.textContent, 'Check receipt');
        await act(async () => { button.click(); });
        return container.querySelector('p[role="status"]').textContent;
      };
      assert.match(await check({ status: 'accepted', targetRef: 'other', receivedInputs: 2 }), /Receipt unavailable/u);
      assert.match(await check({ status: 'failed', receivedInputs: 3 }), /Receipt unavailable/u);
      assert.equal((await loadPendingDeliveries(assets, 'main', signal))[0].callId, original.callId);
      assert.match(await check({ status: 'accepted', receivedInputs: 1 }), /Accepted.*Received 1\/2.*#2 same.csv/u);
      assert.match(await check({ status: 'unconfirmed', receivedInputs: 1 }), /Outcome unconfirmed.*Received 1\/2/u);
      assert.deepEqual(queries, Array(4).fill(original.callId));
      assert.deepEqual(await loadDeliveries(assets, 'main', signal), []);
      assert.equal(calls.length, 1);
    } finally {
      await act(async () => root.unmount());
    }
  });
});

async function interruptedTransfer() {
  const { assets, calls, client, run, target, op } = sample();
  const call = {
    callId: randomUUID(), targetRef: target.targetRef, operation: op.name,
    status: 'accepted', receivedInputs: 0, errorCode: '', resultJson: '',
  };
  client.invoke = async request => {
    calls.push(request);
    return call;
  };
  client.getCall = async () => { throw Error('offline'); };
  assert.equal((await run()).unavailable, true);
  const [history] = await loadPendingDeliveries(assets, 'main', signal);
  const [panel] = await loadPendingDeliveries(assets, 'main', signal);
  return { assets, calls, client, call, history, panel };
}

// Let the other observer settle between the first observer's read and its CAS.
function settleDuringWrite(assets, entry, delayed, first) {
  const observer = {
    ...assets,
    async write(request) {
      observer.write = assets.write;
      await saveDelivery(assets, 'main', { ...entry }, first, signal);
      return assets.write(request);
    },
  };
  return saveDelivery(observer, 'main', entry, delayed, signal);
}

test('a delayed confirmed prefix survives an unconfirmed settlement without reopening the call', async () => {
  const { assets, calls, call, history } = await interruptedTransfer();
  const checked = await settleDuringWrite(assets, history, { ...call, receivedInputs: 1 }, {
    ...call, status: 'unconfirmed', errorCode: 'RESTARTED', receivedInputs: undefined,
  });
  assert.equal(checked.pending, false);
  assert.equal(checked.call.status, 'unconfirmed');
  assert.equal(checked.call.receivedInputs, 1);
  const receipts = await loadReceipts(assets, 'main', signal);
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].receivedInputs, 1);
  assert.deepEqual(receipts[0].outcome, { status: 'unconfirmed', errorCode: 'RESTARTED', receivedInputs: 1 });
  assert.deepEqual(await loadPendingDeliveries(assets, 'main', signal), []);
  assert.equal(calls.length, 1);
});

test('a partner rechecking the original call sees a file prefix merged after its first lookup', async () => {
  const { assets, calls, client, call, panel } = await interruptedTransfer();
  client.getCall = async () => ({ ...call, status: 'unconfirmed', errorCode: 'RESTARTED', receivedInputs: undefined });
  const read = integrationTools(client, signal, undefined, {
    id: 'main', assets, issuedCall: id => id === call.callId && call,
  }).tools.find(tool => tool.name === 'read_nimi_receipt');
  const check = async () => (await read.execute({ callId: call.callId }, {}, {})).details;
  assert.equal((await check()).receivedInputs, 0);
  await saveDelivery(assets, 'main', panel, { ...call, receivedInputs: 1 }, signal);
  assert.deepEqual(await check(), { callId: call.callId, status: 'unconfirmed', receivedInputs: 1 });
  client.getCall = async () => ({ ...call, status: 'unconfirmed', errorCode: 'RESTARTED', receivedInputs: 2 });
  assert.equal((await check()).receivedInputs, 2);
  assert.equal((await loadReceipts(assets, 'main', signal))[0].outcome.receivedInputs, 2);
  assert.equal(calls.length, 1);
});

for (const expiredFirst of [true, false]) {
  test(`a completed receipt keeps its verified result and input count when expiry arrives ${expiredFirst ? 'first' : 'last'}`, async () => {
    const { assets, calls, run } = sample();
    const { entry, call } = await run();
    const expired = { ...call, receivedInputs: undefined, resultJson: '', errorCode: 'INTEGRATION_RESULT_EXPIRED' };
    const checked = await settleDuringWrite(assets, entry, expiredFirst ? call : expired, expiredFirst ? expired : call);
    assert.equal(checked.pending, false);
    assert.equal(checked.call.status, 'completed');
    assert.equal(checked.call.receivedInputs, 2);
    assert.equal(checked.call.resultJson, call.resultJson);
    assert.equal(checked.call.errorCode, '');
    const receipts = await loadReceipts(assets, 'main', signal);
    assert.equal(receipts.length, 1);
    assert.equal(receipts[0].receivedInputs, 2);
    assert.deepEqual(receipts[0].body, { status: 'available', value: { ok: true } });
    assert.deepEqual(await loadPendingDeliveries(assets, 'main', signal), []);
    assert.equal(calls.length, 1);
  });
}

test('a completed observation can finish an interrupted move without returning an expired body on a fresh lookup', async () => {
  const { assets, calls, client, run } = sample();
  const { entry, call } = await run();
  const expired = { ...call, receivedInputs: undefined, resultJson: '', errorCode: 'INTEGRATION_RESULT_EXPIRED' };
  const stalled = { ...assets, async move() { throw Error('offline'); } };
  await assert.rejects(saveDelivery(stalled, 'main', entry, expired, signal), /offline/);
  const checked = await saveDelivery(assets, 'main', entry, call, signal);
  assert.deepEqual(checked.delivery.body, { status: 'available', value: { ok: true } });
  client.getCall = async () => expired;
  const read = integrationTools(client, signal, undefined, {
    id: 'main', assets, issuedCall: id => id === call.callId && call,
  }).tools.find(tool => tool.name === 'read_nimi_receipt');
  const result = await read.execute({ callId: call.callId }, {}, {});
  assert.deepEqual(JSON.parse(result.output[0].text), {
    callId: call.callId, status: 'completed', receivedInputs: 2, errorCode: expired.errorCode,
  });
  assert.equal((await loadReceipts(assets, 'main', signal)).length, 1);
  assert.deepEqual(await loadPendingDeliveries(assets, 'main', signal), []);
  assert.equal(calls.length, 1);
});

test('a completed response cannot supersede a failure or replace another verified result', async () => {
  for (const failed of [true, false]) {
    const { assets, calls, run } = sample();
    const { entry, call } = await run();
    const first = failed
      ? { ...call, status: 'failed', errorCode: 'PROVIDER_FAILED', receivedInputs: 1, resultJson: '' }
      : { ...call, resultJson: '{"original":true}' };
    const checked = await settleDuringWrite(assets, entry, call, first);
    assert.equal(checked.call.status, first.status);
    assert.equal(checked.call.resultJson, first.resultJson);
    const [receipt] = await loadReceipts(assets, 'main', signal);
    assert.equal(receipt.result, first.resultJson);
    assert.equal(calls.length, 1);
  }
});

test('expired receipts ignore unauthorized bodies and merge concurrent prefixes only for the same call', async () => {
  const { assets, calls, run } = sample();
  const { entry, call } = await run();
  const expired = { ...call, receivedInputs: undefined, errorCode: 'INTEGRATION_RESULT_EXPIRED' };
  await saveDelivery(assets, 'main', entry, expired, signal);
  const progress = { ...call, status: 'accepted', resultJson: '' };
  const checked = await settleDuringWrite(assets, entry, progress, { ...progress, receivedInputs: 1 });
  assert.equal(checked.call.receivedInputs, 2);
  assert.equal(checked.delivery.body.status, 'expired');
  const other = { ...entry, callId: randomUUID() };
  await assert.rejects(saveDelivery(assets, 'main', other, { ...call, callId: other.callId }), /mismatch/);
  await saveDelivery(assets, 'main', entry, { ...call, resultJson: '{' }, signal);
  const [receipt] = await loadReceipts(assets, 'main', signal);
  assert.equal(receipt.body.status, 'expired');
  assert.equal(receipt.result, '');
  assert.equal(receipt.receivedInputs, 2);
  assert.equal(calls.length, 1);
});

test('a stale panel preserves the file count confirmed by delivery history before a restart', async () => {
  const { assets, calls, client, call, history, panel } = await interruptedTransfer();
  client.getCall = async () => ({ ...call, receivedInputs: 1 });
  await settlePendingDelivery(client, assets, 'main', history, signal);
  client.getCall = async () => ({ ...call, status: 'unconfirmed', errorCode: 'RESTARTED', receivedInputs: undefined });
  await settlePendingDelivery(client, assets, 'main', panel, signal);
  const [receipt] = await loadReceipts(assets, 'main', signal);
  assert.equal(receipt.outcome.receivedInputs, 1);
  assert.equal(panel.receivedInputs, 1);
  assert.deepEqual(await loadPendingDeliveries(assets, 'main', signal), []);
  assert.equal(calls.length, 1);
});

test('a late accepted observation cannot reopen the receipt already settled by the panel', async () => {
  const { assets, calls, client, call, history, panel } = await interruptedTransfer();
  const late = Promise.withResolvers();
  client.getCall = () => late.promise;
  const check = settlePendingDelivery(client, assets, 'main', history, signal);
  client.getCall = async () => ({ ...call, status: 'failed', errorCode: 'PROVIDER_FAILED', receivedInputs: 1 });
  await settlePendingDelivery(client, assets, 'main', panel, signal);
  assert.deepEqual(await loadPendingDeliveries(assets, 'main', signal), []);
  late.resolve({ ...call, receivedInputs: 1 });
  const outcome = await check;
  assert.deepEqual(await loadPendingDeliveries(assets, 'main', signal), []);
  assert.equal(outcome.pending, false);
  assert.equal(outcome.call.status, 'failed');
  assert.equal((await loadReceipts(assets, 'main', signal)).length, 1);
  assert.equal(calls.length, 1);
});

test('a late history check reports the completed PDF for an output-only operation', async () => {
  const { assets, records, run, op, files, calls, client, target } = sample();
  op.files.minInputs = op.files.maxInputs = 0;
  op.files.inputMediaType = '';
  files.length = 0;
  const call = { callId: randomUUID(), targetRef: target.targetRef, operation: op.name, status: 'accepted', receivedInputs: 0 };
  client.invoke = async request => { calls.push(request); return call; };
  client.getCall = async () => { throw Error('offline'); };
  const { entry } = await run();
  const [history] = await loadPendingDeliveries(assets, 'main', signal);
  const late = Promise.withResolvers();
  client.getCall = () => late.promise;
  const check = settlePendingDelivery(client, assets, 'main', history, signal);
  records.set(calls[0].files.outputPath, { bytes: Uint8Array.of(37, 80, 68, 70), mediaType: 'application/pdf' });
  await saveDelivery(assets, 'main', entry, { ...call, status: 'completed', resultJson: '{"summary":"PDF ready"}' });
  late.resolve(call);
  const checked = await check;
  assert.equal(checked.pending, false);
  assert.equal(checked.call.status, 'completed');
  assert.equal(checked.delivery.body.value.summary, 'PDF ready');
  assert.deepEqual(await loadPendingDeliveries(assets, 'main', signal), []);
  assert.equal(calls.length, 1);
});

test('a partner checking a pending receipt reports the panel settlement before a late accepted reply', async () => {
  const { assets, calls, client, call, panel } = await interruptedTransfer();
  const started = Promise.withResolvers();
  const late = Promise.withResolvers();
  client.getCall = () => { started.resolve(); return late.promise; };
  const read = integrationTools(client, signal, undefined, {
    id: 'main', assets, issuedCall: id => id === call.callId && call,
  }).tools.find(tool => tool.name === 'read_nimi_receipt');
  const check = () => read.execute({ callId: call.callId }, {}, {});
  const result = check();
  await started.promise;
  client.getCall = async () => ({ ...call, status: 'failed', errorCode: 'PROVIDER_FAILED', receivedInputs: 1 });
  await settlePendingDelivery(client, assets, 'main', panel, signal);
  late.resolve(call);
  assert.deepEqual(JSON.parse((await result).output[0].text), {
    callId: call.callId, status: 'failed', errorCode: 'PROVIDER_FAILED', receivedInputs: 1,
  });
  client.getCall = async () => ({ ...call, status: 'unconfirmed', errorCode: 'RESTARTED', receivedInputs: undefined });
  assert.deepEqual(JSON.parse((await check()).output[0].text), {
    callId: call.callId, status: 'unconfirmed', errorCode: 'RESTARTED', receivedInputs: 1,
  });
  assert.deepEqual(await loadPendingDeliveries(assets, 'main', signal), []);
  assert.equal(calls.length, 1);
});

test('a submitting OperationPanel shows an existing final receipt when polling disconnects', async () => {
  await withExchangePanel(async ({ dom, act, h, createRoot, OperationPanel }) => {
    const { assets, calls, client, target, op } = sample();
    const call = { callId: randomUUID(), targetRef: target.targetRef, operation: op.name, status: 'accepted', receivedInputs: 0 };
    const settled = Promise.withResolvers();
    client.invoke = async request => { calls.push(request); return call; };
    client.getCall = async () => {
      const [history] = await loadPendingDeliveries(assets, 'main', signal);
      await saveDelivery(assets, 'main', history, { ...call, status: 'failed', errorCode: 'PROVIDER_FAILED', receivedInputs: 1 });
      settled.resolve();
      throw Error('offline');
    };
    const scope = { signal, client: { storage: { assets }, integration: client } };
    const container = dom.window.document.getElementById('root');
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(h(OperationPanel, { scope, session: 'main', target, readOnly: false, onSaved: assert.fail }));
      });
      await act(async () => {
        const select = container.querySelector('select');
        select.value = op.name;
        select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
      });
      await act(async () => {
        const input = container.querySelector('input[type=file]');
        const files = ['A.csv', 'B.csv'].map(name => new File(['content'], name, { type: 'text/csv' }));
        Object.defineProperty(input, 'files', { value: files });
        input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
      });
      await act(async () => {
        container.querySelector('.harness-exchange-primary').click();
        await settled.promise;
      });
      assert.match(container.querySelector('p[role="status"]').textContent, /Operation failed.*Received 1\/2.*PROVIDER_FAILED/u);
      assert.doesNotMatch(container.textContent, /Check receipt/u);
      assert.equal(calls.length, 1);
    } finally {
      await act(async () => root.unmount());
    }
  });
});

test('partner settlement includes a concurrent panel update committed after its read', async () => {
  const { assets, calls, client, call, panel } = await interruptedTransfer();
  const partnerAssets = {
    ...assets,
    async write(request) {
      // The panel records progress while the partner's settlement is in flight.
      partnerAssets.write = assets.write;
      await saveDelivery(assets, 'main', panel, { ...call, receivedInputs: 1 });
      return assets.write(request);
    },
  };
  client.getCall = async () => ({ ...call, status: 'unconfirmed', errorCode: 'RESTARTED', receivedInputs: undefined });
  const read = integrationTools(client, signal, undefined, {
    id: 'main', assets: partnerAssets, issuedCall: id => id === call.callId && call,
  }).tools.find(tool => tool.name === 'read_nimi_receipt');
  const result = await read.execute({ callId: call.callId }, {}, {});
  assert.equal(result.details.receivedInputs, 1);
  assert.equal((await loadReceipts(assets, 'main', signal))[0].outcome.receivedInputs, 1);
  assert.deepEqual(await loadPendingDeliveries(assets, 'main', signal), []);
  assert.equal(calls.length, 1);
});

test('an in-flight progress write cannot recreate a moved receipt or update a different call', async () => {
  const { assets, calls, call, history, panel } = await interruptedTransfer();
  const foreign = { ...history, callId: randomUUID() };
  await assert.rejects(saveDelivery(assets, 'main', foreign, { ...call, callId: foreign.callId, receivedInputs: 2 }), /mismatch/);
  const historyAssets = {
    ...assets,
    async write(request) {
      await saveDelivery(assets, 'main', panel, { ...call, status: 'failed', errorCode: 'PROVIDER_FAILED', receivedInputs: 1 });
      return assets.write(request);
    },
  };
  await saveDelivery(historyAssets, 'main', history, { ...call, receivedInputs: 1 });
  assert.deepEqual(await loadPendingDeliveries(assets, 'main', signal), []);
  const [receipt] = await loadReceipts(assets, 'main', signal);
  assert.equal(receipt.callId, call.callId);
  assert.equal(receipt.outcome.status, 'failed');
  assert.equal(receipt.outcome.receivedInputs, 1);
  assert.equal(calls.length, 1);
});

test('an interrupted move finishes from the stored final receipt without a Runtime lookup', async () => {
  const { assets, calls, client, panel, call } = await interruptedTransfer();
  const failed = { ...call, status: 'failed', errorCode: 'PROVIDER_FAILED', receivedInputs: 1, resultJson: '' };
  const interrupted = { ...assets, async move() { throw Error('offline'); } };
  await assert.rejects(saveDelivery(interrupted, 'main', panel, failed), /offline/);
  const [pending] = await loadPendingDeliveries(assets, 'main', signal);
  assert.equal(pending.receivedInputs, 1);
  assert.equal(pending.outcome.receivedInputs, pending.receivedInputs);
  client.getCall = async () => assert.fail('A settled call no longer needs Runtime.');
  const checked = await settlePendingDelivery(client, assets, 'main', pending, signal);
  assert.equal(checked.call.status, 'failed');
  assert.equal(checked.call.receivedInputs, 1);
  assert.deepEqual(await loadPendingDeliveries(assets, 'main', signal), []);
  assert.equal((await loadReceipts(assets, 'main', signal)).length, 1);
  assert.equal(calls.length, 1);
});

test('failed file receipts keep their pending identity until safely stored, then support scoped partner lookup', async () => {
  const { assets, client, calls, run } = sample();
  const { entry, call } = await run();
  const failed = { ...call, status: 'failed', errorCode: 'PROVIDER_FAILED', receivedInputs: 1, resultJson: '' };
  client.getCall = async () => failed;
  const full = { ...assets, async write() { throw Error('storage full'); } };
  await assert.rejects(settlePendingDelivery(client, full, 'main', entry, signal), /storage full/u);
  assert.equal((await loadPendingDeliveries(assets, 'main', signal))[0].callId, call.callId);
  const read = (issuedCall) => integrationTools(client, signal, undefined, { id: 'main', assets, issuedCall })
    .tools.find((t) => t.name === 'read_nimi_receipt').execute({ callId: call.callId }, {}, {});
  const issuer = (id) => id === call.callId && { targetRef: entry.targetRef, operation: entry.operation };
  await read(issuer);
  assert.deepEqual(await loadPendingDeliveries(assets, 'main', signal), []);
  const [receipt] = await loadReceipts(assets, 'main', signal);
  assert.equal(receipt.targetRef, entry.targetRef);
  assert.equal(receipt.callId, entry.callId);
  assert.equal(receipt.outcome.receivedInputs, 1);
  assert.deepEqual(await loadDeliveries(assets, 'main', signal), []);
  await assert.rejects(read(() => false), /session/u);
  const reopened = JSON.parse((await read(issuer)).output[0].text);
  assert.deepEqual(reopened, { callId: call.callId, status: 'failed', receivedInputs: 1, errorCode: 'PROVIDER_FAILED' });
  client.getCall = async () => ({ ...failed, status: 'unconfirmed', receivedInputs: undefined, errorCode: 'RESTARTED' });
  const unknown = JSON.parse((await read(issuer)).output[0].text);
  assert.equal(unknown.status, 'unconfirmed');
  assert.equal(unknown.receivedInputs, 1);
  client.getCall = async () => ({ ...failed, targetRef: 'other' });
  await assert.rejects(read(issuer), /mismatch/u);
  assert.equal(calls.length, 1);
});

test('shared media-type helpers normalize Windows CSV/MD inputs and raster/audio output extensions', () => {
  assert.equal(mediaTypeForFileName('report.csv', 'application/vnd.ms-excel'), 'text/csv');
  assert.equal(mediaTypeForFileName('notes.md', ''), 'text/markdown');
  assert.equal(mediaTypeForFileName('bundle.ZIP', ''), 'application/zip');
  assert.equal(mediaTypeForFileName('clip.webm', 'video/webm'), 'video/webm');
  assert.equal(mediaTypeForFileName('voice.webm', ''), 'audio/webm');
  assert.equal(mediaTypeForFileName('page.html', 'text/html'), 'text/html');
  assert.equal(mediaTypeForFileName('page.html', ''), 'text/html');
  assert.equal(mediaTypeForFileName('custom.unknown', 'application/x-custom; charset=utf-8'), 'application/x-custom');
  assert.equal(extensionForMediaType('image/jpeg'), 'jpg');
  assert.equal(extensionForMediaType('image/webp'), 'webp');
  assert.equal(extensionForMediaType('text/markdown'), 'md');
  assert.equal(extensionForMediaType('text/html'), 'html');
  assert.equal(extensionForMediaType('video/webm'), 'webm');
  assert.equal(extensionForMediaType('audio/wav'), 'wav');
  assert.equal(isPreviewableImageMediaType('image/webp'), true);
  assert.equal(isPreviewableImageMediaType('image/svg+xml'), false);
});

test('settlePendingDelivery preserves delivered file receipt when completed result body expired (INTEGRATION_RESULT_EXPIRED)', async () => {
  const { assets, records, target, op } = sample();
  const id = randomUUID();
  const callId = randomUUID();
  const outputPath = `sessions/main/in/${id}`;
  records.set(outputPath, {
    bytes: Uint8Array.of(37, 80, 68, 70),
    mediaType: 'application/pdf',
  });
  const entry = {
    id,
    callId,
    targetRef: target.targetRef,
    source: target.displayName,
    operation: op.name,
    title: 'Export PDF',
    files: ['#1 report.csv'],
    media: 'application/pdf',
    result: '',
    receivedAt: 0,
    admittedAt: Date.now() - 1_000_000,
  };
  await assets.write({
    relativePath: `sessions/main/pending/${id}`,
    body: [new TextEncoder().encode(JSON.stringify(entry))],
    mediaType: 'application/json',
    overwrite: false,
  });

  const settled = await settlePendingDelivery(
    {
      getCall: async () => ({
        callId,
        targetRef: target.targetRef,
        operation: op.name,
        status: 'completed',
        errorCode: 'INTEGRATION_RESULT_EXPIRED',
        resultJson: '',
      }),
    },
    assets,
    'main',
    entry,
    signal
  );

  assert.equal(settled.pending, false);
  assert.ok(settled.delivery);
  assert.equal(settled.delivery.id, id);
  assert.equal(settled.delivery.result, '');
  assert.equal(settled.delivery.resultExpired, true);
  assert.deepEqual(await loadPendingDeliveries(assets, 'main', signal), []);
  const saved = await loadDeliveries(assets, 'main', signal);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].id, id);
  assert.equal(saved[0].resultExpired, true);
  assert.equal((await assets.stat(outputPath)).sizeBytes, 4);

  // Mixing an expired delivery (result: "") with a valid delivery must not break
  // receiptChoices() or requireReceipt() for valid receipts from the same operation.
  const validId = randomUUID();
  const validCallId = randomUUID();
  const validEntry = {
    ...entry,
    id: validId,
    callId: validCallId,
    receivedAt: Date.now(),
  };
  records.set(`sessions/main/in/${validId}`, {
    bytes: Uint8Array.of(37, 80, 68, 70),
    mediaType: 'application/pdf',
  });
  await saveDelivery(assets, 'main', validEntry, {
    callId: validCallId,
    targetRef: target.targetRef,
    operation: op.name,
    status: 'completed',
    receivedInputs: 1,
    resultJson: '{"receiptId":"rcpt-valid-1"}',
  });
  const damagedId = randomUUID();
  const damaged = { ...entry, id: damagedId, callId: randomUUID(), result: '{"receiptId":"rcpt-broken"' };
  records.set(`sessions/main/receipts/${damagedId}`, {
    bytes: new TextEncoder().encode(JSON.stringify(damaged)), mediaType: 'application/json',
  });
  const mixed = await loadDeliveries(assets, 'main', signal);
  assert.equal(mixed.length, 3);
  assert.equal(mixed.find(item => item.id === id).body.status, 'expired');
  assert.equal(mixed.find(item => item.id === damagedId).body.status, 'damaged');
  assert.equal(mixed.find(item => item.id === validId).body.status, 'available');
  const choices = receiptChoices(mixed, target.targetRef, { field: 'receiptId', from: op.name });
  assert.equal(choices.length, 1);
  assert.equal(choices[0].value, 'rcpt-valid-1');
  const downstreamOp = {
    ...op,
    name: 'follow_up',
    inputSchemaJson: JSON.stringify({
      type: 'object',
      properties: { receiptId: { type: 'string', 'x-receipt-from': op.name } },
    }),
  };
  await requireReceipt(assets, 'main', target.targetRef, downstreamOp, { receiptId: 'rcpt-valid-1' }, signal);
  await assert.rejects(requireReceipt(assets, 'main', target.targetRef, downstreamOp, { receiptId: 'rcpt-broken' }, signal), /work session/u);
});

test('ambiguousTarget scopes conflicts by kind and rejects duplicate same-kind targets before staging files', async () => {
  const { op, target, assets } = sample();
  const appTarget = { ...target, kind: 'app' };
  const connSameName = { ...target, kind: 'connection', targetRef: 'conn-1' };
  const appSameName = { ...target, kind: 'app', targetRef: 'app-2' };
  assert.equal(ambiguousTarget([appTarget, connSameName], appTarget), false);
  assert.equal(ambiguousTarget([appTarget, appSameName], appTarget), true);

  let wroteAsset = false;
  const guardedAssets = {
    ...assets,
    async write() {
      wroteAsset = true;
      throw new Error('must not stage files for ambiguous target');
    },
  };
  const tools = integrationTools(
    {
      listCatalog: async () => [appTarget, appSameName],
    },
    signal,
    () => {},
    { id: 'main', assets: guardedAssets, picks: localAttachments(() => assert.fail('must not read workspace')) }
  );
  const findTool = tools.tools.find((tool) => tool.name === 'find_nimi_integrations');
  const invokeTool = tools.tools.find((tool) => tool.name === 'invoke_nimi_integration');
  const discovered = JSON.parse((await findTool.execute({}, {}, {})).output[0].text);
  assert.equal(discovered.items[0].ambiguous, true);
  await assert.rejects(
    () => invokeTool.execute({ targetRef: appTarget.targetRef, operation: op.name, input: {}, attachmentIds: [] }, { callId: 'c1' }, {}),
    /Matching recipient names are authorized/
  );
  assert.equal(wroteAsset, false);
});

test('Plan Only blocks a staged write and lost admission cannot be queried or blindly resent', async () => {
  await withExchangePanel(async ({ dom, act, h, createRoot, OperationPanel, DeliveryHistory }) => {
    const { assets, client, calls, records, target, op } = sample();
    const scope = { signal, client: { storage: {assets}, integration: client } };
    const container = dom.window.document.getElementById('root');
    const root = createRoot(container);
    const gate = Promise.withResolvers();
    client.listCatalog = () => gate.promise;
    client.invoke = async request => { calls.push(request); throw Error('connection closed'); };
    client.getCall = () => assert.fail('Cannot query an unverified ID.');
    const render = readOnly => act(async () => {
      root.render(h(OperationPanel, {scope, session: 'main', target, readOnly, onSaved: assert.fail}));
    });
    const run = () => act(async () => { container.querySelector('.harness-exchange-primary').click(); });
    try {
      await render(false);
      await act(async () => {
        const select = container.querySelector('select');
        select.value = op.name;
        select.dispatchEvent(new dom.window.Event('change', {bubbles: true}));
      });
      await act(async () => {
        const input = container.querySelector('input[type=file]');
        const files = ['A.csv','B.csv'].map(name => new File(['content'], name, {type: 'text/csv'}));
        Object.defineProperty(input, 'files', { value: files });
        input.dispatchEvent(new dom.window.Event('change', {bubbles: true}));
      });
      await run();
      assert.equal(records.size, 2);
      await render(true);
      await act(async () => { gate.resolve([target]); });
      assert.equal(calls.length, 0);
      assert.equal(records.size, 0);
      assert.match(container.textContent, /Not sent/);
      await render(false);
      await run();
      assert.equal(calls.length, 1);
      assert.match(container.textContent, /Outcome unconfirmed.*No receipt ID/);
      assert.doesNotMatch(container.textContent, /Run with|Check receipt/);
      await act(async () => {
        root.render(h(DeliveryHistory, {scope, session: 'main', revision: 0}));
      });
      assert.match(container.textContent, /Outcome unconfirmed.*No receipt ID/);
      assert.doesNotMatch(container.textContent, /Check receipt/);
      assert.equal((await loadPendingDeliveries(assets, 'main', signal)).length, 0);
      assert.equal(calls.length, 1);
    } finally { await act(async () => root.unmount()); }
  });
});

test('nonfile partner results become selectable on the next panel revision', async () => {
  await withExchangePanel(async ({dom, act, h, createRoot, OperationPanel}) => {
    const { assets, client, calls, target, op } = sample();
    delete op.files;
    const lookup = {
      name: 'lookup', effect: 'read', inputSchemaJson: JSON.stringify({
        type: 'object', properties: {handle: {type: 'string', 'x-receipt-from': op.name}},
      }),
    };
    target.operations.push(lookup);
    target.permittedOperations.push(lookup.name);
    const scope = { signal, client: {storage:{assets},integration:client} };
    const container = dom.window.document.getElementById('root');
    const root = createRoot(container);
    const render = revision => act(async () => {
      root.render(h(OperationPanel, {scope, session: 'main', target, revision, readOnly: false, onSaved: assert.fail}));
    });
    try {
      await render(0);
      await act(async () => {
        const select = container.querySelector('select');
        select.value = lookup.name;
        select.dispatchEvent(new dom.window.Event('change', {bubbles:true}));
      });
      assert.match(container.textContent, /No matching delivery/);
      client.invoke = async request => {
        calls.push(request);
        return { callId: randomUUID(), targetRef: target.targetRef, operation: op.name,
          status: 'completed', resultJson: '{"handle":"selected"}' };
      };
      const tool = integrationTools(client, signal, () => {}, {id: 'main',assets}).tools
        .find(t => t.name === 'invoke_nimi_integration');
      await tool.execute({targetRef:target.targetRef,operation:op.name,input:{}}, {callId:'approval'}, {});
      await render(1);
      assert.equal(container.querySelectorAll('[aria-label="Source delivery"] option').length, 2);
      assert.equal(calls.length, 1);
    } finally { await act(async () => root.unmount()); }
  });
});
