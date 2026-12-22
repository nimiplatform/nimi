import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { modelConfigCapabilityPosture } from '@nimiplatform/sdk/ai';
import { createNimiError } from '@nimiplatform/sdk/types';
import {
  appendSavedNote,
  deleteSavedNote,
  isSlotConfigured,
  loadSavedNotes,
  SAVED_NOTES_PATH,
  streamNoteSummary,
} from '../apps/hello-nimi-app/src/notes-store.ts';
import { createTunnelNotesHandler } from '../apps/pc-app-tunnel/server/local-api.mjs';
import { validateAppProjectInputs } from '../../app-tools/lib/app-doctor-update.mjs';

const EXAMPLES_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HELLO_MAIN_URL = pathToFileURL(
  path.join(EXAMPLES_ROOT, 'apps', 'hello-nimi-app', 'src', 'main.ts'),
).href;
const HELLO_STORE_URL = pathToFileURL(
  path.join(EXAMPLES_ROOT, 'apps', 'hello-nimi-app', 'src', 'notes-store.ts'),
).href;
const TUNNEL_MAIN_URL = new URL('../apps/pc-app-tunnel/src/main.ts', import.meta.url).href;
const APP_SHELL_TEST_STUB_URL =
  'data:text/javascript,export function waitForNimiShell(){throw new Error("use mountHelloNimiApp in tests");}';

// Allow Node ESM to import hello-nimi-app/src/main.ts directly without changing
// its bundler-compatible extensionless `./notes-store` specifier.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@nimiplatform/app-shell' && [HELLO_MAIN_URL, TUNNEL_MAIN_URL].includes(context.parentURL)) {
      return { shortCircuit: true, url: APP_SHELL_TEST_STUB_URL };
    }
    if (specifier === './notes-store' && context.parentURL === HELLO_MAIN_URL) {
      return { shortCircuit: true, url: HELLO_STORE_URL };
    }
    return nextResolve(specifier, context);
  },
});

