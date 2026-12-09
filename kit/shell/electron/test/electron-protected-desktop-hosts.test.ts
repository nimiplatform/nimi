import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ReasonCode } from '@nimiplatform/kit/core/sdk-contract';

import {
  createNimiElectronDesktopAccountHostForBinding,
  isElectronDesktopAccountCommand,
  type NimiElectronDesktopAccountBinding,
} from '../src/main/desktop-account-host.js';
import {
  createNimiElectronDeveloperModeHostForBinding,
  createNimiElectronDeveloperModeStatusProbeForBinding,
  isElectronDeveloperModeCommand,
} from '../src/main/developer-mode-host.js';
import {
  createNimiElectronFixedRuntimeLifecycleHostForBinding,
  createNimiElectronSourceRuntimeLifecycleHostForProbe,
  type NimiElectronFixedRuntimeBinding,
} from '../src/main/runtime-lifecycle-host.js';
import { createElectronRuntimeBridgeCommandNames } from '../src/main/runtime.js';
import {
  createNimiElectronLocalDevelopmentControlForBinding,
  type NimiElectronLocalDevelopmentBinding,
} from '../src/main/local-development-control.js';

function accountBinding(
  overrides: Partial<NimiElectronDesktopAccountBinding> = {},
): NimiElectronDesktopAccountBinding {
  const ok = async () => ({ status: 'ok' as const, value: { accepted: true } });
  return {
    desktopAccountSessionStatus: ok,
    desktopAccountSessionEventsOpen: ok,
    desktopAccountSessionEventsNext: ok,
    desktopAccountSessionEventsClose: ok,
    desktopAccountBeginLogin: ok,
    desktopAccountCompleteLogin: ok,
    desktopAccountInvokeRealmUnary: ok,
    desktopAccountLogout: ok,
    desktopAccountSwitchAccount: ok,
    ...overrides,
  };
}

