import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isHomeTextSetupNeeded,
  projectHomeCommittedTextRoute,
  projectSessionOverviewAttention,
  resolveHomeOmniRouteStatus,
} from '../src/shell/renderer/features/home/home-omni-composer-model.js';

test('Attention projection hides expired approvals and projects os.pc.workspace Harness-offline work cleanly', () => {
  const nowMs = Date.parse('2026-11-24T12:00:00Z');
  const items = projectSessionOverviewAttention({
    nowMs,
    attentionItems: [
      {
        attentionId: 'att-active',
        workSessionRef: 'ws-1',
        agentBinding: 'agent-1',
        attentionKind: 'approval_pending',
        trustScope: 'owner',
        summaryJson: JSON.stringify({ title: '写入 Q3报销汇总.xlsx' }),
        expiresAt: '2026-11-25T06:00:00Z',
        updatedAt: '2026-11-24T11:00:00Z',
      },
      {
        attentionId: 'att-expired',
        workSessionRef: 'ws-old',
        agentBinding: 'agent-1',
        attentionKind: 'approval_pending',
        trustScope: 'owner',
        summaryJson: JSON.stringify({ title: '三天前的过期卡片' }),
        expiresAt: '2026-11-24T11:00:00Z',
        updatedAt: '2026-11-21T11:00:00Z',
      },
    ],
    sessions: [
      {
        workSessionRef: 'ws-offline',
        agentBinding: 'agent-1',
        sessionKind: 'pc_work',
        ownerBodyKind: 'os.pc.workspace',
        deviceId: '',
        publisherScopeKey: '',
        parentSessionRef: '',
        forkedFromSessionRef: '',
        forkedAtSeq: '0',
        isPrimaryCompanion: false,
        isGeneralInbox: false,
        title: '微信发来合同整理请求',
        status: 'queued_body_offline',
        trustTier: 'trusted',
        workspaceRoot: '',
        permissionMode: 'plan-readonly',
        latestReceiptJson: '',
        projectionSeq: '1',
        headSeq: '1',
        createdAt: '',
        updatedAt: '',
        archivedAt: '',
        bodyPurgePending: false,
      },
      {
        workSessionRef: 'ws-idle-active',
        agentBinding: 'agent-1',
        sessionKind: 'pc_work',
        ownerBodyKind: 'os.pc.workspace',
        deviceId: '',
        publisherScopeKey: '',
        parentSessionRef: '',
        forkedFromSessionRef: '',
        forkedAtSeq: '0',
        isPrimaryCompanion: false,
        isGeneralInbox: false,
        title: '空闲历史任务',
        status: 'active',
        trustTier: 'trusted',
        workspaceRoot: '',
        permissionMode: 'strict',
        latestReceiptJson: '',
        projectionSeq: '1',
        headSeq: '1',
        createdAt: '',
        updatedAt: '',
        archivedAt: '',
        bodyPurgePending: false,
      },
    ],
  });
  assert.equal(items.length, 2);
  assert.equal(items[0]?.id, 'session-attention:att-active');
  assert.equal(items[0]?.remainingLabel, '18h');
  assert.equal(items[1]?.id, 'session-offline:ws-offline');
  assert.equal(items[1]?.kind, 'body_offline');
});

