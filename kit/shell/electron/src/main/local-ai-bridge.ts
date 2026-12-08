import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import http, { type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  OPENAI_SSE_DONE,
  OpenAICompatibleGatewayError,
  applyUploadedChatAttachments,
  audioMimeType,
  buildChatCompletionFromLocalAppItems,
  buildChatCompletionStreamChunk,
  buildEmbeddingResponse,
  buildImagesB64Response,
  buildRerankResponse,
  chatUsage,
  decodeBase64Bytes,
  extractAudioSynthesizeDefaultVoice,
  formatOpenAISseData,
  formatTranscriptionResponse,
  inferAudioUploadMimeType,
  inferImageUploadMimeType,
  isLoopbackRemoteAddress,
  isRecord,
  mapRuntimeErrorToOpenAIError,
  normalizeEmbeddingInput,
  normalizeEmbeddingPurpose,
  normalizeLocalAppImageGenerationInput,
  normalizeLocalAppSpeechInput,
  normalizeOpenAIChatToLocalAppSpec,
  normalizeOpenAIPath,
  normalizeOptionalImageSize,
  normalizeOptionalOutputFormat,
  normalizeOptionalText,
  normalizePositiveInteger,
  normalizeRerankInput,
  normalizeResponseFormat,
  normalizeText,
  openAIErrorEnvelope,
  parseDataUri,
  partitionEmbeddingInputsByUtf8Budget,
  projectLocalAppSlotModels,
  type LocalAppAIConfigSlotSnapshotLike,
  type LocalAppSlotModelProjectionInput,
  type OpenAIChatOutputItem,
} from '@nimiplatform/kit/core/openai-compat';
import type {
  NimiAppAIConfigSelection,
  NimiLocalAppImageGenerateSpec,
  NimiLocalAppScenarioArtifact,
  NimiLocalAppScenarioJob,
  NimiLocalAppTextTurnInput,
  NimiMediaInputItem,
  NimiRoutePolicyConstraint,
} from '@nimiplatform/kit/core/sdk-contract';
import type { NimiElectronAppBusinessServices } from './app-business-services.js';

const DEFAULT_MAX_BODY_BYTES = 32 * 1024 * 1024;
const SLOT_ID_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/u;
const SUPPORTED_TRANSCRIPTION_RESPONSE_FORMATS = new Set([
  'json',
  'text',
  'verbose_json',
  'srt',
  'vtt',
]);

export type NimiElectronLocalAiBridgeEnv = Readonly<{
  NIMI_AI_BASE_URL: string;
  NIMI_AI_API_KEY: string;
}>;

export type NimiElectronLocalAiBridgeOptions = Readonly<{
  enabled?: boolean;
  /** Optional explicit slot IDs to include in GET /v1/models alongside discovered records. */
  slotIds?: readonly string[];
  /** Optional max HTTP request body bytes (default 32 MiB). */
  maxBodyBytes?: number;
  /** Optional route policy constraint enforced on all AI calls through this bridge. */
  routePolicy?: NimiRoutePolicyConstraint;
  /** Optional Unix-seconds clock override (primarily for deterministic tests). */
  createdUnixSeconds?: () => number;
}>;

export type NimiElectronLocalAiBridgeServices = Pick<NimiElectronAppBusinessServices, 'ai' | 'aiConfig'>;

export type NimiElectronLocalAiBridge = Readonly<{
  /** Resolves once the loopback listener has bound to 127.0.0.1:<port> for the active session. */
  readonly ready: Promise<NimiElectronLocalAiBridgeEnv>;
  /**
   * Returns `{ NIMI_AI_BASE_URL, NIMI_AI_API_KEY }` for child backend/collector processes ONLY.
   * Returns `undefined` when binding is pending, the session was invalidated, or the bridge closed.
   * Never expose this to renderers or third-party stdio MCP servers.
   */
  readonly getLocalAiBridgeEnv: () => NimiElectronLocalAiBridgeEnv | undefined;
  /** Awaits binding readiness for the active session; rejects if invalidated or closed. */
  readonly waitForLocalAiBridgeEnv: (signal?: AbortSignal) => Promise<NimiElectronLocalAiBridgeEnv>;
  /**
   * Synchronously clears the 256-bit per-session nonce, aborts all in-flight AI calls/SSE streams,
   * calls `server.closeAllConnections()`, and closes the active loopback listener.
   */
  readonly invalidate: () => void;
  /**
   * Starts a fresh loopback listener with a brand-new 256-bit nonce after session invalidation/rebind.
   * Rejects if the bridge has been permanently closed.
   */
  readonly restartForSession: () => Promise<NimiElectronLocalAiBridgeEnv>;
  /** Permanently tears down the bridge and prevents future restarts. */
  readonly close: () => Promise<void>;
}>;

export type CreateNimiElectronLocalAiBridgeInput = {
  readonly getServices: () => NimiElectronLocalAiBridgeServices | undefined;
  readonly options?: NimiElectronLocalAiBridgeOptions;
};

/**
 * In-process loopback OpenAI-compatible HTTP bridge backed directly by the active
 * Local App protected session (`services.ai` + `services.aiConfig`).
 *
 * - Strictly binds `127.0.0.1:0` (ephemeral loopback port).
 * - Authenticates requests via constant-time `timingSafeEqual` against a fresh 256-bit session nonce.
 * - Zero Host `ArtifactCache`, zero `/v1/artifacts/*` (images locked to `response_format: "b64_json"`).
 * - Tears down all connections (`server.closeAllConnections()`) and aborts in-flight streams on invalidation/close.
 */
