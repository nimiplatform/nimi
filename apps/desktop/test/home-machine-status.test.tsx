import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  RemoteAccessConnectionState,
  RemoteSourceAccessState,
  RuntimeHealthStatus,
} from '@nimiplatform/sdk/runtime/wire-types';
import {
  HOME_RESOURCE_WARN_PERCENT,
  homeRuntimeState,
} from '../src/shell/renderer/features/home/home-machine-status.js';
import { deriveHomeRemoteSummary } from '../src/shell/renderer/features/home/home-host-status-card.js';

test('homeRuntimeState maps health query states and preserves resource warn thresholds', () => {
  assert.equal(homeRuntimeState({ isPending: true, isError: false, data: undefined }), 'checking');
  assert.equal(homeRuntimeState({ isPending: false, isError: true, data: undefined }), 'unavailable');
  assert.equal(homeRuntimeState({ isPending: false, isError: false, data: { status: RuntimeHealthStatus.READY } }), 'ready');
  assert.equal(homeRuntimeState({ isPending: false, isError: false, data: { status: RuntimeHealthStatus.DEGRADED } }), 'attention');
  assert.equal(homeRuntimeState({ isPending: false, isError: false, data: { status: RuntimeHealthStatus.STOPPED } }), 'attention');
  assert.deepEqual(HOME_RESOURCE_WARN_PERCENT, { cpu: 90, disk: 90 });
});

test('deriveHomeRemoteSummary projects primary binding, connected clients, and pending confirmations', () => {
  const remote = deriveHomeRemoteSummary({
    primarySuccess: true,
    primaryData: { bindingId: 'bind-1', thisRuntime: true },
    remoteData: {
      enabled: true,
      bindingId: 'bind-1',
      connections: [{ connectionId: 'c-1', clientId: 'web-1' }],
      sources: [{ clientId: 'web-2', state: RemoteSourceAccessState.PENDING }],
    } as never,
  });
  assert.deepEqual(remote, {
    primaryState: 'this-pc',
    remoteEnabled: true,
    connectedClientCount: 1,
    pendingConfirmCount: 1,
  });
});

test('deriveHomeRemoteSummary reports remoteEnabled false only for an explicitly disabled matching host', () => {
  const primaryData = { bindingId: 'current', thisRuntime: true };
  const remoteData = {
    bindingId: 'current',
    enabled: false,
    connectionState: RemoteAccessConnectionState.DISABLED,
    connectedPeers: 0,
    reasonCode: '',
    connections: [],
    sources: [],
  };
  assert.equal(deriveHomeRemoteSummary({ primarySuccess: false, primaryData: undefined, remoteData: undefined }).primaryState, 'unknown');
  assert.equal(deriveHomeRemoteSummary({ primarySuccess: true, primaryData, remoteData: undefined }).remoteEnabled, null);
  assert.equal(deriveHomeRemoteSummary({ primarySuccess: true, primaryData, remoteData: { ...remoteData, bindingId: 'other' } }).remoteEnabled, null);
  assert.equal(deriveHomeRemoteSummary({ primarySuccess: true, primaryData, remoteData }).remoteEnabled, false);
});
