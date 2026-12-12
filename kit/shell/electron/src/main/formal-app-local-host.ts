import { createNimiAppCharacterDiscoveryRuntimeClient } from '@nimiplatform/kit/core/sdk-contract';
import { createNimiLocalAppAgentWorkRuntimeClient, createNimiLocalAppIntegrationRuntimeShell } from '@nimiplatform/kit/core/sdk-contract';
import { nimiLocalAppTextDecideSpecFromShell, validateNimiLocalAppArtifactUploadShellInput } from '@nimiplatform/kit/core/sdk-contract';
import { exactNimiLocalAppBytes, isNimiLocalAppByteView } from '@nimiplatform/kit/core/sdk-contract';
import {
  readNimiExecutionDiagnostic,
  toRuntimeCloudModelTarget,
  createNimiAgentRealtimeRuntimeClient,
  createNimiAiRealtimeRuntimeClient,
  createNimiVisualSessionRuntimeShell,
  createNimiLocalAppAIConsumptionRuntimeClient,
  createNimiLocalAppAgentConfigureRuntimeShell,
  createNimiLocalAppAgentReferencesRuntimeClient,
  createNimiLocalAppAgentIntroductionRuntimeClient,
  createNimiLocalAppConversationRuntimeClient,
  createNimiLocalAppEmbodimentRuntimeClient,
  createNimiLocalAppActivityRuntimeShell,
  createNimiLocalAppVoiceAssetsRuntimeClient,
  createNimiRealmChatRuntimeClient,
  createNimiRealmRealtimeRuntimeClient,
  createNimiLocalAppAIConfigRuntimeClient,
  AccountReasonCode,
  AiVideoPixelFormat,
  AppActivityOpenLaunchSourceClass,
  FinishReason,
  LocalAppSessionState,
  RoutePolicyConstraint,
  RuntimeReasonCode as ReasonCode,
  getRuntimeWireCodec,
  validateAppAIConfigSelection,
  validateRoutePolicyConstraint,
  type LocalAppAssetRecord,
  type OpenLocalAppSessionResponse,
  type ReadLocalAppAssetResponse,
  type WriteLocalAppAssetRequest,
  type WriteLocalAppAssetResponse,
} from '@nimiplatform/kit/core/sdk-contract';
import {
  createNimiHostRuntimeTypedClient,
  getHostRuntimeWireCodec,
} from '@nimiplatform/sdk/runtime/host';
import type { ResolveDesktopAgentReferenceResponse } from '@nimiplatform/sdk/runtime/host';
import type {
  HabitatSpecV1,
  NimiUtopiaEventMutation,
  NimiUtopiaSettingsUpdate,
} from '@nimiplatform/kit/core/sdk-contract';
import {
  NimiElectronDesktopControlHostError,
  createNimiElectronDesktopControlHost,
  type NimiElectronDesktopControlHost,
  type NimiElectronDesktopControlStream,
} from './desktop-control-host.js';
import {
  NimiElectronLocalAppHostError,
  type NimiElectronAppActivityLaunch,
  type NimiElectronLocalAppHost,
  type NimiElectronLocalAppRecord,
} from './local-app-host.js';
import type { NimiElectronAppActivityOpenLaunchTarget, RuntimeGrpcBridgeStream } from './types.js';
import { takeElectronLocalAppCommandClosers } from './local-app-commands.js';

type FormalAppProfile = 'desktop' | 'avatar' | 'zhiyu';

// @nimi-authority: rule.nimi.platform.product-lifecycle.p-pkgrel-009
/** Installed Home main only; the native carrier verifies the actual Home process.
 * App declarations and sessions remain Runtime-owned. */
export function createNimiElectronBundledAppLocalHostOwner(input: {
  readonly appId: 'nimi.avatar' | 'nimi.zhiyu';
  readonly revealInOs?: (path: string) => Promise<void> | void;
}): Pick<NimiElectronFormalAppLocalHostOwner, 'host' | 'shutdown'> {
  const owner = createNimiElectronFormalAppLocalHostOwner({
    ...input,
    profile: input.appId === 'nimi.avatar' ? 'avatar' : 'zhiyu',
    control: createNimiElectronDesktopControlHost(),
  });
  return { host: owner.host, shutdown: owner.shutdown };
}
type RuntimeCallOptions = Readonly<{ signal?: AbortSignal; timeoutMs?: number }>;
type FormalOperationTracker = <T>(operation: () => Promise<T>) => Promise<T>;
type FormalStreamTracker = (stream: NimiElectronDesktopControlStream) => void;
type PullStream = Readonly<{
  iterator: AsyncIterator<unknown>;
  cancel: () => Promise<void>;
  project: (value: unknown) => NimiElectronLocalAppRecord[string];
}>;
type FormalAssetRead = Readonly<{
  iterator: AsyncIterator<ReadLocalAppAssetResponse>;
  cancel: () => void;
}>;
type FormalAssetWrite = Awaited<ReturnType<NimiElectronDesktopControlHost['openAssetWriter']>>;
const assetWriteCodec = () => getRuntimeWireCodec('/nimi.runtime.v1.RuntimeAppService/WriteLocalAppAsset');

const FORMAL_SESSION_RENEW_TIMEOUT_MS = 2_000;
// Reference resolution reads the owner's Agent inventory and display assets;
// it is an ordinary unary query, not a technical session renewal or cleanup.
const DESKTOP_AGENT_REFERENCE_TIMEOUT_MS = 30_000;
const FORMAL_SESSION_RENEW_INTERVAL_MS = 5 * 60 * 1_000;

export type NimiElectronFormalAppLocalHostOwner = Readonly<{
  host: NimiElectronLocalAppHost;
  /** Desktop-main-only owner lookup; never part of the ordinary App Host. */
  resolveDesktopAgentReference: (input: Readonly<{ localAgentRef: string }>) => Promise<ResolveDesktopAgentReferenceResponse>;
  /** Desktop-Host-private exact source resolution for one pending open request. */
  resolveAppActivityOpenLaunch: (openRequestId: string) => Promise<NimiElectronAppActivityOpenLaunchTarget>;
  createResourceScope: () => NimiElectronFormalAppLocalHostResourceScope;
  captureScope: () => AbortSignal;
  invalidateResources: () => Promise<void>;
  dispose: () => Promise<void>;
  /** Host-private critical shutdown barrier; disposal diagnostics are not success. */
  shutdown: (mode?: 'process-exit') => Promise<void>;
}>;

type FormalAppHostOperations = NimiElectronLocalAppHost & Pick<NimiElectronFormalAppLocalHostOwner, 'resolveDesktopAgentReference'>;

export type NimiElectronFormalAppLocalHostResourceScope = Readonly<{
  host: NimiElectronLocalAppHost;
  invalidateResources: () => Promise<void>;
  dispose: () => Promise<void>;
  shutdown: () => Promise<void>;
}>;

// Host-only composition: renderer code receives the same local-app standard
// commands as every ordinary App. The profile transport never becomes a
// renderer Runtime proxy or a second product client.
export function createNimiElectronFormalAppLocalHost(input: {
  readonly appId: 'nimi.desktop' | 'nimi.avatar' | 'nimi.zhiyu';
  readonly profile: FormalAppProfile;
  readonly control: NimiElectronDesktopControlHost;
  readonly revealInOs?: (path: string) => Promise<void> | void;
}): NimiElectronLocalAppHost {
  return createNimiElectronFormalAppLocalHostOwner(input).host;
}

