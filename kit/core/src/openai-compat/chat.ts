import { OpenAICompatibleGatewayError, unsupportedFeature } from './errors.js';
import {
  chatUsage,
  decodeBase64Bytes,
  isRecord,
  normalizeFinishReason,
  normalizeMediaMimeType,
  normalizeOptionalText,
  normalizePositiveInteger,
  normalizeText,
  omitUndefined,
  optionalBoolean,
  optionalNumber,
  parseDataUri,
  unixSeconds,
  type OpenAIChatUsage,
} from './utils.js';

export type OpenAIChatLocalAppMediaMime =
  | 'image/png'
  | 'image/jpeg'
  | 'image/webp'
  | 'image/gif'
  | 'audio/wav'
  | 'audio/mpeg'
  | 'video/mp4'
  | 'application/pdf';

const SUPPORTED_TEXT_IMAGE_MIMES = new Set<OpenAIChatLocalAppMediaMime>([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);

const SUPPORTED_TEXT_MEDIA_MIMES = new Set<OpenAIChatLocalAppMediaMime>([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'audio/wav',
  'audio/mpeg',
  'video/mp4',
  'application/pdf',
]);

export type OpenAIChatToolCall = {
  readonly id: string;
  readonly name: string;
  readonly arguments: Record<string, unknown>;
};

export type OpenAIChatOutputItem =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'reasoning-summary'; readonly text: string }
  | { readonly type: 'tool-call'; readonly toolCall: OpenAIChatToolCall };

export type OpenAIChatTurnItem =
  | { readonly type: 'output'; readonly output: OpenAIChatOutputItem }
  | {
      readonly type: 'tool-result';
      readonly toolResult: {
        readonly toolCallId: string;
        readonly toolName: string;
        readonly result: unknown;
        readonly isError?: boolean;
      };
    };

export type OpenAIChatTextPart =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image-url'; readonly url: string }
  | {
      readonly type: 'artifact-ref';
      readonly artifactId: string;
      readonly mediaType: OpenAIChatLocalAppMediaMime;
      readonly displayName?: string;
    };

export type OpenAIChatLocalAppMessage = {
  readonly role: 'system' | 'user' | 'assistant';
  readonly text: string;
  readonly turnItems?: readonly OpenAIChatTurnItem[];
  readonly parts?: readonly OpenAIChatTextPart[];
};

export type OpenAIChatLocalAppFunctionTool = {
  readonly type: 'function';
  readonly name: string;
  readonly description?: string;
  readonly inputSchema: Record<string, unknown>;
};

export type OpenAIChatLocalAppToolChoice =
  | 'auto'
  | 'none'
  | 'required'
  | { readonly type: 'tool'; readonly name: string };

export type OpenAIChatLocalAppResponseFormat =
  | { readonly type: 'text' }
  | { readonly type: 'json-object' }
  | {
      readonly type: 'json-schema';
      readonly schema: Record<string, unknown>;
      readonly name?: string;
      readonly description?: string;
      readonly strict?: boolean;
    };

export type OpenAIChatPendingAttachmentUpload = {
  readonly placeholderId: string;
  readonly kind: 'image-data-uri' | 'input-audio' | 'file-data-uri';
  readonly mimeType: OpenAIChatLocalAppMediaMime;
  readonly bytes: Uint8Array;
  readonly displayName?: string;
};

export type NormalizedLocalAppChatRequest = {
  readonly model?: string;
  readonly stream: boolean;
  readonly includeUsage: boolean;
  readonly pendingUploads: readonly OpenAIChatPendingAttachmentUpload[];
  readonly spec: {
    readonly messages: readonly OpenAIChatLocalAppMessage[];
    readonly tools?: readonly OpenAIChatLocalAppFunctionTool[];
    readonly toolChoice?: OpenAIChatLocalAppToolChoice;
    readonly responseFormat?: OpenAIChatLocalAppResponseFormat;
    readonly temperature?: number;
    readonly topP?: number;
    readonly maxTokens?: number;
    readonly topK?: number;
    readonly presencePenalty?: number;
    readonly frequencyPenalty?: number;
    readonly stop?: readonly string[];
    readonly seed?: number;
  };
};

type MutableAssistantMessage = {
  role: 'assistant';
  text: string;
  turnItems?: OpenAIChatTurnItem[];
};

type MutableMessage =
  | { role: 'system'; text: string }
  | { role: 'user'; text: string; parts?: OpenAIChatTextPart[] }
  | MutableAssistantMessage;

