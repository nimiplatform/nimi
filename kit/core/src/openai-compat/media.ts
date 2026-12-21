import { OpenAICompatibleGatewayError } from './errors.js';
import {
  encodeBase64Bytes,
  isRecord,
  normalizeMediaMimeType,
  normalizeOptionalImageSize,
  normalizeOptionalImageBackground,
  normalizeOptionalOutputFormat,
  normalizeOptionalPositiveInteger,
  normalizeOptionalText,
  normalizePositiveInteger,
  normalizeResponseFormat,
  normalizeText,
  omitUndefined,
  optionalBoolean,
  optionalNumber,
  requireBodyText,
} from './utils.js';

export type NormalizedImageGenerationInput = {
  readonly model?: string;
  readonly prompt: string;
  readonly count: number;
  readonly size?: string;
  readonly quality?: string;
  readonly style?: string;
  readonly background?: 'auto' | 'transparent' | 'opaque';
  readonly outputFormat?: 'png' | 'jpeg' | 'webp';
  readonly responseFormat: 'url' | 'b64_json';
};

export function normalizeLocalAppImageGenerationInput(
  body: unknown,
): NormalizedImageGenerationInput {
  if (!isRecord(body)) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_REQUEST_INVALID',
      'images.generations request body must be a JSON object.',
    );
  }
  const prompt = normalizeText(body.prompt);
  if (!prompt) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_PROMPT_REQUIRED',
      'images.generations prompt is required.',
    );
  }
  const count = normalizePositiveInteger(body.n ?? 1, 'images.generations.n');
  if (count > 16) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_REQUEST_INVALID',
      'images.generations.n must be between 1 and 16.',
    );
  }
  const responseFormat = normalizeResponseFormat(body.response_format, {
    defaultFormat: 'b64_json',
    allowUrl: false,
    label: 'images.generations.response_format',
  });
  return {
    model: normalizeOptionalText(body.model),
    prompt,
    count,
    size: normalizeOptionalImageSize(body.size),
    quality: normalizeOptionalText(body.quality),
    style: normalizeOptionalText(body.style),
    background: normalizeOptionalImageBackground(body.background),
    outputFormat: normalizeOptionalOutputFormat(body.output_format),
    responseFormat,
  };
}

export function buildImagesB64Response(
  created: number,
  images: readonly Uint8Array[],
): {
  readonly created: number;
  readonly data: readonly { readonly b64_json: string }[];
} {
  return {
    created,
    data: images.map((bytes) => ({ b64_json: encodeBase64Bytes(bytes) })),
  };
}

export type NormalizedLocalAppSpeechInput = {
  readonly model?: string;
  readonly input: string;
  readonly voice?: string;
  readonly responseFormat: string;
  readonly speed?: number;
};

export function normalizeLocalAppSpeechInput(body: unknown): NormalizedLocalAppSpeechInput {
  if (!isRecord(body)) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_REQUEST_INVALID',
      'audio.speech request body must be a JSON object.',
    );
  }
  const input = requireBodyText(body.input, 'audio.speech.input');
  const rawVoice = body.voice === undefined ? undefined : requireBodyText(body.voice, 'audio.speech.voice');
  const voice = rawVoice?.toLowerCase() === 'default' ? undefined : rawVoice;
  const responseFormat = (normalizeOptionalText(body.response_format) || 'mp3').toLowerCase();
  const speed = optionalNumber(body.speed, 'audio.speech.speed');
  return {
    model: normalizeOptionalText(body.model),
    input,
    voice,
    responseFormat,
    speed,
  };
}

export type NormalizedLocalAppRerankInput = {
  readonly model?: string;
  readonly query: string;
  readonly documents: readonly string[];
  readonly topN?: number;
  readonly returnDocuments: boolean;
};

export function normalizeRerankInput(body: unknown): NormalizedLocalAppRerankInput {
  if (!isRecord(body)) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_REQUEST_INVALID',
      'rerank request body must be a JSON object.',
    );
  }
  const query = requireBodyText(body.query, 'rerank.query');
  if (!Array.isArray(body.documents) || body.documents.length === 0) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_REQUEST_INVALID',
      'rerank.documents must be a non-empty array.',
    );
  }
  const documents = body.documents.map((entry, index) => {
    if (typeof entry === 'string') {
      const trimmed = entry.trim();
      if (!trimmed) {
        throw new OpenAICompatibleGatewayError(
          'NIMI_GATEWAY_REQUEST_INVALID',
          `rerank.documents[${index}] must not be empty.`,
        );
      }
      return entry;
    }
    if (isRecord(entry) && typeof entry.text === 'string' && entry.text.trim()) {
      return entry.text;
    }
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_REQUEST_INVALID',
      `rerank.documents[${index}] must be a non-empty string or { text: string }.`,
    );
  });
  const topN = normalizeOptionalPositiveInteger(body.top_n, 'rerank.top_n');
  const returnDocuments = optionalBoolean(body.return_documents, 'rerank.return_documents') === true;
  return {
    model: normalizeOptionalText(body.model),
    query,
    documents,
    topN,
    returnDocuments,
  };
}

