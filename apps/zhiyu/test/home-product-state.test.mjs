import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { transformSync } from 'esbuild';

const root = path.resolve(import.meta.dirname, '..');

async function loadModule() {
  const sourcePath = path.join(root, 'src/shell/app/home-product-state.ts');
  const source = readFileSync(sourcePath, 'utf8');
  const output = transformSync(source, {
    loader: 'ts',
    format: 'esm',
    target: 'es2022',
  });
  return import(`data:text/javascript;base64,${Buffer.from(output.code).toString('base64')}`);
}

function status(reasonCode, ready = false, source = 'renderer', actionHint = `action:${reasonCode}`) {
  return {
    transport: 'electron-ipc',
    ready,
    reasonCode,
    actionHint,
    source,
    message: `message:${reasonCode}`,
  };
}

function evidence(overrides = {}) {
  return {
    appId: 'nimi.zhiyu',
    phase: 'electron-bootstrap',
    screen: 'home',
    runtime: status('electron-runtime-endpoint-unavailable', false, 'renderer', 'restart_zhiyu_electron_shell'),
    auth: {
      ...status('electron-runtime-endpoint-unavailable'),
      state: 'unavailable',
      accountReasonCode: 'UNKNOWN',
      accountId: null,
      displayName: null,
      productionInert: false,
    },
    source: {
      ...status('zhiyu-admitted-source-projection-required'),
      projectionState: 'unknown',
    },
    inventory: {
      ...status('zhiyu-runtime-account-required'),
      count: 0,
      localAgents: [],
    },
    localAgent: {
      ...status('zhiyu-runtime-source-required'),
      agentHandle: null,
    },
    conversation: {
      ...status('zhiyu-local-agent-required'),
      agentHandle: null,
      conversationAnchorId: null,
      threadId: null,
    },
    companion: {
      ...status('zhiyu-local-agent-required'),
      state: 'blocked',
      agentHandle: null,
      observedAt: null,
      stateUpdatedAt: null,
      executionState: null,
      statusText: null,
      activityCategory: null,
      activityIntensity: null,
      postureActionFamily: null,
      postureInterruptMode: null,
      currentEmotion: null,
      currentEmotionId: null,
      currentEmotionCue: null,
      currentEmotionIntensity: null,
      emotionViolation: null,
      projectedFields: [],
      unsupportedExplainabilityFields: [
        'posture',
        'postureSource',
        'stateConfidence',
        'whyThisState',
        'relationshipContext',
        'stateChangeHistory',
      ],
    },
    avatar: {
      ...status('zhiyu-avatar-facade-projection-unavailable'),
      state: 'blocked',
      agentHandle: null,
      conversationAnchorId: null,
      launchAvailable: false,
      hostHandoff: null,
    },
    turn: {
      ...status('zhiyu-conversation-anchor-required'),
      agentHandle: null,
      conversationAnchorId: null,
      requestId: null,
      runtimeTurnId: null,
      runtimeStreamId: null,
      messageId: null,
    },
    composer: {
      submitState: 'blocked',
      draftLength: 0,
      reasonCode: 'not-probed',
      actionHint: 'enter_runtime_agent_turn_text',
      source: 'renderer',
      message: 'Runtime Agent composer has not been used.',
    },
    ...overrides,
  };
}

test('projects no-runtime home stage without inventing success', async () => {
  const { projectZhiyuHomeProductState } = await loadModule();
  const product = projectZhiyuHomeProductState(evidence());

  assert.equal(product.stage, 'runtime-unavailable');
  assert.equal(product.readyCount, 0);
  assert.equal(product.totalCount, 7);
  assert.equal(product.readinessScore, '0/7');
});

test('projects ready stage only when Runtime Agent turn is ready', async () => {
  const { projectZhiyuHomeProductState } = await loadModule();
  const readyEvidence = evidence({
    runtime: status('runtime-ready', true, 'runtime'),
    auth: {
      ...status('runtime-account-ready', true, 'runtime'),
      state: 'authenticated',
      accountReasonCode: 'OK',
      accountId: 'account-1',
      displayName: 'User',
      productionInert: false,
    },
    source: {
      ...status('source-ready', true, 'runtime'),
      projectionState: 'ready',
    },
    inventory: {
      ...status('runtime-local-agent-inventory-ready', true, 'runtime'),
      count: 1,
      localAgents: [],
    },
    localAgent: {
      ...status('local-agent-discovered', true, 'runtime'),
      agentHandle: `agent_ref_${'a'.repeat(43)}`,
    },
    conversation: {
      ...status('conversation-ready', true, 'runtime'),
      agentHandle: `agent_ref_${'a'.repeat(43)}`,
      conversationAnchorId: 'conversation:1',
      threadId: 'conversation:1',
    },
    turn: {
      ...status('runtime-turn-ready', true, 'runtime'),
      agentHandle: `agent_ref_${'a'.repeat(43)}`,
      conversationAnchorId: 'conversation:1',
      requestId: null,
      runtimeTurnId: null,
      runtimeStreamId: null,
      messageId: null,
    },
  });
  const product = projectZhiyuHomeProductState(readyEvidence);

  assert.equal(product.stage, 'ready');
  assert.equal(product.readyCount, 7);
  assert.equal(product.readinessScore, '7/7');
});

test('projects explicit Runtime inventory selection as current partner without source projection', async () => {
  const { projectZhiyuHomeProductState } = await loadModule();
  const product = projectZhiyuHomeProductState(evidence({
    runtime: status('runtime-ready', true, 'runtime'),
    auth: {
      ...status('runtime-account-ready', true, 'runtime'),
      state: 'authenticated',
      accountReasonCode: 'OK',
      accountId: 'account-1',
      displayName: 'User',
      productionInert: false,
    },
    source: {
      ...status('zhiyu-admitted-source-projection-required', false, 'renderer'),
      projectionState: 'blocked',
    },
    inventory: {
      ...status('runtime-local-agent-inventory-ready', true, 'runtime'),
      count: 1,
      localAgents: [{
        agentHandle: `agent_ref_${'a'.repeat(43)}`,
        displayName: '颜真卿',
        avatarUrl: null,
      }],
    },
    localAgent: {
      ...status('runtime-local-agent-selected', true, 'runtime'),
      agentHandle: `agent_ref_${'a'.repeat(43)}`,
    },
    conversation: {
      ...status('conversation-ready', true, 'runtime'),
      agentHandle: `agent_ref_${'a'.repeat(43)}`,
      conversationAnchorId: 'conversation:1',
      threadId: 'conversation:1',
    },
  }));

  assert.equal(product.stage, 'turn-required');
  assert.equal(product.readyCount, 5);
  assert.equal(product.readinessScore, '5/7');
});