describe('Electron protected Desktop account host', () => {
  it('pins the exact renderer-safe account commands and forwards only nested DTOs', async () => {
    const begin = vi.fn(async (input: unknown) => ({
      status: 'ok' as const,
      value: { accepted: true, input },
    }));
    const host = createNimiElectronDesktopAccountHostForBinding(accountBinding({
      desktopAccountBeginLogin: begin,
    }));
    const payload = {
      redirectUri: 'http://127.0.0.1:43210/callback',
      callbackOrigin: 'http://127.0.0.1:43210',
      requestedScopes: ['profile.read'],
      ttlSeconds: 120,
    };
    await expect(host.invoke('runtime_account_begin_login', { payload })).resolves.toEqual({
      accepted: true,
      input: payload,
    });
    expect(begin).toHaveBeenCalledWith(payload);
    await expect(host.invoke('runtime_account_begin_login', {
      payload,
      caller: { appId: 'forged' },
    })).rejects.toMatchObject({ reasonCode: 'runtime-service-untrusted' });

    for (const command of [
      'runtime_account_session_status',
      'runtime_account_session_events_open',
      'runtime_account_session_events_close',
      'runtime_account_begin_login',
      'runtime_account_complete_login',
      'runtime_account_invoke_realm_unary',
      'runtime_account_logout',
      'runtime_account_switch_account',
    ]) {
      expect(isElectronDesktopAccountCommand(command)).toBe(true);
    }
    expect(isElectronDesktopAccountCommand('runtime_account_permission_owner_unary')).toBe(false);
    expect(isElectronDesktopAccountCommand('runtime_bridge_unary')).toBe(false);
    expect(isElectronDesktopAccountCommand('runtime_account_issue_binding')).toBe(false);
  });

  it('cancels a native stream that finishes opening after host shutdown', async () => {
    let releaseOpen: ((outcome: { status: 'ok'; value: { streamId: string } }) => void) | undefined;
    const open = vi.fn(() => new Promise<{ status: 'ok'; value: { streamId: string } }>((resolve) => {
      releaseOpen = resolve;
    }));
    const close = vi.fn(async () => ({ status: 'ok' as const, value: { closed: true } }));
    const host = createNimiElectronDesktopAccountHostForBinding(accountBinding({
      desktopAccountSessionEventsOpen: open,
      desktopAccountSessionEventsClose: close,
    }));
    const pending = host.invoke(
      'runtime_account_session_events_open',
      { afterSequence: '0' },
      {
        eventChannelPrefix: 'nimi:runtime:event:',
        sender: { send: () => undefined },
      },
    );
    await vi.waitFor(() => expect(open).toHaveBeenCalledOnce());
    host.close();
    releaseOpen?.({ status: 'ok', value: { streamId: 'account-session-late' } });

    await expect(pending).rejects.toMatchObject({ reasonCode: 'runtime-service-untrusted' });
    expect(close).toHaveBeenCalledWith({ streamId: 'account-session-late' });
  });

  it('releases every active account receiver before a replacement renderer subscribes', async () => {
    let sequence = 0;
    const close = vi.fn(async () => ({ status: 'ok' as const, value: { closed: true } }));
    const host = createNimiElectronDesktopAccountHostForBinding(accountBinding({
      desktopAccountSessionEventsOpen: async () => ({
        status: 'ok' as const,
        value: { streamId: `account-session-${++sequence}` },
      }),
      desktopAccountSessionEventsNext: () => new Promise(() => undefined),
      desktopAccountSessionEventsClose: close,
    }));
    const context = {
      eventChannelPrefix: 'nimi:runtime:event:',
      sender: { send: () => undefined },
    };

    for (let index = 0; index < 4; index += 1) {
      await expect(host.invoke(
        'runtime_account_session_events_open',
        { afterSequence: String(index) },
        context,
      )).resolves.toEqual({ streamId: `account-session-${index + 1}` });
    }
    await expect(host.invoke(
      'runtime_account_session_events_open',
      { afterSequence: '4' },
      context,
    )).rejects.toMatchObject({ reasonCode: 'runtime-service-untrusted' });

    host.closeRendererStreams();
    expect(close).toHaveBeenCalledTimes(4);
    await expect(host.invoke(
      'runtime_account_session_events_open',
      { afterSequence: '4' },
      context,
    )).resolves.toEqual({ streamId: 'account-session-5' });
    host.close();
  });

  it('does not deliver a stale terminal event after renderer invalidation', async () => {
    let releaseNext: ((outcome: {
      status: 'ok';
      value: { completed: true };
    }) => void) | undefined;
    const sent: unknown[] = [];
    const close = vi.fn(async () => ({ status: 'ok' as const, value: { closed: true } }));
    const host = createNimiElectronDesktopAccountHostForBinding(accountBinding({
      desktopAccountSessionEventsOpen: async () => ({
        status: 'ok' as const,
        value: { streamId: 'account-session-stale' },
      }),
      desktopAccountSessionEventsNext: () => new Promise((resolve) => {
        releaseNext = resolve;
      }),
      desktopAccountSessionEventsClose: close,
    }));

    await host.invoke(
      'runtime_account_session_events_open',
      { afterSequence: '0' },
      {
        eventChannelPrefix: 'nimi:runtime:event:',
        sender: { send: (_channel, payload) => sent.push(payload) },
      },
    );
    await vi.waitFor(() => expect(releaseNext).toBeTypeOf('function'));
    host.close();
    releaseNext?.({ status: 'ok', value: { completed: true } });
    await vi.waitFor(() => expect(close).toHaveBeenCalled());

    expect(sent).toEqual([]);
  });

  it('pumps only the redacted account event stream and closes the native receiver', async () => {
    const event = {
      sequence: '11',
      deliveryKind: 'live',
      state: 'refresh-pending',
      reasonCode: 1,
      accountReasonCode: 1,
      accountProjection: {
        accountId: 'account-1',
        displayName: 'Nimi User',
        realmEnvironmentId: 'realm-1',
      },
      replayTruncated: false,
    };
    const next = vi.fn()
      .mockResolvedValueOnce({ status: 'ok' as const, value: { completed: false, event } })
      .mockResolvedValueOnce({ status: 'ok' as const, value: { completed: true } });
    const close = vi.fn(async () => ({ status: 'ok' as const, value: { closed: true } }));
    const sent: Array<{ channel: string; payload: unknown }> = [];
    const host = createNimiElectronDesktopAccountHostForBinding(accountBinding({
      desktopAccountSessionEventsOpen: async (input) => ({
        status: 'ok' as const,
        value: { streamId: `account-session-${input.afterSequence}` },
      }),
      desktopAccountSessionEventsNext: next,
      desktopAccountSessionEventsClose: close,
    }));

    await expect(host.invoke(
      'runtime_account_session_events_open',
      { afterSequence: '10' },
      {
        eventChannelPrefix: 'nimi:runtime:event:',
        sender: { send: (channel, payload) => sent.push({ channel, payload }) },
      },
    )).resolves.toEqual({ streamId: 'account-session-10' });
    await vi.waitFor(() => {
      expect(sent).toHaveLength(2);
    });
    expect(sent).toEqual([
      {
        channel: 'nimi:runtime:event:runtime_account_session_events',
        payload: { streamId: 'account-session-10', eventType: 'next', event },
      },
      {
        channel: 'nimi:runtime:event:runtime_account_session_events',
        payload: { streamId: 'account-session-10', eventType: 'completed' },
      },
    ]);
    await expect(host.invoke(
      'runtime_account_session_events_close',
      { streamId: 'account-session-10' },
    )).resolves.toEqual({});
    expect(close).toHaveBeenCalledWith({ streamId: 'account-session-10' });
  });

  it('closes the native receiver when a streamed outcome is malformed', async () => {
    const close = vi.fn(async () => ({ status: 'ok' as const, value: { closed: true } }));
    const sent: unknown[] = [];
    const host = createNimiElectronDesktopAccountHostForBinding(accountBinding({
      desktopAccountSessionEventsOpen: async () => ({
        status: 'ok' as const,
        value: { streamId: 'account-session-malformed' },
      }),
      desktopAccountSessionEventsNext: async () => ({
        status: 'ok' as const,
        value: { completed: 'not-a-boolean' },
      }),
      desktopAccountSessionEventsClose: close,
    }));

    await host.invoke(
      'runtime_account_session_events_open',
      { afterSequence: '0' },
      {
        eventChannelPrefix: 'nimi:runtime:event:',
        sender: { send: (_channel, payload) => sent.push(payload) },
      },
    );
    await vi.waitFor(() => {
      expect(close).toHaveBeenCalledWith({ streamId: 'account-session-malformed' });
    });
    expect(sent).toEqual([{
      streamId: 'account-session-malformed',
      eventType: 'error',
      error: expect.objectContaining({ reasonCode: 'runtime-service-untrusted' }),
    }]);
  });

  it('projects a native stream denial as the exact renderer-safe error envelope', async () => {
    const close = vi.fn(async () => ({ status: 'ok' as const, value: { closed: false } }));
    const sent: unknown[] = [];
    const host = createNimiElectronDesktopAccountHostForBinding(accountBinding({
      desktopAccountSessionEventsOpen: async () => ({
        status: 'ok' as const,
        value: { streamId: 'account-session-denied' },
      }),
      desktopAccountSessionEventsNext: async () => ({
        status: 'error' as const,
        reasonCode: 'runtime-service-unavailable',
        retryable: true,
      }),
      desktopAccountSessionEventsClose: close,
    }));

    await host.invoke(
      'runtime_account_session_events_open',
      { afterSequence: '0' },
      {
        eventChannelPrefix: 'nimi:runtime:event:',
        sender: { send: (_channel, payload) => sent.push(payload) },
      },
    );
    await vi.waitFor(() => {
      expect(close).toHaveBeenCalledWith({ streamId: 'account-session-denied' });
    });
    expect(sent).toEqual([{
      streamId: 'account-session-denied',
      eventType: 'error',
      error: expect.objectContaining({
        code: 'runtime-service-unavailable',
        reasonCode: 'runtime-service-unavailable',
        actionHint: 'retry_protected_desktop_account_operation',
        source: 'runtime',
      }),
    }]);
  });

  it('preserves bounded Runtime denial reasons and rejects malformed native outcomes', async () => {
    const denied = createNimiElectronDesktopAccountHostForBinding(accountBinding({
      desktopAccountSessionStatus: async () => ({
        status: 'error' as const,
        reasonCode: ReasonCode.PRINCIPAL_UNAUTHORIZED,
        retryable: false,
      }),
    }));
    await expect(denied.invoke('runtime_account_session_status', {})).rejects.toMatchObject({
      code: 'runtime-permission-denied',
      reasonCode: ReasonCode.PRINCIPAL_UNAUTHORIZED,
    });

    const malformed = createNimiElectronDesktopAccountHostForBinding(accountBinding({
      desktopAccountSessionStatus: async () => ({ status: 'ok' as const, value: 'unsafe' }),
    }));
    await expect(malformed.invoke('runtime_account_session_status', {})).rejects.toMatchObject({
      code: 'runtime-service-untrusted',
      reasonCode: 'runtime-service-untrusted',
    });
  });
});