export function createNimiElectronLocalAiBridge(
  input: CreateNimiElectronLocalAiBridgeInput,
): NimiElectronLocalAiBridge {
  const options = input.options ?? {};
  const maxBodyBytes = validateMaxBodyBytes(options.maxBodyBytes);
  const routePolicy = options.routePolicy;
  const extraSlotIds = validateExtraSlotIds(options.slotIds);
  const createdUnixSeconds = typeof options.createdUnixSeconds === 'function'
    ? options.createdUnixSeconds
    : () => Math.floor(Date.now() / 1000);

  let closed = false;
  let generation = 0;
  let nonceBuffer: Buffer | null = null;
  let currentEnv: NimiElectronLocalAiBridgeEnv | undefined;
  let currentServer: Server | undefined;
  let currentReady: Promise<NimiElectronLocalAiBridgeEnv> | undefined;
  let closingServerPromise: Promise<void> | undefined;
  const activeControllers = new Set<AbortController>();

  const teardownActiveListener = (): Promise<void> => {
    generation += 1;
    // Synchronously zero and discard the session nonce so no queued request can authenticate.
    if (nonceBuffer) {
      nonceBuffer.fill(0);
      nonceBuffer = null;
    }
    currentEnv = undefined;

    for (const controller of [...activeControllers]) {
      controller.abort(new Error('Nimi local AI bridge session invalidated'));
    }
    activeControllers.clear();

    const server = currentServer;
    currentServer = undefined;
    currentReady = undefined;
    if (!server) {
      return Promise.resolve();
    }
    try {
      server.closeAllConnections();
    } catch {
      /* ignore if server has not started listening */
    }
    const closePromise = new Promise<void>((resolve) => {
      try {
        server.close(() => resolve());
      } catch {
        resolve();
      }
    });
    closingServerPromise = closePromise;
    return closePromise;
  };

  const startListener = (preallocatedGeneration?: number): Promise<NimiElectronLocalAiBridgeEnv> => {
    if (closed) {
      return Promise.reject(new OpenAICompatibleGatewayError(
        'NIMI_OPENAI_BRIDGE_CLOSED',
        'Nimi local AI bridge is closed.',
        503,
        'service_unavailable_error',
      ));
    }
    if (preallocatedGeneration === undefined && currentReady && currentServer) {
      return currentReady;
    }

    const expectedGeneration = preallocatedGeneration ?? ++generation;
    const nonce = randomBytes(32).toString('hex');
    const expectedNonceBuf = Buffer.from(nonce, 'utf8');
    nonceBuffer = expectedNonceBuf;

    const server = http.createServer((incoming, outgoing) => {
      void handleHttpRequest(incoming, outgoing, expectedGeneration);
    });
    currentServer = server;

    const bindPromise = new Promise<NimiElectronLocalAiBridgeEnv>((resolve, reject) => {
      const onError = (error: Error) => {
        server.off('error', onError);
        if (currentServer === server) {
          currentServer = undefined;
          if (nonceBuffer === expectedNonceBuf) {
            nonceBuffer.fill(0);
            nonceBuffer = null;
          }
          currentEnv = undefined;
        }
        reject(error);
      };
      server.once('error', onError);
      server.listen(0, '127.0.0.1', () => {
        server.off('error', onError);
        if (closed || generation !== expectedGeneration || currentServer !== server) {
          try {
            server.closeAllConnections();
            server.close();
          } catch {
            /* already closed */
          }
          reject(new OpenAICompatibleGatewayError(
            'NIMI_OPENAI_BRIDGE_INVALIDATED',
            'Nimi local AI bridge was invalidated before binding completed.',
            503,
            'service_unavailable_error',
          ));
          return;
        }
        const address = server.address() as AddressInfo | null;
        if (!address || typeof address.port !== 'number' || address.port < 1) {
          try {
            server.closeAllConnections();
            server.close();
          } catch {
            /* ignore */
          }
          reject(new Error('Failed to bind Nimi local AI bridge to an ephemeral loopback port'));
          return;
        }
        const env: NimiElectronLocalAiBridgeEnv = Object.freeze({
          NIMI_AI_BASE_URL: `http://127.0.0.1:${address.port}/v1`,
          NIMI_AI_API_KEY: nonce,
        });
        currentEnv = env;
        resolve(env);
      });
    });

    if (preallocatedGeneration === undefined) {
      currentReady = bindPromise;
    }
    return bindPromise;
  };

  const handleHttpRequest = async (
    incoming: IncomingMessage,
    outgoing: ServerResponse,
    expectedGeneration: number,
  ): Promise<void> => {
    const controller = new AbortController();
    activeControllers.add(controller);
    const onAborted = () => controller.abort(new Error('Client disconnected from local AI bridge'));
    const onClose = () => {
      if (!outgoing.writableFinished) {
        controller.abort(new Error('Response closed before completion'));
      }
    };
    incoming.once('aborted', onAborted);
    outgoing.once('close', onClose);

    try {
      const remoteAddress = incoming.socket.remoteAddress ?? '';
      if (!isLoopbackRemoteAddress(remoteAddress)) {
        writeOpenAIError(outgoing, new OpenAICompatibleGatewayError(
          'NIMI_OPENAI_LOOPBACK_REQUIRED',
          'Nimi local AI bridge only accepts loopback connections.',
          403,
          'invalid_request_error',
        ));
        return;
      }

      if (
        closed
        || generation !== expectedGeneration
        || !verifyBearerNonce(incoming.headers.authorization, nonceBuffer)
      ) {
        writeOpenAIError(outgoing, new OpenAICompatibleGatewayError(
          'NIMI_OPENAI_AUTH_REQUIRED',
          'Nimi local AI bridge requires a valid per-session Bearer nonce.',
          401,
          'authentication_error',
        ));
        return;
      }

      const services = input.getServices();
      if (!services || closed || generation !== expectedGeneration) {
        writeOpenAIError(outgoing, new OpenAICompatibleGatewayError(
          'NIMI_OPENAI_SESSION_UNAVAILABLE',
          'Nimi protected local-app session is not ready.',
          503,
          'service_unavailable_error',
        ));
        return;
      }

      const method = (incoming.method || 'GET').toUpperCase();
      const requestUrl = new URL(incoming.url || '/', 'http://127.0.0.1');
      const normalizedPath = normalizeOpenAIPath(requestUrl.pathname);

      if (normalizedPath === '/models') {
        assertHttpMethod(method, 'GET');
        const result = await handleModels(services, extraSlotIds, createdUnixSeconds());
        writeJson(outgoing, 200, result.body, result.headers);
        return;
      }

      if (normalizedPath === '/chat/completions') {
        assertHttpMethod(method, 'POST');
        const body = await readIncomingJson(incoming, maxBodyBytes, controller.signal);
        await handleChatCompletions({
          incoming,
          outgoing,
          body,
          services,
          extraSlotIds,
          routePolicy,
          createdUnixSeconds,
          signal: controller.signal,
        });
        return;
      }

      if (normalizedPath === '/embeddings') {
        assertHttpMethod(method, 'POST');
        const body = await readIncomingJson(incoming, maxBodyBytes, controller.signal);
        const result = await handleEmbeddings({
          incoming,
          body,
          services,
          extraSlotIds,
          routePolicy,
          signal: controller.signal,
        });
        writeJson(outgoing, 200, result.body, result.headers);
        return;
      }

      if (normalizedPath === '/images/generations') {
        assertHttpMethod(method, 'POST');
        const body = await readIncomingJson(incoming, maxBodyBytes, controller.signal);
        const result = await handleImageGeneration({
          incoming,
          body,
          services,
          extraSlotIds,
          routePolicy,
          createdUnixSeconds,
          signal: controller.signal,
        });
        writeJson(outgoing, 200, result);
        return;
      }

      if (normalizedPath === '/images/edits') {
        assertHttpMethod(method, 'POST');
        const rawBody = await readIncomingBuffer(incoming, maxBodyBytes, controller.signal);
        const result = await handleImageEdit({
          incoming,
          rawBody,
          services,
          extraSlotIds,
          routePolicy,
          createdUnixSeconds,
          signal: controller.signal,
        });
        writeJson(outgoing, 200, result);
        return;
      }

      if (normalizedPath === '/audio/speech') {
        assertHttpMethod(method, 'POST');
        const body = await readIncomingJson(incoming, maxBodyBytes, controller.signal);
        const result = await handleAudioSpeech({
          incoming,
          body,
          services,
          extraSlotIds,
          routePolicy,
          signal: controller.signal,
        });
        if (!outgoing.destroyed && !controller.signal.aborted) {
          outgoing.writeHead(200, {
            'content-type': result.mimeType,
            'cache-control': 'no-store',
          });
          outgoing.end(Buffer.from(result.bytes));
        }
        return;
      }

      if (normalizedPath === '/audio/transcriptions') {
        assertHttpMethod(method, 'POST');
        const rawBody = await readIncomingBuffer(incoming, maxBodyBytes, controller.signal);
        const result = await handleAudioTranscriptions({
          incoming,
          rawBody,
          services,
          extraSlotIds,
          routePolicy,
          signal: controller.signal,
        });
        if (!outgoing.destroyed && !controller.signal.aborted) {
          outgoing.writeHead(200, {
            'content-type': result.contentType,
            'cache-control': 'no-store',
          });
          outgoing.end(result.body);
        }
        return;
      }

      if (normalizedPath === '/rerank') {
        assertHttpMethod(method, 'POST');
        const body = await readIncomingJson(incoming, maxBodyBytes, controller.signal);
        const result = await handleRerank({
          incoming,
          body,
          services,
          extraSlotIds,
          routePolicy,
          signal: controller.signal,
        });
        writeJson(outgoing, 200, result);
        return;
      }

      writeOpenAIError(outgoing, new OpenAICompatibleGatewayError(
        'NIMI_OPENAI_ROUTE_NOT_FOUND',
        `Nimi local AI bridge route is not supported: ${requestUrl.pathname}`,
        404,
        'invalid_request_error',
      ));
    } catch (error) {
      if (outgoing.destroyed || controller.signal.aborted) {
        if (!outgoing.destroyed) {
          outgoing.destroy();
        }
        return;
      }
      if (outgoing.headersSent) {
        outgoing.destroy(error instanceof Error ? error : undefined);
        return;
      }
      writeOpenAIError(outgoing, mapRuntimeErrorToOpenAIError(error));
    } finally {
      activeControllers.delete(controller);
      incoming.off('aborted', onAborted);
      outgoing.off('close', onClose);
    }
  };

  // Start initial listener immediately.
  const initialReady = startListener();
  // Avoid unhandled rejections if caller never awaits `ready` before closing.
  void initialReady.catch(() => undefined);

  return Object.freeze({
    get ready() {
      return currentReady ?? Promise.reject(new OpenAICompatibleGatewayError(
        'NIMI_OPENAI_BRIDGE_UNAVAILABLE',
        'Nimi local AI bridge is not listening.',
        503,
        'service_unavailable_error',
      ));
    },
    getLocalAiBridgeEnv: () => currentEnv,
    waitForLocalAiBridgeEnv: async (signal?: AbortSignal) => {
      signal?.throwIfAborted();
      if (currentEnv) return currentEnv;
      const pending = currentReady;
      if (!pending || closed) {
        throw new OpenAICompatibleGatewayError(
          'NIMI_OPENAI_BRIDGE_UNAVAILABLE',
          'Nimi local AI bridge is not listening.',
          503,
          'service_unavailable_error',
        );
      }
      if (!signal) return pending;
      return new Promise<NimiElectronLocalAiBridgeEnv>((resolve, reject) => {
        const onAbort = () => reject(signal.reason ?? new Error('Aborted'));
        signal.addEventListener('abort', onAbort, { once: true });
        pending.then(
          (env) => {
            signal.removeEventListener('abort', onAbort);
            resolve(env);
          },
          (error) => {
            signal.removeEventListener('abort', onAbort);
            reject(error);
          },
        );
      });
    },
    invalidate: () => {
      void teardownActiveListener();
    },
    restartForSession: () => {
      if (closed) {
        return Promise.reject(new OpenAICompatibleGatewayError(
          'NIMI_OPENAI_BRIDGE_CLOSED',
          'Nimi local AI bridge is closed.',
          503,
          'service_unavailable_error',
        ));
      }
      if (currentReady && currentServer) {
        return currentReady;
      }
      const expectedGeneration = ++generation;
      const pendingClose = closingServerPromise;
      const restartPromise = (pendingClose ? pendingClose.catch(() => undefined) : Promise.resolve())
        .then(() => {
          if (closed || generation !== expectedGeneration) {
            throw new OpenAICompatibleGatewayError(
              'NIMI_OPENAI_BRIDGE_INVALIDATED',
              'Nimi local AI bridge was invalidated before restart completed.',
              503,
              'service_unavailable_error',
            );
          }
          return startListener(expectedGeneration);
        });
      currentReady = restartPromise;
      void restartPromise.catch(() => undefined);
      return restartPromise;
    },
    close: async () => {
      if (closed) {
        if (closingServerPromise) await closingServerPromise;
        return;
      }
      closed = true;
      await teardownActiveListener();
    },
  });
}

