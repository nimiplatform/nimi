import assert from 'node:assert/strict';
import test from 'node:test';
import { focusWorkbenchWindow, installWorkbenchPermissions, registerWorkspaceCommands } from '../dist-electron/workbench-host.js';

test('reopening a background workbench reuses the window and respects shutdown and renderer reset', async () => {
  let allowed = true, window;
  const actions = [];
  const host = {
    canActivate: () => allowed,
    current: () => window,
    async create() {
      actions.push('create');
      let restored = false, visible = false, focused = false;
      window = {
        isDestroyed: () => false,
        isMinimized: () => !restored, restore() { restored = true; actions.push('restore'); },
        isVisible: () => visible, show() { visible = true; actions.push('show'); },
        isFocused: () => focused, focus() { focused = true; actions.push('focus'); },
      };
    },
  };
  await Promise.all([focusWorkbenchWindow(host), focusWorkbenchWindow(host)]);
  assert.deepEqual(actions, ['create', 'restore', 'show', 'focus']);
  window = undefined;
  allowed = false;
  assert.equal(await focusWorkbenchWindow(host), false);
  assert.equal(window, undefined);
  allowed = true;
  const opening = focusWorkbenchWindow(host);
  allowed = false;
  assert.equal(await opening, false);
  assert.equal(actions.at(-1), 'create');
});

test('create and rebind consume only the current window selection and discard stale or cancelled picks', async () => {
  const handlers = new Map();
  const calls = [];
  const event = { sender: { isDestroyed: () => false } };
  let generation = 0;
  let selected = 'selected by the dialog';
  let picks = 0;
  registerWorkspaceCommands({ handle: (command, fn) => handlers.set(command, fn) }, {
    assertSender: sender => assert.equal(sender, event),
    generation: () => generation,
    async pickFolder() { picks++; return selected; },
    async callEngine(method, args) { calls.push([method, ...args]); return true; },
  });
  const create = handlers.get('harness:create');
  const bind = handlers.get('harness:set-workspace');
  await assert.rejects(create(event, 'from renderer'));
  await assert.rejects(bind(event, 'id', 'from renderer'));
  assert.equal(picks, 0);
  assert.equal(await create(event, true, 'partner'), true);
  selected = 'different project';
  assert.equal(await bind(event, 'id', true), true);
  const stale = bind(event, 'id', true);
  generation++;
  await assert.rejects(stale, /changed/);
  selected = undefined;
  assert.equal(await create(event, true), false);
  assert.equal(await bind(event, 'id', true), false);
  assert.equal(await create(event, false), true);
  assert.equal(await bind(event, 'id', false), true);
  assert.equal(picks, 5);
  assert.deepEqual(calls, [
    ['create', 'selected by the dialog', 'partner'],
    ['setWorkspace', 'id', 'different project'],
    ['create', undefined, undefined],
    ['setWorkspace', 'id', null],
  ]);
});

test('only the trusted workbench main frame can request or check sanitized clipboard writes', () => {
  let check, request;
  const url = 'file:///workbench/index.html';
  installWorkbenchPermissions({
    setPermissionRequestHandler(fn) { request = fn; },
    setPermissionCheckHandler(fn) { check = fn; },
  }, candidate => candidate === url);
  for (const [permission, isMainFrame, requestingUrl, expected] of [
    ['clipboard-sanitized-write', true, url, true],
    ['clipboard-sanitized-write', false, url, false],
    ['clipboard-sanitized-write', true, 'file:///other.html', false],
    ['clipboard-read', true, url, false],
    ['media', true, url, false],
    ['display-capture', true, url, false],
    ['unknown', true, url, false],
  ]) {
    const details = { isMainFrame, requestingUrl, mediaTypes: ['audio', 'video'] };
    let granted;
    request({}, permission, result => { granted = result; }, details);
    assert.equal(granted, expected);
    assert.equal(check({}, permission, 'file://', details), expected);
  }
});
