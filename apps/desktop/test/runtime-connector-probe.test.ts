import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createRuntimeConfigConnectorSdkService,
  listConnectorAuthOptionsForProvider,
  sdkConnectorToApiConnector,
  providerToVendor,
  vendorToProvider,
} from '../src/shell/renderer/features/runtime-config/runtime-config-connector-sdk-service';
import {
  clearDesktopNimiClientSession,
  getDesktopAccountProductClient,
  getDesktopConnectorAdminClient,
  setDesktopNimiClientSessionForTests,
  type DesktopNimiClientSession,
} from '../src/shell/renderer/infra/sdk/desktop-nimi-client-session';
import { ReasonCode } from '@nimiplatform/sdk/types';
import { Runtime } from '@nimiplatform/sdk/runtime';
import { ConnectorAuthKind, ConnectorKind } from '@nimiplatform/sdk/runtime/generated';
import { type ProviderCatalogEntry } from '@nimiplatform/sdk/runtime/wire-types';
import {
  CreateConnectorResponse,
  ListConnectorModelsResponse,
  ListConnectorsResponse,
  ListProviderCatalogResponse,
} from '../../../sdks/typescript/core-generated/runtime-protobuf/runtime/v1/connector';

const connectorSdk = createRuntimeConfigConnectorSdkService(getDesktopConnectorAdminClient);
const {
  clearCaches: clearRuntimeConnectorSdkCaches,
  sdkCreateConnector,
  sdkListConnectorModelDescriptors,
  sdkListConnectors,
} = connectorSdk;

type ElectronInvokeCall = {
  command: string;
  payload: Record<string, unknown>;
};

type ElectronRuntime = {
  core: {
    invoke: (command: string, payload?: unknown) => Promise<unknown>;
  };
  event: {
    listen: () => () => void;
  };
};

type MutableGlobalElectron = typeof globalThis & {
  __NIMI_ELECTRON_TEST__?: {
    invoke?: ElectronRuntime['core']['invoke'];
    listen?: ElectronRuntime['event']['listen'];
  };
  window?: {
    __NIMI_ELECTRON_TEST__?: {
      invoke?: ElectronRuntime['core']['invoke'];
      listen?: ElectronRuntime['event']['listen'];
    };
  };
};

const RUNTIME_CONNECTOR_PROBE_APP_ID = 'nimi.desktop';
const RUNTIME_CONNECTOR_PROBE_ELECTRON_TRANSPORT = {
  type: 'electron-ipc',
} as const;

function unaryResponseBytes(bytes: Uint8Array): { responseBytesBase64: string } {
  return {
    responseBytesBase64: Buffer.from(bytes).toString('base64'),
  };
}

function createConnectorProbeResponse(provider = 'openai'): { responseBytesBase64: string } {
  return unaryResponseBytes(
    CreateConnectorResponse.toBinary(CreateConnectorResponse.create({
      connector: {
        connectorId: `conn-${provider}`,
        provider,
        endpoint: provider === 'openai_chatgpt_plan'
          ? 'https://api.openai.com/v1'
          : 'https://api.openai.com/v1',
        label: `${provider} Connector`,
        hasCredential: true,
        ownerType: 0,
        ownerId: '',
        kind: ConnectorKind.REMOTE_MANAGED,
        status: 1,
        authKind: 1,
        providerAuthProfile: provider === 'openai_chatgpt_plan' ? 'openai_chatgpt_plan' : '',
      },
    })),
  );
}

function unwrapPayload(payload: unknown): Record<string, unknown> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return {};
  }
  const root = payload as Record<string, unknown>;
  const nested = root.payload;
  if (!nested || typeof nested !== 'object' || Array.isArray(nested)) {
    return {};
  }
  return nested as Record<string, unknown>;
}

function installRuntimeConnectorProbeDesktopSession(): void {
  const runtime = new Runtime({
    appId: RUNTIME_CONNECTOR_PROBE_APP_ID,
    transport: RUNTIME_CONNECTOR_PROBE_ELECTRON_TRANSPORT,
  });

  setDesktopNimiClientSessionForTests({
    appId: RUNTIME_CONNECTOR_PROBE_APP_ID,
    runtimeTransport: { type: 'electron-ipc' },
    runtimeClients: {
      machineProduct: { connectors: runtime.connectors },
      accountProduct: {
        connectors: runtime.connectors,
        agents: { resolveDesktopAgentReference: () => assert.fail('private Agent resolver must not be called') },
      },
    },
    localAppClient: {},
    accountRuntime: {},
    accountCaller: {},
    realm: {},
  } as unknown as DesktopNimiClientSession);
}