describe('Electron fixed Runtime lifecycle host', () => {
  it('projects SCM truth as a managed fixed-service lifecycle', async () => {
    const host = createNimiElectronFixedRuntimeLifecycleHostForBinding({
      fixedRuntimeServiceStatus: async () => ({
        status: 'ok' as const,
        value: { running: true, state: 'running', releaseVersion: '0.1.0', releasePosture: 'release' },
      }),
      fixedRuntimeServiceStart: async () => ({
        status: 'ok' as const,
        value: { running: true, state: 'running', releasePosture: 'non_release' },
      }),
      fixedRuntimeServiceStop: async () => ({ status: 'ok' as const, value: { state: 'stopped', running: false } }),
      fixedRuntimeServiceRestart: async () => ({
        status: 'ok' as const,
        value: { running: true, state: 'running', releasePosture: 'non_release' },
      }),
    }, '127.0.0.1:46371');
    const commands = createElectronRuntimeBridgeCommandNames();
    await expect(host.invoke(commands.status, commands)).resolves.toEqual({
      running: true,
      managed: true,
      launchMode: 'RELEASE',
      grpcAddr: '127.0.0.1:46371',
      version: '0.1.0',
    });

    await expect(host.invoke(commands.start, commands)).resolves.toEqual({
      running: true,
      managed: true,
      launchMode: 'RUNTIME',
      grpcAddr: '127.0.0.1:46371',
    });
  });
});

