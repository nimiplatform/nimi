import assert from 'node:assert/strict';
import test from 'node:test';
import { BinaryWriter, WireType } from '@protobuf-ts/runtime';

import {
  CloudModelTargetSource,
  TextReplayExecutionMode,
  type CapabilityProfile,
} from './core-generated/runtime-protobuf/runtime/v1/capability_configuration.js';
import {
  ExecutionDiagnostic as RuntimeExecutionDiagnostic,
  ImageControlType,
  InputCleanupState,
  MediaCarrierMode,
  MediaInputRole,
  MediaKind,
  ReasonCode as RuntimeReasonCode,
  RejectionLayer,
  ToolChoiceMode,
  ToolSpecKind,
  VerificationState,
} from './core-generated/runtime-protobuf/runtime/v1/common.js';
import {
  ExecutionInterruption as RuntimeExecutionInterruption,
  ExecutionInterruptionCause,
  ExecutionResubmitDisposition,
  ExecutionMode,
  ScenarioJobStatus,
  ScenarioType,
} from './core-generated/runtime-protobuf/runtime/v1/ai.js';
import {
  VoiceAssetPersistence,
  VoiceAssetStatus,
  VoiceCreationSource,
  VoiceReferenceKind,
} from './core-generated/runtime-typed-client.js';
import { ConnectorModelListMode } from './core-generated/runtime-protobuf/runtime/v1/connector.js';
import {
  createNimiCloudAIConfigCapabilityIntent,
  parseNimiPortableAIProfile,
  projectCapabilityProfile,
  projectPlainCapabilityProfile,
  toRuntimeCloudModelTarget,
} from './core/ai/index.js';
import {
  createNimiLocalAppAIConsumptionClient,
  createNimiLocalAppAIConsumptionRuntimeClient,
  createNimiLocalAppRuntimeScenarioJobClient,
  type NimiLocalAppAIConsumptionRuntime,
  type NimiLocalAppStandardShell,
} from './core/app/index.js';
import {
  buildNimiRuntimeGenerationSubmitRequest,
  createNimiImageGenerationScenario,
  createNimiSpeechTranscriptionScenario,
  runNimiRuntimeImageGeneration,
} from './features/generation/index.js';
import {
  createNimiRuntimeConnectorInventoryClient,
  RuntimeElectronIpcTransportError,
  runNimiRuntimeScenarioJob,
  type NimiRuntimeScenarioJobClient,
} from './runtime/index.js';
import { normalizeServiceError } from './runtime/node-grpc-errors.js';
import {
  createNimiError,
  parseNimiRejectionLayer,
  readNimiExecutionDiagnostic,
  ReasonCode,
  type NimiExecutionDiagnostic,
} from './types/index.js';

function encodeAny(typeUrl: string, value: Uint8Array): Uint8Array {
  const writer = new BinaryWriter();
  writer.tag(1, WireType.LengthDelimited).string(typeUrl);
  writer.tag(2, WireType.LengthDelimited).bytes(value);
  return writer.finish();
}

function encodeErrorInfo(
  reason: string,
  domain: string,
  metadata: Record<string, string>,
): Uint8Array {
  const writer = new BinaryWriter();
  writer.tag(1, WireType.LengthDelimited).string(reason);
  writer.tag(2, WireType.LengthDelimited).string(domain);
  for (const [key, value] of Object.entries(metadata)) {
    const entry = new BinaryWriter();
    entry.tag(1, WireType.LengthDelimited).string(key);
    entry.tag(2, WireType.LengthDelimited).string(value);
    writer.tag(3, WireType.LengthDelimited).bytes(entry.finish());
  }
  return writer.finish();
}

function encodeGoogleRpcStatus(code: number, message: string, details: Uint8Array[]): Buffer {
  const writer = new BinaryWriter();
  writer.tag(1, WireType.Varint).int32(code);
  writer.tag(2, WireType.LengthDelimited).string(message);
  for (const detail of details) {
    writer.tag(3, WireType.LengthDelimited).bytes(detail);
  }
  return Buffer.from(writer.finish());
}

const GRPC_MOCK = {
  status: {
    OK: 0,
    CANCELLED: 1,
    UNKNOWN: 2,
    INVALID_ARGUMENT: 3,
    DEADLINE_EXCEEDED: 4,
    NOT_FOUND: 5,
    ALREADY_EXISTS: 6,
    PERMISSION_DENIED: 7,
    RESOURCE_EXHAUSTED: 8,
    FAILED_PRECONDITION: 9,
    ABORTED: 10,
    OUT_OF_RANGE: 11,
    UNIMPLEMENTED: 12,
    INTERNAL: 13,
    UNAVAILABLE: 14,
    DATA_LOSS: 15,
    UNAUTHENTICATED: 16,
  },
} as unknown as typeof import('@grpc/grpc-js');

