import { describe, expect, it } from 'vitest';
import path from 'node:path';
import { readFile, realpath } from 'node:fs/promises';
import {
  registerNimiElectronRuntimeBridge,
  type ElectronRuntimeBridgeTrustedMetadataProvider,
  type RuntimeGrpcBridgeClient,
  type NimiElectronStandardShellHost,
} from '../src/main/index.js';
import { NIMI_STANDARD_SHELL_COMMANDS } from '@nimiplatform/kit/shell/capabilities';
import {
  AppStorageState,
  GetAppStorageRequest,
  GetAppStorageResponse,
} from '../../../../sdks/typescript/core-generated/runtime-protobuf/runtime/v1/app.js';
import {
  FakeIpcMain,
  createInvokeEvent,
  invokeBridge,
  withTempDir,
} from './electron-shell-test-utils.js';

const GET_APP_STORAGE_METHOD_ID = '/nimi.runtime.v1.RuntimeAppService/GetAppStorage';

function registerBindingBridge(input: {
  readonly standardShellHost?: NimiElectronStandardShellHost;
  readonly createGrpcClient?: () => Promise<RuntimeGrpcBridgeClient>;
  readonly trustedRuntimeMetadataProvider?: ElectronRuntimeBridgeTrustedMetadataProvider;
}): FakeIpcMain {
  const ipcMain = new FakeIpcMain();
  registerNimiElectronRuntimeBridge({
    appId: 'acme.widget',
    runtimeEndpoint: '127.0.0.1:46371',
    allowedOrigins: ['http://localhost:1430'],
    ipcMain,
    createGrpcClient: input.createGrpcClient ?? (async () => {
      throw new Error('not used');
    }),
    trustedRuntimeMetadataProvider: input.trustedRuntimeMetadataProvider,
    standardShellHost: input.standardShellHost
      ? { allowAllStandardShellCommands: true, ...input.standardShellHost }
      : undefined,
  });
  return ipcMain;
}

function appStorageResponseBytes(input: {
  readonly state: AppStorageState;
  readonly durableDataRoot: string;
}): Uint8Array {
  return GetAppStorageResponse.toBinary(GetAppStorageResponse.create({
    projection: {
      appId: 'acme.widget',
      state: input.state,
      durableDataRoot: input.durableDataRoot,
    },
  }));
}

