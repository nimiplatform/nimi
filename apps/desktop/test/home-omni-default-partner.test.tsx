import assert from 'node:assert/strict';
import test from 'node:test';
import { act } from 'react';
import { AgentLifecycleStatus } from '@nimiplatform/sdk/runtime/wire-types';
import { renderDesktopOmni } from './home-omni-render.js';

const lin = { agentHandle: 'handle-lin', agentBinding: 'binding-lin', displayName: 'Lin', lifecycleStatus: 'active', avatarUrl: null };
const other = { ...lin, agentHandle: 'other', agentBinding: 'other-binding', displayName: 'Other' };
const inventory = async () => ({ partners: [lin, other], pinnedAgentBinding: lin.agentBinding });

test('An incomplete inventory never shows a guessed partner or sends on recovery', async t => {
  const unavailable = Promise.withResolvers<never>();
  let loaded = false;
  const ask = t.mock.fn();
  const { dom, input, type, send, byId } = await renderDesktopOmni(t, {
    personal: { inventory: async () => loaded ? { partners: [], pinnedAgentBinding: '' } : unavailable.promise, ask },
    props: { onPartnerEstablished: () => assert.fail('No partner was selected') },
  });
  const picker = () => byId('home-omni-default-partner-picker');
  assert.match(picker().textContent!, /Loading/);
  assert.doesNotMatch(input().placeholder, /nimi/i);
  await act(async () => unavailable.reject(new Error('Inventory unavailable')));
  assert.match(picker().textContent!, /unavailable/);
  assert.doesNotMatch(input().placeholder, /nimi/i);
  await type('Keep this question');
  await send();
  assert.equal(input().value, 'Keep this question');
  loaded = true;
  await act(async () => { dom.window.dispatchEvent(new dom.window.Event('focus')); });
  assert.match(picker().textContent!, /Choose a partner/);
  assert.equal(ask.mock.callCount(), 0);
});

test('Desktop refreshes native contacts after first use, stops the displayed turn and opens the original chat without sending', async t => {
  const rows: typeof lin[] = [];
  const stopped = Promise.withResolvers<void>();
  const sourceRef = { kind: 'worldCharacter', worldId: 'world', id: 'lin', sourceHash: 'a'.repeat(64), worldEntityRef: {kind:'worldEntity', worldId:'world', entityId:'lin'} };
  const agents = {
    listCharacters: async () => ({ items: [{ displayName: lin.displayName, sourceRef, connectable: true }] }),
    connectCharacter: t.mock.fn(async () => { rows.push(lin); return { partner: lin }; }),
  };
  const ask = t.mock.fn(async (_request: { agentHandle: string; text: string; requestId: string }) =>
    ({ workSessionRef: 'inbox', turnRef: 'turn-1', afterSeq: '0', lastSeq: '1' }));
  const stopAnswer = t.mock.fn(async () => { stopped.resolve(); return true; });
  const personal = {
    inventory: async () => ({ partners: [...rows] }),
    ask, stopAnswer,
    async *watchInbox() {
      yield { type: 'text_delta', turnRef: 'turn-1', delta: 'Hello', seq: '1' };
      await stopped.promise;
      yield { type: 'turn_stopped', turnRef: 'turn-1', seq: '2' };
    },
  };
  const sdk = {
    accountProduct: () => ({ agents: { listAgents: async () => ({ agents: rows.map(row => ({
      localAgentRef: 'local-agent:' + row.agentHandle, ownerUserId: 'user', displayName: row.displayName,
      lifecycleStatus: AgentLifecycleStatus.ACTIVE,
    })) }) } }),
    withRuntimeProtectedScopes: async (_scopes: string[], action: () => unknown) => action(),
    resolveDesktopAgentReference: async ({ localAgentRef }: { localAgentRef: string }) =>
      ({ reference: rows.find(row => 'local-agent:' + row.agentHandle === localAgentRef) }),
  };
  const onOpenPartnerChat = t.mock.fn();
  const onPartnerEstablished = t.mock.fn();
  const onOpenAllPartners = t.mock.fn();
  const { type, click, byId, button, send, input } = await renderDesktopOmni(t, {
    sdk, personal, agents, locale: 'zh', props: { onOpenPartnerChat, onPartnerEstablished, onOpenAllPartners },
  });
  const picker = () => byId('home-omni-default-partner-picker');
  assert.match(picker().textContent!, /选择伙伴/);
  await type('帮我总结一下');
  await send();
  assert.equal(input().value, '帮我总结一下');
  assert.equal(ask.mock.callCount(), 0);
  await click(button('管理伙伴'));
  assert.equal(onOpenAllPartners.mock.callCount(), 1);
  await click(picker());
  await click(button('选择新角色'));
  await click(button('Lin'));
  assert.equal(agents.connectCharacter.mock.callCount(), 0);
  await send();
  assert.equal(agents.connectCharacter.mock.callCount(), 1);
  assert.equal(onPartnerEstablished.mock.callCount(), 1);
  assert.equal(ask.mock.callCount(), 1);
  const [request] = ask.mock.calls[0].arguments;
  assert.equal(request.agentHandle, lin.agentHandle);
  assert.equal(request.text, '帮我总结一下');
  assert.ok(request.requestId);
  assert.equal(input().value, '');
  assert.equal(byId('home-omni-light-qa-msg:assistant').textContent, 'Hello');
  await click(byId('home-omni-light-qa-stop'));
  assert.deepEqual(stopAnswer.mock.calls[0].arguments, [{ workSessionRef: 'inbox', turnRef: 'turn-1' }]);
  assert.match(byId('home-omni-light-qa-card').textContent!, /已停止回复/);
  await type('带入聊天');
  await click(byId('home-omni-open-partner-chat'));
  assert.deepEqual(onOpenPartnerChat.mock.calls[0].arguments, ['local-agent:handle-lin', '带入聊天']);
  assert.equal(ask.mock.callCount(), 1);
});