export function createNimiElectronFormalAppLocalHostOwner(input: {
  readonly appId: 'nimi.desktop' | 'nimi.avatar' | 'nimi.zhiyu';
  readonly profile: FormalAppProfile;
  readonly control: NimiElectronDesktopControlHost;
  readonly revealInOs?: (path: string) => Promise<void> | void;
  readonly activityLaunch?: NimiElectronAppActivityLaunch;
  readonly onSessionInvalidated?: () => void;
}): NimiElectronFormalAppLocalHostOwner {
  const inFlightOperations = new Set<Promise<unknown>>();
  const streamClosures = new Set<Promise<void>>();
  const trackOperation: FormalOperationTracker = async (operation) => {
    const pending = operation();
    inFlightOperations.add(pending);
    try {
      return await pending;
    } finally {
      inFlightOperations.delete(pending);
    }
  };
  const trackStream: FormalStreamTracker = (stream) => {
    streamClosures.add(stream.closed);
    void stream.closed.then(
      () => { streamClosures.delete(stream.closed); },
      // An unconfirmed native cancellation remains a failed barrier. A later
      // readiness probe cannot discard it and rebind over the old Open.
      () => undefined,
    );
  };
  const runtime = createNimiHostRuntimeTypedClient(profileTransport(input.control, input.profile, maintainFormalSession, trackOperation, trackStream));
  const agents = createNimiLocalAppAgentReferencesRuntimeClient(runtime);
  const discovery = createNimiAppCharacterDiscoveryRuntimeClient(runtime);
  const introduction = createNimiLocalAppAgentIntroductionRuntimeClient(runtime);
  const conversation = createNimiLocalAppConversationRuntimeClient(runtime);
  const agentWork = createNimiLocalAppAgentWorkRuntimeClient(runtime);
  const integration = createNimiLocalAppIntegrationRuntimeShell(runtime);
  const embodiment = createNimiLocalAppEmbodimentRuntimeClient(runtime);
  const activity = createNimiLocalAppActivityRuntimeShell(
    runtime,
    (openRequestId) => (input.activityLaunch
      ? input.activityLaunch(openRequestId)
      : Promise.resolve({ status: 'unavailable', reason: 'host-unavailable' } as const)),
  );
  const agentRealtime = createNimiAgentRealtimeRuntimeClient(runtime);
  const aiRealtime = createNimiAiRealtimeRuntimeClient(runtime);
  const visual = createNimiVisualSessionRuntimeShell(runtime);
  const realmChat = createNimiRealmChatRuntimeClient(runtime);
  const realmRealtime = createNimiRealmRealtimeRuntimeClient(runtime);
  const configure = createNimiLocalAppAgentConfigureRuntimeShell(runtime);
  const voiceAssets = createNimiLocalAppVoiceAssetsRuntimeClient(runtime);
  const ai = createNimiLocalAppAIConsumptionRuntimeClient(runtime);
  const aiConfig = createNimiLocalAppAIConfigRuntimeClient({ appId: input.appId, runtime });
  const pullStreams = new Map<string, PullStream>();
  const agentSessionStreams = new Map<string, {
    readonly queue: Array<{ readonly done: true } | { readonly done: false; readonly chunk: Uint8Array } | { readonly error: unknown }>;
    readonly waiters: Array<(item: { readonly done: true } | { readonly done: false; readonly chunk: Uint8Array } | { readonly error: unknown }) => void>;
    readonly cancel: () => void;
    closed: boolean;
  }>();
  const assetReads = new Map<string, FormalAssetRead>();
  const assetWrites = new Map<string, FormalAssetWrite>();
  const artifactWrites = new Map<string, { writer: FormalAssetWrite; sequence: number }>();
  const voiceTranscriptions = new Map<string, AbortController>();
  let streamSequence = 0;
  let assetSequence = 0;
  let publicHost: NimiElectronLocalAppHost;
  const resourceScopes = new Set<NimiElectronFormalAppLocalHostResourceScope>();
  let invalidationInFlight: Promise<void> | undefined;
  let disposed = false;
  let sessionRenewalTimer: ReturnType<typeof setInterval> | undefined;
  function maintainFormalSession(): void {
    if (disposed || sessionRenewalTimer !== undefined) return;
    sessionRenewalTimer = setInterval(() => {
      void publicHost.renewTechnicalSession().catch((error: unknown) => {
        if (disposed) return;
        const reasonCode = error && typeof error === 'object' && 'reasonCode' in error
          ? String(error.reasonCode) : 'runtime-operation-failed';
        console.warn('[nimi-shell] formal App session renewal failed', { appId: input.appId, reasonCode });
      });
    }, FORMAL_SESSION_RENEW_INTERVAL_MS);
    sessionRenewalTimer.unref?.();
  }
  const openFormalSession = (): Promise<NimiElectronLocalAppRecord> =>
    runtime.openLocalAppSession({}).then(projectFormalSession);

  const openPullStream = (
    source: AsyncIterable<unknown> & { readonly cancel: () => Promise<void> },
    project: (value: unknown) => NimiElectronLocalAppRecord[string] = jsonProjection,
  ) => {
    const streamId = `formal-app-stream-${++streamSequence}`;
    pullStreams.set(streamId, { iterator: source[Symbol.asyncIterator](), cancel: source.cancel, project });
    return { streamId };
  };
  const nextPullStream = async (record: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> => {
    const streamId = requiredText(record.streamId);
    const stream = pullStreams.get(streamId);
    if (!stream) throw new NimiElectronLocalAppHostError('not-found', false);
    const next = await stream.iterator.next();
    if (next.done) {
      pullStreams.delete(streamId);
      return { completed: true };
    }
    return { completed: false, event: stream.project(next.value) };
  };
  const closePullStream = async (record: NimiElectronLocalAppRecord) => {
    const streamId = requiredText(record.streamId);
    const stream = pullStreams.get(streamId);
    await stream?.cancel();
    pullStreams.delete(streamId);
    return { closed: Boolean(stream) };
  };
  let scope = new AbortController();
  const invalidateFormalSessionResources = (): Promise<void> => {
    scope.abort();
    invalidationInFlight ??= (async () => {
      const scopeResults = await Promise.allSettled(
        [...resourceScopes].map(scope => disposed ? scope.shutdown() : scope.invalidateResources()),
      );

      // All exposed resource handles belong to one of the scopes above. Keep
      // this final owner cleanup for a concurrent close that had already left
      // its scope but had not yet removed the underlying Runtime resource.
      const streams = [...pullStreams.entries()];
      for (const [id, stream] of [...agentSessionStreams.entries()]) {
        stream.closed = true;
        agentSessionStreams.delete(id);
        stream.cancel();
        while (stream.waiters.length > 0) {
          stream.waiters.shift()?.({ done: true });
        }
      }
      const reads = [...assetReads.values()];
      assetReads.clear();
      await Promise.all([...assetWrites.values()].map(writer => writer.abort()));
      await Promise.all([...artifactWrites.values()].map(({ writer }) => writer.abort()));
      artifactWrites.clear();
      assetWrites.clear();
      for (const read of reads) read.cancel();
      const streamResults = await Promise.allSettled(streams.map(async ([id, stream]) => {
        await stream.cancel();
        pullStreams.delete(id);
      }));
      requireFormalCleanup([...scopeResults, ...streamResults], 'formal-app-critical-cleanup-failed');
    })().finally(() => {
      invalidationInFlight = undefined;
    });
    return invalidationInFlight;
  };
  // @nimi-authority: rule.nimi.runtime.protected-session.r016
  const renewFormalSession = async (): Promise<NimiElectronLocalAppRecord> => {
    return runBoundedFormalHostOperation(async (signal) => {
      return projectFormalSession(await runtime.renewLocalAppSession({}, {
        signal,
      }));
    });
  };
  const waitForFormalCarrierSettlement = async (): Promise<void> => {
    while (inFlightOperations.size > 0 || streamClosures.size > 0) {
      await Promise.all([
        Promise.allSettled([...inFlightOperations]),
        ...streamClosures,
      ]);
    }
  };
  // @nimi-authority: rule.nimi.runtime.protected-session.r017
  const rebindFormalSession = async (): Promise<void> => {
    // Resource invalidation already stopped new business calls. Await actual
    // carrier settlement too: an SDK caller deadline may settle its public
    // promise while a native unary is still queued on the old connection.
    await waitForFormalCarrierSettlement();
    await runBoundedFormalHostOperation(async (signal) => {
      try {
        await formalCall(async () => projectFormalSession(await runtime.rebindLocalAppSession({}, { signal })));
      } catch (error) {
        if (!(error instanceof NimiElectronLocalAppHostError) || error.reasonCode !== 'revoked') throw error;
        // A replacement verified carrier has no previous App binding to
        // Rebind. Revoked is not proof of bootstrap: ask Runtime's existing
        // Open admission, which still rejects a revoked or unauthorized Host.
        // Old resources and native calls have already been fenced and drained.
        projectFormalSession(await runtime.openLocalAppSession({}, { signal }));
      }
    });
  };

  const implemented: NimiElectronLocalAppHost = {
    async sessionStatus() {
      return openFormalSession();
    },
    async renewTechnicalSession() {
      return renewFormalSession();
    },
    aiConfigGet: (query) => aiConfig.get(query as never) as unknown as Promise<NimiElectronLocalAppRecord>,
    aiConfigOverwrite: (record) => aiConfig.overwrite(formalAIConfigOverwriteInput(record) as never) as unknown as Promise<NimiElectronLocalAppRecord>,
    aiConfigLocalOptions: (record) => aiConfig.listOptions(record as never) as unknown as Promise<NimiElectronLocalAppRecord>,
    aiConfigSeedFromAccountDefault: (record) => aiConfig.seedFromAccountDefault(record as never) as unknown as Promise<NimiElectronLocalAppRecord>,
    aiConfigDeleteSlot: (record) => aiConfig.deleteSlot(record as never) as unknown as Promise<NimiElectronLocalAppRecord>,
    textTurnSubscribe: async (record) => openPullStream(await ai.text.streamTurn(record as never)),
    textTurnStreamNext: nextPullStream,
    textTurnStreamClose: closePullStream,
    // @nimi-authority: rule.nimi.sdks.feature-clients.scenario-execute-call-control
    scenarioExecute: (record, options) => {
      const spec = record.spec;
      const timeoutMs = record.timeoutMs;
      const selection = record.selection;
      const routePolicy = record.routePolicy;
      if (Object.keys(record).some((key) => key !== 'spec' && key !== 'timeoutMs' && key !== 'selection' && key !== 'routePolicy')) {
        throw new NimiElectronLocalAppHostError('invalid-payload', false);
      }
      // The carrier text is canonical, so the public spec re-serializes to the same bytes.
      const publicSpec = spec && typeof spec === 'object' && !Array.isArray(spec)
        && (spec as { readonly type?: unknown }).type === 'text-decide'
        ? nimiLocalAppTextDecideSpecFromShell(spec)
        : spec;
      return ai.scenario.execute(publicSpec as never, {
        ...(options?.signal ? { signal: options.signal } : {}),
        ...(timeoutMs !== undefined ? { timeoutMs: timeoutMs as number } : {}),
        ...(selection !== undefined ? { selection: selection as never } : {}),
        ...(routePolicy !== undefined && routePolicy !== 'unspecified' ? { routePolicy: routePolicy as never } : {}),
      }).catch((error: unknown) => {
        throw formalScenarioExecuteError(error);
      }) as Promise<NimiElectronLocalAppRecord>;
    },
    scenarioJobSubmit: (record) => {
      if (Object.hasOwn(record, 'timeoutMs')) throw new NimiElectronLocalAppHostError('invalid-payload', false);
      return ai.scenarioJobs.submit(record.spec as never, {
        ...(record.clientSubmissionId !== undefined ? { clientSubmissionId: requiredText(record.clientSubmissionId) } : {}),
        ...(record.selection !== undefined ? { selection: record.selection as never } : {}),
        ...(record.routePolicy !== undefined && record.routePolicy !== 'unspecified' ? { routePolicy: record.routePolicy as never } : {}),
      }) as unknown as Promise<NimiElectronLocalAppRecord>;
    },
    scenarioJobGet: (record) => {
      if (record.clientSubmissionId !== undefined) {
        if (record.jobId !== undefined) throw new NimiElectronLocalAppHostError('invalid-payload', false);
        return ai.scenarioJobs.lookupSubmission(requiredText(record.clientSubmissionId)) as unknown as Promise<NimiElectronLocalAppRecord>;
      }
      return ai.scenarioJobs.get(requiredText(record.jobId)) as unknown as Promise<NimiElectronLocalAppRecord>;
    },
    scenarioJobSubscribe: async (record) => openPullStream(
      await ai.scenarioJobs.subscribe(requiredText(record.jobId)),
      mediaByteProjection,
    ),
    scenarioJobStreamNext: nextPullStream,
    scenarioJobStreamClose: closePullStream,
    scenarioJobCancel: (record) => ai.scenarioJobs.cancel(
      requiredText(record.jobId),
      typeof record.reason === 'string' ? record.reason : '',
    ) as unknown as Promise<NimiElectronLocalAppRecord>,
    artifactRead: async (record) => {
      const result = await ai.artifacts.read(requiredText(record.artifactId));
      return { ...result, bytes: exactNimiLocalAppBytes(result.bytes) };
    },
    async artifactUploadStream(record): Promise<NimiElectronLocalAppRecord> {
      const codec = getHostRuntimeWireCodec('/nimi.runtime.v1.RuntimeAiService/UploadLocalAppArtifactStream');
      if (record.action === 'open') {
        const streamId = `formal-artifact-write-${++assetSequence}`;
        const frame = { payload: { oneofKind: 'metadata', metadata: { mimeType: requiredText(record.mimeType) } } };
        const writer = await input.control.openAssetWriter(input.appId, codec.encodeRequest(frame), true);
        artifactWrites.set(streamId, { writer, sequence: 0 });
        return { streamId };
      }
      const streamId = requiredText(record.streamId);
      const state = artifactWrites.get(streamId);
      if (!state) throw new NimiElectronLocalAppHostError('not-found', false);
      if (record.action === 'chunk' && record.bodyChunk instanceof Uint8Array) {
        await state.writer.push(codec.encodeRequest({ payload: { oneofKind: 'chunk', chunk: { sequence: String(state.sequence++), bytes: record.bodyChunk } } }));
        return { accepted: true };
      }
      if (record.action === 'abort') {
        artifactWrites.delete(streamId);
        await state.writer.abort();
        return { closed: true };
      }
      if (record.action !== 'commit') throw new NimiElectronLocalAppHostError('invalid-payload', false);
      try {
        const result = codec.decodeResponse(await state.writer.commit()) as { artifactId: string; sizeBytes: string; mimeType: string };
        return { ...result, sizeBytes: Number(result.sizeBytes) };
      } finally {
        artifactWrites.delete(streamId);
      }
    },
    artifactUpload: (record) => {
      const prepared = validateNimiLocalAppArtifactUploadShellInput(record);
      return ai.artifacts.upload(prepared) as Promise<NimiElectronLocalAppRecord>;
    },
    voiceAssetsDelete: (record) => voiceAssets.delete(requiredText(record.voiceAssetId)) as Promise<NimiElectronLocalAppRecord>,
    voiceAssetsList: (record) => voiceAssets.list(record as never) as Promise<NimiElectronLocalAppRecord>,
    async storageReadJson(record) {
      const response = await runtime.readLocalAppStorageJson({ relativePath: requiredText(record.relativePath) });
      return storageDocument(response.jsonValue, response.sizeBytes);
    },
    async storageWriteJson(record) {
      const response = await runtime.writeLocalAppStorageJson({
        relativePath: requiredText(record.relativePath),
        jsonValue: new TextEncoder().encode(JSON.stringify(record.value)),
      });
      return storageDocument(response.jsonValue, response.sizeBytes);
    },
    async storageRemoveJson(record) {
      const response = await runtime.removeLocalAppStorageJson({ relativePath: requiredText(record.relativePath) });
      return { removed: response.removed };
    },
    async assetStat(record) {
      const response = await runtime.statLocalAppAsset({ relativePath: requiredText(record.relativePath) });
      return projectFormalAsset(requiredAsset(response.asset));
    },
    async assetList(record) {
      const response = await runtime.listLocalAppAssets({
        prefix: typeof record.prefix === 'string' ? record.prefix : '',
        cursor: typeof record.cursor === 'string' ? record.cursor : '',
        pageSize: Number(record.pageSize ?? 0),
      });
      return {
        assets: response.assets.map(projectFormalAsset),
        nextCursor: response.nextCursor,
      };
    },
    async assetWriteOpen(record) {
      const streamId = `formal-app-asset-write-${++assetSequence}`;
      const relativePath = requiredText(record.relativePath);
      const mediaType = typeof record.mediaType === 'string' ? record.mediaType : '';
      const frame: WriteLocalAppAssetRequest = { frame: typeof record.expectedSha256 === 'string'
        ? { oneofKind: 'replaceMetadata', replaceMetadata: { relativePath, mediaType, expectedSha256: record.expectedSha256 } }
        : { oneofKind: 'metadata', metadata: { relativePath, mediaType, overwrite: record.overwrite === true } } };
      const writer = await input.control.openAssetWriter(input.appId, assetWriteCodec().encodeRequest(frame));
      assetWrites.set(streamId, writer);
      return { streamId };
    },
    async assetWriteChunk(record) {
      const writer = assetWrites.get(requiredText(record.streamId));
      if (!writer || !(record.bodyChunk instanceof Uint8Array)) throw new NimiElectronLocalAppHostError('not-found', false);
      const frame: WriteLocalAppAssetRequest = { frame: { oneofKind: 'bodyChunk', bodyChunk: record.bodyChunk } };
      await writer.push(assetWriteCodec().encodeRequest(frame));
      return { accepted: true };
    },
    async assetWriteCommit(record) {
      const streamId = requiredText(record.streamId);
      const writer = assetWrites.get(streamId);
      if (!writer) throw new NimiElectronLocalAppHostError('not-found', false);
      try {
        const response = assetWriteCodec().decodeResponse(await writer.commit()) as WriteLocalAppAssetResponse;
        return projectFormalAsset(requiredAsset(response.asset));
      } finally {
        assetWrites.delete(streamId);
      }
    },
    async assetWriteAbort(record) {
      const streamId = requiredText(record.streamId);
      const writer = assetWrites.get(streamId);
      if (!writer) return { closed: false };
      await writer.abort();
      assetWrites.delete(streamId);
      return { closed: true };
    },
    async assetReadOpen(record) {
      const controller = new AbortController();
      const source = runtime.readLocalAppAsset({
        relativePath: requiredText(record.relativePath),
        ...(record.offset === undefined ? {} : { offset: String(record.offset) }),
        ...(record.length === undefined ? {} : { length: String(record.length) }),
      }, { signal: controller.signal });
      const iterator = source[Symbol.asyncIterator]();
      const first = await iterator.next();
      if (first.done || first.value.frame.oneofKind !== 'metadata') {
        controller.abort();
        throw new NimiElectronLocalAppHostError('contract-invalid', false);
      }
      const metadata = first.value.frame.metadata;
      const asset = projectFormalAsset(requiredAsset(metadata.asset));
      const range = metadata.range;
      if (!range) {
        controller.abort();
        throw new NimiElectronLocalAppHostError('contract-invalid', false);
      }
      const streamId = `formal-app-asset-read-${++assetSequence}`;
      assetReads.set(streamId, { iterator, cancel: () => controller.abort() });
      return {
        streamId,
        asset,
        range: {
          offset: safeFormalInteger(range.offset),
          length: safeFormalInteger(range.length),
          totalSize: safeFormalInteger(range.totalSize),
        },
      };
    },
    async assetReadNext(record) {
      const streamId = requiredText(record.streamId);
      const stream = assetReads.get(streamId);
      if (!stream) throw new NimiElectronLocalAppHostError('not-found', false);
      const next = await stream.iterator.next();
      if (next.done) {
        assetReads.delete(streamId);
        return { completed: true };
      }
      if (next.value.frame.oneofKind !== 'bodyChunk' || next.value.frame.bodyChunk.byteLength === 0) {
        assetReads.delete(streamId);
        stream.cancel();
        throw new NimiElectronLocalAppHostError('contract-invalid', false);
      }
      return { completed: false, bodyChunk: Uint8Array.from(next.value.frame.bodyChunk) };
    },
    async assetReadClose(record) {
      const streamId = requiredText(record.streamId);
      const stream = assetReads.get(streamId);
      assetReads.delete(streamId);
      stream?.cancel();
      return { closed: Boolean(stream) };
    },
    async assetRemove(record) {
      const response = await runtime.removeLocalAppAsset({ relativePath: requiredText(record.relativePath) });
      return { removed: response.removed };
    },
    async assetMove(record) {
      const response = await runtime.moveLocalAppAsset({
        fromRelativePath: requiredText(record.fromRelativePath),
        toRelativePath: requiredText(record.toRelativePath),
        overwrite: record.overwrite === true,
      });
      return projectFormalAsset(requiredAsset(response.asset));
    },
    async assetReveal(record) {
      if (!input.revealInOs) throw new NimiElectronLocalAppHostError('capability-unavailable', false);
      const response = await runtime.revealLocalAppAsset({ relativePath: requiredText(record.relativePath) });
      requiredAsset(response.asset);
      const absolutePath = requiredText(response.absolutePath);
      await input.revealInOs(absolutePath);
      return { revealed: true };
    },
    async assetAdopt(record) {
      const response = await runtime.adoptLocalAppArtifact({
        artifactId: requiredText(record.artifactId),
        relativePath: requiredText(record.relativePath),
        overwrite: record.overwrite === true,
      });
      return projectFormalAsset(requiredAsset(response.asset));
    },
    realmWorldCoreList: async (record) => {
      const query: Record<string, NimiElectronLocalAppRecord[string]> = {};
      if (record.take !== undefined) query.take = record.take;
      if (record.visibility !== undefined) query.visibility = record.visibility;
      const value = await invokeFormalRealm(runtime, 'WorldCoreController_listWorldCores', {
        path: {}, query,
      });
      if (!Array.isArray(value)) throw new NimiElectronLocalAppHostError('contract-invalid', false);
      return value as readonly NimiElectronLocalAppRecord[];
    },
    realmWorldCoreCreate: (record) => invokeFormalRealm(
      runtime,
      'WorldCoreController_createWorldCore',
      { path: {}, query: {}, body: record },
    ) as Promise<NimiElectronLocalAppRecord>,
    realmWorldCreationEligibilityGet: () => invokeFormalRealm(runtime, 'WorldCoreController_getWorldCreationEligibility', {path: {}, query: {}}) as Promise<NimiElectronLocalAppRecord>,
    realmWorldCoreGet: async (record) => {
      const value = await invokeFormalRealm(runtime, 'WorldCoreController_getWorldCore', { path: { worldId: requiredText(record.worldId) }, query: {} });
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new NimiElectronLocalAppHostError('contract-invalid', false);
      return value as NimiElectronLocalAppRecord;
    },
    realmWorldCoreReplace: async (record) => {
      const value = await invokeFormalRealm(runtime, 'WorldCoreController_replaceWorldCore', { path: { worldId: requiredText(record.worldId) }, query: {}, body: record.body });
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new NimiElectronLocalAppHostError('contract-invalid', false);
      return value as NimiElectronLocalAppRecord;
    },
    realmWorldCharacterList: async (record) => {
      const query: Record<string, NimiElectronLocalAppRecord[string]> = {};
      for (const field of ['visibility', 'afterId', 'take'] as const) { if (record[field] !== undefined) query[field] = record[field]; }
      const value = await invokeFormalRealm(runtime, 'WorldCoreController_listWorldCharacters', { path: { worldId: requiredText(record.worldId) }, query: query });
      if (!Array.isArray(value)) throw new NimiElectronLocalAppHostError('contract-invalid', false);
      return value as readonly NimiElectronLocalAppRecord[];
    },
    realmWorldCharacterGet: async (record) => {
      const value = await invokeFormalRealm(runtime, 'WorldCoreController_getWorldCharacter', { path: { characterId: requiredText(record.characterId) }, query: {} });
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new NimiElectronLocalAppHostError('contract-invalid', false);
      return value as NimiElectronLocalAppRecord;
    },
    realmWorldCharacterCreate: async (record) => {
      const value = await invokeFormalRealm(runtime, 'WorldCoreController_createWorldCharacter', { path: { worldId: requiredText(record.worldId) }, query: {}, body: record.body });
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new NimiElectronLocalAppHostError('contract-invalid', false);
      return value as NimiElectronLocalAppRecord;
    },
    realmWorldCharacterReplace: async (record) => {
      const value = await invokeFormalRealm(runtime, 'WorldCoreController_replaceWorldCharacter', { path: { characterId: requiredText(record.characterId) }, query: {}, body: record.body });
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new NimiElectronLocalAppHostError('contract-invalid', false);
      return value as NimiElectronLocalAppRecord;
    },
    realmWorldEntityList: async (record) => {
      const query: Record<string, NimiElectronLocalAppRecord[string]> = {};
      for (const field of ['kind', 'afterId', 'take'] as const) { if (record[field] !== undefined) query[field] = record[field]; }
      const value = await invokeFormalRealm(runtime, 'WorldCoreController_listWorldEntities', { path: { worldId: requiredText(record.worldId) }, query: query });
      if (!Array.isArray(value)) throw new NimiElectronLocalAppHostError('contract-invalid', false);
      return value as readonly NimiElectronLocalAppRecord[];
    },
    realmWorldEntityGet: async (record) => {
      const value = await invokeFormalRealm(runtime, 'WorldCoreController_getWorldEntity', { path: { entityId: requiredText(record.entityId) }, query: {} });
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new NimiElectronLocalAppHostError('contract-invalid', false);
      return value as NimiElectronLocalAppRecord;
    },
    realmWorldEntityCreate: async (record) => {
      const value = await invokeFormalRealm(runtime, 'WorldCoreController_createWorldEntity', { path: { worldId: requiredText(record.worldId) }, query: {}, body: record.body });
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new NimiElectronLocalAppHostError('contract-invalid', false);
      return value as NimiElectronLocalAppRecord;
    },
    realmWorldRelationshipList: async (record) => {
      const query: Record<string, NimiElectronLocalAppRecord[string]> = {};
      for (const field of ['entityId', 'sourceEntityId', 'targetEntityId', 'type', 'afterId', 'take'] as const) { if (record[field] !== undefined) query[field] = record[field]; }
      const value = await invokeFormalRealm(runtime, 'WorldCoreController_listWorldRelationships', { path: { worldId: requiredText(record.worldId) }, query: query });
      if (!Array.isArray(value)) throw new NimiElectronLocalAppHostError('contract-invalid', false);
      return value as readonly NimiElectronLocalAppRecord[];
    },
    realmWorldRelationshipGet: async (record) => {
      const value = await invokeFormalRealm(runtime, 'WorldCoreController_getWorldRelationship', { path: { relationshipId: requiredText(record.relationshipId) }, query: {} });
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new NimiElectronLocalAppHostError('contract-invalid', false);
      return value as NimiElectronLocalAppRecord;
    },
    realmPersonaCharacterListOwned: async (record) => {
      const query: Record<string, NimiElectronLocalAppRecord[string]> = { scope: 'owned' };
      for (const field of ['worldId', 'visibility', 'afterId', 'take'] as const) {
        if (record[field] !== undefined) query[field] = record[field];
      }
      const value = await invokeFormalRealm(runtime, 'WorldCoreController_listPersonaCharacters', {
        path: {}, query,
      });
      if (!Array.isArray(value)) throw new NimiElectronLocalAppHostError('contract-invalid', false);
      return value as readonly NimiElectronLocalAppRecord[];
    },
    realmPersonaCharacterGetOwned: (record) => invokeFormalRealm(
      runtime,
      'WorldCoreController_getPersonaCharacter',
      { path: { personaCharacterId: requiredText(record.personaCharacterId) }, query: {} },
    ) as Promise<NimiElectronLocalAppRecord>,
    realmPersonaCharacterCreate: (record) => invokeFormalRealm(
      runtime,
      'WorldCoreController_createPersonaCharacter',
      { path: {}, query: {}, body: record },
    ) as Promise<NimiElectronLocalAppRecord>,
    realmPersonaCharacterReplace: (record) => invokeFormalRealm(
      runtime,
      'WorldCoreController_replacePersonaCharacter',
      {
        path: { personaCharacterId: requiredText(record.personaCharacterId) },
        query: {},
        body: record.body as NimiElectronLocalAppRecord,
      },
    ) as Promise<NimiElectronLocalAppRecord>,
    realmPersonaCharacterDelete: (record) => invokeFormalRealm(
      runtime,
      'WorldCoreController_deletePersonaCharacter',
      { path: { personaCharacterId: requiredText(record.personaCharacterId) }, query: {} },
    ) as Promise<NimiElectronLocalAppRecord>,
    realmChatList: (record) => realmChat.list(record as never) as Promise<NimiElectronLocalAppRecord>,
    realmRealtimeOpen: () => realmRealtime.open() as Promise<NimiElectronLocalAppRecord>,
    realmRealtimeSubscribe: async (record) => openPullStream(await realmRealtime.subscribe(record as never)),
    realmRealtimeAck: async record => ({ ack: await realmRealtime.ack(record as never) }),
    realmRealtimeSubscriptionClose: async record => ({ ack: await realmRealtime.closeSubscription(record as never) }),
    realmRealtimeChannelClose: async record => ({ ack: await realmRealtime.closeChannel(record as never) }),
    characterSourceList: record => discovery.listCharacters(record as never) as unknown as Promise<NimiElectronLocalAppRecord>,
    characterSourceConnect: record => discovery.connectCharacter(record as never) as unknown as Promise<NimiElectronLocalAppRecord>,
    agentIntroductionGet: (record) => introduction.getIntroduction(record as never) as unknown as Promise<NimiElectronLocalAppRecord>,
    agentReferenceList: () => agents.listReferences() as Promise<readonly NimiElectronLocalAppRecord[]>,
    avatarHostTargetResolve: async (record) => {
      if (!formalExactKeys(record, ['agentHandle', 'conversationAnchorId'])) {
        throw new NimiElectronLocalAppHostError('invalid-input', false);
      }
      const agentHandle = exactFormalText(record.agentHandle);
      const conversationAnchorId = record.conversationAnchorId === null
        ? undefined
        : exactFormalText(record.conversationAnchorId);
      const response = await runtime.resolveLocalAppAvatarHostTarget({
        agentHandle,
        conversationAnchorId,
      });
      if (!/^avatar_target_[A-Za-z0-9_-]{43}$/u.test(response.avatarHostTargetRef)) {
        throw new NimiElectronLocalAppHostError('contract-invalid', false);
      }
      return Object.freeze({ avatarHostTargetRef: response.avatarHostTargetRef });
    },
    agentWorkReferenceList: async () => ({ references: await agentWork.listReferences() }) as unknown as NimiElectronLocalAppRecord,
    agentWorkStart: record => agentWork.start(record as never) as Promise<NimiElectronLocalAppRecord>,
    agentWorkGet: async record => ({ execution: await agentWork.get(record as never) }) as unknown as NimiElectronLocalAppRecord,
    agentWorkStatus: record => agentWork.status(record as never) as Promise<NimiElectronLocalAppRecord>,
    agentWorkToolCallsList: async record => ({ calls: await agentWork.listToolCalls(record as never) }) as unknown as NimiElectronLocalAppRecord,
    agentWorkToolResultSubmit: record => agentWork.submitToolResult(record as never) as Promise<NimiElectronLocalAppRecord>,
    agentWorkCancel: async record => ({ execution: await agentWork.cancel(record as never) }) as unknown as NimiElectronLocalAppRecord,
    agentWorkSubscribe: async record => openPullStream(await agentWork.subscribe(record as never)),
    integrationListCatalog: record => integration.listCatalog() as Promise<NimiElectronLocalAppRecord>,
    integrationListConnections: record => integration.listConnections() as Promise<NimiElectronLocalAppRecord>,
    integrationInvoke: record => integration.invoke(record as never) as Promise<NimiElectronLocalAppRecord>,
    integrationGetCall: record => integration.getCall(record as never) as Promise<NimiElectronLocalAppRecord>,
    integrationListCalls: record => integration.listCalls(record as never) as Promise<NimiElectronLocalAppRecord>,
    integrationCancelCall: record => integration.cancelCall(record as never) as Promise<NimiElectronLocalAppRecord>,
    integrationRegisterProvider: record => integration.registerProvider(record as never) as Promise<NimiElectronLocalAppRecord>,
    integrationUnregisterProvider: record => integration.unregisterProvider(record as never) as Promise<NimiElectronLocalAppRecord>,
    integrationPollProvider: record => integration.pollProvider(record as never) as Promise<NimiElectronLocalAppRecord>,
    integrationCompleteProvider: record => integration.completeProvider(record as never) as Promise<NimiElectronLocalAppRecord>,
    integrationGetManagement: record => integration.getManagement() as Promise<NimiElectronLocalAppRecord>,
    integrationPutConnection: record => integration.putConnection(record as never) as Promise<NimiElectronLocalAppRecord>,
    integrationRemoveConnection: record => integration.removeConnection(record as never) as Promise<NimiElectronLocalAppRecord>,
    integrationSetPermission: record => integration.setPermission(record as never) as Promise<NimiElectronLocalAppRecord>,
    integrationStartConnectionSetup: record => integration.startConnectionSetup(record as never) as Promise<NimiElectronLocalAppRecord>,
    integrationGetConnectionSetup: record => integration.getConnectionSetup(record as never) as Promise<NimiElectronLocalAppRecord>,
    integrationSubmitConnectionSetup: record => integration.submitConnectionSetup(record as never) as Promise<NimiElectronLocalAppRecord>,
    integrationCancelConnectionSetup: record => integration.cancelConnectionSetup(record as never) as Promise<NimiElectronLocalAppRecord>,
    conversationOpen: (record) => conversation.open(record as never) as Promise<NimiElectronLocalAppRecord>,
    conversationSendTurn: (record) => conversation.send(record as never) as Promise<NimiElectronLocalAppRecord>,
    conversationAttachmentUpload: (record) => conversation.uploadAttachment({
      ...record,
      bytes: record.bytes,
    } as never) as Promise<NimiElectronLocalAppRecord>,
    conversationArtifactRead: async (record) => {
      const result = await conversation.readArtifact(record as never);
      return { ...result, bytes: exactNimiLocalAppBytes(result.bytes) };
    },
    async conversationVoiceTranscribe(record) {
      const requestId = requiredText(record.requestId);
      if (record.action === 'cancel') {
        const controller = voiceTranscriptions.get(requestId);
        const canceled = Boolean(controller && !controller.signal.aborted);
        controller?.abort();
        return { canceled };
      }
      if (voiceTranscriptions.has(requestId)) throw new NimiElectronLocalAppHostError('invalid-input', false);
      const controller = new AbortController();
      voiceTranscriptions.set(requestId, controller);
      try {
        return await conversation.transcribeVoice({
          ...record,
          audioBytes: record.audioBytes,
        } as never, { signal: controller.signal }) as NimiElectronLocalAppRecord;
      } finally {
        voiceTranscriptions.delete(requestId);
      }
    },
    conversationVoiceRender: async (record) => {
      const result = await conversation.renderVoice(record as never);
      // The renderer carrier consumes the canonical voice envelope, while the
      // SDK consumer returns a ready/unavailable convenience result.
      return { voice: {
        voiceId: result.voiceId,
        turnId: result.turnId,
        messageId: result.messageId,
        state: result.status === 'ready' ? 'ready' : 'failed',
        artifactId: result.status === 'ready' ? result.artifactId : null,
        reasonCode: result.status === 'unavailable' ? result.reasonCode : null,
        message: result.status === 'unavailable' ? result.message : null,
      } };
    },
    conversationInterruptTurn: (record) => conversation.interruptTurn(record as never) as Promise<NimiElectronLocalAppRecord>,
    conversationSubscribe: async (record) => openPullStream(await conversation.subscribe(record as never)),
    conversationStreamNext: nextPullStream,
    conversationStreamClose: closePullStream,
    conversationFollowUpCancel: (record) => conversation.cancelFollowUp(record as never) as Promise<NimiElectronLocalAppRecord>,
    conversationSnapshot: (record) => conversation.snapshot(record as never) as Promise<NimiElectronLocalAppRecord>,
    conversationMessageRead: (record) => conversation.readMessage(record as never) as unknown as Promise<NimiElectronLocalAppRecord>,
    embodimentSnapshot: (record) => embodiment.snapshot(record as never) as Promise<NimiElectronLocalAppRecord>,
    embodimentSubscribe: async (record) => openPullStream(await embodiment.subscribe(record as never)),
    activityPut: (record) => activity.put(record as never) as Promise<NimiElectronLocalAppRecord>,
    activityList: (record) => activity.list(record as never) as Promise<NimiElectronLocalAppRecord>,
    activitySubscribe: async (record) => {
      const subscription = await activity.subscribe({ afterChangeSeq: requiredText(record.afterChangeSeq) });
      return openPullStream(pullSource(subscription));
    },
    activityMarkRead: (record) => activity.markRead({
      activityId: requiredText(record.activityId), displayedRevision: Number(record.displayedRevision),
    }) as Promise<NimiElectronLocalAppRecord>,
    activityOpen: (record) => activity.open({ activityId: requiredText(record.activityId) }) as Promise<NimiElectronLocalAppRecord>,
    activityOpenDeliveriesSubscribe: async () => openPullStream(pullSource(await activity.openRequests.subscribe())),
    activityStreamNext: nextPullStream,
    activityStreamClose: closePullStream,
    activityOpenDeliveryComplete: (record) => activity.openRequests.complete({
      deliveryId: requiredText(record.deliveryId),
      completion: record.completion === 'opened' ? 'opened' : 'object-unavailable',
    }) as Promise<NimiElectronLocalAppRecord>,
    aiRealtimeOpen: (record) => aiRealtime.open(record as never) as Promise<NimiElectronLocalAppRecord>,
    async visualSessionOpen(record) {
      const opened = await visual.open(record as never);
      if (!opened.presentation) {
        await visual.close({ visualSessionId: opened.visualSessionId });
        throw new NimiElectronLocalAppHostError('runtime-service-untrusted', false);
      }
      return { ...opened, presentation: { ...opened.presentation } };
    },
    visualSessionAppend: async (record) => ({ ...await visual.append(record as never) }) as NimiElectronLocalAppRecord,
    visualSessionInterrupt: async (record) => ({ ...await visual.interrupt(record as never) }) as NimiElectronLocalAppRecord,
    visualSessionWaitForEnd: async (record) => ({ ...await visual.waitForEnd(record as never) }),
    visualSessionClose: async (record) => ({ ...await visual.close(record as never) }) as NimiElectronLocalAppRecord,
    async videoSessionOpen(record) {
      const selection = record.selection !== undefined ? validateAppAIConfigSelection(record.selection) : undefined;
      const routePolicy = record.routePolicy !== undefined ? validateRoutePolicyConstraint(record.routePolicy) : 'unspecified';
      const result = await runtime.openVideoSession({
        referenceImageArtifactId: requiredText(record.referenceImageArtifactId),
        format: { width: Number(record.width), height: Number(record.height), pixelFormat: AiVideoPixelFormat.RGB8 },
        ...(selection ? {
          selection: {
            slotId: selection.slotId ?? '',
            expectedRevision: selection.expectedRevision ?? '',
            expectedLocalLoadoutRef: selection.expectedLocalLoadoutRef ?? '',
            expectedLocalLoadoutRevision: selection.expectedLocalLoadoutRevision ?? '',
          },
        } : {}),
        routePolicy: routePolicy === 'local-only' ? RoutePolicyConstraint.LOCAL_ONLY : RoutePolicyConstraint.UNSPECIFIED,
      });
      if (!result.format) throw new NimiElectronLocalAppHostError('runtime-service-untrusted', false);
      return { videoSessionId: result.videoSessionId, generation: result.generation, format: { width: result.format.width, height: result.format.height, pixelFormat: 'rgb8' }, maximumInFlightSubmissions: result.maximumInFlightSubmissions };
    },
    async videoSessionSubmit(record) {
      const result = await runtime.submitVideoSessionFrame({ videoSessionId: requiredText(record.videoSessionId), generation: requiredText(record.generation), sequence: requiredText(record.sequence), timestampUs: requiredText(record.timestampUs), frame: Buffer.from(requiredText(record.frameBase64), 'base64') });
      return { accepted: result.accepted, sequence: result.sequence };
    },
    async videoSessionRead(record) {
      const response = await runtime.readVideoSessionResult({ videoSessionId: requiredText(record.videoSessionId), generation: requiredText(record.generation) });
      if (!response.result) return { result: null };
      const scope = { videoSessionId: response.result.videoSessionId, generation: response.result.generation };
      const result = response.result.result;
      if (result.oneofKind === 'transformed') return { result: { ...scope, type: 'transformed', sequence: result.transformed.sequence, timestampUs: result.transformed.timestampUs, frameBase64: Buffer.from(result.transformed.frame).toString('base64') } };
      if (result.oneofKind === 'sessionTerminal') return { result: { ...scope, type: 'session-terminal', reasonCode: String(ReasonCode[result.sessionTerminal.reasonCode]).toLowerCase().replaceAll('_', '-') } };
      if (result.oneofKind === 'noTargetFace' || result.oneofKind === 'inputDropped' || result.oneofKind === 'inputRejected') {
        const kind = result.oneofKind;
        const value = kind === 'noTargetFace' ? result.noTargetFace : kind === 'inputDropped' ? result.inputDropped : result.inputRejected;
        return { result: { ...scope, type: kind === 'noTargetFace' ? 'no-target-face' : kind === 'inputDropped' ? 'input-dropped' : 'input-rejected', sequence: value.sequence, timestampUs: value.timestampUs, reasonCode: String(ReasonCode[value.reasonCode]).toLowerCase().replaceAll('_', '-') } };
      }
      throw new NimiElectronLocalAppHostError('runtime-service-untrusted', false);
    },
    async videoSessionClose(record) {
      const result = await runtime.closeVideoSession({ videoSessionId: requiredText(record.videoSessionId), generation: requiredText(record.generation) });
      return { closed: result.closed };
    },
    aiRealtimeAppendInput: (record) => aiRealtime.appendInput(realtimeSdkAppend(record) as never) as Promise<NimiElectronLocalAppRecord>,
    aiRealtimeSubmitOwnerControl: (record) => aiRealtime.submitOwnerControl(record as never) as Promise<NimiElectronLocalAppRecord>,
    aiRealtimeSubscribe: async (record) => openPullStream(await aiRealtime.subscribe(record as never)),
    aiRealtimeInterruptOutput: (record) => aiRealtime.interruptOutput(record as never) as Promise<NimiElectronLocalAppRecord>,
    aiRealtimeClose: (record) => aiRealtime.close(record as never) as Promise<NimiElectronLocalAppRecord>,
    agentRealtimeOpen: (record) => agentRealtime.open(record as never) as Promise<NimiElectronLocalAppRecord>,
    agentRealtimeAppendInput: (record) => agentRealtime.appendInput(realtimeSdkAppend(record) as never) as Promise<NimiElectronLocalAppRecord>,
    agentRealtimeSubscribe: async (record) => openPullStream(await agentRealtime.subscribe(record as never)),
    agentRealtimeStatus: (record) => agentRealtime.status(record as never) as Promise<NimiElectronLocalAppRecord>,
    agentRealtimeInterruptOutput: (record) => agentRealtime.interruptOutput(record as never) as Promise<NimiElectronLocalAppRecord>,
    agentRealtimeClose: (record) => agentRealtime.close(record as never) as Promise<NimiElectronLocalAppRecord>,
    realtimeStreamNext: nextPullStream,
    realtimeStreamClose: closePullStream,
    sharedAgentAIConfigGet: () => configure.sharedAIConfig.get() as unknown as Promise<NimiElectronLocalAppRecord>,
    sharedAgentAIConfigOverwrite: (record) => configure.sharedAIConfig.overwrite(formalAIConfigOverwriteInput(record) as never) as unknown as Promise<NimiElectronLocalAppRecord>,
    sharedAgentAIConfigLocalOptions: (record) => configure.sharedAIConfig.listOptions(record as never) as unknown as Promise<NimiElectronLocalAppRecord>,
    agentManagerSnapshot: (record) => configure.manager.snapshot(record as never) as Promise<NimiElectronLocalAppRecord>,
    // @nimi-authority: rule.nimi.platform.app-ecosystem.utopia-operations
    async agentUtopiaSnapshot() {
      const response = await runtime.getLocalAppAgentUtopiaSnapshot({});
      if (!response.observedAt || !response.habitat || !response.habitat.personalQuarter) {
        throw new NimiElectronLocalAppHostError('runtime-service-untrusted', false);
      }
      const projectParameterMap = (entries: typeof response.parameterValues) => {
        const out: Record<string, string> = {};
        for (const entry of entries) {
          if (Object.hasOwn(out, entry.key)) throw new NimiElectronLocalAppHostError('runtime-service-untrusted', false);
          out[entry.key] = entry.value;
        }
        return out;
      };
      const projectActiveEvents = (events: typeof response.activeEvents) => events.map((event) => {
        if (!event.startsAt || !event.expiresAt) throw new NimiElectronLocalAppHostError('runtime-service-untrusted', false);
        return {
          eventId: event.eventId,
          slot: event.slot,
          sceneryKind: event.sceneryKind,
          label: event.label,
          description: event.description,
          placeId: event.placeId ?? null,
          startsAt: { ...event.startsAt },
          expiresAt: { ...event.expiresAt },
        };
      });
      const projectFrame = (frame: typeof response.residents[number]['current']) => {
        if (!frame) return null;
        if (!frame.startsAt) throw new NimiElectronLocalAppHostError('runtime-service-untrusted', false);
        return {
          activityId: frame.activityId,
          title: frame.title,
          habitatActivationId: frame.habitatActivationId,
          habitatId: frame.habitatId,
          habitatTitle: frame.habitatTitle,
          placeId: frame.placeId,
          placeLabel: frame.placeLabel,
          startsAt: { ...frame.startsAt },
          endsAt: frame.endsAt ? { ...frame.endsAt } : null,
          interaction: frame.interaction,
        };
      };
      const habitat = response.habitat;
      const pq = habitat.personalQuarter!;
      const lastRelocation = response.lastRelocation
        ? (() => {
            if (!response.lastRelocation.relocatedAt) throw new NimiElectronLocalAppHostError('runtime-service-untrusted', false);
            return {
              fromHabitatId: response.lastRelocation.fromHabitatId,
              fromHabitatTitle: response.lastRelocation.fromHabitatTitle,
              toHabitatId: response.lastRelocation.toHabitatId,
              toHabitatTitle: response.lastRelocation.toHabitatTitle,
              relocatedAt: { ...response.lastRelocation.relocatedAt },
            };
          })()
        : null;
      return {
        revision: response.revision,
        observedAt: { ...response.observedAt },
        habitatActivationId: response.habitatActivationId,
        contentDigest: response.contentDigest,
        timezone: response.timezone,
        publicParticipation: response.publicParticipation,
        habitat: {
          schemaVersion: habitat.schemaVersion,
          habitatId: habitat.habitatId,
          title: habitat.title,
          themeTag: habitat.themeTag,
          backdropSummary: habitat.backdropSummary,
          personalQuarter: { id: pq.id, name: pq.name, sensoryTraits: pq.sensoryTraits },
          places: habitat.places.map((p) => ({
            id: p.id,
            name: p.name,
            archetype: p.archetype,
            indoor: p.indoor,
            sensoryTraits: p.sensoryTraits,
            openWhen: p.openWhen.map((c) => ({ parameterKey: c.parameterKey, allowedValues: [...c.allowedValues] })),
          })),
          activities: habitat.activities.map((a) => ({
            id: a.id,
            name: a.name,
            placeIds: [...a.placeIds],
            socialMode: a.socialMode,
            allowedDayparts: [...a.allowedDayparts],
            when: a.when.map((c) => ({ parameterKey: c.parameterKey, allowedValues: [...c.allowedValues] })),
            minDurationMinutes: a.minDurationMinutes,
            maxDurationMinutes: a.maxDurationMinutes,
            sceneHint: a.sceneHint,
          })),
          parameters: habitat.parameters.map((param) => ({
            key: param.key,
            label: param.label,
            defaultValue: param.defaultValue,
            options: param.options.map((opt) => ({ value: opt.value, label: opt.label, summary: opt.summary })),
          })),
          eventPresets: habitat.eventPresets.map((ep) => ({
            id: ep.id,
            sceneryKind: ep.sceneryKind,
            label: ep.label,
            description: ep.description,
            placeId: ep.placeId ?? null,
            defaultDurationMinutes: ep.defaultDurationMinutes,
          })),
        },
        parameterValues: projectParameterMap(response.parameterValues),
        openPlaceIds: [...response.openPlaceIds],
        activeEvents: projectActiveEvents(response.activeEvents),
        lastRelocation,
        residents: response.residents.map((resident) => ({
          agentHandle: resident.agentHandle,
          displayName: resident.displayName,
          solitary: resident.solitary,
          current: projectFrame(resident.current),
          recent: projectFrame(resident.recent),
          next: projectFrame(resident.next),
        })),
        occupancy: response.occupancy.map((value) => ({ placeId: value.placeId, agentHandles: [...value.agentHandles] })),
        sharedActivities: response.sharedActivities.map((value) => ({
          activityRef: value.activityRef,
          habitatActivationId: value.habitatActivationId,
          habitatId: value.habitatId,
          habitatTitle: value.habitatTitle,
          initiatorHandle: value.initiatorHandle,
          recipientHandle: value.recipientHandle,
          placeId: value.placeId,
          placeLabel: value.placeLabel,
          activityId: value.activityId,
          activityLabel: value.activityLabel,
          state: value.state,
          startsAt: value.startsAt ? { ...value.startsAt } : null,
          endsAt: value.endsAt ? { ...value.endsAt } : null,
          acceptedAt: value.acceptedAt ? { ...value.acceptedAt } : null,
        })),
      } as unknown as NimiElectronLocalAppRecord;
    },
    async agentUtopiaUpdate(record) {
      const { expectedRevision, intent } = record as unknown as NimiUtopiaSettingsUpdate;
      const invalidPayload = () => new NimiElectronLocalAppHostError('invalid-payload', false);
      const isPlainObj = (v: unknown): v is Record<string, unknown> =>
        Boolean(v) && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
      const checkAllowedKeys = (obj: Record<string, unknown>, allowed: readonly string[]) => {
        if (Object.keys(obj).some((k) => !allowed.includes(k))) throw invalidPayload();
      };
      const toParameterEntries = (mapObj: unknown) => {
        if (mapObj === undefined) return [];
        if (!isPlainObj(mapObj)) throw invalidPayload();
        return Object.entries(mapObj).map(([key, value]) => {
          if (typeof value !== 'string') throw invalidPayload();
          return { key, value };
        });
      };
      const toWireConditions = (raw: unknown) => {
        if (!Array.isArray(raw)) throw invalidPayload();
        return raw.map((c) => {
          if (!isPlainObj(c)) throw invalidPayload();
          checkAllowedKeys(c, ['parameterKey', 'allowedValues']);
          if (typeof c.parameterKey !== 'string' || !Array.isArray(c.allowedValues)
            || c.allowedValues.some((v) => typeof v !== 'string')) throw invalidPayload();
          return { parameterKey: c.parameterKey, allowedValues: c.allowedValues as string[] };
        });
      };
      const toWireHabitat = (raw: unknown) => {
        if (!isPlainObj(raw)) throw invalidPayload();
        checkAllowedKeys(raw, [
          'schemaVersion', 'habitatId', 'title', 'themeTag', 'backdropSummary',
          'personalQuarter', 'places', 'activities', 'parameters', 'eventPresets',
        ]);
        const h = raw as unknown as HabitatSpecV1;
        if (typeof h.schemaVersion !== 'string' || typeof h.habitatId !== 'string'
          || typeof h.title !== 'string' || typeof h.themeTag !== 'string'
          || typeof h.backdropSummary !== 'string' || !isPlainObj(h.personalQuarter)
          || !Array.isArray(h.places) || !Array.isArray(h.activities)
          || !Array.isArray(h.parameters) || !Array.isArray(h.eventPresets)) {
          throw invalidPayload();
        }
        checkAllowedKeys(h.personalQuarter as unknown as Record<string, unknown>, ['id', 'name', 'sensoryTraits']);
        if (typeof h.personalQuarter.id !== 'string' || typeof h.personalQuarter.name !== 'string'
          || typeof h.personalQuarter.sensoryTraits !== 'string') throw invalidPayload();
        return {
          schemaVersion: h.schemaVersion,
          habitatId: h.habitatId,
          title: h.title,
          themeTag: h.themeTag,
          backdropSummary: h.backdropSummary,
          personalQuarter: {
            id: h.personalQuarter.id,
            name: h.personalQuarter.name,
            sensoryTraits: h.personalQuarter.sensoryTraits,
          },
          places: h.places.map((p) => {
            if (!isPlainObj(p)) throw invalidPayload();
            checkAllowedKeys(p, ['id', 'name', 'archetype', 'indoor', 'sensoryTraits', 'openWhen']);
            if (typeof p.id !== 'string' || typeof p.name !== 'string' || typeof p.archetype !== 'string'
              || typeof p.indoor !== 'boolean' || typeof p.sensoryTraits !== 'string') throw invalidPayload();
            return {
              id: p.id,
              name: p.name,
              archetype: p.archetype,
              indoor: p.indoor,
              sensoryTraits: p.sensoryTraits,
              openWhen: toWireConditions(p.openWhen),
            };
          }),
          activities: h.activities.map((a) => {
            if (!isPlainObj(a)) throw invalidPayload();
            checkAllowedKeys(a, [
              'id', 'name', 'placeIds', 'socialMode', 'allowedDayparts',
              'when', 'minDurationMinutes', 'maxDurationMinutes', 'sceneHint',
            ]);
            if (typeof a.id !== 'string' || typeof a.name !== 'string' || typeof a.socialMode !== 'string'
              || !Array.isArray(a.placeIds) || a.placeIds.some((v) => typeof v !== 'string')
              || !Array.isArray(a.allowedDayparts) || a.allowedDayparts.some((v) => typeof v !== 'string')
              || typeof a.minDurationMinutes !== 'number' || !Number.isInteger(a.minDurationMinutes)
              || typeof a.maxDurationMinutes !== 'number' || !Number.isInteger(a.maxDurationMinutes)
              || typeof a.sceneHint !== 'string') throw invalidPayload();
            return {
              id: a.id,
              name: a.name,
              placeIds: a.placeIds as string[],
              socialMode: a.socialMode,
              allowedDayparts: a.allowedDayparts as string[],
              when: toWireConditions(a.when),
              minDurationMinutes: a.minDurationMinutes,
              maxDurationMinutes: a.maxDurationMinutes,
              sceneHint: a.sceneHint,
            };
          }),
          parameters: h.parameters.map((param) => {
            if (!isPlainObj(param)) throw invalidPayload();
            checkAllowedKeys(param, ['key', 'label', 'defaultValue', 'options']);
            if (typeof param.key !== 'string' || typeof param.label !== 'string'
              || typeof param.defaultValue !== 'string' || !Array.isArray(param.options)) throw invalidPayload();
            return {
              key: param.key,
              label: param.label,
              defaultValue: param.defaultValue,
              options: param.options.map((opt) => {
                if (!isPlainObj(opt)) throw invalidPayload();
                checkAllowedKeys(opt, ['value', 'label', 'summary']);
                if (typeof opt.value !== 'string' || typeof opt.label !== 'string' || typeof opt.summary !== 'string') throw invalidPayload();
                return { value: opt.value, label: opt.label, summary: opt.summary };
              }),
            };
          }),
          eventPresets: h.eventPresets.map((ep) => {
            if (!isPlainObj(ep)) throw invalidPayload();
            checkAllowedKeys(ep, ['id', 'sceneryKind', 'label', 'description', 'placeId', 'defaultDurationMinutes']);
            if (typeof ep.id !== 'string' || typeof ep.sceneryKind !== 'string'
              || typeof ep.label !== 'string' || typeof ep.description !== 'string'
              || (ep.placeId !== null && ep.placeId !== undefined && typeof ep.placeId !== 'string')
              || typeof ep.defaultDurationMinutes !== 'number' || !Number.isInteger(ep.defaultDurationMinutes)) throw invalidPayload();
            return {
              id: ep.id,
              sceneryKind: ep.sceneryKind,
              label: ep.label,
              description: ep.description,
              ...(typeof ep.placeId === 'string' ? { placeId: ep.placeId } : {}),
              defaultDurationMinutes: ep.defaultDurationMinutes,
            };
          }),
        };
      };
      const toWireEvent = (raw: unknown) => {
        if (!isPlainObj(raw)) throw invalidPayload();
        const ev = raw as unknown as NimiUtopiaEventMutation;
        switch (ev.kind) {
          case 'trigger-preset':
            checkAllowedKeys(raw, ['kind', 'presetId', 'durationMinutes']);
            if (typeof ev.presetId !== 'string'
              || (ev.durationMinutes !== undefined && (typeof ev.durationMinutes !== 'number' || !Number.isInteger(ev.durationMinutes)))) {
              throw invalidPayload();
            }
            return {
              action: {
                oneofKind: 'triggerPreset' as const,
                triggerPreset: {
                  presetId: ev.presetId,
                  ...(ev.durationMinutes !== undefined ? { durationMinutes: ev.durationMinutes } : {}),
                },
              },
            };
          case 'put-custom':
            checkAllowedKeys(raw, ['kind', 'sceneryKind', 'label', 'description', 'placeId', 'durationMinutes']);
            if (typeof ev.sceneryKind !== 'string' || typeof ev.label !== 'string'
              || typeof ev.description !== 'string'
              || (ev.placeId !== undefined && ev.placeId !== null && typeof ev.placeId !== 'string')
              || typeof ev.durationMinutes !== 'number' || !Number.isInteger(ev.durationMinutes)) {
              throw invalidPayload();
            }
            return {
              action: {
                oneofKind: 'putCustom' as const,
                putCustom: {
                  sceneryKind: ev.sceneryKind,
                  label: ev.label,
                  description: ev.description,
                  ...(typeof ev.placeId === 'string' ? { placeId: ev.placeId } : {}),
                  durationMinutes: ev.durationMinutes,
                },
              },
            };
          case 'clear-event':
            checkAllowedKeys(raw, ['kind', 'eventId']);
            if (typeof ev.eventId !== 'string') throw invalidPayload();
            return {
              action: {
                oneofKind: 'clearEventId' as const,
                clearEventId: ev.eventId,
              },
            };
          default:
            throw invalidPayload();
        }
      };

      if (!isPlainObj(intent)) throw invalidPayload();
      const wireChange = (() => {
        switch (intent.kind) {
          case 'activate-habitat':
            checkAllowedKeys(intent, ['kind', 'habitat', 'initialParameters', 'timezone']);
            if (intent.timezone !== undefined && typeof intent.timezone !== 'string') throw invalidPayload();
            return {
              oneofKind: 'activateHabitat' as const,
              activateHabitat: {
                habitat: toWireHabitat(intent.habitat),
                initialParameters: toParameterEntries(intent.initialParameters),
                ...(intent.timezone !== undefined ? { timezone: intent.timezone } : {}),
              },
            };
          case 'apply-tuning':
            checkAllowedKeys(intent, ['kind', 'parameters', 'event']);
            return {
              oneofKind: 'applyTuning' as const,
              applyTuning: {
                parameters: toParameterEntries(intent.parameters),
                ...(intent.event !== undefined ? { eventMutation: toWireEvent(intent.event) } : {}),
              },
            };
          case 'set-public-participation':
            checkAllowedKeys(intent, ['kind', 'enabled']);
            if (typeof intent.enabled !== 'boolean') throw invalidPayload();
            return { oneofKind: 'publicParticipation' as const, publicParticipation: intent.enabled };
          case 'set-solitude':
            checkAllowedKeys(intent, ['kind', 'agentHandle', 'solitary']);
            if (typeof intent.agentHandle !== 'string' || typeof intent.solitary !== 'boolean') throw invalidPayload();
            return {
              oneofKind: 'solitude' as const,
              solitude: { agentHandle: intent.agentHandle, solitary: intent.solitary },
            };
          case 'set-timezone':
            checkAllowedKeys(intent, ['kind', 'timezone']);
            if (typeof intent.timezone !== 'string') throw invalidPayload();
            return { oneofKind: 'timezone' as const, timezone: intent.timezone };
          default:
            throw invalidPayload();
        }
      })();

      const ack = await runtime.updateLocalAppAgentUtopiaSettings({ expectedRevision, change: wireChange });
      const parameterValues: Record<string, string> = {};
      for (const entry of ack.parameterValues) {
        if (Object.hasOwn(parameterValues, entry.key)) throw new NimiElectronLocalAppHostError('runtime-service-untrusted', false);
        parameterValues[entry.key] = entry.value;
      }
      const activeEvents = ack.activeEvents.map((event) => {
        if (!event.startsAt || !event.expiresAt) throw new NimiElectronLocalAppHostError('runtime-service-untrusted', false);
        return {
          eventId: event.eventId,
          slot: event.slot,
          sceneryKind: event.sceneryKind,
          label: event.label,
          description: event.description,
          placeId: event.placeId ?? null,
          startsAt: { ...event.startsAt },
          expiresAt: { ...event.expiresAt },
        };
      });
      return {
        revision: ack.revision,
        habitatActivationId: ack.habitatActivationId,
        habitatId: ack.habitatId,
        habitatTitle: ack.habitatTitle,
        contentDigest: ack.contentDigest,
        timezone: ack.timezone,
        publicParticipation: ack.publicParticipation,
        parameterValues,
        openPlaceIds: [...ack.openPlaceIds],
        activeEvents,
      } as unknown as NimiElectronLocalAppRecord;
    },
    agentAutonomySnapshot: (record) => configure.autonomy.snapshot(record as never) as Promise<NimiElectronLocalAppRecord>,
    agentUpdateAutonomy: (record) => configure.autonomy.update(record as never) as Promise<NimiElectronLocalAppRecord>,
    agentUpdateConversationContext: (record) => configure.conversationContext.update(record as never) as Promise<NimiElectronLocalAppRecord>,
    agentPresentationSnapshot: (record) => configure.presentation.snapshot(record as never) as Promise<NimiElectronLocalAppRecord>,
    agentPresentationReadAsset: (record) => configure.presentation.readAsset(record as never) as unknown as Promise<NimiElectronLocalAppRecord>,
    agentCommitPresentation: (record) => configure.presentation.commit(record as never) as Promise<NimiElectronLocalAppRecord>,
    agentMemoryInspect: (record) => configure.memory.inspect(record as never) as Promise<NimiElectronLocalAppRecord>,
    agentMemoryCorrect: (record) => configure.memory.correct(record as never) as Promise<NimiElectronLocalAppRecord>,
    agentMemoryForget: (record) => configure.memory.forget(record as never) as Promise<NimiElectronLocalAppRecord>,
    agentMemorySwitch: (record) => configure.memory.setEnabled(record as never) as Promise<NimiElectronLocalAppRecord>,
    agentMemoryDelete: (record) => configure.memory.deleteAll(record as never) as Promise<NimiElectronLocalAppRecord>,
    async agentSessionUnary(req) {
      if (!req || typeof req.methodId !== 'string' || !req.methodId.startsWith('/nimi.runtime.v1.AgentSessionService/')) {
        throw new NimiElectronLocalAppHostError('local-app-operation-unsupported', false);
      }
      const profile = input.profile;
      const invoke = profile !== 'desktop'
        ? () => input.control.bundledAppUnary({
            appId: bundledAppIdForProfile(profile),
            methodId: req.methodId,
            requestBytes: req.requestBytes,
            timeoutMs: req.timeoutMs,
          })
        : () => input.control.accountProductUnary({
            methodId: req.methodId,
            requestBytes: req.requestBytes,
            timeoutMs: req.timeoutMs,
          });
      return trackOperation(invoke);
    },
    async agentSessionStreamOpen(req) {
      if (!req || typeof req.methodId !== 'string' || !req.methodId.startsWith('/nimi.runtime.v1.AgentSessionService/')) {
        throw new NimiElectronLocalAppHostError('local-app-operation-unsupported', false);
      }
      const raw = input.profile !== 'desktop'
        ? input.control.bundledAppServerStream({
            appId: bundledAppIdForProfile(input.profile),
            methodId: req.methodId,
            requestBytes: req.requestBytes,
            timeoutMs: req.timeoutMs,
          })
        : input.control.accountProductServerStream({
            methodId: req.methodId,
            requestBytes: req.requestBytes,
            timeoutMs: req.timeoutMs,
          });
      trackStream(raw);
      const streamId = `formal-agent-session-${++streamSequence}`;
      const state: {
        readonly queue: Array<{ readonly done: true } | { readonly done: false; readonly chunk: Uint8Array } | { readonly error: unknown }>;
        readonly waiters: Array<(item: { readonly done: true } | { readonly done: false; readonly chunk: Uint8Array } | { readonly error: unknown }) => void>;
        readonly cancel: () => void;
        closed: boolean;
      } = {
        queue: [],
        waiters: [],
        cancel: () => raw.cancel(),
        closed: false,
      };
      const MAX_AGENT_SESSION_QUEUE = 256;
      const pushData = (chunk: Uint8Array) => {
        if (state.closed) return;
        if (state.waiters.length > 0) {
          state.waiters.shift()?.({ done: false, chunk });
          return;
        }
        if (state.queue.length >= MAX_AGENT_SESSION_QUEUE) {
          pushTerminal({ error: new NimiElectronLocalAppHostError('resource-exhausted', true) }, true);
          return;
        }
        state.queue.push({ done: false, chunk });
      };
      const pushTerminal = (
        item: { readonly done: true } | { readonly error: unknown },
        cancelTransport: boolean,
      ) => {
        if (state.closed) return;
        state.closed = true;
        if (cancelTransport) {
          state.cancel();
          state.queue.length = 0;
        }
        if (state.waiters.length > 0) {
          while (state.waiters.length > 0) {
            state.waiters.shift()?.(item);
          }
          return;
        }
        state.queue.push(item);
      };
      agentSessionStreams.set(streamId, state);
      raw.start({
        onData: (chunk) => pushData(chunk),
        onEnd: () => pushTerminal({ done: true }, false),
        onError: (error) => pushTerminal({ error }, false),
      });
      return { streamId };
    },
    async agentSessionStreamNext(req) {
      const state = agentSessionStreams.get(req.streamId);
      if (!state) throw new NimiElectronLocalAppHostError('not-found', false);
      if (state.queue.length === 0 && state.closed) {
        agentSessionStreams.delete(req.streamId);
        return { completed: true };
      }
      const item = state.queue.length > 0
        ? state.queue.shift()!
        : await new Promise<{ readonly done: true } | { readonly done: false; readonly chunk: Uint8Array } | { readonly error: unknown }>((resolve) => {
            state.waiters.push(resolve);
          });
      if ('error' in item) {
        agentSessionStreams.delete(req.streamId);
        throw item.error;
      }
      if (item.done) {
        agentSessionStreams.delete(req.streamId);
        return { completed: true };
      }
      return { completed: false, chunk: item.chunk };
    },
    async agentSessionStreamClose(req) {
      const state = agentSessionStreams.get(req.streamId);
      if (!state) return { closed: false };
      state.closed = true;
      agentSessionStreams.delete(req.streamId);
      state.cancel();
      while (state.waiters.length > 0) {
        state.waiters.shift()?.({ done: true });
      }
      return { closed: true };
    },
  };

  // @nimi-authority: rule.nimi.runtime.agent-participation.r197
  const resolveDesktopAgentReference = async (request: Readonly<{ localAgentRef: string }>): Promise<ResolveDesktopAgentReferenceResponse> => {
    if (input.profile !== 'desktop' || input.appId !== 'nimi.desktop') throw new NimiElectronLocalAppHostError('local-app-access-denied', false);
    if (disposed) throw new NimiElectronLocalAppHostError('runtime-service-unavailable', true);
    if (!request || typeof request !== 'object' || Array.isArray(request)
      || !formalExactKeys(request, ['localAgentRef'])) throw new NimiElectronLocalAppHostError('invalid-payload', false);
    const localAgentRef = exactFormalText(request.localAgentRef);
    return runBoundedFormalHostOperation(signal => runtime.resolveDesktopAgentReference(
      { localAgentRef }, { signal, timeoutMs: DESKTOP_AGENT_REFERENCE_TIMEOUT_MS },
    ), DESKTOP_AGENT_REFERENCE_TIMEOUT_MS);
  };
  const wrapped = wrapFormalHost(
    { ...implemented, resolveDesktopAgentReference },
    invalidateFormalSessionResources,
    rebindFormalSession,
    trackOperation,
    input.onSessionInvalidated,
  );
  const { resolveDesktopAgentReference: resolveDesktopAgentReferenceForOwner, ...standardHost } = wrapped;
  publicHost = Object.freeze(standardHost);
  const createResourceScope = (): NimiElectronFormalAppLocalHostResourceScope => {
    if (disposed) throw new NimiElectronLocalAppHostError('runtime-service-unavailable', true);
    const resourceScope = createFormalAppResourceScope(publicHost, implemented, () => {
      resourceScopes.delete(resourceScope);
    });
    resourceScopes.add(resourceScope);
    return resourceScope;
  };
  const defaultScope = createResourceScope();
  const invalidateResources = (): Promise<void> => runBoundedFormalHostOperation(
    async () => invalidateFormalSessionResources(),
  ).then(() => undefined);
  // @nimi-authority: rule.nimi.desktop.bridge-ipc.r022
  const resolveAppActivityOpenLaunch = async (openRequestId: string): Promise<NimiElectronAppActivityOpenLaunchTarget> => {
    if (!/^aor_[A-Za-z0-9_-]{32}$/u.test(openRequestId)) throw new NimiElectronLocalAppHostError('invalid-payload', false);
    const resolved = await runBoundedFormalHostOperation(async (signal) => runtime.resolveAppActivityOpenLaunch(
      { openRequestId }, { signal },
    ));
    const sourceClass = resolved.sourceClass === AppActivityOpenLaunchSourceClass.INSTALLED
      ? 'installed'
      : resolved.sourceClass === AppActivityOpenLaunchSourceClass.LOCAL_DEVELOPMENT ? 'local-development' : undefined;
    if (!sourceClass || resolved.launchSelector.byteLength === 0 || resolved.launchSelector.byteLength > 160 || !resolved.appId) {
      throw new NimiElectronLocalAppHostError('runtime-service-untrusted', false);
    }
    return Object.freeze({ sourceClass, launchSelector: Uint8Array.from(resolved.launchSelector), appId: resolved.appId });
  };
  async function disposeOwner(): Promise<void> {
    disposed = true;
    if (sessionRenewalTimer !== undefined) clearInterval(sessionRenewalTimer);
    sessionRenewalTimer = undefined;
    // An invalidation already in progress may be retiring handles without
    // disposing their scopes. Shutdown must fence those scopes as well.
    await runBoundedFormalHostOperation(async () => {
      if (invalidationInFlight) await invalidationInFlight.catch(error => {
        if (!(error instanceof RealtimeReleaseUnavailableError)) throw error;
      });
      await invalidateFormalSessionResources();
    });
  }
  const owner: NimiElectronFormalAppLocalHostOwner = Object.freeze({
    host: defaultScope.host,
    resolveDesktopAgentReference: resolveDesktopAgentReferenceForOwner,
    resolveAppActivityOpenLaunch,
    createResourceScope,
    captureScope: () => {
      if (scope.signal.aborted && !disposed && !invalidationInFlight) scope = new AbortController();
      return scope.signal;
    },
    invalidateResources,
    dispose: () => logFormalDisposalFailure(disposeOwner(), `${input.profile} formal App owner disposal`),
    // @nimi-authority: rule.nimi.platform.product-lifecycle.p-supd-006
    shutdown: async (mode?: 'process-exit') => {
      try {
        await disposeOwner().catch(error => {
          if (mode !== 'process-exit' || !(error instanceof RealtimeReleaseUnavailableError)) throw error;
          // Runtime owns these sessions and revokes them on disconnect. The
          // close calls remain available for a strict retry if Home stays open.
          console.warn('[nimi-shell] Runtime unavailable during realtime session release', { appId: input.appId });
        });
        await runBoundedFormalHostOperation(waitForFormalCarrierSettlement);
      } catch (cause) { throw new Error('formal-app-critical-cleanup-failed', { cause }); }
    },
  });
  return owner;
}

function createFormalAppResourceScope(
  host: NimiElectronLocalAppHost,
  closeHost: NimiElectronLocalAppHost,
  onDispose: () => void,
): NimiElectronFormalAppLocalHostResourceScope {
  type PullStreamKind = 'text-turn' | 'scenario-job' | 'conversation' | 'realtime';
  const pullStreams = new Map<string, PullStreamKind>();
  const scopedAgentSessionStreams = new Set<string>();
  const assetReads = new Set<string>();
  const assetWrites = new Set<string>();
  const scopedArtifactWrites = new Set<string>();
  const voiceTranscriptions = new Set<string>();
  const realmRealtimeChannels = new Map<string, NimiElectronLocalAppRecord>();
  const aiRealtimeSessions = new Map<string, NimiElectronLocalAppRecord>();
  const videoSessions = new Map<string, NimiElectronLocalAppRecord>();
  const presentations = new Map<string, NimiElectronLocalAppRecord>();
  const agentRealtimeSessions = new Map<string, NimiElectronLocalAppRecord>();
  let invalidationInFlight: Promise<void> | undefined;
  let disposed = false;
  let resourceGeneration = 0;
  const pendingCloses = new Set<() => Promise<unknown>>();

  const assertOpen = (): void => {
    if (disposed || invalidationInFlight) {
      throw new NimiElectronLocalAppHostError('runtime-service-unavailable', true);
    }
  };
  const openResource = async (
    operation: () => Promise<NimiElectronLocalAppRecord>,
    project: (result: NimiElectronLocalAppRecord) => Readonly<{
      resourceId: string;
      closeInput: NimiElectronLocalAppRecord;
    }>,
    register: (resourceId: string, closeInput: NimiElectronLocalAppRecord) => void,
    closeLate: (closeInput: NimiElectronLocalAppRecord) => Promise<unknown>,
  ): Promise<NimiElectronLocalAppRecord> => {
    assertOpen();
    const openingGeneration = resourceGeneration;
    const result = await operation();
    const resource = project(result);
    if (disposed || invalidationInFlight || resourceGeneration !== openingGeneration) {
      await closeLate(resource.closeInput).catch(() => undefined);
      throw new NimiElectronLocalAppHostError('runtime-service-unavailable', true);
    }
    register(resource.resourceId, resource.closeInput);
    return result;
  };
  const openPull = (
    kind: PullStreamKind,
    operation: () => Promise<NimiElectronLocalAppRecord>,
  ): Promise<NimiElectronLocalAppRecord> => openResource(
    operation,
    (result) => {
      const streamId = requiredText(result.streamId);
      return { resourceId: streamId, closeInput: { streamId } };
    },
    (streamId) => pullStreams.set(streamId, kind),
    (closeInput) => {
      if (kind === 'text-turn') return closeHost.textTurnStreamClose(closeInput);
      if (kind === 'scenario-job') return closeHost.scenarioJobStreamClose(closeInput);
      if (kind === 'conversation') return closeHost.conversationStreamClose(closeInput);
      return closeHost.realtimeStreamClose(closeInput);
    },
  );
  const usePull = async (
    record: NimiElectronLocalAppRecord,
    kind: PullStreamKind,
    operation: () => Promise<NimiElectronLocalAppRecord>,
    close = false,
  ): Promise<NimiElectronLocalAppRecord> => {
    assertOpen();
    const streamId = requiredText(record.streamId);
    if (pullStreams.get(streamId) !== kind) {
      throw new NimiElectronLocalAppHostError('not-found', false);
    }
    try {
      const result = await operation();
      if (close || result.completed === true) pullStreams.delete(streamId);
      return result;
    } catch (error) {
      if (close) pullStreams.delete(streamId);
      throw error;
    }
  };
  const requireScopedAsset = (
    set: Set<string>,
    record: Readonly<Record<string, unknown>>,
  ): string => {
    assertOpen();
    const streamId = requiredText(record.streamId);
    if (!set.has(streamId)) throw new NimiElectronLocalAppHostError('not-found', false);
    return streamId;
  };
  const requireScopedResource = (
    resources: ReadonlyMap<string, NimiElectronLocalAppRecord>,
    record: NimiElectronLocalAppRecord,
    idField: string,
    matchingFields: readonly string[] = [],
  ): string => {
    assertOpen();
    const resourceId = requiredText(record[idField]);
    const owned = resources.get(resourceId);
    if (!owned || matchingFields.some((field) => owned[field] !== record[field])) {
      throw new NimiElectronLocalAppHostError('not-found', false);
    }
    return resourceId;
  };

  const scopedHost: NimiElectronLocalAppHost = Object.freeze({
    ...host,
    async conversationVoiceTranscribe(record) {
      assertOpen();
      const requestId = requiredText(record.requestId);
      if (record.action === 'cancel') {
        return voiceTranscriptions.has(requestId)
          ? closeHost.conversationVoiceTranscribe(record)
          : { canceled: false };
      }
      if (voiceTranscriptions.has(requestId)) throw new NimiElectronLocalAppHostError('invalid-input', false);
      voiceTranscriptions.add(requestId);
      try {
        return await host.conversationVoiceTranscribe(record);
      } finally {
        voiceTranscriptions.delete(requestId);
      }
    },
    textTurnSubscribe: (record) => openPull('text-turn', () => host.textTurnSubscribe(record)),
    textTurnStreamNext: (record) => usePull(
      record, 'text-turn', () => host.textTurnStreamNext(record),
    ),
    textTurnStreamClose: (record) => usePull(
      record, 'text-turn', () => host.textTurnStreamClose(record), true,
    ),
    scenarioJobSubscribe: (record) => openPull(
      'scenario-job', () => host.scenarioJobSubscribe(record),
    ),
    scenarioJobStreamNext: (record) => usePull(
      record, 'scenario-job', () => host.scenarioJobStreamNext(record),
    ),
    scenarioJobStreamClose: (record) => usePull(
      record, 'scenario-job', () => host.scenarioJobStreamClose(record), true,
    ),
    conversationSubscribe: (record) => openPull(
      'conversation', () => host.conversationSubscribe(record),
    ),
    conversationStreamNext: (record) => usePull(
      record, 'conversation', () => host.conversationStreamNext(record),
    ),
    conversationStreamClose: (record) => usePull(
      record, 'conversation', () => host.conversationStreamClose(record), true,
    ),
    realmRealtimeSubscribe: (record) => openPull(
      'realtime', () => host.realmRealtimeSubscribe(record),
    ),
    agentWorkSubscribe: (record) => openPull('realtime', () => host.agentWorkSubscribe(record)),
    embodimentSubscribe: (record) => openPull(
      'realtime', () => host.embodimentSubscribe(record),
    ),
    activitySubscribe: (record) => openPull(
      'realtime', () => host.activitySubscribe(record),
    ),
    activityOpenDeliveriesSubscribe: (record) => openPull(
      'realtime', () => host.activityOpenDeliveriesSubscribe(record),
    ),
    activityStreamNext: (record) => usePull(
      record, 'realtime', () => host.activityStreamNext(record),
    ),
    activityStreamClose: (record) => usePull(
      record, 'realtime', () => host.activityStreamClose(record), true,
    ),
    aiRealtimeSubscribe: (record) => openPull(
      'realtime', () => host.aiRealtimeSubscribe(record),
    ),
    agentRealtimeSubscribe: (record) => openPull(
      'realtime', () => host.agentRealtimeSubscribe(record),
    ),
    realtimeStreamNext: (record) => usePull(
      record, 'realtime', () => host.realtimeStreamNext(record),
    ),
    realtimeStreamClose: (record) => usePull(
      record, 'realtime', () => host.realtimeStreamClose(record), true,
    ),
    artifactUploadStream: (record) => {
      if (record.action === 'open') return openResource(
        () => host.artifactUploadStream(record),
        (result) => {
          const streamId = requiredText(result.streamId);
          return { resourceId: streamId, closeInput: { action: 'abort', streamId } };
        },
        (streamId) => scopedArtifactWrites.add(streamId),
        (closeInput) => closeHost.artifactUploadStream(closeInput),
      );
      const streamId = requireScopedAsset(scopedArtifactWrites, record);
      const result = host.artifactUploadStream(record);
      return record.action === 'chunk' ? result : result.finally(() => scopedArtifactWrites.delete(streamId));
    },
    assetWriteOpen: (record) => openResource(
      () => host.assetWriteOpen(record),
      (result) => {
        const streamId = requiredText(result.streamId);
        return { resourceId: streamId, closeInput: { streamId } };
      },
      (streamId) => assetWrites.add(streamId),
      (closeInput) => closeHost.assetWriteAbort(closeInput),
    ),
    async assetWriteChunk(record) {
      requireScopedAsset(assetWrites, record);
      return host.assetWriteChunk(record);
    },
    async assetWriteCommit(record) {
      const streamId = requireScopedAsset(assetWrites, record);
      assetWrites.delete(streamId);
      return host.assetWriteCommit(record);
    },
    async assetWriteAbort(record) {
      const streamId = requireScopedAsset(assetWrites, record);
      assetWrites.delete(streamId);
      return host.assetWriteAbort(record);
    },
    assetReadOpen: (record) => openResource(
      () => host.assetReadOpen(record),
      (result) => {
        const streamId = requiredText(result.streamId);
        return { resourceId: streamId, closeInput: { streamId } };
      },
      (streamId) => assetReads.add(streamId),
      (closeInput) => closeHost.assetReadClose(closeInput),
    ),
    async assetReadNext(record) {
      const streamId = requireScopedAsset(assetReads, record);
      try {
        const result = await host.assetReadNext(record);
        if (result.completed === true) assetReads.delete(streamId);
        return result;
      } catch (error) {
        assetReads.delete(streamId);
        throw error;
      }
    },
    async assetReadClose(record) {
      const streamId = requireScopedAsset(assetReads, record);
      assetReads.delete(streamId);
      return host.assetReadClose(record);
    },
    realmRealtimeOpen: () => openResource(
      () => host.realmRealtimeOpen(),
      (result) => {
        const channelId = requiredText(result.channelId);
        return { resourceId: channelId, closeInput: { channelId } };
      },
      (channelId, closeInput) => realmRealtimeChannels.set(channelId, closeInput),
      (closeInput) => closeHost.realmRealtimeChannelClose(closeInput),
    ),
    async realmRealtimeChannelClose(record) {
      const channelId = requireScopedResource(realmRealtimeChannels, record, 'channelId');
      realmRealtimeChannels.delete(channelId);
      return host.realmRealtimeChannelClose(record);
    },
    aiRealtimeOpen: (record) => openResource(
      () => host.aiRealtimeOpen(record),
      (result) => {
        const realtimeSessionId = requiredText(result.realtimeSessionId);
        return {
          resourceId: realtimeSessionId,
          closeInput: { realtimeSessionId, generation: result.generation },
        };
      },
      (sessionId, closeInput) => aiRealtimeSessions.set(sessionId, closeInput),
      (closeInput) => closeHost.aiRealtimeClose(closeInput),
    ),
    visualSessionOpen: (record) => openResource(
      () => host.visualSessionOpen(record),
      result => {
        const visualSessionId = requiredText(result.visualSessionId);
        return { resourceId: visualSessionId, closeInput: { visualSessionId } };
      },
      (id, closeInput) => presentations.set(id, closeInput),
      closeInput => closeHost.visualSessionClose(closeInput),
    ),
    visualSessionAppend: record => {
      requireScopedResource(presentations, record, 'visualSessionId');
      return host.visualSessionAppend(record);
    },
    visualSessionInterrupt: record => {
      requireScopedResource(presentations, record, 'visualSessionId');
      return host.visualSessionInterrupt(record);
    },
    async visualSessionWaitForEnd(record) {
      const id = requireScopedResource(presentations, record, 'visualSessionId');
      const result = await host.visualSessionWaitForEnd(record);
      if (result.endReason === 'remote-disconnected') presentations.delete(id);
      return result;
    },
    async visualSessionClose(record) {
      const id = requireScopedResource(presentations, record, 'visualSessionId');
      presentations.delete(id);
      return host.visualSessionClose(record);
    },
    videoSessionOpen: (record) => openResource(
      () => host.videoSessionOpen(record),
      (result) => ({ resourceId: requiredText(result.videoSessionId), closeInput: { videoSessionId: result.videoSessionId, generation: result.generation } }),
      (videoSessionId, closeInput) => videoSessions.set(videoSessionId, closeInput),
      (closeInput) => closeHost.videoSessionClose(closeInput),
    ),
    videoSessionSubmit: (record) => { requireScopedResource(videoSessions, record, 'videoSessionId'); return host.videoSessionSubmit(record); },
    videoSessionRead: (record) => { requireScopedResource(videoSessions, record, 'videoSessionId'); return host.videoSessionRead(record); },
    async videoSessionClose(record) {
      const id = requireScopedResource(videoSessions, record, 'videoSessionId');
      const result = await host.videoSessionClose(record);
      if (result.closed === true) videoSessions.delete(id);
      return result;
    },
    async aiRealtimeClose(record) {
      const sessionId = requireScopedResource(
        aiRealtimeSessions,
        record,
        'realtimeSessionId',
        ['generation'],
      );
      aiRealtimeSessions.delete(sessionId);
      return host.aiRealtimeClose(record);
    },
    agentRealtimeOpen: (record) => openResource(
      () => host.agentRealtimeOpen(record),
      (result) => {
        const realtimeSessionId = requiredText(result.realtimeSessionId);
        return {
          resourceId: realtimeSessionId,
          closeInput: {
            realtimeSessionId,
            generation: result.generation,
            agentHandle: record.agentHandle,
          },
        };
      },
      (sessionId, closeInput) => agentRealtimeSessions.set(sessionId, closeInput),
      (closeInput) => closeHost.agentRealtimeClose(closeInput),
    ),
    async agentRealtimeClose(record) {
      const sessionId = requireScopedResource(
        agentRealtimeSessions,
        record,
        'realtimeSessionId',
        ['generation', 'agentHandle'],
      );
      const result = await host.agentRealtimeClose(record);
      agentRealtimeSessions.delete(sessionId);
      return result;
    },
    async agentSessionStreamOpen(req) {
      assertOpen();
      const openingGeneration = resourceGeneration;
      const result = await host.agentSessionStreamOpen(req);
      const streamId = requiredText(result.streamId);
      if (disposed || invalidationInFlight || resourceGeneration !== openingGeneration) {
        await closeHost.agentSessionStreamClose({ streamId }).catch(() => undefined);
        throw new NimiElectronLocalAppHostError('runtime-service-unavailable', true);
      }
      scopedAgentSessionStreams.add(streamId);
      return result;
    },
    async agentSessionStreamNext(req) {
      assertOpen();
      const streamId = requiredText(req.streamId);
      if (!scopedAgentSessionStreams.has(streamId)) {
        throw new NimiElectronLocalAppHostError('not-found', false);
      }
      try {
        const result = await host.agentSessionStreamNext(req);
        if (result.completed) scopedAgentSessionStreams.delete(streamId);
        return result;
      } catch (error) {
        scopedAgentSessionStreams.delete(streamId);
        throw error;
      }
    },
    async agentSessionStreamClose(req) {
      assertOpen();
      const streamId = requiredText(req.streamId);
      if (!scopedAgentSessionStreams.has(streamId)) {
        return { closed: false };
      }
      scopedAgentSessionStreams.delete(streamId);
      return host.agentSessionStreamClose(req);
    },
  });

  const invalidateResources = (): Promise<void> => {
    resourceGeneration += 1;
    return runBoundedFormalHostOperation(async () => {
      invalidationInFlight ??= (async () => {
        const streams = [...pullStreams.entries()];
        const agentSessionIds = [...scopedAgentSessionStreams];
        const reads = [...assetReads];
        const writes = [...assetWrites];
        const artifactStreams = [...scopedArtifactWrites];
        scopedArtifactWrites.clear();
        const transcriptions = [...voiceTranscriptions];
        const realmChannels = [...realmRealtimeChannels.values()];
        const aiSessions = [...aiRealtimeSessions.values()];
        const visualSessions = [...videoSessions.values()];
        const activePresentations = [...presentations.values()];
        const agentSessions = [...agentRealtimeSessions.values()];
        pullStreams.clear();
        scopedAgentSessionStreams.clear();
        assetReads.clear();
        assetWrites.clear();
        voiceTranscriptions.clear();
        realmRealtimeChannels.clear();
        aiRealtimeSessions.clear();
        videoSessions.clear();
        presentations.clear();
        agentRealtimeSessions.clear();
        const closes = [
          ...takeElectronLocalAppCommandClosers(scopedHost, closeHost),
          ...streams.map(([streamId, kind]) => () => {
            if (kind === 'text-turn') return closeHost.textTurnStreamClose({ streamId });
            if (kind === 'scenario-job') return closeHost.scenarioJobStreamClose({ streamId });
            if (kind === 'conversation') return closeHost.conversationStreamClose({ streamId });
            return closeHost.realtimeStreamClose({ streamId });
          }),
          ...agentSessionIds.map((streamId) => () => closeHost.agentSessionStreamClose({ streamId })),
          ...reads.map((streamId) => () => closeHost.assetReadClose({ streamId })),
          ...writes.map((streamId) => () => closeHost.assetWriteAbort({ streamId })),
          ...artifactStreams.map((streamId) => () => closeHost.artifactUploadStream({ action: 'abort', streamId })),
          ...transcriptions.map((requestId) => () => closeHost.conversationVoiceTranscribe({ action: 'cancel', requestId })),
        ];
        const sessionReleases = [
          ...realmChannels.map(record => async () => {
            try { await closeHost.realmRealtimeChannelClose(record); }
            catch (error) {
              // @nimi-authority: rule.nimi.runtime.protected-session.r016
              // Runtime revokes the old session's owned channels before rejecting
              // later calls after an account change. This is cleanup of a captured
              // old handle, not permission to replay work in the new account.
              if (!(error instanceof NimiElectronDesktopControlHostError
                && ['REALM_NOT_FOUND', 'LOCAL_APP_ACCOUNT_CHANGED', 'LOCAL_APP_SESSION_REVOKED'].includes(error.reasonCode))) throw error;
            }
          }),
          ...aiSessions.map((record) => () => closeHost.aiRealtimeClose(record)),
          ...visualSessions.map((record) => () => closeHost.videoSessionClose(record)),
          ...activePresentations.map(record => () => closeHost.visualSessionClose(record)),
          ...agentSessions.map((record) => () => closeHost.agentRealtimeClose(record)),
        ];
        for (const close of closes) pendingCloses.add(close);
        for (const release of sessionReleases) pendingCloses.add(async () => {
          try { await release(); }
          catch (error) {
            if (error instanceof NimiElectronDesktopControlHostError && error.reasonCode === 'runtime-service-unavailable') {
              throw new RealtimeReleaseUnavailableError();
            }
            throw error;
          }
        });
        const results = await Promise.allSettled([...pendingCloses].map(async close => {
          await close();
          pendingCloses.delete(close);
        }));
        requireFormalCleanup(results, 'formal-app-resource-cleanup-failed');
      })().finally(() => {
        invalidationInFlight = undefined;
      });
      return invalidationInFlight;
    }).then(() => undefined);
  };

  async function shutdownScope(): Promise<void> {
    disposed = true;
    try { await invalidateResources(); }
    catch (cause) {
      if (cause instanceof RealtimeReleaseUnavailableError) throw cause;
      throw new Error('formal-app-critical-cleanup-failed', { cause });
    }
    onDispose();
  }

  const scope: NimiElectronFormalAppLocalHostResourceScope = Object.freeze({
    host: scopedHost,
    invalidateResources,
    dispose: () => logFormalDisposalFailure(shutdownScope(), 'formal App sender scope disposal'),
    shutdown: shutdownScope,
  });
  return scope;
}

class RealtimeReleaseUnavailableError extends Error {
  constructor() { super('formal-app-runtime-release-unavailable'); }
}

function requireFormalCleanup(results: PromiseSettledResult<unknown>[], message: string): void {
  const failures = results.filter(result => result.status === 'rejected');
  if (failures.length === 0) return;
  if (failures.every(failure => failure.reason instanceof RealtimeReleaseUnavailableError)) throw failures[0].reason;
  throw new Error(message);
}

async function logFormalDisposalFailure(cleanup: Promise<void>, operation: string): Promise<void> {
  try {
    await cleanup;
  } catch (error) {
    console.warn(`[electron:formal-app] ${operation} did not settle cleanly: ${describeFormalHostError(error)}`);
  }
}

function describeFormalHostError(value: unknown): string {
  return value instanceof Error && value.message.trim()
    ? value.message.trim()
    : String(value ?? 'unknown-error');
}

async function runBoundedFormalHostOperation<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  timeoutMs = FORMAL_SESSION_RENEW_TIMEOUT_MS,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new NimiElectronLocalAppHostError('runtime-service-unavailable', true));
    }, timeoutMs);
    timer.unref?.();
  });
  try {
    return await Promise.race([operation(controller.signal), timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

// @nimi-authority: rule.nimi.runtime.protected-session.r017
function wrapFormalHost(
  host: FormalAppHostOperations,
  invalidateResources: () => Promise<void>,
  rebindSession: () => Promise<void>,
  trackOperation: FormalOperationTracker,
  onSessionInvalidated?: () => void,
): FormalAppHostOperations {
  let sessionRevision = 0;
  let renewalInFlight: Promise<void> | undefined;
  let invalidated = false;
  const renewAfter = async (observedRevision: number): Promise<void> => {
    if (sessionRevision !== observedRevision) return;
    renewalInFlight ??= formalCall(async () => {
      if (!invalidated) {
        sessionRevision += 1;
        invalidated = true;
        await invalidateResources();
      }
      await rebindSession();
      invalidated = false;
    }).catch((error: unknown) => {
      // Retain the first failed technical recovery reason before later
      // business calls hit the invalidated gate. Never log error messages,
      // metadata, App/account selectors, payloads or credentials.
      const reasonCode = error instanceof NimiElectronLocalAppHostError
        && FORMAL_REBIND_DIAGNOSTIC_REASONS.has(error.reasonCode)
        ? error.reasonCode : 'runtime-operation-failed';
      console.warn('[nimi-shell] formal App session rebind failed', { reasonCode });
      throw error;
    }).finally(() => {
      renewalInFlight = undefined;
    });
    await renewalInFlight;
  };
  return Object.freeze(Object.fromEntries(
    Object.entries(host).map(([name, operation]) => [
      name,
      async (...args: unknown[]) => {
        // Track only the underlying invocation. Remove the failed promise
        // before its catch requests Rebind, so the drain cannot await itself.
        const invoke = () => trackOperation(() => formalCall(async () => Promise.resolve(Reflect.apply(operation, host, args))));
        if (renewalInFlight || invalidated) {
          if (name !== 'sessionStatus') throw new NimiElectronLocalAppHostError('session-invalid', false);
          await (renewalInFlight ?? renewAfter(sessionRevision));
        }
        const observedRevision = sessionRevision;
        let result: unknown;
        try {
          result = await invoke();
        } catch (error) {
          if (!isFormalSessionInvalid(error) || observedRevision !== sessionRevision) throw error;
          const renewal = renewAfter(observedRevision);
          if (name !== 'sessionStatus') onSessionInvalidated?.();
          try { await renewal; }
          catch (rebindError) {
            if (name === 'sessionStatus') throw rebindError;
            throw error;
          }
          if (FORMAL_SESSION_RETRY_SAFE_METHODS.has(name as keyof NimiElectronLocalAppHost)) {
            return invoke();
          }
          // Both reads and writes remain tied to their original scope.
          throw error;
        }
        if (observedRevision !== sessionRevision) throw new NimiElectronLocalAppHostError('session-invalid', false);
        return result;
      },
    ]),
  )) as FormalAppHostOperations;
}

// Business reads and subscriptions are scoped to their original caller too.
// Only a technical readiness probe may complete across a replacement scope.
const FORMAL_SESSION_RETRY_SAFE_METHODS: ReadonlySet<keyof NimiElectronLocalAppHost> = new Set(['sessionStatus']);

const FORMAL_REBIND_DIAGNOSTIC_REASONS: ReadonlySet<string> = new Set([
  'session-invalid', 'revoked', 'presence-expired', 'runtime-unauthenticated', 'account-changed',
  'local-app-snapshot-unavailable', 'local-app-access-denied', 'local-app-operation-unavailable',
  'local-app-owner-unavailable', 'runtime-service-unavailable', 'runtime-service-untrusted',
  'contract-invalid', 'timeout', 'canceled',
]);

function isFormalSessionInvalid(error: unknown): error is NimiElectronLocalAppHostError {
  return error instanceof NimiElectronLocalAppHostError && [
    'session-invalid', 'revoked', 'presence-expired', 'runtime-unauthenticated', 'account-changed',
  ].includes(error.reasonCode);
}

function bundledAppIdForProfile(
  profile: Exclude<FormalAppProfile, 'desktop'>,
): 'nimi.avatar' | 'nimi.zhiyu' {
  if (profile === 'avatar') return 'nimi.avatar';
  return 'nimi.zhiyu';
}

function profileTransport(
  control: NimiElectronDesktopControlHost,
  profile: FormalAppProfile,
  onSessionActive: () => void,
  trackOperation: FormalOperationTracker,
  trackStream: FormalStreamTracker,
): Parameters<typeof createNimiHostRuntimeTypedClient>[0] {
  const unary = profile !== 'desktop'
    ? (request: Parameters<NimiElectronDesktopControlHost['accountProductUnary']>[0]) => control.bundledAppUnary({ ...request, appId: bundledAppIdForProfile(profile) })
    : (request: Parameters<NimiElectronDesktopControlHost['accountProductUnary']>[0]) => control.accountProductUnary(request);
  const serverStream = profile !== 'desktop'
    ? (request: Parameters<NimiElectronDesktopControlHost['accountProductServerStream']>[0]) => control.bundledAppServerStream({ ...request, appId: bundledAppIdForProfile(profile) })
    : (request: Parameters<NimiElectronDesktopControlHost['accountProductServerStream']>[0]) => control.accountProductServerStream(request);
  return {
    async unary(request) {
      const codec = getHostRuntimeWireCodec(request.methodId);
      const response = await trackOperation(() => unary({
        methodId: request.methodId,
        requestBytes: codec.encodeRequest(request.body),
        timeoutMs: request.timeoutMs,
        signal: request.signal,
      }));
      const decoded = codec.decodeResponse(response);
      onSessionActive();
      return decoded as never;
    },
    async clientStream(request) {
      const codec = getHostRuntimeWireCodec(request.methodId);
      const response = await trackOperation(async () => {
        const requestFrames: Uint8Array[] = [];
        for await (const frame of request.body) requestFrames.push(codec.encodeRequest(frame));
        request.signal?.throwIfAborted();
        const input = { methodId: request.methodId, requestFrames, timeoutMs: request.timeoutMs ?? 120_000 };
        return profile === 'desktop' ? control.accountProductClientStream(input)
          : control.bundledAppClientStream({ ...input, appId: bundledAppIdForProfile(profile) });
      });
      onSessionActive();
      return codec.decodeResponse(response) as never;
    },
    serverStream(request) {
      const codec = getHostRuntimeWireCodec(request.methodId);
      const stream = serverStream({
        methodId: request.methodId,
        requestBytes: codec.encodeRequest(request.body),
        timeoutMs: request.timeoutMs,
      });
      trackStream(stream);
      // Native Open/Close settlement belongs to the stream even if nobody
      // pulls the lazy iterator, or its local caller has already been aborted.
      const cancel = () => stream.cancel();
      const release = () => request.signal?.removeEventListener('abort', cancel);
      request.signal?.addEventListener('abort', cancel, { once: true });
      void stream.closed.then(release, release);
      if (request.signal?.aborted) cancel();
      return decodeServerStream(stream, codec.decodeResponse, request.signal) as never;
    },
  };
}

async function* decodeServerStream(
  stream: RuntimeGrpcBridgeStream,
  decode: (bytes: Uint8Array) => unknown,
  signal?: AbortSignal,
): AsyncIterable<unknown> {
  const queue: Array<{ value?: Uint8Array; error?: unknown; done?: true }> = [];
  let wake: (() => void) | undefined;
  const push = (entry: { value?: Uint8Array; error?: unknown; done?: true }) => {
    queue.push(entry);
    wake?.();
    wake = undefined;
  };
  const abort = () => {
    stream.cancel();
    // The native cancel surface is void and need not emit onEnd. Wake the
    // local pull so invalidation can finish draining its old Host invocation.
    queue.length = 0;
    push({ done: true });
  };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    if (signal?.aborted) {
      abort();
    } else {
      stream.start({
        onData: (value) => push({ value }),
        onError: (error) => push({ error }),
        onEnd: () => push({ done: true }),
      });
    }
    while (true) {
      if (queue.length === 0) await new Promise<void>((resolve) => { wake = resolve; });
      const next = queue.shift();
      if (!next) continue;
      if (next.error) throw next.error;
      if (next.done) return;
      if (next.value) yield decode(next.value);
    }
  } finally {
    signal?.removeEventListener('abort', abort);
    stream.cancel();
  }
}

function requiredAsset(value: LocalAppAssetRecord | undefined): LocalAppAssetRecord {
  if (!value) throw new NimiElectronLocalAppHostError('contract-invalid', false);
  return value;
}

function projectFormalAsset(asset: LocalAppAssetRecord): NimiElectronLocalAppRecord {
  return {
    relativePath: asset.relativePath,
    mediaType: asset.mediaType || null,
    sizeBytes: safeFormalInteger(asset.sizeBytes),
    sha256: asset.sha256,
    createdAt: formalTimestamp(asset.createdAt),
    updatedAt: formalTimestamp(asset.updatedAt),
  };
}

function safeFormalInteger(value: unknown): number {
  const number = typeof value === 'string' && /^(0|[1-9][0-9]*)$/u.test(value)
    ? Number(value)
    : value;
  if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 0) {
    throw new NimiElectronLocalAppHostError('contract-invalid', false);
  }
  return number;
}

function formalTimestamp(
  value: { readonly seconds: string; readonly nanos: number } | undefined,
): string {
  if (!value || !/^-?(0|[1-9][0-9]*)$/u.test(value.seconds)
    || !Number.isInteger(value.nanos) || value.nanos < 0 || value.nanos >= 1_000_000_000) {
    throw new NimiElectronLocalAppHostError('contract-invalid', false);
  }
  const milliseconds = Number(BigInt(value.seconds) * 1_000n + BigInt(Math.floor(value.nanos / 1_000_000)));
  if (!Number.isSafeInteger(milliseconds)) {
    throw new NimiElectronLocalAppHostError('contract-invalid', false);
  }
  const projected = new Date(milliseconds);
  if (!Number.isFinite(projected.valueOf())) {
    throw new NimiElectronLocalAppHostError('contract-invalid', false);
  }
  return projected.toISOString();
}

async function invokeFormalRealm(
  runtime: Pick<ReturnType<typeof createNimiHostRuntimeTypedClient>, 'invokeRealmUnary'>,
  methodId: string,
  request: NimiElectronLocalAppRecord,
): Promise<NimiElectronLocalAppRecord[string] | readonly NimiElectronLocalAppRecord[]> {
  const response = await runtime.invokeRealmUnary({
    methodId,
    realmBaseUrl: '',
    requestJson: JSON.stringify(request),
    timeoutMs: 30_000,
  });
  if (!response.accepted) {
    throw new NimiElectronLocalAppHostError(
      formalRealmReason(response.reasonCode, response.accountReasonCode),
      response.reasonCode === ReasonCode.REALM_UNAVAILABLE
        || response.reasonCode === ReasonCode.REALM_RATE_LIMITED
        || response.reasonCode === ReasonCode.REALM_OPERATION_FAILED,
    );
  }
  if (response.reasonCode !== ReasonCode.ACTION_EXECUTED
    || response.accountReasonCode !== AccountReasonCode.ACTION_EXECUTED
    || response.productionInert
    || response.httpStatus < 200
    || response.httpStatus >= 300
    || response.errorMessage) {
    throw new NimiElectronLocalAppHostError('contract-invalid', false);
  }
  try {
    return jsonProjection(JSON.parse(response.responseJson || '{}')) as
      NimiElectronLocalAppRecord[string] | readonly NimiElectronLocalAppRecord[];
  } catch (error) {
    if (error instanceof NimiElectronLocalAppHostError) throw error;
    throw new NimiElectronLocalAppHostError('contract-invalid', false);
  }
}

function formalRealmReason(reason: ReasonCode, accountReason: AccountReasonCode): string {
  if (reason === ReasonCode.LOCAL_APP_OPERATION_UNAVAILABLE
    || reason === ReasonCode.LOCAL_APP_OPERATION_UNSUPPORTED) return 'capability-unavailable';
  if (reason === ReasonCode.PROTOCOL_ENVELOPE_INVALID
    || reason === ReasonCode.REALM_REQUEST_REJECTED) return 'invalid-input';
  if (reason === ReasonCode.APP_MESSAGE_PAYLOAD_TOO_LARGE) return 'request-too-large';
  if (reason === ReasonCode.AUTH_TOKEN_INVALID
    || reason === ReasonCode.LOCAL_APP_PROCESS_MISMATCH
    || reason === ReasonCode.LOCAL_APP_SESSION_REVOKED
    || reason === ReasonCode.LOCAL_APP_ACCOUNT_CHANGED
    || reason === ReasonCode.LOCAL_APP_SNAPSHOT_UNAVAILABLE) return 'session-invalid';
  if (reason === ReasonCode.PRINCIPAL_UNAUTHORIZED
    || reason === ReasonCode.APP_SCOPE_FORBIDDEN
    || reason === ReasonCode.LOCAL_APP_ACCESS_DENIED) return 'access-denied';
  if (reason === ReasonCode.LOCAL_APP_OWNER_UNAVAILABLE) return 'owner-authority-missing';
  if (reason === ReasonCode.REALM_NOT_FOUND) return 'not-found';
  if (reason === ReasonCode.REALM_CONFLICT) return 'content-conflict';
  if (reason === ReasonCode.REALM_RATE_LIMITED) return 'rate-limited';
  if (reason === ReasonCode.REALM_CONTRACT_INVALID) {
    return accountReason === AccountReasonCode.BROKER_RESPONSE_TOO_LARGE
      ? 'response-too-large'
      : 'contract-invalid';
  }
  if (reason === ReasonCode.REALM_UNAVAILABLE) return 'realm-unavailable';
  if (reason === ReasonCode.REALM_OPERATION_FAILED) return 'upstream-failed';
  return 'runtime-service-untrusted';
}

function formalAIConfigOverwriteInput(record: NimiElectronLocalAppRecord): Record<string, unknown> {
  if (!Array.isArray(record.capabilities)) return { ...record };
  return {
    ...record,
    capabilities: record.capabilities.map((entry) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry;
      const intent = entry as Record<string, unknown>;
      const route = intent.route;
      if (!route || typeof route !== 'object' || Array.isArray(route)) return entry;
      const routeRecord = route as Record<string, unknown>;
      if (routeRecord.oneofKind !== 'cloud') return entry;
      const cloud = routeRecord.cloud;
      if (!cloud || typeof cloud !== 'object' || Array.isArray(cloud)) return entry;
      const cloudRecord = cloud as Record<string, unknown>;
      if (!cloudRecord.target || typeof cloudRecord.target !== 'object' || Array.isArray(cloudRecord.target)) return entry;
      return {
        ...intent,
        route: {
          oneofKind: 'cloud',
          cloud: {
            ...cloudRecord,
            target: toRuntimeCloudModelTarget(cloudRecord.target as never, () => {
              throw new NimiElectronLocalAppHostError('invalid-payload', false);
            }),
          },
        },
      };
    }),
  };
}

