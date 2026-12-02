import type { IncomingMessage, ServerResponse } from 'node:http';
import type { UserConfig } from 'vite';

export interface NimiWebClientConfig {
  readonly credentialMode?: 'same-origin-cookie';
  readonly appId: string;
  readonly clientId: string;
  readonly realmEnvironmentId: string;
  readonly officialWebBaseUrl: string;
  readonly realmBaseUrl: string;
  readonly redirectUri: string;
}
export function readWebDevelopment(manifest: unknown, options?: { realm?: 'official' | 'local'; env?: Record<string, string | undefined> }): Readonly<{
  site: URL; realm: URL; official: URL; command: string; script: string;
  config: Readonly<NimiWebClientConfig>;
}>;
export function isWebCoordinationPath(method: string, url: string): boolean;
export function webOriginGuard(site: URL): (request: IncomingMessage, response: ServerResponse, next: () => void) => void;
/** Server-only. Requires the live environment of nimi-app dev --platform web. */
export function createNimiLocalWebDevServer(options: { root: string; publicDir?: string }): Promise<Readonly<{
  host: '127.0.0.1';
  port: number;
  config: Readonly<NimiWebClientConfig & { localDev: true; credentialMode: 'same-origin-cookie' }>;
  middleware: (request: IncomingMessage, response: ServerResponse, next: () => void | Promise<void>) => void;
}>>;
export function nimiWebViteConfig(options: {
  root: string;
  env?: Record<string, string | undefined>;
  serve?: boolean;
  release?: boolean;
  credentialMode?: 'same-origin-cookie';
}): UserConfig;