function installElectronRuntime(
  calls: ElectronInvokeCall[],
): () => void {
  const target = globalThis as MutableGlobalElectron;
  const previousRoot = target.__NIMI_ELECTRON_TEST__;
  const previousWindow = target.window;
  const runtime: ElectronRuntime = {
    core: {
      invoke: async (command: string, payload?: unknown) => {
        const unwrapped = unwrapPayload(payload);
        calls.push({
          command,
          payload: unwrapped,
        });
        if (
          command === 'nimi.shell.runtime.unary'
          && unwrapped.methodId === '/nimi.runtime.v1.RuntimeConnectorService/ListProviderCatalog'
        ) {
          return unaryResponseBytes(ListProviderCatalogResponse.toBinary(ListProviderCatalogResponse.create({
            providers: PROVIDER_CATALOG,
          })));
        }
        if (
          command === 'nimi.shell.runtime.unary'
          && unwrapped.methodId === '/nimi.runtime.v1.RuntimeConnectorService/ListConnectors'
        ) {
          return unaryResponseBytes(ListConnectorsResponse.toBinary(ListConnectorsResponse.create({
            connectors: [],
          })));
        }
        if (
          command === 'nimi.shell.runtime.unary'
          && unwrapped.methodId === '/nimi.runtime.v1.RuntimeConnectorService/CreateConnector'
        ) {
          return createConnectorProbeResponse();
        }
        return { responseBytesBase64: '' };
      },
    },
    event: {
      listen: () => () => {},
    },
  };
  const windowObject = previousWindow || {};
  windowObject.__NIMI_ELECTRON_TEST__ = { invoke: runtime.core.invoke, listen: runtime.event.listen };
  target.__NIMI_ELECTRON_TEST__ = { invoke: runtime.core.invoke, listen: runtime.event.listen };
  target.window = windowObject;
  installRuntimeConnectorProbeDesktopSession();

  return () => {
    clearDesktopNimiClientSession();
    if (typeof previousRoot === 'undefined') {
      Reflect.deleteProperty(target, '__NIMI_ELECTRON_TEST__');
    } else {
      target.__NIMI_ELECTRON_TEST__ = previousRoot;
    }
    if (typeof previousWindow === 'undefined') {
      Reflect.deleteProperty(target, 'window');
    } else {
      target.window = previousWindow;
    }
  };
}

const PROVIDER_CATALOG: ProviderCatalogEntry[] = [
  {
    provider: 'openrouter',
    defaultEndpoint: 'https://openrouter.ai/api/v1',
    requiresExplicitEndpoint: false,
    runtimePlane: 'cloud',
    executionModule: 'cloud',
    managedSupported: true,
    inlineSupported: true,
    supportsOssMediaStorage: false,
    supportsSvgAuthor: false,
    supportsAzureDeployments: false,
    supportsBedrockInvocations: false,
    supportsLiveDiscovery: true,
    supportsDirectModelId: true,
    defaultWireDialectByCapability: { 'text.generate': 'openai.chat_completions' },
    selectableDialects: [],
  },
  {
    provider: 'deepseek',
    defaultEndpoint: 'https://api.deepseek.com/v1',
    requiresExplicitEndpoint: false,
    runtimePlane: 'cloud',
    executionModule: 'cloud',
    managedSupported: true,
    inlineSupported: true,
    supportsOssMediaStorage: false,
    supportsSvgAuthor: false,
    supportsAzureDeployments: false,
    supportsBedrockInvocations: false,
    supportsLiveDiscovery: false,
    supportsDirectModelId: true,
    defaultWireDialectByCapability: { 'text.generate': 'openai.chat_completions' },
    selectableDialects: [],
  },
  {
    provider: 'gemini',
    defaultEndpoint: 'https://generativelanguage.googleapis.com/v1beta/openai',
    requiresExplicitEndpoint: false,
    runtimePlane: 'cloud',
    executionModule: 'cloud',
    managedSupported: true,
    inlineSupported: true,
    supportsOssMediaStorage: false,
    supportsSvgAuthor: false,
    supportsAzureDeployments: false,
    supportsBedrockInvocations: false,
    supportsLiveDiscovery: false,
    supportsDirectModelId: true,
    defaultWireDialectByCapability: { 'text.generate': 'gemini.generate_content' },
    selectableDialects: [],
  },
  {
    provider: 'openai_chatgpt_plan',
    defaultEndpoint: '',
    requiresExplicitEndpoint: false,
    runtimePlane: 'cloud',
    executionModule: 'cloud',
    managedSupported: true,
    inlineSupported: false,
    supportsOssMediaStorage: false,
    supportsSvgAuthor: false,
    supportsAzureDeployments: false,
    supportsBedrockInvocations: false,
    supportsLiveDiscovery: false,
    supportsDirectModelId: false,
    defaultWireDialectByCapability: { 'text.generate': 'openai.responses' },
    selectableDialects: [],
  },
];