function minimalAIShell(
  overrides: Partial<NimiLocalAppStandardShell['ai']['scenarioJobs']> = {},
): NimiLocalAppStandardShell['ai'] {
  const unavailable = () => Promise.reject(Object.assign(new Error('unavailable'), {
    reasonCode: 'local-app-owner-unavailable',
    retryable: false,
  }));
  return {
    text: {
      generateCandidate: unavailable,
      streamTurn: unavailable,
    },
    scenario: { execute: unavailable },
    scenarioJobs: {
      submit: unavailable,
      get: unavailable,
      subscribe: unavailable,
      cancel: unavailable,
      ...overrides,
    },
    artifacts: { read: unavailable, upload: unavailable, uploadStream: unavailable },
    voiceAssets: { list: unavailable, delete: unavailable },
    visualSessions: { waitForEnd: unavailable, open: unavailable, append: unavailable, interrupt: unavailable, close: unavailable },
    videoSessions: { open: unavailable, submitFrame: unavailable, read: unavailable, close: unavailable },
    realtime: {
      open: unavailable,
      appendInput: unavailable,
      submitOwnerControl: unavailable,
      subscribe: unavailable,
      interruptOutput: unavailable,
      close: unavailable,
    },
  } as unknown as NimiLocalAppStandardShell['ai'];
}

test('MediaInputItem[] multi-ref image generation supports 1, 2, 3+, and 15+ ordered images plus mask and control without 2..=14 clamp', async () => {
  for (const count of [1, 2, 3, 15]) {
    const refItems = Array.from({ length: count }, (_, index) => ({
      role: 'reference' as const,
      mediaKind: 'image' as const,
      ref: { artifactId: `ref-ordered-${index}` },
    }));
    const inputs = [
      ...refItems,
      { role: 'mask' as const, mediaKind: 'image' as const, ref: { artifactId: 'mask-layer-1' } },
      {
        role: 'control' as const,
        mediaKind: 'image' as const,
        ref: { httpsUrl: 'https://assets.example.test/canny.png' },
        attributes: { controlType: 'canny' as const, strength: 0.75 },
      },
    ];

    const scenario = createNimiImageGenerationScenario({
      kind: 'image',
      prompt: 'multi-ref portrait',
      inputs,
    });
    const request = buildNimiRuntimeGenerationSubmitRequest(
      { appId: 'app.unified.test' },
      {
        scenario,
        requestId: `req-img-${count}`,
        idempotencyKey: `idem-img-${count}`,
      },
    );

    assert.equal(request.spec?.spec.oneofKind, 'imageGenerate');
    if (request.spec?.spec.oneofKind !== 'imageGenerate') assert.fail('expected imageGenerate');
    const wire = request.spec.spec.imageGenerate;
    assert.equal(wire.inputs.length, count + 2);
    for (let index = 0; index < count; index++) {
      assert.equal(wire.inputs[index]!.role, MediaInputRole.REFERENCE);
      assert.equal(wire.inputs[index]!.mediaKind, MediaKind.IMAGE);
      assert.deepEqual(wire.inputs[index]!.ref?.source, {
        oneofKind: 'artifactId',
        artifactId: `ref-ordered-${index}`,
      });
    }
    assert.equal(wire.inputs[count]!.role, MediaInputRole.MASK);
    assert.deepEqual(wire.inputs[count]!.ref?.source, {
      oneofKind: 'artifactId',
      artifactId: 'mask-layer-1',
    });
    assert.equal(wire.inputs[count + 1]!.role, MediaInputRole.CONTROL);
    assert.equal(wire.inputs[count + 1]!.attributes?.controlType, ImageControlType.CANNY);
    assert.equal(wire.inputs[count + 1]!.attributes?.strength, 0.75);

    // Round-trip through LocalApp Runtime ScenarioJob adapter & protected shell
    const captured: unknown[] = [];
    const outputArtifact = {
      artifactId: `out-img-${count}`,
      mimeType: 'image/png',
      bytes: new Uint8Array(),
      sizeBytes: 12,
      sha256: 'a'.repeat(64),
      durationMs: 0,
      width: 512,
      height: 512,
      sampleRateHz: 0,
      channels: 0,
    };
    const aiClient = createNimiLocalAppAIConsumptionClient(minimalAIShell({
      async submit(spec) {
        captured.push(spec);
        return {
          job: {
            jobId: `job-img-${count}`,
            scenarioType: 'image-generate',
            status: 'completed',
            progressPercent: 100,
            progressCurrentStep: 1,
            progressTotalSteps: 1,
            reasonCode: '',
            reasonDetail: '',
            artifacts: [outputArtifact],
            traceId: 'trace-img',
            createdAt: null,
            updatedAt: null,
          },
        };
      },
      async get() {
        return {
          job: {
            jobId: `job-img-${count}`,
            scenarioType: 'image-generate',
            status: 'completed',
            progressPercent: 100,
            progressCurrentStep: 1,
            progressTotalSteps: 1,
            reasonCode: '',
            reasonDetail: '',
            artifacts: [outputArtifact],
            traceId: 'trace-img',
            createdAt: null,
            updatedAt: null,
          },
          asset: null,
          voiceReference: null,
        };
      },
    }));
    const adapter = createNimiLocalAppRuntimeScenarioJobClient(aiClient);
    await runNimiRuntimeImageGeneration({
      runtime: adapter,
      head: { appId: 'app.unified.test' },
      prompt: 'multi-ref portrait',
      inputs,
      requestId: `req-run-${count}`,
      idempotencyKey: `idem-run-${count}`,
    });
    assert.equal(captured.length, 1);
    const localSpec = captured[0] as { inputs?: readonly { role: string; ref: Record<string, unknown> }[] };
    assert.equal(localSpec.inputs?.length, count + 2);
    assert.equal(localSpec.inputs?.[0]?.ref.artifactId, 'ref-ordered-0');
    assert.equal(localSpec.inputs?.[count - 1]?.ref.artifactId, `ref-ordered-${count - 1}`);
    assert.equal(localSpec.inputs?.[count]?.role, 'mask');
    assert.equal(localSpec.inputs?.[count + 1]?.role, 'control');
  }
});

