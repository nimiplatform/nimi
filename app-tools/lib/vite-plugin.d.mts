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
export declare const DEV_SHELL_JS_PATH: string;
export declare const DEV_SHELL_PRELOAD_PATH: string;

export function serializeSafeJsonForScript(value: unknown): string;
export function buildDevInjectedHeadHtml(
  bootstrap: Record<string, unknown>,
  options?: { readonly includeShellModule?: boolean },
): string;
export function resolveAppShellBrowserDir(root?: string, explicitDir?: string): string | null;
export function nimiAppVitePlugin(options?: NimiAppVitePluginOptions): Plugin;