test('connection checks receive the network budget while connector records stay bounded locally', async () => {
  const calls: ElectronInvokeCall[] = [];
  const restore = installElectronRuntime(calls);
  clearRuntimeConnectorSdkCaches();
  try {
    // This fixture returns no check receipt. Rejection is expected; the test
    // protects the deadline carried by the real SDK/IPC request, not success.
    await assert.rejects(connectorSdk.sdkTestConnector('conn-openai'));
    await sdkListConnectors();
    const check = calls.find(call => call.payload.methodId === '/nimi.runtime.v1.RuntimeConnectorService/TestConnector');
    const list = calls.find(call => call.payload.methodId === '/nimi.runtime.v1.RuntimeConnectorService/ListConnectors');
    assert.equal(check?.payload.timeoutMs, 35_000);
    assert.equal(list?.payload.timeoutMs, 5_000);
  } finally {
    clearRuntimeConnectorSdkCaches();
    restore();
  }
});

test('sdkConnectorToApiConnector maps SDK connector shape to ApiConnector', () => {
  const sdkConnector = {
    connectorId: 'conn-123',
    provider: 'openrouter',
    endpoint: 'https://openrouter.ai/api/v1',
    label: 'My OpenRouter',
    hasCredential: true,
    ownerType: 0,
    kind: 2,
    status: 1,
  };

  const result = sdkConnectorToApiConnector(sdkConnector, PROVIDER_CATALOG);

  assert.equal(result.id, 'conn-123');
  assert.equal(result.label, 'My OpenRouter');
  assert.equal(result.vendor, 'openrouter');
  assert.equal(result.provider, 'openrouter');
  assert.equal(result.authMode, 'api_key');
  assert.equal(result.endpoint, 'https://openrouter.ai/api/v1');
  assert.equal(result.scope, 'user');
  assert.equal(result.hasCredential, true);
  assert.equal(result.isSystemOwned, false);
  assert.equal(result.status, 'idle');
  assert.equal(result.models.length, 0, 'connector models must come from runtime SDK discovery');
});

test('sdkConnectorToApiConnector marks system-owned connectors', () => {
  const sdkConnector = {
    connectorId: 'conn-sys-1',
    provider: 'gemini',
    endpoint: 'https://generativelanguage.googleapis.com/v1beta/openai',
    label: 'Gemini System',
    hasCredential: true,
    ownerType: 1,
    ownerId: 'system',
    kind: 2,
    status: 1,
  };

  const result = sdkConnectorToApiConnector(sdkConnector, PROVIDER_CATALOG);
  assert.equal(result.isSystemOwned, true);
  assert.equal(result.scope, 'runtime-system');
  assert.equal(result.vendor, 'gemini');
});

test('sdkConnectorToApiConnector marks machine-global connectors separately from runtime-managed ones', () => {
  const sdkConnector = {
    connectorId: 'conn-machine-1',
    provider: 'openrouter',
    endpoint: 'https://openrouter.ai/api/v1',
    label: 'Machine OpenRouter',
    hasCredential: true,
    ownerType: 1,
    ownerId: 'machine',
    kind: 2,
    status: 1,
  };

  const result = sdkConnectorToApiConnector(sdkConnector, PROVIDER_CATALOG);
  assert.equal(result.isSystemOwned, true);
  assert.equal(result.scope, 'machine-global');
});

test('sdkConnectorToApiConnector uses provided models over catalog defaults', () => {
  const sdkConnector = {
    connectorId: 'conn-456',
    provider: 'deepseek',
    endpoint: 'https://api.deepseek.com/v1',
    label: 'DeepSeek',
    hasCredential: false,
    ownerType: 0,
    kind: 2,
    status: 0,
  };

  const customModels = ['deepseek-chat', 'deepseek-coder'];
  const result = sdkConnectorToApiConnector(sdkConnector, PROVIDER_CATALOG, customModels);

  assert.deepEqual(result.models, ['deepseek-chat', 'deepseek-coder']);
});