test('SpeechTranscribe maps routePolicy local-only cleanly in both generation helpers and LocalApp runtime client', async () => {
  const scenario = createNimiSpeechTranscriptionScenario({
    kind: 'speech-transcribe',
    mimeType: 'audio/wav',
    language: 'en',
    inputs: [{ role: 'source', mediaKind: 'audio', ref: { artifactId: 'audio-art-1' } }],
  });
  const submitReq = buildNimiRuntimeGenerationSubmitRequest(
    { appId: 'app.unified.test', routePolicy: 'local-only' },
    { scenario, requestId: 'req-stt-1', idempotencyKey: 'idem-stt-1' },
  );
  assert.equal(submitReq.head?.routePolicy, 1);
  assert.equal(submitReq.spec?.spec.oneofKind, 'speechTranscribe');
  if (submitReq.spec?.spec.oneofKind !== 'speechTranscribe') assert.fail('expected speechTranscribe');
  assert.equal(submitReq.spec.spec.speechTranscribe.inputs.length, 1);
  assert.equal(submitReq.spec.spec.speechTranscribe.inputs[0]?.role, MediaInputRole.SOURCE);

  const wireCalls: unknown[] = [];
  const runtime = {
    async submitLocalAppScenarioJob(request: unknown) {
      wireCalls.push(request);
      return {
        job: {
          jobId: 'stt-job-1',
          scenarioType: ScenarioType.SPEECH_TRANSCRIBE,
          status: ScenarioJobStatus.SUBMITTED,
          progressPercent: 0,
          progressCurrentStep: 0,
          progressTotalSteps: 1,
          reasonCode: RuntimeReasonCode.REASON_CODE_UNSPECIFIED,
          reasonDetail: '',
          artifacts: [],
          traceId: 'trace-stt',
        },
      };
    },
  } as unknown as NimiLocalAppAIConsumptionRuntime;
  const runtimeClient = createNimiLocalAppAIConsumptionRuntimeClient(runtime);
  await runtimeClient.scenarioJobs.submit({
    type: 'speech-transcribe',
    mimeType: 'audio/wav',
    language: 'en',
    prompt: '',
    responseFormat: '',
    inputs: [{ role: 'source', mediaKind: 'audio', ref: { artifactId: 'audio-art-1' } }],
  }, { routePolicy: 'local-only' });
  await runtimeClient.scenarioJobs.submit({
    type: 'speech-transcribe',
    mimeType: 'audio/wav',
    language: 'en',
    prompt: '',
    responseFormat: '',
    inputs: [{ role: 'source', mediaKind: 'audio', ref: { artifactId: 'audio-art-2' } }],
  });

  const firstCall = wireCalls[0] as { routePolicy: number; spec: { oneofKind: string; speechTranscribe: { inputs: unknown[] } } };
  const secondCall = wireCalls[1] as { routePolicy: number; spec: { oneofKind: string; speechTranscribe: { inputs: unknown[] } } };
  assert.equal(firstCall.routePolicy, 1);
  assert.equal(firstCall.spec.oneofKind, 'speechTranscribe');
  assert.equal(firstCall.spec.speechTranscribe.inputs.length, 1);
  assert.equal(secondCall.routePolicy, 0);
  assert.equal(secondCall.spec.oneofKind, 'speechTranscribe');
  assert.equal(secondCall.spec.speechTranscribe.inputs.length, 1);
});

