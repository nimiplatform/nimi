import { asRecord, localAppError } from './local-app-runtime-platform-validation.js';

export type NimiAppRerankSpec = {
  readonly type: 'text-rerank';
  readonly query: string;
} & (
  | { readonly documents: readonly string[]; readonly imageArtifactIds?: never }
  | { readonly documents?: never; readonly imageArtifactIds: readonly string[] }
);

export type NimiAppRerankOutput = {
  readonly type: 'text-rerank';
  readonly results: readonly { readonly index: number; readonly relevanceScore: number }[];
};

export function parseNimiAppRerankSpec(value: unknown): NimiAppRerankSpec {
  const spec = asRecord(value);
  const images = spec?.imageArtifactIds !== undefined;
  const candidates = images ? spec?.imageArtifactIds : spec?.documents;
  if (!spec || spec.type !== 'text-rerank' || Object.keys(spec).length !== 3
    || typeof spec.query !== 'string' || !spec.query.trim() || !Array.isArray(candidates)
    || !candidates.length || candidates.length > (images ? 40 : 1000)) {
    return localAppError('Invalid document reranking request.', 'SDK_AI_INPUT_INVALID', 'provide_query_and_documents');
  }
  const values: string[] = [];
  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || !candidate.trim() || (images &&
      (candidate.trim() !== candidate || new TextEncoder().encode(candidate).length > 128 || /[\u0000-\u001f\u007f]/u.test(candidate)))) {
      return localAppError('Invalid reranking candidate.', 'SDK_AI_INPUT_INVALID', 'provide_nonempty_documents');
    }
    values.push(candidate);
  }
  return Object.freeze({
    type: 'text-rerank',
    query: spec.query,
    ...(images ? { imageArtifactIds: Object.freeze(values) } : { documents: Object.freeze(values) }),
  });
}

export function parseNimiAppRerankOutput(value: unknown, count?: number): NimiAppRerankOutput {
  const output = asRecord(value);
  const invalid = () => localAppError('Invalid document reranking result.', 'SDK_AI_RUNTIME_OUTPUT_INVALID', 'check_runtime_output');
  if (!output || output.type !== 'text-rerank' || Object.keys(output).length !== 2 || !Array.isArray(output.results)
    || !output.results.length || output.results.length > 1000 || (count !== undefined && count !== output.results.length)) return invalid();
  const length = output.results.length;
  const seen = new Set<number>();
  let previous = Infinity;
  const results = [];
  for (let position = 0; position < length; position++) {
    const row = asRecord(output.results[position]);
    if (!row || Object.keys(row).length !== 2 || typeof row.index !== 'number' || !Number.isSafeInteger(row.index)
      || row.index < 0 || row.index >= length || seen.has(row.index)
      || typeof row.relevanceScore !== 'number' || !Number.isFinite(row.relevanceScore) || row.relevanceScore > previous) return invalid();
    previous = row.relevanceScore;
    seen.add(row.index);
    results.push(Object.freeze({ index: row.index, relevanceScore: row.relevanceScore }));
  }
  return Object.freeze({ type: 'text-rerank', results: Object.freeze(results) });
}
