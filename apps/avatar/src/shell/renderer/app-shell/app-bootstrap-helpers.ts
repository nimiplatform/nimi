import {
  getAvatarLaunchContext,
  installNimiShellRuntimeBridge,
  type AvatarLaunchContext,
  type NimiShellRuntimeBridgeResult,
} from '../bridge/index.js';

export function readNormalizedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function installAvatarRuntimeBridge(): NimiShellRuntimeBridgeResult {
  return installNimiShellRuntimeBridge();
}

export function errorMessage(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') {
    return error.message;
  }
  return error instanceof Error ? error.message : String(error);
}

export async function wait(ms: number): Promise<void> {
  await new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

export async function waitForAvatarLaunchContext(timeoutMs: number): Promise<AvatarLaunchContext> {
  const startedAt = Date.now();
  let lastError: unknown = null;
  while (Date.now() - startedAt < timeoutMs) {
    try {
      return await getAvatarLaunchContext();
    } catch (error) {
      lastError = error;
      await wait(100);
    }
  }
  throw new Error(`avatar launch context was not bound within ${timeoutMs}ms: ${errorMessage(lastError)}`);
}