test('NimiError.diagnostic projects across createNimiError, gRPC Any & ErrorInfo, Electron IPC, ScenarioJob, and preserves outcome-uncertain retryable=false', async () => {
  const diagnostic: NimiExecutionDiagnostic = {
    layer: 'upstream_or_engine',
    dialect: 'openai.images',
    field: 'inputs[2]',
    upstreamStatus: 400,
    upstreamCode: 'invalid_image_reference',
    upstreamMessage: 'Third reference image exceeds size limit',
    retryable: false,
  };
  const directError = createNimiError({
    message: 'Upstream rejected image input',
    reasonCode: ReasonCode.AI_INPUT_INVALID,
    actionHint: 'inspect_diagnostic_field',
    retryable: false,
    source: 'runtime',
    diagnostic,
  });
  assert.deepEqual(directError.diagnostic, diagnostic);
  assert.deepEqual(readNimiExecutionDiagnostic(directError), diagnostic);
  assert.equal(parseNimiRejectionLayer('REJECTION_LAYER_UPSTREAM_OR_ENGINE'), 'upstream_or_engine');
  // Single strict ExecutionDiagnostic rail rejects loose flat diagnostic_* and provider_http_status payloads.
  assert.equal(readNimiExecutionDiagnostic({
    diagnostic_layer: 'upstream_or_engine',
    diagnostic_dialect: 'openai.images',
    provider_http_status: '429',
  }), undefined);
  assert.equal(readNimiExecutionDiagnostic({
    layer: 'upstream_or_engine',
    dialect: 'openai.images',
    field: '',
    upstreamStatus: 999,
    upstreamCode: '',
    upstreamMessage: '',
    retryable: false,
  }), undefined);

  // 1. gRPC Any(ExecutionDiagnostic) binary protobuf extraction
  const protoDiagnosticBytes = RuntimeExecutionDiagnostic.toBinary({
    layer: RejectionLayer.UPSTREAM_OR_ENGINE,
    dialect: 'openai.images',
    field: 'inputs[2]',
    upstreamStatus: 429,
    upstreamCode: 'rate_limit_exceeded',
    upstreamMessage: 'Too many requests',
    retryable: true,
  });
  const grpcStatusWithAny = encodeGoogleRpcStatus(8, 'Rate limited', [
    encodeAny('type.googleapis.com/google.rpc.ErrorInfo', encodeErrorInfo('AI_PROVIDER_RATE_LIMITED', 'nimi.runtime.v1', {
      action_hint: 'retry_after_backoff',
      trace_id: 'trace-diag-any',
      retryable: 'true',
    })),
    encodeAny('type.googleapis.com/nimi.runtime.v1.ExecutionDiagnostic', protoDiagnosticBytes),
  ]);
  const mappedAny = normalizeServiceError(GRPC_MOCK, {
    name: 'ServiceError',
    message: '8 RESOURCE_EXHAUSTED',
    code: 8,
    details: 'Rate limited',
    metadata: { get: (key: string) => (key === 'grpc-status-details-bin' ? [grpcStatusWithAny] : []) },
  } as unknown as import('@grpc/grpc-js').ServiceError);
  assert.equal(mappedAny.reasonCode, 'AI_PROVIDER_RATE_LIMITED');
  assert.equal(mappedAny.retryable, true);
  assert.deepEqual(mappedAny.diagnostic, {
    layer: 'upstream_or_engine',
    dialect: 'openai.images',
    field: 'inputs[2]',
    upstreamStatus: 429,
    upstreamCode: 'rate_limit_exceeded',
    upstreamMessage: 'Too many requests',
    retryable: true,
  });

  // 2. gRPC outcome-uncertain preserves retryable=false even when diagnostic.retryable is true
  const interruptionBytes = RuntimeExecutionInterruption.toBinary({
    cause: ExecutionInterruptionCause.RUNTIME_RESTART,
    resubmitDisposition: ExecutionResubmitDisposition.OUTCOME_UNCERTAIN,
  });
  const grpcStatusUncertain = encodeGoogleRpcStatus(14, 'Upstream disconnected', [
    encodeAny('type.googleapis.com/google.rpc.ErrorInfo', encodeErrorInfo('AI_EXECUTION_INTERRUPTED', 'nimi.runtime.v1', {
      retryable: 'true',
      trace_id: 'trace-uncertain',
    })),
    encodeAny('type.googleapis.com/nimi.runtime.v1.ExecutionInterruption', interruptionBytes),
    encodeAny('type.googleapis.com/nimi.runtime.v1.ExecutionDiagnostic', protoDiagnosticBytes),
  ]);
  const mappedUncertain = normalizeServiceError(GRPC_MOCK, {
    name: 'ServiceError',
    message: '14 UNAVAILABLE',
    code: 14,
    details: 'Upstream disconnected',
    metadata: { get: (key: string) => (key === 'grpc-status-details-bin' ? [grpcStatusUncertain] : []) },
  } as unknown as import('@grpc/grpc-js').ServiceError);
  assert.equal(mappedUncertain.retryable, false);
  assert.equal(mappedUncertain.diagnostic?.layer, 'upstream_or_engine');

  // 3. Flat ErrorInfo.metadata diagnostic_* keys without typed Any(ExecutionDiagnostic) MUST NOT synthesize a diagnostic
  const grpcStatusErrorInfoOnly = encodeGoogleRpcStatus(3, 'Bad request', [
    encodeAny('type.googleapis.com/google.rpc.ErrorInfo', encodeErrorInfo('AI_INPUT_INVALID', 'nimi.runtime.v1', {
      diagnostic_layer: 'dialect_surface',
      diagnostic_dialect: 'dashscope.image',
      diagnostic_field: 'aspectRatio',
      upstream_status: '422',
      upstream_code: 'unsupported_aspect',
      upstream_message: 'Unsupported aspect ratio',
      retryable: 'false',
    })),
  ]);
  const mappedMetadata = normalizeServiceError(GRPC_MOCK, {
    name: 'ServiceError',
    message: '3 INVALID_ARGUMENT',
    code: 3,
    details: 'Bad request',
    metadata: { get: (key: string) => (key === 'grpc-status-details-bin' ? [grpcStatusErrorInfoOnly] : []) },
  } as unknown as import('@grpc/grpc-js').ServiceError);
  assert.equal(mappedMetadata.reasonCode, 'AI_INPUT_INVALID');
  assert.equal(mappedMetadata.diagnostic, undefined);

  // 4. Electron IPC error preserves diagnostic and enforces outcome-uncertain retryable=false
  const ipcError = new RuntimeElectronIpcTransportError('AI_PROVIDER_TIMEOUT', 'Timed out', undefined, {
    retryable: true,
    interruption: { cause: 'upstream-disconnect', resubmitDisposition: 'outcome-uncertain' },
    diagnostic: { ...diagnostic, retryable: true },
  });
  assert.equal(ipcError.retryable, false);
  assert.equal(ipcError.diagnostic?.upstreamStatus, 400);

  // 5. ScenarioJob.diagnostic surfaces on failure via runNimiRuntimeScenarioJob
  const jobDiagnostic = {
    layer: RejectionLayer.UPSTREAM_OR_ENGINE,
    dialect: 'llama.cpp',
    field: 'context_size',
    upstreamCode: 'context_overflow',
    upstreamMessage: 'Prompt exceeds local context window',
    retryable: false,
  };
  const failedJobClient: NimiRuntimeScenarioJobClient = {
    async submitScenarioJob() {
      return {
        job: {
          jobId: 'job-diag-fail',
          head: undefined,
          scenarioType: ScenarioType.IMAGE_GENERATE,
          executionMode: ExecutionMode.ASYNC_JOB,
          routeDecision: 0,
          modelResolved: 'local/flux',
          status: ScenarioJobStatus.FAILED,
          providerJobId: '',
          reasonCode: RuntimeReasonCode.AI_INPUT_INVALID,
          reasonDetail: 'Prompt exceeds local context window',
          retryCount: 0,
          artifacts: [],
          traceId: 'trace-job-diag',
          ignoredExtensions: [],
          progressCurrentStep: 0,
          progressTotalSteps: 1,
          progressPercent: 0,
          diagnostic: jobDiagnostic,
        },
      };
    },
    async getScenarioJob() {
      return {
        job: {
          jobId: 'job-diag-fail',
          head: undefined,
          scenarioType: ScenarioType.IMAGE_GENERATE,
          executionMode: ExecutionMode.ASYNC_JOB,
          routeDecision: 0,
          modelResolved: 'local/flux',
          status: ScenarioJobStatus.FAILED,
          providerJobId: '',
          reasonCode: RuntimeReasonCode.AI_INPUT_INVALID,
          reasonDetail: 'Prompt exceeds local context window',
          retryCount: 0,
          artifacts: [],
          traceId: 'trace-job-diag',
          ignoredExtensions: [],
          progressCurrentStep: 0,
          progressTotalSteps: 1,
          progressPercent: 0,
          diagnostic: jobDiagnostic,
        },
        result: { oneofKind: undefined },
      };
    },
    async cancelScenarioJob() { throw new Error('unused'); },
    subscribeScenarioJobEvents() { return (async function* () {})(); },
    async getScenarioArtifacts() { throw new Error('unused'); },
  };
  await assert.rejects(
    runNimiRuntimeScenarioJob({
      ai: failedJobClient,
      request: buildNimiRuntimeGenerationSubmitRequest(
        { appId: 'app.unified.test' },
        { scenario: createNimiImageGenerationScenario({ kind: 'image', prompt: 'test' }), requestId: 'r1', idempotencyKey: 'k1' },
      ),
    }),
    (error: unknown) => {
      const diag = readNimiExecutionDiagnostic(error);
      assert.deepEqual(diag, {
        layer: 'upstream_or_engine',
        dialect: 'llama.cpp',
        field: 'context_size',
        upstreamCode: 'context_overflow',
        upstreamMessage: 'Prompt exceeds local context window',
        retryable: false,
      });
      return true;
    },
  );
});

