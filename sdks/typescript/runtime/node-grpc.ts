import type {
  CallOptions,
  ChannelCredentials,
  ChannelOptions,
  Client,
  ClientReadableStream,
  Metadata,
  ServiceError,
} from '@grpc/grpc-js';
import type { CoreTransport } from '../core-client';
import { getRuntimeWireCodec } from '../core-generated/runtime-wire-codecs';
import { asNimiError, ReasonCode } from '../types';
import type {
  CoreClientStreamRequest,
  CoreMetadata,
  CoreResponseMetadata,
  CoreStreamRequest,
  CoreUnaryRequest,
} from '../types';
import {
  collectResponseMetadata,
  collectStatusResponseMetadata,
  emitResponseMetadata,
  normalizeServiceError,
  toTransportError,
  type GrpcMetadataLike,
  type GrpcStatusLike,
} from './node-grpc-errors';
import {
  isImmediateExecutionMethod,
  projectImmediateExecutionFailure,
} from './immediate-execution-outcome';
import { normalizeRuntimeNodeGrpcEndpoint } from './node-grpc-security';

export { RuntimeNodeGrpcTransportError } from './node-grpc-errors';

type GrpcModule = typeof import('@grpc/grpc-js');
const RUNTIME_NODE_GRPC_MAX_BUFFERED_STREAM_CHUNKS = 1024;

export interface RuntimeNodeGrpcTlsOptions {
  readonly enabled?: boolean;
  readonly rootCertPem?: string;
  readonly serverName?: string;
}

export interface RuntimeNodeGrpcTransportOptions {
  readonly endpoint?: string;
  readonly tls?: RuntimeNodeGrpcTlsOptions;
  readonly bridge?: RuntimeNodeGrpcBridge;
}

export interface RuntimeNodeGrpcBridgeRequest {
  readonly endpoint: string;
  readonly methodId: string;
  readonly body: Uint8Array;
  readonly metadata?: CoreMetadata;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly responseMetadataObserver?: (metadata: CoreResponseMetadata) => void;
}

export interface RuntimeNodeGrpcBridgeClientStreamRequest {
  readonly endpoint: string;
  readonly methodId: string;
  readonly body: AsyncIterable<Uint8Array>;
  readonly metadata?: CoreMetadata;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly responseMetadataObserver?: (metadata: CoreResponseMetadata) => void;
}

export interface RuntimeNodeGrpcBridge {
  unary(request: RuntimeNodeGrpcBridgeRequest): Promise<Uint8Array>;
  serverStream(request: RuntimeNodeGrpcBridgeRequest): AsyncIterable<Uint8Array>;
  clientStream?(request: RuntimeNodeGrpcBridgeClientStreamRequest): Promise<Uint8Array>;
}

let grpcModulePromise: Promise<GrpcModule> | undefined;

function loadGrpcModule(): Promise<GrpcModule> {
  grpcModulePromise ??= import('@grpc/grpc-js');
  return grpcModulePromise;
}

function toChannelCredentials(grpc: GrpcModule, options: RuntimeNodeGrpcTransportOptions): ChannelCredentials {
  if (!options.tls?.enabled) {
    return grpc.credentials.createInsecure();
  }
  const rootCert = options.tls.rootCertPem ? Buffer.from(options.tls.rootCertPem, 'utf8') : undefined;
  return grpc.credentials.createSsl(rootCert);
}

function toChannelOptions(options: RuntimeNodeGrpcTransportOptions): ChannelOptions {
  const channelOptions: ChannelOptions = {
    'grpc.max_receive_message_length': 64 * 1024 * 1024,
    'grpc.max_send_message_length': 64 * 1024 * 1024,
  };
  const serverName = String(options.tls?.serverName || '').trim();
  if (serverName) {
    channelOptions['grpc.ssl_target_name_override'] = serverName;
    channelOptions['grpc.default_authority'] = serverName;
  }
  return channelOptions;
}

function toGrpcMetadata(
  grpc: GrpcModule,
  metadata: CoreMetadata | undefined,
): Metadata {
  const result = new grpc.Metadata();
  for (const [key, value] of runtimeMetadataEntries(metadata)) {
    result.set(key, value);
  }
  return result;
}