async function formalCall<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof NimiElectronLocalAppHostError) throw error;
    if (error instanceof NimiElectronDesktopControlHostError) {
      throw new NimiElectronLocalAppHostError(
        formalLocalAppReasonCode(error.reasonCode),
        error.retryable,
        error.reasonMetadata,
        error.diagnostic,
      );
    }
    const record = error && typeof error === 'object' ? error as Record<string, unknown> : {};
    const reasonCode = typeof record.reasonCode === 'string' ? record.reasonCode : 'runtime-service-untrusted';
    const retryable = typeof record.retryable === 'boolean' ? record.retryable : false;
    const message = typeof record.message === 'string' ? record.message : '';
    const diagnostic = readNimiExecutionDiagnostic(record.diagnostic);
    const projectionMatch = reasonCode === 'SDK_LOCAL_APP_PROJECTION_INVALID'
      ? /^Host-injected local-app carrier returned an invalid ([A-Za-z0-9 ._-]{1,120}) projection\.$/u.exec(message)
      : null;
    throw new NimiElectronLocalAppHostError(
      reasonCode,
      retryable,
      projectionMatch ? { projection: projectionMatch[1] } : {},
      diagnostic,
    );
  }
}

// Caller aborts and caller deadlines keep the Host-level execute contract
// shared with the protected local-app Host; the session stays usable.
function formalScenarioExecuteError(error: unknown): unknown {
  const reasonCode = error && typeof error === 'object'
    ? (error as { readonly reasonCode?: unknown }).reasonCode
    : undefined;
  if (reasonCode === 'OPERATION_ABORTED') return new NimiElectronLocalAppHostError('canceled', false);
  if (reasonCode === 'OPERATION_TIMEOUT') return new NimiElectronLocalAppHostError('timeout', true);
  return error;
}

