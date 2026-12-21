import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { NimiShellSlotState } from '@nimiplatform/app-shell';
import { workspaceReadiness } from './slot-readiness.ts';

const write: NimiShellSlotState = {
  slotId: 'write', capabilityContract: 'text.generate', label: 'Writing', modelName: 'Writing model',
  posture: 'cloud-configured', source: 'cloud', ready: true,
};
const annotate: NimiShellSlotState = {
  slotId: 'annotate', capabilityContract: 'text.annotate', label: 'Annotation', modelName: 'Local model',
  posture: 'local-configured', source: 'local', localOnly: true, ready: true,
};

test('configured selections retained during reconnect cannot enable new requests', () => {
  assert.deepEqual(workspaceReadiness(null, null), { write: false, annotate: false });
  assert.deepEqual(workspaceReadiness({ ...write, ready: false }, { ...annotate, ready: false }), {
    write: false, annotate: false,
  });
  assert.deepEqual(workspaceReadiness(write, annotate), { write: true, annotate: true });
});

test('writing accepts other ready routes but annotation requires the on-device model', () => {
  for (const source of ['cloud', 'local-service'] as const) {
    assert.deepEqual(workspaceReadiness({ ...write, source }, { ...annotate, source }), {
      write: true, annotate: false,
    });
  }
});
