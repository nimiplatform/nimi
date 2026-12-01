import { afterEach, describe, expect, test, vi } from 'vitest';

import { emitRendererLog, logRendererEvent, toRendererLogMessage } from '../telemetry/src/telemetry/emit.js';
import { emitRuntimeLog, setRuntimeLogger, toRuntimeLogMessage } from '../telemetry/src/telemetry/runtime-log.js';
import {
  getRendererDebugLogsForTest,
  resetRendererDebugBufferForTest,
  sanitizeLogDetails,
} from '../telemetry/src/telemetry/debug-buffer.js';
import { shouldForwardRendererLogLevel } from '../telemetry/src/telemetry/env.js';
import {
  createRendererFlowId,
  resetRendererSessionTraceIdForTest,
} from '../telemetry/src/telemetry/session-trace.js';

type TestGlobal = typeof globalThis & {
  __NIMI_RENDERER_ENV__?: Record<string, string>;
  __NIMI_ELECTRON_TEST__?: {
    invoke?: (command: string, payload?: unknown) => Promise<unknown>;
  };
  __TAURI__?: {
    core?: {
      invoke?: (command: string, payload?: unknown) => Promise<unknown>;
    };
  };
};

function testGlobal(): TestGlobal {
  return globalThis as TestGlobal;
}

afterEach(() => {
  delete testGlobal().__NIMI_RENDERER_ENV__;
  delete testGlobal().__NIMI_ELECTRON_TEST__;
  delete testGlobal().__TAURI__;
  resetRendererDebugBufferForTest();
  resetRendererSessionTraceIdForTest();
  setRuntimeLogger(null);
  vi.restoreAllMocks();
});

