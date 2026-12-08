export { OpenAICompatibleGatewayError } from '@nimiplatform/kit/core/openai-compat';
export { createOpenAICompatibleGateway } from './gateway.mjs';
export { createOpenAICompatibleRuntimeAdapter } from './runtime-adapter.mjs';
export {
  assertLoopbackHost,
  createOpenAICompatibleGatewayHttpServer,
  listenOpenAICompatibleGateway,
} from './server.mjs';
