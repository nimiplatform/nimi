// @nimi-authority: rule.nimi.sdks.feature-clients.r035
/**
 * Carrier-neutral error predicates for Runtime-managed App JSON and asset
 * storage (`storage.json` and `storage.assets`).
 *
 * Protected Electron carriers surface hyphenated BridgeError codes (`not-found`,
 * `already-exists`, `precondition-failed`, `content-conflict`, `integrity-failure`),
 * whereas remote and gRPC transports surface `APP_STORAGE_*` or gRPC status codes.
 */

const NOT_FOUND_TOKENS = new Set([
  'APP_STORAGE_ENTRY_NOT_FOUND',
  'ELECTRON_STANDARD_STORAGE_JSON_NOT_FOUND',
  'NOT_FOUND',
  'RUNTIME_GRPC_NOT_FOUND',
]);

const ALREADY_EXISTS_TOKENS = new Set([
  'APP_STORAGE_ENTRY_ALREADY_EXISTS',
  'ALREADY_EXISTS',
  'RUNTIME_GRPC_ALREADY_EXISTS',
]);

const CONFLICT_TOKENS = new Set([
  'APP_STORAGE_ENTRY_CONFLICT',
  'APP_STORAGE_PRECONDITION_FAILED',
  'CONTENT_CONFLICT',
  'PRECONDITION_FAILED',
  'FAILED_PRECONDITION',
  'INTEGRITY_FAILURE',
  'RUNTIME_GRPC_FAILED_PRECONDITION',
]);

function normalizeErrorToken(value: unknown): string {
  return String(value ?? '').trim().toUpperCase().replace(/[-\s]+/gu, '_');
}

function collectErrorCandidates(error: unknown): {
  readonly tokens: Set<string>;
  readonly grpcCodes: Set<number>;
} {
  const tokens = new Set<string>();
  const grpcCodes = new Set<number>();
  if (!error || typeof error !== 'object') {
    return { tokens, grpcCodes };
  }
  const visited = new Set<object>();
  const visit = (value: unknown, depth: number): void => {
    if (!value || typeof value !== 'object' || depth > 3 || visited.has(value)) return;
    visited.add(value);
    const record = value as Record<string, unknown>;
    for (const key of ['reasonCode', 'code', 'grpcCode'] as const) {
      const field = record[key];
      if (typeof field === 'number' && Number.isInteger(field)) {
        grpcCodes.add(field);
      } else if (typeof field === 'string' && field.trim()) {
        tokens.add(normalizeErrorToken(field));
      }
    }
    if (record.envelope && typeof record.envelope === 'object') {
      visit(record.envelope, depth + 1);
    }
    if (record.details && typeof record.details === 'object') {
      visit(record.details, depth + 1);
    }
  };
  visit(error, 0);
  return { tokens, grpcCodes };
}

export function isNimiStorageNotFoundError(error: unknown): boolean {
  const { tokens, grpcCodes } = collectErrorCandidates(error);
  if (grpcCodes.has(5)) return true;
  for (const token of tokens) {
    if (NOT_FOUND_TOKENS.has(token)) return true;
  }
  return false;
}

export function isNimiStorageAlreadyExistsError(error: unknown): boolean {
  const { tokens, grpcCodes } = collectErrorCandidates(error);
  if (grpcCodes.has(6)) return true;
  for (const token of tokens) {
    if (ALREADY_EXISTS_TOKENS.has(token)) return true;
  }
  return false;
}

export function isNimiStorageConflictError(error: unknown): boolean {
  const { tokens, grpcCodes } = collectErrorCandidates(error);
  if (grpcCodes.has(9)) return true;
  for (const token of tokens) {
    if (CONFLICT_TOKENS.has(token)) return true;
  }
  return false;
}