describe('kit renderer telemetry', () => {
  test('forwards warn and error by default while dropping verbose levels', () => {
    expect(shouldForwardRendererLogLevel('warn')).toBe(true);
    expect(shouldForwardRendererLogLevel('error')).toBe(true);
    expect(shouldForwardRendererLogLevel('info')).toBe(false);
    expect(shouldForwardRendererLogLevel('debug')).toBe(false);
  });

  test('normalizes messages and creates secure flow IDs', () => {
    expect(toRendererLogMessage('capability-run')).toBe('action:capability-run');
    expect(toRendererLogMessage('phase:ready')).toBe('phase:ready');
    expect(toRendererLogMessage('')).toBe('action:renderer-log:empty-message');
    expect(createRendererFlowId('widget-capability-run')).toMatch(/^widget-capability-run-[0-9a-f]+$/);
  });

  test('sanitizes sensitive payload details recursively', () => {
    const input: Record<string, unknown> = {
      email: 'user@example.com',
      accessToken: 'secret-token',
      sessionTraceId: 'trace-123',
      nested: {
        password: 'plaintext',
      },
    };
    input.self = input;

    const details = sanitizeLogDetails(input);

    expect(details.email).toBe('[REDACTED]');
    expect(details.accessToken).toBe('[REDACTED]');
    expect(details.sessionTraceId).toBe('trace-123');
    expect((details.nested as { password?: string }).password).toBe('[REDACTED]');
    expect(details.self).toBe('[CIRCULAR]');
  });

  test('forwards through the installed Electron renderer hook', async () => {
    testGlobal().__NIMI_RENDERER_ENV__ = {
      VITE_NIMI_DEBUG_BOOT: '1',
      VITE_NIMI_VERBOSE_RENDERER_LOGS: '1',
    };
    const calls: Array<{ command: string; payload: unknown }> = [];
    testGlobal().__NIMI_ELECTRON_TEST__ = {
      invoke: async (command, payload) => {
        calls.push({ command, payload });
        return null;
      },
    };
    vi.spyOn(console, 'info').mockImplementation(() => {});

    await emitRendererLog({
      level: 'info',
      area: 'widget',
      message: 'action:widget-run-recorded',
      flowId: 'flow-1',
      details: {
        capabilityId: 'text.generate',
        accessToken: 'secret-token',
      },
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.command).toBe('log_renderer_event');
    const forwarded = (calls[0]?.payload as { payload?: { details?: Record<string, unknown> } }).payload;
    expect(forwarded?.details?.capabilityId).toBe('text.generate');
    expect(forwarded?.details?.accessToken).toBe('[REDACTED]');
    expect(getRendererDebugLogsForTest()).toHaveLength(1);
  });

  test('ignores retired __TAURI__ globals instead of forwarding renderer telemetry', async () => {
    const calls: Array<{ command: string; payload: unknown }> = [];
    testGlobal().__TAURI__ = {
      core: {
        invoke: async (command, payload) => {
          calls.push({ command, payload });
          return null;
        },
      },
    };
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    await emitRendererLog({
      level: 'warn',
      area: 'third-party-app',
      message: 'action:third-party-warning',
    });

    expect(calls).toHaveLength(0);
  });

  test('logRendererEvent retains a local debug entry without a transport', () => {
    logRendererEvent({
      level: 'warn',
      area: 'desktop',
      message: 'action:desktop-warning',
      details: {
        authorization: 'Bearer secret',
      },
    });

    const record = getRendererDebugLogsForTest()[0] as {
      details?: { authorization?: string };
    };
    expect(record.details?.authorization).toBe('[REDACTED]');
  });

  test('preserves upstream traceId as a top-level renderer payload field', () => {
    logRendererEvent({
      level: 'info',
      area: 'runtime',
      message: 'action:trace-preserve',
      traceId: 'trace-upstream-001',
      flowId: 'flow-local-001',
      details: {
        operation: 'upstream-error-log',
      },
    });

    const record = getRendererDebugLogsForTest()[0] as {
      traceId?: string;
      flowId?: string;
      details?: { traceId?: string; operation?: string };
    };
    expect(record.traceId).toBe('trace-upstream-001');
    expect(record.flowId).toBe('flow-local-001');
    expect(record.details?.traceId).toBeUndefined();
    expect(record.details?.operation).toBe('upstream-error-log');
  });

  test('normalizes runtime log messages through the shared telemetry sink', () => {
    expect(toRuntimeLogMessage('phase:ready')).toBe('phase:ready');
    expect(toRuntimeLogMessage('invoke-start:http_request')).toBe('action:invoke-start:http_request');
    expect(toRuntimeLogMessage('')).toBe('action:runtime-log:empty-message');

    const captured: Array<Record<string, unknown>> = [];
    setRuntimeLogger((payload) => {
      captured.push(payload as Record<string, unknown>);
    });

    emitRuntimeLog({
      area: 'bridge',
      message: 'invoke-start:http_request',
      details: { requestId: 'req-1' },
    });
    emitRuntimeLog({
      area: '',
      message: '',
    });

    expect(captured).toHaveLength(2);
    expect(captured[0]?.message).toBe('action:invoke-start:http_request');
    expect(captured[0]?.area).toBe('bridge');
    expect(captured[1]?.message).toBe('action:runtime-log:empty-message');
    expect(captured[1]?.area).toBe('runtime');
  });

  test('skips sanitizing debug details when debug mode is disabled', async () => {
    let getterReads = 0;
    const details = {} as Record<string, unknown>;
    Object.defineProperty(details, 'secretToken', {
      enumerable: true,
      get() {
        getterReads += 1;
        return 'should-not-be-read';
      },
    });

    await emitRendererLog({
      level: 'debug',
      area: 'boot',
      message: 'action:debug-skipped',
      details,
    });

    expect(getterReads).toBe(0);
    expect(getRendererDebugLogsForTest()).toHaveLength(0);
  });

  test('sanitizes normal log details once when buffering and forwarding', async () => {
    let getterReads = 0;
    const details = { accessToken: 'secret-token' } as Record<string, unknown>;
    Object.defineProperty(details, 'label', {
      enumerable: true,
      get() {
        getterReads += 1;
        return 'single-pass';
      },
    });

    await emitRendererLog({
      level: 'info',
      area: 'widget',
      message: 'action:single-pass-sanitize',
      details,
    });

    expect(getterReads).toBe(1);
    const record = getRendererDebugLogsForTest()[0] as {
      details?: { accessToken?: string; label?: string };
    };
    expect(record.details?.accessToken).toBe('[REDACTED]');
    expect(record.details?.label).toBe('single-pass');
  });

  test('truncates oversized Error fields and sessionTraceId on the first sanitization pass', async () => {
    const bootGlobal = globalThis as typeof globalThis & { __NIMI_HTML_BOOT_ID__?: string };
    const prevBootId = bootGlobal.__NIMI_HTML_BOOT_ID__;
    bootGlobal.__NIMI_HTML_BOOT_ID__ = 't'.repeat(9000);
    try {
      const longErr = new Error('e'.repeat(10000));
      longErr.name = 'N'.repeat(4000);

      await emitRendererLog({
        level: 'info',
        area: 'widget',
        message: 'action:truncate-error-and-trace',
        details: { err: longErr },
      });

      const record = getRendererDebugLogsForTest()[0] as {
        details?: {
          err?: { name?: string; message?: string };
          sessionTraceId?: string;
        };
      };
      expect(record.details?.err?.name?.length).toBe(2059);
      expect(record.details?.err?.name?.endsWith('[TRUNCATED]')).toBe(true);
      expect(record.details?.err?.message?.length).toBe(2059);
      expect(record.details?.err?.message?.endsWith('[TRUNCATED]')).toBe(true);
      expect(record.details?.sessionTraceId?.length).toBe(2059);
      expect(record.details?.sessionTraceId?.endsWith('[TRUNCATED]')).toBe(true);
    } finally {
      if (prevBootId === undefined) {
        delete bootGlobal.__NIMI_HTML_BOOT_ID__;
      } else {
        bootGlobal.__NIMI_HTML_BOOT_ID__ = prevBootId;
      }
    }
  });
});