test('CloudModelTarget 3-source (catalog, discovered, direct) serialization and retired field rejection', () => {
  const catalogIntent = createNimiCloudAIConfigCapabilityIntent({
    capabilityContract: 'text.generate',
    connectorRef: 'connector:openai-work',
    target: {
      provider: 'openai',
      modelId: 'gpt-5',
      wireDialect: 'openai.responses',
      targetSource: 'catalog',
      providerBindingId: 'openai:gpt-5',
    },
  });
  const discoveredIntent = createNimiCloudAIConfigCapabilityIntent({
    capabilityContract: 'image.generate',
    connectorRef: 'connector:openrouter-work',
    target: {
      provider: 'openrouter',
      modelId: 'flux-2-pro',
      wireDialect: 'openai.images',
      targetSource: 'discovered',
    },
  });
  const directIntent = createNimiCloudAIConfigCapabilityIntent({
    capabilityContract: 'text.embed',
    connectorRef: 'connector:custom-vllm',
    target: {
      provider: 'openai-compatible',
      modelId: 'my-org/bge-m3-custom',
      wireDialect: 'openai.embeddings',
      targetSource: 'direct',
    },
  });

  assert.equal(catalogIntent.route.oneofKind, 'cloud');
  assert.equal(catalogIntent.route.cloud.target?.targetSource, CloudModelTargetSource.CATALOG);
  assert.equal(catalogIntent.route.cloud.target?.providerBindingId, 'openai:gpt-5');
  assert.equal(discoveredIntent.route.oneofKind, 'cloud');
  assert.equal(discoveredIntent.route.cloud.target?.targetSource, CloudModelTargetSource.DISCOVERED);
  assert.equal(directIntent.route.oneofKind, 'cloud');
  assert.equal(directIntent.route.cloud.target?.targetSource, CloudModelTargetSource.DIRECT);

  const wireDirect = toRuntimeCloudModelTarget({
    provider: 'openai-compatible',
    modelId: 'custom/model-x',
    wireDialect: 'openai.chat_completions',
    targetSource: 'direct',
  });
  assert.equal(wireDirect.targetSource, CloudModelTargetSource.DIRECT);

  // Portable AIProfile round-trip across all 3 target sources (without private providerBindingId)
  const parsed = parseNimiPortableAIProfile({
    profileId: 'profile.unified.three-sources',
    title: 'Three CloudModelTarget Sources',
    capabilities: {
      'text.generate': {
        route: 'cloud',
        requiredFeatures: [],
        target: { provider: 'openai', modelId: 'gpt-5', wireDialect: 'openai.responses', targetSource: 'catalog' },
      },
      'image.generate': {
        route: 'cloud',
        requiredFeatures: [],
        target: { provider: 'openrouter', modelId: 'flux-2', wireDialect: 'openai.images', targetSource: 'discovered' },
      },
      'text.embed': {
        route: 'cloud',
        requiredFeatures: [],
        target: { provider: 'custom', modelId: 'embed-direct', wireDialect: 'openai.embeddings', targetSource: 'direct' },
      },
    },
  });
  const textCap = parsed.capabilities['text.generate'];
  const imageCap = parsed.capabilities['image.generate'];
  const embedCap = parsed.capabilities['text.embed'];
  assert.equal(textCap?.route === 'cloud' && textCap.target.targetSource, 'catalog');
  assert.equal(imageCap?.route === 'cloud' && imageCap.target.targetSource, 'discovered');
  assert.equal(embedCap?.route === 'cloud' && embedCap.target.targetSource, 'direct');

  // Portable AIProfile rejects account-private providerBindingId (Azure deployment / Bedrock ARN)
  assert.throws(() => parseNimiPortableAIProfile({
    profileId: 'profile.unified.private-binding',
    title: 'Private binding rejected',
    capabilities: {
      'text.generate': {
        route: 'cloud',
        requiredFeatures: [],
        target: { provider: 'azure', modelId: 'gpt-5', wireDialect: 'openai.responses', targetSource: 'catalog', providerBindingId: 'my-private-deployment' } as never,
      },
    },
  }), /providerBindingId is forbidden in portable AIProfile/u);

  // Fail closed on retired remoteModelCatalogId
  assert.throws(() => toRuntimeCloudModelTarget({
    provider: 'openai',
    modelId: 'gpt-5',
    wireDialect: 'openai.chat_completions',
    targetSource: 'catalog',
    remoteModelCatalogId: 'retired-catalog-id',
  } as never), /unsupported field "remoteModelCatalogId"/u);
});

