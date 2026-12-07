import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { build } from 'esbuild';

const root = path.resolve(import.meta.dirname, '..');
const buildDir = mkdtempSync(path.join(tmpdir(), 'nimi-lab-run-input-'));

await build({
  entryPoints: [path.join(root, 'src/ai-studio-core/section-ai-testing-input.ts')],
  outfile: path.join(buildDir, 'section-ai-testing-input.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'es2022',
  sourcemap: false,
  logLevel: 'silent',
});

const {
  canCancelStudioCapabilityRun,
  hasStudioCapabilityRunInput,
  textStudioMediaInputAvailable,
  usesVerbatimStudioPrompt,
} = await import(
  pathToFileURL(path.join(buildDir, 'section-ai-testing-input.mjs')).href
);

test.after(async () => {
  await rm(buildDir, { recursive: true, force: true });
});

test('file-backed capability runs do not require placeholder text', () => {
  assert.equal(hasStudioCapabilityRunInput({
    requiresPrompt: true,
    prompt: '   ',
    hasAlternativeInput: true,
  }), true);
});

test('prompt-backed capability runs still require a real input', () => {
  assert.equal(hasStudioCapabilityRunInput({
    requiresPrompt: true,
    prompt: '   ',
    hasAlternativeInput: false,
  }), false);
  assert.equal(hasStudioCapabilityRunInput({
    requiresPrompt: true,
    prompt: 'Generate a result.',
    hasAlternativeInput: false,
  }), true);
  assert.equal(hasStudioCapabilityRunInput({
    requiresPrompt: false,
    prompt: '',
    hasAlternativeInput: false,
  }), true);
});

test('speech, voice creation, and music send the entered prompt verbatim', () => {
  assert.equal(usesVerbatimStudioPrompt('audio.synthesize'), true);
  assert.equal(usesVerbatimStudioPrompt('audio.transcribe'), true);
  assert.equal(usesVerbatimStudioPrompt('voice.create'), true);
  assert.equal(usesVerbatimStudioPrompt('music.generate'), true);
  assert.equal(usesVerbatimStudioPrompt('vision.locate'), true);
  assert.equal(usesVerbatimStudioPrompt('text.generate'), false);
  assert.equal(usesVerbatimStudioPrompt('chat.stream'), false);
});

test('streamed text and async result kinds expose the product cancellation action', () => {
  assert.equal(canCancelStudioCapabilityRun({ capabilityId: 'chat.stream', resultKind: 'text' }), true);
  assert.equal(canCancelStudioCapabilityRun({ capabilityId: 'text.generate', resultKind: 'text' }), false);
  assert.equal(canCancelStudioCapabilityRun({ capabilityId: 'text.generate', resultKind: 'text', hasMediaInput: true }), true);
  assert.equal(canCancelStudioCapabilityRun({ capabilityId: 'image.generate', resultKind: 'artifacts' }), true);
  assert.equal(canCancelStudioCapabilityRun({ capabilityId: 'text.tools', resultKind: 'text-exchange' }), true);
  assert.equal(canCancelStudioCapabilityRun({ capabilityId: 'audio.transcribe', resultKind: 'transcript' }), true);
  assert.equal(canCancelStudioCapabilityRun({ capabilityId: 'voice.create', resultKind: 'voice-asset' }), true);
  // A synchronous decision call honors its AbortSignal, so it can be stopped.
  assert.equal(canCancelStudioCapabilityRun({ capabilityId: 'text.decide', resultKind: 'text-decision' }), true);
  assert.equal(canCancelStudioCapabilityRun({ capabilityId: 'text.embed', resultKind: 'embedding' }), false);
});

test('external text.generate selections expose media inputs strictly from ready target supportedFeatures', () => {
  const readySnapshot = {
    config: null,
    revision: '1',
    effectiveSelections: [{
      capabilityContract: 'text.generate',
      state: 'ready',
      resource: {
        oneofKind: 'external',
        external: {
          executor: {
            executorRef: 'ext_ollama_lan',
            displayName: 'LAN Ollama',
            adapterKind: 'ollama',
            locality: 'lan',
            state: 'ready',
            reasons: [],
          },
          target: {
            executorRef: 'ext_ollama_lan',
            targetRef: 'ollama:qwen3-vl:8b',
            displayName: 'Qwen3 VL 8B',
            capabilityContract: 'text.generate',
            adapterKind: 'ollama',
            locality: 'lan',
            supportedFeatures: ['input.image'],
            state: 'ready',
            reasons: [],
          },
        },
      },
      reasons: [],
    }],
  };
  assert.equal(textStudioMediaInputAvailable(readySnapshot), true);
  assert.equal(textStudioMediaInputAvailable(readySnapshot, 'image/png'), true);
  assert.equal(textStudioMediaInputAvailable(readySnapshot, 'audio/wav'), false);
  assert.equal(textStudioMediaInputAvailable(readySnapshot, 'application/pdf'), false);

  const pdfSnapshot = {
    config: null,
    revision: '2',
    effectiveSelections: [{
      capabilityContract: 'text.generate',
      state: 'ready',
      capabilityProfile: {
        wireDialect: 'openai.responses',
        inputRoles: [],
        silentIgnoreFields: [],
        detail: {
          oneofKind: 'text',
          text: {
            supportsStreaming: true,
            acceptedAttachmentMimes: ['image/png', 'application/pdf'],
          },
        },
      },
      resource: {
        oneofKind: 'cloud',
        cloud: {
          connector: { connectorRef: 'conn_1', provider: 'openai', displayName: 'OpenAI', state: 'ready', reasons: [] },
          target: {
            target: { modelId: 'gpt-5', source: 'catalog' },
            label: 'GPT-5',
            supportedFeatures: ['input.image'],
            state: 'ready',
            reasons: [],
          },
        },
      },
      reasons: [],
    }],
  };
  assert.equal(textStudioMediaInputAvailable(pdfSnapshot, 'application/pdf'), true);
  assert.equal(textStudioMediaInputAvailable(pdfSnapshot, 'image/png'), true);
  assert.equal(textStudioMediaInputAvailable(pdfSnapshot, 'audio/wav'), false);
});
