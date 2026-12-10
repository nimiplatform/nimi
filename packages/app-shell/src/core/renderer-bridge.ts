import {
  BridgeError, createNimiLocalAppStandardShellSurface as createSurface,
  getShellHostLocale as hostLocale, hasElectronInvoke as electronInvoke,
  hasElectronRuntime as electronRuntime, hasShellHostInvoke as hostInvoke,
  invoke, invokeShell as rawInvoke, listenShell as listen, openDesktopIntent as desktopIntent,
} from '@nimiplatform/kit/shell/renderer/bridge';
import type { NimiDesktopOpenResult, NimiHostLocale, NimiLocalAppStandardShell } from '@nimiplatform/sdk/app';
import type { NimiExecutionDiagnostic } from '@nimiplatform/sdk/types';

export type ShellInvoke = (command: string, payload?: unknown) => Promise<unknown>;
export type ShellEventUnsubscribe = () => void;
export interface StandardShellErrorEnvelope {
  readonly code: string;
  readonly reasonCode: string;
  readonly actionHint: string;
  readonly source: 'renderer' | 'electron' | 'runtime' | 'host';
  readonly details?: Record<string, unknown>;
  readonly diagnostic?: Record<string, unknown>;
}

export interface RendererBridgeError extends Error {
  readonly code?: string;
  readonly reasonCode?: string;
  readonly actionHint?: string;
  readonly source?: string;
  readonly details?: Record<string, unknown>;
  readonly diagnostic?: NimiExecutionDiagnostic;
  readonly envelope?: StandardShellErrorEnvelope;

  readonly command: string;
}

export const RendererBridgeError: new (
  message: string, command: string, envelope?: StandardShellErrorEnvelope,
) => RendererBridgeError = BridgeError as typeof RendererBridgeError;

export const hasElectronRuntime: () => boolean = electronRuntime;
export const hasElectronInvoke: () => boolean = electronInvoke;
export const hasShellHostInvoke: () => boolean = hostInvoke;
export function invokeShell<T>(command: string, payload?: unknown): Promise<T> {
  return electronInvoke() ? rawInvoke<T>(command, payload) : invoke(command, payload) as Promise<T>;
}
export const listenShell: (
  event: string,
  handler: (event: { event?: string; id?: number; payload: unknown }) => void,
) => Promise<ShellEventUnsubscribe> = listen;
export const invokeBridge: ShellInvoke = invoke;
export const openDesktopIntent: (request: unknown) => Promise<NimiDesktopOpenResult> = desktopIntent;
export const getShellHostLocale: () => Promise<NimiHostLocale | null> = hostLocale;
export const createNimiLocalAppStandardShellSurface: () => NimiLocalAppStandardShell = createSurface;
