import { describe, expect, it, vi } from 'vitest';
import {
  BridgeError,
  getShellBridgeUserMessageProjection,
  invokeChecked,
  parseShellBridgeJsonPayload,
  toShellBridgeNimiError,
} from '../src/bridge/index.js';

describe('shell bridge structured error normalization', () => {
  it('accepts a second loaded bridge by its envelope and keeps the retry disposition', async () => {
    vi.resetModules();
    const { BridgeError: OtherBridgeError } = await import('../src/bridge/invoke.js');
    vi.stubGlobal('__NIMI_ELECTRON_TEST__', { invoke: async () => ({}) });
    try {
      const command = 'nimi.shell.storage.readJson';
      const reasonCode = 'APP_STORAGE_UNAVAILABLE';
      const other = new OtherBridgeError('failed', command, {
        code: 'runtime-service-unavailable', reasonCode, source: 'runtime',
        actionHint: 'retry_later', details: { retryable: true },
      });
      expect(other).not.toBeInstanceOf(BridgeError);
      await expect(invokeChecked(command, {}, () => { throw other; })).rejects.toBe(other);
      expect(toShellBridgeNimiError(other)).toMatchObject({ reasonCode, retryable: true, actionHint: 'retry_later' });
      const malformed = Object.assign(new Error('invalid'), { name: 'BridgeError', command, reasonCode });
      await expect(invokeChecked(command, {}, () => { throw malformed; })).rejects.toMatchObject({
        reasonCode: 'renderer-standard-shell-result-invalid',
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('normalizes structured bridge payloads through the Kit bridge API', () => {
    const payload = {
      code: 'DESKTOP_HTTP_METHOD_INVALID',
      reasonCode: 'DESKTOP_HTTP_METHOD_INVALID',
      actionHint: 'review_request_config',
      traceId: 'trace-bridge-1',
      retryable: false,
      message: 'unsupported method',
      details: { method: 'TRACE' },
    };

    expect(parseShellBridgeJsonPayload(payload)).toEqual(payload);

    const error = toShellBridgeNimiError(JSON.stringify(payload));
    expect(error.reasonCode).toBe('DESKTOP_HTTP_METHOD_INVALID');
    expect(error.actionHint).toBe('review_request_config');
    expect(error.traceId).toBe('trace-bridge-1');
    expect(error.retryable).toBe(false);

    expect(getShellBridgeUserMessageProjection(error)).toEqual({
      key: 'BridgeErrors.codes.DESKTOP_HTTP_METHOD_INVALID',
      defaultValue: 'Unsupported request method. Please review the request configuration.',
    });
  });

  it('keeps lifecycle denial projection in Kit instead of Desktop-local maps', () => {
    expect(getShellBridgeUserMessageProjection(new Error('LOCAL_LIFECYCLE_WRITE_DENIED: caller=sideload'))).toEqual({
      key: 'BridgeErrors.codes.LOCAL_LIFECYCLE_WRITE_DENIED',
      defaultValue: 'The current source is not allowed to perform local model lifecycle writes.',
    });
  });

  it('scrubs credentials and private paths while preserving safe bridge diagnostics', () => {
    const error = toShellBridgeNimiError(JSON.stringify({
      reasonCode: 'RUNTIME_CALL_FAILED',
      actionHint: 'Authorization: Bearer action-secret',
      traceId: 'C:\\Users\\alice\\.nimi\\private-trace',
      message: 'Authorization: Bearer top-secret-token at C:\\Users\\alice\\.nimi\\runtime.log',
      details: {
        apiKey: 'sk-secret-value',
        modelPath: 'C:\\Users\\alice\\.nimi\\models\\private.gguf',
        operation: 'submitScenarioJob',
      },
    }));

    expect(error.message).not.toContain('top-secret-token');
    expect(String(error.details?.rawMessage)).not.toContain('top-secret-token');
    expect(String(error.details?.rawMessage)).not.toContain('C:\\Users\\alice');
    expect(error.actionHint).not.toContain('action-secret');
    expect(error.traceId).toBe('');
    expect(error.details?.apiKey).toBe('[REDACTED]');
    expect(error.details?.modelPath).toBe('[REDACTED_PATH]');
    expect(error.details?.operation).toBe('submitScenarioJob');
  });

});