const RUNTIME_METADATA_HEADERS: Record<string, string> = {
  protocolversion: 'x-nimi-protocol-version',
  participantprotocolversion: 'x-nimi-participant-protocol-version',
  participantid: 'x-nimi-participant-id',
  domain: 'x-nimi-domain',
  appid: 'x-nimi-app-id',
  appinstanceid: 'x-nimi-app-instance-id',
  traceid: 'x-nimi-trace-id',
  idempotencykey: 'x-nimi-idempotency-key',
  callerkind: 'x-nimi-caller-kind',
  callerid: 'x-nimi-caller-id',
  surfaceid: 'x-nimi-surface-id',
  clientid: 'x-nimi-client-id',
};

const RETIRED_CALLER_AI_INPUT_METADATA_KEYS = new Set([
  'keysource',
  'providertype',
  'providerendpoint',
  'providerapikey',
]);

function isRetiredCallerAIInputMetadataKey(key: string): boolean {
  const normalized = key.trim().toLowerCase();
  const suffix = normalized.startsWith('x-nimi-') ? normalized.slice('x-nimi-'.length) : normalized;
  return RETIRED_CALLER_AI_INPUT_METADATA_KEYS.has(suffix.replaceAll('-', ''));
}

function runtimeMetadataEntries(
  metadata: CoreMetadata | undefined,
): Array<readonly [string, string]> {
  const entries: Array<readonly [string, string]> = [];
  for (const [key, value] of Object.entries(metadata ?? {})) {
    const normalizedValue = String(value || '').trim();
    if (!normalizedValue) {
      continue;
    }
    const normalizedKey = key.trim().toLowerCase();
    const compactKey = normalizedKey.replaceAll('-', '');
    const header = RUNTIME_METADATA_HEADERS[compactKey]
      ?? (normalizedKey.startsWith('x-nimi-') ? normalizedKey : '');
    if (header) {
      entries.push([header, normalizedValue]);
    }
  }
  return entries;
}

function validateRuntimeMetadataSecurity(
  metadata: CoreMetadata | undefined,
): void {
  for (const [key, value] of Object.entries(metadata ?? {})) {
    const normalizedKey = key.trim().toLowerCase();
    if (isRetiredCallerAIInputMetadataKey(normalizedKey)) {
      throw toTransportError(
        'SDK_TRANSPORT_INVALID',
        `Runtime metadata field ${key} is retired and not accepted`,
        { metadataKey: key },
        {
          actionHint: 'remove_caller_selected_ai_execution_metadata',
          retryable: false,
        },
      );
    }
    const normalizedValue = String(value || '').trim();
    if (!normalizedValue) {
      continue;
    }
    if (normalizedKey === 'authorization') {
      throw toTransportError(
        'SDK_TRANSPORT_INVALID',
        'Runtime authorization must use the transport auth channel, not metadata.authorization',
        { metadataKey: key },
        {
          actionHint: 'move_runtime_authorization_to_transport_auth',
          retryable: false,
        },
      );
    }
  }
}

function toCallOptions(timeoutMs: number | undefined): CallOptions {
  if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return {};
  }
  return { deadline: Date.now() + timeoutMs };
}

async function waitForImmediateRuntimeConnection(
  grpc: GrpcModule,
  client: Client,
  request: RuntimeNodeGrpcBridgeRequest,
  options: CallOptions,
): Promise<void> {
  if (!isImmediateExecutionMethod(request.methodId)) return;
  const channel = client.getChannel();
  const states = grpc.connectivityState;
  while (!request.signal?.aborted) {
    const state = channel.getConnectivityState(true);
    if (state === states.READY) return;
    if (state === states.TRANSIENT_FAILURE || state === states.SHUTDOWN) {
      throw toTransportError(
        'RUNTIME_GRPC_UNAVAILABLE',
        'Could not connect to Runtime before submitting the request.',
        { methodId: request.methodId },
        { actionHint: 'retry_or_check_runtime_daemon', retryable: true },
      );
    }
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => resolve();
      request.signal?.addEventListener('abort', onAbort, { once: true });
      channel.watchConnectivityState(state, options.deadline ?? Infinity, (error) => {
        request.signal?.removeEventListener('abort', onAbort);
        if (error) {
          reject(toTransportError(
            'RUNTIME_GRPC_DEADLINE_EXCEEDED',
            'The deadline expired before connecting to Runtime.',
            { methodId: request.methodId },
            { actionHint: 'retry_or_check_runtime_daemon', retryable: true },
          ));
        } else {
          resolve();
        }
      });
    });
  }
}

function assertMethodKind(methodId: string, actual: string, expected: string): void {
  if (actual !== expected) {
    throw toTransportError(
      'SDK_RUNTIME_METHOD_UNAVAILABLE',
      `${methodId} is ${actual}, not ${expected}`,
      { methodId, actual, expected },
    );
  }
}