export function normalizeOpenAIChatToLocalAppSpec(body: unknown): NormalizedLocalAppChatRequest {
  if (!isRecord(body)) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_REQUEST_INVALID',
      'chat.completions request body must be a JSON object.',
    );
  }
  if (body.n !== undefined && body.n !== null && normalizePositiveInteger(body.n, 'chat.completions.n') !== 1) {
    throw unsupportedFeature('chat.completions.n', 'only n=1 is supported by this gateway.');
  }
  const stream = optionalBoolean(body.stream, 'chat.completions.stream') === true;
  let includeUsage = false;
  if (body.stream_options !== undefined && body.stream_options !== null) {
    if (!isRecord(body.stream_options)) {
      throw new OpenAICompatibleGatewayError(
        'NIMI_GATEWAY_REQUEST_INVALID',
        'chat.completions.stream_options must be an object.',
      );
    }
    includeUsage = optionalBoolean(body.stream_options.include_usage, 'chat.completions.stream_options.include_usage') === true;
  }

  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_REQUEST_INVALID',
      'chat.completions.messages must be a non-empty array.',
    );
  }

  const pendingUploads: OpenAIChatPendingAttachmentUpload[] = [];
  const toolCallNameById = new Map<string, string>();
  const normalizedMessages: MutableMessage[] = [];
  let uploadCounter = 0;

  for (let index = 0; index < body.messages.length; index += 1) {
    const rawMsg = body.messages[index];
    if (!isRecord(rawMsg)) {
      throw new OpenAICompatibleGatewayError(
        'NIMI_GATEWAY_REQUEST_INVALID',
        `chat.completions.messages[${index}] must be an object.`,
      );
    }
    const rawRole = normalizeText(rawMsg.role).toLowerCase();

    if (rawRole === 'system' || rawRole === 'developer') {
      const text = extractPlainTextFromContent(rawMsg.content);
      // Drop empty/whitespace-only system messages cleanly.
      if (!text.trim()) {
        continue;
      }
      normalizedMessages.push({ role: 'system', text });
      continue;
    }

    if (rawRole === 'user') {
      const normalizedUser = normalizeUserMessage(rawMsg.content, index, () => {
        uploadCounter += 1;
        return `__nimi_pending_upload_${uploadCounter}__`;
      }, pendingUploads);
      normalizedMessages.push(normalizedUser);
      continue;
    }

    if (rawRole === 'assistant') {
      const text = extractPlainTextFromContent(rawMsg.content);
      const rawToolCalls = rawMsg.tool_calls;
      const parsedToolCalls: OpenAIChatToolCall[] = [];
      if (rawToolCalls !== undefined && rawToolCalls !== null) {
        if (!Array.isArray(rawToolCalls)) {
          throw new OpenAICompatibleGatewayError(
            'NIMI_GATEWAY_REQUEST_INVALID',
            `chat.completions.messages[${index}].tool_calls must be an array.`,
          );
        }
        for (let tcIndex = 0; tcIndex < rawToolCalls.length; tcIndex += 1) {
          const parsed = parseOpenAIToolCall(rawToolCalls[tcIndex], index, tcIndex);
          toolCallNameById.set(parsed.id, parsed.name);
          parsedToolCalls.push(parsed);
        }
      }

      if (parsedToolCalls.length > 0) {
        const turnItems: OpenAIChatTurnItem[] = [];
        if (text.length > 0) {
          turnItems.push({ type: 'output', output: { type: 'text', text } });
        }
        for (const toolCall of parsedToolCalls) {
          turnItems.push({ type: 'output', output: { type: 'tool-call', toolCall } });
        }
        normalizedMessages.push({ role: 'assistant', text: '', turnItems });
      } else if (text.trim().length > 0) {
        normalizedMessages.push({ role: 'assistant', text });
      }
      continue;
    }

    if (rawRole === 'tool') {
      const toolCallId = normalizeText(rawMsg.tool_call_id);
      if (!toolCallId) {
        throw new OpenAICompatibleGatewayError(
          'NIMI_GATEWAY_REQUEST_INVALID',
          `chat.completions.messages[${index}].tool_call_id is required for role "tool".`,
        );
      }
      const explicitName = normalizeOptionalText(rawMsg.name);
      const resolvedName = explicitName ?? toolCallNameById.get(toolCallId);
      if (!resolvedName) {
        throw new OpenAICompatibleGatewayError(
          'NIMI_GATEWAY_REQUEST_INVALID',
          `chat.completions.messages[${index}] cannot resolve tool name for tool_call_id "${toolCallId}".`,
        );
      }
      const resultValue = parseToolResultContent(rawMsg.content);
      const isError = typeof rawMsg.is_error === 'boolean' ? rawMsg.is_error : undefined;
      const turnItem: OpenAIChatTurnItem = {
        type: 'tool-result',
        toolResult: {
          toolCallId,
          toolName: resolvedName,
          result: resultValue,
          ...(isError !== undefined ? { isError } : {}),
        },
      };
      const prev = normalizedMessages[normalizedMessages.length - 1];
      if (!prev || prev.role !== 'assistant') {
        throw new OpenAICompatibleGatewayError(
          'NIMI_GATEWAY_REQUEST_INVALID',
          `chat.completions.messages[${index}] role "tool" must follow an assistant message.`,
        );
      }
      if (!prev.turnItems) {
        prev.turnItems = [];
        if (prev.text.length > 0) {
          prev.turnItems.push({ type: 'output', output: { type: 'text', text: prev.text } });
          prev.text = '';
        }
      }
      prev.turnItems.push(turnItem);
      continue;
    }

    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_REQUEST_INVALID',
      `chat.completions.messages[${index}].role "${rawRole || '<empty>'}" is not supported.`,
    );
  }

  if (normalizedMessages.length === 0) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_REQUEST_INVALID',
      'chat.completions.messages must contain at least one non-empty message.',
    );
  }

  const tools = normalizeOpenAITools(body.tools);
  const toolChoice = normalizeOpenAIToolChoice(body.tool_choice);
  const responseFormat = normalizeOpenAIResponseFormat(body.response_format);
  const stop = normalizeStopSequences(body.stop);

  const spec = omitUndefined({
    messages: normalizedMessages,
    tools,
    toolChoice,
    responseFormat,
    temperature: optionalNumber(body.temperature, 'chat.completions.temperature'),
    topP: optionalNumber(body.top_p, 'chat.completions.top_p'),
    maxTokens: normalizeOptionalNonNegativeInteger(
      body.max_completion_tokens ?? body.max_tokens,
      'chat.completions.max_tokens',
    ),
    topK: normalizeOptionalNonNegativeInteger(body.top_k, 'chat.completions.top_k'),
    presencePenalty: optionalNumber(body.presence_penalty, 'chat.completions.presence_penalty'),
    frequencyPenalty: optionalNumber(body.frequency_penalty, 'chat.completions.frequency_penalty'),
    stop,
    seed: normalizeOptionalSafeInteger(body.seed, 'chat.completions.seed'),
  }) as NormalizedLocalAppChatRequest['spec'];

  return {
    model: normalizeOptionalText(body.model),
    stream,
    includeUsage,
    pendingUploads,
    spec,
  };
}

