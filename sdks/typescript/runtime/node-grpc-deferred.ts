import type { CoreTransport } from '../core-client';
import { createNimiError, ReasonCode } from '../types';
import type {
  CoreClientStreamRequest,
  CoreStreamRequest,
  CoreUnaryRequest,
} from '../types';
import type { RuntimeNodeGrpcTransportOptions } from './node-grpc';

type RuntimeNodeGrpcModule = typeof import('./node-grpc');

let runtimeNodeGrpcModulePromise: Promise<RuntimeNodeGrpcModule> | undefined;

function loadRuntimeNodeGrpcModule(): Promise<RuntimeNodeGrpcModule> {
  if (!runtimeNodeGrpcModulePromise) {
    const dynamicImport = new Function('specifier', 'return import(specifier)') as (
      specifier: string,
    ) => Promise<RuntimeNodeGrpcModule>;
    runtimeNodeGrpcModulePromise = dynamicImport('./node-grpc.js');
  }
  return runtimeNodeGrpcModulePromise;
}

export function createDeferredRuntimeNodeGrpcTransport(
  options: RuntimeNodeGrpcTransportOptions = {},
): CoreTransport {
  const transportOptions = options;
  let transportPromise: Promise<CoreTransport> | undefined;
  const ensureTransport = async (): Promise<CoreTransport> => {
    transportPromise ??= loadRuntimeNodeGrpcModule()
      .then((module) => module.createRuntimeNodeGrpcTransport(transportOptions));
    return transportPromise;
  };
  return {
    async unary<Response = unknown, Body = unknown>(request: CoreUnaryRequest<Body>): Promise<Response> {
      return (await ensureTransport()).unary<Response, Body>(request);
    },
    serverStream<Response = unknown, Body = unknown>(
      request: CoreStreamRequest<Body>,
    ): AsyncIterable<Response> {
      return forwardDeferredRuntimeServerStream(async () => (await ensureTransport()).serverStream<Response, Body>(request));
    },
    async clientStream<Response = unknown, Body = unknown>(
      request: CoreClientStreamRequest<Body>,
    ): Promise<Response> {
      const transport = await ensureTransport();
      if (!transport.clientStream) {
        throw createNimiError({
          message: 'This transport does not support client-stream calls',
          reasonCode: ReasonCode.SDK_RUNTIME_METHOD_UNAVAILABLE,
          actionHint: 'use_admitted_protected_runtime_carrier',
          source: 'sdk',
        });
      }
      return transport.clientStream<Response, Body>(request);
    },
  };
}

function forwardDeferredRuntimeServerStream<Response>(
  open: () => Promise<AsyncIterable<Response>>,
): AsyncIterable<Response> {
  return {
    [Symbol.asyncIterator](): AsyncIterator<Response> {
      let closed = false;
      let source: Promise<AsyncIterable<Response>> | undefined;
      let sourceIterator: AsyncIterator<Response> | undefined;

      const ensureIterator = async (): Promise<AsyncIterator<Response>> => {
        source ??= open();
        const stream = await source;
        sourceIterator ??= stream[Symbol.asyncIterator]();
        return sourceIterator;
      };

      const closeSource = () => {
        const closeIterator = (iterator: AsyncIterator<Response>) => {
          if (typeof iterator.return === 'function') {
            void Promise.resolve(iterator.return()).catch(() => undefined);
          }
        };
        if (sourceIterator) {
          closeIterator(sourceIterator);
          return;
        }
        if (source) {
          void source.then((stream) => {
            sourceIterator ??= stream[Symbol.asyncIterator]();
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
            const iterator = await ensureIterator();
            if (closed) {
              return { done: true, value: undefined };
            }
            const result = await iterator.next();
            if (closed) {
              return { done: true, value: undefined };
            }
            return result;
          } catch (error) {
            if (closed) {
              return { done: true, value: undefined };
            }
            throw error;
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