export function createRuntimeNodeGrpcTransport(
  options: RuntimeNodeGrpcTransportOptions = {},
): CoreTransport {
  const endpoint = normalizeRuntimeNodeGrpcEndpoint(options.endpoint);
  if (!endpoint) {
    throw toTransportError(
      'SDK_RUNTIME_NODE_GRPC_ENDPOINT_REQUIRED',
      'node-grpc Runtime transport requires endpoint',
    );
  }
  let runtimePromise: Promise<{ readonly grpc: GrpcModule; readonly client: Client }> | undefined;
  const ensureRuntime = async () => {
    runtimePromise ??= (async () => {
      const grpc = await loadGrpcModule();
      return {
        grpc,
        client: new grpc.Client(endpoint, toChannelCredentials(grpc, options), toChannelOptions(options)),
      };
    })();
    return runtimePromise;
  };

  const invokeUnaryBytes = async (
    request: RuntimeNodeGrpcBridgeRequest,
    onSubmitted?: () => void,
  ): Promise<Uint8Array> => {
    validateRuntimeMetadataSecurity(request.metadata);
    if (request.signal?.aborted) {
      throw toTransportError(
        'OPERATION_ABORTED',
        `${request.methodId} was aborted`,
        { methodId: request.methodId },
        {
          actionHint: 'retry_if_still_needed',
          retryable: false,
        },
      );
    }
    if (options.bridge) {
      onSubmitted?.();
      return options.bridge.unary(request);
    }
    const runtime = await ensureRuntime();
    const callOptions = toCallOptions(request.timeoutMs);
    await waitForImmediateRuntimeConnection(runtime.grpc, runtime.client, request, callOptions);
    return new Promise<Uint8Array>((resolve, reject) => {
      let responseBytes: Uint8Array | undefined;
      let statusSeen = false;
      let settled = false;
      let abortHandler: (() => void) | undefined;
      const cleanup = () => {
        if (abortHandler) request.signal?.removeEventListener('abort', abortHandler);
      };

      const rejectOnce = (error: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      };
      const resolveAfterStatus = () => {
        if (settled || !statusSeen) return;
        if (!responseBytes) {
          rejectOnce(toTransportError(
            'SDK_RUNTIME_NODE_GRPC_EMPTY_RESPONSE',
            `${request.methodId} returned empty response payload`,
            { methodId: request.methodId },
          ));
          return;
        }
        settled = true;
        cleanup();
        resolve(responseBytes);
      };

      if (request.signal?.aborted) {
        rejectOnce(toTransportError(
          'OPERATION_ABORTED',
          `${request.methodId} was aborted`,
          { methodId: request.methodId },
          {
            actionHint: 'retry_if_still_needed',
            retryable: false,
          },
        ));
        return;
      }

      onSubmitted?.();
      const call = runtime.client.makeUnaryRequest<Uint8Array, Uint8Array>(
        request.methodId,
        (value) => Buffer.from(value),
        (value) => Uint8Array.from(value),
        request.body,
        toGrpcMetadata(runtime.grpc, request.metadata),
        callOptions,
        (error: ServiceError | null, response?: Uint8Array) => {
          if (error) {
            rejectOnce(normalizeServiceError(runtime.grpc, error));
            return;
          }
          responseBytes = response;
          resolveAfterStatus();
        },
      );

      call.on('metadata', (metadata: GrpcMetadataLike) => {
        if (settled) return;
        try {
          emitResponseMetadata(request.responseMetadataObserver, collectResponseMetadata(metadata));
        } catch (error) {
          rejectOnce(error);
          call.cancel();
        }
      });
      call.on('status', (status: GrpcStatusLike) => {
        if (settled) return;
        try {
          emitResponseMetadata(request.responseMetadataObserver, collectStatusResponseMetadata(status));
        } catch (error) {
          rejectOnce(error);
          call.cancel();
          return;
        }
        statusSeen = true;
        resolveAfterStatus();
      });

      if (request.signal) {
        abortHandler = () => {
          call.cancel();
          rejectOnce(toTransportError(
            'OPERATION_ABORTED',
            `${request.methodId} was aborted`,
            { methodId: request.methodId },
            {
              actionHint: 'retry_if_still_needed',
              retryable: false,
            },
          ));
        };
        if (!settled) request.signal.addEventListener('abort', abortHandler, { once: true });
      }
    });
  };

  const openStreamBytes = async (
    request: RuntimeNodeGrpcBridgeRequest,
    onSubmitted?: () => void,
  ): Promise<AsyncIterable<Uint8Array>> => {
    validateRuntimeMetadataSecurity(request.metadata);
    if (request.signal?.aborted) {
      throw toTransportError(
        'OPERATION_ABORTED',
        `${request.methodId} was aborted`,
        { methodId: request.methodId },
        {
          actionHint: 'retry_if_still_needed',
          retryable: false,
        },
      );
    }
    if (options.bridge) {
      onSubmitted?.();
      return options.bridge.serverStream(request);
    }
    const runtime = await ensureRuntime();
    const callOptions = toCallOptions(request.timeoutMs);
    await waitForImmediateRuntimeConnection(runtime.grpc, runtime.client, request, callOptions);
    if (request.signal?.aborted) {
      throw toTransportError(
        'OPERATION_ABORTED',
        `${request.methodId} was aborted`,
        { methodId: request.methodId },
        {
          actionHint: 'retry_if_still_needed',
          retryable: false,
        },
      );
    }
    onSubmitted?.();
    const call = runtime.client.makeServerStreamRequest<Uint8Array, Uint8Array>(
      request.methodId,
      (value) => Buffer.from(value),
      (value) => Uint8Array.from(value),
      request.body,
      toGrpcMetadata(runtime.grpc, request.metadata),
      callOptions,
    );
    return nodeGrpcReadableStream(
      runtime.grpc,
      call,
      request.methodId,
      request.signal,
      request.responseMetadataObserver,
    );
  };

  const invokeClientStreamBytes = async (
    request: RuntimeNodeGrpcBridgeClientStreamRequest,
    onSubmitted?: () => void,
  ): Promise<Uint8Array> => {
    validateRuntimeMetadataSecurity(request.metadata);
    if (request.signal?.aborted) {
      throw toTransportError(
        'OPERATION_ABORTED',
        `${request.methodId} was aborted`,
        { methodId: request.methodId },
        {
          actionHint: 'retry_if_still_needed',
          retryable: false,
        },
      );
    }
    if (options.bridge) {
      if (!options.bridge.clientStream) {
        throw toTransportError(
          'SDK_RUNTIME_METHOD_UNAVAILABLE',
          `${request.methodId} requires bridge.clientStream`,
          { methodId: request.methodId },
        );
      }
      onSubmitted?.();
      return options.bridge.clientStream(request);
    }
    const runtime = await ensureRuntime();
    const callOptions = toCallOptions(request.timeoutMs);
    if (request.signal?.aborted) {
      throw toTransportError(
        'OPERATION_ABORTED',
        `${request.methodId} was aborted`,
        { methodId: request.methodId },
        {
          actionHint: 'retry_if_still_needed',
          retryable: false,
        },
      );
    }
    return new Promise<Uint8Array>((resolve, reject) => {
      let responseBytes: Uint8Array | undefined;
      let statusSeen = false;
      let settled = false;
      let abortHandler: (() => void) | undefined;
      let iterator: AsyncIterator<Uint8Array> | undefined;
      let iteratorClosed = false;
      let streamError: unknown;
      const stopController = new AbortController();

      const closeIterator = () => {
        if (iteratorClosed || !iterator) return;
        iteratorClosed = true;
        if (typeof iterator.return === 'function') {
          try {
            void Promise.resolve(iterator.return()).catch(() => undefined);
          } catch {
            // Best-effort producer cleanup on stream termination.
          }
        }
      };

      const stopPumping = () => {
        if (!stopController.signal.aborted) {
          stopController.abort();
        }
        closeIterator();
      };

      const cleanup = () => {
        if (abortHandler) request.signal?.removeEventListener('abort', abortHandler);
        stopPumping();
      };

      const rejectOnce = (error: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      };

      const resolveAfterStatus = () => {
        if (settled || !statusSeen) return;
        if (!responseBytes) {
          rejectOnce(toTransportError(
            'SDK_RUNTIME_NODE_GRPC_EMPTY_RESPONSE',
            `${request.methodId} returned empty response payload`,
            { methodId: request.methodId },
          ));
          return;
        }
        settled = true;
        cleanup();
        resolve(responseBytes);
      };

      onSubmitted?.();
      const call = runtime.client.makeClientStreamRequest<Uint8Array, Uint8Array>(
        request.methodId,
        (value) => Buffer.from(value),
        (value) => Uint8Array.from(value),
        toGrpcMetadata(runtime.grpc, request.metadata),
        callOptions,
        (error: ServiceError | null, response?: Uint8Array) => {
          if (error) {
            rejectOnce(normalizeServiceError(runtime.grpc, error));
            return;
          }
          responseBytes = response;
          resolveAfterStatus();
        },
      );

      call.on('error', (error: unknown) => {
        stopPumping();
        if (settled) return;
        if (isGrpcServiceError(error)) {
          rejectOnce(normalizeServiceError(runtime.grpc, error));
          return;
        }
        streamError ??= error;
        call.cancel();
      });

      call.on('close', () => {
        stopPumping();
        if (!settled && streamError !== undefined) {
          queueMicrotask(() => {
            if (!settled) {
              rejectOnce(streamError);
            }
          });
        }
      });

      call.on('metadata', (metadata: GrpcMetadataLike) => {
        if (settled) return;
        try {
          emitResponseMetadata(request.responseMetadataObserver, collectResponseMetadata(metadata));
        } catch (error) {
          rejectOnce(error);
          call.cancel();
        }
      });
      call.on('status', (status: GrpcStatusLike) => {
        if (settled) return;
        try {
          emitResponseMetadata(request.responseMetadataObserver, collectStatusResponseMetadata(status));
        } catch (error) {
          rejectOnce(error);
          call.cancel();
          return;
        }
        statusSeen = true;
        resolveAfterStatus();
      });

      if (request.signal) {
        abortHandler = () => {
          rejectOnce(toTransportError(
            'OPERATION_ABORTED',
            `${request.methodId} was aborted`,
            { methodId: request.methodId },
            {
              actionHint: 'retry_if_still_needed',
              retryable: false,
            },
          ));
          call.cancel();
        };
        if (!settled) request.signal.addEventListener('abort', abortHandler, { once: true });
      }

      const nextChunk = (source: AsyncIterator<Uint8Array>): Promise<IteratorResult<Uint8Array> | null> => {
        if (stopController.signal.aborted || settled) {
          return Promise.resolve(null);
        }
        return new Promise<IteratorResult<Uint8Array> | null>((resolveNext, rejectNext) => {
          const onStop = () => {
            stopController.signal.removeEventListener('abort', onStop);
            resolveNext(null);
          };
          stopController.signal.addEventListener('abort', onStop, { once: true });
          void Promise.resolve().then(() => source.next()).then(
            (result) => {
              stopController.signal.removeEventListener('abort', onStop);
              if (stopController.signal.aborted || settled) {
                resolveNext(null);
                return;
              }
              resolveNext(result);
            },
            (error) => {
              stopController.signal.removeEventListener('abort', onStop);
              if (stopController.signal.aborted || settled) {
                resolveNext(null);
                return;
              }
              rejectNext(error);
            },
          );
        });
      };

      const waitForDrain = (): Promise<boolean> => {
        if (stopController.signal.aborted || settled) {
          return Promise.resolve(false);
        }
        return new Promise<boolean>((resolveDrain) => {
          const onDone = (canContinue: boolean) => {
            call.off('drain', onDrain);
            call.off('close', onStop);
            call.off('error', onStop);
            stopController.signal.removeEventListener('abort', onStop);
            resolveDrain(canContinue);
          };
          const onDrain = () => onDone(!stopController.signal.aborted && !settled);
          const onStop = () => onDone(false);
          call.once('drain', onDrain);
          call.once('close', onStop);
          call.once('error', onStop);
          stopController.signal.addEventListener('abort', onStop, { once: true });
        });
      };

      void (async () => {
        try {
          iterator = request.body[Symbol.asyncIterator]();
          if (stopController.signal.aborted || settled) {
            closeIterator();
            return;
          }
          for (;;) {
            const step = await nextChunk(iterator);
            if (!step || stopController.signal.aborted || settled) {
              closeIterator();
              return;
            }
            if (step.done) {
              iteratorClosed = true;
              break;
            }
            if (!call.write(step.value)) {
              const drained = await waitForDrain();
              if (!drained) {
                closeIterator();
                return;
              }
            }
          }
          if (!stopController.signal.aborted && !settled) {
            call.end();
          }
        } catch (error) {
          closeIterator();
          if (!settled) {
            rejectOnce(error);
            call.cancel();
          }
        }
      })();
    });
  };

  return {
    async unary<Response = unknown, Body = unknown>(request: CoreUnaryRequest<Body>): Promise<Response> {
      let submitted = false;
      try {
        const codec = getRuntimeWireCodec(request.methodId);
        assertMethodKind(request.methodId, codec.kind, 'unary');
        const body = codec.encodeRequest(request.body);
        const response = await invokeUnaryBytes({
          endpoint,
          methodId: request.methodId,
          body,
          metadata: request.metadata,
          timeoutMs: request.timeoutMs,
          signal: request.signal,
          responseMetadataObserver: request.responseMetadataObserver,
        }, () => {
          submitted = true;
        });
        return codec.decodeResponse(response) as Response;
      } catch (error) {
        if (isImmediateExecutionMethod(request.methodId)) {
          throw projectImmediateExecutionFailure(error, {
            methodId: request.methodId,
            submitted,
            requestBody: request.body,
            defaultReasonCode: ReasonCode.SDK_RUNTIME_NODE_GRPC_UNARY_FAILED,
            defaultActionHint: 'check_runtime_endpoint_and_network',
            defaultSource: 'runtime',
          });
        }
        throw asNimiError(error, {
          reasonCode: ReasonCode.SDK_RUNTIME_NODE_GRPC_UNARY_FAILED,
          actionHint: 'check_runtime_endpoint_and_network',
          source: 'runtime',
        });
      }
    },

    serverStream<Response = unknown, Body = unknown>(
      request: CoreStreamRequest<Body>,
    ): AsyncIterable<Response> {
      let submitted = false;
      return decodeNodeGrpcServerStream<Response>(async () => {
        try {
          const codec = getRuntimeWireCodec(request.methodId);
          assertMethodKind(request.methodId, codec.kind, 'server_stream');
          const body = codec.encodeRequest(request.body);
          const stream = await openStreamBytes({
            endpoint,
            methodId: request.methodId,
            body,
            metadata: request.metadata,
            timeoutMs: request.timeoutMs,
            signal: request.signal,
            responseMetadataObserver: request.responseMetadataObserver,
          }, () => {
            submitted = true;
          });
          return { codec, stream };
        } catch (error) {
          if (isImmediateExecutionMethod(request.methodId)) {
            throw projectImmediateExecutionFailure(error, {
              methodId: request.methodId,
              submitted,
              requestBody: request.body,
              defaultReasonCode: ReasonCode.SDK_RUNTIME_NODE_GRPC_STREAM_OPEN_FAILED,
              defaultActionHint: 'check_runtime_endpoint_and_network',
              defaultSource: 'runtime',
            });
          }
          throw asNimiError(error, {
            reasonCode: ReasonCode.SDK_RUNTIME_NODE_GRPC_STREAM_OPEN_FAILED,
            actionHint: 'check_runtime_endpoint_and_network',
            source: 'runtime',
          });
        }
      }, (error) => (
        isImmediateExecutionMethod(request.methodId)
          ? projectImmediateExecutionFailure(error, {
              methodId: request.methodId,
              submitted,
              requestBody: request.body,
              defaultReasonCode: ReasonCode.SDK_RUNTIME_NODE_GRPC_STREAM_OPEN_FAILED,
              defaultActionHint: 'retry_or_reopen_stream',
              defaultSource: 'runtime',
            })
          : asNimiError(error, {
              reasonCode: ReasonCode.SDK_RUNTIME_NODE_GRPC_STREAM_OPEN_FAILED,
              actionHint: 'retry_or_reopen_stream',
              source: 'runtime',
            })
      ));
    },

    async clientStream<Response = unknown, Body = unknown>(
      request: CoreClientStreamRequest<Body>,
    ): Promise<Response> {
      try {
        const codec = getRuntimeWireCodec(request.methodId);
        assertMethodKind(request.methodId, codec.kind, 'client_stream');
        const encodedBody: AsyncIterable<Uint8Array> = {
          [Symbol.asyncIterator](): AsyncIterator<Uint8Array> {
            const sourceIterator = request.body[Symbol.asyncIterator]();
            let closed = false;
            const closeSource = (): Promise<IteratorResult<Uint8Array>> => {
              if (closed) {
                return Promise.resolve({ done: true, value: undefined });
              }
              closed = true;
              if (typeof sourceIterator.return !== 'function') {
                return Promise.resolve({ done: true, value: undefined });
              }
              return Promise.resolve(sourceIterator.return()).then(() => ({ done: true, value: undefined }));
            };
            return {
              async next(): Promise<IteratorResult<Uint8Array>> {
                if (closed) {
                  return { done: true, value: undefined };
                }
                const result = await sourceIterator.next();
                if (closed || result.done) {
                  closed = true;
                  return { done: true, value: undefined };
                }
                return { done: false, value: codec.encodeRequest(result.value) };
              },
              return(): Promise<IteratorResult<Uint8Array>> {
                return closeSource();
              },
              throw(error?: unknown): Promise<IteratorResult<Uint8Array>> {
                if (closed) {
                  return Promise.resolve({ done: true, value: undefined });
                }
                closed = true;
                if (typeof sourceIterator.throw === 'function') {
                  return Promise.resolve(sourceIterator.throw(error)).then(() => ({ done: true, value: undefined }));
                }
                if (typeof sourceIterator.return === 'function') {
                  return Promise.resolve(sourceIterator.return()).then(() => ({ done: true, value: undefined }));
                }
                return Promise.resolve({ done: true, value: undefined });
              },
            };
          },
        };
        const response = await invokeClientStreamBytes({
          endpoint,
          methodId: request.methodId,
          body: encodedBody,
          metadata: request.metadata,
          timeoutMs: request.timeoutMs,
          signal: request.signal,
          responseMetadataObserver: request.responseMetadataObserver,
        });
        return codec.decodeResponse(response) as Response;
      } catch (error) {
        throw asNimiError(error, {
          reasonCode: ReasonCode.SDK_RUNTIME_NODE_GRPC_STREAM_OPEN_FAILED,
          actionHint: 'check_runtime_endpoint_and_network',
          source: 'runtime',
        });
      }
    },
  };
}

