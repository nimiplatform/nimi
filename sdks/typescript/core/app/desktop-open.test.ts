import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  NimiDesktopOpenIntentParseError,
  composeNimiDesktopOpenIntentEnvelope,
  parseNimiDesktopOpenIntentEnvelope,
  parseNimiDesktopOpenIntent,
  parseNimiDesktopOpenRendererRequest,
  parseNimiDesktopOpenResult,
  safeParseNimiDesktopOpenIntentEnvelope,
  type NimiDesktopOpenIntentEnvelope,
} from './index';

const acceptedVectors: readonly NimiDesktopOpenIntentEnvelope[] = [
  {
    schemaVersion: 2,
    sourceApp: 'nimi.zhiyu',
    sourceHost: 'electron-standard-shell',
    requestId: 'desktop-open-work-session',
    intent: { kind: 'open-work-session', workSessionRef: 'ws-pc-project-42' },
  },
  {
    schemaVersion: 2,
    sourceApp: 'nimi.zhiyu',
    sourceHost: 'desktop-electron-local-app-host',
    requestId: 'desktop-open-world',
    intent: { kind: 'open-world', worldId: 'world-selected' },
  },
  {
    schemaVersion: 2,
    sourceApp: 'nimi.lab',
    sourceHost: 'electron-standard-shell',
    requestId: 'desktop-open-20261015-context',
    intent: { kind: 'open-agent-center', conversationAnchorId: 'agent_anchor_context' },
  },
  {
    schemaVersion: 2,
    sourceApp: 'nimi.zhiyu',
    sourceHost: 'desktop-electron-local-app-host',
    requestId: 'desktop-open-20260708-0001',
    intent: { kind: 'open-partners', },
  },
  {
    schemaVersion: 2,
    sourceApp: 'nimi.test-launcher',
    sourceHost: 'electron-standard-shell',
    requestId: 'desktop-open-20260708-0009',
    intent: { kind: 'open-explore', section: 'worlds', productIntent: 'discover-worlds' },
  },
  {
    schemaVersion: 2,
    sourceApp: 'nimi.test-launcher',
    sourceHost: 'electron-standard-shell',
    requestId: 'desktop-open-20260708-0012',
    intent: { kind: 'open-explore', section: 'worlds', productIntent: 'discover-worlds' },
  },
  {
    schemaVersion: 2,
    sourceApp: 'nimi.test-launcher',
    sourceHost: 'electron-standard-shell',
    requestId: 'desktop-open-20260708-0011',
    intent: { kind: 'open-explore', section: 'worlds', productIntent: 'discover-characters' },
  },
  {
    schemaVersion: 2,
    sourceApp: 'nimi.test-launcher',
    sourceHost: 'electron-standard-shell',
    requestId: 'desktop-open-20260708-0014',
    intent: { kind: 'open-partners', },
  },
  {
    schemaVersion: 2,
    sourceApp: 'nimi.test-launcher',
    sourceHost: 'electron-standard-shell',
    requestId: 'desktop-open-20260708-0002',
    intent: { kind: 'open-runtime-config', page: 'cloud', action: 'add-connector' },
  },
  {
    schemaVersion: 2,
    sourceApp: 'nimi.test-launcher',
    sourceHost: 'electron-standard-shell',
    requestId: 'desktop-open-20260708-0003',
    intent: { kind: 'open-runtime-config', page: 'models', action: 'install-model' },
  },
  {
    schemaVersion: 2,
    sourceApp: 'nimi.test-launcher',
    sourceHost: 'electron-standard-shell',
    requestId: 'desktop-open-20260708-0004',
    intent: { kind: 'open-partners', query: 'mentor' },
  },
  {
    schemaVersion: 2,
    sourceApp: 'nimi.test-launcher',
    sourceHost: 'electron-standard-shell',
    requestId: 'desktop-open-20260708-0006',
    intent: { kind: 'open-apps' },
  },
  {
    schemaVersion: 2,
    sourceApp: 'nimi.test-launcher',
    sourceHost: 'electron-standard-shell',
    requestId: 'desktop-open-20260708-0007',
    intent: { kind: 'open-apps', appId: 'nimi.example' },
  },
  {
    schemaVersion: 2,
    sourceApp: 'nimi.example',
    sourceHost: 'electron-standard-shell',
    requestId: 'desktop-open-20260708-0015',
    intent: { kind: 'open-apps', appId: 'nimi.example', section: 'ai-models' },
  },
  {
    schemaVersion: 2,
    sourceApp: 'nimi.test-launcher',
    sourceHost: 'electron-standard-shell',
    requestId: 'desktop-open-20260708-0008',
    intent: { kind: 'open-settings', section: 'profile' },
  },
  {schemaVersion: 2,sourceApp:'nimi.lab',sourceHost:'desktop-electron-local-app-host',requestId:'desktop-open-20261005-0200',intent:{kind:'open-integrations'}},
  {
    schemaVersion: 2,
    sourceApp: 'nimi.lab',
    sourceHost: 'desktop-electron-local-app-host',
    requestId: 'desktop-open-lab-connections',
    intent: { kind: 'open-connections' },
  },
  {
    schemaVersion: 2,
    sourceApp: 'nimi.lab',
    sourceHost: 'desktop-electron-local-app-host',
    requestId: 'desktop-open-lab-contacts',
    intent: { kind: 'open-contacts' },
  },
  {
    schemaVersion: 2,
    sourceApp: 'nimi.utopia',
    sourceHost: 'electron-standard-shell',
    requestId: 'desktop-open-utopia-chat-0001',
    intent: { kind: 'open-partner-conversation', conversationAnchorId: 'anchor_utopia_001' },
  },
  {
    schemaVersion: 2,
    sourceApp: 'nimi.utopia',
    sourceHost: 'electron-standard-shell',
    requestId: 'desktop-open-utopia-chat-0002',
    intent: {
      kind: 'open-partner-conversation',
      conversationAnchorId: 'anchor_utopia_002',
      text: '海风正好，一起聊聊刚才的茶吗？',
    },
  },
];
describe('Desktop Open Intent SDK parser', () => {
  it('rejects retired schema and sections and requires a consistent Explore task', () => {
    assert.throws(() => parseNimiDesktopOpenIntentEnvelope({ ...acceptedVectors[0], schemaVersion: 1 }), /must be 2/);
    for (const intent of [
      { kind: 'open-explore', section: 'personas', productIntent: 'discover-personas' },
      { kind: 'open-explore', section: 'worlds', productIntent: 'discover-personas' },
      { kind: 'open-explore', section: 'partners', productIntent: 'discover-characters' },
      { kind: 'open-explore', section: 'worlds', productIntent: 'select-partner' },
      { kind: 'open-explore', section: 'partners' },
    ]) assert.throws(() => parseNimiDesktopOpenIntentEnvelope({ ...acceptedVectors[0], intent }), NimiDesktopOpenIntentParseError);
  });

  it('accepts admitted golden envelopes', () => {
    for (const vector of acceptedVectors) {
      assert.deepEqual(parseNimiDesktopOpenIntentEnvelope(vector), vector);
    }
  });

  it('does not let an App select a source when opening Connections & access', () => {
    assertRejectsRendererRequest(
      { intent: { kind: 'open-connections', connectionSourceId: 'device-1' } },
      'desktop-open-intent-invalid',
    );
  });

  it('uses the canonical Nimi app id grammar for sourceApp and appId', () => {
    assert.deepEqual(
      parseNimiDesktopOpenIntentEnvelope({
        ...acceptedVectors[0],
        sourceApp: '1p.nimi9',
        intent: { kind: 'open-apps', appId: '9app.plugin-2' },
      }),
      {
        ...acceptedVectors[0],
        sourceApp: '1p.nimi9',
        intent: { kind: 'open-apps', appId: '9app.plugin-2' },
      },
    );
    assertRejects(
      { ...acceptedVectors[0], sourceApp: 'nimi.bad-' },
      'desktop-open-intent-invalid',
    );
    assertRejects(
      { ...acceptedVectors[0], intent: { kind: 'open-apps', appId: 'nimi..bad' } },
      'desktop-open-intent-invalid',
    );
  });

  it('admits only the exact App AI models section with an appId', () => {
    assert.deepEqual(
      parseNimiDesktopOpenIntentEnvelope({
        ...acceptedVectors[0],
        intent: { kind: 'open-apps', appId: 'nimi.example', section: 'ai-models' },
      }).intent,
      { kind: 'open-apps', appId: 'nimi.example', section: 'ai-models' },
    );
    assertRejects(
      { ...acceptedVectors[0], intent: { kind: 'open-apps', section: 'ai-models' } },
      'desktop-open-intent-invalid',
    );
    assertRejects(
      { ...acceptedVectors[0], intent: { kind: 'open-apps', appId: 'nimi.example', section: 'access' } },
      'desktop-open-target-unsupported',
    );
  });

  it('counts query length by Unicode scalar values', () => {
    const admittedQuery = '😀'.repeat(160);
    assert.deepEqual(
      parseNimiDesktopOpenIntentEnvelope({
        ...acceptedVectors[0],
        intent: { kind: 'open-partners', query: admittedQuery },
      }).intent,
      { kind: 'open-partners', query: admittedQuery },
    );

    assertRejects(
      {
        ...acceptedVectors[0],
        intent: { kind: 'open-partners', query: '😀'.repeat(161) },
      },
      'desktop-open-intent-invalid',
    );
  });

  it('rejects malformed envelopes with stable reason codes', () => {
    assertRejects(
      { ...acceptedVectors[0], sourceApp: '' },
      'desktop-open-intent-invalid',
    );
    assertRejects(
      { ...acceptedVectors[0], sourceHost: 'browser-window' },
      'desktop-open-intent-invalid',
    );
    assertRejects(
      { ...acceptedVectors[0], authorization: 'Bearer token' },
      'desktop-open-intent-invalid',
    );
    assertRejects(
      { ...acceptedVectors[0], requestId: 'bad id' },
      'desktop-open-intent-invalid',
    );
    assertRejects(
      { ...acceptedVectors[0], intent: { kind: 'open-apps', appId: '../escape' } },
      'desktop-open-intent-invalid',
    );
    assertRejects(
      {
        ...acceptedVectors[0],
        intent: {
          kind: 'open-partners',
          query: 'x'.repeat(161),
        },
      },
      'desktop-open-intent-invalid',
    );
    assertRejects(
      { kind: 'open-url', url: 'nimi://explore/personas' },
      'desktop-open-intent-invalid',
    );
  });

  it('rejects unsupported target/productIntent combinations', () => {
    assertRejects(
      {
        ...acceptedVectors[0],
        intent: { kind: 'open-explore', section: 'worlds', productIntent: 'select-partner' },
      },
      'desktop-open-target-unsupported',
    );
    assertRejects(
      {
        ...acceptedVectors[0],
        intent: { kind: 'open-explore', section: 'activity', productIntent: 'discover-characters' },
      },
      'desktop-open-target-unsupported',
    );
    assertRejects(
      {
        ...acceptedVectors[0],
        intent: { kind: 'open-runtime-config', page: 'models', action: 'add-connector' },
      },
      'desktop-open-target-unsupported',
    );
    assertRejects(
      {
        ...acceptedVectors[0],
        intent: { kind: 'open-settings', section: 'developer-tools' },
      },
      'desktop-open-target-unsupported',
    );
    assertRejects(
      {
        ...acceptedVectors[0],
        intent: { kind: 'open-agents', view: 'inventory' },
      },
      'desktop-open-target-unsupported',
    );
  });

  it('validates renderer-owned payload without accepting host-owned metadata', () => {
    assert.deepEqual(
      parseNimiDesktopOpenRendererRequest({
        requestId: 'desktop-open-20260708-renderer',
        intent: { kind: 'open-partners', },
      }),
      {
        requestId: 'desktop-open-20260708-renderer',
        intent: { kind: 'open-partners', },
      },
    );

    assert.deepEqual(
      parseNimiDesktopOpenRendererRequest({
        intent: { kind: 'open-apps', appId: 'nimi.example' },
      }),
      {
        intent: { kind: 'open-apps', appId: 'nimi.example' },
      },
    );

    assertRejectsRendererRequest(
      {
        sourceHost: 'electron-standard-shell',
        intent: { kind: 'open-apps' },
      },
      'desktop-open-intent-invalid',
    );
  });

  it('composes a full envelope only from host-owned metadata', () => {
    assert.deepEqual(
      composeNimiDesktopOpenIntentEnvelope({
        sourceApp: 'nimi.fixture',
        sourceHost: 'dev-fixture',
        requestId: 'desktop-open-20260708-host',
        request: { intent: { kind: 'open-settings', section: 'profile' } },
      }),
      {
        schemaVersion: 2,
        sourceApp: 'nimi.fixture',
        sourceHost: 'dev-fixture',
        requestId: 'desktop-open-20260708-host',
        intent: { kind: 'open-settings', section: 'profile' },
      },
    );
  });

  it('parses Desktop Open result envelopes without admitting undefined reason codes', () => {
    for (const envelope of acceptedVectors) {
      const result = {
        status: 'accepted', confirmation: 'desktop-accepted',
        bridgeId: 'desktop-open-result-bridge', requestId: envelope.requestId,
        appliedTarget: envelope.intent.kind,
      };
      assert.deepEqual(parseNimiDesktopOpenResult(result), result);
    }
    assert.deepEqual(
      parseNimiDesktopOpenResult({
        status: 'accepted',
        confirmation: 'desktop-accepted',
        bridgeId: 'desktop-open-20260708-bridge',
        requestId: 'desktop-open-20260708-result',
        appliedTarget: 'open-apps',
      }),
      {
        status: 'accepted',
        confirmation: 'desktop-accepted',
        bridgeId: 'desktop-open-20260708-bridge',
        requestId: 'desktop-open-20260708-result',
        appliedTarget: 'open-apps',
      },
    );
    assert.deepEqual(
      parseNimiDesktopOpenResult({
        status: 'rejected',
        reasonCode: 'desktop-open-desktop-not-running',
        actionHint: 'open_desktop_first',
      }),
      {
        status: 'rejected',
        reasonCode: 'desktop-open-desktop-not-running',
        actionHint: 'open_desktop_first',
      },
    );
    assert.throws(
      () => parseNimiDesktopOpenResult({
        status: 'rejected',
        reasonCode: 'desktop-open-bridge-unavailable',
        actionHint: 'check_desktop_runtime_bridge',
      }),
      (error) => error instanceof NimiDesktopOpenIntentParseError
        && error.reasonCode === 'desktop-open-intent-invalid',
    );
  });
});