async function handleModels(
  services: NimiElectronLocalAiBridgeServices,
  extraSlotIds: readonly string[],
  created: number,
): Promise<{ readonly body: unknown; readonly headers: Readonly<Record<string, string>> }> {
  const rootSnapshot = await services.aiConfig.get({ includeRecords: true });
  const slotsById = new Map<string, LocalAppSlotModelProjectionInput>();

  const rootSlotId = rootSnapshot.record?.slotId ?? 'main';
  slotsById.set(rootSlotId, {
    slotId: rootSlotId,
    snapshot: rootSnapshot as unknown as LocalAppAIConfigSlotSnapshotLike,
  });

  const candidateSlotIds = new Set<string>(extraSlotIds);
  for (const record of rootSnapshot.records ?? []) {
    if (record.slotId) {
      candidateSlotIds.add(record.slotId);
    }
  }

  for (const slotId of candidateSlotIds) {
    if (slotsById.has(slotId)) continue;
    try {
      const slotSnapshot = await services.aiConfig.get({ slotId });
      slotsById.set(slotId, {
        slotId: slotSnapshot.record?.slotId ?? slotId,
        snapshot: slotSnapshot as unknown as LocalAppAIConfigSlotSnapshotLike,
      });
    } catch {
      // Skip slots that do not exist or fail individually when explicitly listed.
    }
  }

  const body = projectLocalAppSlotModels([...slotsById.values()], created);
  const primaryRevision = rootSnapshot.record?.revision || rootSnapshot.revision || '0';
  return {
    body,
    headers: {
      'x-nimi-config-revision': primaryRevision,
    },
  };
}