test('sdkConnectorToApiConnector keeps model list empty when runtime has no models', () => {
  const sdkConnector = {
    connectorId: 'conn-789',
    provider: 'gemini',
    endpoint: 'https://generativelanguage.googleapis.com/v1beta/openai',
    label: 'Gemini',
    hasCredential: false,
    ownerType: 0,
    kind: 2,
    status: 0,
  };

  const result = sdkConnectorToApiConnector(sdkConnector, PROVIDER_CATALOG, []);
  assert.deepEqual(result.models, []);
});

test('sdkConnectorToApiConnector uses default endpoint from catalog when connector endpoint is empty', () => {
  const sdkConnector = {
    connectorId: 'conn-no-ep',
    provider: 'openrouter',
    endpoint: '',
    label: 'No Endpoint',
    hasCredential: false,
    ownerType: 0,
    kind: 2,
    status: 0,
  };

  const result = sdkConnectorToApiConnector(sdkConnector, PROVIDER_CATALOG);
  assert.ok(result.endpoint.length > 0, 'should have a fallback endpoint');
});

test('providerToVendor normalizes runtime provider ids without rebuilding provider truth', () => {
  assert.equal(providerToVendor('deepseek'), 'deepseek');
  assert.equal(providerToVendor('dashscope'), 'dashscope');
  assert.equal(providerToVendor('volcengine_openspeech'), 'volcengine_openspeech');
  assert.equal(providerToVendor('gemini'), 'gemini');
  assert.equal(providerToVendor('openai'), 'openai');
  assert.equal(providerToVendor('openai_chatgpt_plan'), 'openai_chatgpt_plan');
  assert.equal(providerToVendor('openai_compatible'), 'openai_compatible');
  assert.equal(providerToVendor('anthropic'), 'anthropic');
  assert.equal(providerToVendor('openrouter'), 'openrouter');
  assert.equal(providerToVendor('unknown-provider'), 'unknown-provider');
  assert.equal(providerToVendor(''), 'custom');
});

test('vendorToProvider normalizes UI provider ids without alias mapping', () => {
  assert.equal(vendorToProvider('dashscope'), 'dashscope');
  assert.equal(vendorToProvider('volcengine'), 'volcengine');
  assert.equal(vendorToProvider('gemini'), 'gemini');
  assert.equal(vendorToProvider('deepseek'), 'deepseek');
  assert.equal(vendorToProvider('openai'), 'openai');
  assert.equal(vendorToProvider('openai_chatgpt_plan'), 'openai_chatgpt_plan');
  assert.equal(vendorToProvider('openai_compatible'), 'openai_compatible');
  assert.equal(vendorToProvider('anthropic'), 'anthropic');
  assert.equal(vendorToProvider('openrouter'), 'openrouter');
  assert.equal(vendorToProvider('custom'), 'custom');
});

test('providerToVendor and vendorToProvider are pass-through for runtime provider ids', () => {
  const pairs: Array<[string, string]> = [
    ['deepseek', 'deepseek'],
    ['dashscope', 'dashscope'],
    ['volcengine_openspeech', 'volcengine_openspeech'],
    ['gemini', 'gemini'],
    ['openai', 'openai'],
    ['openai_chatgpt_plan', 'openai_chatgpt_plan'],
    ['openai_compatible', 'openai_compatible'],
    ['anthropic', 'anthropic'],
    ['openrouter', 'openrouter'],
  ];

  for (const [provider, vendor] of pairs) {
    assert.equal(providerToVendor(provider), vendor, `providerToVendor(${provider}) should be ${vendor}`);
    assert.equal(vendorToProvider(vendor as Parameters<typeof vendorToProvider>[0]), provider, `vendorToProvider(${vendor}) should be ${provider}`);
  }
});

test('providerToVendor is case-insensitive', () => {
  assert.equal(providerToVendor('DEEPSEEK'), 'deepseek');
  assert.equal(providerToVendor('Gemini'), 'gemini');
  assert.equal(providerToVendor('OpenAI'), 'openai');
  assert.equal(providerToVendor('OPENAI_CHATGPT_PLAN'), 'openai_chatgpt_plan');
  assert.equal(providerToVendor('OpenAI_Compatible'), 'openai_compatible');
});

