import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNimiError, extractNimiErrorFields } from '@nimiplatform/sdk/types';
import { apiErrorBody, apiResponseError, isRevocationReasonCode } from './api-errors.ts';

test('the site relays only the message and the public revocation reason to the browser', async () => {
  for (const reasonCode of [
    'RUNTIME_CLIENT_SOURCE_PAUSED', 'RUNTIME_CLIENT_NOT_ADMITTED', 'SOURCE_NOT_ALLOWED',
    'RUNTIME_CLIENT_CONTEXT_INVALID', 'PRIMARY_RUNTIME_BINDING_CHANGED', 'RUNTIME_CLIENT_SOURCE_CHANGED',
  ]) {
    const error = createNimiError({
      source: 'realm', message: 'Access changed', reasonCode,
      details: { internal: 'not for the browser' }, traceId: 'server-only',
    });
    const response = Response.json(apiErrorBody(error), { status: 400 });
    const body = await response.json();
    assert.deepEqual(body, { error: 'Access changed', reasonCode });
    const fields = extractNimiErrorFields(apiResponseError(response.status, body));
    assert.equal(fields.reasonCode, reasonCode);
    assert.equal(isRevocationReasonCode(fields.reasonCode), true);
  }
});

test('ordinary failures retain their message without revoking the session', () => {
  const offline = createNimiError({ source: 'realm', reasonCode: 'PRIMARY_RUNTIME_OFFLINE', message: 'PC offline' });
  const body = apiErrorBody(offline);
  assert.deepEqual(body, { error: 'PC offline' });
  const error = apiResponseError(409, body);
  assert.equal(error.message, 'PC offline');
  assert.equal(isRevocationReasonCode(extractNimiErrorFields(error).reasonCode), false);
  for (const reasonCode of ['UNKNOWN_CODE', ['RUNTIME_CLIENT_SOURCE_PAUSED']]) {
    const unknown = apiResponseError(400, { error: 'Not connected', reasonCode });
    assert.equal(extractNimiErrorFields(unknown).reasonCode, '');
  }
});
