import { describe, expect, it, vi } from 'vitest';

import { ReasonCode } from '@nimiplatform/kit/core/sdk-contract';

import {
  createNimiElectronDesktopControlHostForBinding,
  isElectronDesktopAccountProductMethod,
  isElectronDesktopMachineProductMethod,
  type NimiElectronDesktopControlBinding,
} from '../src/main/desktop-control-host.js';
import { invokeElectronRuntimeUnary, openElectronRuntimeStream } from '../src/main/runtime.js';
import type { RuntimeGrpcBridgeClient } from '../src/main/types.js';
import { createNimiElectronFormalAppLocalHost } from '../src/main/formal-app-local-host.js';
import { dispatchElectronLocalAppCommand } from '../src/main/local-app-commands.js';
import { NIMI_STANDARD_SHELL_COMMANDS } from '@nimiplatform/kit/shell/capabilities';
import { LocalAppSessionState, ReasonCode as RuntimeReasonCode } from '@nimiplatform/sdk/runtime/generated';
import { OpenLocalAppSessionResponse } from '../../../../sdks/typescript/core-generated/runtime-protobuf/runtime/v1/auth.js';
import { ListLocalAppAgentReferencesRequest } from '@nimiplatform/sdk/runtime/host';
import { toSerializedElectronShellError } from '../src/main/errors.js';
import { toShellBridgeNimiError } from '../../renderer/src/bridge/nimi-error.js';
import { invoke } from '../../renderer/src/bridge/invoke.js';
import { getNimiContentRefusalNotice, retireNimiContentRefusalPresentation } from '../../renderer/src/bridge/content-refusal.js';

const MACHINE_METHOD = '/nimi.runtime.v1.RuntimeLocalService/GetProductControlRecord';
const ACCOUNT_METHOD = '/nimi.runtime.v1.RuntimeAgentService/MaterializeRealmSource';
const SCENARIO_JOB_METHOD = '/nimi.runtime.v1.RuntimeAiService/SubmitScenarioJob';
const SCENARIO_STREAM_METHOD = '/nimi.runtime.v1.RuntimeAiService/StreamScenario';
const FORMAL_AGENT_METHOD = '/nimi.runtime.v1.RuntimeAgentService/InspectLocalAppAgentMemory';
const DISPLAY_REQUEST_METHOD = '/nimi.runtime.v1.RuntimeAgentService/RequestLocalAppDisplay';
const DISPLAY_RECEIVE_METHOD = '/nimi.runtime.v1.RuntimeAgentService/ReceiveLocalAppDisplay';

it.each(['resource-exhausted', 'protected-carrier-required', 'runtime-service-repair-required'])(
  'preserves %s when opening an asset writer before sending a body', async reasonCode => {
    const control = createNimiElectronDesktopControlHostForBinding(binding({
      desktopAssetWriteOpen: async () => { throw new Error(reasonCode); },
    }));
    await expect(control.openAssetWriter('nimi.desktop', Uint8Array.of(1))).rejects.toMatchObject({
      reasonCode, retryable: false,
    });
  },
);

it('returns the native upload rejection when the second chunk finds the receiver closed', async () => {
  const push = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('stream-closed'));
  const control = createNimiElectronDesktopControlHostForBinding(binding({
    desktopAssetWriteOpen: async () => ({
      push, abort: async () => {},
      commit: async () => ({ status: 'error', reasonCode: 'resource-exhausted', retryable: false }),
    }),
  }));
  const writer = await control.openAssetWriter('nimi.desktop', Uint8Array.of(1), true);
  await writer.push(Uint8Array.of(2));
  await expect(writer.push(Uint8Array.of(3))).rejects.toMatchObject({ reasonCode: 'resource-exhausted' });
});

function binding(overrides: Partial<NimiElectronDesktopControlBinding> = {}): NimiElectronDesktopControlBinding {
  const bytesError = async () => ({
    status: 'error' as const,
    reasonCode: 'runtime-service-untrusted',
    retryable: false,
  });
  const jsonError = async () => ({
    status: 'error' as const,
    reasonCode: 'runtime-service-untrusted',
    retryable: false,
  });
  return {
    desktopMachineProductUnary: bytesError,
    desktopAccountProductUnary: bytesError,
    desktopAssetWriteOpen: async () => { throw new Error('unexpected asset write'); },
    desktopAccountProductClientStream: bytesError,
    desktopFirstPartyProductUnaryCancel: async () => ({ status: 'ok' as const, value: { canceled: false } }),
    desktopFirstPartyProductUnaryRelease: async () => ({ status: 'ok' as const, value: { released: false } }),
    desktopMachineProductStreamOpen: jsonError,
    desktopAccountProductStreamOpen: jsonError,
    desktopFirstPartyProductStreamNext: async () => ({
      status: 'error' as const,
      reasonCode: 'runtime-service-untrusted',
      retryable: false,
    }),
    desktopFirstPartyProductStreamClose: async () => ({ status: 'ok' as const, value: {} }),
    ...overrides,
  };
}