export function applyUploadedChatAttachments(
  spec: NormalizedLocalAppChatRequest['spec'],
  uploadedArtifactIds: ReadonlyMap<string, string>,
): NormalizedLocalAppChatRequest['spec'] {
  if (uploadedArtifactIds.size === 0) {
    return spec;
  }
  const messages = spec.messages.map((message) => {
    if (!message.parts || message.parts.length === 0) {
      return message;
    }
    const parts = message.parts.map((part) => {
      if (part.type !== 'artifact-ref') return part;
      const resolvedId = uploadedArtifactIds.get(part.artifactId);
      if (!resolvedId) return part;
      return {
        ...part,
        artifactId: resolvedId,
      };
    });
    return {
      ...message,
      parts,
    };
  });
  return {
    ...spec,
    messages,
  };
}

export type OpenAIChatCompletionToolCallWire = {
  readonly id: string;
  readonly type: 'function';
  readonly function: {
    readonly name: string;
    readonly arguments: string;
  };
};

export type OpenAIChatCompletionJson = {
  readonly id: string;
  readonly object: 'chat.completion';
  readonly created: number;
  readonly model: string;
  readonly choices: readonly [{
    readonly index: 0;
    readonly message: {
      readonly role: 'assistant';
      readonly content: string | null;
      readonly refusal: null;
      readonly tool_calls?: readonly OpenAIChatCompletionToolCallWire[];
    };
    readonly finish_reason: string;
    readonly logprobs: null;
  }];
  readonly usage?: OpenAIChatUsage;
};

