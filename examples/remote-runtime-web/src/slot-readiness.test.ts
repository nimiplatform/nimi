import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isLocalOnlySlotReady, isWriteSlotReady } from './slot-readiness.ts';

test('write slot accepts configured local, cloud and external SDK postures only', () => {
  for (const posture of ['local-configured', 'cloud-configured', 'external-configured']) {
    assert.equal(isWriteSlotReady({ posture }), true, `expected ${posture} to be ready`);
  }
  for (const posture of [
    'ready',
    'not-configured',
    'local-selection-missing',
    'local-configuration-blocked',
    'local-configuration-unavailable',
    'local-feature-mismatch',
    'cloud-selection-missing',
    'cloud-configuration-blocked',
    'cloud-configuration-unavailable',
    'external-selection-missing',
    'external-configuration-blocked',
    'external-configuration-unavailable',
  ]) {
    assert.equal(isWriteSlotReady({ posture }), false, `expected ${posture} not to be ready`);
  }
  assert.equal(isWriteSlotReady(null), false);
  assert.equal(isWriteSlotReady(undefined), false);
});

test('local-only annotate slot requires local-configured posture exclusively', () => {
  assert.equal(isLocalOnlySlotReady({ posture: 'local-configured' }), true);
  for (const posture of [
    'cloud-configured',
    'external-configured',
    'ready',
    'not-configured',
    'local-selection-missing',
    'local-configuration-blocked',
    'local-configuration-unavailable',
    'local-feature-mismatch',
  ]) {
    assert.equal(isLocalOnlySlotReady({ posture }), false, `expected ${posture} not to satisfy local-only slot`);
  }
  assert.equal(isLocalOnlySlotReady(null), false);
  assert.equal(isLocalOnlySlotReady(undefined), false);
});