test('Home text route projection recognizes ready External targets, preserves locality, and suppresses false textNeedsSetup', () => {
  const makeExternalSnapshot = (
    locality: 'same_host' | 'lan' | 'cloud' | undefined,
    state: 'ready' | 'blocked' | 'missing' = 'ready',
  ) => ({
    config: {
      capabilities: [{
        capabilityContract: 'text.generate',
        requiredFeatures: [],
        defaults: undefined,
        route: {
          oneofKind: 'external' as const,
          external: { executorRef: 'exec-ollama', targetRef: 'qwen3:8b' },
        },
      }],
    },
    effectiveSelections: [{
      capabilityContract: 'text.generate',
      state,
      resource: state === 'ready'
        ? {
            oneofKind: 'external' as const,
            external: {
              executor: {
                executorRef: 'exec-ollama',
                displayName: 'Studio Ollama',
                adapterKind: 'ollama' as const,
                locality: locality as 'same_host' | 'lan' | 'cloud',
                state: 'ready' as const,
                reasons: [],
              },
              target: {
                executorRef: 'exec-ollama',
                targetRef: 'qwen3:8b',
                displayName: 'Qwen3 8B',
                capabilityContract: 'text.generate',
                adapterKind: 'ollama' as const,
                locality: locality as 'same_host' | 'lan' | 'cloud',
                supportedFeatures: [],
                state: 'ready' as const,
                reasons: [],
              },
            },
          }
        : null,
      reasons: [],
    }],
  });

  // same_host external is ready, suppresses local textNeedsSetup, and is NEVER mislabeled as 'local'.
  const sameHost = projectHomeCommittedTextRoute(makeExternalSnapshot('same_host'));
  assert.deepEqual(sameHost, {
    readyNonLocal: true,
    status: 'external-same-host',
    modelLabel: 'Qwen3 8B · Studio Ollama',
    externalLocality: 'same_host',
  });
  assert.equal(
    isHomeTextSetupNeeded({
      inventoryPending: false,
      preparationPending: false,
      inventoryError: false,
      sharedAIConfigLoading: false,
      committedTextRoute: sameHost,
      effectiveTextState: 'unset',
    }),
    false,
  );

  // lan & cloud external targets preserve their outbound localities and suppress false textNeedsSetup.
  const lan = projectHomeCommittedTextRoute(makeExternalSnapshot('lan'));
  assert.equal(lan.readyNonLocal, true);
  assert.equal(lan.status, 'external-lan');
  assert.equal(lan.externalLocality, 'lan');
  assert.equal(
    resolveHomeOmniRouteStatus({ isPending: false, isFetching: false, isError: false, route: lan, localTextState: 'unset' }),
    'external-lan',
  );

  const cloudExt = projectHomeCommittedTextRoute(makeExternalSnapshot('cloud'));
  assert.equal(cloudExt.readyNonLocal, true);
  assert.equal(cloudExt.status, 'external-cloud');
  assert.equal(cloudExt.externalLocality, 'cloud');

  // Blocked external target must NOT suppress textNeedsSetup and must fail closed as unknown.
  const blockedExt = projectHomeCommittedTextRoute(makeExternalSnapshot('lan', 'blocked'));
  assert.equal(blockedExt.readyNonLocal, false);
  assert.equal(blockedExt.status, 'unknown');
  assert.equal(
    isHomeTextSetupNeeded({
      inventoryPending: false,
      preparationPending: false,
      inventoryError: false,
      sharedAIConfigLoading: false,
      committedTextRoute: blockedExt,
      effectiveTextState: 'unset',
    }),
    true,
  );

  // Missing locality on ready external fails closed as unknown (never assumes local or same_host).
  const missingLocality = projectHomeCommittedTextRoute(makeExternalSnapshot(undefined, 'ready'));
  assert.equal(missingLocality.readyNonLocal, false);
  assert.equal(missingLocality.status, 'unknown');

  // Empty unconfigured snapshot resolves to local and still flags unset local text setup.
  const empty = projectHomeCommittedTextRoute({ config: null, effectiveSelections: [] });
  assert.deepEqual(empty, {
    readyNonLocal: false,
    status: 'local',
    modelLabel: null,
    externalLocality: null,
  });
  assert.equal(
    isHomeTextSetupNeeded({
      inventoryPending: false,
      preparationPending: false,
      inventoryError: false,
      sharedAIConfigLoading: false,
      committedTextRoute: empty,
      effectiveTextState: 'unset',
    }),
    true,
  );

  const defaults = { isPending: false, isFetching: false, isError: false, route: empty };
  for (const localTextState of ['unset', 'attention'] as const) {
    assert.equal(resolveHomeOmniRouteStatus({ ...defaults, localTextState }), 'local-setup');
  }
  assert.equal(resolveHomeOmniRouteStatus({ ...defaults, localTextState: 'preparing' }), 'local-preparing');
  assert.equal(resolveHomeOmniRouteStatus({ ...defaults, localTextState: 'ready' }), 'local');
  assert.equal(resolveHomeOmniRouteStatus({ ...defaults, localTextState: 'unknown' }), 'unknown');

  // Loading / error query states override snapshot status cleanly.
  assert.equal(
    resolveHomeOmniRouteStatus({ isPending: true, isFetching: false, isError: false, route: sameHost, localTextState: 'ready' }),
    'loading',
  );
  assert.equal(
    resolveHomeOmniRouteStatus({ isPending: false, isFetching: false, isError: true, route: sameHost, localTextState: 'ready' }),
    'unknown',
  );
});