test('listConnectorAuthOptionsForProvider exposes admitted oauth-managed options without rebuilding truth', () => {
  assert.deepEqual(
    listConnectorAuthOptionsForProvider('openai_chatgpt_plan', PROVIDER_CATALOG).map((item) => item.value),
    ['oauth:openai_chatgpt_plan'],
  );
  assert.deepEqual(
    listConnectorAuthOptionsForProvider('anthropic', PROVIDER_CATALOG).map((item) => item.value),
    ['api_key', 'oauth:anthropic'],
  );
  assert.deepEqual(
    listConnectorAuthOptionsForProvider('openai_compatible', PROVIDER_CATALOG).map((item) => item.value),
    ['api_key', 'oauth:qwen_oauth'],
  );
});

test('sdkCreateConnector leaves Runtime app-session identity to the Electron host', async () => {
  clearRuntimeConnectorSdkCaches();
  const calls: ElectronInvokeCall[] = [];
  const restoreElectron = installElectronRuntime(calls);
  try {
    await sdkCreateConnector({
      provider: 'openai',
      endpoint: 'https://api.openai.com/v1',
      label: 'Connector A',
      credentialValue: 'sk-a',
    });

    await sdkCreateConnector({
      provider: 'openai',
      endpoint: 'https://api.openai.com/v1',
      label: 'Connector B',
      credentialValue: 'sk-b',
    });

    const unaryCalls = calls.filter((call) => (
      call.command === 'nimi.shell.runtime.unary'
      && call.payload.methodId === '/nimi.runtime.v1.RuntimeConnectorService/CreateConnector'
    ));
    assert.equal(unaryCalls.length, 2);
    const firstCall = unaryCalls[0];
    const secondCall = unaryCalls[1];
    assert.equal(firstCall?.payload.authorization, undefined);
    assert.equal(secondCall?.payload.authorization, undefined);
    assert.equal(firstCall?.payload.appSession, undefined);
    assert.equal(secondCall?.payload.appSession, undefined);
  } finally {
    restoreElectron();
  }
});

test('sdkListConnectors discovers connectors via single-path vNext Runtime calls (no anonymous-fallback retry)', async () => {
  clearRuntimeConnectorSdkCaches();
  const calls: ElectronInvokeCall[] = [];
  const restoreElectron = installElectronRuntime(calls);
  try {
    const target = globalThis as MutableGlobalElectron;
    const invoke = target.__NIMI_ELECTRON_TEST__?.invoke;
    assert.ok(invoke, 'expected test Electron invoke');
    target.__NIMI_ELECTRON_TEST__ = {
      ...target.__NIMI_ELECTRON_TEST__,
      invoke: async (command: string, payload?: unknown) => {
        const unwrapped = unwrapPayload(payload);
        calls.push({ command, payload: unwrapped });
        const methodId = String(unwrapped.methodId || '');
        if (
          command === 'nimi.shell.runtime.unary'
          && methodId === '/nimi.runtime.v1.RuntimeConnectorService/ListProviderCatalog'
        ) {
          return unaryResponseBytes(ListProviderCatalogResponse.toBinary(ListProviderCatalogResponse.create({
            providers: PROVIDER_CATALOG,
          })));
        }
        if (
          command === 'nimi.shell.runtime.unary'
          && methodId === '/nimi.runtime.v1.RuntimeConnectorService/ListConnectors'
        ) {
          return unaryResponseBytes(ListConnectorsResponse.toBinary(ListConnectorsResponse.create({
            connectors: [{
              connectorId: 'conn-1',
              provider: 'openrouter',
              endpoint: 'https://openrouter.ai/api/v1',
              label: 'OpenRouter',
              hasCredential: true,
              ownerType: 0,
              ownerId: '',
              kind: ConnectorKind.REMOTE_MANAGED,
              status: 1,
              authKind: 1,
              providerAuthProfile: '',
            }],
          })));
        }
        return { responseBytesBase64: '' };
      },
    };
    if (target.window?.__NIMI_ELECTRON_TEST__) {
      target.window.__NIMI_ELECTRON_TEST__.invoke = target.__NIMI_ELECTRON_TEST__.invoke;
    }

    await sdkListConnectors();

    const listConnectorCalls = calls.filter((call) => (
      call.command === 'nimi.shell.runtime.unary'
      && call.payload.methodId === '/nimi.runtime.v1.RuntimeConnectorService/ListConnectors'
    ));
    const catalogCalls = calls.filter((call) => (
      call.command === 'nimi.shell.runtime.unary'
      && call.payload.methodId === '/nimi.runtime.v1.RuntimeConnectorService/ListProviderCatalog'
    ));
    // Single-path: each method is invoked exactly once. No retry.
    assert.equal(catalogCalls.length, 1, 'ListProviderCatalog must be called exactly once (no fallback retry)');
    assert.equal(catalogCalls[0]?.payload.authorization, undefined);
    assert.equal(catalogCalls[0]?.payload.appSession, undefined);
    assert.equal(listConnectorCalls.length, 1, 'ListConnectors must be called exactly once');
    assert.equal(listConnectorCalls[0]?.payload.authorization, undefined);
    assert.equal(listConnectorCalls[0]?.payload.appSession, undefined);
  } finally {
    restoreElectron();
  }
});