function decodeNodeGrpcServerStream<Response>(
  open: () => Promise<{
    readonly codec: ReturnType<typeof getRuntimeWireCodec>;
    readonly stream: AsyncIterable<Uint8Array>;
  }>,
  normalizeError?: (error: unknown) => unknown,
): AsyncIterable<Response> {
  return {
    [Symbol.asyncIterator](): AsyncIterator<Response> {
      let closed = false;
      let source: Promise<{
        readonly codec: ReturnType<typeof getRuntimeWireCodec>;
        readonly stream: AsyncIterable<Uint8Array>;
      }> | undefined;
      let sourceIterator: AsyncIterator<Uint8Array> | undefined;

      const ensureIterator = async (): Promise<{
        readonly codec: ReturnType<typeof getRuntimeWireCodec>;
        readonly iterator: AsyncIterator<Uint8Array>;
      }> => {
        source ??= open();
        const opened = await source;
        sourceIterator ??= opened.stream[Symbol.asyncIterator]();
        return { codec: opened.codec, iterator: sourceIterator };
      };

      const closeSource = () => {
        const closeIterator = (iterator: AsyncIterator<Uint8Array>) => {
          if (typeof iterator.return === 'function') {
            void Promise.resolve(iterator.return()).catch(() => undefined);
          }
        };
        if (sourceIterator) {
          closeIterator(sourceIterator);
          return;
        }
        if (source) {
          void source.then((opened) => {
            sourceIterator ??= opened.stream[Symbol.asyncIterator]();
            closeIterator(sourceIterator);
          }).catch(() => undefined);
        }
      };

      return {
        next: async (): Promise<IteratorResult<Response>> => {
          if (closed) {
            return { done: true, value: undefined };
          }
          try {
            const { codec, iterator } = await ensureIterator();
            if (closed) {
              return { done: true, value: undefined };
            }
            const result = await iterator.next();
            if (closed || result.done) {
              return { done: true, value: undefined };
            }
            return { done: false, value: codec.decodeResponse(result.value) as Response };
          } catch (error) {
            if (closed) {
              return { done: true, value: undefined };
            }
            throw normalizeError ? normalizeError(error) : asNimiError(error, {
              reasonCode: ReasonCode.SDK_RUNTIME_NODE_GRPC_STREAM_OPEN_FAILED,
              actionHint: 'retry_or_reopen_stream',
              source: 'runtime',
            });
          }
        },
        return: async (): Promise<IteratorResult<Response>> => {
          if (!closed) {
            closed = true;
            closeSource();
          }
          return { done: true, value: undefined };
        },
      };
    },
  };
}