export function buildRerankResponse(input: {
  readonly id: string;
  readonly model: string;
  readonly results: readonly { readonly index: number; readonly relevanceScore: number }[];
  readonly documents: readonly string[];
  readonly topN?: number;
  readonly returnDocuments: boolean;
}): {
  readonly id: string;
  readonly model: string;
  readonly results: readonly {
    readonly index: number;
    readonly relevance_score: number;
    readonly document?: { readonly text: string };
  }[];
} {
  const sliced = input.topN !== undefined ? input.results.slice(0, input.topN) : input.results;
  return {
    id: input.id,
    model: input.model,
    results: sliced.map((row) => ({
      index: row.index,
      relevance_score: row.relevanceScore,
      ...(input.returnDocuments && input.documents[row.index] !== undefined
        ? { document: { text: input.documents[row.index]! } }
        : {}),
    })),
  };
}

export function inferAudioUploadMimeType(
  contentType?: string,
  filename?: string,
): 'audio/wav' | 'audio/mpeg' | 'audio/flac' {
  const normalized = contentType ? normalizeMediaMimeType(contentType) : '';
  if (normalized === 'audio/wav' || normalized === 'audio/mpeg' || normalized === 'audio/flac') {
    return normalized;
  }
  const lowerName = (filename || '').trim().toLowerCase();
  if (lowerName.endsWith('.wav')) return 'audio/wav';
  if (lowerName.endsWith('.mp3') || lowerName.endsWith('.mpeg')) return 'audio/mpeg';
  if (lowerName.endsWith('.flac')) return 'audio/flac';
  throw new OpenAICompatibleGatewayError(
    'NIMI_GATEWAY_REQUEST_INVALID',
    `Unsupported transcription audio MIME type (${contentType || filename || '<empty>'}). Expected wav, mp3, or flac.`,
    400,
  );
}

export function inferImageUploadMimeType(
  contentType?: string,
  filename?: string,
): 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif' {
  const normalized = contentType ? normalizeMediaMimeType(contentType) : '';
  if (
    normalized === 'image/png'
    || normalized === 'image/jpeg'
    || normalized === 'image/webp'
    || normalized === 'image/gif'
  ) {
    return normalized;
  }
  const lowerName = (filename || '').trim().toLowerCase();
  if (lowerName.endsWith('.png')) return 'image/png';
  if (lowerName.endsWith('.jpg') || lowerName.endsWith('.jpeg')) return 'image/jpeg';
  if (lowerName.endsWith('.webp')) return 'image/webp';
  if (lowerName.endsWith('.gif')) return 'image/gif';
  throw new OpenAICompatibleGatewayError(
    'NIMI_GATEWAY_REQUEST_INVALID',
    `Unsupported image MIME type (${contentType || filename || '<empty>'}). Expected png, jpeg, webp, or gif.`,
    400,
  );
}

export function formatTranscriptionResponse(input: {
  readonly responseFormat?: string;
  readonly text: string;
  readonly language?: string;
  readonly words?: readonly { readonly text: string; readonly startSeconds: number; readonly endSeconds: number }[];
}): { readonly contentType: string; readonly body: string } {
  const format = normalizeText(input.responseFormat).toLowerCase() || 'json';
  if (format === 'text' || format === 'srt') {
    return { contentType: 'text/plain; charset=utf-8', body: input.text };
  }
  if (format === 'vtt') {
    return { contentType: 'text/vtt; charset=utf-8', body: input.text };
  }
  if (format === 'verbose_json') {
    return {
      contentType: 'application/json; charset=utf-8',
      body: JSON.stringify(omitUndefined({
        task: 'transcribe',
        language: input.language || '',
        text: input.text,
        words: (input.words ?? []).map((word) => ({
          word: word.text,
          start: word.startSeconds,
          end: word.endSeconds,
        })),
      })),
    };
  }
  return {
    contentType: 'application/json; charset=utf-8',
    body: JSON.stringify({ text: input.text }),
  };
}