export function buildChatCompletionFromLocalAppItems(input: {
  readonly id: string;
  readonly created: number;
  readonly model: string;
  readonly items: readonly OpenAIChatOutputItem[];
  readonly finishReason: string;
  readonly usage?: unknown;
}): OpenAIChatCompletionJson {
  const textSegments: string[] = [];
  const toolCalls: OpenAIChatCompletionToolCallWire[] = [];

  for (const item of input.items) {
    if (item.type === 'text') {
      textSegments.push(item.text);
    } else if (item.type === 'tool-call') {
      toolCalls.push({
        id: item.toolCall.id,
        type: 'function',
        function: {
          name: item.toolCall.name,
          arguments: JSON.stringify(item.toolCall.arguments),
        },
      });
    }
  }

  const joinedText = textSegments.join('');
  const usage = chatUsage(input.usage);
  return {
    id: input.id,
    object: 'chat.completion',
    created: input.created,
    model: input.model,
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          content: joinedText.length > 0 ? joinedText : (toolCalls.length > 0 ? null : ''),
          refusal: null,
          ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
        },
        finish_reason: normalizeFinishReason(input.finishReason),
        logprobs: null,
      },
    ],
    ...(usage !== undefined ? { usage } : {}),
  };
}

export type OpenAIChatCompletionChunk = {
  readonly id: string;
  readonly object: 'chat.completion.chunk';
  readonly created: number;
  readonly model: string;
  readonly choices: readonly [{
    readonly index: 0;
    readonly delta: Readonly<Record<string, unknown>>;
    readonly finish_reason: string | null;
  }];
  readonly usage?: OpenAIChatUsage;
};

export function buildChatCompletionStreamChunk(input: {
  readonly id: string;
  readonly created: number;
  readonly model: string;
  readonly delta: Readonly<Record<string, unknown>>;
  readonly finishReason: string | null;
  readonly includeUsage?: boolean;
  readonly usage?: unknown;
}): OpenAIChatCompletionChunk {
  const normalizedFinishReason = input.finishReason === null
    ? null
    : normalizeFinishReason(input.finishReason);
  const attachUsage = normalizedFinishReason !== null && input.includeUsage === true
    ? chatUsage(input.usage)
    : undefined;
  return {
    id: input.id,
    object: 'chat.completion.chunk',
    created: input.created,
    model: input.model,
    choices: [
      {
        index: 0,
        delta: input.delta,
        finish_reason: normalizedFinishReason,
      },
    ],
    ...(attachUsage !== undefined ? { usage: attachUsage } : {}),
  };
}

export const OPENAI_SSE_DONE = 'data: [DONE]\n\n';

export function formatOpenAISseData(payload: unknown): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

export function chatCompletionResponse(
  runtimeResult: Record<string, unknown> | null | undefined,
  normalized: { readonly requestId: string; readonly model: { readonly id: string } },
): Record<string, unknown> {
  const message = isRecord(runtimeResult?.message)
    ? runtimeResult.message
    : { role: 'assistant', content: normalizeText(runtimeResult?.text) };
  return {
    id: normalizeText(runtimeResult?.id) || `chatcmpl-${normalized.requestId}`,
    object: 'chat.completion',
    created: unixSeconds(runtimeResult),
    model: normalized.model.id,
    choices: [
      {
        index: 0,
        message: omitUndefined({
          role: normalizeText(message.role) || 'assistant',
          content: message.content ?? '',
          refusal: message.refusal ?? null,
          tool_calls: Array.isArray(message.tool_calls) ? message.tool_calls : undefined,
        }),
        finish_reason: normalizeFinishReason(runtimeResult?.finishReason ?? runtimeResult?.finish_reason),
        logprobs: runtimeResult?.logprobs ?? null,
      },
    ],
    usage: chatUsage(runtimeResult?.usage),
  };
}

