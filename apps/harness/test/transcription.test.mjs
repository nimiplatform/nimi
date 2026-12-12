import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { ok } from '@earendil-works/pi-durable/env';
import { parse } from 'yaml';
import { transcriptionTools } from '../dist-electron/transcribe.js';

for (const [extension, mime] of [['wav', 'audio/wav'], ['mp3', 'audio/mpeg'], ['flac', 'audio/flac']]) {
  test(`approved ${extension} recording uses the transcription slot and returns the terminal transcript`, async () => {
    const calls = [];
    const manifest = parse(await readFile(new URL('../nimi.app.yaml', import.meta.url), 'utf8'));
    const bytes = new Uint8Array([1, 2, 3]);
    const job = {
      jobId: 'job-recording', scenarioType: 'speech-transcribe', status: 'completed',
      artifacts: [], transcription: { status: 'transcribed', text: 'Meeting notes.', language: 'en', words: [] },
    };
    const ai = {
      artifacts: {
        async uploadStream(input) {
          calls.push('stream');
          assert.deepEqual(input, { body: bytes, signal, mimeType: mime });
          return { artifactId: 'source-recording', mimeType: input.mimeType };
        },
        async upload(input) {
          calls.push('prepare');
          assert.deepEqual(input, { source: { kind: 'artifact', artifactId: 'source-recording' }, mimeType: 'audio/wav', audioPreparation: { profile: 'canonical-pcm-v1' } });
          return { artifactId: 'prepared-recording', mimeType: 'audio/wav' };
        },
      },
      scenarioJobs: {
        async submit(spec, options) {
          assert.ok(manifest.app_access.includes('runtime.consume'));
          assert.equal(options.selection.slotId, 'transcription');
          const slot = manifest.ai_slots.find(row => row.slot_id === options.selection.slotId);
          assert.equal(slot?.capability_contract, 'audio.transcribe');
          assert.equal(spec.type, 'speech-transcribe');
          assert.equal(spec.mimeType, extension === 'flac' ? 'audio/wav' : mime);
          assert.deepEqual(spec.inputs, [{ role: 'source', mediaKind: 'audio', ref: { artifactId: extension === 'flac' ? 'prepared-recording' : 'source-recording' } }]);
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
    const result = await tools[0].execute({ path: `session.${extension}` }, { env, taskId: '1' }, {});
    assert.deepEqual(result.output, [{ type: 'text', text: 'Meeting notes.' }]);
    assert.equal(result.details.jobId, job.jobId);
    assert.deepEqual(calls, extension === 'flac' ? ['stream', 'prepare'] : ['stream']);
  });
}