async function handleChatCompletions(input: {
  readonly incoming: IncomingMessage;
  readonly outgoing: ServerResponse;
  readonly body: unknown;
  readonly services: NimiElectronLocalAiBridgeServices;
  readonly extraSlotIds: readonly string[];
  readonly routePolicy?: NimiRoutePolicyConstraint;
  readonly createdUnixSeconds: () => number;
  readonly signal: AbortSignal;
}): Promise<void> {
  const normalized = normalizeOpenAIChatToLocalAppSpec(input.body);
  const selection = await resolveSlotSelection({
    incoming: input.incoming,
    bodyModel: normalized.model,
    services: input.services,
    extraSlotIds: input.extraSlotIds,
    signal: input.signal,
  });
  const responseModel = normalized.model || selection?.slotId || 'main';
  const requestId = `chatcmpl-${randomUUID()}`;

  const uploadedArtifactIds = new Map<string, string>();
  for (const pending of normalized.pendingUploads) {
    input.signal.throwIfAborted();
    const uploaded = await input.services.ai.artifacts.upload({
      bytes: pending.bytes,
      mimeType: pending.mimeType,
    });
    uploadedArtifactIds.set(pending.placeholderId, uploaded.artifactId);
  }
  const finalSpec = applyUploadedChatAttachments(normalized.spec, uploadedArtifactIds);

  if (!normalized.stream) {
    const result = await input.services.ai.scenario.execute(
      {
        type: 'text-generate',
        ...(finalSpec as Omit<NimiLocalAppTextTurnInput, 'selection' | 'routePolicy'>),
      },
      {
        signal: input.signal,
        ...(selection ? { selection } : {}),
        ...(input.routePolicy && input.routePolicy !== 'unspecified' ? { routePolicy: input.routePolicy } : {}),
      },
    );
    if (result.output.type !== 'text-generate') {
      throw new OpenAICompatibleGatewayError(
        'NIMI_OPENAI_RUNTIME_RESPONSE_INVALID',
        'Runtime returned a non-text output for chat completions.',
        502,
        'server_error',
      );
    }
    const json = buildChatCompletionFromLocalAppItems({
      id: result.traceId ? `chatcmpl-${result.traceId}` : requestId,
      created: input.createdUnixSeconds(),
      model: responseModel,
      items: result.output.items as readonly OpenAIChatOutputItem[],
      finishReason: result.output.finishReason,
      usage: result.output.usage,
    });
    writeJson(input.outgoing, 200, json);
    return;
  }

  const streamInput: NimiLocalAppTextTurnInput = {
    ...(finalSpec as Omit<NimiLocalAppTextTurnInput, 'selection' | 'routePolicy'>),
    ...(selection ? { selection } : {}),
    ...(input.routePolicy && input.routePolicy !== 'unspecified' ? { routePolicy: input.routePolicy } : {}),
  };
  input.signal.throwIfAborted();
  const subscription = await input.services.ai.text.streamTurn(streamInput);
  const onAbort = () => {
    void subscription.cancel().catch(() => undefined);
  };
  input.signal.addEventListener('abort', onAbort, { once: true });

  const created = input.createdUnixSeconds();
  let headersWritten = false;
  let roleEmitted = false;
  let toolCallIndex = 0;

  const ensureHeaders = () => {
    if (headersWritten) return;
    headersWritten = true;
    input.outgoing.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
    });
  };

  try {
    if (input.signal.aborted || input.outgoing.destroyed) {
      return;
    }
    for await (const event of subscription) {
      if (input.signal.aborted || input.outgoing.destroyed) {
        break;
      }
      if (event.type === 'failed') {
        const mapped = mapRuntimeErrorToOpenAIError({
          reasonCode: event.reasonCode,
          message: event.reasonCode,
        });
        if (!headersWritten) {
          writeOpenAIError(input.outgoing, mapped);
          return;
        }
        input.outgoing.write(formatOpenAISseData(openAIErrorEnvelope(mapped).body));
        input.outgoing.write(OPENAI_SSE_DONE);
        input.outgoing.end();
        return;
      }

      if (event.type === 'delta') {
        ensureHeaders();
        const delta: Record<string, unknown> = { content: event.text };
        if (!roleEmitted) {
          delta.role = 'assistant';
          roleEmitted = true;
        }
        const chunk = buildChatCompletionStreamChunk({
          id: requestId,
          created,
          model: responseModel,
          delta,
          finishReason: null,
        });
        input.outgoing.write(formatOpenAISseData(chunk));
        continue;
      }

      if (event.type === 'tool-call') {
        ensureHeaders();
        const delta: Record<string, unknown> = {
          tool_calls: [
            {
              index: toolCallIndex,
              id: event.toolCall.id,
              type: 'function',
              function: {
                name: event.toolCall.name,
                arguments: JSON.stringify(event.toolCall.arguments),
              },
            },
          ],
        };
        toolCallIndex += 1;
        if (!roleEmitted) {
          delta.role = 'assistant';
          roleEmitted = true;
        }
        const chunk = buildChatCompletionStreamChunk({
          id: requestId,
          created,
          model: responseModel,
          delta,
          finishReason: null,
        });
        input.outgoing.write(formatOpenAISseData(chunk));
        continue;
      }

      if (event.type === 'completed') {
        ensureHeaders();
        const finalChunk = buildChatCompletionStreamChunk({
          id: requestId,
          created,
          model: responseModel,
          delta: {},
          finishReason: event.finishReason,
          includeUsage: normalized.includeUsage,
          usage: event.usage ? chatUsage(event.usage) : undefined,
        });
        input.outgoing.write(formatOpenAISseData(finalChunk));
        input.outgoing.write(OPENAI_SSE_DONE);
        input.outgoing.end();
        return;
      }
    }

    if (!input.outgoing.writableEnded && !input.outgoing.destroyed && !input.signal.aborted) {
      ensureHeaders();
      input.outgoing.write(OPENAI_SSE_DONE);
      input.outgoing.end();
    }
  } finally {
    input.signal.removeEventListener('abort', onAbort);
    await subscription.cancel().catch(() => undefined);
  }
}

async function handleEmbeddings(input: {
  readonly incoming: IncomingMessage;
  readonly body: unknown;
  readonly services: NimiElectronLocalAiBridgeServices;
  readonly extraSlotIds: readonly string[];
  readonly routePolicy?: NimiRoutePolicyConstraint;
  readonly signal: AbortSignal;
}): Promise<{ readonly body: unknown; readonly headers: Readonly<Record<string, string>> }> {
  if (!isRecord(input.body)) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_REQUEST_INVALID',
      'embeddings request body must be a JSON object.',
    );
  }
  const encodingFormat = normalizeOptionalText(input.body.encoding_format) || 'float';
  if (encodingFormat !== 'float') {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_UNSUPPORTED_FEATURE',
      'embeddings.encoding_format: only float embeddings are supported.',
      400,
    );
  }
  const dimensions = input.body.dimensions !== undefined && input.body.dimensions !== null && input.body.dimensions !== ''
    ? normalizePositiveInteger(input.body.dimensions, 'embeddings.dimensions')
    : undefined;
  const inputs = normalizeEmbeddingInput(input.body.input);
  const batches = partitionEmbeddingInputsByUtf8Budget(inputs);

  const purposeHeader = singleHeader(input.incoming.headers['x-nimi-embedding-purpose']);
  const purpose = normalizeEmbeddingPurpose(purposeHeader ?? input.body.purpose);
  const modelId = normalizeOptionalText(input.body.model);
  const selection = await resolveSlotSelection({
    incoming: input.incoming,
    bodyModel: modelId,
    services: input.services,
    extraSlotIds: input.extraSlotIds,
    signal: input.signal,
  });
  const responseModel = modelId || selection?.slotId || 'main';

  const allVectors: (readonly number[])[] = [];
  let observedSpaceId: string | undefined;
  let totalPromptTokens = 0;
  let totalTokens = 0;
  let hasUsage = false;

  for (const batch of batches) {
    input.signal.throwIfAborted();
    let result: Awaited<ReturnType<NimiElectronLocalAiBridgeServices['ai']['scenario']['execute']>>;
    try {
      result = await input.services.ai.scenario.execute(
        {
          type: 'text-embed',
          inputs: batch.items,
          ...(dimensions !== undefined ? { dimensions } : {}),
          ...(purpose !== undefined ? { purpose } : {}),
        },
        {
          signal: input.signal,
          ...(selection ? { selection } : {}),
          ...(input.routePolicy && input.routePolicy !== 'unspecified' ? { routePolicy: input.routePolicy } : {}),
        },
      );
    } catch (error) {
      throw mapRuntimeErrorToOpenAIError(error, {
        unconfiguredStatus: 409,
        unconfiguredCode: 'NIMI_EMBEDDING_SLOT_NOT_CONFIGURED',
        unconfiguredMessage: 'The requested Nimi embedding slot is not configured.',
      });
    }

    if (result.output.type !== 'text-embed') {
      throw new OpenAICompatibleGatewayError(
        'NIMI_OPENAI_RUNTIME_RESPONSE_INVALID',
        'Runtime returned a non-embedding output for text embeddings.',
        502,
        'server_error',
      );
    }

    const batchSpaceId = normalizeText(result.output.spaceId);
    if (observedSpaceId === undefined) {
      observedSpaceId = batchSpaceId;
    } else if (batchSpaceId && observedSpaceId && batchSpaceId !== observedSpaceId) {
      throw new OpenAICompatibleGatewayError(
        'NIMI_EMBEDDING_SPACE_DRIFT',
        `Embedding space changed mid-batch from "${observedSpaceId}" to "${batchSpaceId}".`,
        409,
        'conflict_error',
      );
    }

    for (const vector of result.output.vectors) {
      allVectors.push(vector);
    }
    if (result.output.usage) {
      hasUsage = true;
      totalPromptTokens += Number(result.output.usage.promptTokens ?? 0);
      totalTokens += Number(result.output.usage.totalTokens ?? result.output.usage.promptTokens ?? 0);
    }
  }

  const body = buildEmbeddingResponse({
    model: responseModel,
    embeddings: allVectors,
    usage: hasUsage ? { promptTokens: totalPromptTokens, totalTokens } : undefined,
    spaceId: observedSpaceId,
  });

  const headers: Record<string, string> = {};
  if (observedSpaceId) {
    headers['x-nimi-embedding-space-id'] = observedSpaceId;
  }
  return { body, headers };
}