test('CapabilityProfile projection keeps unknown contextWindowTokens undefined (never 32768) and connector inventory supports SNAPSHOT vs LIVE', async () => {
  const unknownContextProto: CapabilityProfile = {
    wireDialect: 'openai.responses',
    inputRoles: [
      {
        role: MediaInputRole.REFERENCE,
        mediaKind: MediaKind.IMAGE,
        minItems: 0,
        maxItems: 8,
        maxItemBytes: '10485760',
        acceptedMimeTypes: ['image/png', 'image/jpeg'],
        carrierMode: MediaCarrierMode.ARTIFACT_OR_HTTPS_URL,
      },
    ],
    silentIgnoreFields: ['style'],
    detail: {
      oneofKind: 'text',
      text: {
        supportsStreaming: true,
        acceptedAttachmentMimes: ['image/png'],
        toolUse: {
          supportedToolSpecKinds: [ToolSpecKind.FUNCTION],
          supportedToolChoiceModes: [ToolChoiceMode.AUTO, ToolChoiceMode.REQUIRED],
          supportsSingleCall: true,
          supportsMultipleCalls: true,
          supportsParallelCalls: true,
          supportsSync: true,
          supportsStream: true,
          supportsToolOnlyResponse: true,
          supportsToolResultRoundTrip: true,
          supportsMixedTextAndToolCalls: true,
        },
        structuredOutput: {
          jsonObjectSync: true,
          jsonObjectStream: true,
          strictJsonSchemaSync: true,
          strictJsonSchemaStream: false,
        },
        replay: {
          acceptedCarriers: [
            {
              kind: 'openai.responses',
              version: 1,
              executionModes: [TextReplayExecutionMode.SYNC, TextReplayExecutionMode.STREAM],
            },
          ],
        },
      },
    },
  };

  const projected = projectCapabilityProfile(unknownContextProto);
  assert.ok(projected);
  assert.equal(projected.contextWindowTokens, undefined);
  assert.equal(projected.wireDialect, 'openai.responses');
  assert.equal(projected.inputRoles.length, 1);
  assert.equal(projected.inputRoles[0]?.role, 'reference');
  assert.equal(projected.inputRoles[0]?.maxItems, 8);
  assert.equal(projected.inputRoles[0]?.carrierMode, 'artifact_or_https_url');
  assert.deepEqual(projected.silentIgnoreFields, ['style']);
  assert.equal(projected.detail?.oneofKind, 'text');
  assert.equal(projected.detail?.oneofKind === 'text' && projected.detail.text.supportsStreaming, true);

  // Explicit zero on optional contextWindowTokens must fail closed
  assert.throws(
    () => projectCapabilityProfile({ ...unknownContextProto, contextWindowTokens: '0' }),
    /contextWindowTokens/u,
  );
  assert.throws(
    () => projectPlainCapabilityProfile({ ...projected, contextWindowTokens: 0 }),
    /contextWindowTokens/u,
  );

  // Known positive contextWindowTokens survives cleanly
  const known = projectCapabilityProfile({ ...unknownContextProto, contextWindowTokens: '200000' });
  assert.equal(known?.contextWindowTokens, 200000);

  // Connector inventory SNAPSHOT vs LIVE mode + VerificationState + CapabilityProfile
  const listCalls: Array<{ connectorId: string; mode: ConnectorModelListMode; forceRefresh: boolean }> = [];
  const inventory = createNimiRuntimeConnectorInventoryClient({
    connectors: {
      listProviderCatalog: async () => ({ providers: [] }),
      listConnectors: async () => ({ connectors: [], nextPageToken: '' }),
      listConnectorModels: async (req) => {
        listCalls.push({ connectorId: req.connectorId, mode: req.mode, forceRefresh: req.forceRefresh });
        return {
          models: [
            {
              provider: 'openai',
              providerModelId: 'gpt-verified',
              modelLabel: 'GPT Verified',
              capabilities: ['text.generate'],
              available: true,
              targetSource: CloudModelTargetSource.CATALOG,
              verificationState: VerificationState.VERIFIED,
              defaultWireDialectByCapability: { 'text.generate': 'openai.responses' },
              selectableDialects: [{ capabilityContract: 'text.generate', wireDialects: ['openai.responses'] }],
              contextWindowTokens: '128000',
            },
            {
              provider: 'openai',
              providerModelId: 'live-unverified-model',
              modelLabel: 'Live Unverified',
              capabilities: ['text.generate'],
              available: true,
              targetSource: CloudModelTargetSource.DISCOVERED,
              verificationState: VerificationState.UNVERIFIED,
              defaultWireDialectByCapability: { 'text.generate': 'openai.chat_completions' },
              selectableDialects: [{ capabilityContract: 'text.generate', wireDialects: ['openai.chat_completions'] }],
            },
          ],
          nextPageToken: '',
        };
      },
      createConnector: async () => { throw new Error('unused'); },
      updateConnector: async () => { throw new Error('unused'); },
      deleteConnector: async () => { throw new Error('unused'); },
      testConnector: async () => { throw new Error('unused'); },
    },
  });

  const snapshotModels = await inventory.listConnectorCatalog('conn-1');
  assert.equal(listCalls[0]?.mode, ConnectorModelListMode.SNAPSHOT);
  assert.equal(listCalls[0]?.forceRefresh, false);
  assert.equal(snapshotModels[0]?.verificationState, 'verified');
  assert.equal(snapshotModels[0]?.contextWindowTokens, 128000);
  assert.equal(snapshotModels[1]?.verificationState, 'unverified');
  assert.equal(snapshotModels[1]?.contextWindowTokens, undefined);

  // Boolean true bypasses SDK cache WITHOUT requesting LIVE discovery
  await inventory.listConnectorCatalog('conn-1', true);
  assert.equal(listCalls[1]?.mode, ConnectorModelListMode.SNAPSHOT);
  assert.equal(listCalls[1]?.forceRefresh, false);

  // Explicit { mode: 'live', forceRefresh: true } requests LIVE discovery
  await inventory.listConnectorCatalog('conn-1', { mode: 'live', forceRefresh: true });
  assert.equal(listCalls[2]?.mode, ConnectorModelListMode.LIVE);
  assert.equal(listCalls[2]?.forceRefresh, true);
});

