import assert from 'node:assert/strict';
import test from 'node:test';

import {
  projectNimiRuntimeAgentIdentitySafety,
  type NimiRuntimeAgentDelegatedCapabilityDiagnosticProjection,
} from './index';

test('Runtime Agent identity safety projection projects validated Runtime identity', () => {
  const projection = projectNimiRuntimeAgentIdentitySafety({
    identity: {
      ownerUserId: 'user-1',
      runtimeSourceRef: 'source-1',
      localAgentRef: 'local-agent:source-1',
    },
    conversationAnchorId: 'anchor-1',
  });

  assert.equal(projection.state, 'ready');
  assert.equal(projection.identity.state, 'ready');
});