it('imports the picked file through the protected binding and preserves typed failures', async () => {
  const selected = '/Users/test/Downloads/model.gguf';
  const native = vi.fn<NimiElectronDesktopControlBinding['desktopMachineProductUnary']>();
  const importFile = vi.fn<NonNullable<NimiElectronDesktopControlBinding['desktopImportSelectedModelFile']>>()
    .mockResolvedValueOnce({ status: 'ok', value: new Uint8Array([1]) })
    .mockResolvedValueOnce({ status: 'error', reasonCode: 'model-import-source-changed', retryable: false })
    .mockResolvedValueOnce({ status: 'ok', value: '/private/unexpected' });
  const host = createNimiElectronDesktopControlHostForBinding(binding({
    desktopImportSelectedModelFile: importFile,
    desktopMachineProductUnary: native,
  }));
  await expect(host.importSelectedModelFile(selected)).resolves.toBeUndefined();
  await expect(host.importSelectedModelFile(selected)).rejects.toMatchObject({
    reasonCode: 'model-import-source-changed',
    retryable: false,
  });
  await expect(host.importSelectedModelFile(selected)).rejects.toMatchObject({ reasonCode: 'runtime-service-untrusted' });
  expect(importFile.mock.calls).toEqual([[selected], [selected], [selected]]);
  expect(native).not.toHaveBeenCalled();

  const withoutImport = createNimiElectronDesktopControlHostForBinding(binding());
  await expect(withoutImport.importSelectedModelFile(selected)).rejects.toMatchObject({ reasonCode: 'protected-carrier-required' });
});

it('carries only the admitted connector input format through renderer-safe errors', async () => {
  const reasonMetadata = { input_format: 'mubert-customer-pair-v1' };
  const rejected = async () => ({ status: 'error' as const, reasonCode: 'AI_CONNECTOR_INVALID', retryable: false, reasonMetadata });
  const host = createNimiElectronDesktopControlHostForBinding(binding({ desktopAccountProductUnary: rejected, desktopMachineProductUnary: rejected }));
  const error = await invokeElectronRuntimeUnary({
    client: unusedPublicClient(), payload: { methodId: '/nimi.runtime.v1.RuntimeConnectorService/CreateConnector', requestBytesBase64: '' },
    appId: 'nimi.desktop', event: {}, runtimeEndpoint: 'protected-desktop-control', command: 'runtime_bridge_unary',
    desktopControlHost: host, desktopSenderAuthorized: true,
  }).then(() => { throw new Error('expected owner rejection'); }, error => error);
  const rendered = toShellBridgeNimiError(toSerializedElectronShellError(error));
  expect(rendered.reasonCode).toBe('AI_CONNECTOR_INVALID');
  expect(rendered.details).toMatchObject({ reasonMetadata });
  expect(rendered.message).toBe('AI_CONNECTOR_INVALID');
  await expect(host.accountProductUnary({ methodId: ACCOUNT_METHOD, requestBytes: new Uint8Array() })).rejects.toMatchObject({ reasonCode: 'AI_CONNECTOR_INVALID', reasonMetadata });
  for (const [reasonCode, value] of [['AI_PROVIDER_AUTH_FAILED', 'mubert-customer-pair-v1'], ['AI_CONNECTOR_INVALID', 'private-credential-value']]) {
    const invalid = createNimiElectronDesktopControlHostForBinding(binding({ desktopAccountProductUnary: async () => ({ status: 'error', reasonCode: reasonCode!, retryable: false, reasonMetadata: { input_format: value! } }) }));
    await expect(invalid.accountProductUnary({ methodId: ACCOUNT_METHOD, requestBytes: new Uint8Array() })).rejects.toMatchObject({ reasonCode: 'runtime-service-untrusted' });
  }
});

it('projects the exact Runtime rate-limit window through the Desktop install error', async () => {
  for (const [reasonCode, seconds, valid] of [
    ['AI_PROVIDER_RATE_LIMITED', '601', true], ['AI_PROVIDER_RATE_LIMITED', '86401', false],
    ['AI_PROVIDER_RATE_LIMITED', '2.5', false], ['AI_PROVIDER_AUTH_FAILED', '601', false],
  ] as const) {
    const reasonMetadata = { retry_after_seconds: seconds };
    const host = createNimiElectronDesktopControlHostForBinding(binding({
      desktopMachineProductUnary: async () => ({ status: 'error', reasonCode, retryable: true, reasonMetadata }),
    }));
    const error = await invokeElectronRuntimeUnary({
      client: unusedPublicClient(), payload: { methodId: '/nimi.runtime.v1.RuntimeLocalService/InstallModelFromPlan', requestBytesBase64: '' },
      appId: 'nimi.desktop', event: {}, runtimeEndpoint: 'protected-desktop-control', command: 'runtime_bridge_unary',
      desktopControlHost: host, desktopSenderAuthorized: true,
    }).then(() => { throw new Error('expected install rejection'); }, error => error);
    const rendered = toShellBridgeNimiError(toSerializedElectronShellError(error));
    expect(rendered.reasonCode).toBe(valid ? reasonCode : 'runtime-service-untrusted');
    if (valid) expect(rendered.details).toMatchObject({ reasonMetadata });
    else expect(rendered.details).not.toHaveProperty('reasonMetadata');
  }
});

function unusedPublicClient(onUnary?: () => void): RuntimeGrpcBridgeClient {
  return {
    unary: async () => {
      onUnary?.();
      throw new Error('public Runtime must not carry Desktop product profiles');
    },
    serverStream: () => { throw new Error('not used'); },
    close: () => undefined,
  };
}

