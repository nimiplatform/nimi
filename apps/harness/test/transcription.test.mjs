import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { ok } from '@earendil-works/pi-durable/env';
import { parse } from 'yaml';
import { transcriptionTools } from '../dist-electron/transcribe.js';

test('approved recording uses the declared transcription slot and returns the terminal transcript', async () => {
  const manifest = parse(await readFile(new URL('../nimi.app.yaml', import.meta.url), 'utf8'));
  const bytes = new Uint8Array([1, 2, 3]);
  const job = {
    jobId: 'job-recording', scenarioType: 'speech-transcribe', status: 'completed',
    artifacts: [], transcription: { status: 'transcribed', text: 'Meeting notes.', language: 'en', words: [] },
  };
  const ai = {
    artifacts: {
      async uploadStream(input) {
        assert.deepEqual(input, { body: bytes, signal, mimeType: 'audio/wav' });
        return { artifactId: 'source-recording', mimeType: input.mimeType };
      },
    },
    scenarioJobs: {
      async submit(spec, options) {
        assert.ok(manifest.app_access.includes('runtime.consume'));
        const slot = manifest.ai_slots.find(row => row.slot_id === options.selection.slotId);
        assert.equal(slot?.capability_contract, 'audio.transcribe');
        assert.equal(spec.type, 'speech-transcribe');
        assert.deepEqual(spec.inputs, [{ role: 'source', mediaKind: 'audio', ref: { artifactId: 'source-recording' } }]);
        assert.ok(options.clientSubmissionId.startsWith(manifest.app_id.replaceAll('.', '-') + '_'));
        return { job };
      },
      async get() { return { job }; },
    },
  };
  const env = { async openBinaryReader() {
    return ok({ async info() { return ok({ size: bytes.byteLength }); }, async read() { return ok(bytes); }, async close() {} });
  } };
  const { signal } = new AbortController();
  const { tools } = transcriptionTools(ai, '.', 'recording-session', signal);
  const result = await tools[0].execute({ path: 'session.wav' }, { env, taskId: '1' }, {});
  assert.deepEqual(result.output, [{ type: 'text', text: 'Meeting notes.' }]);
  assert.equal(result.details.jobId, job.jobId);
});