const { mountHelloNimiApp } = await import(HELLO_MAIN_URL);
const { mountTunnelNotes } = await import(TUNNEL_MAIN_URL);

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks() {
  for (let i = 0; i < 4; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

class FakeElement extends EventTarget {
  constructor(tagName, id = '') {
    super();
    this.tagName = tagName.toUpperCase();
    this.id = id;
    this.className = '';
    this.type = '';
    this.disabled = false;
    this.hidden = false;
    this.value = '';
    this.textContent = '';
    this.dataset = {};
    this.children = [];
  }

  replaceChildren(...nodes) {
    this.children = [...nodes];
  }

  append(...nodes) {
    this.children.push(...nodes);
  }

  click() {
    if (this.disabled) return;
    this.dispatchEvent(new Event('click'));
  }

  submit() {
    this.dispatchEvent(new Event('submit', { cancelable: true }));
  }
}

function createHelloAppHarness(initialScope, initialSlot) {
  const byId = new Map([
    ['note-form', new FakeElement('form', 'note-form')],
    ['note-input', new FakeElement('textarea', 'note-input')],
    ['summarize-button', Object.assign(new FakeElement('button', 'summarize-button'), { disabled: true })],
    ['cancel-button', Object.assign(new FakeElement('button', 'cancel-button'), { disabled: true })],
    ['save-button', Object.assign(new FakeElement('button', 'save-button'), { disabled: true })],
    ['summary-output', new FakeElement('pre', 'summary-output')],
    ['status-banner', Object.assign(new FakeElement('div', 'status-banner'), { hidden: true })],
    ['saved-list', new FakeElement('ul', 'saved-list')],
    ['saved-empty', new FakeElement('p', 'saved-empty')],
  ]);
  const doc = {
    getElementById: (id) => byId.get(id) ?? null,
    createElement: (tag) => new FakeElement(tag),
  };

  class FakeShell extends EventTarget {
    constructor(scope, slot) {
      super();
      this.scope = scope;
      this.slot = slot;
      this.refreshedSlots = [];
      this.requests = [];
      this.snapshot = {
        identity: scope
          ? { status: 'signed-in', user: null, viewKey: scope.viewKey, signal: scope.signal }
          : { status: 'signed-out' },
        runtime: scope ? { status: 'connected', scope } : { status: 'disconnected' },
        busy: 'none',
        issue: null,
        pendingRevocation: false,
        revoked: false,
        view: scope ? { viewKey: scope.viewKey, scope } : null,
        webView: null,
      };
    }

    getSlotState(slotId) {
      return slotId === 'main' ? this.slot : null;
    }

    async refreshSlot(slotId) {
      this.refreshedSlots.push(slotId);
    }

    requireRuntime(request) {
      this.requests.push(request);
      return this.gateResult ?? { ok: true, scope: this.scope };
    }

    emit(type, detail) {
      this.dispatchEvent(new CustomEvent(type, { detail }));
    }
  }

  const shell = new FakeShell(initialScope, initialSlot);
  return {
    doc,
    shell,
    form: byId.get('note-form'),
    input: byId.get('note-input'),
    summarizeButton: byId.get('summarize-button'),
    cancelButton: byId.get('cancel-button'),
    saveButton: byId.get('save-button'),
    summaryOutput: byId.get('summary-output'),
    statusBanner: byId.get('status-banner'),
    savedList: byId.get('saved-list'),
    savedEmpty: byId.get('saved-empty'),
  };
}

test('hello-nimi-app: First Lesson store uses real APP_STORAGE_ENTRY_NOT_FOUND / bridge not-found and never overwrites on errors', async () => {
  const storageMap = new Map();
  let writeCount = 0;
  const client = {
    ai: {
      text: {
        streamTurn: async () => ({
          cancel: async () => {},
          async *[Symbol.asyncIterator]() {
            yield { type: 'delta', sequence: '1', traceId: 't1', itemIndex: 0, text: '- Key point A\n' };
            yield { type: 'delta', sequence: '2', traceId: 't1', itemIndex: 0, text: '- Key point B' };
            yield { type: 'completed', sequence: '3', traceId: 't1', finishReason: 'stop' };
          },
        }),
      },
    },
    storage: {
      readJson: async (relativePath) => {
        if (!storageMap.has(relativePath)) {
          throw createNimiError({
            message: 'Missing entry',
            reasonCode: 'APP_STORAGE_ENTRY_NOT_FOUND',
            source: 'runtime',
          });
        }
        return storageMap.get(relativePath);
      },
      writeJson: async (relativePath, value) => {
        writeCount += 1;
        const doc = { value, sizeBytes: Buffer.byteLength(JSON.stringify(value)) };
        storageMap.set(relativePath, doc);
        return doc;
      },
    },
  };

  // First open: missing entry returns []
  assert.deepEqual(await loadSavedNotes(client), []);

  // Protected-local bridge `not-found` also treats first-run entry as empty
  const bridgeClient = {
    storage: {
      readJson: async () => {
        throw Object.assign(new Error('not-found'), { code: 'not-found', reasonCode: 'not-found' });
      },
      writeJson: async (relativePath, value) => ({ value, sizeBytes: Buffer.byteLength(JSON.stringify(value)) }),
    },
  };
  assert.deepEqual(await loadSavedNotes(bridgeClient), []);
  const firstSaved = await appendSavedNote(bridgeClient, 'Bridge note', 'Bridge summary');
  assert.equal(firstSaved.length, 1);

  // Summarize streams text and resolves on confirmed completion with finishReason
  const deltas = [];
  const summaryResult = await streamNoteSummary(client, 'Meeting notes about Q4.', (d) => deltas.push(d));
  assert.deepEqual(summaryResult, {
    summary: '- Key point A\n- Key point B',
    finishReason: 'stop',
  });
  assert.deepEqual(deltas, ['- Key point A\n', '- Key point B']);

  // Explicit Save persists to App-private JSON storage and reloads cleanly
  const saved = await appendSavedNote(client, 'Meeting notes about Q4.', summaryResult.summary);
  assert.equal(saved.length, 1);
  assert.equal(storageMap.has(SAVED_NOTES_PATH), true);
  assert.equal(writeCount, 1);

  const reloaded = await loadSavedNotes(client);
  assert.equal(reloaded.length, 1);
  assert.equal(reloaded[0].summary, summaryResult.summary);

  // Delete removes the saved note
  const afterDelete = await deleteSavedNote(client, reloaded[0].id);
  assert.deepEqual(afterDelete, []);

  // Permission errors, unavailable storage, bogus STORAGE_NOT_FOUND, and corrupt JSON MUST rethrow and NEVER write
  const protectedWriteCases = [
    createNimiError({ message: 'Bogus legacy code', reasonCode: 'STORAGE_NOT_FOUND', source: 'runtime' }),
    createNimiError({ message: 'Permission denied', reasonCode: 'PRINCIPAL_UNAUTHORIZED', source: 'runtime' }),
    Object.assign(new Error('Permission denied'), { code: 'runtime-permission-denied', reasonCode: 'runtime-permission-denied' }),
    createNimiError({ message: 'Storage unavailable', reasonCode: 'APP_STORAGE_UNAVAILABLE', source: 'runtime' }),
    createNimiError({ message: 'Corrupt JSON', reasonCode: 'PROTOCOL_ENVELOPE_INVALID', source: 'runtime' }),
  ];

  for (const error of protectedWriteCases) {
    let writes = 0;
    const failingClient = {
      storage: {
        readJson: async () => { throw error; },
        writeJson: async () => {
          writes += 1;
          return { value: [], sizeBytes: 2 };
        },
      },
    };
    await assert.rejects(loadSavedNotes(failingClient), (caught) => caught === error);
    await assert.rejects(appendSavedNote(failingClient, 'note', 'summary'), (caught) => caught === error);
    assert.equal(writes, 0);
  }

  // Malformed stored JSON structure must throw instead of silently overwriting user data with []
  {
    let writes = 0;
    const malformedClient = {
      storage: {
        readJson: async () => ({ value: { unexpected: true }, sizeBytes: 20 }),
        writeJson: async () => {
          writes += 1;
          return { value: [], sizeBytes: 2 };
        },
      },
    };
    await assert.rejects(loadSavedNotes(malformedClient), /malformed/i);
    await assert.rejects(appendSavedNote(malformedClient, 'note', 'summary'), /malformed/i);
    assert.equal(writes, 0);
  }
});

test('hello-nimi-app: isSlotConfigured accepts real SDK postures and rejects bogus ready', () => {
  const localPosture = modelConfigCapabilityPosture(
    { capabilityContract: 'text.generate', requiredFeatures: [], route: { oneofKind: 'local', local: {} } },
    undefined,
  );
  const cloudPosture = modelConfigCapabilityPosture(
    {
      capabilityContract: 'text.generate',
      requiredFeatures: [],
      route: {
        oneofKind: 'cloud',
        cloud: {
          connectorRef: 'c1',
          target: { provider: 'openai', modelId: 'gpt-4.1-mini', targetSource: 'catalog' },
        },
      },
    },
    undefined,
  );
  const externalPosture = modelConfigCapabilityPosture(
    {
      capabilityContract: 'text.generate',
      requiredFeatures: [],
      route: { oneofKind: 'external', external: { executorRef: 'ollama', targetRef: 'llama3' } },
    },
    undefined,
  );

  assert.equal(isSlotConfigured({ source: 'local', posture: localPosture }), true);
  assert.equal(isSlotConfigured({ source: 'cloud', posture: cloudPosture }), true);
  assert.equal(isSlotConfigured({ source: 'local-service', posture: externalPosture }), true);

  assert.equal(isSlotConfigured(null), false);
  assert.equal(isSlotConfigured({ source: 'unset', posture: 'not-configured' }), false);
  assert.equal(isSlotConfigured({ source: 'local', posture: 'local-configuration-blocked' }), false);
  assert.equal(isSlotConfigured({ source: 'local', posture: 'ready' }), false);
});

test('hello-nimi-app main.ts: rejects bogus ready posture, supports Cancel, and blocks stale scope/account async overwrites', async () => {
  // 1. Refresh unrecognized posture and respect a refusal from Nimi Center.
  {
    let streamCalls = 0;
    const scopeCtrl = new AbortController();
    const scope = {
      viewKey: 'acct-a',
      signal: scopeCtrl.signal,
      features: { modelSettings: true, localAgents: false, agentManagement: false },
      client: {
        ai: {
          text: {
            streamTurn: async () => {
              streamCalls += 1;
              throw new Error('must not stream on bogus ready posture');
            },
          },
        },
        storage: {
          readJson: async () => {
            throw createNimiError({ message: 'Missing', reasonCode: 'APP_STORAGE_ENTRY_NOT_FOUND', source: 'runtime' });
          },
          writeJson: async (_p, value) => ({ value, sizeBytes: 2 }),
        },
      },
    };

    const harness = createHelloAppHarness(scope, { slotId: 'main', source: 'local', posture: 'ready' });
    harness.shell.gateResult = { ok: false, prompted: true };
    await mountHelloNimiApp(harness.doc, harness.shell);
    assert.equal(harness.summarizeButton.textContent, 'Summarize');
    harness.input.value = 'My note';
    harness.form.submit();
    await flushMicrotasks();
    assert.deepEqual(harness.shell.refreshedSlots, ['main']);
    assert.deepEqual(harness.shell.requests, [{ feature: 'Summarize note', action: 'ai', slotId: 'main' }]);
    assert.equal(streamCalls, 0);
  }

  // 2. Cancel mid-stream aborts cleanly, leaves Save disabled, and never writes storage
  {
    const gate = createDeferred();
    let writeCalls = 0;
    const scopeCtrl = new AbortController();
    const scope = {
      viewKey: 'acct-cancel',
      signal: scopeCtrl.signal,
      features: { modelSettings: true, localAgents: false, agentManagement: false },
      client: {
        ai: {
          text: {
            streamTurn: async (input) => ({
              cancel: async () => {},
              async *[Symbol.asyncIterator]() {
                yield { type: 'delta', sequence: '1', traceId: 't1', itemIndex: 0, text: 'Partial ' };
                await gate.promise;
                if (input.signal?.aborted) {
                  throw input.signal.reason ?? new Error('aborted');
                }
                yield { type: 'delta', sequence: '2', traceId: 't1', itemIndex: 0, text: 'late chunk' };
                yield { type: 'completed', sequence: '3', traceId: 't1', finishReason: 'stop' };
              },
            }),
          },
        },
        storage: {
          readJson: async () => {
            throw createNimiError({ message: 'Missing', reasonCode: 'APP_STORAGE_ENTRY_NOT_FOUND', source: 'runtime' });
          },
          writeJson: async (_p, value) => {
            writeCalls += 1;
            return { value, sizeBytes: 2 };
          },
        },
      },
    };

    const harness = createHelloAppHarness(scope, { slotId: 'main', source: 'local', posture: 'local-configured' });
    await mountHelloNimiApp(harness.doc, harness.shell);
    assert.equal(harness.summarizeButton.textContent, 'Summarize');

    harness.input.value = 'Cancelable note';
    harness.form.submit();
    await flushMicrotasks();

    assert.equal(harness.cancelButton.disabled, false);
    assert.equal(harness.saveButton.disabled, true);
    assert.equal(harness.summaryOutput.textContent, 'Partial ');

    harness.cancelButton.click();
    gate.resolve();
    await flushMicrotasks();

    assert.equal(harness.cancelButton.disabled, true);
    assert.equal(harness.saveButton.disabled, true);
    assert.equal(harness.summaryOutput.textContent, 'Partial ');
    assert.match(harness.statusBanner.textContent, /cancelled/i);
    assert.equal(writeCalls, 0);
  }

  // 3. Scope/account change immediately clears Account A UI and drops late Account A load, stream, and save results
  {
    const loadADeferred = createDeferred();
    const loadBDeferred = createDeferred();
    const streamADeferred = createDeferred();
    const saveADeferred = createDeferred();

    const scopeACtrl = new AbortController();
    const scopeBCtrl = new AbortController();

    let scopeASavePhase = false;
    const scopeA = {
      viewKey: 'acct-a',
      signal: scopeACtrl.signal,
      features: { modelSettings: true, localAgents: false, agentManagement: false },
      client: {
        ai: {
          text: {
            streamTurn: async () => ({
              cancel: async () => {},
              async *[Symbol.asyncIterator]() {
                if (scopeASavePhase) {
                  yield { type: 'delta', sequence: '1', traceId: 't-save', itemIndex: 0, text: 'Draft A' };
                  yield { type: 'completed', sequence: '2', traceId: 't-save', finishReason: 'stop' };
                  return;
                }
                yield { type: 'delta', sequence: '1', traceId: 't-a', itemIndex: 0, text: 'Account A secret ' };
                await streamADeferred.promise;
                yield { type: 'delta', sequence: '2', traceId: 't-a', itemIndex: 0, text: 'late output' };
                yield { type: 'completed', sequence: '3', traceId: 't-a', finishReason: 'stop' };
              },
            }),
          },
        },
        storage: {
          readJson: async () => loadADeferred.promise,
          writeJson: async () => saveADeferred.promise,
        },
      },
    };

    const scopeB = {
      viewKey: 'acct-b',
      signal: scopeBCtrl.signal,
      features: { modelSettings: true, localAgents: false, agentManagement: false },
      client: {
        ai: {
          text: {
            streamTurn: async () => ({
              cancel: async () => {},
              async *[Symbol.asyncIterator]() {
                yield { type: 'delta', sequence: '1', traceId: 't-b', itemIndex: 0, text: 'Summary B' };
                yield { type: 'completed', sequence: '2', traceId: 't-b', finishReason: 'stop' };
              },
            }),
          },
        },
        storage: {
          readJson: async () => loadBDeferred.promise,
          writeJson: async (_p, value) => ({ value, sizeBytes: 10 }),
        },
      },
    };

    const harness = createHelloAppHarness(scopeA, { slotId: 'main', source: 'cloud', posture: 'cloud-configured' });
    const mountPromise = mountHelloNimiApp(harness.doc, harness.shell);
    await flushMicrotasks();

    // Start streaming on Account A while Account A's initial loadSavedNotes is still pending
    harness.input.value = 'Secret A note';
    harness.form.submit();
    await flushMicrotasks();
    assert.equal(harness.summaryOutput.textContent, 'Account A secret ');

    // Switch to Account B before Account A's load or stream finishes
    scopeACtrl.abort(new Error('account switched'));
    harness.shell.scope = scopeB;
    harness.shell.emit('nimi:scope-change', { scope: scopeB, viewKey: scopeB.viewKey });
    await flushMicrotasks();

    // Immediately after scope change, Account A output/notes must be cleared before Account B finishes loading
    assert.equal(harness.savedList.children.length, 0);
    assert.equal(harness.savedEmpty.hidden, false);
    assert.equal(harness.summaryOutput.textContent, '');
    assert.equal(harness.saveButton.disabled, true);

    // Now resolve Account A's stale loadSavedNotes AND stale stream!
    loadADeferred.resolve({
      value: [{ id: 'a-1', note: 'Secret A', summary: 'Secret A summary', savedAt: '2026-01-01T00:00:00Z' }],
      sizeBytes: 64,
    });
    streamADeferred.resolve();
    await mountPromise;
    await flushMicrotasks();

    // Account B UI must STILL be clean — zero leakage from Account A!
    assert.equal(harness.savedList.children.length, 0);
    assert.equal(harness.summaryOutput.textContent, '');
    assert.equal(harness.saveButton.disabled, true);

    // Resolve Account B's saved notes -> ONLY Account B's note appears
    loadBDeferred.resolve({
      value: [{ id: 'b-1', note: 'Account B note', summary: 'Account B summary', savedAt: '2026-01-02T00:00:00Z' }],
      sizeBytes: 64,
    });
    await flushMicrotasks();
    assert.equal(harness.savedList.children.length, 1);
    assert.equal(harness.savedList.children[0].children[1].textContent, 'Account B summary');

    // Verify nimi:revoked clears everything immediately
    scopeBCtrl.abort(new Error('revoked'));
    harness.shell.scope = null;
    harness.shell.emit('nimi:revoked', { reasonCode: 'APP_SCOPE_REVOKED' });
    await flushMicrotasks();
    assert.equal(harness.savedList.children.length, 0);
    assert.equal(harness.input.value, '');
    assert.equal(harness.summaryOutput.textContent, '');
    assert.equal(harness.saveButton.disabled, true);
    assert.match(harness.statusBanner.textContent, /revoked/i);

    // Verify in-flight save from a prior scope also cannot overwrite after scope change
    scopeASavePhase = true;
    const scopeC1Ctrl = new AbortController();
    const scopeC2Ctrl = new AbortController();
    const saveSlow = createDeferred();
    const scopeC1 = {
      viewKey: 'acct-c1',
      signal: scopeC1Ctrl.signal,
      features: { modelSettings: true, localAgents: false, agentManagement: false },
      client: {
        ai: scopeA.client.ai,
        storage: {
          readJson: async () => ({ value: [], sizeBytes: 2 }),
          writeJson: async () => saveSlow.promise,
        },
      },
    };
    const scopeC2 = {
      viewKey: 'acct-c2',
      signal: scopeC2Ctrl.signal,
      features: { modelSettings: true, localAgents: false, agentManagement: false },
      client: {
        ai: scopeB.client.ai,
        storage: {
          readJson: async () => ({ value: [], sizeBytes: 2 }),
          writeJson: async (_p, value) => ({ value, sizeBytes: 2 }),
        },
      },
    };
    const saveHarness = createHelloAppHarness(scopeC1, { slotId: 'main', source: 'local-service', posture: 'external-configured' });
    await mountHelloNimiApp(saveHarness.doc, saveHarness.shell);
    saveHarness.input.value = 'Draft note';
    saveHarness.form.submit();
    await flushMicrotasks();
    assert.equal(saveHarness.saveButton.disabled, false);

    // Start Save on C1, then switch to C2 before writeJson resolves
    saveHarness.saveButton.click();
    await flushMicrotasks();
    scopeC1Ctrl.abort(new Error('switched'));
    saveHarness.shell.scope = scopeC2;
    saveHarness.shell.emit('nimi:scope-change', { scope: scopeC2, viewKey: scopeC2.viewKey });
    await flushMicrotasks();

    // Resolve C1's stale writeJson -> must NOT populate C2's savedList!
    saveSlow.resolve({ value: [{ id: 'c1', note: 'Draft note', summary: 'Draft A', savedAt: '2026-01-01T00:00:00Z' }], sizeBytes: 50 });
    await flushMicrotasks();
    assert.equal(saveHarness.savedList.children.length, 0);

    // Verify in-flight delete from a prior scope cannot overwrite Account D2's notes after scope change
    const deleteSlow = createDeferred();
    const scopeD1Ctrl = new AbortController();
    const scopeD2Ctrl = new AbortController();
    const d1Note = { id: 'd1-note', note: 'D1', summary: 'D1 summary', savedAt: '2026-01-01T00:00:00Z' };
    const d2Note = { id: 'd2-note', note: 'D2', summary: 'D2 summary', savedAt: '2026-01-02T00:00:00Z' };
    const scopeD1 = {
      viewKey: 'acct-d1',
      signal: scopeD1Ctrl.signal,
      features: { modelSettings: true, localAgents: false, agentManagement: false },
      client: {
        ai: scopeA.client.ai,
        storage: {
          readJson: async () => ({ value: [d1Note], sizeBytes: 50 }),
          writeJson: async () => deleteSlow.promise,
        },
      },
    };
    const scopeD2 = {
      viewKey: 'acct-d2',
      signal: scopeD2Ctrl.signal,
      features: { modelSettings: true, localAgents: false, agentManagement: false },
      client: {
        ai: scopeB.client.ai,
        storage: {
          readJson: async () => ({ value: [d2Note], sizeBytes: 50 }),
          writeJson: async (_p, value) => ({ value, sizeBytes: 50 }),
        },
      },
    };
    const delHarness = createHelloAppHarness(scopeD1, { slotId: 'main', source: 'local', posture: 'local-configured' });
    await mountHelloNimiApp(delHarness.doc, delHarness.shell);
    assert.equal(delHarness.savedList.children.length, 1);
    const deleteBtn = delHarness.savedList.children[0].children[0].children[1];
    deleteBtn.click();
    await flushMicrotasks();

    // Switch to D2 while D1's delete writeJson is still in flight
    scopeD1Ctrl.abort(new Error('switched'));
    delHarness.shell.scope = scopeD2;
    delHarness.shell.emit('nimi:scope-change', { scope: scopeD2, viewKey: scopeD2.viewKey });
    await flushMicrotasks();
    assert.equal(delHarness.savedList.children.length, 1);
    assert.equal(delHarness.savedList.children[0].children[1].textContent, 'D2 summary');

    // Resolve D1's stale delete -> D2's note must remain intact!
    deleteSlow.resolve({ value: [], sizeBytes: 2 });
    await flushMicrotasks();
    assert.equal(delHarness.savedList.children.length, 1);
    assert.equal(delHarness.savedList.children[0].children[1].textContent, 'D2 summary');
  }
});

test('hello-nimi-app: serializes consecutive deletes and overlapping save+delete without lost updates', async () => {
  // 1. UI consecutive delete A then delete B with inverted async storage timing
  {
    const noteA = { id: 'note-a', note: 'Note A', summary: 'Summary A', savedAt: '2026-01-01T00:00:00Z' };
    const noteB = { id: 'note-b', note: 'Note B', summary: 'Summary B', savedAt: '2026-01-02T00:00:00Z' };
    let stored = [noteA, noteB];
    let writeIndex = 0;
    const firstWriteGate = createDeferred();
    let readCount = 0;

    const scopeCtrl = new AbortController();
    const client = {
      ai: {
        text: {
          streamTurn: async () => ({
            cancel: async () => {},
            async *[Symbol.asyncIterator]() {
              yield { type: 'delta', sequence: '1', traceId: 't1', itemIndex: 0, text: 'Unused' };
              yield { type: 'completed', sequence: '2', traceId: 't1', finishReason: 'stop' };
            },
          }),
        },
      },
      storage: {
        readJson: async () => {
          readCount += 1;
          return { value: [...stored], sizeBytes: Buffer.byteLength(JSON.stringify(stored)) };
        },
        writeJson: async (_p, value) => {
          const currentWrite = ++writeIndex;
          // Invert timing: first write is slower than the second write.
          if (currentWrite === 1) {
            await firstWriteGate.promise;
          }
          stored = [...value];
          return { value: [...stored], sizeBytes: Buffer.byteLength(JSON.stringify(stored)) };
        },
      },
    };
    const scope = {
      viewKey: 'acct-del-seq',
      signal: scopeCtrl.signal,
      features: { modelSettings: true, localAgents: false, agentManagement: false },
      client,
    };

    const harness = createHelloAppHarness(scope, { slotId: 'main', source: 'local', posture: 'local-configured' });
    await mountHelloNimiApp(harness.doc, harness.shell);
    assert.equal(harness.savedList.children.length, 2);

    const deleteBtnA = harness.savedList.children[0].children[0].children[1];
    const deleteBtnB = harness.savedList.children[1].children[0].children[1];

    // Click Delete A -> Save AND all Delete buttons must disable immediately
    deleteBtnA.click();
    await flushMicrotasks();
    assert.equal(deleteBtnA.disabled, true);
    assert.equal(deleteBtnB.disabled, true);
    assert.equal(harness.saveButton.disabled, true);

    // Even if Delete B is triggered programmatically while Delete A's slow write is in flight,
    // Delete B must wait in the shared queue rather than reading stale [A, B].
    const readsBeforeSecondDispatch = readCount;
    deleteBtnB.dispatchEvent(new Event('click'));
    await flushMicrotasks();
    assert.equal(readCount, readsBeforeSecondDispatch);

    firstWriteGate.resolve();
    await flushMicrotasks();

    // Final UI and reloaded storage must contain neither A nor B
    assert.equal(harness.savedList.children.length, 0);
    assert.equal(harness.savedEmpty.hidden, false);
    assert.deepEqual(await loadSavedNotes(client), []);
  }

  // 2. Direct concurrent deleteSavedNote(A) + deleteSavedNote(B) with inverted async storage timing
  {
    const noteA = { id: 'store-a', note: 'A', summary: 'SA', savedAt: '2026-01-01T00:00:00Z' };
    const noteB = { id: 'store-b', note: 'B', summary: 'SB', savedAt: '2026-01-02T00:00:00Z' };
    let stored = [noteA, noteB];
    let writeIndex = 0;
    const slowFirstWrite = createDeferred();
    const client = {
      storage: {
        readJson: async () => ({ value: [...stored], sizeBytes: 100 }),
        writeJson: async (_p, value) => {
          if (++writeIndex === 1) await slowFirstWrite.promise;
          stored = [...value];
          return { value: [...stored], sizeBytes: 100 };
        },
      },
    };

    const p1 = deleteSavedNote(client, 'store-a');
    const p2 = deleteSavedNote(client, 'store-b');
    await flushMicrotasks();
    slowFirstWrite.resolve();
    await Promise.all([p1, p2]);
    assert.deepEqual(await loadSavedNotes(client), []);
  }

  // 3. UI overlapping Save new note + Delete existing note A (both orders, inverted write timing)
  for (const order of ['save-first', 'delete-first']) {
    const noteA = { id: 'existing-a', note: 'Old A', summary: 'Old summary A', savedAt: '2026-01-01T00:00:00Z' };
    let stored = [noteA];
    let writeIndex = 0;
    const firstWriteGate = createDeferred();
    const scopeCtrl = new AbortController();

    const client = {
      ai: {
        text: {
          streamTurn: async () => ({
            cancel: async () => {},
            async *[Symbol.asyncIterator]() {
              yield { type: 'delta', sequence: '1', traceId: 't-new', itemIndex: 0, text: 'Fresh summary' };
              yield { type: 'completed', sequence: '2', traceId: 't-new', finishReason: 'stop' };
            },
          }),
        },
      },
      storage: {
        readJson: async () => ({ value: [...stored], sizeBytes: Buffer.byteLength(JSON.stringify(stored)) }),
        writeJson: async (_p, value) => {
          if (++writeIndex === 1) {
            await firstWriteGate.promise;
          }
          stored = [...value];
          return { value: [...stored], sizeBytes: Buffer.byteLength(JSON.stringify(stored)) };
        },
      },
    };
    const scope = {
      viewKey: `acct-overlap-${order}`,
      signal: scopeCtrl.signal,
      features: { modelSettings: true, localAgents: false, agentManagement: false },
      client,
    };

    const harness = createHelloAppHarness(scope, { slotId: 'main', source: 'cloud', posture: 'cloud-configured' });
    await mountHelloNimiApp(harness.doc, harness.shell);
    assert.equal(harness.savedList.children.length, 1);

    // Summarize a new note so Save is enabled
    harness.input.value = 'Fresh note';
    harness.form.submit();
    await flushMicrotasks();
    assert.equal(harness.saveButton.disabled, false);

    const deleteBtnA = harness.savedList.children[0].children[0].children[1];
    if (order === 'save-first') {
      harness.saveButton.click();
      await flushMicrotasks();
      assert.equal(harness.saveButton.disabled, true);
      assert.equal(deleteBtnA.disabled, true);
      deleteBtnA.dispatchEvent(new Event('click'));
    } else {
      deleteBtnA.click();
      await flushMicrotasks();
      assert.equal(deleteBtnA.disabled, true);
      assert.equal(harness.saveButton.disabled, true);
      harness.saveButton.dispatchEvent(new Event('click'));
    }

    await flushMicrotasks();
    firstWriteGate.resolve();
    await flushMicrotasks();

    // Reloaded storage AND UI must preserve the new note and remove A
    const reloaded = await loadSavedNotes(client);
    assert.equal(reloaded.length, 1, `order=${order}`);
    assert.equal(reloaded[0].note, 'Fresh note');
    assert.equal(reloaded[0].summary, 'Fresh summary');
    assert.equal(harness.savedList.children.length, 1);
    assert.equal(harness.savedList.children[0].children[1].textContent, 'Fresh summary');
    assert.equal(harness.saveButton.disabled, true);
  }
});

test('hello-nimi-app: validates finishReason and non-empty summary before enabling Save', async () => {
  async function runSummaryCase(events, editAt) {
    let writeCalls = 0;
    const scopeCtrl = new AbortController();
    const scope = {
      viewKey: 'acct-finish-reason',
      signal: scopeCtrl.signal,
      features: { modelSettings: true, localAgents: false, agentManagement: false },
      client: {
        ai: {
          text: {
            streamTurn: async () => ({
              cancel: async () => {},
              async *[Symbol.asyncIterator]() {
                for (const event of events) yield event;
              },
            }),
          },
        },
        storage: {
          readJson: async () => {
            throw createNimiError({ message: 'Missing', reasonCode: 'APP_STORAGE_ENTRY_NOT_FOUND', source: 'runtime' });
          },
          writeJson: async (_p, value) => {
            writeCalls += 1;
            return { value, sizeBytes: 2 };
          },
        },
      },
    };
    const harness = createHelloAppHarness(scope, { slotId: 'main', source: 'local', posture: 'local-configured' });
    await mountHelloNimiApp(harness.doc, harness.shell);
    harness.input.value = 'Long note to summarize';
    harness.form.submit();
    const editNote = () => {
      harness.input.value = 'A different note';
      harness.input.dispatchEvent(new Event('input'));
    };
    if (editAt === 'streaming') editNote();
    await flushMicrotasks();
    if (editAt === 'completed') {
      assert.equal(harness.saveButton.disabled, false);
      editNote();
    }

    // Attempting to click or dispatch Save must not write anything when Save is disabled
    harness.saveButton.click();
    harness.saveButton.dispatchEvent(new Event('click'));
    await flushMicrotasks();
    return { harness, writeCalls };
  }

  for (const editAt of ['streaming', 'completed']) {
    const { harness, writeCalls } = await runSummaryCase([
      { type: 'delta', sequence: '1', traceId: 't-edit', itemIndex: 0, text: 'Previous summary' },
      { type: 'completed', sequence: '2', traceId: 't-edit', finishReason: 'stop' },
    ], editAt);
    assert.equal(harness.summaryOutput.textContent, '');
    assert.equal(harness.saveButton.disabled, true);
    assert.match(harness.statusBanner.textContent, /Note changed/);
    assert.equal(writeCalls, 0);
  }

  // 1. finishReason: 'length' keeps partial readable summary visible, shows truncation warning, keeps Save disabled
  {
    const { harness, writeCalls } = await runSummaryCase([
      { type: 'delta', sequence: '1', traceId: 't-len', itemIndex: 0, text: '- Bullet 1 (cut off' },
      { type: 'completed', sequence: '2', traceId: 't-len', finishReason: 'length' },
    ]);
    assert.equal(harness.summaryOutput.textContent, '- Bullet 1 (cut off');
    assert.equal(harness.saveButton.disabled, true);
    assert.equal(harness.statusBanner.hidden, false);
    assert.match(harness.statusBanner.textContent, /truncated/i);
    assert.equal(writeCalls, 0);
  }

  // 2. finishReason: 'stop' with empty or whitespace-only text keeps Save disabled
  for (const emptyText of ['', '   \n\t  ']) {
    const { harness, writeCalls } = await runSummaryCase([
      ...(emptyText ? [{ type: 'delta', sequence: '1', traceId: 't-empty', itemIndex: 0, text: emptyText }] : []),
      { type: 'completed', sequence: '2', traceId: 't-empty', finishReason: 'stop' },
    ]);
    assert.equal(harness.saveButton.disabled, true);
    assert.equal(harness.statusBanner.hidden, false);
    assert.match(harness.statusBanner.textContent, /empty/i);
    assert.equal(writeCalls, 0);
  }

  // 3. finishReason: 'content-filter' shows error and keeps Save disabled
  {
    const { harness, writeCalls } = await runSummaryCase([
      { type: 'delta', sequence: '1', traceId: 't-cf', itemIndex: 0, text: 'Filtered snippet' },
      { type: 'completed', sequence: '2', traceId: 't-cf', finishReason: 'content-filter' },
    ]);
    assert.equal(harness.saveButton.disabled, true);
    assert.equal(harness.statusBanner.hidden, false);
    assert.match(harness.statusBanner.textContent, /content-filter/i);
    assert.equal(writeCalls, 0);
  }
});

async function mountWebNotes() {
  const savedItem = { id: 'n-1', note: 'Saved note', summary: 'Saved summary', savedAt: '2026-01-01T00:00:00Z' };
  const identity = {
    status: 'signed-in',
    user: { displayName: 'Alice', accountId: 'a' },
    viewKey: 'identity-1',
    signal: new AbortController().signal,
  };
  let ctrl = new AbortController();
  const makeScope = (viewKey) => ({
    viewKey,
    signal: ctrl.signal,
    features: { modelSettings: true, localAgents: false, agentManagement: false },
    client: {
      ai: {
        text: {
          streamTurn: async () => ({
            cancel: async () => {},
            async *[Symbol.asyncIterator]() {
              yield { type: 'delta', sequence: '1', traceId: 't1', itemIndex: 0, text: 'Done summary' };
              yield { type: 'completed', sequence: '2', traceId: 't1', finishReason: 'stop' };
            },
          }),
        },
      },
      storage: {
        readJson: async () => ({ value: [savedItem], sizeBytes: 64 }),
        writeJson: async (_p, value) => ({ value, sizeBytes: 64 }),
      },
    },
  });

  const scope1 = makeScope('connection-1');
  const harness = createHelloAppHarness(scope1, { slotId: 'main', source: 'local', posture: 'local-configured' });
  const { shell } = harness;
  function changeScope(scope, viewKey, reason, retained, nextIdentity = identity) {
    const view = viewKey ? { viewKey, scope } : null;
    shell.scope = scope;
    shell.snapshot = {
      ...shell.snapshot,
      identity: nextIdentity,
      runtime: scope ? { status: 'connected', scope } : retained ? { status: 'recovering' } : { status: 'disconnected', reason },
      view,
      webView: view,
    };
    shell.emit('nimi:scope-change', { scope, viewKey, reason, retained });
    shell.emit('nimi:state-change', { snapshot: shell.snapshot });
  }
  changeScope(scope1, 'web-1-1', 'connected', false);
  await mountHelloNimiApp(harness.doc, shell);
  return {
    ...harness,
    identity,
    disconnect(retained = false) {
      ctrl.abort();
      changeScope(null, retained ? 'web-1-1' : null, retained ? 'transient-disconnect' : 'manual-disconnect', retained);
    },
    reconnect(retained = false, nextIdentity = identity) {
      ctrl = new AbortController();
      changeScope(makeScope('connection-2'), retained ? 'web-1-1' : 'web-1-2', 'connected', retained, nextIdentity);
    },
    signOut() {
      ctrl.abort();
      changeScope(null, null, 'signed-out', false, { status: 'signed-out' });
    },
  };
}

test('hello-nimi-app: manual reconnect preserves unsent input across fresh connection and Web view keys', async () => {
  const harness = await mountWebNotes();
  harness.input.value = 'Unsent draft';
  harness.disconnect();
  assert.equal(harness.input.value, 'Unsent draft');
  assert.equal(harness.savedList.children.length, 0);
  harness.reconnect();
  await flushMicrotasks();
  assert.equal(harness.input.value, 'Unsent draft');
  assert.equal(harness.savedList.children.length, 1);
  assert.equal(harness.shell.requests.length, 0);
  assert.equal(harness.saveButton.disabled, true);
});

test('hello-nimi-app: reconnect cancels in-flight work and never replays an old submission', async () => {
  for (const phase of ['stream', 'slot refresh']) {
    const harness = await mountWebNotes();
    const pending = createDeferred();
    let cancelCalls = 0;
    if (phase === 'stream') {
      harness.shell.scope.client.ai.text.streamTurn = async () => ({
        cancel: async () => { cancelCalls++; },
        async *[Symbol.asyncIterator]() {
          yield { type: 'delta', sequence: '1', traceId: 't1', itemIndex: 0, text: 'Partial' };
          await pending.promise;
          yield { type: 'completed', sequence: '2', traceId: 't1', finishReason: 'stop' };
        },
      });
    } else {
      harness.shell.slot = null;
      harness.shell.refreshSlot = () => pending.promise;
    }
    harness.input.value = 'First note';
    harness.form.submit();
    await flushMicrotasks();
    if (phase === 'stream') assert.equal(harness.summaryOutput.textContent, 'Partial');
    harness.disconnect();
    if (phase === 'stream') assert.equal(cancelCalls, 1);
    harness.reconnect();
    pending.resolve();
    await flushMicrotasks();
    assert.equal(harness.shell.requests.length, phase === 'stream' ? 1 : 0, phase);
    assert.equal(harness.summaryOutput.textContent, '');
    assert.equal(harness.saveButton.disabled, true);
  }
});

test('hello-nimi-app: disconnected drafts stay private on identity changes, sign-out or revocation', async () => {
  for (const reason of ['account change', 'unknown identity', 'signed-out', 'pending revocation', 'revoked']) {
    const harness = await mountWebNotes();
    const { shell, identity } = harness;
    harness.input.value = 'Private draft';
    harness.disconnect();
    assert.equal(harness.input.value, 'Private draft');
    if (reason === 'account change') {
      harness.reconnect(false, { ...identity, user: { displayName: 'Bob', accountId: 'b' } });
    } else if (reason === 'unknown identity') {
      harness.reconnect(false, { ...identity, user: null, signal: new AbortController().signal });
    } else if (reason === 'revoked') {
      shell.emit('nimi:revoked', {});
    } else {
      // With no view left the Shell can report an identity change without a scope change.
      shell.snapshot = reason === 'signed-out'
        ? { ...shell.snapshot, identity: { status: 'signed-out' } }
        : { ...shell.snapshot, pendingRevocation: true };
      shell.emit('nimi:state-change', { snapshot: shell.snapshot });
    }
    assert.equal(harness.input.value, '', reason);
  }
});

test('hello-nimi-app: preserves the retained Web workspace and clears private content on sign-out', async () => {
  const harness = await mountWebNotes();

  assert.equal(harness.savedList.children.length, 1);
  harness.input.value = 'User draft in progress';
  harness.form.submit();
  await flushMicrotasks();
  assert.equal(harness.summaryOutput.textContent, 'Done summary');
  assert.equal(harness.saveButton.disabled, false);

  harness.disconnect(true);
  await flushMicrotasks();

  assert.equal(harness.input.value, 'User draft in progress');
  assert.equal(harness.summaryOutput.textContent, 'Done summary');
  assert.equal(harness.savedList.children.length, 1);
  assert.equal(harness.saveButton.disabled, true);

  harness.reconnect(true);
  await flushMicrotasks();

  assert.equal(harness.input.value, 'User draft in progress');
  assert.equal(harness.savedList.children.length, 1);
  assert.equal(harness.summaryOutput.textContent, '');
  assert.equal(harness.saveButton.disabled, true);

  // Summarize again so summaryOutput and confirmedDraft are populated before sign-out
  harness.form.submit();
  await flushMicrotasks();
  assert.equal(harness.summaryOutput.textContent, 'Done summary');
  assert.equal(harness.saveButton.disabled, false);

  harness.signOut();
  await flushMicrotasks();

  assert.equal(harness.input.value, '');
  assert.equal(harness.summaryOutput.textContent, '');
  assert.equal(harness.savedList.children.length, 0);
  assert.equal(harness.savedEmpty.hidden, false);
  assert.equal(harness.saveButton.disabled, true);
});

test('hello-nimi-app passes app-tools manifest v2, NIMI_APP.md/zh, AST, and forbidden-pattern checks', () => {
  const appDir = path.join(EXAMPLES_ROOT, 'apps', 'hello-nimi-app');
  const manifestYaml = readFileSync(path.join(appDir, 'nimi.app.yaml'), 'utf8');
  const pkgJson = JSON.parse(readFileSync(path.join(appDir, 'package.json'), 'utf8'));

  const result = validateAppProjectInputs(appDir, manifestYaml, pkgJson, false);
  assert.equal(result.manifest.app_id, 'dev.nimi.examples.hello-notes');
  assert.deepEqual([...result.manifest.carriers], ['managed-web', 'web']);
  assert.equal(result.warnings.length, 0);
});

test('pc-app-tunnel passes app-tools manifest v2, tunnel allowlist, NIMI_APP.md, AST, and forbidden-pattern checks', () => {
  const appDir = path.join(EXAMPLES_ROOT, 'apps', 'pc-app-tunnel');
  const manifestYaml = readFileSync(path.join(appDir, 'nimi.app.yaml'), 'utf8');
  const pkgJson = JSON.parse(readFileSync(path.join(appDir, 'package.json'), 'utf8'));

  const result = validateAppProjectInputs(appDir, manifestYaml, pkgJson, false);
  assert.equal(result.manifest.app_id, 'dev.nimi.examples.tunnel-notes');
  assert.equal(result.manifest.remote_access?.mode, 'pc-app-tunnel');
  assert.equal(result.manifest.remote_access?.routes?.length, 2);
  assert.equal(result.warnings.length, 0);
});

test('pc-app-tunnel clears revoked data and ignores late responses, including after reconnect', async t => {
  const ids = ['note-form', 'note-title', 'add-button', 'refresh-button', 'notes-list', 'status-message', 'tunnel-status'];
  const elements = Object.fromEntries(ids.map(id => [id, new FakeElement('div', id)]));
  const doc = { getElementById: id => elements[id], createElement: tag => new FakeElement(tag) };
  const { shell } = createHelloAppHarness({ signal: new AbortController().signal });
  const late = createDeferred();
  const request = t.mock.method(globalThis, 'fetch', async () => late.promise);
  const initial = mountTunnelNotes(doc, shell);
  elements['note-title'].value = 'old draft';
  shell.emit('nimi:revoked');
  assert.equal(request.mock.calls[0].arguments[1].signal.aborted, true);
  assert.equal(elements['note-title'].value, '');
  elements['refresh-button'].click();
  assert.equal(request.mock.callCount(), 1);
  request.mock.mockImplementation(async () => Response.json({ notes: [{ id: 'new', text: 'fresh' }] }));
  shell.scope = { signal: new AbortController().signal };
  shell.emit('nimi:scope-change', { scope: shell.scope });
  await flushMicrotasks();
  late.resolve(Response.json({ notes: [{ id: 'old', text: 'stale' }] }));
  await initial;
  const list = elements['notes-list'];
  assert.equal(list.children[0].children[0].textContent, 'fresh');
  request.mock.mockImplementation(async () => Response.json({ error: 'unexpected response' }));
  elements['refresh-button'].click();
  await flushMicrotasks();
  assert.match(elements['status-message'].textContent, /Invalid notes/);
  assert.equal(list.children[0].children[0].textContent, 'fresh');
  shell.emit('nimi:scope-change', { scope: null });
  assert.equal(list.children.length, 0);
  assert.equal(elements['add-button'].disabled, true);
});

test('pc-app-tunnel local API handles GET/POST /api/notes and GET/DELETE /api/notes/:id', async () => {
  const server = createServer(createTunnelNotesHandler());
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    const emptyRes = await fetch(`${baseUrl}/api/notes`);
    assert.equal(emptyRes.status, 200);
    assert.deepEqual(await emptyRes.json(), { notes: [] });

    const createdRes = await fetch(`${baseUrl}/api/notes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'Hello tunnel' }),
    });
    assert.equal(createdRes.status, 201);
    const { note } = await createdRes.json();
    assert.equal(note.text, 'Hello tunnel');
    assert.equal((await fetch(`${baseUrl}/api/notes/%zz`)).status, 400);
    assert.equal((await fetch(`${baseUrl}/api/notes`, {
      method: 'POST', body: 'x'.repeat(16 * 1024 + 1),
    })).status, 413);

    const getRes = await fetch(`${baseUrl}/api/notes/${note.id}`);
    assert.equal(getRes.status, 200);

    const delRes = await fetch(`${baseUrl}/api/notes/${note.id}`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);
    assert.deepEqual(await delRes.json(), { deleted: true, id: note.id });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('pc-app-tunnel/server/local-api.mjs starts and serves requests from a directory path containing spaces', async () => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'nimi pc tunnel with spaces '));
  const scriptCopy = path.join(tempDir, 'local-api.mjs');
  copyFileSync(path.join(EXAMPLES_ROOT, 'apps', 'pc-app-tunnel', 'server', 'local-api.mjs'), scriptCopy);

  const child = spawn(process.execPath, [scriptCopy], {
    env: { ...process.env, PORT: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    const baseUrl = await new Promise((resolve, reject) => {
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => reject(new Error(`Timed out waiting for local-api.mjs startup. stdout=${stdout} stderr=${stderr}`)), 5_000);
      child.stdout.on('data', (chunk) => {
        stdout += chunk.toString('utf8');
        const match = /http:\/\/127\.0\.0\.1:(\d+)/u.exec(stdout);
        if (match) {
          clearTimeout(timer);
          resolve(match[0]);
        }
      });
      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString('utf8');
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`local-api.mjs exited early (${code}). stdout=${stdout} stderr=${stderr}`));
      });
    });

    const listRes = await fetch(`${baseUrl}/api/notes`);
    assert.equal(listRes.status, 200);
    assert.deepEqual(await listRes.json(), { notes: [] });
  } finally {
    child.kill('SIGTERM');
    await new Promise((resolve) => child.once('exit', resolve));
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test('runtime/cli-quickstart.sh passes bash -n, skips unset config honestly, and propagates invalid config failure', () => {
  const scriptPath = path.join(EXAMPLES_ROOT, 'runtime', 'cli-quickstart.sh');
  execFileSync('bash', ['-n', scriptPath], { stdio: 'pipe' });

  const stubDir = mkdtempSync(path.join(os.tmpdir(), 'nimi-cli-stub-'));
  const stubBin = path.join(stubDir, 'nimi');
  writeFileSync(
    stubBin,
    `#!/usr/bin/env bash
set -euo pipefail
case "\${1:-}" in
  version)
    echo "nimi v0.0.0-stub"
    ;;
  status|health|doctor)
    echo "stub $1"
    ;;
  config)
    if [ "\${2:-}" = "validate" ]; then
      if [ "\${STUB_CONFIG_VALID:-0}" = "1" ]; then
        echo "valid"
        exit 0
      fi
      echo "invalid config" >&2
      exit 1
    elif [ "\${2:-}" = "get" ]; then
      echo '{"ok":true}'
      exit 0
    fi
    exit 1
    ;;
  *)
    exit 1
    ;;
esac
`,
    'utf8',
  );
  chmodSync(stubBin, 0o755);

  try {
    const baseEnv = { ...process.env, PATH: `${stubDir}${path.delimiter}${process.env.PATH ?? ''}` };
    delete baseEnv.NIMI_RUNTIME_CONFIG_PATH;

    // 1. Unset NIMI_RUNTIME_CONFIG_PATH: prints version & skip note without running config validate
    const unsetRun = spawnSync('bash', [scriptPath], { env: baseEnv, encoding: 'utf8' });
    assert.equal(unsetRun.status, 0, unsetRun.stderr);
    assert.match(unsetRun.stdout, /nimi v0\.0\.0-stub/);
    assert.match(unsetRun.stdout, /NIMI_RUNTIME_CONFIG_PATH is unset/);
    assert.match(unsetRun.stdout, /does not verify Runtime configuration or health/);

    // 2. Set NIMI_RUNTIME_CONFIG_PATH with invalid config: MUST exit non-zero
    const invalidRun = spawnSync('bash', [scriptPath], {
      env: { ...baseEnv, NIMI_RUNTIME_CONFIG_PATH: '/tmp/bad.json', STUB_CONFIG_VALID: '0' },
      encoding: 'utf8',
    });
    assert.notEqual(invalidRun.status, 0);

    // 3. Set NIMI_RUNTIME_CONFIG_PATH with valid config: validates & prints config JSON
    const validRun = spawnSync('bash', [scriptPath], {
      env: { ...baseEnv, NIMI_RUNTIME_CONFIG_PATH: '/tmp/good.json', STUB_CONFIG_VALID: '1' },
      encoding: 'utf8',
    });
    assert.equal(validRun.status, 0);
    assert.match(validRun.stdout, /\{"ok":true\}/);
  } finally {
    rmSync(stubDir, { recursive: true, force: true });
  }
});
