import type { IncomingMessage, ServerResponse } from 'node:http';

export interface NimiWebClientConfig {
  readonly credentialMode?: 'same-origin-cookie';
  readonly appId: string;
  readonly clientId: string;
  readonly realmEnvironmentId: string;
  readonly officialWebBaseUrl: string;
  readonly realmBaseUrl: string;
  readonly redirectUri: string;
}
type LocalWebConfig = Readonly<NimiWebClientConfig & { localDev: true; credentialMode: 'same-origin-cookie' }>;
type LocalWebOptions = {
  root?: string;
  port?: number | string;
  env?: Record<string, string | undefined>;
};
type LocalWebOrigin = Readonly<{ host: string; port: number; site: URL; official: URL; config: LocalWebConfig }>;

export function normalizeLocalWebHost(appId: string, publicSlug?: string | null, root?: string): string;
export function deterministicLocalWebPort(appId: string): number;
export function parseLocalWebPort(value: number | string, label?: string): number;
export function resolveLocalWebDevOrigin(manifest: unknown, options?: LocalWebOptions): LocalWebOrigin;
export function readLocalWebDevelopment(manifest: unknown, options?: LocalWebOptions): LocalWebOrigin & Readonly<{
  command: string; script: string;
}>;
/** Server-only. Requires the live environment of nimi-app dev --platform web. */
export function createNimiLocalWebDevServer(options: { root: string; publicDir?: string }): Promise<Readonly<{
  host: '127.0.0.1';
  port: number;
  config: LocalWebConfig;
  middleware: (request: IncomingMessage, response: ServerResponse, next: () => void | Promise<void>) => void;
}>>;