function formalLocalAppReasonCode(reasonCode: string): string {
  switch (reasonCode) {
    case 'RESOURCE_EXHAUSTED': return 'resource-exhausted';
    case 'AI_AUDIO_INPUT_TOO_LARGE': return 'ai-audio-input-too-large';
    case 'AI_JOB_CAPACITY_EXCEEDED': return 'ai-job-capacity-exceeded';
    case 'AI_PROVIDER_RATE_LIMITED': return 'ai-provider-rate-limited';
    case 'AGENT_PRESENTATION_REVISION_CONFLICT': return 'agent-presentation-revision-conflict';
    case 'AGENT_PRESENTATION_ASSET_TYPE_INVALID': return 'agent-presentation-asset-type-invalid';
    case 'AGENT_PRESENTATION_ASSET_TOO_LARGE': return 'agent-presentation-asset-too-large';
    case 'AGENT_PRESENTATION_ASSET_STRUCTURE_INVALID': return 'agent-presentation-asset-structure-invalid';
    case 'AGENT_PRESENTATION_ASSET_DEPENDENCY_MISSING': return 'agent-presentation-asset-dependency-missing';
    case 'AGENT_PRESENTATION_ASSET_INTEGRITY_MISMATCH': return 'agent-presentation-asset-integrity-mismatch';
    case 'AGENT_PRESENTATION_BACKEND_INCOMPATIBLE': return 'agent-presentation-backend-incompatible';
    case 'AGENT_PRESENTATION_ASSET_NOT_VALIDATED': return 'agent-presentation-asset-not-validated';
    case 'AI_INPUT_LIMIT_EXCEEDED': return 'ai-input-limit-exceeded';
    case 'LOCAL_APP_SESSION_REVOKED': return 'revoked';
    case 'LOCAL_APP_PRESENCE_EXPIRED': return 'presence-expired';
    case 'LOCAL_APP_ACCOUNT_CHANGED': return 'account-changed';
    case 'LOCAL_APP_SNAPSHOT_UNAVAILABLE': return 'local-app-snapshot-unavailable';
    case 'LOCAL_APP_ACCESS_DENIED': return 'local-app-access-denied';
    case 'LOCAL_APP_OPERATION_UNAVAILABLE': return 'local-app-operation-unavailable';
    case 'LOCAL_APP_OWNER_UNAVAILABLE': return 'local-app-owner-unavailable';
    case 'AI_MEDIA_IDEMPOTENCY_CONFLICT': return 'ai-media-idempotency-conflict';
    case 'AI_MUSIC_RECOVERY_CAPACITY_EXCEEDED': return 'ai-music-recovery-capacity-exceeded';
    default: return reasonCode;
  }
}

