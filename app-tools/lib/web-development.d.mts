import type { IncomingMessage, ServerResponse } from 'node:http';

import type { NimiWebClientConfig } from './web-server.mjs';
export {
  createNimiLocalWebDevServer, deterministicLocalWebPort, normalizeLocalWebHost,
  parseLocalWebPort, readLocalWebDevelopment, resolveLocalWebDevOrigin,
  type NimiWebClientConfig,
} from './web-server.mjs';
export {
  DEV_SHELL_JS_PATH,
  DEV_SHELL_PRELOAD_PATH,
  DEV_SHELL_PREFIX,
  buildDevInjectedHeadHtml,
  nimiAppVitePlugin,
  resolveAppShellBrowserDir,
  serializeSafeJsonForScript,
  type NimiAppVitePluginOptions,
} from './vite-plugin.mjs';

export function readWebDevelopment(manifest: unknown, options?: { realm?: 'official' | 'local'; env?: Record<string, string | undefined> }): Readonly<{
  site: URL; realm: URL; official: URL; command: string; script: string;
  config: Readonly<NimiWebClientConfig>;
}>;
export function isWebCoordinationPath(method: string, url: string): boolean;
export function webOriginGuard(site: URL): (request: IncomingMessage, response: ServerResponse, next: () => void) => void;
export function isSensitiveDevPath(filePath: string, root: string, publicDir?: string, tlsFiles?: readonly string[]): boolean;
export function readStandaloneWebRelease(appId: string, env: Record<string, string | undefined>): Readonly<NimiWebClientConfig>;
export function createCoordinationMiddleware(site: URL, realm: URL, config: NimiWebClientConfig, root: string, publicDir: string, tlsFiles: readonly string[]): (request: IncomingMessage, response: ServerResponse, next: () => void) => Promise<void>;