async function handleImageGeneration(input: {
  readonly incoming: IncomingMessage;
  readonly body: unknown;
  readonly services: NimiElectronLocalAiBridgeServices;
  readonly extraSlotIds: readonly string[];
  readonly routePolicy?: NimiRoutePolicyConstraint;
  readonly createdUnixSeconds: () => number;
  readonly signal: AbortSignal;
}): Promise<unknown> {
  const normalized = normalizeLocalAppImageGenerationInput(input.body);
  const selection = await resolveSlotSelection({
    incoming: input.incoming,
    bodyModel: normalized.model,
    services: input.services,
    extraSlotIds: input.extraSlotIds,
    signal: input.signal,
  });
  const spec: NimiLocalAppImageGenerateSpec = {
    type: 'image-generate',
    prompt: normalized.prompt,
    negativePrompt: '',
    n: normalized.count,
    size: normalized.size ?? '',
    aspectRatio: '',
    quality: normalized.quality ?? '',
    style: normalized.style ?? '',
    ...(normalized.outputFormat ? { outputFormat: normalized.outputFormat } : {}),
  };

  const completed = await runScenarioJobToCompletion({
    services: input.services,
    spec,
    selection,
    routePolicy: input.routePolicy,
    signal: input.signal,
  });

  const bytesList = await readAllImageArtifactBytes(completed.artifacts, input.services, input.signal);
  return buildImagesB64Response(input.createdUnixSeconds(), bytesList);
}

async function handleImageEdit(input: {
  readonly incoming: IncomingMessage;
  readonly rawBody: Buffer;
  readonly services: NimiElectronLocalAiBridgeServices;
  readonly extraSlotIds: readonly string[];
  readonly routePolicy?: NimiRoutePolicyConstraint;
  readonly createdUnixSeconds: () => number;
  readonly signal: AbortSignal;
}): Promise<unknown> {
  const contentType = singleHeader(input.incoming.headers['content-type']) || '';
  const imageUploads: Array<{
    readonly role: 'source' | 'reference' | 'mask';
    readonly bytes: Uint8Array;
    readonly mimeType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
  }> = [];

  let prompt = '';
  let model: string | undefined;
  let count = 1;
  let size: string | undefined;
  let quality: string | undefined;
  let style: string | undefined;
  let outputFormat: 'png' | 'jpeg' | 'webp' | undefined;

  if (contentType.toLowerCase().includes('multipart/form-data')) {
    const form = await parseMultipartFormData(input.rawBody, contentType);
    prompt = normalizeText(form.get('prompt'));
    model = normalizeOptionalText(form.get('model'));
    const rawN = form.get('n');
    if (rawN !== null && rawN !== '') {
      count = normalizePositiveInteger(rawN, 'images.edits.n');
    }
    size = normalizeOptionalImageSize(form.get('size'), 'images.edits.size');
    quality = normalizeOptionalText(form.get('quality'));
    style = normalizeOptionalText(form.get('style'));
    outputFormat = normalizeOptionalOutputFormat(form.get('output_format'), 'images.edits.output_format');
    // Strictly enforce b64_json only — reject url with 400.
    normalizeResponseFormat(form.get('response_format'), {
      defaultFormat: 'b64_json',
      allowUrl: false,
      label: 'images.edits.response_format',
    });

    const imageEntries = [
      ...form.getAll('image'),
      ...form.getAll('image[]'),
    ];
    for (let i = 0; i < imageEntries.length; i += 1) {
      const entry = imageEntries[i];
      if (!(entry instanceof Blob)) {
        throw new OpenAICompatibleGatewayError(
          'NIMI_GATEWAY_REQUEST_INVALID',
          'images.edits.image must be an uploaded file.',
          400,
        );
      }
      const bytes = new Uint8Array(await entry.arrayBuffer());
      const filename = 'name' in entry && typeof entry.name === 'string' ? entry.name : undefined;
      const mimeType = inferImageUploadMimeType(entry.type, filename);
      imageUploads.push({
        role: i === 0 ? 'source' : 'reference',
        bytes,
        mimeType,
      });
    }

    const maskEntry = form.get('mask');
    if (maskEntry !== null && maskEntry !== '') {
      if (!(maskEntry instanceof Blob)) {
        throw new OpenAICompatibleGatewayError(
          'NIMI_GATEWAY_REQUEST_INVALID',
          'images.edits.mask must be an uploaded file.',
          400,
        );
      }
      const bytes = new Uint8Array(await maskEntry.arrayBuffer());
      const filename = 'name' in maskEntry && typeof maskEntry.name === 'string' ? maskEntry.name : undefined;
      const mimeType = inferImageUploadMimeType(maskEntry.type, filename);
      imageUploads.push({ role: 'mask', bytes, mimeType });
    }
  } else {
    const parsed = parseJsonBuffer(input.rawBody);
    if (!isRecord(parsed)) {
      throw new OpenAICompatibleGatewayError(
        'NIMI_GATEWAY_REQUEST_INVALID',
        'images.edits request body must be multipart/form-data or a JSON object.',
      );
    }
    prompt = normalizeText(parsed.prompt);
    model = normalizeOptionalText(parsed.model);
    if (parsed.n !== undefined && parsed.n !== null && parsed.n !== '') {
      count = normalizePositiveInteger(parsed.n, 'images.edits.n');
    }
    size = normalizeOptionalImageSize(parsed.size, 'images.edits.size');
    quality = normalizeOptionalText(parsed.quality);
    style = normalizeOptionalText(parsed.style);
    outputFormat = normalizeOptionalOutputFormat(parsed.output_format, 'images.edits.output_format');
    normalizeResponseFormat(parsed.response_format, {
      defaultFormat: 'b64_json',
      allowUrl: false,
      label: 'images.edits.response_format',
    });

    const rawImages = Array.isArray(parsed.image) ? parsed.image : (parsed.image !== undefined ? [parsed.image] : []);
    for (let i = 0; i < rawImages.length; i += 1) {
      const parsedImg = parseInlineImageField(rawImages[i], `images.edits.image[${i}]`);
      imageUploads.push({
        role: i === 0 ? 'source' : 'reference',
        bytes: parsedImg.bytes,
        mimeType: parsedImg.mimeType,
      });
    }
    if (parsed.mask !== undefined && parsed.mask !== null && parsed.mask !== '') {
      const parsedMask = parseInlineImageField(parsed.mask, 'images.edits.mask');
      imageUploads.push({ role: 'mask', bytes: parsedMask.bytes, mimeType: parsedMask.mimeType });
    }
  }

  if (!prompt) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_PROMPT_REQUIRED',
      'images.edits prompt is required.',
      400,
    );
  }
  if (imageUploads.length === 0) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_REQUEST_INVALID',
      'images.edits requires at least one source image.',
      400,
    );
  }
  if (count > 16) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_REQUEST_INVALID',
      'images.edits.n must be between 1 and 16.',
      400,
    );
  }

  const mediaInputs: NimiMediaInputItem[] = [];
  for (const upload of imageUploads) {
    input.signal.throwIfAborted();
    const uploaded = await input.services.ai.artifacts.upload({
      bytes: upload.bytes,
      mimeType: upload.mimeType,
    });
    mediaInputs.push({
      role: upload.role,
      mediaKind: 'image',
      ref: { artifactId: uploaded.artifactId },
    });
  }

  const selection = await resolveSlotSelection({
    incoming: input.incoming,
    bodyModel: model,
    services: input.services,
    extraSlotIds: input.extraSlotIds,
    signal: input.signal,
  });
  const spec: NimiLocalAppImageGenerateSpec = {
    type: 'image-generate',
    prompt,
    negativePrompt: '',
    n: count,
    size: size ?? '',
    aspectRatio: '',
    quality: quality ?? '',
    style: style ?? '',
    inputs: mediaInputs,
    ...(outputFormat ? { outputFormat } : {}),
  };

  const completed = await runScenarioJobToCompletion({
    services: input.services,
    spec,
    selection,
    routePolicy: input.routePolicy,
    signal: input.signal,
  });

  const bytesList = await readAllImageArtifactBytes(completed.artifacts, input.services, input.signal);
  return buildImagesB64Response(input.createdUnixSeconds(), bytesList);
}

