import assert from 'node:assert/strict';
import test from 'node:test';
import { displayChoice, displayMaterial, projectZhiyuAvatarLaunchAction, receiverAccess, receiverName, supportsWork } from '../src/shell/avatar/avatar-launch.ts';
import { launchZhiyuAvatar } from '../src/shell/avatar/avatar-launch-handoff.ts';

const agentHandle = 'agent_ref_' + 'A'.repeat(43);
const evidence = {
  localAgent: { ready: true, agentHandle },
  conversation: { ready: true, agentHandle, conversationAnchorId: 'anchor-a' },
  runtime: { transport: 'electron-ipc' },
};
const receivers = ['preferred','chosen'].map(receiverRef => ({ receiverRef, displayName: 'Receiver', formats: ['vrm','vrma'], source: receiverRef }));
const selected = { receivers, format: 'vrm', hasMotion: true, receiverRef: 'chosen', requestId: 'request', state: 'confirmation' };

test('only a desktop session with matching partner and anchor can request a display', () => {
  assert.equal(projectZhiyuAvatarLaunchAction(evidence).state, 'ready');
  for (const patch of [
    { runtime: { transport: 'webrtc' } },
    { conversation: { ...evidence.conversation, conversationAnchorId: null } },
    { localAgent: { ready: true, agentHandle: 'other' } },
  ]) assert.notEqual(projectZhiyuAvatarLaunchAction({ ...evidence, ...patch }).state, 'ready');
});

test('one-time selection uses the exact receiver and awaits visible acknowledgement', async () => {
  const calls = [], prompts = [];
  const result = await launchZhiyuAvatar({ async request(input) {
    calls.push(input);
    const state = { list: 'idle', prepare: 'confirmation', confirm: 'active', status: 'visible' }[input.action];
    return { ...selected, state, canPlay: false };
  } }, { evidence, isCurrent: () => true, async prompt({ step }) { prompts.push(step); return 'chosen'; } });
  assert.deepEqual(prompts,['choose', 'confirm']);
  assert.deepEqual(calls, [
    { agentHandle, conversationAnchorId:'anchor-a', action:'list' },
    { agentHandle, conversationAnchorId:'anchor-a', receiverRef:'chosen', action:'prepare' },
    { agentHandle, requestId:'request', action:'confirm' },
    { agentHandle, requestId:'request', action:'status' },
  ]);
  assert.equal(result.state,'opened');
  assert.match(result.message,/静默/u);
});

test('visibility with an outstanding device release explains silence without promising replay', async () => {
  const result = await launchZhiyuAvatar({ async request({ action }) {
    const state = { list: 'idle', prepare: 'confirmation', confirm: 'active', status: 'visible-awaiting-release' }[action];
    return { ...selected, state, canPlay: false };
  } }, { evidence, isCurrent: () => true, prompt: async () => 'chosen' });
  assert.equal(result.state, 'opened');
  assert.match(result.message, /尚未确认停止播放.*不会补播/u);
});

test('recall targets the current window even when the partner prefers a different app', async () => {
  const calls = [];
  const result = await launchZhiyuAvatar({ async request(input) {
    calls.push(input);
    return { ...selected, currentReceiver: 'chosen', agentReceiver: 'preferred', receiverRef: 'preferred',
      state: input.action === 'recall' ? 'recalling' : calls.length === 1 ? 'idle' : 'visible' };
  } }, { evidence, isCurrent: () => true, async prompt({ step }) {
    assert.equal(step, 'choose');
    return 'chosen';
  } });
  assert.deepEqual(calls, [
    { action: 'list', agentHandle, conversationAnchorId: 'anchor-a' },
    { action: 'recall', agentHandle, conversationAnchorId: 'anchor-a', receiverRef: 'chosen' },
    { action: 'list', agentHandle, conversationAnchorId: 'anchor-a' },
  ]);
  assert.equal(result.state, 'opened');
});

test('a single current window cannot transfer to another app on a lost recall', async () => {
  for (const change of ['unavailable', 'changed', 'stale']) {
    const calls = [];
    let current = true;
    const result = await launchZhiyuAvatar({ async request({ action }) {
      calls.push(action);
      if (action === 'recall' && change === 'stale') current = false;
      return { ...selected, receivers: [receivers[1]], currentReceiver: calls.length > 2 ? 'preferred' : 'chosen',
        state: calls.length === 1 ? 'visible' : action === 'recall' && change === 'changed' ? 'recalling'
          : change === 'unavailable' ? 'unavailable' : 'visible' };
    } }, { evidence, isCurrent: () => current, prompt: assert.fail });
    assert.deepEqual(calls, change === 'changed' ? ['list', 'recall', 'list'] : ['list', 'recall']);
    assert.equal(result.state, 'blocked');
  }
});

test('no display without a recipient and exact consent, including a change of scope', async () => {
  for (const cause of ['empty','stale','denied','different','unsupported','invalid-work','released']) {
    let current = true;
    const actions = [];
    const result = await launchZhiyuAvatar({ async request({action}) {
      actions.push(action);
      if (action === 'list') return { ...selected, receivers: cause === 'empty' ? [] : receivers };
      if (action === 'cancel') return { ...selected, state:'cancelled' };
      if (cause === 'different') return { ...selected, receiverRef:'preferred' };
      if (['unsupported','invalid-work','released'].includes(cause)) return { ...selected, state:cause };
      return selected;
    } }, {evidence, isCurrent: () => current, async prompt({step}){
      if(step==='confirm'){
        if(cause==='stale')current=false;
        if(cause==='denied')return null;
      }
      return 'chosen';
    }});
    assert.equal(result.state,'blocked');
    assert.ok(!actions.includes('confirm'));
    if (cause === 'empty') assert.deepEqual(actions,['list']);
    if (['stale','denied','different'].includes(cause)) assert.deepEqual(actions,['list','prepare','cancel']);
  }
});

test('embedded GLB motion has no separate VRMA dependency and stale defaults do not choose another app', () => {
  const first = { displayName: 'Studio viewer', receiverRef: 'old-12345678', source: 'local_development', formats: ['vrm'] };
  const second = { ...first, receiverRef: 'new-98765432', formats: ['glb'] };
  const request = { currentReceiver: first.receiverRef, agentReceiver: second.receiverRef,
    receivers: [first, second], format: 'glb', hasMotion: false };
  assert.match(displayMaterial(request), /GLB.*内含动画/u);
  assert.equal(supportsWork(request, first), false);
  assert.equal(supportsWork(request, second), true);
  assert.equal(displayChoice(request), '');
  assert.equal(displayChoice({ ...request, currentReceiver:'' }), second.receiverRef);
  assert.equal(receiverName(request, second), 'Studio viewer · 98765432');
  assert.equal(receiverAccess(second), '开发版 · 仅展示');
  assert.equal(receiverName({ ...request, receivers: [second] }, second), 'Studio viewer');
});

test('a receiver that lacks GLB support receives no materials and cannot report success', async () => {
  const actions = [];
  const outcome = await launchZhiyuAvatar({ async request(input) {
    actions.push(input.action);
    return { ...selected, state: 'idle', format: 'glb', hasMotion: false };
  } }, { evidence, isCurrent: () => true, prompt: assert.fail });
  assert.deepEqual(actions, ['list']);
  assert.equal(outcome.state, 'blocked');
  assert.match(outcome.message, /不支持/u);
});