describe('Electron verified Desktop control host', () => {
  it.each([undefined, { rule_id: 'pem-private-key', failure_stage: 'input', content_part: 'message' }])(
    'keeps a first-party content refusal through the formal Host and renderer: %j', async (reasonMetadata) => {
      const sessionBytes = Uint8Array.from(OpenLocalAppSessionResponse.toBinary(OpenLocalAppSessionResponse.create({
        state: LocalAppSessionState.READY, reasonCode: RuntimeReasonCode.ACTION_EXECUTED,
        features: { modelSettings: true, localAgents: false, agentManagement: false },
        currentUserReasonCode: RuntimeReasonCode.CURRENT_USER_DISPLAY_UNAVAILABLE,
      })));
      const calls: string[] = [];
      const control = createNimiElectronDesktopControlHostForBinding(binding({ desktopAccountProductUnary: async ({ methodId }) => {
        calls.push(methodId);
        return methodId.endsWith('/OpenLocalAppSession') ? { status: 'ok', value: sessionBytes }
          : { status: 'error', reasonCode: 'AI_CONTENT_FILTER_BLOCKED', retryable: false, reasonMetadata };
      } }));
      const host = createNimiElectronFormalAppLocalHost({ appId: 'nimi.desktop', control });
      await host.sessionStatus();
      const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioExecute'];
      retireNimiContentRefusalPresentation();
      (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
        invoke: async (name: string, input: { payload: unknown }) => {
          try { return await dispatchElectronLocalAppCommand({ host, command: name, payload: input.payload }); }
          catch (error) { throw toSerializedElectronShellError(error); }
        },
      };
      try {
        await expect(invoke(command, { payload: { spec: { type: 'text-generate', messages: [{ role: 'user', text: 'synthetic boundary test' }] } } })).rejects.toMatchObject({ reasonCode: 'AI_CONTENT_FILTER_BLOCKED' });
        expect(calls).toEqual(['/nimi.runtime.v1.RuntimeAuthService/OpenLocalAppSession', '/nimi.runtime.v1.RuntimeAiService/ExecuteLocalAppScenario']);
        expect(getNimiContentRefusalNotice()).toMatchObject({ reasonCode: 'AI_CONTENT_FILTER_BLOCKED', ...(reasonMetadata ? { ruleId: 'pem-private-key', stage: 'input' } : {}) });
      } finally {
        delete (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__;
        retireNimiContentRefusalPresentation();
      }
    },
  );

  it.each([
    ['AI_CONTENT_FILTER_BLOCKED', { rule_id: 'private-secret' }],
    ['AI_CONTENT_FILTER_BLOCKED', { failure_stage: 'provider-body' }],
    ['AI_CONTENT_FILTER_BLOCKED', { content_part: 'secret-value' }],
    ['AI_CONTENT_FILTER_BLOCKED', { diagnostic_stage: 'private detail' }],
    ['AI_PROVIDER_UNAVAILABLE', { rule_id: 'pem-private-key' }],
  ])('rejects untrusted content diagnostics on the first-party carrier: %s %j', async (reasonCode, reasonMetadata) => {
    const host = createNimiElectronDesktopControlHostForBinding(binding({ desktopAccountProductUnary: async () => ({
      status: 'error', reasonCode: reasonCode as string, retryable: false, reasonMetadata: reasonMetadata as Record<string, string>,
    }) }));
    await expect(host.accountProductUnary({ methodId: ACCOUNT_METHOD, requestBytes: new Uint8Array() }))
      .rejects.toMatchObject({ reasonCode: 'runtime-service-untrusted' });
  });

  it('carries the bounded Integration owner code through formal Home and renderer error details', async () => {
    const sessionBytes = Uint8Array.from(OpenLocalAppSessionResponse.toBinary(OpenLocalAppSessionResponse.create({
      state: LocalAppSessionState.READY, reasonCode: RuntimeReasonCode.ACTION_EXECUTED,
      features: { modelSettings: true, localAgents: false, agentManagement: false },
      currentUserReasonCode: RuntimeReasonCode.CURRENT_USER_DISPLAY_UNAVAILABLE,
    })));
    const control = createNimiElectronDesktopControlHostForBinding(binding({
      desktopAccountProductUnary: async ({ methodId }) => methodId.endsWith('/OpenLocalAppSession')
        ? { status: 'ok', value: sessionBytes }
        : { status: 'error', reasonCode: 'LOCAL_APP_OPERATION_UNAVAILABLE', retryable: false,
          reasonMetadata: { integration_reason: 'INTEGRATION_TELEGRAM_BOT_ALREADY_CONNECTED' } },
    }));
    const host = createNimiElectronFormalAppLocalHost({ appId: 'nimi.desktop', control });
    await host.sessionStatus();
    const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationPutConnection'];
    const error = await dispatchElectronLocalAppCommand({ host, command,
      payload: { targetRef: '', adapter: 'telegram', config: { telegram: {} }, displayName: 'Existing bot', accountLabel: 'Work', secret: 'fixture-secret' },
    }).then(() => { throw new Error('expected owner rejection'); }, error => error);
    const rendered = toShellBridgeNimiError(toSerializedElectronShellError(error));
    expect(rendered.reasonCode).toBe('LOCAL_APP_OPERATION_UNAVAILABLE');
    expect(rendered.details).toMatchObject({ command, retryable: false,
      reasonMetadata: { integration_reason: 'INTEGRATION_TELEGRAM_BOT_ALREADY_CONNECTED' } });
    expect(rendered.message).toBe('local-app-operation-unavailable');
  });

  it.each([
    ['AI_PROVIDER_UNAVAILABLE', 'INTEGRATION_PROVIDER_UNAVAILABLE'],
    ['LOCAL_APP_OPERATION_UNAVAILABLE', 'INTEGRATION_FUTURE_REASON'],
    ['LOCAL_APP_OPERATION_UNAVAILABLE', 'INTEGRATION_invalid'],
    ['LOCAL_APP_OPERATION_UNAVAILABLE', 'INTEGRATION_ERROR: private detail'],
    ['LOCAL_APP_OPERATION_UNAVAILABLE', `INTEGRATION_${'A'.repeat(81)}`],
  ])('rejects Desktop Integration metadata outside its owner/code boundary: %s %s', async (reasonCode, value) => {
    const host = createNimiElectronDesktopControlHostForBinding(binding({ desktopAccountProductUnary: async () => ({
      status: 'error', reasonCode, retryable: false, reasonMetadata: { integration_reason: value },
    }) }));
    await expect(host.accountProductUnary({ methodId: ACCOUNT_METHOD, requestBytes: new Uint8Array() }))
      .rejects.toMatchObject({ reasonCode, reasonMetadata: {} });
  });

  it('opens an idle conversation at native registration, before the first event', async () => {
    let register!: (value: { status: 'ok'; value: { streamId: string } }) => void;
    const nativeOpen = vi.fn(() => new Promise<{ status: 'ok'; value: { streamId: string } }>(resolve => { register = resolve; }));
    const close = vi.fn(async () => ({ status: 'ok' as const, value: { closed: true } }));
    const control = createNimiElectronDesktopControlHostForBinding(binding({
      desktopAccountProductStreamOpen: nativeOpen,
      desktopFirstPartyProductStreamNext: () => new Promise<never>(() => {}),
      desktopFirstPartyProductStreamClose: close,
    }));
    const host = createNimiElectronFormalAppLocalHost({ appId: 'nimi.desktop', control });
    let ready = false;
    const pending = host.conversationSubscribe({
      agentHandle: 'agent_ref_' + 'a'.repeat(43), conversationAnchorId: 'idle',
    }).then(result => { ready = true; return result; });
    await vi.waitFor(() => expect(nativeOpen).toHaveBeenCalledOnce());
    expect(ready).toBe(false);
    register({ status: 'ok', value: { streamId: 'idle-stream' } });
    const opened = await pending;
    await host.conversationStreamClose({ streamId: opened.streamId });
    expect(close).toHaveBeenCalledWith({ streamId: 'idle-stream' });
  });

  it('waits for pending native account Open and acknowledged Close before resolving the private stream barrier', async () => {
    let open!: (value: { status: 'ok'; value: { streamId: string } }) => void;
    let close!: (value: { status: 'ok'; value: { closed: boolean } }) => void;
    const nativeOpen = vi.fn(() => new Promise<{ status: 'ok'; value: { streamId: string } }>(resolve => { open = resolve; }));
    const nativeClose = vi.fn(() => new Promise<{ status: 'ok'; value: { closed: boolean } }>(resolve => { close = resolve; }));
    const nativeNext = vi.fn();
    const host = createNimiElectronDesktopControlHostForBinding(binding({
      desktopAccountProductStreamOpen: nativeOpen,
      desktopFirstPartyProductStreamClose: nativeClose,
      desktopFirstPartyProductStreamNext: nativeNext,
    }));
    const request = { methodId: '/nimi.runtime.v1.RuntimeAiService/StreamLocalAppTextTurn', requestBytes: new Uint8Array() };
    const stream = host.accountProductServerStream(request);
    const handlers = { onData: vi.fn(), onError: vi.fn(), onEnd: vi.fn() };
    let settled = false; void stream.closed.then(() => { settled = true; });
    stream.start(handlers); stream.cancel();
    await Promise.resolve(); expect(settled).toBe(false); expect(nativeOpen).toHaveBeenCalledOnce();
    open({ status: 'ok', value: { streamId: 'old-open' } });
    await vi.waitFor(() => expect(nativeClose).toHaveBeenCalledWith({ streamId: 'old-open' }));
    expect(settled).toBe(false);
    close({ status: 'ok', value: { closed: true } }); await stream.closed;
    expect(nativeNext).not.toHaveBeenCalled(); expect(handlers.onData).not.toHaveBeenCalled();
  });

  it('never starts a native stream canceled before the first consumer poll', async () => {
    const open = vi.fn(binding().desktopAccountProductStreamOpen);
    const host = createNimiElectronDesktopControlHostForBinding(binding({ desktopAccountProductStreamOpen: open }));
    const stream = host.accountProductServerStream({ methodId: SCENARIO_STREAM_METHOD, requestBytes: new Uint8Array() });
    stream.cancel(); await stream.closed;
    stream.start({ onData: vi.fn(), onError: vi.fn(), onEnd: vi.fn() });
    expect(open).not.toHaveBeenCalled();
  });

  it('keeps failed native Close unconfirmed and drops frames that arrive after cancellation', async () => {
    for (const accepted of [true, false]) {
      let next!: (value: { status: 'ok'; completed: boolean; value: Uint8Array }) => void;
      const nativeNext = vi.fn(() => new Promise<{ status: 'ok'; completed: boolean; value: Uint8Array }>(resolve => { next = resolve; }));
      const host = createNimiElectronDesktopControlHostForBinding(binding({
        desktopAccountProductStreamOpen: async () => ({ status: 'ok', value: { streamId: 'stream-1' } }),
        desktopFirstPartyProductStreamNext: nativeNext,
        desktopFirstPartyProductStreamClose: async () => accepted
          ? { status: 'ok', value: { closed: true } }
          : { status: 'error', reasonCode: 'runtime-service-unavailable', retryable: true },
      }));
      const stream = host.accountProductServerStream({ methodId: SCENARIO_STREAM_METHOD, requestBytes: new Uint8Array() });
      const handlers = { onData: vi.fn(), onError: vi.fn(), onEnd: vi.fn() };
      stream.start(handlers); await vi.waitFor(() => expect(nativeNext).toHaveBeenCalledOnce());
      stream.cancel();
      if (accepted) await stream.closed;
      else await expect(stream.closed).rejects.toMatchObject({ reasonCode: 'runtime-service-unavailable' });
      next({ status: 'ok', completed: false, value: new Uint8Array([1]) }); await Promise.resolve();
      expect(handlers.onData).not.toHaveBeenCalled();
    }
  });

  it('distinguishes a failed native Open from an unconfirmed malformed successful Open', async () => {
    for (const opened of [
      { status: 'error' as const, reasonCode: 'LOCAL_APP_SESSION_REVOKED', retryable: false },
      { status: 'ok' as const, value: { missingStreamId: true } },
    ]) {
      const host = createNimiElectronDesktopControlHostForBinding(binding({ desktopAccountProductStreamOpen: async () => opened }));
      const stream = host.accountProductServerStream({ methodId: SCENARIO_STREAM_METHOD, requestBytes: new Uint8Array() });
      stream.start({ onData: vi.fn(), onError: vi.fn(), onEnd: vi.fn() });
      if (opened.status === 'error') await stream.closed;
      else await expect(stream.closed).rejects.toMatchObject({ reasonCode: 'runtime-service-untrusted' });
    }
  });
  it.each([
    ...['unsupported-target', 'native-verification-failed', 'invalid-package', 'local-file-unavailable'].map((reason) => ({
      reasonCode: 'APP_PACKAGE_SELECTION_INVALID', reasonMetadata: { local_import_reason: reason }, method: 'PrepareLocalAppPackage',
    })),
    { reasonCode: 'APP_PACKAGE_POLICY_BLOCKED', reasonMetadata: { policy_reason: 'maintainer-suspended', policy_revision: '7' }, method: 'StartAppPackageInstall' },
  ])('preserves $reasonCode recovery metadata through the protected Desktop route', async ({ reasonCode, reasonMetadata, method }) => {
    const desktopControlHost = createNimiElectronDesktopControlHostForBinding(binding({
      desktopMachineProductUnary: async () => ({ status: 'error', reasonCode, reasonMetadata, retryable: false }),
    }));
    await expect(invokeElectronRuntimeUnary({
      client: unusedPublicClient(), payload: { methodId: `/nimi.runtime.v1.RuntimeAppPackageService/${method}`, requestBytesBase64: '' },
      appId: 'nimi.desktop', event: {}, runtimeEndpoint: 'protected-desktop-control', command: 'runtime_bridge_unary',
      desktopControlHost, desktopSenderAuthorized: true,
    })).rejects.toMatchObject({ reasonCode, details: { reasonMetadata } });
  });

  it('still rejects undeclared native error metadata', async () => {
    const host = createNimiElectronDesktopControlHostForBinding(binding({
      desktopMachineProductUnary: async () => ({ status: 'error', reasonCode: 'APP_PACKAGE_SELECTION_INVALID', retryable: false,
        reasonMetadata: { local_import_reason: 'invalid-package', private_detail: 'not-public' } }),
    }));
    await expect(host.machineProductUnary({ methodId: MACHINE_METHOD, requestBytes: new Uint8Array() }))
      .rejects.toMatchObject({ reasonCode: 'runtime-service-untrusted' });
  });
  it.each(['PrepareLocalAppPackage', 'DiscardLocalAppPackage', 'StartLocalAppPackageInstall', 'StartLocalAppPackageUpdate'])('routes %s only through the exact Desktop package profile', async (name) => {
    const methodId = `/nimi.runtime.v1.RuntimeAppPackageService/${name}`;
    const calls: string[] = [];
    const desktopControlHost = createNimiElectronDesktopControlHostForBinding(binding({
      desktopMachineProductUnary: async (input) => {
        calls.push(input.methodId);
        return { status: 'ok', value: Uint8Array.from([1]) };
      },
    }));
    const input = { client: unusedPublicClient(), payload: { methodId, requestBytesBase64: '' }, appId: 'nimi.desktop', event: {}, runtimeEndpoint: 'protected-desktop-control', command: 'runtime_bridge_unary', desktopControlHost, desktopSenderAuthorized: true };
    await expect(invokeElectronRuntimeUnary(input)).resolves.toEqual({ responseBytesBase64: Buffer.from([1]).toString('base64') });
    await expect(invokeElectronRuntimeUnary({ ...input, desktopSenderAuthorized: false })).rejects.toMatchObject({ reasonCode: 'protected-carrier-required' });
    expect(calls).toEqual([methodId]);
  });

  it('uses separate generated machine and account unary entrypoints', async () => {
    const calls: string[] = [];
    const nativeRequestIds: string[] = [];
    const host = createNimiElectronDesktopControlHostForBinding(binding({
      desktopMachineProductUnary: async (input) => {
        calls.push(`machine:${input.methodId}`);
        nativeRequestIds.push(input.requestId);
        return { status: 'ok', value: Uint8Array.from([1]) };
      },
      desktopAccountProductUnary: async (input) => {
        calls.push(`account:${input.methodId}`);
        nativeRequestIds.push(input.requestId);
        return { status: 'ok', value: Uint8Array.from([2]) };
      },
    }));

    await expect(host.machineProductUnary({
      methodId: MACHINE_METHOD,
      requestBytes: new Uint8Array(),
      requestId: 'caller-selected-shared-request-id',
    })).resolves.toEqual(Uint8Array.from([1]));
    await expect(host.accountProductUnary({
      methodId: ACCOUNT_METHOD,
      requestBytes: new Uint8Array(),
      requestId: 'caller-selected-shared-request-id',
    })).resolves.toEqual(Uint8Array.from([2]));
    await expect(host.machineProductUnary({
      methodId: ACCOUNT_METHOD,
      requestBytes: new Uint8Array(),
    })).rejects.toMatchObject({ reasonCode: 'runtime-service-untrusted' });
    await expect(host.accountProductUnary({
      methodId: MACHINE_METHOD,
      requestBytes: new Uint8Array(),
    })).rejects.toMatchObject({ reasonCode: 'runtime-service-untrusted' });
    expect(calls).toEqual([`machine:${MACHINE_METHOD}`, `account:${ACCOUNT_METHOD}`]);
    expect(nativeRequestIds[0]).toMatch(/^desktop-protected-machine-unary-/u);
    expect(nativeRequestIds[1]).toMatch(/^desktop-protected-account-unary-/u);
    expect(new Set(nativeRequestIds).size).toBe(2);
    expect(nativeRequestIds).not.toContain('caller-selected-shared-request-id');
  });

  it('retires Desktop self ScenarioJob submission from the raw account product carrier', async () => {
    const calls: string[] = [];
    const desktopControlHost = createNimiElectronDesktopControlHostForBinding(binding({
      desktopMachineProductUnary: async () => {
        calls.push('machine');
        return { status: 'ok', value: Uint8Array.from([1]) };
      },
      desktopAccountProductUnary: async () => {
        calls.push('account');
        return { status: 'ok', value: Uint8Array.from([2]) };
      },
    }));

    expect(isElectronDesktopMachineProductMethod(SCENARIO_JOB_METHOD, 'unary')).toBe(false);
    expect(isElectronDesktopAccountProductMethod(SCENARIO_JOB_METHOD, 'unary')).toBe(false);
    await expect(invokeElectronRuntimeUnary({
      client: unusedPublicClient(),
      payload: { methodId: SCENARIO_JOB_METHOD, requestBytesBase64: '' },
      appId: 'nimi.desktop',
      event: {},
      runtimeEndpoint: 'protected-desktop-control',
      command: 'runtime_bridge_unary',
      desktopControlHost,
      desktopSenderAuthorized: true,
    })).rejects.toMatchObject({ reasonCode: 'electron-desktop-runtime-method-not-admitted' });
    expect(calls).toEqual([]);
  });

  it('rejects formal App product methods from the renderer raw Runtime bridge', async () => {
    let nativeCalls = 0;
    const desktopControlHost = createNimiElectronDesktopControlHostForBinding(binding({
      desktopAccountProductUnary: async () => {
        nativeCalls += 1;
        return { status: 'ok', value: new Uint8Array() };
      },
    }));
    expect(isElectronDesktopAccountProductMethod(FORMAL_AGENT_METHOD, 'unary')).toBe(true);
    await expect(invokeElectronRuntimeUnary({
      payload: { methodId: FORMAL_AGENT_METHOD, requestBytesBase64: '' },
      appId: 'nimi.desktop',
      event: {},
      runtimeEndpoint: 'protected-desktop-control',
      command: 'runtime_bridge_unary',
      desktopControlHost,
      desktopSenderAuthorized: true,
    })).rejects.toMatchObject({ reasonCode: 'electron-desktop-runtime-method-not-admitted' });
    expect(nativeCalls).toBe(0);
  });

  it('admits Home display requests without granting receiver access', async () => {
    const calls: string[] = [];
    const host = createNimiElectronDesktopControlHostForBinding(binding({
      desktopAccountProductUnary: async (input) => {
        calls.push(input.methodId);
        return { status: 'ok', value: Uint8Array.from([7, 8, 9]) };
      },
    }));

    await expect(host.accountProductUnary({
      methodId: DISPLAY_REQUEST_METHOD,
      requestBytes: Uint8Array.from([1]),
    })).resolves.toEqual(Uint8Array.from([7, 8, 9]));
    expect(calls).toEqual([DISPLAY_REQUEST_METHOD]);
    await expect(host.accountProductUnary({
      methodId: DISPLAY_RECEIVE_METHOD,
      requestBytes: new Uint8Array(),
    })).rejects.toMatchObject({ reasonCode: 'runtime-service-untrusted' });
  });

  it('cancels an active account unary in the native binding before rejecting its signal', async () => {
    const controller = new AbortController();
    let finishNative: ((outcome: unknown) => void) | undefined;
    let markNativeStarted: (() => void) | undefined;
    const nativeStarted = new Promise<void>((resolve) => {
      markNativeStarted = resolve;
    });
    const canceledRequestIds: string[] = [];
    const releasedRequestIds: string[] = [];
    let nativeRequestId = '';
    let releaseCancelAcknowledgement: (() => void) | undefined;
    const cancelAcknowledgement = new Promise<void>((resolve) => {
      releaseCancelAcknowledgement = resolve;
    });
    const overrides = {
      desktopAccountProductUnary: async (input: { requestId: string }) => {
        nativeRequestId = input.requestId;
        markNativeStarted?.();
        return new Promise((resolve) => {
          finishNative = resolve;
        });
      },
      desktopFirstPartyProductUnaryCancel: async (input: { requestId: string }) => {
        canceledRequestIds.push(input.requestId);
        finishNative?.({
          status: 'error',
          reasonCode: 'runtime-request-canceled',
          retryable: false,
        });
        await cancelAcknowledgement;
        return { status: 'ok', value: { canceled: true } };
      },
      desktopFirstPartyProductUnaryRelease: async (input: { requestId: string }) => {
        releasedRequestIds.push(input.requestId);
        return { status: 'ok', value: { released: true } };
      },
    } as unknown as Partial<NimiElectronDesktopControlBinding>;
    const host = createNimiElectronDesktopControlHostForBinding(binding(overrides));
    const operation = host.accountProductUnary({
      methodId: ACCOUNT_METHOD,
      requestBytes: new Uint8Array(),
      requestId: 'runtime-client-unary-native-1',
      signal: controller.signal,
    } as never);
    try {
      await nativeStarted;
      controller.abort(new DOMException('voice input canceled', 'AbortError'));
      await Promise.resolve();
      await Promise.resolve();

      expect(nativeRequestId).toMatch(/^desktop-protected-account-unary-/u);
      expect(nativeRequestId).not.toBe('runtime-client-unary-native-1');
      expect(canceledRequestIds).toEqual([nativeRequestId]);
      expect(releasedRequestIds).toEqual([]);
      releaseCancelAcknowledgement?.();
      await expect(operation).rejects.toMatchObject({ reasonCode: 'runtime-request-canceled' });
      expect(releasedRequestIds).toEqual([nativeRequestId]);
    } finally {
      releaseCancelAcknowledgement?.();
      finishNative?.({ status: 'ok', value: new Uint8Array() });
      await operation.catch(() => undefined);
    }
  });

  it('carries request-keyed invalidation through the formal display request', async () => {
    const controller = new AbortController();
    let finishNative: ((outcome: unknown) => void) | undefined;
    let markNativeStarted: (() => void) | undefined;
    const nativeStarted = new Promise<void>((resolve) => {
      markNativeStarted = resolve;
    });
    const canceledRequestIds: string[] = [];
    let nativeRequestId = '';
    const host = createNimiElectronDesktopControlHostForBinding(binding({
      desktopAccountProductUnary: async (input) => {
        nativeRequestId = input.requestId;
        markNativeStarted?.();
        return new Promise((resolve) => {
          finishNative = resolve;
        });
      },
      desktopFirstPartyProductUnaryCancel: async (input) => {
        canceledRequestIds.push(input.requestId);
        finishNative?.({
          status: 'error',
          reasonCode: 'runtime-request-canceled',
          retryable: false,
        });
        return { status: 'ok', value: { canceled: true } };
      },
    }));
    // Formal App methods retain this exact private carrier; the renderer raw
    // bridge no longer provides a second route around the formal scope owner.
    const operation = host.accountProductUnary({
      methodId: DISPLAY_REQUEST_METHOD,
      requestBytes: new Uint8Array(),
      requestId: 'runtime-client-display-unary-1',
      signal: controller.signal,
    });
    try {
      await nativeStarted;
      controller.abort(new DOMException('Home sender invalidated', 'AbortError'));
      await Promise.resolve();
      await Promise.resolve();

      expect(nativeRequestId).toMatch(/^desktop-protected-account-unary-/u);
      expect(canceledRequestIds).toEqual([nativeRequestId]);
      await expect(operation).rejects.toMatchObject({ reasonCode: 'runtime-request-canceled' });
    } finally {
      finishNative?.({ status: 'ok', value: new Uint8Array() });
      await operation.catch(() => undefined);
    }
  });

  it('routes machine and account bytes without public gRPC', async () => {
    let publicUnaryCalls = 0;
    const desktopControlHost = createNimiElectronDesktopControlHostForBinding(binding({
      desktopMachineProductUnary: async () => ({ status: 'ok', value: Uint8Array.from([4]) }),
      desktopAccountProductUnary: async () => ({ status: 'ok', value: Uint8Array.from([5]) }),
    }));
    const base = {
      client: unusedPublicClient(() => { publicUnaryCalls += 1; }),
      appId: 'nimi.desktop',
      event: {},
      runtimeEndpoint: 'protected-desktop-control',
      command: 'runtime_bridge_unary',
      desktopControlHost,
      desktopSenderAuthorized: true,
    } as const;

    await expect(invokeElectronRuntimeUnary({
      ...base,
      payload: { methodId: MACHINE_METHOD, requestBytesBase64: '' },
    })).resolves.toEqual({ responseBytesBase64: Buffer.from([4]).toString('base64') });
    await expect(invokeElectronRuntimeUnary({
      ...base,
      payload: { methodId: ACCOUNT_METHOD, requestBytesBase64: '' },
    })).resolves.toEqual({ responseBytesBase64: Buffer.from([5]).toString('base64') });
    const methodId = '/nimi.runtime.v1.RuntimeAgentService/ListLocalAppAgentReferences';
    const requestBytesBase64 = Buffer.from(ListLocalAppAgentReferencesRequest.toBinary({ personalOnly: true })).toString('base64');
    await expect(invokeElectronRuntimeUnary({ ...base, payload: { methodId, requestBytesBase64 } }))
      .resolves.toEqual({ responseBytesBase64: Buffer.from([5]).toString('base64') });
    await expect(invokeElectronRuntimeUnary({ ...base, payload: { methodId, requestBytesBase64: '' } }))
      .rejects.toMatchObject({ reasonCode: 'electron-desktop-runtime-method-not-admitted' });
    expect(publicUnaryCalls).toBe(0);
  });

  it('requires named ListConnectors intent instead of method-precedence routing', async () => {
    const calls: string[] = [];
    const desktopControlHost = createNimiElectronDesktopControlHostForBinding(binding({
      desktopMachineProductUnary: async () => {
        calls.push('machine');
        return { status: 'ok', value: Uint8Array.from([1]) };
      },
      desktopAccountProductUnary: async () => {
        calls.push('account');
        return { status: 'ok', value: Uint8Array.from([2]) };
      },
    }));
    const base = {
      client: unusedPublicClient(),
      appId: 'nimi.desktop',
      event: {},
      runtimeEndpoint: 'protected-desktop-control',
      command: 'runtime_bridge_unary',
      desktopControlHost,
      desktopSenderAuthorized: true,
    } as const;
    const methodId = '/nimi.runtime.v1.RuntimeConnectorService/ListConnectors';
    await expect(invokeElectronRuntimeUnary({
      ...base,
      payload: { methodId, requestBytesBase64: '', productIntent: 'machine.route-connectors.list' },
    })).resolves.toEqual({ responseBytesBase64: Buffer.from([1]).toString('base64') });
    await expect(invokeElectronRuntimeUnary({
      ...base,
      payload: { methodId, requestBytesBase64: '', productIntent: 'account.connector-admin.list' },
    })).resolves.toEqual({ responseBytesBase64: Buffer.from([2]).toString('base64') });
    await expect(invokeElectronRuntimeUnary({
      ...base,
      payload: { methodId, requestBytesBase64: '' },
    })).rejects.toMatchObject({ reasonCode: 'electron-desktop-runtime-method-not-admitted' });
    expect(calls).toEqual(['machine', 'account']);
  });

  it('requires the exact Desktop sender before native dispatch', async () => {
    let nativeCalls = 0;
    const desktopControlHost = createNimiElectronDesktopControlHostForBinding(binding({
      desktopMachineProductUnary: async () => {
        nativeCalls += 1;
        return { status: 'ok', value: new Uint8Array() };
      },
    }));
    await expect(invokeElectronRuntimeUnary({
      payload: { methodId: MACHINE_METHOD, requestBytesBase64: '' },
      appId: 'nimi.desktop',
      event: {},
      runtimeEndpoint: 'protected-desktop-control',
      command: 'runtime_bridge_unary',
      desktopControlHost,
      desktopSenderAuthorized: false,
    })).rejects.toMatchObject({ reasonCode: 'protected-carrier-required' });
    expect(nativeCalls).toBe(0);
  });

  it.each([
    [ReasonCode.PRINCIPAL_UNAUTHORIZED, 'runtime-permission-denied'],
    ['runtime-request-canceled', 'upstream-failed'],
    ['RUNTIME_GRPC_DEADLINE_EXCEEDED', 'upstream-failed'],
    ['AGENT_AI_CONFIG_REVISION_CONFLICT', 'content-conflict'],
    ['AGENT_AI_CONFIG_CAPABILITY_MISMATCH', 'invalid-payload'],
    ['APP_STORAGE_UNAVAILABLE', 'upstream-failed'],
    ['ARTIFACT_UPLOAD_TOO_LARGE', 'resource-exhausted'],
    ['UNKNOWN_BUSINESS_ERROR', 'runtime-service-error-unclassified'],
    ['REALM_CONTRACT_INVALID', 'contract-invalid'],
    ['REALM_UNAVAILABLE', 'realm-unavailable'],
  ])('projects protected Runtime reason %s without fallback', async (reasonCode, code) => {
    const desktopControlHost = createNimiElectronDesktopControlHostForBinding(binding({
      desktopAccountProductUnary: async () => ({
        status: 'error',
        reasonCode,
        retryable: false,
      }),
    }));
    await expect(invokeElectronRuntimeUnary({
      payload: { methodId: ACCOUNT_METHOD, requestBytesBase64: '' },
      appId: 'nimi.desktop',
      event: {},
      runtimeEndpoint: 'protected-desktop-control',
      command: 'runtime_bridge_unary',
      desktopControlHost,
      desktopSenderAuthorized: true,
    })).rejects.toMatchObject({
      code, reasonCode,
      details: { retryable: false },
    });
  });

  it('keeps a protected stream deadline scoped to its request', async () => {
    const send = vi.fn();
    const desktopControlHost = createNimiElectronDesktopControlHostForBinding(binding({
      desktopAccountProductStreamOpen: async () => ({
        status: 'error', reasonCode: 'RUNTIME_GRPC_DEADLINE_EXCEEDED', retryable: true,
      }),
    }));
    await openElectronRuntimeStream({
      payload: { methodId: SCENARIO_STREAM_METHOD, requestBytesBase64: '', streamId: 'deadline' },
      appId: 'nimi.desktop', event: { sender: { send } }, runtimeEndpoint: 'protected-desktop-control',
      command: 'runtime_bridge_stream_open', eventNamespace: 'test', eventChannelPrefix: 'stream:',
      streams: new Map(), desktopControlHost, desktopSenderAuthorized: true,
    });
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    expect(send.mock.calls[0]?.[1]).toMatchObject({
      eventType: 'error', error: { code: 'upstream-failed', reasonCode: 'RUNTIME_GRPC_DEADLINE_EXCEEDED', retryable: true },
    });
  });

  it('projects bare resource-exhausted without degrading to untrusted or unclassified', async () => {
    const desktopControlHost = createNimiElectronDesktopControlHostForBinding(binding({
      desktopAccountProductUnary: async () => ({
        status: 'error',
        reasonCode: 'resource-exhausted',
        retryable: false,
      }),
    }));
    await expect(invokeElectronRuntimeUnary({
      payload: { methodId: ACCOUNT_METHOD, requestBytesBase64: '' },
      appId: 'nimi.desktop',
      event: {},
      runtimeEndpoint: 'protected-desktop-control',
      command: 'runtime_bridge_unary',
      desktopControlHost,
      desktopSenderAuthorized: true,
    })).rejects.toMatchObject({
      code: 'resource-exhausted',
      reasonCode: 'resource-exhausted',
      details: { retryable: false },
    });
  });

  it('classifies exact generated unary and stream memberships', () => {
    expect(isElectronDesktopMachineProductMethod(MACHINE_METHOD, 'unary')).toBe(true);
    expect(isElectronDesktopMachineProductMethod(SCENARIO_STREAM_METHOD, 'server_stream')).toBe(false);
    expect(isElectronDesktopAccountProductMethod(ACCOUNT_METHOD, 'unary')).toBe(true);
    expect(isElectronDesktopAccountProductMethod(
      '/nimi.runtime.v1.RuntimeAppService/SubscribeAppMessages',
      'server_stream',
    )).toBe(true);
    expect(isElectronDesktopAccountProductMethod(SCENARIO_STREAM_METHOD, 'server_stream')).toBe(true);
    expect(isElectronDesktopMachineProductMethod(ACCOUNT_METHOD, 'unary')).toBe(false);
    expect(isElectronDesktopAccountProductMethod(MACHINE_METHOD, 'unary')).toBe(false);
  });
});