export function chatCompletionStreamResponse(
  config: {
    readonly runtime: {
      readonly streamChatCompletion?: (request: Record<string, unknown>) => AsyncIterable<unknown>;
    };
  },
  normalized: {
    readonly requestId: string;
    readonly model: { readonly id: string };
    readonly includeUsage?: boolean;
    readonly runtimeRequest: Record<string, unknown> & { readonly signal?: AbortSignal };
  },
): Response {
  if (typeof config.runtime.streamChatCompletion !== 'function') {
    throw unsupportedFeature('chat.completions.stream', 'Runtime chat streaming is not wired for this gateway.');
  }
  const encoder = new TextEncoder();
  const cancellation = new AbortController();
  const parentSignal = normalized.runtimeRequest.signal;
  const signal = parentSignal
    ? AbortSignal.any([parentSignal, cancellation.signal])
    : cancellation.signal;
  signal.throwIfAborted();
  const iterator = config.runtime.streamChatCompletion({ ...normalized.runtimeRequest, signal })[Symbol.asyncIterator]();
  let finished = false;
  let onAbort: (() => void) | undefined;
  const finish = () => {
    finished = true;
    if (onAbort) {
      signal.removeEventListener('abort', onAbort);
    }
  };
  const returnIterator = () => {
    try {
      void Promise.resolve(iterator.return?.()).catch(() => undefined);
    } catch {
      /* already closing */
    }
  };
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      onAbort = () => {
        if (finished) return;
        finish();
        controller.error(signal.reason);
        returnIterator();
      };
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) onAbort();
    },
    async pull(controller) {
      if (finished) return;
      try {
        const { value, done } = await iterator.next();
        if (finished) return;
        if (done) {
          finish();
          controller.enqueue(encoder.encode(OPENAI_SSE_DONE));
          controller.close();
        } else {
          const chunk = projectGatewayStreamChunk(value, normalized);
          controller.enqueue(encoder.encode(formatOpenAISseData(chunk)));
        }
      } catch (error) {
        if (finished) return;
        finish();
        cancellation.abort(error);
        controller.error(error);
        returnIterator();
      }
    },
    cancel(reason) {
      if (finished) return;
      finish();
      cancellation.abort(reason);
      returnIterator();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
    },
  });
}

function projectGatewayStreamChunk(
  event: unknown,
  normalized: {
    readonly requestId: string;
    readonly model: { readonly id: string };
    readonly includeUsage?: boolean;
  },
): Record<string, unknown> {
  if (isRecord(event) && Array.isArray(event.choices)) {
    return { ...event, model: normalized.model.id };
  }
  const record = isRecord(event) ? event : undefined;
  const delta = isRecord(record?.delta) ? record.delta : {};
  const finishReason = (record?.finishReason ?? record?.finish_reason ?? null) as string | null;
  return buildChatCompletionStreamChunk({
    id: normalizeText(record?.id) || `chatcmpl-${normalized.requestId}`,
    created: unixSeconds(record),
    model: normalized.model.id,
    delta,
    finishReason,
    includeUsage: normalized.includeUsage,
    usage: record?.usage,
  });
}

function extractPlainTextFromContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (content === null || content === undefined) return '';
  if (Array.isArray(content)) {
    const pieces: string[] = [];
    for (const part of content) {
      if (typeof part === 'string') {
        pieces.push(part);
      } else if (isRecord(part) && part.type === 'text' && typeof part.text === 'string') {
        pieces.push(part.text);
      }
    }
    return pieces.join('');
  }
  return '';
}

