import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isNimiStorageAlreadyExistsError,
  isNimiStorageConflictError,
  isNimiStorageNotFoundError,
} from './local-app-storage-error.js';

test('isNimiStorageNotFoundError matches canonical SDK, gRPC, and protected Electron BridgeError codes', () => {
  assert.equal(isNimiStorageNotFoundError({ reasonCode: 'APP_STORAGE_ENTRY_NOT_FOUND', details: { grpcCode: 5 } }), true);
  assert.equal(isNimiStorageNotFoundError({ code: 'not-found', message: 'not-found' }), true);
  assert.equal(isNimiStorageNotFoundError({ envelope: { reasonCode: 'not-found' } }), true);
  assert.equal(isNimiStorageNotFoundError({ details: { grpcCode: 5 } }), true);
  assert.equal(isNimiStorageNotFoundError({ reasonCode: 'RUNTIME_GRPC_NOT_FOUND' }), true);
  assert.equal(isNimiStorageNotFoundError({ reasonCode: 'ACCESS_DENIED' }), false);
  assert.equal(isNimiStorageNotFoundError({ reasonCode: 'ACCESS_DENIED', details: { grpcCode: 5 } }), false);
  assert.equal(isNimiStorageNotFoundError(new DOMException('bad char', 'InvalidCharacterError')), false);
  assert.equal(isNimiStorageNotFoundError(new Error('some generic not found text without code')), false);
  assert.equal(isNimiStorageNotFoundError(null), false);
});

test('isNimiStorageAlreadyExistsError matches canonical and Electron BridgeError codes', () => {
  assert.equal(isNimiStorageAlreadyExistsError({ reasonCode: 'APP_STORAGE_ENTRY_ALREADY_EXISTS', details: { grpcCode: 6 } }), true);
  assert.equal(isNimiStorageAlreadyExistsError({ code: 'already-exists' }), true);
  assert.equal(isNimiStorageAlreadyExistsError({ details: { grpcCode: 6 } }), true);
  assert.equal(isNimiStorageAlreadyExistsError({ reasonCode: 'APP_STORAGE_ENTRY_NOT_FOUND' }), false);
  assert.equal(isNimiStorageAlreadyExistsError(new DOMException('no data', 'NoDataAllowedError')), false);
});

test('isNimiStorageConflictError matches Runtime APP_STORAGE_CONTENT_CONFLICT (Aborted/10) and Electron content-conflict only', () => {
  assert.equal(isNimiStorageConflictError({ reasonCode: 'APP_STORAGE_CONTENT_CONFLICT', details: { grpcCode: 10 } }), true);
  assert.equal(isNimiStorageConflictError({ reasonCode: 'content-conflict' }), true);
  assert.equal(isNimiStorageConflictError({ code: 'content-conflict' }), true);
  assert.equal(isNimiStorageConflictError({ reasonCode: 'RUNTIME_GRPC_ABORTED', details: { grpcCode: 10 } }), true);
  assert.equal(isNimiStorageConflictError({ details: { grpcCode: 10 } }), true);
  // Unavailable (FailedPrecondition/9) and data corruption (DataLoss/15 / integrity-failure) are NOT conflicts.
  assert.equal(isNimiStorageConflictError({ reasonCode: 'APP_STORAGE_UNAVAILABLE', details: { grpcCode: 9 } }), false);
  assert.equal(isNimiStorageConflictError({ details: { grpcCode: 9 } }), false);
  assert.equal(isNimiStorageConflictError({ reasonCode: 'APP_STORAGE_INTEGRITY_FAILURE', details: { grpcCode: 15 } }), false);
  assert.equal(isNimiStorageConflictError({ code: 'integrity-failure' }), false);
  assert.equal(isNimiStorageConflictError({ reasonCode: 'OTHER_ABORTED', details: { grpcCode: 10 } }), false);
  assert.equal(isNimiStorageConflictError(new DOMException('not supported', 'NotSupportedError')), false);
  assert.equal(isNimiStorageConflictError(new DOMException('in use', 'InUseAttributeError')), false);
  assert.equal(isNimiStorageConflictError({ code: 'not-found' }), false);
  assert.equal(isNimiStorageConflictError({ code: 'already-exists' }), false);
});