function projectFormalSession(response: OpenLocalAppSessionResponse): NimiElectronLocalAppRecord {
  if (response.state !== LocalAppSessionState.READY || response.reasonCode !== ReasonCode.ACTION_EXECUTED) {
    throw new NimiElectronLocalAppHostError('contract-invalid', false);
  }
  if (!response.features) throw new NimiElectronLocalAppHostError('contract-invalid', false);
  const { modelSettings, localAgents, agentManagement } = response.features;
  const features = { modelSettings, localAgents, agentManagement };
  if (response.currentUser && response.currentUserReasonCode === ReasonCode.ACTION_EXECUTED) {
    return {
      state: 'ready',
      reasonCode: 'action-executed',
      retryable: false,
      features,
      currentUser: {
        state: 'ready',
        value: {
          handle: requiredText(response.currentUser.handle),
          displayName: requiredText(response.currentUser.displayName),
          avatarUrl: response.currentUser.avatarUrl ?? null,
        },
        reasonCode: 'action-executed',
        retryable: false,
      },
    };
  }
  if (!response.currentUser
    && response.currentUserReasonCode === ReasonCode.CURRENT_USER_DISPLAY_UNAVAILABLE) {
    return {
      state: 'ready',
      reasonCode: 'action-executed',
      retryable: false,
      features,
      currentUser: {
        state: 'unavailable',
        value: null,
        reasonCode: 'current-user-display-unavailable',
        retryable: true,
      },
    };
  }
  throw new NimiElectronLocalAppHostError('contract-invalid', false);
}

