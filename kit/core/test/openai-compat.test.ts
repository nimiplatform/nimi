import { describe, expect, it } from 'vitest';
import {
  OPENAI_EMBEDDING_MAX_BATCH_ITEMS,
  OPENAI_EMBEDDING_MAX_BATCH_UTF8_BYTES,
  OPENAI_EMBEDDING_MAX_ITEM_UTF8_BYTES,
  OpenAICompatibleGatewayError,
  applyUploadedChatAttachments,
  buildChatCompletionFromLocalAppItems,
  buildChatCompletionStreamChunk,
  buildEmbeddingResponse,
  buildImagesB64Response,
  buildRerankResponse,
  decodeBase64Bytes,
  encodeBase64Bytes,
  extractAudioSynthesizeDefaultVoice,
  formatTranscriptionResponse,
  mapRuntimeErrorToOpenAIError,
  normalizeEmbeddingPurpose,
  normalizeLocalAppImageGenerationInput,
  normalizeLocalAppSpeechInput,
  normalizeOpenAIChatToLocalAppSpec,
  normalizeRerankInput,
  openAIErrorEnvelope,
  parseDataUri,
  partitionEmbeddingInputsByUtf8Budget,
  projectLocalAppSlotModels,
  utf8ByteLength,
} from '../src/openai-compat/index.js';