function nodeGrpcReadableStream(
  grpc: GrpcModule,
  call: ClientReadableStream<Uint8Array>,
  methodId: string,
  signal: AbortSignal | undefined,
  responseMetadataObserver: ((metadata: CoreResponseMetadata) => void) | undefined,
): AsyncIterable<Uint8Array> {
  const queue: Uint8Array[] = [];
  const waiters: Array<{
    resolve: (result: IteratorResult<Uint8Array>) => void;
    reject: (error: unknown) => void;
  }> = [];
  let done = false;
  let pendingError: unknown;
  let abortHandler: (() => void) | undefined;
  const cleanup = () => {
    if (abortHandler) signal?.removeEventListener('abort', abortHandler);
  };

  const flush = () => {
    while (queue.length > 0 && waiters.length > 0) {
      const waiter = waiters.shift();
      const value = queue.shift();
      if (waiter && value) {
        waiter.resolve({ done: false, value });
      }
    }
    if (pendingError) {
      while (waiters.length > 0) {
        waiters.shift()?.reject(pendingError);
      }
      return;
    }
    if (done) {
      while (waiters.length > 0) {
        waiters.shift()?.resolve({ done: true, value: undefined });
      }
    }
  };

  const close = () => {
    cleanup();
    if (done) {
      return;
    }
    done = true;
    call.cancel();
    flush();
  };

  const failBackpressure = () => {
    if (done) {
      return;
    }
    pendingError = toTransportError(
      ReasonCode.SDK_RUNTIME_NODE_GRPC_STREAM_BACKPRESSURE,
      `${methodId} stream consumer is not draining fast enough`,
      {
        methodId,
        bufferedChunks: queue.length,
        maxBufferedChunks: RUNTIME_NODE_GRPC_MAX_BUFFERED_STREAM_CHUNKS,
      },
      {
        reasonCode: ReasonCode.SDK_RUNTIME_NODE_GRPC_STREAM_BACKPRESSURE,
        actionHint: 'consume_stream_events_or_cancel_the_stream',
        retryable: false,
      },
    );
    done = true;
    cleanup();
    call.cancel();
    flush();
  };

  call.on('data', (chunk: Uint8Array) => {
    if (done) {
      return;
    }
    if (queue.length >= RUNTIME_NODE_GRPC_MAX_BUFFERED_STREAM_CHUNKS && waiters.length === 0) {
      failBackpressure();
      return;
    }
    queue.push(chunk);
    flush();
  });
  const observeMetadata = (metadata: CoreResponseMetadata) => {
    if (pendingError) return;
    try {
      emitResponseMetadata(responseMetadataObserver, metadata);
    } catch (error) {
      pendingError = error;
      queue.length = 0;
      done = true;
      cleanup();
      call.cancel();
      flush();
    }
  };
  call.on('metadata', (metadata: GrpcMetadataLike) => {
    observeMetadata(collectResponseMetadata(metadata));
  });
  call.on('status', (status: GrpcStatusLike) => {
    observeMetadata(collectStatusResponseMetadata(status));
  });
  call.on('end', () => {
    done = true;
    cleanup();
    flush();
  });
  call.on('error', (error: ServiceError) => {
    cleanup();
    if (done) {
      return;
    }
    pendingError = normalizeServiceError(grpc, error);
    done = true;
    flush();
  });

  if (signal) {
    if (signal.aborted) {
      close();
      pendingError = toTransportError(
        'OPERATION_ABORTED',
        `${methodId} was aborted`,
        { methodId },
        {
          actionHint: 'retry_if_still_needed',
          retryable: false,
        },
      );
      flush();
    } else {
      abortHandler = () => {
        pendingError = toTransportError(
          'OPERATION_ABORTED',
          `${methodId} was aborted`,
          { methodId },
          {
            actionHint: 'retry_if_still_needed',
            retryable: false,
          },
        );
        close();
      };
      signal.addEventListener('abort', abortHandler, { once: true });
    }
  }

  return {
    [Symbol.asyncIterator](): AsyncIterator<Uint8Array> {
      return {
        next: async () => {
          if (queue.length > 0) {
            return { done: false, value: queue.shift() as Uint8Array };
          }
          if (pendingError) {
            const error = pendingError;
            pendingError = undefined;
            throw error;
          }
          if (done) {
            return { done: true, value: undefined };
          }
          return new Promise<IteratorResult<Uint8Array>>((resolve, reject) => {
            waiters.push({ resolve, reject });
          });
        },
        return: async () => {
          close();
          return { done: true, value: undefined };
        },
      };
    },
  };
}

function isGrpcServiceError(error: unknown): error is ServiceError {
  return Boolean(error)
    && typeof error === 'object'
    && typeof (error as { code?: unknown }).code === 'number';
}