function assertRejects(value: unknown, reasonCode: 'desktop-open-intent-invalid' | 'desktop-open-target-unsupported'): void {
  const parsed = safeParseNimiDesktopOpenIntentEnvelope(value);
  assert.equal(parsed.ok, false);
  if (!parsed.ok) {
    assert.equal(parsed.error.reasonCode, reasonCode);
  }
  assert.throws(
    () => parseNimiDesktopOpenIntentEnvelope(value),
    (error) => error instanceof NimiDesktopOpenIntentParseError && error.reasonCode === reasonCode,
  );
}

function assertRejectsRendererRequest(
  value: unknown,
  reasonCode: 'desktop-open-intent-invalid' | 'desktop-open-target-unsupported',
): void {
  assert.throws(
    () => parseNimiDesktopOpenRendererRequest(value),
    (error) => error instanceof NimiDesktopOpenIntentParseError && error.reasonCode === reasonCode,
  );
}

it('rejects a creator trial target without changing the admitted Desktop targets', () => {
  assertRejectsRendererRequest({ intent: {
    kind: 'open-world-character-preview',
    sourceRef: { kind: 'worldCharacter', id: 'character-1', worldId: 'world-1', sourceHash: 'a'.repeat(64), worldEntityRef: { kind: 'worldEntity', worldId: 'world-1', entityId: 'entity-1' } },
  } }, 'desktop-open-target-unsupported');
});


