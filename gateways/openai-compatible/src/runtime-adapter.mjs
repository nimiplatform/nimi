import { OpenAICompatibleGatewayError } from '@nimiplatform/kit/core/openai-compat';

export function createOpenAICompatibleRuntimeAdapter(options) {
  const config = normalizeAdapterOptions(options);
  const adapter = {
    listImageGenerationModels: config.listImageGenerationModels,
    runImageGenerationJob(request) {
      return runImageGenerationJob(config, request);
    },
  };
  if (config.readArtifactBytes) {
    adapter.readArtifactBytes = (request) => readArtifactBytes(config, request);
  }
  return adapter;
}

function normalizeAdapterOptions(options) {
  if (!isRecord(options)) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_RUNTIME_ADAPTER_OPTIONS_REQUIRED',
      'OpenAI-compatible Runtime adapter options are required.',
    );
  }
  if (!options.runtime) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_RUNTIME_CLIENT_REQUIRED',
      'OpenAI-compatible Runtime adapter requires a public Runtime client.',
    );
  }
  if (typeof options.runNimiRuntimeImageGeneration !== 'function') {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_RUNTIME_IMAGE_HELPER_REQUIRED',
      'OpenAI-compatible Runtime adapter requires runNimiRuntimeImageGeneration from the public SDK.',
    );
  }
  if (typeof options.listImageGenerationModels !== 'function') {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_RUNTIME_MODEL_SOURCE_REQUIRED',
      'OpenAI-compatible Runtime adapter requires an explicit compatibility model catalog.',
    );
  }

  if (options.timeoutMs !== undefined && options.timeoutMs !== null && options.timeoutMs !== '') {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_RUNTIME_ADAPTER_OPTIONS_INVALID',
      'OpenAI-compatible Runtime adapter timeoutMs is no longer supported; pass an AbortSignal or callOptions instead.',
    );
  }

  return {
    runtime: options.runtime,
    runNimiRuntimeImageGeneration: options.runNimiRuntimeImageGeneration,
    listImageGenerationModels: () => options.listImageGenerationModels(),
    readArtifactBytes: resolveArtifactReader(options),
    callOptions: options.callOptions,
    extensions: Array.isArray(options.extensions) ? options.extensions : undefined,
    createdUnixSeconds: typeof options.createdUnixSeconds === 'function' ? options.createdUnixSeconds : undefined,
  };
}

function resolveArtifactReader(options) {
  if (typeof options.readArtifactBytes === 'function') {
    return (request, callOptions) => options.readArtifactBytes(request, callOptions);
  }
  if (isRecord(options.artifacts) && typeof options.artifacts.readArtifactBytes === 'function') {
    return (request, callOptions) => options.artifacts.readArtifactBytes(request, callOptions);
  }
  if (
    isRecord(options.runtime)
    && isRecord(options.runtime.artifacts)
    && typeof options.runtime.artifacts.readArtifactBytes === 'function'
  ) {
    return (request, callOptions) => options.runtime.artifacts.readArtifactBytes(request, callOptions);
  }
  return undefined;
}