function sourceLifecycleHost(status: NimiElectronFixedRuntimeBinding['fixedRuntimeServiceStatus']) {
  const unexpectedControl = async () => { throw new Error('Source Runtime probe attempted process control'); };
  const fixed = createNimiElectronFixedRuntimeLifecycleHostForBinding({
    fixedRuntimeServiceStatus: status,
    fixedRuntimeServiceStart: unexpectedControl,
    fixedRuntimeServiceStop: unexpectedControl,
    fixedRuntimeServiceRestart: unexpectedControl,
  }, 'protected-desktop-control');
  type Probe = Parameters<typeof createNimiElectronSourceRuntimeLifecycleHostForProbe>[0]['probe'];
  const probe: Probe = (command, names) => fixed.invoke(command, names) as ReturnType<Probe>;
  return createNimiElectronSourceRuntimeLifecycleHostForProbe({ probe }, 'protected-desktop-control');
}

describe('Electron Runtime lifecycle hosts in maintenance', () => {
  it('fixed status keeps a maintenance Runtime not running with its exact reason', async () => {
    const maintenance = {
      running: false,
      managed: true,
      state: 'maintenance',
      releaseVersion: null,
      releasePosture: 'non_release',
      reasonCode: 'runtime-stored-data-unsupported',
      retryable: false,
    };
    const host = createNimiElectronFixedRuntimeLifecycleHostForBinding({
      fixedRuntimeServiceStatus: async () => ({ status: 'ok' as const, value: maintenance }),
      fixedRuntimeServiceStart: async () => ({ status: 'ok' as const, value: maintenance }),
      fixedRuntimeServiceStop: async () => ({ status: 'ok' as const, value: { state: 'stopped', running: false } }),
      fixedRuntimeServiceRestart: async () => ({ status: 'ok' as const, value: maintenance }),
    }, 'protected-desktop-control');
    const commands = createElectronRuntimeBridgeCommandNames();
    for (const command of [commands.status, commands.start]) {
      await expect(host.invoke(command, commands)).resolves.toEqual({
        running: false,
        managed: true,
        launchMode: 'RUNTIME',
        grpcAddr: 'protected-desktop-control',
        lastError: 'runtime-stored-data-unsupported',
      });
    }
  });

  it('source status reports maintenance instead of failing, and other failures still fail', async () => {
    const commands = createElectronRuntimeBridgeCommandNames();
    const statusOf = (reasonCode: string) => sourceLifecycleHost(async () =>
      reasonCode === 'runtime-stored-data-unsupported'
        ? { status: 'ok', value: { state: 'maintenance', running: false, releasePosture: 'non_release', reasonCode } }
        : { status: 'error', reasonCode, retryable: false },
    ).invoke(commands.status, commands);
    await expect(statusOf('runtime-stored-data-unsupported')).resolves.toEqual({
      running: false,
      managed: false,
      launchMode: 'SOURCE',
      grpcAddr: 'protected-desktop-control',
      lastError: 'runtime-stored-data-unsupported',
    });
    await expect(statusOf('runtime-service-untrusted')).rejects.toMatchObject({
      reasonCode: 'runtime-service-untrusted',
    });
  });
});

describe('Electron source Runtime lifecycle host', () => {
  it('reports Running only after a live protected owner read and rejects process control', async () => {
    const probe = vi.fn(async () => ({
      status: 'ok' as const,
      value: { state: 'running', running: true, releasePosture: 'non_release' },
    }));
    const host = sourceLifecycleHost(probe);
    const commands = createElectronRuntimeBridgeCommandNames();

    await expect(host.invoke(commands.status, commands)).resolves.toEqual({
      running: true,
      managed: false,
      launchMode: 'SOURCE',
      grpcAddr: 'protected-desktop-control',
    });
    expect(probe).toHaveBeenCalledOnce();
    for (const command of [commands.start, commands.restart]) {
      await expect(host.invoke(command, commands)).rejects.toMatchObject({
        code: 'runtime-service-unavailable',
        reasonCode: 'runtime-service-unavailable',
        actionHint: 'restart_source_runtime_from_owner_terminal',
        details: {
          command,
          runtimeTopology: 'source-local-development',
          managedExternally: true,
          retryable: false,
        },
      });
    }
    expect(probe).toHaveBeenCalledOnce();
  });

  it('does not report a stale or unreachable source endpoint as Running', async () => {
    const commands = createElectronRuntimeBridgeCommandNames();
    const host = sourceLifecycleHost(async () => ({
      status: 'error', reasonCode: 'runtime-service-unavailable', retryable: true,
    }));
    await expect(host.invoke(commands.status, commands)).rejects.toMatchObject({
      code: 'runtime-service-unavailable',
      reasonCode: 'runtime-service-unavailable',
    });
  });
});