async function handleAudioSpeech(input: {
  readonly incoming: IncomingMessage;
  readonly body: unknown;
  readonly services: NimiElectronLocalAiBridgeServices;
  readonly extraSlotIds: readonly string[];
  readonly routePolicy?: NimiRoutePolicyConstraint;
  readonly signal: AbortSignal;
}): Promise<{ readonly bytes: Uint8Array; readonly mimeType: string }> {
  const normalized = normalizeLocalAppSpeechInput(input.body);
  const selection = await resolveSlotSelection({
    incoming: input.incoming,
    bodyModel: normalized.model,
    services: input.services,
    extraSlotIds: input.extraSlotIds,
    signal: input.signal,
  });

  let voiceRef: { readonly type: 'preset' | 'voice-asset'; readonly id: string } | null = null;
  if (normalized.voice) {
    if (normalized.voice.startsWith('voice-asset:')) {
      const id = normalized.voice.slice('voice-asset:'.length).trim();
      voiceRef = id ? { type: 'voice-asset', id } : null;
    } else {
      voiceRef = { type: 'preset', id: normalized.voice };
    }
  } else {
    // Only resolve slot default voice when caller omits voice or passes "default".
    try {
      const snapshot = await input.services.aiConfig.get(
        selection?.slotId ? { slotId: selection.slotId } : undefined,
      );
      voiceRef = extractAudioSynthesizeDefaultVoice(
        snapshot as unknown as LocalAppAIConfigSlotSnapshotLike,
      );
    } catch {
      voiceRef = null;
    }
  }

  const completed = await runScenarioJobToCompletion({
    services: input.services,
    spec: {
      type: 'speech-synthesize',
      text: normalized.input,
      language: '',
      audioFormat: normalized.responseFormat,
      ...(normalized.speed !== undefined ? { speed: normalized.speed } : {}),
      emotion: '',
      voiceRef,
      timingMode: 'none',
      voiceRenderHints: null,
    },
    selection,
    routePolicy: input.routePolicy,
    signal: input.signal,
  });

  const audioArtifact = completed.artifacts.find((item) => item.mimeType.startsWith('audio/'))
    ?? completed.artifacts[0];
  if (!audioArtifact) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_OPENAI_RUNTIME_RESPONSE_INVALID',
      'Runtime speech synthesis completed without an audio artifact.',
      502,
      'server_error',
    );
  }
  const resolved = await readSingleArtifactBytes(audioArtifact, input.services, input.signal);
  return {
    bytes: resolved.bytes,
    mimeType: resolved.mimeType || audioMimeType(normalized.responseFormat),
  };
}

async function handleAudioTranscriptions(input: {
  readonly incoming: IncomingMessage;
  readonly rawBody: Buffer;
  readonly services: NimiElectronLocalAiBridgeServices;
  readonly extraSlotIds: readonly string[];
  readonly routePolicy?: NimiRoutePolicyConstraint;
  readonly signal: AbortSignal;
}): Promise<{ readonly contentType: string; readonly body: string }> {
  const contentType = singleHeader(input.incoming.headers['content-type']) || '';
  if (!contentType.toLowerCase().includes('multipart/form-data')) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_CONTENT_TYPE_INVALID',
      'audio.transcriptions requires multipart/form-data.',
      400,
    );
  }

  const form = await parseMultipartFormData(input.rawBody, contentType);
  const fileEntry = form.get('file');
  if (!(fileEntry instanceof Blob)) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_REQUEST_INVALID',
      'audio.transcriptions requires a file field.',
      400,
    );
  }
  const audioBytes = new Uint8Array(await fileEntry.arrayBuffer());
  if (audioBytes.byteLength === 0) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_REQUEST_INVALID',
      'audio.transcriptions file must not be empty.',
      400,
    );
  }
  const filename = 'name' in fileEntry && typeof fileEntry.name === 'string' ? fileEntry.name : undefined;
  const uploadMime = inferAudioUploadMimeType(fileEntry.type, filename);

  const model = normalizeOptionalText(form.get('model'));
  const language = normalizeText(form.get('language'));
  const prompt = normalizeText(form.get('prompt'));
  const rawResponseFormat = form.get('response_format');
  if (rawResponseFormat !== null && typeof rawResponseFormat !== 'string') {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_REQUEST_INVALID',
      'audio.transcriptions.response_format must be a string.',
      400,
    );
  }
  const requestedResponseFormat = normalizeText(rawResponseFormat).toLowerCase();
  if (requestedResponseFormat && !SUPPORTED_TRANSCRIPTION_RESPONSE_FORMATS.has(requestedResponseFormat)) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_UNSUPPORTED_FEATURE',
      `Unsupported audio.transcriptions.response_format: ${requestedResponseFormat}.`,
      400,
    );
  }
  const granularities = [
    ...form.getAll('timestamp_granularities[]'),
    ...form.getAll('timestamp_granularities'),
  ].map((entry) => normalizeText(entry).toLowerCase()).filter(Boolean);
  const timestamps = granularities.length > 0 || requestedResponseFormat === 'verbose_json'
    ? true
    : undefined;

  input.signal.throwIfAborted();
  const uploaded = await input.services.ai.artifacts.upload(
    uploadMime === 'audio/flac'
      ? { bytes: audioBytes, mimeType: uploadMime, audioPreparation: { profile: 'canonical-pcm-v1' } }
      : { bytes: audioBytes, mimeType: uploadMime },
  );

  const selection = await resolveSlotSelection({
    incoming: input.incoming,
    bodyModel: model,
    services: input.services,
    extraSlotIds: input.extraSlotIds,
    signal: input.signal,
  });
  const completed = await runScenarioJobToCompletion({
    services: input.services,
    spec: {
      type: 'speech-transcribe',
      mimeType: uploaded.mimeType,
      language,
      ...(timestamps !== undefined ? { timestamps } : {}),
      prompt,
      responseFormat: requestedResponseFormat,
      inputs: [{ role: 'source', mediaKind: 'audio', ref: { artifactId: uploaded.artifactId } }],
    },
    selection,
    routePolicy: input.routePolicy,
    signal: input.signal,
  });

  const transcript = completed.transcription;
  if (!transcript) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_OPENAI_RUNTIME_RESPONSE_INVALID',
      'Runtime speech transcription completed without transcript output.',
      502,
      'server_error',
    );
  }

  return formatTranscriptionResponse({
    responseFormat: requestedResponseFormat || 'json',
    text: transcript.text,
    language: transcript.language,
    words: transcript.words,
  });
}