describe('@nimiplatform/kit/core/openai-compat pure codecs', () => {
  it('encodes and decodes base64 and data URIs cleanly without Node Buffer coupling', () => {
    const sample = Uint8Array.from([0, 1, 2, 137, 80, 78, 71, 255]);
    const encoded = encodeBase64Bytes(sample);
    expect(decodeBase64Bytes(encoded)).toEqual(sample);

    const parsed = parseDataUri(`data:image/jpg;base64,${encoded}`);
    expect(parsed.mimeType).toBe('image/jpeg');
    expect(parsed.bytes).toEqual(sample);

    expect(() => parseDataUri('data:image/png,not-base64')).toThrow(OpenAICompatibleGatewayError);
    expect(() => decodeBase64Bytes('not*valid!')).toThrow(OpenAICompatibleGatewayError);
  });

  it('partitions embeddings strictly by UTF-8 byte budget (<=16 items, <=32 KiB item fail-closed, <=64 KiB batch)', () => {
    // 3-byte UTF-8 CJK char: 11,000 chars = 33,000 UTF-8 bytes > 32,768 even though JS .length < 32,768!
    const oversizedCjk = '中'.repeat(11_000);
    expect(oversizedCjk.length).toBeLessThan(OPENAI_EMBEDDING_MAX_ITEM_UTF8_BYTES);
    expect(utf8ByteLength(oversizedCjk)).toBeGreaterThan(OPENAI_EMBEDDING_MAX_ITEM_UTF8_BYTES);

    expect(() => partitionEmbeddingInputsByUtf8Budget(['ok', oversizedCjk])).toThrowError(
      expect.objectContaining({
        code: 'NIMI_GATEWAY_EMBEDDING_ITEM_TOO_LARGE',
        status: 400,
      }),
    );

    // 20 short items -> splits at 16 + 4.
    const twenty = Array.from({ length: 20 }, (_, i) => `item-${i}`);
    const countBatches = partitionEmbeddingInputsByUtf8Budget(twenty);
    expect(countBatches).toHaveLength(2);
    expect(countBatches[0]!.startIndex).toBe(0);
    expect(countBatches[0]!.items).toHaveLength(OPENAI_EMBEDDING_MAX_BATCH_ITEMS);
    expect(countBatches[1]!.startIndex).toBe(16);
    expect(countBatches[1]!.items).toHaveLength(4);

    // 3 items each 24 KiB UTF-8 (8,192 CJK chars = 24,576 bytes) -> 24+24=48 KiB <= 64 KiB, 3rd splits into batch 2.
    const chunk24k = '汉'.repeat(8_192);
    expect(utf8ByteLength(chunk24k)).toBe(24_576);
    const byteBatches = partitionEmbeddingInputsByUtf8Budget([chunk24k, chunk24k, chunk24k]);
    expect(byteBatches).toHaveLength(2);
    expect(byteBatches[0]!.items).toHaveLength(2);
    expect(byteBatches[0]!.totalUtf8Bytes).toBe(49_152);
    expect(byteBatches[0]!.totalUtf8Bytes).toBeLessThanOrEqual(OPENAI_EMBEDDING_MAX_BATCH_UTF8_BYTES);
    expect(byteBatches[1]!.startIndex).toBe(2);
    expect(byteBatches[1]!.items).toHaveLength(1);
  });

  it('normalizes embedding purpose and builds response with nimi_embedding_space_id', () => {
    expect(normalizeEmbeddingPurpose('document')).toBe('retrieval-document');
    expect(normalizeEmbeddingPurpose('query')).toBe('retrieval-query');
    expect(normalizeEmbeddingPurpose(undefined)).toBeUndefined();
    expect(() => normalizeEmbeddingPurpose('classification')).toThrow(OpenAICompatibleGatewayError);

    const response = buildEmbeddingResponse({
      model: 'embed',
      embeddings: [[0.1, 0.2], [0.3, 0.4]],
      usage: { promptTokens: 4, totalTokens: 4 },
      spaceId: 'space-v1',
    });
    expect(response).toEqual({
      object: 'list',
      model: 'embed',
      data: [
        { object: 'embedding', embedding: [0.1, 0.2], index: 0 },
        { object: 'embedding', embedding: [0.3, 0.4], index: 1 },
      ],
      usage: { prompt_tokens: 4, total_tokens: 4 },
      nimi_embedding_space_id: 'space-v1',
    });
  });

  it('normalizes chat completions: drops empty system, strips unknown fields, folds assistant+tool calls, backfills tool name, adopts data:/input_audio', () => {
    const pngBase64 = encodeBase64Bytes(Uint8Array.from([137, 80, 78, 71]));
    const wavBase64 = encodeBase64Bytes(Uint8Array.from([82, 73, 70, 70]));

    const normalized = normalizeOpenAIChatToLocalAppSpec({
      model: 'main',
      stream: true,
      stream_options: { include_usage: true },
      extra_content: { provider_hack: true },
      unknown_top_field: 'ignored',
      temperature: 0.3,
      max_completion_tokens: 512,
      tools: [
        {
          type: 'function',
          function: {
            name: 'lookup_weather',
            description: 'Get weather',
            parameters: { type: 'object', properties: { city: { type: 'string' } } },
            strict: true,
          },
        },
      ],
      messages: [
        { role: 'system', content: '   ' },
        { role: 'developer', content: 'Be helpful.' },
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Analyze this:', extra_content: 'strip-me' },
            { type: 'image_url', image_url: { url: `data:image/png;base64,${pngBase64}`, detail: 'high' } },
            { type: 'image_url', image_url: { url: 'https://cdn.example.com/pic.png', detail: 'low' } },
            { type: 'input_audio', input_audio: { data: wavBase64, format: 'wav' } },
          ],
        },
        {
          role: 'assistant',
          content: 'Checking weather now.',
          extra_content: 'strip-me',
          tool_calls: [
            {
              id: 'call_1',
              type: 'function',
              function: { name: 'lookup_weather', arguments: '{"city":"Tokyo"}' },
            },
          ],
        },
        {
          role: 'tool',
          tool_call_id: 'call_1',
          // Omitted `name` must be backfilled from tool_call_id -> name map.
          content: '{"tempC":21}',
        },
      ],
    });

    expect(normalized.stream).toBe(true);
    expect(normalized.includeUsage).toBe(true);
    expect(normalized.pendingUploads).toHaveLength(2);
    expect(normalized.pendingUploads[0]!.mimeType).toBe('image/png');
    expect(normalized.pendingUploads[1]!.mimeType).toBe('audio/wav');

    // Empty system dropped, developer mapped to system.
    expect(normalized.spec.messages).toHaveLength(3);
    expect(normalized.spec.messages[0]).toEqual({ role: 'system', text: 'Be helpful.' });

    // Assistant text + tool_call + folded role:"tool" with backfilled toolName.
    expect(normalized.spec.messages[2]).toEqual({
      role: 'assistant',
      text: '',
      turnItems: [
        { type: 'output', output: { type: 'text', text: 'Checking weather now.' } },
        {
          type: 'output',
          output: {
            type: 'tool-call',
            toolCall: { id: 'call_1', name: 'lookup_weather', arguments: { city: 'Tokyo' } },
          },
        },
        {
          type: 'tool-result',
          toolResult: {
            toolCallId: 'call_1',
            toolName: 'lookup_weather',
            result: { tempC: 21 },
          },
        },
      ],
    });

    const applied = applyUploadedChatAttachments(
      normalized.spec,
      new Map([
        [normalized.pendingUploads[0]!.placeholderId, 'art-img-1'],
        [normalized.pendingUploads[1]!.placeholderId, 'art-aud-1'],
      ]),
    );
    expect(applied.messages[1]).toEqual({
      role: 'user',
      text: '',
      parts: [
        { type: 'text', text: 'Analyze this:' },
        { type: 'artifact-ref', artifactId: 'art-img-1', mediaType: 'image/png' },
        { type: 'image-url', url: 'https://cdn.example.com/pic.png' },
        { type: 'artifact-ref', artifactId: 'art-aud-1', mediaType: 'audio/wav' },
      ],
    });
  });

  it('rejects plaintext http:// image_url and invalid JSON tool arguments', () => {
    expect(() => normalizeOpenAIChatToLocalAppSpec({
      messages: [
        { role: 'user', content: [{ type: 'image_url', image_url: { url: 'http://insecure.example/a.png' } }] },
      ],
    })).toThrow(OpenAICompatibleGatewayError);

    expect(() => normalizeOpenAIChatToLocalAppSpec({
      messages: [
        { role: 'user', content: 'hi' },
        {
          role: 'assistant',
          content: '',
          tool_calls: [{ id: 'c1', type: 'function', function: { name: 'fn', arguments: '{broken' } }],
        },
      ],
    })).toThrow(OpenAICompatibleGatewayError);
  });

  it('emits usage on the finish_reason SSE chunk when stream_options.include_usage is enabled', () => {
    const midChunk = buildChatCompletionStreamChunk({
      id: 'chatcmpl-1',
      created: 100,
      model: 'main',
      delta: { content: 'hi' },
      finishReason: null,
      includeUsage: true,
      usage: { promptTokens: 5, completionTokens: 2, totalTokens: 7 },
    });
    expect(midChunk.usage).toBeUndefined();

    const finalWithUsage = buildChatCompletionStreamChunk({
      id: 'chatcmpl-1',
      created: 100,
      model: 'main',
      delta: {},
      finishReason: 'stop',
      includeUsage: true,
      usage: { promptTokens: 5, completionTokens: 2, totalTokens: 7 },
    });
    expect(finalWithUsage.choices[0].finish_reason).toBe('stop');
    expect(finalWithUsage.usage).toEqual({
      prompt_tokens: 5,
      completion_tokens: 2,
      total_tokens: 7,
    });

    const finalWithoutUsage = buildChatCompletionStreamChunk({
      id: 'chatcmpl-1',
      created: 100,
      model: 'main',
      delta: {},
      finishReason: 'tool-calls',
      includeUsage: false,
      usage: { promptTokens: 5, completionTokens: 2, totalTokens: 7 },
    });
    expect(finalWithoutUsage.choices[0].finish_reason).toBe('tool_calls');
    expect(finalWithoutUsage.usage).toBeUndefined();

    const completed = buildChatCompletionFromLocalAppItems({
      id: 'chatcmpl-2',
      created: 200,
      model: 'main',
      items: [
        { type: 'tool-call', toolCall: { id: 'c1', name: 'search', arguments: { q: 'nimi' } } },
      ],
      finishReason: 'tool-calls',
      usage: { promptTokens: 10, completionTokens: 4, totalTokens: 14 },
    });
    expect(completed.choices[0].message.content).toBeNull();
    expect(completed.choices[0].message.tool_calls).toEqual([
      { id: 'c1', type: 'function', function: { name: 'search', arguments: '{"q":"nimi"}' } },
    ]);
  });

  it('projects frozen slot models with context_window and nimi_config_revision', () => {
    const projected = projectLocalAppSlotModels(
      [
        {
          slotId: 'main',
          snapshot: {
            record: { slotId: 'main', revision: '7' },
            revision: '7',
            config: {
              capabilities: [
                { capabilityContract: 'text.generate' },
                {
                  capabilityContract: 'audio.synthesize',
                  defaults: {
                    fields: {
                      voiceId: { kind: { oneofKind: 'stringValue', stringValue: 'serena' } },
                    },
                  },
                },
              ],
            },
            effectiveSelections: [
              {
                capabilityContract: 'text.generate',
                state: 'ready',
                resource: {
                  oneofKind: 'cloud',
                  cloud: { target: { modelId: 'gpt-4o' } },
                },
                capabilityProfile: {
                  contextWindowTokens: 128_000,
                  wireDialect: 'openai_chat',
                },
              },
            ],
          },
        },
      ],
      1_700_000_000,
    );

    expect(projected.data).toHaveLength(1);
    const model = projected.data[0]!;
    expect(model.id).toBe('slot:main');
    expect(model.context_window).toBe(128_000);
    expect(model.nimi_config_revision).toBe('7');
    expect(Object.isFrozen(model.nimi)).toBe(true);
    expect(model.nimi?.slot_id).toBe('main');
    expect(model.nimi?.context_window).toBe(128_000);
  });

  it('projects only the audio.synthesize voiceId as a preset from a Struct or JSON snapshot', () => {
    const project = (defaults: unknown) => extractAudioSynthesizeDefaultVoice({
      revision: '7',
      effectiveSelections: [],
      config: {
        capabilities: [
          { capabilityContract: 'text.generate', defaults: { voiceId: 'other' } },
          { capabilityContract: 'audio.synthesize', defaults },
        ],
      },
    });
    expect(project({
      fields: { voiceId: { kind: { oneofKind: 'stringValue', stringValue: 'serena' } } },
    })).toEqual({ type: 'preset', id: 'serena' });
    const aliases = {
      voice: 'one', presetVoiceId: 'two', voice_id: 'three', voiceAssetId: 'four',
      voiceRef: { type: 'voice-asset', id: 'five' },
    };
    expect(project(aliases)).toBeNull();
    expect(project({ voiceId: 52 })).toBeNull();
    expect(project({ voiceId: '' })).toBeNull();
    for (const id of ['default', 'voice-asset:abc', 'serena']) {
      expect(project({ ...aliases, voiceId: id })).toEqual({ type: 'preset', id });
    }
  });

  it('enforces b64_json-only images, handles speech defaults, rerank, and runtime error mapping', () => {
    const img = normalizeLocalAppImageGenerationInput({ prompt: 'mountain' });
    expect(img.responseFormat).toBe('b64_json');
    expect(() => normalizeLocalAppImageGenerationInput({ prompt: 'mountain', response_format: 'url' })).toThrowError(
      expect.objectContaining({ status: 400, code: 'NIMI_GATEWAY_UNSUPPORTED_FEATURE' }),
    );
    expect(buildImagesB64Response(123, [Uint8Array.from([1, 2, 3])])).toEqual({
      created: 123,
      data: [{ b64_json: encodeBase64Bytes(Uint8Array.from([1, 2, 3])) }],
    });

    expect(normalizeLocalAppSpeechInput({ input: 'hello', voice: 'default' }).voice).toBeUndefined();
    expect(normalizeLocalAppSpeechInput({ input: 'hello', voice: 'alloy' }).voice).toBe('alloy');

    const rerankReq = normalizeRerankInput({
      model: 'rerank',
      query: 'nimi',
      documents: ['a', { text: 'b' }],
      top_n: 1,
      return_documents: true,
    });
    expect(buildRerankResponse({
      id: 'rr-1',
      model: 'rerank',
      results: [
        { index: 1, relevanceScore: 0.9 },
        { index: 0, relevanceScore: 0.2 },
      ],
      documents: rerankReq.documents,
      topN: rerankReq.topN,
      returnDocuments: rerankReq.returnDocuments,
    })).toEqual({
      id: 'rr-1',
      model: 'rerank',
      results: [{ index: 1, relevance_score: 0.9, document: { text: 'b' } }],
    });

    const mappedUnconfigured = mapRuntimeErrorToOpenAIError(
      { reasonCode: 'ai-local-configuration-not-configured', message: 'not set' },
      { unconfiguredStatus: 409, unconfiguredCode: 'NIMI_EMBEDDING_SLOT_NOT_CONFIGURED' },
    );
    expect(openAIErrorEnvelope(mappedUnconfigured)).toEqual({
      status: 409,
      body: {
        error: {
          message: 'not set',
          type: 'conflict_error',
          code: 'NIMI_EMBEDDING_SLOT_NOT_CONFIGURED',
        },
      },
    });
  });

  it('formats transcription responses as raw subtitle text for srt/vtt and JSON for json/verbose_json', () => {
    const srtBody = '1\n00:00:00,000 --> 00:00:01,500\nHello subtitle\n';
    const vttBody = 'WEBVTT\n\n00:00:00.000 --> 00:00:01.500\nHello subtitle\n';

    expect(formatTranscriptionResponse({ text: 'plain' })).toEqual({
      contentType: 'application/json; charset=utf-8',
      body: JSON.stringify({ text: 'plain' }),
    });
    expect(formatTranscriptionResponse({ responseFormat: 'text', text: 'plain' })).toEqual({
      contentType: 'text/plain; charset=utf-8',
      body: 'plain',
    });
    expect(formatTranscriptionResponse({ responseFormat: 'SRT', text: srtBody })).toEqual({
      contentType: 'text/plain; charset=utf-8',
      body: srtBody,
    });
    expect(formatTranscriptionResponse({ responseFormat: 'VTT', text: vttBody })).toEqual({
      contentType: 'text/vtt; charset=utf-8',
      body: vttBody,
    });
    expect(formatTranscriptionResponse({
      responseFormat: 'verbose_json',
      text: 'hello world',
      language: 'en',
      words: [{ text: 'hello', startSeconds: 0, endSeconds: 0.4 }],
    })).toEqual({
      contentType: 'application/json; charset=utf-8',
      body: JSON.stringify({
        task: 'transcribe',
        language: 'en',
        text: 'hello world',
        words: [{ word: 'hello', start: 0, end: 0.4 }],
      }),
    });
  });

  it('preserves whitespace stop sequences such as newline and double-newline while omitting empty strings', () => {
    const singleNewline = normalizeOpenAIChatToLocalAppSpec({
      model: 'main',
      stop: '\n',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(singleNewline.spec.stop).toEqual(['\n']);

    const arrayStops = normalizeOpenAIChatToLocalAppSpec({
      model: 'main',
      stop: ['\n\n', '   ', '\t', 'END', ''],
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(arrayStops.spec.stop).toEqual(['\n\n', '   ', '\t', 'END']);

    const emptyStop = normalizeOpenAIChatToLocalAppSpec({
      model: 'main',
      stop: '',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(emptyStop.spec.stop).toBeUndefined();
  });
});
