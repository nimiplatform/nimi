import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import * as appSurface from './index.js';
import {
  createAppScopeRef,
  type NimiAppScopeRef,
} from './index.js';

const scopeRef: NimiAppScopeRef = { kind: 'app', ownerId: 'acme.widget', surfaceId: 'settings' };

describe('vNext app surface', () => {
  it('contains no third-party access workflow exports', () => {
    assert.deepEqual(
      Object.keys(appSurface).filter((key) => key.toLowerCase().includes('permission')),
      [],
    );
    assert.deepEqual(createAppScopeRef({ appId: 'acme.widget', surfaceId: 'settings' }), scopeRef);
  });

  it('hard-cuts legacy NimiAppClient and text-candidate exports', () => {
    assert.equal('NimiAppClient' in appSurface, false);
    assert.equal('createNimiAppClient' in appSurface, false);
    assert.equal('validateNimiLocalAppTextCandidateInput' in appSurface, false);
    assert.equal('projectNimiLocalAppTextCandidateResult' in appSurface, false);
  });
});