async function runImageGenerationJob(config, request) {
  if (!isRecord(request) || !isRecord(request.scenario)) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_RUNTIME_REQUEST_INVALID',
      'OpenAI-compatible Runtime adapter received an invalid image generation request.',
      502,
    );
  }
  assertSdkImageScenarioPreservesFields(request.scenario);
  const sdkInput = omitUndefined({
    runtime: config.runtime,
    head: omitUndefined({
      appId: requiredText(request.appId, 'Runtime adapter image generation requires appId.'),
      subjectUserId: normalizeText(request.subjectUserId) || undefined,
    }),
    prompt: requiredText(request.scenario.prompt, 'Runtime adapter image generation requires prompt.'),
    negativePrompt: normalizeText(request.scenario.negativePrompt) || undefined,
    count: request.scenario.count,
    size: normalizeText(request.scenario.size) || undefined,
    aspectRatio: normalizeText(request.scenario.aspectRatio) || undefined,
    quality: normalizeText(request.scenario.quality) || undefined,
    style: normalizeText(request.scenario.style) || undefined,
    seed: request.scenario.seed,
    inputs: Array.isArray(request.scenario.inputs) ? request.scenario.inputs : undefined,
    complexity: normalizeText(request.scenario.complexity) || undefined,
    outputFormat: normalizeText(request.scenario.outputFormat) || undefined,
    frameCount: request.scenario.frameCount,
    frameDurationMs: request.scenario.frameDurationMs,
    strength: request.scenario.strength,
    requestId: requiredText(request.requestId, 'Runtime adapter image generation requires requestId.'),
    idempotencyKey: requiredText(request.idempotencyKey, 'Runtime adapter image generation requires idempotencyKey.'),
    labels: request.labels,
    extensions: config.extensions,
    callOptions: config.callOptions,
    signal: request.signal,
  });
  let result;
  try {
    result = await config.runNimiRuntimeImageGeneration(sdkInput);
  } catch (error) {
    throw translateRuntimeImageError(error);
  }
  if (!isRecord(result) || !Array.isArray(result.artifacts)) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_RUNTIME_RESPONSE_INVALID',
      'SDK Runtime image generation helper returned no artifact list.',
      502,
    );
  }
  return omitUndefined({
    createdUnixSeconds: config.createdUnixSeconds?.(),
    artifacts: result.artifacts,
    job: result.job,
    traceId: result.traceId,
  });
}

function assertSdkImageScenarioPreservesFields(scenario) {
  const retired = [
    'referenceImages',
    'mask',
    'maskImage',
    'controlImage',
    'renderOptions',
  ].filter((key) => scenario[key] !== undefined);
  if (retired.length > 0) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_REQUEST_INVALID',
      `Retired image scenario fields are not supported (${retired.join(', ')}); pass canonical inputs: NimiMediaInputItem[].`,
      400,
    );
  }
  if (scenario.inputs !== undefined && !Array.isArray(scenario.inputs)) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_REQUEST_INVALID',
      'Image scenario inputs must be an array of NimiMediaInputItem.',
      400,
    );
  }
  const unsupported = [
    'outputCompression',
    'background',
    'moderation',
    'partialImages',
    'user',
  ].filter((key) => scenario[key] !== undefined && scenario[key] !== null && scenario[key] !== '');
  if (unsupported.length > 0) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_UNSUPPORTED_FEATURE',
      `Public SDK image generation helper cannot preserve OpenAI image fields yet: ${unsupported.join(', ')}.`,
    );
  }
}

function translateRuntimeImageError(error) {
  if (error instanceof OpenAICompatibleGatewayError) {
    return error;
  }
  if (!isRecord(error)) {
    return error;
  }
  const source = normalizeText(error.source).toLowerCase();
  const code = normalizeText(error.code);
  const reasonCode = normalizeText(error.reasonCode);
  const actionHint = normalizeText(error.actionHint);
  if (actionHint === 'remove_job_business_timeout' || reasonCode === 'AI_CONFIG_INVALID') {
    return error;
  }
  if (
    source === 'sdk'
    && (code === 'SDK_GENERATION_SCENARIO_INVALID' || reasonCode === 'SDK_GENERATION_SCENARIO_INVALID')
  ) {
    return new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_REQUEST_INVALID',
      'OpenAI-compatible image generation request is invalid for the selected Runtime scenario.',
      400,
    );
  }
  return error;
}

function readArtifactBytes(config, request) {
  const artifactId = requiredText(request?.artifactId, 'Runtime adapter artifact reads require artifactId.');
  return config.readArtifactBytes({ artifactId }, request.signal
    ? { ...config.callOptions, signal: request.signal }
    : config.callOptions);
}

function requiredText(value, message) {
  const text = normalizeText(value);
  if (!text) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_RUNTIME_REQUEST_INVALID',
      message,
      502,
    );
  }
  return text;
}

function normalizeText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function omitUndefined(value) {
  const out = {};
  for (const [key, nestedValue] of Object.entries(value)) {
    if (nestedValue !== undefined) {
      out[key] = nestedValue;
    }
  }
  return out;
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