test('sdkListConnectors coalesces concurrent inventory reads and reuses a short-lived cache', async () => {
  clearRuntimeConnectorSdkCaches();
  const calls: ElectronInvokeCall[] = [];
  const restoreElectron = installElectronRuntime(calls);
  try {
    const target = globalThis as MutableGlobalElectron;
    target.__NIMI_ELECTRON_TEST__ = {
      ...target.__NIMI_ELECTRON_TEST__,
      invoke: async (command: string, payload?: unknown) => {
        const unwrapped = unwrapPayload(payload);
        calls.push({ command, payload: unwrapped });
        const methodId = String(unwrapped.methodId || '');
        if (
          command === 'nimi.shell.runtime.unary'
          && methodId === '/nimi.runtime.v1.RuntimeConnectorService/ListProviderCatalog'
        ) {
          return unaryResponseBytes(ListProviderCatalogResponse.toBinary(ListProviderCatalogResponse.create({
            providers: PROVIDER_CATALOG,
          })));
        }
        if (
          command === 'nimi.shell.runtime.unary'
          && methodId === '/nimi.runtime.v1.RuntimeConnectorService/ListConnectors'
        ) {
          return unaryResponseBytes(ListConnectorsResponse.toBinary(ListConnectorsResponse.create({
            connectors: [{
              connectorId: 'conn-1',
              provider: 'openrouter',
              endpoint: 'https://openrouter.ai/api/v1',
              label: 'OpenRouter',
              hasCredential: true,
              ownerType: 0,
              ownerId: '',
              kind: ConnectorKind.REMOTE_MANAGED,
              status: 1,
              authKind: 1,
              providerAuthProfile: '',
            }],
          })));
        }
        return { responseBytesBase64: '' };
      },
    };
    if (target.window?.__NIMI_ELECTRON_TEST__) {
      target.window.__NIMI_ELECTRON_TEST__.invoke = target.__NIMI_ELECTRON_TEST__.invoke;
    }

    const [first, second, third] = await Promise.all([
      sdkListConnectors(),
      sdkListConnectors(),
      sdkListConnectors(),
    ]);
    assert.deepEqual(
      [first[0]?.id, second[0]?.id, third[0]?.id],
      ['conn-1', 'conn-1', 'conn-1'],
    );

    const firstModels = first[0]?.models as string[] | undefined;
    firstModels?.push('mutated-by-test');
    const cached = await sdkListConnectors();
    assert.deepEqual(cached[0]?.models, [], 'cached connector values must be returned as clones');

    const listConnectorCalls = calls.filter((call) => (
      call.command === 'nimi.shell.runtime.unary'
      && call.payload.methodId === '/nimi.runtime.v1.RuntimeConnectorService/ListConnectors'
    ));
    const catalogCalls = calls.filter((call) => (
      call.command === 'nimi.shell.runtime.unary'
      && call.payload.methodId === '/nimi.runtime.v1.RuntimeConnectorService/ListProviderCatalog'
    ));
    assert.equal(listConnectorCalls.length, 1, 'concurrent connector reads must share one runtime call');
    assert.equal(catalogCalls.length, 1, 'connector reads must also share the provider catalog call');
  } finally {
    restoreElectron();
  }
});

