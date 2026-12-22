import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { register } from 'tsx/esm/api';
import { parseAppManifestV2, projectShellBootstrapFromManifest } from '@nimiplatform/app-tools/vite';

test('Harness opens one Center and observes the recording slot without resetting the task draft', async t => {
  const manifest = parseAppManifestV2(await readFile(new URL('../nimi.app.yaml', import.meta.url), 'utf8'));
  const bootstrap = projectShellBootstrapFromManifest(manifest, { carrier: 'native' });
  assert.equal(bootstrap.appId, 'nimi.harness');
  assert.deepEqual(bootstrap.aiSlots.map(slot => [slot.slotId, slot.capabilityContract, slot.required]),
    [['transcription', 'audio.transcribe', false]]);
  const { window } = new JSDOM('<div id="root"></div>', { url: 'http://localhost', pretendToBeVisual: true });
  const { document } = window;
  for (const name of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement',
    'HTMLButtonElement', 'HTMLDialogElement', 'Element', 'Node', 'CustomEvent', 'MutationObserver',
    'customElements', 'CSSStyleSheet', 'ShadowRoot', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) {
    globalThis[name] = window[name];
  }
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  window.HTMLElement.prototype.scrollIntoView = () => {};
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  window.HTMLDialogElement.prototype.close = function () { this.open = false; };
  const unregister = register({ tsconfig: fileURLToPath(new URL('../tsconfig.json', import.meta.url)) });
  const { act, createElement: h } = await import('react');
  const { createRoot } = await import('react-dom/client');
  await import('@nimiplatform/app-shell/runtime');
  const { AppNavigationProvider } = await import('../src/shell/routes/app-navigation.tsx');
  const { AuthenticatedShell } = await import('../src/shell/authenticated-shell.tsx');
  const { draftsForScope } = await import('../src/product/session-drafts.ts');

  const reads = [];
  let config = { revision: '0', config: null, effectiveSelections: [] };
  const scope = {
    viewKey: 'test-scope', signal: new AbortController().signal,
    features: { modelSettings: true, localAgents: true, agentManagement: true },
    client: {
      aiConfig: {
        async get({ slotId }) { reads.push(slotId); return config; },
        async listOptions({ kind }) { return { kind, options: [], truncated: false }; },
      },
      storage: { async writeJson() {} },
    },
  };
  const bootstrapNode = document.createElement('script');
  bootstrapNode.id = 'nimi-shell-bootstrap';
  bootstrapNode.type = 'application/json';
  bootstrapNode.textContent = JSON.stringify(bootstrap);
  document.head.append(bootstrapNode);
  const shell = document.createElement('nimi-shell');
  shell.attachSession({
    account: { kind: 'home-managed' },
    getSnapshot: () => ({
      identity: { status: 'signed-in', user: { displayName: 'Test' } },
      runtime: { status: 'connected', scope }, busy: 'none', issue: null, pendingRevocation: false,
      revoked: false, view: { viewKey: scope.viewKey, scope }, webView: null,
    }),
    subscribe: () => () => {},
  }, { autoStart: false });
  document.body.prepend(shell);
  const root = createRoot(document.getElementById('root'));
  t.after(async () => {
    await act(async () => root.unmount());
    shell.remove();
    window.close();
    unregister();
  });
  const tasks = {
    sessionId: 'one', sessions: [{ id: 'one', title: 'Review', status: 'idle', agentBinding: 'opaque-1', partnerName: 'River' },
      { id: 'two', title: 'Notes', status: 'idle', agentBinding: 'opaque-2', partnerName: 'Sky' }],
    hasPartner: true, partnerName: 'River', permissionMode: 'workspace-edit',
    entries: [], activeTools: [], queued: [], snapshots: [],
    decisions: [{ id: 7, name: 'transcribe_audio', args: { path: 'notes.wav' }, allowSessionPermitted: false }],
  };
  let changed;
  let refreshes = 0;
  window.nimiHarness = {
    async snapshot(options) { if (options?.refreshPartners) refreshes++; return { ...tasks }; },
    onViewChanged(fn) { changed = fn; return () => { changed = undefined; }; },
  };
  const store = draftsForScope(scope);
  const draft = { text: 'Review the notes', requestId: crypto.randomUUID(), files: [{ ref: 'material-id/brief.txt', name: 'brief.txt' }] };
  store.put('one', draft);
  await act(async () => root.render(h(AppNavigationProvider, null, h(AuthenticatedShell, { scope }))));
  const composer = document.querySelector('.harness-composer-card textarea');
  assert.equal(composer.value, draft.text);
  assert.ok(document.body.textContent.includes('brief.txt'));
  assert.deepEqual(Array.from(document.querySelectorAll('.harness-sidebar__partner-filter option'), el => el.textContent).slice(1), ['River', 'Sky']);
  const pill = document.querySelector('nimi-model-pill');
  assert.equal(pill.getAttribute('slot-id'), 'transcription');
  assert.equal(pill.hasAttribute('slot'), false);
  const panel = shell.shadowRoot;
  for (const trigger of [document.querySelector('.harness-sidebar__footer-tools > button'), pill.shadowRoot.querySelector('button')]) {
    await act(async () => trigger.click());
    assert.equal(panel.querySelector('dialog').dataset.section, 'models');
    assert.equal(panel.querySelector('.center-models').dataset.slotId, 'transcription');
    await act(async () => shell.closeCenter());
  }
  let partnerOpens = 0;
  shell.addEventListener('nimi:open-agent-center', event => { partnerOpens++; event.preventDefault(); });
  await act(async () => document.querySelector('.harness-composer-controls button[aria-label]').click());
  assert.equal(partnerOpens, 1);
  assert.equal(document.querySelectorAll('nimi-shell').length, 1);
  assert.equal(document.querySelectorAll('.harness-model-search, [data-nimi-app-agent-center-entry]').length, 0);
  const alert = () => document.querySelector('.harness-decision-card [aria-live]').textContent;
  const action = name => Array.from(document.querySelectorAll('.harness-decision-card button')).find(b => b.textContent === name);
  assert.match(alert(), /Choose a speech model/);
  assert.equal(action('Allow once').disabled, true);
  assert.equal(action('Decline').disabled, false);
  assert.equal(action('Allow for session'), undefined);
  config = {
    revision: '1',
    config: { capabilities: [{ capabilityContract: 'audio.transcribe', requiredFeatures: [], route: { oneofKind: 'local', local: {} } }] },
    effectiveSelections: [{ capabilityContract: 'audio.transcribe', state: 'ready',
      resource: { oneofKind: 'local', local: { label: 'Speech on PC', configuredFeatures: [] } } }],
  };
  await act(async () => shell.refreshSlots());
  assert.ok(reads.length && reads.every(slotId => slotId === 'transcription'));
  assert.match(pill.shadowRoot.textContent, /Speech on PC/);
  assert.match(alert(), /speech model selected/);
  assert.equal(action('Allow once').disabled, false);
  assert.equal(document.querySelector('.harness-composer-card textarea'), composer);
  assert.equal(store.current('one'), draft);
  assert.equal(composer.value, draft.text);
  config.effectiveSelections[0].state = 'blocked';
  config.effectiveSelections[0].reasons = ['AI_ROUTE_UNSUPPORTED'];
  await act(async () => shell.refreshSlots());
  assert.match(alert(), /currently unavailable/);
  assert.equal(action('Allow once').disabled, true);
  assert.equal(action('Decline').disabled, false);
  const target = { provider: 'test', modelId: 'speech', targetSource: 'catalog' };
  config = {
    revision: '2',
    config: { capabilities: [{ capabilityContract: 'audio.transcribe', requiredFeatures: [],
      route: { oneofKind: 'cloud', cloud: { connectorRef: 'test-connector', target } } }] },
    effectiveSelections: [{ capabilityContract: 'audio.transcribe', state: 'ready',
      resource: { oneofKind: 'cloud', cloud: { target: { label: 'Cloud speech', target } } } }],
  };
  await act(async () => shell.refreshSlots());
  assert.match(pill.shadowRoot.textContent, /Cloud speech/);
  assert.match(alert(), /cloud service will receive this recording/);
  assert.equal(action('Allow once').disabled, false);
  assert.equal(document.querySelector('.harness-composer-card textarea'), composer);
  assert.equal(store.current('one'), draft);
  tasks.failureReasonCode = 'AI_CONFIG_NOT_FOUND';
  await act(async () => changed());
  const notice = () => document.querySelector('[data-testid="harness-partner-notice"]');
  assert.match(notice().textContent, /shared|all local partners/);
  await act(async () => notice().querySelector('button').click());
  assert.equal(partnerOpens, 2);
  tasks.hasPartner = false;
  tasks.failureReasonCode = undefined;
  await act(async () => changed());
  assert.match(notice().textContent, /No local partner/);
  tasks.hasPartner = true;
  await act(async () => window.dispatchEvent(new window.Event('focus')));
  assert.equal(refreshes, 1);
  assert.equal(notice(), null);
  assert.equal(store.current('one'), draft);
  window.nimiHarness.snapshot = async () => { throw new Error('Task data unavailable'); };
  await act(async () => changed());
  assert.equal(notice(), null);
  assert.match(document.querySelector('.harness-error-banner').textContent, /Task data unavailable/);
  assert.equal(document.querySelector('.harness-error-banner a'), null);
});