test('GetScenarioJobResponse result oneof + independent observationIssue + first-party-only inputCleanup', async () => {
  const jobHead = { appId: 'app.unified.test', subjectUserId: 'user-unified', timeoutMs: 0 };
  const firstPartyClient: NimiRuntimeScenarioJobClient = {
    async submitScenarioJob() {
      return {
        job: {
          jobId: 'job-voice-cleanup',
          head: jobHead,
          scenarioType: ScenarioType.VOICE_CREATE,
          executionMode: ExecutionMode.ASYNC_JOB,
          routeDecision: 0,
          modelResolved: 'cloud/voice',
          status: ScenarioJobStatus.COMPLETED,
          providerJobId: '',
          reasonCode: RuntimeReasonCode.ACTION_EXECUTED,
          reasonDetail: '',
          retryCount: 0,
          artifacts: [],
          traceId: 'trace-voice-cleanup',
          ignoredExtensions: [],
          progressCurrentStep: 1,
          progressTotalSteps: 1,
          progressPercent: 100,
          inputCleanup: {
            scope: 'ephemeral_upload',
            state: InputCleanupState.DELETED,
            reasonCode: RuntimeReasonCode.ACTION_EXECUTED,
          },
        },
      };
    },
    async getScenarioJob() {
      return {
        job: {
          jobId: 'job-voice-cleanup',
          head: jobHead,
          scenarioType: ScenarioType.VOICE_CREATE,
          executionMode: ExecutionMode.ASYNC_JOB,
          routeDecision: 0,
          modelResolved: 'cloud/voice',
          status: ScenarioJobStatus.COMPLETED,
          providerJobId: '',
          reasonCode: RuntimeReasonCode.ACTION_EXECUTED,
          reasonDetail: '',
          retryCount: 0,
          artifacts: [],
          traceId: 'trace-voice-cleanup',
          ignoredExtensions: [],
          progressCurrentStep: 1,
          progressTotalSteps: 1,
          progressPercent: 100,
          inputCleanup: {
            scope: 'ephemeral_upload',
            state: InputCleanupState.DELETED,
            reasonCode: RuntimeReasonCode.ACTION_EXECUTED,
          },
        },
        observationIssue: {
          reasonCode: RuntimeReasonCode.AI_PROVIDER_TIMEOUT,
          observedAt: { seconds: '1790000120', nanos: 0 },
        },
        result: {
          oneofKind: 'voiceCreate',
          voiceCreate: {
            asset: {
              voiceAssetId: 'voice-asset-unified',
              appId: 'app.unified.test',
              subjectUserId: 'user-unified',
              provider: 'dashscope',
              providerVoiceRef: 'pv-1',
              persistence: VoiceAssetPersistence.PROVIDER_PERSISTENT,
              status: VoiceAssetStatus.ACTIVE,
              creationSource: VoiceCreationSource.TEXT_DESCRIPTION,
              metadata: undefined,
            },
            voiceReference: {
              kind: VoiceReferenceKind.VOICE_ASSET,
              reference: { oneofKind: 'voiceAssetId', voiceAssetId: 'voice-asset-unified' },
            },
          },
        },
      };
    },
    async cancelScenarioJob() { throw new Error('unused'); },
    subscribeScenarioJobEvents() { return (async function* () {})(); },
    async getScenarioArtifacts() { return { jobId: 'job-voice-cleanup', artifacts: [], traceId: 'trace-voice-cleanup' }; },
  };

  const result = await runNimiRuntimeScenarioJob({
    ai: firstPartyClient,
    request: {
      head: jobHead,
      scenarioType: ScenarioType.VOICE_CREATE,
      executionMode: ExecutionMode.ASYNC_JOB,
      spec: {
        spec: {
          oneofKind: 'voiceCreate',
          voiceCreate: {
            inputs: [],
            source: {
              oneofKind: 'textDescription',
              textDescription: { instructionText: 'Warm narrator', previewText: 'Hello', language: 'en', preferredName: 'Narrator' },
            },
          },
        },
      },
      requestId: 'req-voice-1',
      idempotencyKey: 'idem-voice-1',
      labels: {},
      extensions: [],
    },
  });

  assert.equal(result.asset?.voiceAssetId, 'voice-asset-unified');
  assert.equal(result.voiceReference?.kind, VoiceReferenceKind.VOICE_ASSET);
  assert.equal(result.observationIssue?.reasonCode, RuntimeReasonCode.AI_PROVIDER_TIMEOUT);
  assert.deepEqual(result.inputCleanup, {
    scope: 'ephemeral_upload',
    state: 'deleted',
    reasonCode: 'ACTION_EXECUTED',
  });

  // Protected LocalAppScenarioJob MUST reject first-party-only inputCleanup!
  const localAppWithLeakedCleanup = createNimiLocalAppAIConsumptionClient(minimalAIShell({
    async get() {
      return {
        job: {
          jobId: 'local-job-1',
          scenarioType: 'image-generate',
          status: 'completed',
          progressPercent: 100,
          progressCurrentStep: 1,
          progressTotalSteps: 1,
          reasonCode: '',
          reasonDetail: '',
          artifacts: [],
          traceId: 'trace-local',
          createdAt: null,
          updatedAt: null,
          inputCleanup: { scope: 'ephemeral_upload', state: 'deleted' },
        } as never,
        asset: null,
        voiceReference: null,
      };
    },
  }));
  await assert.rejects(
    localAppWithLeakedCleanup.scenarioJobs.get('local-job-1'),
    { reasonCode: 'SDK_LOCAL_APP_PROJECTION_INVALID' },
  );
});