function normalizeUserMessage(
  content: unknown,
  messageIndex: number,
  nextPlaceholderId: () => string,
  pendingUploads: OpenAIChatPendingAttachmentUpload[],
): { role: 'user'; text: string; parts?: OpenAIChatTextPart[] } {
  if (typeof content === 'string') {
    if (!content.trim()) {
      throw new OpenAICompatibleGatewayError(
        'NIMI_GATEWAY_REQUEST_INVALID',
        `chat.completions.messages[${messageIndex}].content must not be empty.`,
      );
    }
    return { role: 'user', text: content };
  }
  if (!Array.isArray(content) || content.length === 0) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_REQUEST_INVALID',
      `chat.completions.messages[${messageIndex}].content must be a non-empty string or array.`,
    );
  }
  const parts: OpenAIChatTextPart[] = [];
  let hasNonTextPart = false;

  for (let partIndex = 0; partIndex < content.length; partIndex += 1) {
    const rawPart = content[partIndex];
    if (!isRecord(rawPart)) {
      throw new OpenAICompatibleGatewayError(
        'NIMI_GATEWAY_REQUEST_INVALID',
        `chat.completions.messages[${messageIndex}].content[${partIndex}] must be an object.`,
      );
    }
    const partType = normalizeText(rawPart.type);
    if (partType === 'text') {
      const text = typeof rawPart.text === 'string' ? rawPart.text : '';
      if (text.length > 0) {
        parts.push({ type: 'text', text });
      }
      continue;
    }

    if (partType === 'image_url') {
      hasNonTextPart = true;
      const rawImageUrl = rawPart.image_url;
      const urlString = typeof rawImageUrl === 'string'
        ? rawImageUrl.trim()
        : (isRecord(rawImageUrl) && typeof rawImageUrl.url === 'string' ? rawImageUrl.url.trim() : '');
      if (!urlString) {
        throw new OpenAICompatibleGatewayError(
          'NIMI_GATEWAY_REQUEST_INVALID',
          `chat.completions.messages[${messageIndex}].content[${partIndex}].image_url.url is required.`,
        );
      }
      if (urlString.startsWith('data:')) {
        const parsed = parseDataUri(
          urlString,
          `chat.completions.messages[${messageIndex}].content[${partIndex}].image_url`,
        );
        if (!SUPPORTED_TEXT_IMAGE_MIMES.has(parsed.mimeType as OpenAIChatLocalAppMediaMime)) {
          throw new OpenAICompatibleGatewayError(
            'NIMI_GATEWAY_REQUEST_INVALID',
            `Unsupported image MIME type in data URI: ${parsed.mimeType}.`,
          );
        }
        const mimeType = parsed.mimeType as OpenAIChatLocalAppMediaMime;
        const placeholderId = nextPlaceholderId();
        pendingUploads.push({
          placeholderId,
          kind: 'image-data-uri',
          mimeType,
          bytes: parsed.bytes,
        });
        parts.push({
          type: 'artifact-ref',
          artifactId: placeholderId,
          mediaType: mimeType,
        });
      } else {
        let parsedUrl: URL;
        try {
          parsedUrl = new URL(urlString);
        } catch {
          throw new OpenAICompatibleGatewayError(
            'NIMI_GATEWAY_REQUEST_INVALID',
            `Invalid image_url in messages[${messageIndex}].content[${partIndex}].`,
          );
        }
        if (parsedUrl.protocol !== 'https:' || !parsedUrl.hostname || parsedUrl.username || parsedUrl.password) {
          throw new OpenAICompatibleGatewayError(
            'NIMI_GATEWAY_REQUEST_INVALID',
            `image_url must use https:// or a data: URI (plaintext http:// is rejected).`,
          );
        }
        parts.push({ type: 'image-url', url: urlString });
      }
      continue;
    }

    if (partType === 'input_audio') {
      hasNonTextPart = true;
      const inputAudio = rawPart.input_audio;
      if (!isRecord(inputAudio) || typeof inputAudio.data !== 'string' || !inputAudio.data.trim()) {
        throw new OpenAICompatibleGatewayError(
          'NIMI_GATEWAY_REQUEST_INVALID',
          `chat.completions.messages[${messageIndex}].content[${partIndex}].input_audio.data is required.`,
        );
      }
      const rawData = inputAudio.data.trim();
      let mimeType: OpenAIChatLocalAppMediaMime;
      let bytes: Uint8Array;
      if (rawData.startsWith('data:')) {
        const parsed = parseDataUri(
          rawData,
          `chat.completions.messages[${messageIndex}].content[${partIndex}].input_audio`,
        );
        if (parsed.mimeType !== 'audio/wav' && parsed.mimeType !== 'audio/mpeg') {
          throw new OpenAICompatibleGatewayError(
            'NIMI_GATEWAY_REQUEST_INVALID',
            `Unsupported input_audio MIME type: ${parsed.mimeType}.`,
          );
        }
        mimeType = parsed.mimeType;
        bytes = parsed.bytes;
      } else {
        const format = normalizeText(inputAudio.format).toLowerCase();
        mimeType = resolveInputAudioMime(format);
        bytes = decodeBase64Bytes(
          rawData,
          `chat.completions.messages[${messageIndex}].content[${partIndex}].input_audio.data`,
        );
      }
      const placeholderId = nextPlaceholderId();
      pendingUploads.push({
        placeholderId,
        kind: 'input-audio',
        mimeType,
        bytes,
      });
      parts.push({
        type: 'artifact-ref',
        artifactId: placeholderId,
        mediaType: mimeType,
      });
      continue;
    }

    if (partType === 'file') {
      hasNonTextPart = true;
      const fileRecord = isRecord(rawPart.file) ? rawPart.file : undefined;
      const fileData = typeof fileRecord?.file_data === 'string' ? fileRecord.file_data.trim() : '';
      if (!fileData.startsWith('data:')) {
        throw new OpenAICompatibleGatewayError(
          'NIMI_GATEWAY_REQUEST_INVALID',
          `chat.completions.messages[${messageIndex}].content[${partIndex}].file.file_data must be a data: URI.`,
        );
      }
      const parsed = parseDataUri(
        fileData,
        `chat.completions.messages[${messageIndex}].content[${partIndex}].file`,
      );
      if (!SUPPORTED_TEXT_MEDIA_MIMES.has(parsed.mimeType as OpenAIChatLocalAppMediaMime)) {
        throw new OpenAICompatibleGatewayError(
          'NIMI_GATEWAY_REQUEST_INVALID',
          `Unsupported file MIME type: ${parsed.mimeType}.`,
        );
      }
      const mimeType = parsed.mimeType as OpenAIChatLocalAppMediaMime;
      const displayName = normalizeOptionalText(fileRecord?.filename);
      const placeholderId = nextPlaceholderId();
      pendingUploads.push({
        placeholderId,
        kind: 'file-data-uri',
        mimeType,
        bytes: parsed.bytes,
        ...(displayName ? { displayName } : {}),
      });
      parts.push({
        type: 'artifact-ref',
        artifactId: placeholderId,
        mediaType: mimeType,
        ...(displayName ? { displayName } : {}),
      });
      continue;
    }

    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_REQUEST_INVALID',
      `Unsupported content part type "${partType || '<empty>'}" in messages[${messageIndex}].content[${partIndex}].`,
    );
  }

  if (!hasNonTextPart) {
    const joined = parts
      .map((part) => (part.type === 'text' ? part.text : ''))
      .join('');
    if (!joined.trim()) {
      throw new OpenAICompatibleGatewayError(
        'NIMI_GATEWAY_REQUEST_INVALID',
        `chat.completions.messages[${messageIndex}].content must not be empty.`,
      );
    }
    return { role: 'user', text: joined };
  }

  return { role: 'user', text: '', parts };
}