test('sdkListConnectorModelDescriptors coalesces concurrent model inventory reads', async () => {
  clearRuntimeConnectorSdkCaches();
  const calls: ElectronInvokeCall[] = [];
  const restoreElectron = installElectronRuntime(calls);
  try {
    const target = globalThis as MutableGlobalElectron;
    target.__NIMI_ELECTRON_TEST__ = {
      ...target.__NIMI_ELECTRON_TEST__,
      invoke: async (command: string, payload?: unknown) => {
        const unwrapped = unwrapPayload(payload);
        calls.push({ command, payload: unwrapped });
        const methodId = String(unwrapped.methodId || '');
        if (
          command === 'nimi.shell.runtime.unary'
          && methodId === '/nimi.runtime.v1.RuntimeConnectorService/ListConnectorModels'
        ) {
          return unaryResponseBytes(ListConnectorModelsResponse.toBinary(ListConnectorModelsResponse.create({
            models: [{
              modelLabel: 'OpenRouter Auto',
              provider: 'openrouter',
              providerModelId: 'openrouter/auto',
              available: true,
              capabilities: ['text', 'tools'],
              defaultWireDialectByCapability: { 'text.generate': 'openai.chat_completions' },
              selectableDialects: [],
            }],
          })));
        }
        return { responseBytesBase64: '' };
      },
    };
    if (target.window?.__NIMI_ELECTRON_TEST__) {
      target.window.__NIMI_ELECTRON_TEST__.invoke = target.__NIMI_ELECTRON_TEST__.invoke;
    }

    const [first, second] = await Promise.all([
      sdkListConnectorModelDescriptors(' conn-1 '),
      sdkListConnectorModelDescriptors('conn-1'),
    ]);
    assert.deepEqual(first, [{
      modelLabel: 'OpenRouter Auto',
      provider: 'openrouter',
      providerModelId: 'openrouter/auto',
      capabilities: ['text', 'tools'],
      defaultWireDialectByCapability: { 'text.generate': 'openai.chat_completions' },
      selectableDialects: [],
    }]);
    assert.deepEqual(second, first);

    const firstCapabilities = first[0]?.capabilities as string[] | undefined;
    firstCapabilities?.push('mutated-by-test');
    const cached = await sdkListConnectorModelDescriptors('conn-1');
    assert.deepEqual(cached, [{
      modelLabel: 'OpenRouter Auto',
      provider: 'openrouter',
      providerModelId: 'openrouter/auto',
      capabilities: ['text', 'tools'],
      defaultWireDialectByCapability: { 'text.generate': 'openai.chat_completions' },
      selectableDialects: [],
    }]);

    const modelCallsBeforeRefresh = calls.filter((call) => (
      call.command === 'nimi.shell.runtime.unary'
      && call.payload.methodId === '/nimi.runtime.v1.RuntimeConnectorService/ListConnectorModels'
    ));
    assert.equal(modelCallsBeforeRefresh.length, 1, 'concurrent model reads must share one runtime call');
    assert.equal(modelCallsBeforeRefresh[0]?.payload.timeoutMs, 35_000, 'account model inventory needs its outbound network budget');

    await sdkListConnectorModelDescriptors('conn-1', true);
    const modelCallsAfterRefresh = calls.filter((call) => (
      call.command === 'nimi.shell.runtime.unary'
      && call.payload.methodId === '/nimi.runtime.v1.RuntimeConnectorService/ListConnectorModels'
    ));
    assert.equal(modelCallsAfterRefresh.length, 2, 'force refresh must still reach runtime');
    assert.equal(modelCallsAfterRefresh[1]?.payload.timeoutMs, 35_000);
  } finally {
    restoreElectron();
  }
});

