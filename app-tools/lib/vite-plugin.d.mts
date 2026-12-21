import type { Plugin } from 'vite';

export interface NimiAppVitePluginOptions {
  readonly root?: string;
  readonly env?: Record<string, string | undefined>;
  readonly release?: boolean;
  readonly credentialMode?: 'same-origin-cookie';
  readonly shellDistDir?: string;
  readonly injectShell?: boolean;
}

export declare const DEV_SHELL_PREFIX: string;
export declare const DEV_AGENT_CENTER_PATH: string;
export declare const STANDALONE_AGENT_CENTER_FILE: string;
export declare const DEV_SHELL_JS_PATH: string;
export declare const DEV_SHELL_PRELOAD_PATH: string;
export declare const DEV_PREVIEW_SANDBOX_PATH: string;
export declare const STANDALONE_SHELL_JS_FILE: string;
export declare const STANDALONE_SHELL_PRELOAD_FILE: string;

export function serializeSafeJsonForScript(value: unknown): string;
export function buildDevInjectedHeadHtml(
  bootstrap: Record<string, unknown>,
  options?: { readonly includeShellModule?: boolean },
): string;
export function resolveAppShellBrowserDir(root?: string, explicitDir?: string): string | null;
export function parseAppManifestV2(
  source: string | Record<string, unknown>,
  options?: { readonly requireSummary?: boolean },
): Readonly<Record<string, unknown> & { embodiment_formats?: readonly string[]; accepts_pc_work_handoff?: true; accepts_partner_chat?: true; cross_origin_isolation?: boolean }>;
export function projectShellBootstrapFromManifest(
  manifest: Readonly<Record<string, unknown>>,
  extras?: Readonly<Record<string, unknown>>,
): Record<string, unknown>;
export function nimiAppVitePlugin(options?: NimiAppVitePluginOptions): Plugin;