async function handleRerank(input: {
  readonly incoming: IncomingMessage;
  readonly body: unknown;
  readonly services: NimiElectronLocalAiBridgeServices;
  readonly extraSlotIds: readonly string[];
  readonly routePolicy?: NimiRoutePolicyConstraint;
  readonly signal: AbortSignal;
}): Promise<unknown> {
  const normalized = normalizeRerankInput(input.body);
  const selection = await resolveSlotSelection({
    incoming: input.incoming,
    bodyModel: normalized.model,
    services: input.services,
    extraSlotIds: input.extraSlotIds,
    signal: input.signal,
  });
  const responseModel = normalized.model || selection?.slotId || 'main';

  const result = await input.services.ai.scenario.execute(
    {
      type: 'text-rerank',
      query: normalized.query,
      documents: normalized.documents,
    },
    {
      signal: input.signal,
      ...(selection ? { selection } : {}),
      ...(input.routePolicy && input.routePolicy !== 'unspecified' ? { routePolicy: input.routePolicy } : {}),
    },
  );

  if (result.output.type !== 'text-rerank') {
    throw new OpenAICompatibleGatewayError(
      'NIMI_OPENAI_RUNTIME_RESPONSE_INVALID',
      'Runtime returned a non-rerank output for /v1/rerank.',
      502,
      'server_error',
    );
  }

  return buildRerankResponse({
    id: result.traceId ? `rerank-${result.traceId}` : `rerank-${randomUUID()}`,
    model: responseModel,
    results: result.output.results,
    documents: normalized.documents,
    topN: normalized.topN,
    returnDocuments: normalized.returnDocuments,
  });
}

const TERMINAL_JOB_STATUSES = new Set(['completed', 'failed', 'canceled', 'timeout']);

async function runScenarioJobToCompletion(input: {
  readonly services: NimiElectronLocalAiBridgeServices;
  readonly spec: Parameters<NimiElectronLocalAiBridgeServices['ai']['scenarioJobs']['submit']>[0];
  readonly selection?: NimiAppAIConfigSelection;
  readonly routePolicy?: NimiRoutePolicyConstraint;
  readonly signal: AbortSignal;
}): Promise<NimiLocalAppScenarioJob> {
  input.signal.throwIfAborted();
  const submitted = await input.services.ai.scenarioJobs.submit(input.spec, {
    ...(input.selection ? { selection: input.selection } : {}),
    ...(input.routePolicy && input.routePolicy !== 'unspecified' ? { routePolicy: input.routePolicy } : {}),
  });

  let finalJob = submitted.job;
  let cancelRequested = false;
  const cancelRunningJobOnce = async (): Promise<void> => {
    if (cancelRequested || TERMINAL_JOB_STATUSES.has(finalJob.status) || !finalJob.jobId) {
      return;
    }
    cancelRequested = true;
    await input.services.ai.scenarioJobs.cancel(finalJob.jobId, 'client-aborted').catch(() => undefined);
  };

  if (input.signal.aborted) {
    await cancelRunningJobOnce();
    input.signal.throwIfAborted();
  }

  if (!TERMINAL_JOB_STATUSES.has(finalJob.status)) {
    let subscription: Awaited<ReturnType<NimiElectronLocalAiBridgeServices['ai']['scenarioJobs']['subscribe']>>;
    try {
      subscription = await input.services.ai.scenarioJobs.subscribe(finalJob.jobId);
    } catch (error) {
      if (input.signal.aborted) {
        await cancelRunningJobOnce();
      }
      throw error;
    }

    const onAbort = () => {
      void subscription.cancel().catch(() => undefined);
      void cancelRunningJobOnce();
    };
    input.signal.addEventListener('abort', onAbort, { once: true });
    try {
      if (input.signal.aborted) {
        await subscription.cancel().catch(() => undefined);
        await cancelRunningJobOnce();
        input.signal.throwIfAborted();
      }
      for await (const event of subscription) {
        finalJob = event.job;
        if (TERMINAL_JOB_STATUSES.has(finalJob.status)) {
          break;
        }
        if (input.signal.aborted) {
          await cancelRunningJobOnce();
          input.signal.throwIfAborted();
        }
      }
    } finally {
      input.signal.removeEventListener('abort', onAbort);
      await subscription.cancel().catch(() => undefined);
    }

    if (!TERMINAL_JOB_STATUSES.has(finalJob.status)) {
      if (input.signal.aborted) {
        await cancelRunningJobOnce();
        input.signal.throwIfAborted();
      }
      const fetched = await input.services.ai.scenarioJobs.get(finalJob.jobId);
      finalJob = fetched.job;
    }
  }

  if (input.signal.aborted) {
    await cancelRunningJobOnce();
    input.signal.throwIfAborted();
  }
  if (finalJob.status !== 'completed') {
    throw mapRuntimeErrorToOpenAIError({
      reasonCode: finalJob.reasonCode || (finalJob.status === 'timeout' ? 'timeout' : finalJob.status === 'canceled' ? 'canceled' : 'ai-provider-internal'),
      message: finalJob.reasonDetail || `Scenario job ended with status "${finalJob.status}".`,
    });
  }
  return finalJob;
}

async function readAllImageArtifactBytes(
  artifacts: readonly NimiLocalAppScenarioArtifact[],
  services: NimiElectronLocalAiBridgeServices,
  signal: AbortSignal,
): Promise<Uint8Array[]> {
  if (artifacts.length === 0) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_OPENAI_RUNTIME_RESPONSE_INVALID',
      'Runtime image job completed without artifacts.',
      502,
      'server_error',
    );
  }
  const results: Uint8Array[] = [];
  for (const artifact of artifacts) {
    const resolved = await readSingleArtifactBytes(artifact, services, signal);
    results.push(resolved.bytes);
  }
  return results;
}

async function readSingleArtifactBytes(
  artifact: NimiLocalAppScenarioArtifact,
  services: NimiElectronLocalAiBridgeServices,
  signal: AbortSignal,
): Promise<{ readonly bytes: Uint8Array; readonly mimeType: string }> {
  signal.throwIfAborted();
  if (artifact.bytes instanceof Uint8Array && artifact.bytes.byteLength > 0) {
    return { bytes: artifact.bytes, mimeType: artifact.mimeType };
  }
  if (artifact.artifactId) {
    const read = await services.ai.artifacts.read(artifact.artifactId);
    signal.throwIfAborted();
    if (read.bytes instanceof Uint8Array && read.bytes.byteLength > 0) {
      return { bytes: read.bytes, mimeType: read.mimeType || artifact.mimeType };
    }
  }
  throw new OpenAICompatibleGatewayError(
    'NIMI_OPENAI_ARTIFACT_UNAVAILABLE',
    'Runtime artifact bytes are unavailable.',
    502,
    'server_error',
  );
}