test('sdkListConnectors propagates AUTH_TOKEN_INVALID without refresh or anonymous fallback', async () => {
  clearRuntimeConnectorSdkCaches();
  const calls: ElectronInvokeCall[] = [];
  const restoreElectron = installElectronRuntime(calls);
  try {
    const target = globalThis as MutableGlobalElectron;
    target.__NIMI_ELECTRON_TEST__ = {
      ...target.__NIMI_ELECTRON_TEST__,
      invoke: async (command: string, payload?: unknown) => {
        const unwrapped = unwrapPayload(payload);
        calls.push({ command, payload: unwrapped });
        const methodId = String(unwrapped.methodId || '');
        if (
          command === 'nimi.shell.runtime.unary'
          && methodId === '/nimi.runtime.v1.RuntimeConnectorService/ListProviderCatalog'
        ) {
          return unaryResponseBytes(ListProviderCatalogResponse.toBinary(ListProviderCatalogResponse.create({
            providers: PROVIDER_CATALOG,
          })));
        }
        if (
          command === 'nimi.shell.runtime.unary'
          && methodId === '/nimi.runtime.v1.RuntimeConnectorService/ListConnectors'
        ) {
          throw {
            reasonCode: ReasonCode.AUTH_TOKEN_INVALID,
            message: 'token rejected by runtime authn (simulated)',
          };
        }
        if (
          command === 'nimi.shell.runtime.unary'
          && methodId === '/nimi.runtime.v1.RuntimeConnectorService/ListConnectors'
        ) {
          return unaryResponseBytes(ListConnectorsResponse.toBinary(ListConnectorsResponse.create({
            connectors: [],
          })));
        }
        return { responseBytesBase64: '' };
      },
    };
    if (target.window?.__NIMI_ELECTRON_TEST__) {
      target.window.__NIMI_ELECTRON_TEST__.invoke = target.__NIMI_ELECTRON_TEST__.invoke;
    }

    await assert.rejects(
      () => sdkListConnectors(),
      (error: unknown) => {
        assert.equal((error as { reasonCode?: unknown }).reasonCode, ReasonCode.AUTH_TOKEN_INVALID);
        return true;
      },
    );

    const listConnectorCalls = calls.filter((call) => (
      call.command === 'nimi.shell.runtime.unary'
      && call.payload.methodId === '/nimi.runtime.v1.RuntimeConnectorService/ListConnectors'
    ));
    assert.equal(listConnectorCalls.length, 1, 'ListConnectors must not retry through a legacy auth refresh path');
    assert.equal(listConnectorCalls[0]?.payload.authorization, undefined);
    assert.equal(listConnectorCalls[0]?.payload.appSession, undefined);

    const refreshCalls = calls.filter((call) => (
      call.command === 'nimi.shell.runtime.unary'
      && call.payload.methodId === '/nimi.runtime.v1.RuntimeAccountService/RefreshAccountSession'
    ));
    assert.equal(refreshCalls.length, 0, 'AUTH_TOKEN_INVALID must not trigger legacy account-token refresh');
  } finally {
    restoreElectron();
  }
});

test('renderer connector service rejects managed OAuth credential custody', async () => {
  clearRuntimeConnectorSdkCaches();
  const calls: ElectronInvokeCall[] = [];
  const restoreElectron = installElectronRuntime(calls);
  try {
    await assert.rejects(
      () => sdkCreateConnector({
        provider: 'openai_chatgpt_plan',
        endpoint: 'https://api.openai.com/v1',
        label: 'ChatGPT plan',
        credentialValue: 'stale-access-token',
        credentialJson: '{"access_token":"must-not-cross"}',
        authMode: 'oauth_managed',
        providerAuthProfile: 'openai_chatgpt_plan',
      } as never),
      /requires the Desktop native host/,
    );
    assert.equal(calls.length, 0);
  } finally {
    restoreElectron();
  }
});

test('desktop renderer connector admin rejects managed credential carriers before Runtime', async () => {
  clearRuntimeConnectorSdkCaches();
  const calls: ElectronInvokeCall[] = [];
  const restoreElectron = installElectronRuntime(calls);
  try {
    const connectorAdmin = getDesktopConnectorAdminClient();
    await assert.rejects(
      () => connectorAdmin.createConnector({
        provider: 'openai_chatgpt_plan',
        endpoint: 'https://api.openai.com/v1',
        label: 'ChatGPT plan',
        authKind: ConnectorAuthKind.OAUTH_MANAGED,
        providerAuthProfile: 'openai_chatgpt_plan',
        credentialJson: '{"access_token":"must-not-cross"}',
      } as never),
      /requires the Desktop native host/,
    );
    await assert.rejects(
      () => connectorAdmin.updateConnector({
        connectorId: 'connector-chatgpt-plan',
        authKind: ConnectorAuthKind.OAUTH_MANAGED,
        providerAuthProfile: 'openai_chatgpt_plan',
        credentialJson: '{"access_token":"must-not-cross"}',
      } as never),
      /requires the Desktop native host/,
    );
    assert.equal(calls.length, 0);
  } finally {
    restoreElectron();
  }
});

test('desktop renderer account product projection does not expose raw connector mutation', () => {
  const calls: ElectronInvokeCall[] = [];
  const restoreElectron = installElectronRuntime(calls);
  try {
    assert.equal(Object.hasOwn(getDesktopAccountProductClient(), 'connectors'), false);
    assert.equal(Object.hasOwn(getDesktopAccountProductClient().agents, 'resolveDesktopAgentReference'), false);
    assert.equal(calls.length, 0);
  } finally {
    restoreElectron();
  }
});