describe('Electron Developer Mode host', () => {
  it('uses only the protected native status/set pair', async () => {
    const set = vi.fn(async ({ enabled }: { readonly enabled: boolean }) => ({
      status: 'ok' as const,
      value: {
        state: enabled ? 'enabled' : 'disabled',
        enabled,
        revision: 2,
        reasonCode: 'action-executed',
        retryable: false,
      },
    }));
    const host = createNimiElectronDeveloperModeHostForBinding({
      desktopDeveloperModeStatus: async () => ({ status: 'ok' as const, value: {} }),
      desktopDeveloperModeSet: set,
    });
    await expect(host.invoke('developer_mode_set', { payload: { enabled: true } }))
      .resolves.toMatchObject({ state: 'enabled', enabled: true });
    expect(set).toHaveBeenCalledWith({ enabled: true });
    expect(isElectronDeveloperModeCommand('developer_mode_status')).toBe(true);
    expect(isElectronDeveloperModeCommand('developer_mode_set')).toBe(true);
    expect(isElectronDeveloperModeCommand('local_development_decide')).toBe(false);
  });

  it('exposes a typed protected status probe and rejects malformed native projections', async () => {
    const probe = createNimiElectronDeveloperModeStatusProbeForBinding({
      desktopDeveloperModeStatus: async () => ({
        status: 'ok' as const,
        value: {
          state: 'enabled', enabled: true, revision: 2,
          reasonCode: 'action-executed', retryable: false,
        },
      }),
      desktopDeveloperModeSet: async () => ({ status: 'ok' as const, value: {} }),
    });
    await expect(probe.probe()).resolves.toEqual({
      state: 'enabled', enabled: true, revision: 2,
      reasonCode: 'action-executed', retryable: false,
    });

    const malformed = createNimiElectronDeveloperModeStatusProbeForBinding({
      desktopDeveloperModeStatus: async () => ({
        status: 'ok' as const,
        value: { state: 'enabled', enabled: false, revision: 2, reasonCode: 'ok', retryable: false },
      }),
      desktopDeveloperModeSet: async () => ({ status: 'ok' as const, value: {} }),
    });
    await expect(malformed.probe()).rejects.toMatchObject({
      reasonCode: 'runtime-service-untrusted',
    });
  });
});