it('rejects deferred Realm activity before a Desktop open request', () => {
  assert.throws(() => parseNimiDesktopOpenIntent({ kind: 'open-explore', section: 'activity', productIntent: 'view-activity' }));
});

it('rejects the retired Explore partner pair without an alias or implicit selection', () => {
  assert.throws(() => parseNimiDesktopOpenIntent({ kind: 'open-explore', section: 'partners', productIntent: 'select-partner' }));
  assert.throws(() => parseNimiDesktopOpenIntent({ kind: 'open-partners', agentHandle: 'foreign' }));
  assert.deepEqual(parseNimiDesktopOpenIntent({ kind: 'open-partners', query: 'mentor' }), { kind: 'open-partners', query: 'mentor' });
});

it('validates open-partner-conversation correlation and bounded draft text without handles', () => {
  assert.deepEqual(
    parseNimiDesktopOpenIntent({
      kind: 'open-partner-conversation',
      conversationAnchorId: 'anchor_utopia_002',
      text: '  海风正好  ',
    }),
    {
      kind: 'open-partner-conversation',
      conversationAnchorId: 'anchor_utopia_002',
      text: '海风正好',
    },
  );
  assertRejectsRendererRequest(
    { intent: { kind: 'open-partner-conversation', conversationAnchorId: 'anchor_1', agentHandle: 'foreign' } },
    'desktop-open-intent-invalid',
  );
  assertRejectsRendererRequest(
    { intent: { kind: 'open-partner-conversation', conversationAnchorId: 'anchor_1', text: '   ' } },
    'desktop-open-intent-invalid',
  );
  assertRejectsRendererRequest(
    { intent: { kind: 'open-partner-conversation', conversationAnchorId: 'anchor_1', text: 'x'.repeat(8001) } },
    'desktop-open-intent-invalid',
  );
  assertRejectsRendererRequest(
    { intent: { kind: 'open-partner-conversation', conversationAnchorId: 'anchor_1', text: 'hello\0world' } },
    'desktop-open-intent-invalid',
  );
});

it('rejects the retired tauri-standard-shell source host', () => {
  assertRejects({
    schemaVersion: 2,
    sourceApp: 'nimi.test-launcher',
    sourceHost: 'tauri-standard-shell',
    requestId: 'desktop-open-reject-tauri',
    intent: { kind: 'open-runtime-config', page: 'models', action: 'install-model' },
  }, 'desktop-open-intent-invalid');
});

it('work session navigation accepts a correlation and refuses a caller-selected application', () => {
  assert.throws(() => parseNimiDesktopOpenIntent({ kind: 'open-work-session', workSessionRef: 'ws-pc-project-42', appId: 'example.other' }));
  assert.throws(() => parseNimiDesktopOpenIntent({ kind: 'open-work-session', workSessionRef: '../workspace' }));
});