function storageDocument(bytes: Uint8Array, size: string): NimiElectronLocalAppRecord {
  return {
    value: JSON.parse(new TextDecoder().decode(bytes)) as NimiElectronLocalAppRecord[string],
    sizeBytes: Number(size),
  };
}

function finishReason(value: FinishReason): 'stop' | 'length' | 'content-filter' {
  if (value === FinishReason.STOP) return 'stop';
  if (value === FinishReason.LENGTH) return 'length';
  if (value === FinishReason.CONTENT_FILTER) return 'content-filter';
  throw new NimiElectronLocalAppHostError('contract-invalid', false);
}

function requiredText(value: unknown): string {
  const normalized = typeof value === 'string' ? value.trim() : '';
  if (!normalized) throw new NimiElectronLocalAppHostError('invalid-input', false);
  return normalized;
}

function exactFormalText(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value || value.length > 512) {
    throw new NimiElectronLocalAppHostError('invalid-input', false);
  }
  return value;
}

function formalExactKeys(record: NimiElectronLocalAppRecord, keys: readonly string[]): boolean {
  return JSON.stringify(Object.keys(record).sort()) === JSON.stringify([...keys].sort());
}

// Media artifacts keep exact byte views on the carrier. Small bounded protocol
// bytes on other streams (realtime frames, continuity) stay JSON arrays.
function mediaByteProjection(value: unknown): NimiElectronLocalAppRecord[string] {
  if (isNimiLocalAppByteView(value)) return exactNimiLocalAppBytes(value);
  if (Array.isArray(value)) return value.map(mediaByteProjection);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, entry]) => [key, mediaByteProjection(entry)]),
    );
  }
  return jsonProjection(value);
}

