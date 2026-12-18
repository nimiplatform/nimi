import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { integrationTools } from '../dist-electron/integration-tools.js';
import { runOperation, saveDelivery, observeCall } from '../dist-electron/shared/transfer.js';
import { loadDeliveries, requireReceipt } from '../dist-electron/shared/transfer.js';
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