describe('Electron local-development protected control', () => {
  const registrationHandle = '66'.repeat(32);
  const supervisorRunId = '77'.repeat(32);
  const project = {
    appId: 'com.nimi.zhiyu.dev',
    displayName: 'Zhiyu Development',
    canonicalProjectRoot: 'D:\\workspace\\nimi\\apps\\zhiyu',
    canonicalManifestPath: 'D:\\workspace\\nimi\\apps\\zhiyu\\nimi.app.yaml',
    shell: 'electron',
    appAccess: ['realm.data', 'future.unknown'],
    sourceGeneration: 2,
    declarationGeneration: 3,
  };
  const registration = {
    registrationHandle,
    project,
    registeredAtUnixMs: 1_800_000_000_000,
    updatedAtUnixMs: 1_800_000_000_100,
  };

  const hostProfileRoot = path.resolve('nimi-data', 'app-hosts', 'scope', 'apps', 'subject');

  function binding(overrides: Partial<NimiElectronLocalDevelopmentBinding> = {}): NimiElectronLocalDevelopmentBinding {
    const ok = async (value: unknown) => ({ status: 'ok' as const, value });
    return {
      desktopRegisterLocalDevelopmentProject: async () => ok(registration),
      desktopListLocalDevelopmentRegistrations: async () => ok([registration]),
      desktopRemoveLocalDevelopmentRegistration: async () => ok({ removed: true }),
      desktopLaunchLocalDevelopmentHost: async () => ok({ processId: 4242, bindDeadlineUnixMs: Date.now() + 5_000, hostProfileRoot }),
      desktopLocalDevelopmentRunAccess: async () => ok({ available: true, reasonCode: 'ACTION_EXECUTED', executionScopeRef: `execution_scope_${'A'.repeat(43)}` }),
      desktopLocalDevelopmentHostStatus: async () => ok({ running: true, exitCode: null }),
      desktopFocusLocalDevelopmentHost: async () => ok({ focused: true }),
      desktopTerminateLocalDevelopmentHost: async () => ok({ terminated: true }),
      desktopEndLocalDevelopmentRun: async () => ok({ ended: true }),
      desktopConnectLocalDevelopmentWebPeer: async () => ok({
        connectionId: 'dev-web-conn-1',
        answerSdp: 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\n',
        expiresAtUnixMs: Date.now() + 60_000,
      }),
      desktopDisconnectLocalDevelopmentWebPeers: async () => ok({ closedPeers: 1 }),
      ...overrides,
    };
  }

  it('carries private registration handles only through the main-process typed control', async () => {
    const register = vi.fn(binding().desktopRegisterLocalDevelopmentProject);
    const launch = vi.fn(binding().desktopLaunchLocalDevelopmentHost);
    const control = createNimiElectronLocalDevelopmentControlForBinding(binding({
      desktopRegisterLocalDevelopmentProject: register,
      desktopLaunchLocalDevelopmentHost: launch,
    }));
    const result = await control.register({
      expectedAppId: project.appId,
      projectRoot: project.canonicalProjectRoot,
      shell: 'electron',
      supervisorRunId,
    });
    expect(result.registrationHandle).toBe(registrationHandle);
    expect(result.project.appAccess).toEqual(['realm.data', 'future.unknown']);
    expect(register).toHaveBeenCalledWith({
      expectedAppId: project.appId,
      projectRoot: project.canonicalProjectRoot,
      shell: 'electron',
      supervisorRunId,
    });
    await expect(control.listRegistrations()).resolves.toHaveLength(1);
    await expect(control.launch({
      registrationHandle,
      supervisorRunId,
      shell: 'electron',
      hostExecutablePath: 'D:\\electron.exe',
      rendererOrigin: 'http://127.0.0.1:1468',
      hostArguments: ['D:\\main.js'],
      workingDirectory: project.canonicalProjectRoot,
    })).resolves.toMatchObject({ processId: 4242, hostProfileRoot });
    expect(launch).toHaveBeenCalledWith(expect.objectContaining({ registrationHandle, supervisorRunId }));
  });

  it('accepts only an absolute Runtime-derived Host profile root from a launch', async () => {
    const control = createNimiElectronLocalDevelopmentControlForBinding(binding({
      desktopLaunchLocalDevelopmentHost: async () => ({
        status: 'ok' as const,
        value: { processId: 4242, bindDeadlineUnixMs: Date.now() + 5_000, hostProfileRoot: 'relative/profile' },
      }),
    }));
    await expect(control.launch({
      registrationHandle,
      supervisorRunId,
      shell: 'electron',
      hostExecutablePath: 'D:\electron.exe',
      rendererOrigin: 'http://127.0.0.1:1468',
      hostArguments: ['D:\main.js'],
      workingDirectory: project.canonicalProjectRoot,
    })).rejects.toThrow();
  });

  it('reports only the bounded native failure stage when Host diagnostics are enabled', async () => {
    const log = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      for (const [stage, expected] of [['bind-process-trust-7', 'bind-process-trust-7'], ['C:/private/file', 'none']]) {
        vi.stubEnv('NIMI_PROTECTED_LOCAL_DIAGNOSTICS', '1');
        const control = createNimiElectronLocalDevelopmentControlForBinding(binding({
          desktopListLocalDevelopmentRegistrations: async () => ({
            status: 'error', reasonCode: 'local-development-supervisor-required', retryable: false,
            reasonMetadata: { diagnostic_stage: stage, privateField: 'hidden-detail' },
          }),
        }));
        await expect(control.listRegistrations()).rejects.toMatchObject({ reasonCode: 'local-development-supervisor-required' });
        expect(log).toHaveBeenLastCalledWith('[protected-local development-control] failed', {
          operation: 'list_local_development_registrations', reasonCode: 'local-development-supervisor-required', diagnosticStage: expected,
        });
        log.mockClear();
        vi.stubEnv('NIMI_PROTECTED_LOCAL_DIAGNOSTICS', '0');
        await expect(control.listRegistrations()).rejects.toThrow();
        expect(log).not.toHaveBeenCalled();
      }
    } finally {
      log.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it('preserves actual controlled-child exit codes and refuses invented running terminals', async () => {
    for (const value of [{ running: true, exitCode: null }, { running: false, exitCode: 75 }, { running: false, exitCode: null }]) {
      const control = createNimiElectronLocalDevelopmentControlForBinding(binding({ desktopLocalDevelopmentHostStatus: async () => ({ status: 'ok' as const, value }) }));
      await expect(control.hostStatus(supervisorRunId)).resolves.toEqual(value);
    }
    for (const value of [{ running: true, exitCode: 75 }, { running: false }, { running: false, exitCode: -1 }]) {
      const control = createNimiElectronLocalDevelopmentControlForBinding(binding({ desktopLocalDevelopmentHostStatus: async () => ({ status: 'ok' as const, value }) }));
      await expect(control.hostStatus(supervisorRunId)).rejects.toThrow();
    }
  });

  it('keeps local focus refusal typed and logs only bounded native errno diagnostics', async () => {
    const log = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      for (const [errno, expected] of [['3', 3], ['5', 5], ['0', undefined], ['-1', undefined],
        ['2147483648', undefined], ['5 private detail', undefined], [5, undefined]]) {
        const control = createNimiElectronLocalDevelopmentControlForBinding(binding({
          desktopFocusLocalDevelopmentHost: async () => ({
            status: 'error', reasonCode: 'process-focus-failed', retryable: true,
            reasonMetadata: { diagnostic_stage: 'process-focus-activation', native_errno: errno, privateField: 'hidden-detail' },
          }),
        }));
        vi.stubEnv('NIMI_PROTECTED_LOCAL_DIAGNOSTICS', '1');
        await expect(control.focusHost(supervisorRunId)).rejects.toMatchObject({
          reasonCode: 'process-focus-failed', actionHint: 'retry_local_development_operation',
        });
        expect(log).toHaveBeenLastCalledWith('[protected-local development-control] failed', {
          operation: 'focus_local_development_host', reasonCode: 'process-focus-failed', diagnosticStage: 'process-focus-activation',
          ...(expected === undefined ? {} : { nativeErrno: expected }),
        });
        log.mockClear();
        vi.stubEnv('NIMI_PROTECTED_LOCAL_DIAGNOSTICS', '0');
        await expect(control.focusHost(supervisorRunId)).rejects.toMatchObject({ reasonCode: 'process-focus-failed' });
        expect(log).not.toHaveBeenCalled();
      }
    } finally {
      log.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it('keeps scope comparison in private typed access and rejects malformed owner projections', async () => {
    const executionScopeRef = `execution_scope_${'A'.repeat(43)}`;
    const access = vi.fn(binding().desktopLocalDevelopmentRunAccess);
    const control = createNimiElectronLocalDevelopmentControlForBinding(binding({ desktopLocalDevelopmentRunAccess: access }));
    await expect(control.access(registrationHandle, supervisorRunId)).resolves.toEqual({ available: true, reasonCode: 'ACTION_EXECUTED', executionScopeRef });
    expect(access).toHaveBeenCalledWith({ registrationHandle, supervisorRunId });
    for (const value of [
      { available: true, reasonCode: 'ACTION_EXECUTED', executionScopeRef: '' },
      { available: true, reasonCode: 'LOCAL_APP_SESSION_REVOKED', executionScopeRef },
      { available: false, reasonCode: 'LOCAL_APP_SESSION_REVOKED', executionScopeRef },
      { available: false, reasonCode: 'LOCAL_APP_OWNER_UNAVAILABLE', executionScopeRef: '', accountId: 'forged' },
    ]) {
      const invalid = createNimiElectronLocalDevelopmentControlForBinding(binding({ desktopLocalDevelopmentRunAccess: async () => ({ status: 'ok', value }) }));
      await expect(invalid.access(registrationHandle, supervisorRunId)).rejects.toThrow();
    }
    const unknown = createNimiElectronLocalDevelopmentControlForBinding(binding({ desktopLocalDevelopmentRunAccess: async () => ({ status: 'ok', value: { available: false, reasonCode: 'LOCAL_APP_OWNER_UNAVAILABLE', executionScopeRef: '' } }) }));
    await expect(unknown.access(registrationHandle, supervisorRunId)).resolves.toEqual({ available: false, reasonCode: 'LOCAL_APP_OWNER_UNAVAILABLE', executionScopeRef: '' });
  });

  it('shares overlapping registration reads without caching completed snapshots', async () => {
    let complete!: (value: { status: 'ok'; value: unknown }) => void;
    const read = vi.fn(() => new Promise<{ status: 'ok'; value: unknown }>((resolve) => { complete = resolve; }));
    const control = createNimiElectronLocalDevelopmentControlForBinding(binding({ desktopListLocalDevelopmentRegistrations: read }));
    const first = control.listRegistrations();
    const second = control.listRegistrations();
    expect(read).toHaveBeenCalledTimes(1);
    complete({ status: 'ok', value: [registration] });
    await expect(first).resolves.toHaveLength(1);
    await expect(second).resolves.toHaveLength(1);
    const next = control.listRegistrations();
    expect(read).toHaveBeenCalledTimes(2);
    complete({ status: 'ok', value: [] });
    await expect(next).resolves.toEqual([]);
  });

  it('focuses only a private supervised run and rejects a failed native focus', async () => {
    const focus = vi.fn(binding().desktopFocusLocalDevelopmentHost);
    const control = createNimiElectronLocalDevelopmentControlForBinding(binding({ desktopFocusLocalDevelopmentHost: focus }));
    await expect(control.focusHost(supervisorRunId)).resolves.toBeUndefined();
    expect(focus).toHaveBeenCalledWith({ supervisorRunId });
    await expect(control.focusHost('not-a-run')).rejects.toMatchObject({ reasonCode: 'runtime-service-untrusted' });
    expect(focus).toHaveBeenCalledTimes(1);
    const refused = createNimiElectronLocalDevelopmentControlForBinding(binding({
      desktopFocusLocalDevelopmentHost: async () => ({ status: 'ok', value: { focused: false } }),
    }));
    await expect(refused.focusHost(supervisorRunId)).rejects.toMatchObject({ reasonCode: 'runtime-service-untrusted' });
  });

  it('rejects malformed native registration projections', async () => {
    const control = createNimiElectronLocalDevelopmentControlForBinding(binding({
      desktopListLocalDevelopmentRegistrations: async () => ({
        status: 'ok' as const,
        value: [{ ...registration, bearer: 'forbidden' }],
      }),
    }));
    await expect(control.listRegistrations()).rejects.toMatchObject({ reasonCode: 'runtime-service-untrusted' });
  });

  it('removes registrations without returning deleted identity material', async () => {
    const remove = vi.fn(binding().desktopRemoveLocalDevelopmentRegistration);
    const control = createNimiElectronLocalDevelopmentControlForBinding(binding({
      desktopRemoveLocalDevelopmentRegistration: remove,
    }));
    await expect(control.removeRegistration(registrationHandle)).resolves.toBeUndefined();
    expect(remove).toHaveBeenCalledWith({ registrationHandle });
  });

  it('supports web shell registration and typed web peer connect/disconnect without allowing host launch', async () => {
    const webProject = { ...project, shell: 'web' };
    const webRegistration = { ...registration, project: webProject };
    const largeOffer = `v=0\r\n${'a=candidate:1 1 udp 1 127.0.0.1 9 typ host\r\n'.repeat(200)}`;
    const largeAnswer = `v=0\r\n${'a=candidate:2 1 udp 1 127.0.0.1 10 typ host\r\n'.repeat(200)}`;
    const expiresAtUnixMs = Date.now() + 60_000;
    const register = vi.fn(async () => ({ status: 'ok' as const, value: webRegistration }));
    const connectWebPeer = vi.fn(async () => ({
      status: 'ok' as const,
      value: { connectionId: 'dev-web-conn_1:abc', answerSdp: largeAnswer, expiresAtUnixMs },
    }));
    const disconnectWebPeers = vi.fn(async () => ({ status: 'ok' as const, value: { closedPeers: 2 } }));
    const control = createNimiElectronLocalDevelopmentControlForBinding(binding({
      desktopRegisterLocalDevelopmentProject: register,
      desktopConnectLocalDevelopmentWebPeer: connectWebPeer,
      desktopDisconnectLocalDevelopmentWebPeers: disconnectWebPeers,
    }));

    const registered = await control.register({
      expectedAppId: project.appId,
      projectRoot: project.canonicalProjectRoot,
      shell: 'web',
      supervisorRunId,
    });
    expect(registered.project.shell).toBe('web');
    expect(register).toHaveBeenCalledWith({
      expectedAppId: project.appId,
      projectRoot: project.canonicalProjectRoot,
      shell: 'web',
      supervisorRunId,
    });

    await expect(control.launch({
      registrationHandle,
      supervisorRunId,
      shell: 'web',
      hostExecutablePath: 'D:\\electron.exe',
      rendererOrigin: 'http://127.0.0.1:4401',
      hostArguments: [],
      workingDirectory: project.canonicalProjectRoot,
    })).rejects.toMatchObject({ reasonCode: 'runtime-service-untrusted' });

    const connected = await control.connectLocalDevelopmentWebPeer({
      registrationHandle,
      supervisorRunId,
      origin: 'http://shijing.localhost:4401',
      offerSdp: largeOffer,
    });
    expect(connected).toEqual({
      connectionId: 'dev-web-conn_1:abc',
      answerSdp: largeAnswer,
      expiresAtUnixMs,
    });
    expect(connectWebPeer).toHaveBeenCalledWith({
      registrationHandle,
      supervisorRunId,
      origin: 'http://shijing.localhost:4401',
      offerSdp: largeOffer,
    });

    for (const badOrigin of [
      'https://shijing.localhost:4401',
      'http://shijing.localhost:4401/',
      'http://evil.example:4401',
      'http://shijing.localhost.evil.example:4401',
    ]) {
      await expect(control.connectLocalDevelopmentWebPeer({
        registrationHandle,
        supervisorRunId,
        origin: badOrigin,
        offerSdp: 'v=0\r\n',
      })).rejects.toMatchObject({ reasonCode: 'runtime-service-untrusted' });
    }

    const disconnected = await control.disconnectLocalDevelopmentWebPeers({
      registrationHandle,
      supervisorRunId,
      connectionIds: ['dev-web-conn_1:abc', 'dev-web-conn_2'],
    });
    expect(disconnected).toEqual({ closedPeers: 2 });
    expect(disconnectWebPeers).toHaveBeenCalledWith({
      registrationHandle,
      supervisorRunId,
      connectionIds: ['dev-web-conn_1:abc', 'dev-web-conn_2'],
    });
    await expect(control.disconnectLocalDevelopmentWebPeers({
      registrationHandle,
      supervisorRunId,
      connectionIds: ['bad/id'],
    })).rejects.toMatchObject({ reasonCode: 'runtime-service-untrusted' });
  });
});


describe('verified product Runtime shutdown', () => {
  it('requires observed stopped state and never accepts a stop acknowledgement as completion', async () => {
    let value: unknown = { accepted: true };
    const host = createNimiElectronFixedRuntimeLifecycleHostForBinding({
      fixedRuntimeServiceStatus: async () => ({ status: 'ok', value: {} }),
      fixedRuntimeServiceStart: async () => ({ status: 'ok', value: {} }),
      fixedRuntimeServiceRestart: async () => ({ status: 'ok', value: {} }),
      fixedRuntimeServiceStop: async () => ({ status: 'ok', value }),
    }, 'protected-desktop-control');
    await expect(host.stop()).rejects.toThrow('runtime-service-untrusted');
    value = { state: 'stopped', running: false };
    await expect(host.stop()).resolves.toBeUndefined();
    value = { state: 'running', running: true };
    await expect(host.stop()).rejects.toThrow('runtime-service-untrusted');
  });
});