function realtimeSdkAppend(record: NimiElectronLocalAppRecord) {
  const value = record.input;
  if (!value || typeof value !== 'object' || Array.isArray(value) || value instanceof Uint8Array) {
    throw new NimiElectronLocalAppHostError('contract-invalid', false);
  }
  const input = value as NimiElectronLocalAppRecord;
  if (input.type !== 'audio-frame') return record;
  const frame = input.frame;
  if (!Array.isArray(frame) || frame.length === 0 || frame.length > 64 * 1024
    || frame.some((byte) => !Number.isInteger(byte) || Number(byte) < 0 || Number(byte) > 255)) {
    throw new NimiElectronLocalAppHostError('contract-invalid', false);
  }
  // Shell JSON is decoded once before entering the typed SDK API.
  return { ...record, input: { ...input, frame: Uint8Array.from(frame as number[]) } };
}

function jsonProjection(value: unknown): NimiElectronLocalAppRecord[string] {
  if (value instanceof Uint8Array) return Array.from(value);
  if (Array.isArray(value)) return value.map(jsonProjection);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, entry]) => [key, jsonProjection(entry)]),
    );
  }
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  throw new NimiElectronLocalAppHostError('contract-invalid', false);
}

function pullSource(subscription: {
  readonly events: AsyncIterable<unknown>;
  readonly cancel: () => Promise<void>;
}): AsyncIterable<unknown> & { readonly cancel: () => Promise<void> } {
  return {
    [Symbol.asyncIterator]: () => subscription.events[Symbol.asyncIterator](),
    cancel: subscription.cancel,
  };
}