function resolveInputAudioMime(format: string): 'audio/wav' | 'audio/mpeg' {
  const normalized = normalizeMediaMimeType(format);
  if (normalized === 'wav' || normalized === 'audio/wav') return 'audio/wav';
  if (normalized === 'mp3' || normalized === 'mpeg' || normalized === 'audio/mpeg') return 'audio/mpeg';
  throw new OpenAICompatibleGatewayError(
    'NIMI_GATEWAY_REQUEST_INVALID',
    `Unsupported input_audio.format "${format || '<empty>'}". Expected "wav" or "mp3".`,
  );
}

function parseOpenAIToolCall(
  rawToolCall: unknown,
  messageIndex: number,
  toolIndex: number,
): OpenAIChatToolCall {
  if (!isRecord(rawToolCall)) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_REQUEST_INVALID',
      `chat.completions.messages[${messageIndex}].tool_calls[${toolIndex}] must be an object.`,
    );
  }
  const id = normalizeText(rawToolCall.id);
  const fn = isRecord(rawToolCall.function) ? rawToolCall.function : undefined;
  const name = normalizeText(fn?.name ?? rawToolCall.name);
  if (!id || !name) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_REQUEST_INVALID',
      `chat.completions.messages[${messageIndex}].tool_calls[${toolIndex}] requires id and function.name.`,
    );
  }
  const rawArgs = fn ? fn.arguments : rawToolCall.arguments;
  let parsedArgs: Record<string, unknown>;
  if (rawArgs === undefined || rawArgs === null || rawArgs === '') {
    parsedArgs = {};
  } else if (typeof rawArgs === 'string') {
    const trimmed = rawArgs.trim();
    if (!trimmed) {
      parsedArgs = {};
    } else {
      let decoded: unknown;
      try {
        decoded = JSON.parse(trimmed);
      } catch {
        throw new OpenAICompatibleGatewayError(
          'NIMI_GATEWAY_REQUEST_INVALID',
          `chat.completions.messages[${messageIndex}].tool_calls[${toolIndex}].function.arguments must be valid JSON.`,
        );
      }
      if (!isRecord(decoded)) {
        throw new OpenAICompatibleGatewayError(
          'NIMI_GATEWAY_REQUEST_INVALID',
          `chat.completions.messages[${messageIndex}].tool_calls[${toolIndex}].function.arguments must decode to a JSON object.`,
        );
      }
      parsedArgs = decoded;
    }
  } else if (isRecord(rawArgs)) {
    parsedArgs = rawArgs;
  } else {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_REQUEST_INVALID',
      `chat.completions.messages[${messageIndex}].tool_calls[${toolIndex}].function.arguments must be a JSON string or object.`,
    );
  }
  return { id, name, arguments: parsedArgs };
}

