import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { integrationTools } from '../dist-electron/integration-tools.js';
import {
  ambiguousTarget,
  loadDeliveries,
  loadPendingDeliveries,
  observeCall,
  receiptChoices,
  requireReceipt,
  runOperation,
  saveDelivery,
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
    async () => Uint8Array.of(1)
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
  const assets = {
    async write({ relativePath, body, mediaType }) {
      const bytes = [];
      for await (const part of body) bytes.push(...part);
      records.set(relativePath, { bytes: Uint8Array.from(bytes), mediaType });
      return { sha256: 'sha256:' + 'a'.repeat(64), sizeBytes: bytes.length, mediaType };
    },
    async remove(path) {
      records.delete(path);
    },
    async stat(path) {
      const { bytes, mediaType } = records.get(path);
      return { mediaType, sizeBytes: bytes.length };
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
      return { asset: await this.stat(relativePath), body: [records.get(relativePath).bytes] };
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
  const run = () => runOperation(client, assets, 'main', target, op, {}, files, signal, () => {});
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
  const { call, entry } = await runOperation(client, assets, 'main', target, op, {}, [], signal, () => {});
  assert.equal(calls.length, 1);
  assert.equal(call.status, 'completed');
  const saved = await saveDelivery(assets, 'main', entry, call);
  assert.equal(saved.operation, op.name);
});

test('pending deliveries survive observer abort, settle idempotently into immutable receipts, and clear on terminal failure', async () => {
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
    }),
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

  // Concurrent saveDelivery against the same already-persisted immutable receipt is idempotent.
  const strictAssets = {
    ...assets,
    async write(req) {
      if (req.overwrite === false && records.has(req.relativePath)) {
        throw Error('ALREADY_EXISTS');
      }
      return assets.write(req);
    },
  };
  const replay = await saveDelivery(strictAssets, 'main', pendingBefore[0], settled.call);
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
  const reopenedTools = integrationTools(client, signal, undefined, {
    id: 'main',
    assets,
    issuedCall: (id) => id === callId,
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
    issuedCall: (id) => id === callId,
  }).tools;
  const again = await secondReopen
    .find((t) => t.name === 'read_nimi_receipt')
    .execute({ callId }, {}, {});
  assert.equal(JSON.parse(again.output[0].text).attachmentId, payload.attachmentId);
});

test('unmounting OperationPanel preserves pending call in DeliveryHistory and recovers delivered file', async () => {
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
    const scope = {
      signal: new AbortController().signal,
      client: {
        storage: { assets },
        integration: {
          listCatalog: async () => [target],
          async invoke(request) {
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
    } finally {
      await act(async () => root.unmount());
    }
  } finally {
    unregister();
    globalThis.IS_REACT_ACT_ENVIRONMENT = prevAct;
    for (const key of globals) {
      if (prev[key]) Object.defineProperty(globalThis, key, prev[key]);
      else Reflect.deleteProperty(globalThis, key);
    }
    dom.window.close();
  }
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
  const mixed = await loadDeliveries(assets, 'main', signal);
  assert.equal(mixed.length, 2);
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
    { id: 'main', assets: guardedAssets, picks: localAttachments(() => assert.fail('must not read workspace')) },
    () => {}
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
