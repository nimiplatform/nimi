import assert from 'node:assert/strict';
import test from 'node:test';
import { act } from 'react';
import { RouteAndSubmitOutcome, type RouteAndSubmitInputRequest } from '@nimiplatform/sdk/runtime/generated';
import { renderDesktopOmni } from './home-omni-render.js';

test('Desktop keeps results from each available task source and identifies partial search failures', async t => {
  const task = { title: 'Review', archivedAt: '', status: 'active', agentBinding: 'source' };
  let unavailable = 'app';
  const search = async (source: string) => {
    if (unavailable === source) throw new Error('Unavailable');
    return { items: [{ ...task, workSessionRef: source }] };
  };
  const { type, byId } = await renderDesktopOmni(t, {
    sdk: { accountProduct: () => ({ sessions: { listSessions: () => search('app') } }) },
    personal: { list: () => search('personal') },
  });
  await type('#Review');
  assert.ok(byId('home-omni-trigger:session:personal'));
  assert.match(document.body.textContent!, /Could not search app tasks/);
  unavailable = 'personal';
  await type('#Rev');
  assert.ok(byId('home-omni-trigger:session:app'));
  assert.equal(byId('home-omni-trigger:session:personal'), null);
  assert.match(document.body.textContent!, /Could not search personal tasks/);
});

test('Desktop searches private App work separately and appends only to the selected session', async t => {
  const task = { workSessionRef: 'app-review', agentBinding: 'original-agent', title: 'Review', archivedAt: '2026-03-01', status: 'archived' };
  const personalList = t.mock.fn(async () => ({ items: [] }));
  const submitWork = t.mock.fn();
  const openReceiver = t.mock.fn();
  const listSessions = t.mock.fn(async (_query: unknown, _options: { signal: AbortSignal }) => ({
    items: [task, { ...task, workSessionRef: 'purging', status: 'deleting' }],
  }));
  let outcome = RouteAndSubmitOutcome.ACCEPTED;
  const routeAndSubmitInput = t.mock.fn(async (_request: RouteAndSubmitInputRequest) => ({
    outcome, resolvedWorkSessionRef: task.workSessionRef,
  }));
  const { type, key, send, input, byId } = await renderDesktopOmni(t, {
    sdk: { accountProduct: () => ({ sessions: { listSessions, routeAndSubmitInput } }) },
    personal: { list: personalList, submitWork },
    props: { onOpenWorkReceiver: openReceiver },
  });
  const { nimiToast } = await import('@nimiplatform/kit/ui');
  const toasts = t.mock.method(nimiToast, 'show', () => 'toast');
  for (const result of [RouteAndSubmitOutcome.ACCEPTED, RouteAndSubmitOutcome.DEFERRED_BODY_OFFLINE]) {
    outcome = result;
    await type('#Review');
    assert.match(byId('home-omni-trigger:session:app-review').textContent!, /Review.*Archived/);
    assert.equal(byId('home-omni-trigger:session:purging'), null);
    const [query, { signal }] = listSessions.mock.calls.at(-1)!.arguments;
    assert.deepEqual(query, {
      agentHandle: '', includeArchived: true, searchQuery: 'Review', sessionKinds: ['app_work'],
      statusFilter: '', pageSize: 8, pageToken: '',
    });
    assert.equal(personalList.mock.callCount(), listSessions.mock.callCount());
    await key('Enter');
    assert.equal(signal.aborted, true);
    assert.equal(byId('home-omni-plus-button'), null);
    const count = routeAndSubmitInput.mock.callCount();
    await type('Review the draft');
    await send();
    assert.equal(routeAndSubmitInput.mock.callCount(), count + 1);
    const [request] = routeAndSubmitInput.mock.calls.at(-1)!.arguments;
    assert.equal(request.explicitWorkSessionRef, task.workSessionRef);
    assert.equal(request.agentHandle, task.agentBinding);
    assert.equal(request.text, 'Review the draft');
    assert.equal(request.workspaceWritable, false);
    assert.equal(request.workspaceRoot, '');
    assert.deepEqual(request.workArtifactIds, []);
    assert.ok(request.requestId);
    assert.equal(input().value, '');
    await key('Enter');
    assert.equal(routeAndSubmitInput.mock.callCount(), count + 1);
  }
  assert.equal(openReceiver.mock.callCount(), 0);
  assert.equal(submitWork.mock.callCount(), 0);
  assert.deepEqual(toasts.mock.calls.map(call => call.arguments[0].message), [
    'Task sent to the app handling this session.',
    'Task queued. It will be delivered when the app comes online.',
  ]);
});