describe('Electron standard data root binding', () => {
  it('resolves Product Control bindings lazily for the current command', async () => {
    await withTempDir('binding-product-control', async (root) => {
      const dataRoot = path.join(root, 'data');
      let resolverCalls = 0;
      const ipcMain = registerBindingBridge({
        standardShellHost: {
          standardDataRootBinding: {
            source: 'product-control-projection',
            resolveDataRoot: async () => {
              resolverCalls += 1;
              return dataRoot;
            },
          },
        },
      });

      const result = await invokeBridge(ipcMain, createInvokeEvent().event, {
        command: NIMI_STANDARD_SHELL_COMMANDS['data.pathResolve'],
        payload: { relativePath: 'settings/profile.json' },
      }) as { path: string };

      expect(result.path).toBe(path.join(await realpath(dataRoot), 'settings', 'profile.json'));
      expect(resolverCalls).toBe(1);
    });
  });

  it('keeps the complete standard storage operation inside the product Host root gate', async () => {
    await withTempDir('binding-product-control-gate', async (root) => {
      const dataRoot = path.join(root, 'data');
      let release: (() => void) | undefined;
      const barrier = new Promise<void>((resolve) => { release = resolve; });
      let entered = false;
      let resolverCalls = 0;
      const ipcMain = registerBindingBridge({
        standardShellHost: {
          runDataRootOperation: async (operation) => {
            entered = true;
            await barrier;
            return operation();
          },
          standardDataRootBinding: {
            source: 'product-control-projection',
            resolveDataRoot: async () => {
              resolverCalls += 1;
              return dataRoot;
            },
          },
        },
      });
      const pending = invokeBridge(ipcMain, createInvokeEvent().event, {
        command: NIMI_STANDARD_SHELL_COMMANDS['storage.writeJson'],
        payload: { relativePath: 'settings/profile.json', value: { enabled: true } },
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(entered).toBe(true);
      expect(resolverCalls).toBe(0);
      release?.();
      await pending;
      expect(resolverCalls).toBe(1);
      expect(JSON.parse(await readFile(path.join(dataRoot, 'settings', 'profile.json'), 'utf8'))).toEqual({ enabled: true });
    });
  });

  it('keeps one storage document in arrival order while other documents proceed', async () => {
    await withTempDir('binding-storage-document-order', async (root) => {
      const dataRoot = path.join(root, 'data');
      let releaseFirstRoot: (() => void) | undefined;
      const firstRoot = new Promise<void>((resolve) => { releaseFirstRoot = resolve; });
      let resolverCalls = 0;
      const ipcMain = registerBindingBridge({
        standardShellHost: {
          // A Host that admits standard work concurrently, as a shared gate does.
          runDataRootOperation: (operation) => operation(),
          standardDataRootBinding: {
            source: 'product-control-projection',
            resolveDataRoot: async () => {
              resolverCalls += 1;
              if (resolverCalls === 1) await firstRoot;
              return dataRoot;
            },
          },
        },
      });
      const write = (relativePath: string, value: unknown) => invokeBridge(ipcMain, createInvokeEvent().event, {
        command: NIMI_STANDARD_SHELL_COMMANDS['storage.writeJson'],
        payload: { relativePath, value },
      });
      const first = write('settings/profile.json', { revision: 1 });
      const second = write('settings/profile.json', { revision: 2 });
      await write('settings/other.json', { unrelated: true });
      expect(JSON.parse(await readFile(path.join(dataRoot, 'settings', 'other.json'), 'utf8'))).toEqual({ unrelated: true });
      releaseFirstRoot?.();
      await Promise.all([first, second]);
      expect(JSON.parse(await readFile(path.join(dataRoot, 'settings', 'profile.json'), 'utf8'))).toEqual({ revision: 2 });
    });
  });

  it.each(['activity', 'agentWork', 'embodiment', 'realmRealtime'] as const)('keeps %s pull waits outside the exclusive product Host root gate', async (kind) => {
    let chain = Promise.resolve();
    const exclusive = <T>(operation: () => Promise<T>): Promise<T> => {
      const run = chain.then(operation);
      chain = run.then(() => undefined, () => undefined);
      return run;
    };
    let releaseNext: (() => void) | undefined;
    const localAppHost = {
      activitySubscribe: async () => ({ streamId: 'changes-1' }),
      agentWorkSubscribe: async () => ({ streamId: 'changes-1' }),
      embodimentSubscribe: async () => ({ streamId: 'changes-1' }),
      realmRealtimeSubscribe: async () => ({ streamId: 'changes-1' }),
      realtimeStreamNext: () => new Promise((resolve) => {
        releaseNext = () => resolve({ completed: true });
      }),
      realtimeStreamClose: async () => ({ closed: true }),
      activityStreamNext: () => new Promise((resolve) => {
        releaseNext = () => resolve({ completed: true });
      }),
      activityStreamClose: async () => ({ closed: true }),
      activityList: async () => ({ records: [], nextPageToken: null, baselineChangeSeq: '0' }),
    };
    const ipcMain = registerBindingBridge({
      standardShellHost: { localAppHost: localAppHost as never, runDataRootOperation: exclusive },
    });
    const event = createInvokeEvent().event;
    const command = NIMI_STANDARD_SHELL_COMMANDS[`local-app.${kind}Subscribe`];
    const opened = await invokeBridge(ipcMain, event, {
      command,
      payload: kind === 'activity' ? { afterChangeSeq: '0' }
        : kind === 'realmRealtime' ? { channelId: 'channel-1', target: { type: 'inbox' } }
          : kind === 'embodiment' ? { agentHandle: 'lash_one', conversationAnchorId: 'anchor-1', afterSequence: '0' }
            : { agentHandle: `agent_ref_${'a'.repeat(43)}`, executionId: 'execution-1', afterSequence: '0' },
    }) as { subscriptionId: string };
    const waiting = invokeBridge(ipcMain, event, {
      command,
      payload: { action: 'next', subscriptionId: opened.subscriptionId },
    });
    await expect(invokeBridge(ipcMain, event, {
      command: NIMI_STANDARD_SHELL_COMMANDS['local-app.activityList'],
      payload: {
        filter: { sourceRef: null, kind: null, todoStates: [], agentRef: null, occurredAfter: null, occurredBefore: null },
        pageSize: 10,
        pageToken: null,
      },
    })).resolves.toEqual({ records: [], nextPageToken: null, baselineChangeSeq: '0' });
    releaseNext?.();
    await expect(waiting).resolves.toMatchObject({ subscriptionId: 'changes-1', completed: true });
  });

  it('keeps Local-App storage writes of one document in arrival order at the Runtime', async () => {
    let releaseFirstWrite: (() => void) | undefined;
    const firstWrite = new Promise<void>((resolve) => { releaseFirstWrite = resolve; });
    const runtimeDocuments = new Map<string, unknown>();
    let runtimeWrites = 0;
    const localAppHost = {
      storageWriteJson: async (record: { relativePath: string; value: unknown }) => {
        runtimeWrites += 1;
        if (runtimeWrites === 1) await firstWrite;
        runtimeDocuments.set(record.relativePath, record.value);
        return { value: record.value, sizeBytes: JSON.stringify(record.value).length };
      },
    };
    const ipcMain = registerBindingBridge({
      standardShellHost: { localAppHost: localAppHost as never, runDataRootOperation: (operation) => operation() },
    });
    const write = (relativePath: string, value: unknown) => invokeBridge(ipcMain, createInvokeEvent().event, {
      command: NIMI_STANDARD_SHELL_COMMANDS['storage.writeJson'],
      payload: { relativePath, value },
    });
    const writes = [1, 2, 3].map((revision) => write('settings/profile.json', { revision }));
    await write('settings/other.json', { unrelated: true });
    expect(runtimeDocuments.get('settings/other.json')).toEqual({ unrelated: true });
    releaseFirstWrite?.();
    await Promise.all(writes);
    expect(runtimeDocuments.get('settings/profile.json')).toEqual({ revision: 3 });
  });

  it('reaches an admitted voice transcription with its cancel while the root gate is held', async () => {
    let chain = Promise.resolve();
    const exclusive = <T>(operation: () => Promise<T>): Promise<T> => {
      const run = chain.then(operation);
      chain = run.then(() => undefined, () => undefined);
      return run;
    };
    let cancelTranscription: (() => void) | undefined;
    const localAppHost = {
      conversationVoiceTranscribe: (input: Record<string, unknown>) => {
        if (input.action === 'cancel') {
          cancelTranscription?.();
          return Promise.resolve({ canceled: true });
        }
        return new Promise((_resolve, reject) => {
          cancelTranscription = () => reject(new Error('transcription canceled'));
        });
      },
    };
    const ipcMain = registerBindingBridge({
      standardShellHost: { localAppHost: localAppHost as never, runDataRootOperation: exclusive },
    });
    const event = createInvokeEvent().event;
    const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.conversationVoiceTranscribe'];
    const transcription = invokeBridge(ipcMain, event, {
      command,
      payload: { agentHandle: 'lash_one', conversationAnchorId: 'anchor-1', requestId: 'voice-1', mimeType: 'audio/webm', audioBytes: new Uint8Array([1]) },
    });
    const rejected = expect(transcription).rejects.toThrow();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(cancelTranscription).toBeDefined();
    await expect(invokeBridge(ipcMain, event, {
      command,
      payload: { action: 'cancel', requestId: 'voice-1' },
    })).resolves.toEqual({ canceled: true });
    await rejected;
  });

  it('does not hold the root gate during a bounded provider poll', async () => {
    let rootEntries = 0;
    const ipcMain = registerBindingBridge({ standardShellHost: {
      runDataRootOperation: async operation => { rootEntries++; return operation(); },
      localAppHost: { integrationPollProvider: async () => ({ calls: [], canceledCallIds: [] }) } as never,
    } });
    await expect(invokeBridge(ipcMain, createInvokeEvent().event, {
      command: NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationPollProvider'], payload: { waitMs: 25000 },
    })).resolves.toEqual({ calls: [], canceledCallIds: [] });
    expect(rootEntries).toBe(0);
  });

  it('fails closed when the Product Control binding has no selected data root', async () => {
    const ipcMain = registerBindingBridge({
      standardShellHost: {
        standardDataRootBinding: {
          source: 'product-control-projection',
          resolveDataRoot: async () => {
            throw new Error('desktop-product-control-selected-data-root-unavailable');
          },
        },
      },
    });

    await expect(invokeBridge(ipcMain, createInvokeEvent().event, {
      command: NIMI_STANDARD_SHELL_COMMANDS['storage.readJson'],
      payload: { relativePath: 'settings/profile.json' },
    })).rejects.toMatchObject({
      code: 'capability-unavailable',
      reasonCode: 'electron-product-control-data-root-unavailable',
    });
  });

  it('resolves runtime-get-app-storage bindings through GetAppStorage once and caches the roots', async () => {
    await withTempDir('binding-runtime', async (root) => {
      const dataRoot = path.join(root, 'data');
      let getAppStorageCalls = 0;
      let trustedMetadataCalls = 0;
      const trustedRuntimeMetadataProvider: ElectronRuntimeBridgeTrustedMetadataProvider = async (input) => {
        expect(input).toMatchObject({
          command: NIMI_STANDARD_SHELL_COMMANDS['storage.writeJson'],
          methodId: GET_APP_STORAGE_METHOD_ID,
          appId: 'acme.widget',
          runtimeEndpoint: '127.0.0.1:46371',
        });
        trustedMetadataCalls += 1;
        return {
          metadata: {
            participantId: 'acme.widget',
            callerKind: 'third-party-app',
            callerId: 'acme.widget',
          },
          appSession: {
            sessionId: 'session-id',
            sessionToken: 'session-token',
          },
        };
      };
      const client: RuntimeGrpcBridgeClient = {
        unary: async (request) => {
          expect(request.methodId).toBe(GET_APP_STORAGE_METHOD_ID);
          expect(GetAppStorageRequest.fromBinary(request.requestBytes).appId).toBe('acme.widget');
          expect(request.metadata).toMatchObject({
            'x-nimi-protocol-version': '1.0.0',
            'x-nimi-participant-protocol-version': '1.0.0',
            'x-nimi-participant-id': 'acme.widget',
            'x-nimi-domain': 'runtime.rpc',
            'x-nimi-app-id': 'acme.widget',
            'x-nimi-caller-kind': 'third-party-app',
            'x-nimi-caller-id': 'acme.widget',
            'x-nimi-session-id': 'session-id',
            'x-nimi-session-token': 'session-token',
          });
          expect(request.metadata?.['x-nimi-idempotency-key']).toMatch(
            /^bridge-_nimi\.runtime\.v1\.RuntimeAppService_GetAppStorage-/u,
          );
          expect(request.metadata).not.toHaveProperty('app_id');
          getAppStorageCalls += 1;
          return {
            responseBytes: appStorageResponseBytes({
              state: AppStorageState.READY,
              durableDataRoot: dataRoot,
            }),
          };
        },
        serverStream: () => {
          throw new Error('not used');
        },
        close: () => undefined,
      };
      const ipcMain = registerBindingBridge({
        createGrpcClient: async () => client,
        trustedRuntimeMetadataProvider,
        standardShellHost: {
          standardDataRootBinding: { source: 'runtime-get-app-storage' },
        },
      });
      const { event } = createInvokeEvent();

      const writeResult = await invokeBridge(ipcMain, event, {
        command: NIMI_STANDARD_SHELL_COMMANDS['storage.writeJson'],
        payload: {
          relativePath: 'settings/profile.json',
          value: { schemaVersion: 1, enabled: true },
        },
      }) as { path: string; value: Record<string, unknown> };
      expect(writeResult.path).toBe(path.join(await realpath(dataRoot), 'settings', 'profile.json'));
      expect(JSON.parse(await readFile(writeResult.path, 'utf8'))).toEqual({ schemaVersion: 1, enabled: true });

      await expect(invokeBridge(ipcMain, event, {
        command: NIMI_STANDARD_SHELL_COMMANDS['storage.readJson'],
        payload: { relativePath: 'settings/profile.json' },
      })).resolves.toEqual({
        path: writeResult.path,
        value: { schemaVersion: 1, enabled: true },
      });
      await invokeBridge(ipcMain, event, {
        command: NIMI_STANDARD_SHELL_COMMANDS['data.pathResolve'],
        payload: { relativePath: 'settings/profile.json' },
      });

      expect(getAppStorageCalls).toBe(1);
      expect(trustedMetadataCalls).toBe(1);
    });
  });

  it('fails closed when the Runtime app storage projection is not ready', async () => {
    await withTempDir('binding-not-ready', async (root) => {
      const client: RuntimeGrpcBridgeClient = {
        unary: async () => ({
          responseBytes: appStorageResponseBytes({
            state: AppStorageState.INSTALL_REQUIRED,
            durableDataRoot: path.join(root, 'data'),
          }),
        }),
        serverStream: () => {
          throw new Error('not used');
        },
        close: () => undefined,
      };
      const ipcMain = registerBindingBridge({
        createGrpcClient: async () => client,
        standardShellHost: {
          standardDataRootBinding: { source: 'runtime-get-app-storage' },
        },
      });

      await expect(invokeBridge(ipcMain, createInvokeEvent().event, {
        command: NIMI_STANDARD_SHELL_COMMANDS['storage.readJson'],
        payload: { relativePath: 'settings/profile.json' },
      })).rejects.toMatchObject({
        code: 'capability-unavailable',
        reasonCode: 'electron-runtime-app-storage-not-ready',
      });
    });
  });

  it('fails closed when no standard data root binding is provided', async () => {
    const ipcMain = registerBindingBridge({ standardShellHost: {} });

    await expect(invokeBridge(ipcMain, createInvokeEvent().event, {
      command: NIMI_STANDARD_SHELL_COMMANDS['storage.readJson'],
      payload: { relativePath: 'settings/profile.json' },
    })).rejects.toMatchObject({
      code: 'capability-unavailable',
      reasonCode: 'electron-standard-data-root-binding-missing',
    });
  });

  it('rejects launch-projection bindings with non-absolute durable data roots', async () => {
    const ipcMain = registerBindingBridge({
      standardShellHost: {
        standardDataRootBinding: {
          source: 'runtime-launch-projection',
          durableDataRoot: 'relative/x',
          projectionRef: 'electron-shell-test-fixture',
        },
      },
    });

    await expect(invokeBridge(ipcMain, createInvokeEvent().event, {
      command: NIMI_STANDARD_SHELL_COMMANDS['storage.writeJson'],
      payload: { relativePath: 'settings/profile.json', value: { ok: true } },
    })).rejects.toMatchObject({
      reasonCode: 'electron-standard-data-root-binding-invalid',
    });
  });

  it('rejects renderer payloads carrying forbidden storage root fields', async () => {
    await withTempDir('binding-forbidden-field', async (root) => {
      const ipcMain = registerBindingBridge({
        standardShellHost: {
          standardDataRootBinding: {
            source: 'runtime-launch-projection',
            durableDataRoot: path.join(root, 'data'),
            projectionRef: 'electron-shell-test-fixture',
          },
        },
      });

      await expect(invokeBridge(ipcMain, createInvokeEvent().event, {
        command: NIMI_STANDARD_SHELL_COMMANDS['storage.writeJson'],
        payload: {
          relativePath: 'settings/profile.json',
          value: { ok: true },
          dataRoot: '/tmp/renderer-supplied',
        },
      })).rejects.toMatchObject({
        code: 'invalid-payload',
        reasonCode: 'electron-standard-storage-renderer-field-forbidden',
      });
    });
  });
});