async function readKnownSlotIds(
  services: NimiElectronLocalAiBridgeServices,
  extraSlotIds: readonly string[],
  signal: AbortSignal,
): Promise<ReadonlySet<string>> {
  signal.throwIfAborted();
  const known = new Set<string>(extraSlotIds);
  try {
    const rootSnapshot = await services.aiConfig.get({ includeRecords: true });
    signal.throwIfAborted();
    if (rootSnapshot.record?.slotId) {
      known.add(rootSnapshot.record.slotId);
    }
    for (const record of rootSnapshot.records ?? []) {
      if (record.slotId) {
        known.add(record.slotId);
      }
    }
  } catch (error) {
    if (signal.aborted) {
      throw error;
    }
    // Fall back to explicitly declared slotIds when directory lookup fails.
  }
  return known;
}

async function resolveSlotSelection(input: {
  readonly incoming: IncomingMessage;
  readonly bodyModel?: string;
  readonly services: NimiElectronLocalAiBridgeServices;
  readonly extraSlotIds: readonly string[];
  readonly signal: AbortSignal;
}): Promise<NimiAppAIConfigSelection | undefined> {
  const headerSlot = singleHeader(input.incoming.headers['x-nimi-slot-id'])?.trim();
  if (headerSlot) {
    if (!SLOT_ID_PATTERN.test(headerSlot)) {
      throw new OpenAICompatibleGatewayError(
        'NIMI_GATEWAY_REQUEST_INVALID',
        `Invalid X-Nimi-Slot-Id header: "${headerSlot}".`,
        400,
      );
    }
    return { slotId: headerSlot };
  }

  const model = normalizeOptionalText(input.bodyModel);
  if (!model) {
    return undefined;
  }
  if (model.startsWith('slot:')) {
    const candidate = model.slice('slot:'.length).trim();
    if (!SLOT_ID_PATTERN.test(candidate)) {
      throw new OpenAICompatibleGatewayError(
        'NIMI_GATEWAY_REQUEST_INVALID',
        `Invalid slot selector in model: "${model}".`,
        400,
      );
    }
    return { slotId: candidate };
  }
  if (!SLOT_ID_PATTERN.test(model)) {
    return undefined;
  }
  if (input.extraSlotIds.includes(model)) {
    return { slotId: model };
  }
  const knownSlotIds = await readKnownSlotIds(input.services, input.extraSlotIds, input.signal);
  if (knownSlotIds.has(model)) {
    return { slotId: model };
  }
  return undefined;
}

function parseInlineImageField(
  value: unknown,
  label: string,
): { readonly bytes: Uint8Array; readonly mimeType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif' } {
  if (typeof value !== 'string' || !value.trim()) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_REQUEST_INVALID',
      `${label} must be a data: URI or base64 image string.`,
      400,
    );
  }
  const trimmed = value.trim();
  if (trimmed.startsWith('data:')) {
    const parsed = parseDataUri(trimmed, label);
    const mimeType = inferImageUploadMimeType(parsed.mimeType);
    return { bytes: parsed.bytes, mimeType };
  }
  const bytes = decodeBase64Bytes(trimmed, label);
  return { bytes, mimeType: 'image/png' };
}

async function parseMultipartFormData(rawBody: Buffer, contentType: string): Promise<FormData> {
  try {
    const bodyCopy = new Uint8Array(rawBody.byteLength);
    bodyCopy.set(rawBody);
    const response = new Response(bodyCopy, {
      headers: { 'content-type': contentType },
    });
    return await response.formData();
  } catch {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_REQUEST_INVALID',
      'Malformed multipart/form-data payload.',
      400,
    );
  }
}

function verifyBearerNonce(
  authHeader: string | string[] | undefined,
  expectedNonceBuffer: Buffer | null,
): boolean {
  if (!expectedNonceBuffer) return false;
  const raw = singleHeader(authHeader);
  if (!raw) return false;
  const match = /^Bearer\s+(\S+)$/iu.exec(raw.trim());
  if (!match) return false;
  const candidate = Buffer.from(match[1]!, 'utf8');
  if (candidate.byteLength !== expectedNonceBuffer.byteLength) {
    return false;
  }
  return timingSafeEqual(candidate, expectedNonceBuffer);
}

function singleHeader(value: string | string[] | undefined): string | undefined {
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && value.length > 0) return value[0];
  return undefined;
}

function assertHttpMethod(actual: string, expected: string): void {
  if (actual !== expected) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_METHOD_NOT_ALLOWED',
      `Expected ${expected} for this OpenAI-compatible route.`,
      405,
    );
  }
}

async function readIncomingBuffer(
  incoming: IncomingMessage,
  maxBodyBytes: number,
  signal: AbortSignal,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of incoming) {
    signal.throwIfAborted();
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    total += buf.byteLength;
    if (total > maxBodyBytes) {
      throw new OpenAICompatibleGatewayError(
        'NIMI_OPENAI_REQUEST_TOO_LARGE',
        `Request body exceeds ${maxBodyBytes} bytes.`,
        413,
      );
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

async function readIncomingJson(
  incoming: IncomingMessage,
  maxBodyBytes: number,
  signal: AbortSignal,
): Promise<unknown> {
  const contentType = singleHeader(incoming.headers['content-type']) || '';
  if (contentType && !contentType.toLowerCase().includes('application/json')) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_CONTENT_TYPE_INVALID',
      'OpenAI-compatible JSON routes require application/json.',
      400,
    );
  }
  const buffer = await readIncomingBuffer(incoming, maxBodyBytes, signal);
  return parseJsonBuffer(buffer);
}

function parseJsonBuffer(buffer: Buffer): unknown {
  try {
    return JSON.parse(buffer.toString('utf8'));
  } catch {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_JSON_INVALID',
      'Request body must be valid JSON.',
      400,
    );
  }
}

function writeJson(
  outgoing: ServerResponse,
  status: number,
  body: unknown,
  extraHeaders?: Readonly<Record<string, string>>,
): void {
  if (outgoing.destroyed) return;
  outgoing.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...extraHeaders,
  });
  outgoing.end(JSON.stringify(body));
}

function writeOpenAIError(outgoing: ServerResponse, error: unknown): void {
  const envelope = openAIErrorEnvelope(error);
  writeJson(outgoing, envelope.status, envelope.body);
}

function validateMaxBodyBytes(value: number | undefined): number {
  if (value === undefined) return DEFAULT_MAX_BODY_BYTES;
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error('localAiBridge.maxBodyBytes must be a positive integer');
  }
  return value;
}

function validateExtraSlotIds(slotIds: readonly string[] | undefined): readonly string[] {
  if (!slotIds) return [];
  const validated: string[] = [];
  for (const id of slotIds) {
    if (typeof id !== 'string' || !SLOT_ID_PATTERN.test(id)) {
      throw new Error(`localAiBridge.slotIds contains invalid slotId: ${String(id)}`);
    }
    validated.push(id);
  }
  return Object.freeze(validated);
}