test('An unconfirmed App receipt keeps the draft and original request ID only for the same request', async t => {
  const task = { workSessionRef: 'app-review', title: 'Review', agentBinding: 'source' };
  const calls: RouteAndSubmitInputRequest[] = [];
  let failure: unknown;
  let receipt = task.workSessionRef;
  const sessions = {
    listSessions: async () => ({ items: [task] }),
    routeAndSubmitInput: async (request: RouteAndSubmitInputRequest) => {
      calls.push(request);
      if (failure) throw failure;
      return { outcome: RouteAndSubmitOutcome.ACCEPTED, resolvedWorkSessionRef: receipt };
    },
  };
  const { type, key, send, input, byId } = await renderDesktopOmni(t, {
    sdk: { accountProduct: () => ({ sessions }) },
    personal: { list: async () => ({ items: [] }) },
  });
  const { nimiToast } = await import('@nimiplatform/kit/ui');
  t.mock.method(nimiToast, 'show', () => 'toast');
  await type('#Review');
  await key('Enter');
  await type('Review the draft');
  receipt = 'wrong-session';
  await send();
  assert.equal(input().value, 'Review the draft');
  assert.match(byId('home-omni-error').textContent!, /original request/);
  receipt = task.workSessionRef;
  failure = {
    reasonCode: 'AI_PROVIDER_TIMEOUT',
    interruption: { cause: 'unspecified', resubmitDisposition: 'outcome-uncertain' },
  };
  await send();
  assert.match(byId('home-omni-error').textContent!, /original request/);
  assert.equal(calls[1]?.requestId, calls[0]?.requestId);
  failure = { reasonCode: 'AI_INPUT_INVALID', message: 'invalid input' };
  await send();
  assert.equal(calls[2]?.requestId, calls[0]?.requestId);
  assert.doesNotMatch(byId('home-omni-error').textContent!, /original request|AI_INPUT_INVALID/);
  await type('Edited requirement');
  assert.equal(byId('home-omni-error'), null);
  failure = null;
  await send();
  assert.notEqual(calls[3]?.requestId, calls[2]?.requestId);
  assert.equal(input().value, '');
});

test('Desktop ignores a late App receipt after the account changes', async t => {
  const result = Promise.withResolvers<{ outcome: RouteAndSubmitOutcome; resolvedWorkSessionRef: string }>();
  const task = { workSessionRef: 'original', title: 'Review', agentBinding: 'source' };
  const sessions = {
    listSessions: async () => ({ items: [task] }),
    routeAndSubmitInput: t.mock.fn(async (_input: RouteAndSubmitInputRequest, _options: { signal: AbortSignal }) => result.promise),
  };
  const { store, type, key, input, send } = await renderDesktopOmni(t, {
    sdk: { accountProduct: () => ({ sessions }) }, personal: { list: async () => ({ items: [] }) },
  });
  const { nimiToast } = await import('@nimiplatform/kit/ui');
  const toasts = t.mock.method(nimiToast, 'show', () => 'toast');
  await type('#Review');
  await key('Enter');
  await type('Account A');
  await send();
  const [, { signal }] = sessions.routeAndSubmitInput.mock.calls[0].arguments;
  await act(async () => store.setState({ auth: { ...store.getState().auth, user: { id: 'user-b', realmEnvironmentId: 'realm' } } }));
  assert.equal(signal.aborted, true);
  assert.equal(input().value, '');
  await type('Account B');
  await act(async () => result.resolve({ outcome: RouteAndSubmitOutcome.ACCEPTED, resolvedWorkSessionRef: task.workSessionRef }));
  assert.equal(input().value, 'Account B');
  assert.equal(toasts.mock.callCount(), 0);
});
