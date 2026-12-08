import { OpenAICompatibleGatewayError } from './errors.js';
import {
  embeddingUsage,
  normalizeText,
  optionalStringArray,
  utf8ByteLength,
  type OpenAIEmbeddingUsage,
} from './utils.js';

export const OPENAI_EMBEDDING_MAX_BATCH_ITEMS = 16;
export const OPENAI_EMBEDDING_MAX_ITEM_UTF8_BYTES = 32 * 1024;
export const OPENAI_EMBEDDING_MAX_BATCH_UTF8_BYTES = 64 * 1024;

export type OpenAIEmbeddingBatch = {
  readonly startIndex: number;
  readonly items: readonly string[];
  readonly totalUtf8Bytes: number;
};

export type OpenAIEmbeddingBatchLimits = {
  readonly maxItemsPerBatch?: number;
  readonly maxItemUtf8Bytes?: number;
  readonly maxBatchUtf8Bytes?: number;
};

export type OpenAIEmbeddingPurpose = 'retrieval-document' | 'retrieval-query';

export function normalizeEmbeddingInput(value: unknown): string[] {
  if (typeof value === 'string') {
    const text = value.trim();
    if (!text) {
      throw new OpenAICompatibleGatewayError(
        'NIMI_GATEWAY_REQUEST_INVALID',
        'embeddings.input must not be empty.',
      );
    }
    return [text];
  }
  if (Array.isArray(value)) {
    const items = optionalStringArray(value, 'embeddings.input') ?? [];
    if (items.length === 0) {
      throw new OpenAICompatibleGatewayError(
        'NIMI_GATEWAY_REQUEST_INVALID',
        'embeddings.input must include at least one non-empty string.',
      );
    }
    return items;
  }
  throw new OpenAICompatibleGatewayError(
    'NIMI_GATEWAY_REQUEST_INVALID',
    'embeddings.input must be a string or string array.',
  );
}

export function partitionEmbeddingInputsByUtf8Budget(
  inputs: readonly string[],
  limits?: OpenAIEmbeddingBatchLimits,
): readonly OpenAIEmbeddingBatch[] {
  const maxItems = limits?.maxItemsPerBatch ?? OPENAI_EMBEDDING_MAX_BATCH_ITEMS;
  const maxItemBytes = limits?.maxItemUtf8Bytes ?? OPENAI_EMBEDDING_MAX_ITEM_UTF8_BYTES;
  const maxBatchBytes = limits?.maxBatchUtf8Bytes ?? OPENAI_EMBEDDING_MAX_BATCH_UTF8_BYTES;

  if (!Array.isArray(inputs) || inputs.length === 0) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_REQUEST_INVALID',
      'embeddings.input must include at least one non-empty string.',
      400,
    );
  }

  // Validate every item upfront (fail-closed before executing any batch).
  const itemByteLengths: number[] = [];
  for (let i = 0; i < inputs.length; i += 1) {
    const item = inputs[i];
    if (typeof item !== 'string' || !item.trim()) {
      throw new OpenAICompatibleGatewayError(
        'NIMI_GATEWAY_REQUEST_INVALID',
        `embeddings.input[${i}] must be a non-empty string.`,
        400,
      );
    }
    const bytes = utf8ByteLength(item);
    if (bytes > maxItemBytes) {
      throw new OpenAICompatibleGatewayError(
        'NIMI_GATEWAY_EMBEDDING_ITEM_TOO_LARGE',
        `embeddings.input[${i}] exceeds the ${maxItemBytes}-byte UTF-8 per-item limit (${bytes} bytes).`,
        400,
      );
    }
    itemByteLengths.push(bytes);
  }

  const batches: OpenAIEmbeddingBatch[] = [];
  let currentItems: string[] = [];
  let currentStart = 0;
  let currentBytes = 0;

  for (let i = 0; i < inputs.length; i += 1) {
    const item = inputs[i]!;
    const bytes = itemByteLengths[i]!;
    const wouldExceedCount = currentItems.length >= maxItems;
    const wouldExceedBytes = currentItems.length > 0 && currentBytes + bytes > maxBatchBytes;
    if (wouldExceedCount || wouldExceedBytes) {
      batches.push(Object.freeze({
        startIndex: currentStart,
        items: Object.freeze(currentItems),
        totalUtf8Bytes: currentBytes,
      }));
      currentItems = [item];
      currentStart = i;
      currentBytes = bytes;
    } else {
      if (currentItems.length === 0) {
        currentStart = i;
      }
      currentItems.push(item);
      currentBytes += bytes;
    }
  }

  if (currentItems.length > 0) {
    batches.push(Object.freeze({
      startIndex: currentStart,
      items: Object.freeze(currentItems),
      totalUtf8Bytes: currentBytes,
    }));
  }

  return Object.freeze(batches);
}

export function normalizeEmbeddingPurpose(
  value: unknown,
): OpenAIEmbeddingPurpose | undefined {
  const text = normalizeText(value).toLowerCase();
  if (!text) return undefined;
  if (text === 'document' || text === 'retrieval-document' || text === 'retrieval_document') {
    return 'retrieval-document';
  }
  if (text === 'query' || text === 'retrieval-query' || text === 'retrieval_query') {
    return 'retrieval-query';
  }
  throw new OpenAICompatibleGatewayError(
    'NIMI_GATEWAY_REQUEST_INVALID',
    `Unsupported embedding purpose: ${text}. Expected "document" or "query".`,
    400,
  );
}

export type OpenAIEmbeddingResponseBody = {
  readonly object: 'list';
  readonly model: string;
  readonly data: readonly {
    readonly object: 'embedding';
    readonly embedding: readonly number[];
    readonly index: number;
  }[];
  readonly usage?: OpenAIEmbeddingUsage;
  readonly nimi_embedding_space_id?: string;
};

export function buildEmbeddingResponse(input: {
  readonly model: string;
  readonly embeddings: readonly (readonly number[])[];
  readonly usage?: unknown;
  readonly spaceId?: string;
}): OpenAIEmbeddingResponseBody {
  if (!Array.isArray(input.embeddings) || input.embeddings.length === 0) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_RUNTIME_RESPONSE_INVALID',
      'Runtime embedding returned no vectors.',
      502,
    );
  }
  const usage = embeddingUsage(input.usage);
  const spaceId = normalizeText(input.spaceId);
  return {
    object: 'list',
    model: input.model,
    data: input.embeddings.map((embedding, index) => ({
      object: 'embedding',
      embedding,
      index,
    })),
    ...(usage !== undefined ? { usage } : {}),
    ...(spaceId ? { nimi_embedding_space_id: spaceId } : {}),
  };
}
