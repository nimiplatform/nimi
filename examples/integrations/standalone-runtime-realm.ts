/**
 * Standalone Node.js / backend integration using `@nimiplatform/sdk/runtime`,
 * `@nimiplatform/sdk/ai` (`createNimiRuntimeAIModel`), and `@nimiplatform/sdk/realm`.
 *
 * Security boundary:
 * - Ordinary Nimi Apps MUST use `waitForNimiShell()` (`shell.scope.client`) and
 *   NEVER import `@nimiplatform/sdk/runtime` to bypass the Desktop/Host shell.
 * - Standalone `createRuntime()` is for authorized backend services, CLIs, or
 *   explicitly configured transports. Protected Desktop machine operations
 *   (such as `runtime.health()`) fail closed with `SDK_RUNTIME_METHOD_UNAVAILABLE`
 *   unless created with an admitted protected Desktop transport.
 */

import { createNimiRuntimeAIModel } from '@nimiplatform/sdk/ai';
import { textPart } from '@nimiplatform/sdk/contracts';
import { createRealm, type Realm, type RealmOptions } from '@nimiplatform/sdk/realm';
import { createRuntime, type Runtime, type RuntimeOptions } from '@nimiplatform/sdk/runtime';
import { extractNimiErrorFields, ReasonCode } from '@nimiplatform/sdk/types';

// #region runtime-client
export function createStandaloneRuntime(options: RuntimeOptions): Runtime {
  return createRuntime(options);
}

export async function generateWithStandaloneRuntime(
  runtime: Runtime,
  appId: string,
  prompt: string,
  options: { readonly subjectUserId?: string; readonly slotId?: string; readonly signal?: AbortSignal } = {},
): Promise<string> {
  const model = createNimiRuntimeAIModel({
    runtime,
    appId,
    ...(options.subjectUserId ? { subjectUserId: options.subjectUserId } : {}),
    ...(options.slotId ? { slotId: options.slotId } : {}),
  });
  const result = await model.generateText({
    messages: [{ role: 'user', content: [textPart(prompt)] }],
    ...(options.signal ? { signal: options.signal } : {}),
  });
  return result.text;
}
// #endregion runtime-client

// #region protected-boundary
export type ProtectedHealthCheckResult =
  | { readonly available: true; readonly status: number | string }
  | { readonly available: false; readonly reasonCode: string; readonly actionHint: string };

/**
 * Demonstrates the Desktop-protected boundary: calling `runtime.health()` on a
 * standard non-host `createRuntime()` client fails closed with
 * `ReasonCode.SDK_RUNTIME_METHOD_UNAVAILABLE`.
 */
export async function checkDesktopProtectedHealth(runtime: Runtime): Promise<ProtectedHealthCheckResult> {
  try {
    const response = await runtime.health();
    return { available: true, status: response.status };
  } catch (error) {
    const fields = extractNimiErrorFields(error);
    if (fields.reasonCode === ReasonCode.SDK_RUNTIME_METHOD_UNAVAILABLE) {
      return {
        available: false,
        reasonCode: fields.reasonCode,
        actionHint: fields.actionHint ?? 'use_admitted_protected_runtime_carrier',
      };
    }
    throw error;
  }
}
// #endregion protected-boundary

// #region realm-client
export function createStandaloneRealm(options: RealmOptions): Realm {
  return createRealm(options);
}

export async function readRealmCurrentAccount(realm: Realm) {
  return realm.me();
}
// #endregion realm-client
