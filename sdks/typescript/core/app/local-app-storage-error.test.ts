import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isNimiStorageAlreadyExistsError,
  isNimiStorageConflictError,
  isNimiStorageNotFoundError,
} from './local-app-storage-error.js';

test('isNimiStorageNotFoundError matches canonical SDK, gRPC, and protected Electron BridgeError codes', () => {
  assert.equal(isNimiStorageNotFoundError({ reasonCode: 'APP_STORAGE_ENTRY_NOT_FOUND' }), true);
  assert.equal(isNimiStorageNotFoundError({ reasonCode: 'electron-standard-storage-json-not-found' }), true);
  assert.equal(isNimiStorageNotFoundError({ code: 'not-found', message: 'not-found' }), true);
  assert.equal(isNimiStorageNotFoundError({ envelope: { reasonCode: 'not-found' } }), true);
  assert.equal(isNimiStorageNotFoundError({ code: 5 }), true);
  assert.equal(isNimiStorageNotFoundError({ reasonCode: 'RUNTIME_GRPC_NOT_FOUND' }), true);
  assert.equal(isNimiStorageNotFoundError({ reasonCode: 'ACCESS_DENIED' }), false);
  assert.equal(isNimiStorageNotFoundError(new Error('some generic not found text without code')), false);
  assert.equal(isNimiStorageNotFoundError(null), false);
});

test('isNimiStorageAlreadyExistsError matches canonical and Electron BridgeError codes', () => {
  assert.equal(isNimiStorageAlreadyExistsError({ reasonCode: 'APP_STORAGE_ENTRY_ALREADY_EXISTS' }), true);
  assert.equal(isNimiStorageAlreadyExistsError({ code: 'already-exists' }), true);
  assert.equal(isNimiStorageAlreadyExistsError({ details: { grpcCode: 6 } }), true);
  assert.equal(isNimiStorageAlreadyExistsError({ reasonCode: 'APP_STORAGE_ENTRY_NOT_FOUND' }), false);
});

test('isNimiStorageConflictError matches CAS precondition, integrity, and content conflict errors', () => {
  assert.equal(isNimiStorageConflictError({ reasonCode: 'APP_STORAGE_ENTRY_CONFLICT' }), true);
  assert.equal(isNimiStorageConflictError({ code: 'precondition-failed' }), true);
  assert.equal(isNimiStorageConflictError({ reasonCode: 'content-conflict' }), true);
  assert.equal(isNimiStorageConflictError({ code: 'integrity-failure' }), true);
  assert.equal(isNimiStorageConflictError({ code: 'FAILED_PRECONDITION' }), true);
  assert.equal(isNimiStorageConflictError({ grpcCode: 9 }), true);
  assert.equal(isNimiStorageConflictError({ code: 'not-found' }), false);
  assert.equal(isNimiStorageConflictError({ code: 'already-exists' }), false);
});
