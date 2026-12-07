import { projectPlainCloudModelTarget } from './capability-profile.js';

/**
 * Rejects the retired exact-Loadout Local mutation shape before protobuf
 * serialization can silently discard it. Full AIConfig validation remains
 * Runtime-owned; this guard only enforces the Local route hard cut.
 */
export function assertRouteOnlyLocalAIConfigIntents(
  capabilities: readonly unknown[],
  invalid: (message: string) => never,
): void {
  capabilities.forEach((value, index) => {
    const intent = asRecord(value);
    const route = asRecord(intent?.route);
    if (route?.oneofKind !== 'local') return;

    if (!hasExactKeys(route, ['oneofKind', 'local'])) {
      invalid(`AIConfig capability ${index} Local route must contain only the Local intent`);
    }
    const local = asRecord(route.local);
    if (!local || Object.keys(local).length !== 0) {
      invalid(`AIConfig capability ${index} Local intent must not contain a Loadout reference`);
    }
  });
}

/**
 * Rejects retired Cloud intent shapes (implementation, providerModelTarget,
 * connectorGrantId, remoteModelCatalogId) and enforces canonical CloudModelTarget.
 */
export function assertCanonicalCloudAIConfigIntents(
  capabilities: readonly unknown[],
  invalid: (message: string) => never,
): void {
  capabilities.forEach((value, index) => {
    const intent = asRecord(value);
    const route = asRecord(intent?.route);
    if (route?.oneofKind !== 'cloud') return;

    if (!hasExactKeys(route, ['oneofKind', 'cloud'])) {
      invalid(`AIConfig capability ${index} Cloud route must contain only the Cloud intent`);
    }
    const cloud = asRecord(route.cloud);
    if (!cloud || !hasExactKeys(cloud, ['connectorRef', 'target'])) {
      invalid(`AIConfig capability ${index} Cloud intent must contain only connectorRef and target`);
    }
    if (typeof cloud.connectorRef !== 'string' || !cloud.connectorRef.trim() || cloud.connectorRef.trim() !== cloud.connectorRef) {
      invalid(`AIConfig capability ${index} Cloud connectorRef is invalid`);
    }
    projectPlainCloudModelTarget(cloud.target, (detail) => (
      invalid(`AIConfig capability ${index} Cloud target is invalid: ${detail}`)
    ));
  });
}

/**
 * Rejects External intents carrying unexpected keys (such as a retired
 * targetRevision field) before protobuf serialization can silently strip them.
 */
export function assertExactExternalAIConfigIntents(
  capabilities: readonly unknown[],
  invalid: (message: string) => never,
): void {
  capabilities.forEach((value, index) => {
    const intent = asRecord(value);
    const route = asRecord(intent?.route);
    if (route?.oneofKind !== 'external') return;

    if (!hasExactKeys(route, ['oneofKind', 'external'])) {
      invalid(`AIConfig capability ${index} External route must contain only the External intent`);
    }
    const external = asRecord(route.external);
    if (!external || !hasExactKeys(external, ['executorRef', 'targetRef'])) {
      invalid(`AIConfig capability ${index} External intent must contain only executorRef and targetRef`);
    }
    if (typeof external.executorRef !== 'string' || !external.executorRef.trim() || external.executorRef.trim() !== external.executorRef) {
      invalid(`AIConfig capability ${index} External executorRef is invalid`);
    }
    if (typeof external.targetRef !== 'string' || !external.targetRef.trim() || external.targetRef.trim() !== external.targetRef) {
      invalid(`AIConfig capability ${index} External targetRef is invalid`);
    }
  });
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const canonical = [...expected].sort();
  return actual.length === canonical.length
    && actual.every((key, index) => key === canonical[index]);
}
