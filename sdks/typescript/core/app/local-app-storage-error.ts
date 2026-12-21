// @nimi-authority: rule.nimi.sdks.feature-clients.r035
/**
 * Carrier-neutral error predicates for Runtime-managed App JSON and asset
 * storage (`storage.json` and `storage.assets`).
 *
 * A Runtime reason identifies the operation. Generic shell classifications
 * and gRPC statuses are used only when the finer reason is unavailable.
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
  'APP_STORAGE_CONTENT_CONFLICT',
  'CONTENT_CONFLICT',
  'RUNTIME_GRPC_ABORTED',
]);

function normalizeErrorToken(value: unknown): string {
  return String(value ?? '').trim().toUpperCase().replace(/[-\s]+/gu, '_');
}

function collectErrorCandidates(error: unknown): {
  readonly tokens: Set<string>;
  readonly grpcCodes: Set<number>;
} {
  const tokens = new Set<string>();
  let reason: string | undefined;
  const grpcCodes = new Set<number>();
  if (!error || typeof error !== 'object') {
    return { tokens, grpcCodes };
  }
  const visited = new Set<object>();
  const visit = (value: unknown, depth: number): void => {
    if (!value || typeof value !== 'object' || depth > 3 || visited.has(value)) return;
    visited.add(value);
    const record = value as Record<string, unknown>;
    if (typeof record.reasonCode === 'string' && record.reasonCode.trim()) reason ??= normalizeErrorToken(record.reasonCode);
    if (typeof record.code === 'string' && record.code.trim()) tokens.add(normalizeErrorToken(record.code));
    if (typeof record.grpcCode === 'number' && Number.isInteger(record.grpcCode)) {
      grpcCodes.add(record.grpcCode);
    }
    if (record.envelope && typeof record.envelope === 'object') {
      visit(record.envelope, depth + 1);
    }
    if (record.details && typeof record.details === 'object') {
      visit(record.details, depth + 1);
    }
  };
  visit(error, 0);
  return { tokens: reason ? new Set([reason]) : tokens, grpcCodes };
}

function matchesStorageError(
  error: unknown,
  expectedTokens: ReadonlySet<string>,
  fallbackGrpcCode: number,
): boolean {
  const { tokens, grpcCodes } = collectErrorCandidates(error);
  for (const token of tokens) {
    if (expectedTokens.has(token)) return true;
  }
  return tokens.size === 0 && grpcCodes.has(fallbackGrpcCode);
}

export function isNimiStorageNotFoundError(error: unknown): boolean {
  return matchesStorageError(error, NOT_FOUND_TOKENS, 5);
}

export function isNimiStorageAlreadyExistsError(error: unknown): boolean {
  return matchesStorageError(error, ALREADY_EXISTS_TOKENS, 6);
}

export function isNimiStorageConflictError(error: unknown): boolean {
  return matchesStorageError(error, CONFLICT_TOKENS, 10);
}