test('Desktop keeps an unsent question bound across navigation and clears it on authorization change or logout', async t => {
  let pinned = lin.agentBinding;
  const ask = t.mock.fn();
  const { store, input, type, leave, render, byId } = await renderDesktopOmni(t, {
    personal: { ask, inventory: async () => ({ partners: [lin, other], pinnedAgentBinding: pinned }) },
  });
  await type('Private draft');
  await leave();
  pinned = other.agentBinding;
  const auth = store.getState().auth;
  store.setState({ auth: { ...auth, status: 'refresh-pending' } });
  store.setState({ auth });
  await render();
  assert.equal(input().value, 'Private draft');
  assert.match(byId('home-omni-default-partner-picker').textContent!, /Lin/);
  await act(async () => store.setState({ auth: { ...auth, status: 'unavailable', user: null, authorizationRevision: '' } }));
  assert.equal(input().value, '');
  await act(async () => store.setState({ auth }));
  assert.equal(input().value, 'Private draft');
  assert.match(byId('home-omni-default-partner-picker').textContent!, /Lin/);
  await act(async () => store.setState({ auth: { ...auth, authorizationRevision: 'access-2' } }));
  assert.equal(input().value, '');
  assert.match(byId('home-omni-default-partner-picker').textContent!, /Other/);
  await type('A second draft');
  await leave();
  const access = store.getState().auth;
  store.getState().clearAuthSession();
  store.setState({ auth: access });
  await render();
  assert.equal(input().value, '');
  assert.equal(ask.mock.callCount(), 0);
});

test('Desktop authorizes only an explicitly chosen directory after review and opens the original receiver by task', async t => {
  const receiver = { displayName: 'Writer', activitySourceRef: 'original' };
  const task = { sessionKind: 'pc_work', workSessionRef: 'work-1', agentBinding: lin.agentBinding, title: 'Review',
    handoffReceiver: receiver, attentionItems: [], instructions: [] };
  const submitWork = t.mock.fn(async (_input: Record<string, unknown>) => ({ kind: 'submitted', workSessionRef: task.workSessionRef }));
  const onOpenWorkReceiver = t.mock.fn();
  const { type, click, send, byId, button } = await renderDesktopOmni(t, {
    props: { onOpenWorkReceiver },
    personal: { inventory, submitWork, selectedReceiver: async () => receiver, get: async () => task },
  });
  const folder = 'D:\\notes';
  const invoke = t.mock.fn(async (_command: string, _input: { payload: { kind: string } }) => ({ canceled: false, paths: [folder] }));
  const previous = Object.getOwnPropertyDescriptor(globalThis, '__NIMI_ELECTRON_TEST__');
  Object.defineProperty(globalThis, '__NIMI_ELECTRON_TEST__', { configurable: true, value: { invoke } });
  t.after(() => previous ? Object.defineProperty(globalThis, '__NIMI_ELECTRON_TEST__', previous) : Reflect.deleteProperty(globalThis, '__NIMI_ELECTRON_TEST__'));
  await type('Review this folder');
  await click(byId('home-omni-plus-button'));
  assert.equal(invoke.mock.callCount(), 0);
  await click(byId('home-omni-menu-authorize-workspace'));
  const [command, args] = invoke.mock.calls[0].arguments;
  assert.equal(command, 'nimi.shell.fileDialog.open');
  assert.equal(args.payload.kind, 'directory');
  assert.equal(byId('home-omni-partner-mode-toggle'), null);
  await send();
  const waitFor = async (label: string) => {
    for (let i = 0; !button(label) && i < 30; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
    assert.ok(button(label), document.body.textContent ?? label);
  };
  await waitFor('Confirm task');
  assert.match(document.body.textContent!, /Writer.*Lin/);
  assert.ok(document.body.textContent!.includes(folder));
  assert.equal(submitWork.mock.callCount(), 0);
  await click(button('Confirm task'));
  const [request] = submitWork.mock.calls[0].arguments;
  assert.equal(request.agentHandle, lin.agentHandle);
  assert.deepEqual(request.workspace, { root: folder, writable: true });
  assert.equal(request.confirmedHandoffReceiverRef, receiver.activitySourceRef);
  assert.equal(onOpenWorkReceiver.mock.callCount(), 0);
  await waitFor('Open in app');
  await click(button('Open in app'));
  assert.deepEqual(onOpenWorkReceiver.mock.calls[0].arguments, [task.workSessionRef]);
});

test('An older inbox replay cannot be split for a newer question', async t => {
  const resume = Promise.withResolvers<void>();
  const personal = {
    inventory,
    ask: t.mock.fn(async () => ({ workSessionRef: 'inbox', turnRef: 'current', afterSeq: '0', lastSeq: null })),
    async *watchInbox() {
      yield { type: 'assistant_message', turnRef: 'prior', text: 'Old answer', seq: '7' };
      await resume.promise;
      yield { type: 'user_message', turnRef: 'current', text: 'Question', seq: '8' };
      yield { type: 'assistant_message', turnRef: 'current', text: 'New answer', seq: '9' };
    },
  };
  const { type, send, byId } = await renderDesktopOmni(t, { personal });
  await type('Question');
  await send();
  assert.equal(byId('home-omni-light-qa-split'), null);
  await act(async () => resume.resolve());
  assert.equal(byId('home-omni-light-qa-msg:assistant').textContent, 'New answer');
  assert.ok(byId('home-omni-light-qa-split'));
  assert.equal(personal.ask.mock.callCount(), 1);
});
