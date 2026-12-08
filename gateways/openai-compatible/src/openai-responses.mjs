import {
  OPENAI_PREFIX,
  OpenAICompatibleGatewayError,
  buildEmbeddingResponse,
  chatCompletionResponse,
  chatCompletionStreamResponse,
  encodeBase64Bytes,
  isRecord,
  resolveAudioBytes,
  resolveGatewayArtifactBytes,
  responseApiResponse,
} from '@nimiplatform/kit/core/openai-compat';

export {
  chatCompletionResponse,
  chatCompletionStreamResponse,
  resolveAudioBytes,
  responseApiResponse,
};

export function embeddingResponse(runtimeResult, normalized) {
  return buildEmbeddingResponse({
    model: normalized.model.id,
    embeddings: Array.isArray(runtimeResult?.embeddings) ? runtimeResult.embeddings : [],
    usage: runtimeResult?.usage,
  });
}

export async function imageGenerationResponse(runtimeResult, responseFormat, config, artifactOrigin, signal) {
  signal?.throwIfAborted();
  if (!isRecord(runtimeResult) || !Array.isArray(runtimeResult.artifacts)) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_RUNTIME_RESPONSE_INVALID',
      'Runtime image generation job returned no artifact list.',
      502,
    );
  }
  const created = typeof runtimeResult.createdUnixSeconds === 'number'
    ? runtimeResult.createdUnixSeconds
    : Math.floor(Date.now() / 1000);
  return {
    created,
    data: await Promise.all(
      runtimeResult.artifacts.map((artifact, index) => imageArtifactToOpenAIData(
        artifact,
        responseFormat,
        index,
        config,
        artifactOrigin,
        signal,
      )),
    ),
  };
}

async function imageArtifactToOpenAIData(artifact, responseFormat, index, config, artifactOrigin, signal) {
  if (!isRecord(artifact)) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_RUNTIME_RESPONSE_INVALID',
      `Runtime image artifact at index ${index} must be an object.`,
      502,
    );
  }
  if (responseFormat === 'url') {
    const resolved = await resolveGatewayArtifactBytes(artifact, config.runtime, index, signal);
    signal?.throwIfAborted();
    const artifactId = config.artifactIdGenerator();
    config.artifacts.set(artifactId, {
      bytes: resolved.bytes,
      mimeType: resolved.mimeType,
      expiresAtMs: config.nowMs() + config.artifactTtlMs,
    });
    return {
      url: new URL(`${OPENAI_PREFIX}/artifacts/${encodeURIComponent(artifactId)}`, artifactOrigin)
        .toString(),
    };
  }
  const { bytes } = await resolveGatewayArtifactBytes(artifact, config.runtime, index, signal);
  signal?.throwIfAborted();
  return { b64_json: encodeBase64Bytes(bytes) };
}