function parseToolResultContent(content: unknown): unknown {
  if (content === null || content === undefined) return '';
  if (typeof content === 'string') {
    const trimmed = content.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        return JSON.parse(trimmed);
      } catch {
        return content;
      }
    }
    return content;
  }
  if (Array.isArray(content)) {
    return extractPlainTextFromContent(content);
  }
  if (isRecord(content) || typeof content === 'number' || typeof content === 'boolean') {
    return content;
  }
  return String(content);
}

function normalizeOpenAITools(value: unknown): OpenAIChatLocalAppFunctionTool[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_REQUEST_INVALID',
      'chat.completions.tools must be an array.',
    );
  }
  if (value.length === 0) return undefined;
  return value.map((rawTool, index) => {
    if (!isRecord(rawTool)) {
      throw new OpenAICompatibleGatewayError(
        'NIMI_GATEWAY_REQUEST_INVALID',
        `chat.completions.tools[${index}] must be an object.`,
      );
    }
    const fn = isRecord(rawTool.function) ? rawTool.function : rawTool;
    const name = normalizeText(fn.name);
    if (!name) {
      throw new OpenAICompatibleGatewayError(
        'NIMI_GATEWAY_REQUEST_INVALID',
        `chat.completions.tools[${index}].function.name is required.`,
      );
    }
    const description = typeof fn.description === 'string' ? fn.description : undefined;
    const rawParams = fn.parameters ?? fn.inputSchema;
    const inputSchema = isRecord(rawParams)
      ? rawParams
      : { type: 'object', properties: {} };
    return {
      type: 'function',
      name,
      ...(description !== undefined ? { description } : {}),
      inputSchema,
    };
  });
}

function normalizeOpenAIToolChoice(value: unknown): OpenAIChatLocalAppToolChoice | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'string') {
    if (value === 'auto' || value === 'none' || value === 'required') {
      return value;
    }
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_REQUEST_INVALID',
      `Unsupported chat.completions.tool_choice: ${value}.`,
    );
  }
  if (isRecord(value)) {
    const fn = isRecord(value.function) ? value.function : undefined;
    const name = normalizeText(fn?.name ?? value.name);
    if (name) {
      return { type: 'tool', name };
    }
  }
  throw new OpenAICompatibleGatewayError(
    'NIMI_GATEWAY_REQUEST_INVALID',
    'Invalid chat.completions.tool_choice.',
  );
}

function normalizeOpenAIResponseFormat(value: unknown): OpenAIChatLocalAppResponseFormat | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isRecord(value)) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_REQUEST_INVALID',
      'chat.completions.response_format must be an object.',
    );
  }
  const type = normalizeText(value.type);
  if (type === 'text') return { type: 'text' };
  if (type === 'json_object' || type === 'json-object') return { type: 'json-object' };
  if (type === 'json_schema' || type === 'json-schema') {
    const schemaSpec = isRecord(value.json_schema) ? value.json_schema : value;
    if (!isRecord(schemaSpec.schema)) {
      throw new OpenAICompatibleGatewayError(
        'NIMI_GATEWAY_REQUEST_INVALID',
        'chat.completions.response_format.json_schema.schema must be an object.',
      );
    }
    return {
      type: 'json-schema',
      schema: schemaSpec.schema,
      ...(typeof schemaSpec.name === 'string' ? { name: schemaSpec.name } : {}),
      ...(typeof schemaSpec.description === 'string' ? { description: schemaSpec.description } : {}),
      ...(typeof schemaSpec.strict === 'boolean' ? { strict: schemaSpec.strict } : {}),
    };
  }
  throw new OpenAICompatibleGatewayError(
    'NIMI_GATEWAY_REQUEST_INVALID',
    `Unsupported chat.completions.response_format.type: ${type || '<empty>'}.`,
  );
}

function normalizeStopSequences(value: unknown): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'string') {
    return value.trim() ? [value] : undefined;
  }
  if (Array.isArray(value)) {
    const out = value
      .filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
    return out.length > 0 ? out : undefined;
  }
  throw new OpenAICompatibleGatewayError(
    'NIMI_GATEWAY_REQUEST_INVALID',
    'chat.completions.stop must be a string or string array.',
  );
}

function normalizeOptionalNonNegativeInteger(value: unknown, label: string): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const num = Number(value);
  if (!Number.isSafeInteger(num) || num < 0) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_REQUEST_INVALID',
      `${label} must be a non-negative integer.`,
    );
  }
  return num;
}

function normalizeOptionalSafeInteger(value: unknown, label: string): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const num = Number(value);
  if (!Number.isSafeInteger(num)) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_REQUEST_INVALID',
      `${label} must be an integer.`,
    );
  }
  return num;
}