async function decisionView(t) {
  const { window } = new JSDOM('<div id="root"></div>', { url: 'http://localhost', pretendToBeVisual: true });
  const { document } = window;
  for (const name of ['window', 'document', 'HTMLElement', 'HTMLButtonElement', 'Element', 'Node',
    'CustomEvent', 'MutationObserver', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) {
    globalThis[name] = window[name];
  }
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const unregister = register({ tsconfig: fileURLToPath(new URL('../tsconfig.json', import.meta.url)) });
  const { act, createElement: h } = await import('react');
  const { createRoot } = await import('react-dom/client');
  const { ToolDecision } = await import('../src/product/tool-decision.tsx');
  const root = createRoot(document.getElementById('root'));
  t.after(async () => {
    await act(async () => root.unmount());
    window.close();
    unregister();
  });

  const render = props => act(async () => root.render(h(ToolDecision, {
    allowSessionPermitted: false, decide: async () => false, ...props,
  })));
  return { document, render };
}

test('file approval distinguishes sending a copy, checking in order and making a workspace copy', async t => {
  const { document, render } = await decisionView(t);
  const tool = { name: 'invoke_nimi_integration', effect: 'write', targetDisplayName: 'Desk A' };
  await render({ ...tool, args: { attachmentIds: ['picked-a'] }, attachments: ['first.zip · 22 B'] });
  const card = () => document.querySelector('.harness-decision-card').textContent;
  assert.match(card(), /Send these copies\?/);
  assert.match(card(), /Desk A.*first\.zip/);
  await render({ ...tool, args: { attachmentIds: ['picked-b', 'picked-a'] }, attachments: ['second.zip', 'first.zip'] });
  assert.match(card(), /even if the operation fails/);
  assert.match(card(), /A · second.zip.*B · first.zip/);
  await render({ name: 'open_attachment', args: { id: 'file-id' } });
  assert.match(card(), /Copy the attachment to the session folder\?/);
});

test('ToolDecision for transcribe_audio renders safely without a mounted <nimi-shell>', async t => {
  const { document, render } = await decisionView(t);
  await render({ name: 'transcribe_audio', args: { path: 'notes.wav' } });
  assert.equal(document.querySelector('nimi-shell'), null);
  const action = name => Array.from(document.querySelectorAll('.harness-decision-card button')).find(b => b.textContent === name);
  assert.match(document.querySelector('.harness-decision-card [aria-live]').textContent, /currently unavailable/);
  assert.equal(action('Allow once').disabled, true);
  assert.equal(action('Decline').disabled, false);
});
