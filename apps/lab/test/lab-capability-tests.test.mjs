import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { buildWithTsc } from './tsc-build.mjs';

// Lab-only capability tests: handlers and Session controllers run against a
// fake formal Local App client. They prove Lab-side behavior only; real
// Runtime execution is covered by Desktop-supervised Lab acceptance.
const root = path.resolve(import.meta.dirname, '..');
let buildDir = null;

function buildModules() {
  if (buildDir) return buildDir;
  mkdirSync(path.join(root, '.tmp'), { recursive: true });
  buildDir = mkdtempSync(path.join(root, '.tmp', 'capability-tests-'));
  buildWithTsc([
    '--outDir', buildDir,
    '--rootDir', 'src',
    '--module', 'NodeNext',
    '--moduleResolution', 'NodeNext',
    '--target', 'ES2022',
    '--skipLibCheck', 'true',
    '--jsx', 'react-jsx',
    '--strict', 'true',
    '--types', 'node',
    '--noEmit', 'false',
    'src/lab/lab-runtime.ts',
    'src/ai-studio-core/history.ts',
    'src/ai-studio-core/text-annotation-document.ts',
    'src/lab/lab-only/video-face-swap-session.ts',
    'src/lab/lab-only/ai-realtime-session.ts',
    'src/lab/lab-only/ai-realtime-recording.ts',
    'src/lab/lab-only/text-conversation.ts',
    'src/lab/lab-only/chat-session.ts',
  ], { cwd: root, stdio: 'pipe' });
  return buildDir;
}

const load = (relativePath) => import(pathToFileURL(path.join(buildModules(), relativePath)).href);

test('recorded realtime WAV uses exact PCM frames and rejects incompatible audio before the Session', async () => {
  const { readLabRealtimeRecording } = await load('lab/lab-only/ai-realtime-recording.js');
  const pcm = Uint8Array.from({ length: 800 }, (_, index) => index % 251);
  const buffer = new ArrayBuffer(44 + pcm.length);
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const fourCC = (offset, value) => bytes.set([...value].map((char) => char.charCodeAt(0)), offset);
  fourCC(0, 'RIFF'); view.setUint32(4, buffer.byteLength - 8, true); fourCC(8, 'WAVE');
  fourCC(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
  view.setUint16(22, 1, true); view.setUint32(24, 16000, true); view.setUint32(28, 32000, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  fourCC(36, 'data'); view.setUint32(40, pcm.length, true); bytes.set(pcm, 44);
  const frames = readLabRealtimeRecording(buffer);
  assert.deepEqual(frames.map((frame) => frame.byteLength), [640, 640]);
  assert.deepEqual(frames[0], pcm.slice(0, 640));
  assert.deepEqual(frames[1].slice(0, 160), pcm.slice(640));
  assert.deepEqual(frames[1].slice(160), new Uint8Array(480));
  view.setUint32(24, 24000, true);
  assert.throws(() => readLabRealtimeRecording(buffer));
  view.setUint32(28, 48000, true);
  assert.throws(() => readLabRealtimeRecording(buffer), 'a 24 kHz file must not be reinterpreted at 16 kHz');
  const frames24 = readLabRealtimeRecording(buffer, 24000);
  assert.deepEqual(frames24.map((frame) => frame.byteLength), [960]);
  assert.deepEqual(frames24[0].slice(0,800), pcm);
  assert.deepEqual(frames24[0].slice(800), new Uint8Array(160));
  view.setUint32(24, 16000, true); view.setUint32(28, 32000, true);
  const longBuffer = new ArrayBuffer(44 + 16_000 * 2 * 5);
  new Uint8Array(longBuffer).set(bytes.slice(0, 44));
  new DataView(longBuffer).setUint32(4, longBuffer.byteLength - 8, true);
  new DataView(longBuffer).setUint32(40, longBuffer.byteLength - 44, true);
  assert.throws(() => readLabRealtimeRecording(longBuffer));
});

test('recorded frames preserve manual owner controls and leave VAD response startup to the caller', async () => {
  const { sendLabRealtimeRecordingFrames } = await load('lab/lab-only/ai-realtime-recording.js');
  for (const turnDetection of ['manual', 'server-vad']) {
    const events = [];
    const frames = [new Uint8Array(960), new Uint8Array(960)];
    await sendLabRealtimeRecordingFrames({
      turnDetection, inputTrackId: 'recorded-track', utteranceId: 'recorded-utterance', frames,
      session: {
        async appendAudioFrame(frame) { events.push(frame); },
        async ownerControl(action) { events.push(action); },
      },
    });
    assert.deepEqual(events.slice(0,2), frames.map((frame,index)=>({inputTrackId:'recorded-track',utteranceId:'recorded-utterance',frameSequence:String(index+1),frame})));
    assert.deepEqual(events.slice(2), turnDetection === 'manual' ? ['commit-input','start-response'] : []);
  }
});

test('a failed recorded frame never commits or starts a response', async () => {
  const { sendLabRealtimeRecordingFrames } = await load('lab/lab-only/ai-realtime-recording.js');
  for (const turnDetection of ['manual', 'server-vad']) {
    let calls = 0;
    const failure = new Error('frame ack lost');
    await assert.rejects(sendLabRealtimeRecordingFrames({
      turnDetection, inputTrackId:'track', utteranceId:'utterance', frames:[new Uint8Array(960),new Uint8Array(960)],
      session:{
        async appendAudioFrame() { calls++; throw failure; },
        async ownerControl() { assert.fail('failed input cannot commit/start'); },
      },
    }),error=>error===failure);
    assert.equal(calls,1);
  }
});

test('manual recording can be committed without starting a response', async () => {
  const { sendLabRealtimeRecordingFrames } = await load('lab/lab-only/ai-realtime-recording.js');
  const calls = [];
  await sendLabRealtimeRecordingFrames({
    turnDetection: 'manual', startResponse: false, inputTrackId: 'track', utteranceId: 'utterance', frames: [new Uint8Array(640)],
    session: {
      async appendAudioFrame(frame) { calls.push(frame.frameSequence); },
      async ownerControl(control) { calls.push(control); },
    },
  });
  assert.deepEqual(calls, ['1', 'commit-input']);
});

test('a finite continuous recording seals audio input without inventing a response turn', async () => {
  const { sendLabRealtimeRecordingFrames } = await load('lab/lab-only/ai-realtime-recording.js');
  const calls=[];
  await sendLabRealtimeRecordingFrames({interactionMode:'continuous',turnDetection:'manual',inputTrackId:'track',utteranceId:'',frames:[new Uint8Array(640),new Uint8Array(640)],session:{
    async appendAudioFrame(frame){calls.push(frame.frameSequence);},async ownerControl(control){calls.push(control);},
  }});
  assert.deepEqual(calls,['1','2','mute-input']);
});

test.after(() => {
  if (buildDir) rmSync(buildDir, { recursive: true, force: true });
});

const sha256 = (bytes) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;

function job(jobId, status, overrides = {}) {
  return {
    jobId, scenarioType: 'text-annotate', status, progressPercent: 0, progressCurrentStep: 0, progressTotalSteps: 0,
    reasonCode: '', reasonDetail: '', artifacts: [], traceId: `trace-${jobId}`, createdAt: null, updatedAt: null,
    ...overrides,
  };
}

function subscription(events) {
  return {
    async *[Symbol.asyncIterator]() { for (const event of events) yield event; },
    async cancel() {},
  };
}

// Only the operations a test configures exist; anything else fails loudly.
function fakeClient(overrides = {}) {
  const missing = (name) => async () => { throw Object.assign(new Error(`${name} was not configured`), { reasonCode: 'TEST_METHOD_UNAVAILABLE' }); };
  const assets = new Map();
  const documents = new Map();
  let latestJob;
  const calls = { submit: [], upload: [], adopt: [], write: [], remove: [], cancel: [], execute: [], executeOptions: [], streamTurn: [], streamCancel: 0 };
  const client = {
    ai: {
      text: {
        streamTurn: overrides.streamTurn ? async (input) => {
          calls.streamTurn.push(structuredClone(input));
          const events = overrides.streamTurn(input, calls.streamTurn.length);
          return {
            async *[Symbol.asyncIterator]() { for (const event of events) yield event; },
            async cancel() { calls.streamCancel += 1; },
          };
        } : missing('streamTurn'),
      },
      scenario: { execute: overrides.execute ? async (spec, options) => { calls.execute.push(structuredClone(spec)); calls.executeOptions.push(options); return overrides.execute(spec, calls.execute.length, options); } : missing('execute') },
      scenarioJobs: {
        submit: overrides.submit ? async (spec, options) => { calls.submit.push({ spec, options }); return overrides.submit(spec); } : missing('submit'),
        get: async (...args) => latestJob ? { job: latestJob, asset: null, voiceReference: null } : (overrides.get ?? missing('get'))(...args),
        subscribe: async (...args) => { const upstream = await (overrides.subscribe ?? missing('subscribe'))(...args); return { async *[Symbol.asyncIterator]() { for await (const event of upstream) { latestJob = event.job; yield event; } }, cancel: () => upstream.cancel() }; },
        cancel: async (jobId, reason) => { calls.cancel.push({ jobId, reason }); const response = await (overrides.cancel ? overrides.cancel(jobId) : { job: job(jobId, 'canceled') }); latestJob = response.job; return response; },
      },
      artifacts: {
        read: missing('artifacts.read'),
        uploadStream: async (input) => { calls.upload.push(input); return { artifactId: `upload-${calls.upload.length}`, sizeBytes: input.body.size ?? input.body.byteLength, mimeType: input.mimeType }; },
        upload: async (input) => { calls.upload.push(input); return { artifactId: `upload-${calls.upload.length}`, sizeBytes: input.bytes.byteLength, mimeType: input.mimeType }; },
      },
      voiceAssets: { list: missing('voiceAssets.list') },
    },
    storage: {
      async readJson(key) { if (!documents.has(key)) throw { code: 'not-found' }; return { value: structuredClone(documents.get(key)) }; },
      async writeJson(key, value) { documents.set(key, structuredClone(value)); return { value }; },
      assets: {
        async list({ prefix }) { return { assets: [...assets.values()].map(value => value.record).filter(asset => asset.relativePath.startsWith(prefix)), nextCursor: '' }; },
        async stat(relativePath) { if (!assets.has(relativePath)) throw (overrides.statError ?? { code: 'not-found' }); return assets.get(relativePath).record; },
        async write(input) {
          calls.write.push(input);
          if (overrides.writeFails) throw new Error('disk full');
          const bytes = input.body;
          const record = { relativePath: input.relativePath, mediaType: input.mediaType, sizeBytes: bytes.byteLength, sha256: sha256(bytes), createdAt: 'now', updatedAt: 'now' };
          assets.set(input.relativePath, { record, bytes });
          return record;
        },
        async remove(relativePath) { calls.remove.push(relativePath); return { removed: assets.delete(relativePath) }; },
        async adoptArtifact(input) {
          calls.adopt.push(input);
          const source = input.artifactId.startsWith('upload-') ? calls.upload[Number(input.artifactId.slice(7)) - 1] : undefined;
          const mediaType = source?.mimeType ?? overrides.adoptedMediaType ?? 'image/png';
          const extension = { 'video/mp4': '.mp4', 'application/json': '.json', 'model/gltf-binary': '.glb' }[mediaType] ?? '.png';
          const record = { relativePath: input.relativePath.replace(/\.asset$/u, extension), mediaType, sizeBytes: source?.body.byteLength ?? 1234, sha256: source ? sha256(source.body) : `sha256:${'f'.repeat(64)}`, createdAt: 'now', updatedAt: 'now' };
          assets.set(record.relativePath, { record, bytes: new Uint8Array(record.sizeBytes) });
          return record;
        },
        async read({ relativePath }) {
          const stored = assets.get(relativePath);
          if (!stored) throw Object.assign(new Error('not found'), { reasonCode: 'NOT_FOUND' });
          return {
            asset: stored.record,
            range: { offset: 0, length: stored.bytes.byteLength, totalSize: stored.bytes.byteLength },
            body: (async function* () { yield stored.bytes.slice(0, 7); yield stored.bytes.slice(7); })(),
          };
        },
      },
    },
  };
  return { client, calls, assets };
}

const ready = (client) => ({
  async getRuntimeProjection() { return { status: 'ready', mode: 'local-app' }; },
  getLocalAppClient() { return client; },
});

const speakerAudio = { name: 'speech.wav', mimeType: 'audio/wav', sizeBytes: 4, bytes: new Uint8Array([1, 2, 3, 4]) };
const speakerJob = (status, overrides = {}) => job('speaker-job', status, { scenarioType: 'audio-speaker-embed', ...overrides });

test('speaker representation submits the chosen bytes and preserves its full vector and space in history', async () => {
  const { runLabCapability } = await load('lab/lab-runtime.js');
  const { createStudioRunHistoryRecord, restoreStudioCapabilityRunResult, getStudioRunHistoryExportText } = await load('ai-studio-core/history.js');
  const vector = Array.from({ length: 256 }, (_, index) => (index - 128) / 256);
  const fake = fakeClient({
    submit: () => ({ job: speakerJob('queued') }),
    get: async () => ({ job: speakerJob('completed', { speakerEmbedding: { vector, spaceId: 'opaque:encoder-a' } }), asset: null, voiceReference: null }),
  });
  const { signal } = new AbortController();
  const result = await runLabCapability({ capabilityId: 'audio.speaker.embed', prompt: '', signal, parameters: { audio: speakerAudio } }, ready(fake.client));
  assert.equal(result.ok, true, result.message);
  assert.equal(fake.calls.upload.length, 1);
  assert.deepEqual(fake.calls.upload[0], { body: speakerAudio.bytes, mimeType: 'audio/wav', signal });
  assert.deepEqual(fake.calls.submit[0].spec, {
    type: 'audio-speaker-embed',
    mimeType: 'audio/wav',
    inputs: [{ role: 'source', mediaKind: 'audio', ref: { artifactId: 'upload-1', displayName: 'speech.wav' } }],
  });
  assert.ok(fake.calls.submit[0].options.clientSubmissionId);
  assert.deepEqual(result.output, { kind: 'speaker-embedding', jobId: 'speaker-job', vector, spaceId: 'opaque:encoder-a' });
  const record = createStudioRunHistoryRecord({ result, prompt: '', runId: 'speaker-run', createdAt: '2026-10-11T00:00:00.000Z' });
  const restored = restoreStudioCapabilityRunResult(JSON.parse(JSON.stringify(record)), () => 'Speaker representation');
  assert.deepEqual(restored.output, result.output);
  assert.deepEqual(JSON.parse(getStudioRunHistoryExportText(record)), { jobId: result.output.jobId, spaceId: result.output.spaceId, vector }, 'history copy and download must retain every value, not only the summary');
  assert.equal(restored.trace.traceId, 'trace-speaker-job');
  for (const invalid of [{ ...record.result, vector: [] }, { ...record.result, spaceId: '' }, { ...record.result, vector: [Infinity] }]) {
    assert.equal(restoreStudioCapabilityRunResult({ ...record, result: invalid }), null);
  }
});

test('speaker input and malformed results fail without inventing success or losing an issued Job', async () => {
  const { runLabCapability } = await load('lab/lab-runtime.js');
  const unused = fakeClient();
  for (const audio of [undefined, { ...speakerAudio, mimeType: 'video/mp4' }, { ...speakerAudio, sizeBytes: 8 }, { ...speakerAudio, bytes: new Uint8Array(), sizeBytes: 0 }]) {
    const result = await runLabCapability({ capabilityId: 'audio.speaker.embed', prompt: '', parameters: { audio } }, ready(unused.client));
    assert.equal(result.reason, 'input-invalid');
  }
  assert.deepEqual(unused.calls.submit, []);
  for (const speakerEmbedding of [undefined, { vector: [], spaceId: 'a' }, { vector: [NaN], spaceId: 'a' }, { vector: [1], spaceId: '' }]) {
    const fake = fakeClient({ submit: () => ({ job: speakerJob('queued') }), get: async () => ({ job: speakerJob('completed', { speakerEmbedding }), asset: null, voiceReference: null }) });
    const result = await runLabCapability({ capabilityId: 'audio.speaker.embed', prompt: '', parameters: { audio: speakerAudio } }, ready(fake.client));
    assert.equal(result.ok, false);
    assert.equal(result.jobId, 'speaker-job');
  }
});

test('a lost speaker Submit response recovers the original action and a saved result without resubmission', async () => {
  const { runLabCapability } = await load('lab/lab-runtime.js');
  const completed = { job: speakerJob('completed', { speakerEmbedding: { vector: [0.1, -0.2], spaceId: 'space-a' } }), asset: null, voiceReference: null };
  const fake = fakeClient({ submit: () => { throw new Error('response lost'); }, get: async () => completed });
  const first = await runLabCapability({ capabilityId: 'audio.speaker.embed', prompt: '', parameters: { audio: speakerAudio } }, ready(fake.client));
  assert.equal(first.ok, false);
  assert.equal(first.jobId, undefined);
  const id = fake.calls.submit[0].options.clientSubmissionId;
  let lookups = 0;
  fake.client.ai.scenarioJobs.lookupSubmission = async (value) => { assert.equal(value, id); lookups++; return completed; };
  const input = { capabilityId: 'audio.speaker.embed', prompt: '', parameters: { recoverySubmissionId: id } };
  const recovered = await runLabCapability(input, ready(fake.client));
  assert.equal(recovered.ok, true, recovered.message);
  const saved = await runLabCapability(input, ready(fake.client));
  assert.deepEqual(saved.output, recovered.output);
  assert.equal(lookups, 1);
  assert.equal(fake.calls.submit.length, 1);
});

test('canceling speaker representation cancels the actual Runtime Job and retains its identity', async () => {
  const { runLabCapability } = await load('lab/lab-runtime.js');
  const controller = new AbortController();
  const fake = fakeClient({
    submit: () => ({ job: speakerJob('queued') }), get: async () => ({ job: speakerJob('running'), asset: null, voiceReference: null }),
    cancel: async () => ({ job: speakerJob('canceled', { reasonCode: 'ACTION_EXECUTED' }) }),
    subscribe: async () => ({
      async *[Symbol.asyncIterator]() { controller.abort(); yield { eventType: 'canceled', sequence: '1', traceId: 't', timestamp: null, job: speakerJob('canceled', { reasonCode: 'ACTION_EXECUTED' }) }; },
      async cancel() {},
    }),
  });
  const result = await runLabCapability({ capabilityId: 'audio.speaker.embed', prompt: '', parameters: { audio: speakerAudio }, signal: controller.signal }, ready(fake.client));
  assert.equal(result.reason, 'runtime-canceled');
  assert.equal(result.jobId, 'speaker-job');
  assert.deepEqual(fake.calls.cancel.map(call => call.jobId), ['speaker-job']);
});

test('Chat Stream stopped during Runtime inspection cannot dispatch a later formal text stream', async () => {
  const { runLabCapability } = await load('lab/lab-runtime.js');
  let release, entered;
  const projection = new Promise(resolve => { release = resolve; });
  const inspecting = new Promise(resolve => { entered = resolve; });
  const fake = fakeClient({ streamTurn: () => assert.fail('stopped turn dispatched') });
  const controller = new AbortController();
  const run = runLabCapability({ capabilityId: 'chat.stream', prompt: 'Selected message', signal: controller.signal }, {
    ...ready(fake.client), getRuntimeProjection() { entered(); return projection; },
  });
  await inspecting; controller.abort(); release({ status: 'ready', mode: 'local-app' });
  const result = await run;
  assert.equal(result.ok, false); assert.match(result.reason, /canceled|aborted/u);
  assert.equal(fake.calls.streamTurn.length, 0);
});

test('Chat Stream cancellation while its formal subscription is pending cancels that actual subscription and emits no late text', async () => {
  const { runLabCapability } = await load('lab/lab-runtime.js');
  let release, entered, cancellations = 0;
  const pending = new Promise(resolve => { release = resolve; });
  const dispatched = new Promise(resolve => { entered = resolve; });
  const client = { ai: { text: { async streamTurn() { entered(); return pending; } } } };
  const controller = new AbortController(); const partials = [];
  const run = runLabCapability({ capabilityId: 'chat.stream', prompt: 'Selected message', signal: controller.signal, onPartial: text => partials.push(text) }, ready(client));
  await dispatched; controller.abort(); release({
    async *[Symbol.asyncIterator]() { yield { type: 'delta', text: 'late text', sequence: '1', itemIndex: 0, traceId: 'fixture-trace' }; },
    async cancel() { cancellations++; },
  });
  const result = await run;
  assert.equal(result.ok, false); assert.match(result.reason, /canceled|aborted/u);
  assert.equal(cancellations, 1); assert.deepEqual(partials, []);
});

test('Chat Stream stopped before a delayed formal event never publishes its late delta', async () => {
  const { runLabCapability } = await load('lab/lab-runtime.js');
  let release, entered, cancellations = 0;
  const delayed = new Promise(resolve => { release = resolve; });
  const reading = new Promise(resolve => { entered = resolve; });
  const client = { ai: { text: { async streamTurn() { return {
    async *[Symbol.asyncIterator]() { entered(); await delayed; yield { type: 'delta', text: 'late text', sequence: '1', itemIndex: 0, traceId: 'fixture-trace' }; },
    async cancel() { cancellations++; },
  }; } } } };
  const controller = new AbortController(); const partials = [];
  const run = runLabCapability({ capabilityId: 'chat.stream', prompt: 'Selected message', signal: controller.signal, onPartial: text => partials.push(text) }, ready(client));
  await reading; controller.abort(); release(); const result = await run;
  assert.equal(result.ok, false); assert.match(result.reason, /canceled|aborted/u);
  assert.equal(cancellations, 1); assert.deepEqual(partials, []);
});

test('vision locate retains the returned original artifact before exposing a persistable result', async () => {
  const { runLabCapability } = await load('lab/lab-runtime.js');
  const locate = { imageArtifactId: 'upload-1', width: 20, height: 10, locations: [{ type:'box', x1:0.1, y1:0.2, x2:0.4, y2:0.7, label:'cup' }] };
  const fake = fakeClient({
    submit: () => ({ job: job('job-locate','completed',{scenarioType:'vision-locate'}) }),
    get: async () => ({ job: job('job-locate','completed',{scenarioType:'vision-locate'}), visionLocate:{...locate,imageArtifactId:`upload-${fake.calls.upload.length}`}, asset:null, voiceReference:null }),
  });
  const input = { capabilityId:'vision.locate', signal: new AbortController().signal, prompt:'the cup', parameters:{geometry:'box'}, attachments:[{id:'input',kind:'image',name:'cup.png',mimeType:'image/png',dataUrl:'data:image/png;base64,AQID'}] };
  const result = await runLabCapability(input,ready(fake.client));
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.equal(fake.calls.adopt.length, 1);
  assert.equal(fake.calls.upload[0].signal, input.signal);
  assert.equal(fake.calls.adopt[0].artifactId, 'upload-1');
  assert.match(fake.calls.adopt[0].relativePath, /^media\/vision-locate-source\/[a-f0-9]{64}\/result\.asset$/u);
  assert.equal(fake.calls.adopt[0].overwrite, false);
  assert.deepEqual(result.output.result,locate);
  assert.equal(result.output.sourceImage.previewSource,'managed-asset');
  const { createStudioRunHistoryRecord, restoreStudioCapabilityRunResult } = await load('ai-studio-core/history.js');
  const record = createStudioRunHistoryRecord({result,prompt:input.prompt,runId:'history',createdAt:'2026-10-04T00:00:00Z'});
  assert.deepEqual(record.result.sourceImage,result.output.sourceImage);
  assert.equal('imagePreviewUrl' in record.result,false,'temporary URLs never become stored image truth');
  assert.deepEqual(restoreStudioCapabilityRunResult(record,()=> 'Locate').output.sourceImage,result.output.sourceImage);
  fake.client.storage.assets.adoptArtifact = async () => { throw new Error('managed image save failed'); };
  const failed = await runLabCapability(input,ready(fake.client));
  assert.equal(failed.ok,false,'an unsaved input is not persistable success');
  assert.match(failed.message,/managed image save failed/u);
});

// "The café sells 🍰 cake." counted in Unicode scalars: 🍰 is one scalar but
// two UTF-16 code units, so "cake" starts at 17, not 18.
const SAMPLE = 'The café sells 🍰 cake.';
function sampleAnnotation(text = SAMPLE) {
  const scalars = Array.from(text);
  const word = (value, start) => ({ text: value, start, end: start + Array.from(value).length, headIndex: 2, partOfSpeech: 'NOUN', dependency: 'dep', isPunctuation: false });
  assert.equal(scalars.slice(17, 21).join(''), 'cake');
  return {
    documents: [{
      text, language: 'en',
      tokens: [
        word('The', 0), word('café', 4), { ...word('sells', 9), headIndex: 2, dependency: 'ROOT', partOfSpeech: 'VERB' },
        word('🍰', 15), word('cake', 17), { text: '.', start: 21, end: 22, headIndex: 2, partOfSpeech: 'PUNCT', dependency: 'punct', isPunctuation: true },
      ],
      sentences: [{ startToken: 0, endToken: 6 }],
    }],
  };
}

for (const statError of [{ code: 'not-found' }, { reasonCode: 'APP_STORAGE_ENTRY_NOT_FOUND' }]) {
test(`text.annotate saves and reopens the complete document after ${statError.reasonCode ?? statError.code}`, async () => {
  const { runLabCapability } = await load('lab/lab-runtime.js');
  const { readStudioTextAnnotationDocument } = await load('ai-studio-core/text-annotation-document.js');
  const annotation = sampleAnnotation();
  const fake = fakeClient({
    statError,
    submit: () => ({ job: job('job-annotate', 'queued') }),
    get: async () => ({ job: job('job-annotate', 'running'), asset: null, voiceReference: null }),
    subscribe: async () => subscription([{ eventType: 'completed', sequence: '2', traceId: 't', timestamp: null, job: job('job-annotate', 'completed', { textAnnotation: annotation }) }]),
  });
  const result = await runLabCapability({ capabilityId: 'text.annotate', prompt: SAMPLE, parameters: { language: 'en' } }, ready(fake.client));
  assert.equal(result.ok, true, result.message);
  assert.deepEqual(fake.calls.submit[0].spec, { type: 'text-annotate', language: 'en', texts: [SAMPLE] });
  assert.equal(result.output.kind, 'text-annotation');
  assert.equal(result.output.jobId, 'job-annotate');
  assert.equal(result.output.tokenCount, 6);
  assert.equal(result.output.document.mediaType, 'application/json');
  const annotationWrites = fake.calls.write.filter((call) => !call.relativePath.startsWith('studio/recovery/'));
  const written = annotationWrites[0];
  assert.equal(written.overwrite, false);
  assert.equal(result.output.document.sha256, sha256(written.body));
  assert.deepEqual(JSON.parse(Buffer.from(written.body).toString('utf8')), annotation);
  // Reopening reads the document back, checks size and digest, and validates it.
  const reopened = await readStudioTextAnnotationDocument(fake.client.storage.assets, result.output.document);
  assert.equal(reopened.documents[0].tokens[4].start, 17);
  assert.equal(Array.from(reopened.documents[0].text).slice(17, 21).join(''), 'cake');
});

}

test('annotation storage refusal is not treated as a missing file or a successful Job result', async () => {
  const { runLabCapability } = await load('lab/lab-runtime.js');
  const fake = fakeClient({
    statError: Object.assign(new Error('source revoked'), { reasonCode: 'LOCAL_APP_SESSION_REVOKED', source: 'runtime' }),
    submit: () => ({ job: job('job-save-refused', 'queued') }),
    get: async () => ({ job: job('job-save-refused', 'completed', { textAnnotation: sampleAnnotation(), reasonCode: 'ACTION_EXECUTED' }), asset: null, voiceReference: null }),
  });
  const result = await runLabCapability({ capabilityId: 'text.annotate', prompt: SAMPLE, parameters: { language: 'en' } }, ready(fake.client));
  assert.equal(result.ok, false);
  assert.equal(result.jobId, 'job-save-refused');
  assert.equal(result.diagnostics.reasonCode, 'LOCAL_APP_SESSION_REVOKED');
  assert.equal(fake.calls.write.filter((call) => !call.relativePath.startsWith('studio/recovery/')).length, 0);
  assert.equal(fake.calls.submit.length, 1);
});

test('text.annotate refuses a result whose documents differ from the submitted text and keeps the Job ID', async () => {
  const { runLabCapability } = await load('lab/lab-runtime.js');
  const fake = fakeClient({
    submit: () => ({ job: job('job-mismatch', 'queued') }),
    get: async () => ({ job: job('job-mismatch', 'completed', { textAnnotation: { documents: [{ text: 'Other', language: 'en', tokens: [{ text: 'Other', start: 0, end: 5, headIndex: 0, partOfSpeech: 'X', dependency: 'ROOT', isPunctuation: false }], sentences: [{ startToken: 0, endToken: 1 }] }] } }), asset: null, voiceReference: null }),
  });
  const result = await runLabCapability({ capabilityId: 'text.annotate', prompt: SAMPLE, parameters: { language: 'en' } }, ready(fake.client));
  assert.equal(result.ok, false);
  assert.equal(result.jobId, 'job-mismatch');
  assert.deepEqual(fake.calls.write.filter((call) => !call.relativePath.startsWith('studio/recovery/')), [], 'nothing is saved for a mismatched result');
});

test('known Job IDs and owner reasons survive failure, cancellation and timeout; an unknown Submit is not retried', async () => {
  const { runLabCapability } = await load('lab/lab-runtime.js');
  for (const [status, reason] of [['failed', 'runtime-call-failed'], ['canceled', 'runtime-canceled'], ['timeout', 'runtime-timeout']]) {
    const fake = fakeClient({
      submit: () => ({ job: job(`job-${status}`, 'queued') }),
      get: async () => ({ job: job(`job-${status}`, status, { reasonCode: 'AI_LOCAL_EXECUTION_INFERENCE_FAILED', reasonDetail: `ended ${status}` }), asset: null, voiceReference: null }),
    });
    const result = await runLabCapability({ capabilityId: 'text.annotate', prompt: SAMPLE, parameters: { language: 'en' } }, ready(fake.client));
    assert.equal(result.ok, false);
    assert.equal(result.reason, reason);
    assert.equal(result.jobId, `job-${status}`);
    assert.equal(result.diagnostics.reasonCode, 'AI_LOCAL_EXECUTION_INFERENCE_FAILED');
  }
  let submits = 0;
  const lost = fakeClient({ submit: () => { submits += 1; throw Object.assign(new Error('transport lost'), { reasonCode: 'UNAVAILABLE' }); } });
  const unknown = await runLabCapability({ capabilityId: 'text.annotate', prompt: SAMPLE, parameters: { language: 'en' } }, ready(lost.client));
  assert.equal(unknown.ok, false);
  assert.equal(submits, 1);
  assert.equal(unknown.jobId, undefined, 'no Job ID is invented for an unknown Submit response');
});

test('canceling a running annotation requests Runtime cancellation for the known Job', async () => {
  const { runLabCapability } = await load('lab/lab-runtime.js');
  const controller = new AbortController();
  const fake = fakeClient({
    submit: () => ({ job: job('job-cancel', 'queued') }),
    get: async () => ({ job: job('job-cancel', 'running'), asset: null, voiceReference: null }),
    subscribe: async () => ({
      async *[Symbol.asyncIterator]() {
        controller.abort('lab-user-canceled');
        yield { eventType: 'canceled', sequence: '3', traceId: 't', timestamp: null, job: job('job-cancel', 'canceled', { reasonCode: 'ACTION_EXECUTED' }) };
      },
      async cancel() {},
    }),
  });
  const result = await runLabCapability({ capabilityId: 'text.annotate', prompt: SAMPLE, parameters: { language: 'en' }, signal: controller.signal }, ready(fake.client));
  assert.equal(result.reason, 'runtime-canceled');
  assert.equal(result.jobId, 'job-cancel');
  assert.deepEqual(fake.calls.cancel.map((call) => call.jobId), ['job-cancel']);
});

const png = { name: 'ref.png', mimeType: 'image/png', sizeBytes: 4, bytes: new Uint8Array([1, 2, 3, 4]) };
const jpeg = { name: 'target.jpg', mimeType: 'image/jpeg', sizeBytes: 3, bytes: new Uint8Array([5, 6, 7]) };
const mp4 = { name: 'clip.mp4', mimeType: 'video/mp4', sizeBytes: 5, bytes: new Uint8Array([8, 9, 10, 11, 12]) };

for (const [capabilityId, type, field, details] of [
  ['document.layout', 'document-layout', 'documentLayout', { regions: [] }],
  ['document.ocr', 'document-ocr', 'documentOcr', {
    words: [{ text: 'Hello', box: { x1: 0, y1: 0, x2: 1, y2: 1 }, blockIndex: 0, lineIndex: 0 }],
  }],
]) {
  test(capabilityId + ' saves the completed page analysis from the uploaded image', async () => {
    const { runLabCapability } = await load('lab/lab-runtime.js');
    const page = { imageArtifactId: 'upload-1', width: 120, height: 80, ...details };
    const fake = fakeClient({
      submit: () => ({ job: job('page-job', 'queued', { scenarioType: type }) }),
      get: async () => ({ job: job('page-job', 'completed', { scenarioType: type }), [field]: page }),
    });
    const result = await runLabCapability({
      capabilityId, prompt: '', parameters: { page: png, languages: 'eng, chi_sim' },
    }, ready(fake.client));
    assert.equal(result.ok, true, result.message);
    assert.deepEqual(fake.calls.submit[0].spec, {
      type, imageArtifactId: 'upload-1', ...(field === 'documentOcr' ? { languages: ['eng', 'chi_sim'] } : {}),
    });
    const asset = fake.assets.get(result.output.firstArtifact.relativePath);
    assert.deepEqual(JSON.parse(new TextDecoder().decode(asset.bytes)), page);
  });
}

test('document.ocr rejects empty, whitespace-only, or malformed languages before uploading the image artifact', async () => {
  const { runLabCapability } = await load('lab/lab-runtime.js');
  const { documentPageParameters, parseDocumentOcrLanguages } = await load('lab/lab-only/document-analysis.js');
  const { studioNonSuccessReasonUserMessage } = await load('ai-studio-core/non-success-presentation.js');
  const { t } = await load('shell/i18n/index.js');
  const ocrParameters = documentPageParameters(true);

  for (const [languages, expectedKey] of [
    [undefined, 'CapabilityTests.documentPage.languagesRequired'],
    ['', 'CapabilityTests.documentPage.languagesRequired'],
    ['   \t\n ', 'CapabilityTests.documentPage.languagesRequired'],
    [', , ', 'CapabilityTests.documentPage.languagesRequired'],
    ['eng, eng', 'CapabilityTests.documentPage.languagesInvalid'],
    ['123', 'CapabilityTests.documentPage.languagesInvalid'],
    ['eng-us', 'CapabilityTests.documentPage.languagesInvalid'],
    ['a, b, c, d, e, f, g, h, i', 'CapabilityTests.documentPage.languagesInvalid'],
  ]) {
    assert.equal(ocrParameters.requiredInputIssue({ page: png, languages }), expectedKey, String(languages));
    assert.deepEqual(parseDocumentOcrLanguages(languages), { ok: false, messageKey: expectedKey });
    const fake = fakeClient();
    const result = await runLabCapability({
      capabilityId: 'document.ocr',
      prompt: '',
      parameters: { page: png, ...(languages !== undefined ? { languages } : {}) },
    }, ready(fake.client));
    assert.equal(result.ok, false, `rejected for languages=${JSON.stringify(languages)}`);
    assert.equal(result.reason, 'input-invalid');
    assert.equal(result.message, t(expectedKey));
    assert.equal(
      studioNonSuccessReasonUserMessage(result.reason, t, result.capabilityId, result.diagnostics, result.message),
      t(expectedKey),
    );
    assert.equal(fake.calls.upload.length, 0, 'image must not be uploaded before language validation passes');
    assert.equal(fake.calls.submit.length, 0, 'job must not be submitted with empty or invalid languages');
  }

  assert.equal(ocrParameters.requiredInputIssue({ page: png, languages: '  eng , chi_sim  ' }), undefined);
  assert.deepEqual(parseDocumentOcrLanguages('  eng , chi_sim  '), { ok: true, languages: ['eng', 'chi_sim'] });

  // document.layout does not require OCR languages and stays runnable when languages is empty.
  const layoutFake = fakeClient({
    submit: () => ({ job: job('layout-job', 'queued', { scenarioType: 'document-layout' }) }),
    get: async () => ({
      job: job('layout-job', 'completed', { scenarioType: 'document-layout' }),
      documentLayout: { imageArtifactId: 'upload-1', width: 120, height: 80, regions: [] },
    }),
  });
  const layoutResult = await runLabCapability({
    capabilityId: 'document.layout',
    prompt: '',
    parameters: { page: png, languages: '   ' },
  }, ready(layoutFake.client));
  assert.equal(layoutResult.ok, true, layoutResult.message);
  assert.equal(layoutFake.calls.upload.length, 1);
  assert.deepEqual(layoutFake.calls.submit[0].spec, { type: 'document-layout', imageArtifactId: 'upload-1' });
});

test('vision.hand_landmarks uploads a static image, saves complete observations (including empty sets), and rejects malformed inputs/outputs', async () => {
  const { runLabCapability } = await load('lab/lab-runtime.js');
  const { studioNonSuccessReasonUserMessage } = await load('ai-studio-core/non-success-presentation.js');
  const { t } = await load('shell/i18n/index.js');
  const joints = Array.from({ length: 21 }, (_, index) => ({ x: index * 10 + 0.5, y: 200 - index * 5 }));
  const detected = { imageArtifactId: 'upload-1', width: 320, height: 240, hands: [{ joints }] };
  const fake = fakeClient({
    submit: () => ({ job: job('hand-job-1', 'queued', { scenarioType: 'vision-hand-landmarks' }) }),
    get: async () => ({
      job: job('hand-job-1', 'completed', { scenarioType: 'vision-hand-landmarks', handLandmarks: detected }),
      asset: null,
      voiceReference: null,
    }),
  });
  const result = await runLabCapability({
    capabilityId: 'vision.hand_landmarks',
    prompt: '',
    parameters: { image: png },
  }, ready(fake.client));
  assert.equal(result.ok, true, result.message);
  assert.equal(fake.calls.upload.length, 1);
  assert.equal(fake.calls.upload[0].mimeType, 'image/png');
  assert.deepEqual(fake.calls.submit[0].spec, { type: 'vision-hand-landmarks', imageArtifactId: 'upload-1' });
  assert.equal(result.output.kind, 'artifacts');
  assert.equal(result.output.firstArtifact.mediaType, 'application/json');
  const saved = fake.assets.get(result.output.firstArtifact.relativePath);
  assert.deepEqual(JSON.parse(new TextDecoder().decode(saved.bytes)), detected);
  assert.equal(result.message, t('CapabilityTests.handLandmarks.completed', { count: 1, width: 320, height: 240 }));

  // Complete negative observation (zero hands detected) is valid success.
  const emptyHands = { imageArtifactId: 'upload-1', width: 320, height: 240, hands: [] };
  const negativeFake = fakeClient({
    submit: () => ({ job: job('hand-job-empty', 'queued', { scenarioType: 'vision-hand-landmarks' }) }),
    get: async () => ({
      job: job('hand-job-empty', 'completed', { scenarioType: 'vision-hand-landmarks', handLandmarks: emptyHands }),
      asset: null,
      voiceReference: null,
    }),
  });
  const webp = { name: 'palm.webp', mimeType: 'image/webp', sizeBytes: 4, bytes: new Uint8Array([1, 2, 3, 4]) };
  const negativeResult = await runLabCapability({
    capabilityId: 'vision.hand_landmarks',
    prompt: '',
    parameters: { image: webp },
  }, ready(negativeFake.client));
  assert.equal(negativeResult.ok, true, negativeResult.message);
  assert.equal(negativeResult.message, t('CapabilityTests.handLandmarks.noHands', { width: 320, height: 240 }));
  assert.deepEqual(JSON.parse(new TextDecoder().decode(negativeFake.assets.get(negativeResult.output.firstArtifact.relativePath).bytes)), emptyHands);

  // Invalid source is rejected before upload.
  const invalidFake = fakeClient();
  const invalid = await runLabCapability({
    capabilityId: 'vision.hand_landmarks',
    prompt: '',
    parameters: { image: mp4 },
  }, ready(invalidFake.client));
  assert.equal(invalid.ok, false);
  assert.equal(invalid.reason, 'input-invalid');
  assert.equal(
    studioNonSuccessReasonUserMessage(invalid.reason, t, invalid.capabilityId, invalid.diagnostics, invalid.message),
    t('CapabilityTests.imageAnalysis.invalidImage'),
  );
  assert.equal(invalidFake.calls.upload.length, 0);
  assert.equal(invalidFake.calls.submit.length, 0);

  // Incomplete joint list on a completed Job is rejected without saving any asset.
  const malformedFake = fakeClient({
    submit: () => ({ job: job('hand-job-bad', 'queued', { scenarioType: 'vision-hand-landmarks' }) }),
    get: async () => ({
      job: job('hand-job-bad', 'completed', {
        scenarioType: 'vision-hand-landmarks',
        handLandmarks: { imageArtifactId: 'upload-1', width: 320, height: 240, hands: [{ joints: joints.slice(0, 10) }] },
      }),
      asset: null,
      voiceReference: null,
    }),
  });
  const malformed = await runLabCapability({
    capabilityId: 'vision.hand_landmarks',
    prompt: '',
    parameters: { image: jpeg },
  }, ready(malformedFake.client));
  assert.equal(malformed.ok, false);
  assert.equal(malformed.reason, 'runtime-call-failed');
  assert.equal(malformed.jobId, 'hand-job-bad');
  assert.deepEqual(malformedFake.calls.write.filter((call) => !call.relativePath.startsWith('studio/recovery/')), []);
});

for (const [capabilityId, scenarioType, mediaKind, media, mimeType, extension] of [
  ['vision.face_track', 'vision-face-track', 'video', mp4, 'application/json', '.json'],
  ['vision.head_reconstruct', 'vision-head-reconstruct', 'image', jpeg, 'model/gltf-binary', '.glb'],
]) {
  const source = new File([media.bytes], media.name, { type: media.mimeType });
  const request = { capabilityId, prompt: '', parameters: { source } };
  const faceJob = (status, fields) => job('face-job', status, { scenarioType, ...fields });

  test(`${capabilityId} uploads one source, recovers the original submission and reopens the adopted file in history`, async () => {
    const { runLabCapability } = await load('lab/lab-runtime.js');
    const { createStudioRunHistoryRecord, restoreStudioCapabilityRunResult } = await load('ai-studio-core/history.js');
    const { labFaceAnalysisParameters } = await load('lab/lab-only/face-analysis.js');
    const faceTrackSummary = { frameCount: 90, trackedCount: 84, durationMs: 3012 };
    const completed = {
      job: faceJob('completed', {
        artifacts: [{ artifactId: 'output-1', artifactRole: 'primary', mimeType, bytes: [], sizeBytes: 1234, sha256: 'f'.repeat(64) }],
        ...(mediaKind === 'video' ? { faceTrackSummary } : {}),
      }),
      asset: null, voiceReference: null,
    };
    const fake = fakeClient({
      adoptedMediaType: mimeType,
      submit: () => { throw new Error('response lost'); },
      get: async () => completed,
    });
    assert.deepEqual(labFaceAnalysisParameters.summarize(request.parameters),
      { source: media.name, mediaType: media.mimeType, sizeBytes: media.sizeBytes });
    assert.deepEqual(labFaceAnalysisParameters.project('cloud', request.parameters), {});
    const first = await runLabCapability(request, ready(fake.client));
    assert.equal(first.ok, false);
    assert.equal(first.jobId, undefined);
    assert.equal(fake.calls.upload[0].body, source);
    assert.equal(fake.calls.upload[0].mimeType, media.mimeType);
    assert.deepEqual(fake.calls.submit[0].spec, {
      type: scenarioType,
      inputs: [{ role: 'source', mediaKind, ref: { artifactId: 'upload-1', displayName: media.name } }],
    });
    const id = fake.calls.submit[0].options.clientSubmissionId;
    const lookups = [];
    fake.client.ai.scenarioJobs.lookupSubmission = async value => { lookups.push(value); return completed; };
    const recovery = { capabilityId, prompt: '', parameters: { recoverySubmissionId: id } };
    const result = await runLabCapability(recovery, ready(fake.client));
    assert.equal(result.ok, true, result.message);
    const artifact = result.output.firstArtifact;
    assert.equal(artifact.artifactRole, 'primary');
    assert.equal(artifact.mediaType, mimeType);
    assert.ok(artifact.relativePath.endsWith(extension));
    assert.equal(result.output.jobId, 'face-job');
    if (mediaKind === 'video') {
      assert.match(result.message, /3\.012 (?:秒|s\b)/u);
      assert.match(result.message, /84/u);
      assert.match(result.message, /90/u);
      assert.doesNotMatch(result.message, /3012|毫秒|\bms\b/u);
    } else {
      assert.match(result.message, /GLB/u);
    }
    const record = createStudioRunHistoryRecord({ result, prompt: '', runId: 'face-run', createdAt: '2026-12-01T00:00:00.000Z' });
    const restored = restoreStudioCapabilityRunResult(JSON.parse(JSON.stringify(record)), () => result.capabilityLabel);
    assert.deepEqual(restored.output, result.output);
    assert.equal(restored.message, result.message);
    const saved = await runLabCapability(recovery, ready(fake.client));
    assert.deepEqual(saved.output, result.output);
    assert.deepEqual(lookups, [id]);
    assert.equal(fake.calls.upload.length, 1);
    assert.equal(fake.calls.submit.length, 1);
    assert.equal(fake.calls.adopt.length, 1);
    assert.equal(fake.calls.adopt[0].artifactId, 'output-1');
    assert.equal(fake.calls.adopt[0].overwrite, false);
  });

  test(`${capabilityId} preserves the face selection failure and directs the user to choose a single face`, async () => {
    const { runLabCapability } = await load('lab/lab-runtime.js');
    const { studioNonSuccessReasonUserMessage, studioNonSuccessReasonUserAction } = await load('ai-studio-core/non-success-presentation.js');
    const { t } = await load('shell/i18n/index.js');
    const [reasonCode, message] = mediaKind === 'video'
      ? ['AI_FACE_TARGET_MISSING', 'faceMissing'] : ['AI_FACE_TARGET_AMBIGUOUS', 'faceAmbiguous'];
    const fake = fakeClient({
      submit: () => ({ job: faceJob('queued') }),
      get: async () => ({ job: faceJob('failed', { reasonCode }), asset: null, voiceReference: null }),
    });
    const result = await runLabCapability(request, ready(fake.client));
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'input-invalid');
    assert.equal(result.diagnostics.reasonCode, reasonCode);
    assert.equal(result.jobId, 'face-job');
    assert.equal(studioNonSuccessReasonUserMessage(result.reason, t, capabilityId, result.diagnostics), t(`NonSuccess.message.${message}`));
    assert.equal(studioNonSuccessReasonUserAction(result.reason, t, capabilityId, result.diagnostics), t('NonSuccess.action.singleFace'));
    assert.deepEqual(fake.calls.adopt, []);
  });

  test(`${capabilityId} identifies invalid media at job completion and asks to replace it instead of retrying`, async () => {
    const { runLabCapability } = await load('lab/lab-runtime.js');
    const { studioNonSuccessReasonUserAction } = await load('ai-studio-core/non-success-presentation.js');
    const { t } = await load('shell/i18n/index.js');
    const fake = fakeClient({
      submit: () => ({ job: faceJob('queued') }),
      get: async () => ({ job: faceJob('failed', { reasonCode: 'ai-input-invalid' }), asset: null, voiceReference: null }),
    });
    const result = await runLabCapability(request, ready(fake.client));
    assert.equal(result.reason, 'input-invalid');
    assert.equal(result.jobId, 'face-job');
    assert.equal(result.diagnostics.reasonCode, 'AI_INPUT_INVALID');
    assert.equal(result.diagnostics.retryable, false);
    const action = studioNonSuccessReasonUserAction(result.reason, t, capabilityId, result.diagnostics);
    assert.match(action, mediaKind === 'video' ? /H\.264.*MP4/u : /PNG.*JPEG/u);
    assert.deepEqual(fake.calls.adopt, []);
  });

  test(`${capabilityId} rejects a missing or incorrect source before upload and cancels a running job by ID`, async () => {
    const { runLabCapability } = await load('lab/lab-runtime.js');
    const controller = new AbortController();
    const fake = fakeClient({
      submit: () => ({ job: faceJob('queued') }),
      get: async () => ({ job: faceJob('running'), asset: null, voiceReference: null }),
      cancel: async () => ({ job: faceJob('canceled') }),
      subscribe: async () => ({
        async *[Symbol.asyncIterator]() {
          controller.abort();
          yield { eventType: 'canceled', sequence: '1', traceId: 't', timestamp: null, job: faceJob('canceled') };
        },
        async cancel() {},
      }),
    });
    for (const invalid of [undefined, new File([], media.name, { type: media.mimeType }),
      new File([media.bytes], 'wrong', { type: mediaKind === 'video' ? 'image/png' : 'video/mp4' })]) {
      const result = await runLabCapability({ ...request, parameters: { source: invalid } }, ready(fake.client));
      assert.equal(result.reason, 'input-invalid');
    }
    assert.equal(fake.calls.upload.length, 0);
    const canceled = await runLabCapability({ ...request, signal: controller.signal }, ready(fake.client));
    assert.equal(canceled.reason, 'runtime-canceled');
    assert.equal(canceled.jobId, 'face-job');
    assert.deepEqual(fake.calls.cancel.map(call => call.jobId), ['face-job']);
    assert.deepEqual(fake.calls.adopt, []);
  });
}

test('image.normal_map uploads a static image, preserves optional convention/strength, adopts the PNG, and rejects invalid inputs/outputs', async () => {
  const { runLabCapability } = await load('lab/lab-runtime.js');
  const { labNormalMapParameters } = await load('lab/lab-only/image-analysis.js');
  const { studioNonSuccessReasonUserMessage } = await load('ai-studio-core/non-success-presentation.js');
  const { t } = await load('shell/i18n/index.js');

  // Default options omit convention and strength so Runtime applies OpenGL + strength 1.
  const { isStudioJobRecoveryCapability } = await load('ai-studio-core/job-recovery.js');
  assert.equal(isStudioJobRecoveryCapability('vision.hand_landmarks'), true);
  assert.equal(isStudioJobRecoveryCapability('image.normal_map'), true);
  const defaultFake = fakeClient({
    adoptedMediaType: 'image/png',
    submit: () => ({ job: job('normal-job-default', 'queued', { scenarioType: 'image-normal-map' }) }),
    get: async () => ({
      job: job('normal-job-default', 'completed', {
        scenarioType: 'image-normal-map',
        artifacts: [{
          artifactId: 'out-normal-1', mimeType: 'image/png', bytes: [], sizeBytes: 1234, sha256: 'f'.repeat(64),
          durationMs: 0, width: 256, height: 192, sampleRateHz: 0, channels: 0,
        }],
      }),
      asset: null,
      voiceReference: null,
    }),
  });
  const defaultResult = await runLabCapability({
    capabilityId: 'image.normal_map',
    prompt: '',
    parameters: { image: png },
  }, ready(defaultFake.client));
  assert.equal(defaultResult.ok, true, defaultResult.message);
  assert.equal(defaultFake.calls.upload.length, 1);
  assert.deepEqual(defaultFake.calls.submit[0].spec, { type: 'image-normal-map', imageArtifactId: 'upload-1' });
  assert.equal(defaultFake.calls.adopt[0].artifactId, 'out-normal-1');
  assert.equal(defaultResult.output.firstArtifact.mediaType, 'image/png');
  assert.equal(defaultResult.message, t('CapabilityTests.normalMap.completed', { width: 256, height: 192 }));

  // Explicit DirectX convention and custom strength are forwarded cleanly.
  const customFake = fakeClient({
    adoptedMediaType: 'image/png',
    submit: () => ({ job: job('normal-job-dx', 'queued', { scenarioType: 'image-normal-map' }) }),
    get: async () => ({
      job: job('normal-job-dx', 'completed', {
        scenarioType: 'image-normal-map',
        artifacts: [{
          artifactId: 'out-normal-2', mimeType: 'image/png', bytes: [], sizeBytes: 1234, sha256: 'f'.repeat(64),
          durationMs: 0, width: 512, height: 512, sampleRateHz: 0, channels: 0,
        }],
      }),
      asset: null,
      voiceReference: null,
    }),
  });
  const customResult = await runLabCapability({
    capabilityId: 'image.normal_map',
    prompt: '',
    parameters: { image: jpeg, convention: 'directx', strength: 0.75 },
  }, ready(customFake.client));
  assert.equal(customResult.ok, true, customResult.message);
  assert.deepEqual(customFake.calls.submit[0].spec, {
    type: 'image-normal-map',
    imageArtifactId: 'upload-1',
    convention: 'directx',
    strength: 0.75,
  });

  // Out-of-range strength and invalid convention reject before upload.
  for (const [params, expectedKey] of [
    [{ image: png, strength: 0 }, 'CapabilityTests.normalMap.invalidStrength'],
    [{ image: png, strength: 0.05 }, 'CapabilityTests.normalMap.invalidStrength'],
    [{ image: png, strength: 2.5 }, 'CapabilityTests.normalMap.invalidStrength'],
    [{ image: png, strength: Number.NaN }, 'CapabilityTests.normalMap.invalidStrength'],
    [{ image: png, convention: 'vulkan' }, 'CapabilityTests.normalMap.invalidInput'],
    [{ image: mp4 }, 'CapabilityTests.imageAnalysis.invalidImage'],
  ]) {
    if (params.image === png) {
      assert.equal(labNormalMapParameters.requiredInputIssue(params), expectedKey);
    }
    const invalidFake = fakeClient();
    const rejected = await runLabCapability({
      capabilityId: 'image.normal_map',
      prompt: '',
      parameters: params,
    }, ready(invalidFake.client));
    assert.equal(rejected.ok, false);
    assert.equal(rejected.reason, 'input-invalid');
    assert.equal(
      studioNonSuccessReasonUserMessage(rejected.reason, t, rejected.capabilityId, rejected.diagnostics, rejected.message),
      t(expectedKey),
    );
    assert.equal(invalidFake.calls.upload.length, 0);
    assert.equal(invalidFake.calls.submit.length, 0);
  }

  // Non-PNG or zero-dimension output is rejected without adopting.
  const badOutputFake = fakeClient({
    submit: () => ({ job: job('normal-job-bad', 'queued', { scenarioType: 'image-normal-map' }) }),
    get: async () => ({
      job: job('normal-job-bad', 'completed', {
        scenarioType: 'image-normal-map',
        artifacts: [{
          artifactId: 'out-bad', mimeType: 'image/png', bytes: [], sizeBytes: 100, sha256: 'c'.repeat(64),
          durationMs: 0, width: 0, height: 256, sampleRateHz: 0, channels: 0,
        }],
      }),
      asset: null,
      voiceReference: null,
    }),
  });
  const badOutput = await runLabCapability({
    capabilityId: 'image.normal_map',
    prompt: '',
    parameters: { image: png },
  }, ready(badOutputFake.client));
  assert.equal(badOutput.ok, false);
  assert.equal(badOutput.reason, 'runtime-call-failed');
  assert.equal(badOutput.jobId, 'normal-job-bad');
  assert.equal(badOutputFake.calls.adopt.length, 0);
});

for (const [capabilityId,type] of [['video.portrait.animate','video-portrait-animate'],['video.transform','video-transform']]) {
  test(capabilityId+' routes uploaded inputs and saves the completed video',async()=>{
    const {runLabCapability}=await load('lab/lab-runtime.js');
    const fake=fakeClient({adoptedMediaType:'video/mp4',submit:()=>({job:job('visual-job','queued',{scenarioType:type})}),
      get:async()=>({job:job('visual-job','completed',{scenarioType:type,artifacts:[{artifactId:'visual-output',mimeType:'video/mp4',bytes:[],sizeBytes:1234,sha256:'f'.repeat(64),durationMs:3000,width:720,height:720,sampleRateHz:0,channels:0}]}),asset:null,voiceReference:null})});
    const fileFrom = (media) => new File([media.bytes], media.name, { type: media.mimeType });
    const parameters = type === 'video-transform'
      ? { source: fileFrom(mp4), reference: fileFrom(png), operation: 'virtual_tryon' }
      : { source: fileFrom(png), operation: 'style_transfer', cue: 'Smile', cueStart: 0, cueEnd: 1 };
    const result=await runLabCapability({capabilityId,prompt:'Welcome',parameters},ready(fake.client));
    assert.equal(result.ok,true,result.message);
    const submitted=fake.calls.submit[0].spec;
    assert.equal(submitted.type,type);
    assert.deepEqual(submitted.inputs.map(i=>i.role),type==='video-transform'?['source','reference']:['source']);
    if(type==='video-transform')assert.equal(submitted.transformKind,'virtual_tryon');
    else assert.deepEqual(submitted.timeline,[{startMs:0,endMs:1000,instruction:'Smile'}]);
    assert.equal(fake.calls.adopt[0].artifactId,'visual-output');
  });
}
test('timed effects keep overlapping intervals and reject a cue outside the selected duration',async()=>{
  const {parseSoundEffectEvents}=await load('lab/lab-only/sound-effect-timeline.js');
  assert.deepEqual(parseSoundEffectEvents('0,2,rain\n1,3,footsteps',3),[{startSeconds:0,endSeconds:2,prompt:'rain'},{startSeconds:1,endSeconds:3,prompt:'footsteps'}]);
  assert.deepEqual(parseSoundEffectEvents('2,4,late bell',3),[null]);
});

test('sound effects save the audio returned by the completed Job', async () => {
  const { runLabCapability } = await load('lab/lab-runtime.js');
  const type = 'sound-effect-generate';
  const fake = fakeClient({
    adoptedMediaType: 'audio/mpeg',
    submit: () => ({ job: job('sound-job', 'queued', { scenarioType: type }) }),
    get: async () => ({ job: job('sound-job', 'completed', { scenarioType: type, artifacts: [{
      artifactId: 'out-sound', mimeType: 'audio/mpeg', bytes: [], sizeBytes: 1234, sha256: 'f'.repeat(64),
      durationMs: 100, width: 0, height: 0, sampleRateHz: 44100, channels: 1,
    }] }) }),
  });
  const result = await runLabCapability({ capabilityId: 'audio.sound_effect.generate', prompt: 'Wind in trees' }, ready(fake.client));
  assert.equal(result.ok, true, result.message);
  assert.deepEqual(fake.calls.submit[0].spec, { type, prompt: 'Wind in trees' });
  assert.equal(fake.calls.adopt[0].artifactId, 'out-sound');
  assert.equal(result.output.firstArtifact.mediaType, 'audio/mpeg');
});

test('passage ranking preserves the submitted positions and returned score order', async () => {
  const { runLabCapability } = await load('lab/lab-runtime.js');
  const type = 'text-rerank';
  const results = [{ index: 1, relevanceScore: 0.9 }, { index: 0, relevanceScore: 0.1 }];
  const fake = fakeClient({ execute: () => ({ output: { type, results } }) });
  const result = await runLabCapability({ capabilityId: 'text.rerank', prompt: 'trees\nbridge\nforest' }, ready(fake.client));
  assert.equal(result.ok, true, result.message);
  assert.deepEqual(fake.calls.execute, [{ type, query: 'trees', documents: ['bridge', 'forest'] }]);
  assert.deepEqual(JSON.parse(result.output.text), [{ ...results[0], text: 'forest' }, { ...results[1], text: 'bridge' }]);
});

for (const [capabilityId, type, source, mimeType] of [
  ['image.upscale', 'image-upscale', png, 'image/png'],
  ['video.upscale', 'video-upscale', mp4, 'video/mp4'],
]) {
  test(capabilityId + ' uploads one owned source, submits a typed Job and adopts its output', async () => {
    const { runLabCapability } = await load('lab/lab-runtime.js');
    const fake = fakeClient({
      adoptedMediaType: mimeType,
      submit: () => ({ job: job('job-upscale', 'queued', { scenarioType: type }) }),
      get: async () => ({ job: job('job-upscale', 'completed', { scenarioType: type, artifacts: [{ artifactId: 'out-1', mimeType, bytes: [], sizeBytes: 1234, sha256: 'f'.repeat(64), durationMs: 0, width: 64, height: 64, sampleRateHz: 0, channels: 0 }] }), asset: null, voiceReference: null }),
    });
    const file = new File([source.bytes], source.name, { type: mimeType });
    const result = await runLabCapability({ capabilityId, prompt: '', parameters: { source: file, scale: 2 } }, ready(fake.client));
    assert.equal(result.ok, true, result.message);
    assert.equal(fake.calls.upload.length, 1);
    assert.equal(fake.calls.upload[0].body, file);
    assert.deepEqual(fake.calls.submit[0].spec, { type, inputs: [{ role: 'source', mediaKind: type === 'video-upscale' ? 'video' : 'image', ref: { artifactId: 'upload-1' } }], scale: 2 });
    assert.equal(fake.calls.adopt[0].artifactId, 'out-1');
    assert.equal(result.output.artifacts[0].mediaType, mimeType);
    const invalid = fakeClient();
    const rejected = await runLabCapability({ capabilityId, prompt: '', parameters: { source: file, scale: 3 } }, ready(invalid.client));
    assert.equal(rejected.ok, false);
    assert.equal(invalid.calls.submit.length, 0);
    const controller = new AbortController();
    const canceling = fakeClient();
    canceling.client.ai.artifacts.uploadStream = async ({ signal }) => {
      assert.equal(signal, controller.signal);
      controller.abort();
      signal.throwIfAborted();
    };
    const canceled = await runLabCapability({ capabilityId, prompt: '', parameters: { source: file, scale: 2 }, signal: controller.signal }, ready(canceling.client));
    assert.equal(canceled.ok, false);
    assert.equal(canceled.reason, 'operation-aborted');
    assert.equal(canceling.calls.submit.length, 0);
  });
}

test('image.face_swap uploads both roles, adopts the single PNG and records per-role input facts', async () => {
  const { runLabCapability } = await load('lab/lab-runtime.js');
  const fake = fakeClient({
    submit: () => ({ job: job('job-face', 'queued', { scenarioType: 'image-face-swap' }) }),
    get: async () => ({ job: job('job-face', 'completed', { scenarioType: 'image-face-swap', artifacts: [{ artifactId: 'out-1', mimeType: 'image/png', bytes: [], sizeBytes: 1234, sha256: 'f'.repeat(64), durationMs: 0, width: 1, height: 1, sampleRateHz: 0, channels: 0 }] }), asset: null, voiceReference: null }),
  });
  const result = await runLabCapability({ capabilityId: 'image.face_swap', prompt: '', parameters: { reference: png, target: jpeg } }, ready(fake.client));
  assert.equal(result.ok, true, result.message);
  assert.deepEqual(fake.calls.upload.map((call) => call.mimeType), ['image/png', 'image/jpeg']);
  assert.deepEqual(fake.calls.submit[0].spec, { type: 'image-face-swap', referenceImageArtifactId: 'upload-1', targetImageArtifactId: 'upload-2' });
  assert.equal(fake.calls.adopt[0].artifactId, 'out-1');
  assert.equal(result.output.artifacts[0].mediaType, 'image/png');
  assert.deepEqual(result.output.faceSwap.inputs, [
    { role: 'reference-image', name: 'ref.png', mediaType: 'image/png', sizeBytes: 4, sha256: sha256(png.bytes) },
    { role: 'target-image', name: 'target.jpg', mediaType: 'image/jpeg', sizeBytes: 3, sha256: sha256(jpeg.bytes) },
  ]);
  assert.equal(result.output.faceSwap.noFacePolicy, undefined);
});

test('image.face_swap keeps the owner face-selection reason and Job ID and publishes no media', async () => {
  const { runLabCapability } = await load('lab/lab-runtime.js');
  const fake = fakeClient({
    submit: () => ({ job: job('job-noface', 'queued', { scenarioType: 'image-face-swap' }) }),
    get: async () => ({ job: job('job-noface', 'failed', { scenarioType: 'image-face-swap', reasonCode: 'AI_FACE_TARGET_MISSING' }), asset: null, voiceReference: null }),
  });
  const result = await runLabCapability({ capabilityId: 'image.face_swap', prompt: '', parameters: { reference: png, target: jpeg } }, ready(fake.client));
  assert.equal(result.ok, false);
  assert.equal(result.jobId, 'job-noface');
  assert.equal(result.diagnostics.reasonCode, 'AI_FACE_TARGET_MISSING');
  assert.deepEqual(fake.calls.adopt, []);
  const invalid = await runLabCapability({ capabilityId: 'image.face_swap', prompt: '', parameters: { reference: png, target: { ...jpeg, mimeType: 'image/webp' } } }, ready(fakeClient().client));
  assert.equal(invalid.reason, 'input-invalid');
});

test('video.face_swap requires an explicit no-face policy and keeps the typed frame summary with the adopted MP4', async () => {
  const { runLabCapability } = await load('lab/lab-runtime.js');
  const noPolicy = await runLabCapability({ capabilityId: 'video.face_swap', prompt: '', parameters: { reference: png, target: mp4 } }, ready(fakeClient().client));
  assert.equal(noPolicy.reason, 'input-invalid');
  const summary = { totalFrames: 90, transformedFrames: 84, preservedFrames: 6, durationUs: 3_000_000, frameRate: 30, audioPreserved: true };
  const fake = fakeClient({
    adoptedMediaType: 'video/mp4',
    submit: () => ({ job: job('job-video', 'queued', { scenarioType: 'video-face-swap' }) }),
    get: async () => ({ job: job('job-video', 'completed', { scenarioType: 'video-face-swap', videoFaceSwapSummary: summary, artifacts: [{ artifactId: 'out-video', mimeType: 'video/mp4', bytes: [], sizeBytes: 1234, sha256: 'f'.repeat(64), durationMs: 3000, width: 1280, height: 720, sampleRateHz: 48000, channels: 2 }] }), asset: null, voiceReference: null }),
  });
  const result = await runLabCapability({ capabilityId: 'video.face_swap', prompt: '', parameters: { reference: png, target: mp4, noFacePolicy: 'preserve-frame' } }, ready(fake.client));
  assert.equal(result.ok, true, result.message);
  assert.deepEqual(fake.calls.submit[0].spec, { type: 'video-face-swap', referenceImageArtifactId: 'upload-1', targetVideoArtifactId: 'upload-2', noFacePolicy: 'preserve-frame' });
  assert.deepEqual(fake.calls.upload.map((call) => call.mimeType), ['image/png', 'video/mp4']);
  assert.deepEqual(result.output.faceSwap.video, summary);
  assert.equal(result.output.faceSwap.noFacePolicy, 'preserve-frame');
  assert.equal(result.output.faceSwap.inputs[1].role, 'target-video');

  const inconsistent = fakeClient({
    adoptedMediaType: 'video/mp4',
    submit: () => ({ job: job('job-video-bad', 'queued') }),
    get: async () => ({ job: job('job-video-bad', 'completed', { videoFaceSwapSummary: { ...summary, preservedFrames: 5 }, artifacts: [{ artifactId: 'out', mimeType: 'video/mp4', bytes: [], sizeBytes: 1, sha256: 'f'.repeat(64), durationMs: 0, width: 0, height: 0, sampleRateHz: 0, channels: 0 }] }), asset: null, voiceReference: null }),
  });
  const rejected = await runLabCapability({ capabilityId: 'video.face_swap', prompt: '', parameters: { reference: png, target: mp4, noFacePolicy: 'fail' } }, ready(inconsistent.client));
  assert.equal(rejected.ok, false);
  assert.equal(rejected.jobId, 'job-video-bad');
  assert.deepEqual(inconsistent.calls.adopt, []);
});

const continuity = { type: 'reasoning-continuity', carrier: { kind: 'opaque-v1', version: 1, payload: [7, 8, 9] } };

test('text.tools returns every ordered item and a ToolResult with the same call ID, then accepts the final text', async () => {
  const { runLabCapability } = await load('lab/lab-runtime.js');
  const fake = fakeClient({
    execute: (_spec, call) => call === 1
      ? { output: { type: 'text-generate', items: [continuity, { type: 'text', text: 'Converting.' }, { type: 'tool-call', toolCall: { id: 'call-7', name: 'lab_convert_centimeters', arguments: { centimeters: 30 } } }], finishReason: 'tool-calls' }, traceId: 'trace-1' }
      : { output: { type: 'text-generate', items: [{ type: 'text', text: '30 cm is 11.811 inches.' }], finishReason: 'stop' }, traceId: 'trace-2' },
  });
  const result = await runLabCapability({ capabilityId: 'text.tools', prompt: 'Convert 30 cm.', parameters: { scenario: 'tool-call' } }, ready(fake.client));
  assert.equal(result.ok, true, result.message);
  const [first, second] = fake.calls.execute;
  assert.deepEqual(first.tools.map((tool) => tool.name), ['lab_convert_centimeters']);
  assert.equal(first.toolChoice, 'auto');
  assert.deepEqual(second.messages[1], {
    role: 'assistant',
    text: '',
    turnItems: [
      { type: 'output', output: continuity },
      { type: 'output', output: { type: 'text', text: 'Converting.' } },
      { type: 'output', output: { type: 'tool-call', toolCall: { id: 'call-7', name: 'lab_convert_centimeters', arguments: { centimeters: 30 } } } },
      { type: 'tool-result', toolResult: { toolCallId: 'call-7', toolName: 'lab_convert_centimeters', result: { centimeters: 30, inches: 11.811 }, isError: false } },
    ],
  });
  assert.deepEqual(result.output.steps.map((step) => step.origin), ['model', 'app', 'model']);
  assert.deepEqual(result.output.steps[0].items[0], { type: 'reasoning-continuity', carrierKind: 'opaque-v1', version: 1, payloadBytes: 3 });
  assert.equal(result.output.text, '30 cm is 11.811 inches.');
});

test('text.tools streaming delivery assembles the same ordered items from the text-turn stream and replays them exactly', async () => {
  const { runLabCapability } = await load('lab/lab-runtime.js');
  const partials = [];
  const toolCall = { id: 'call-7', name: 'lab_convert_centimeters', arguments: { centimeters: 30 } };
  const fake = fakeClient({
    streamTurn: (_input, call) => call === 1
      ? [
          { type: 'reasoning-continuity', sequence: '1', traceId: 'trace-1', itemIndex: 0, carrier: continuity.carrier },
          { type: 'delta', sequence: '2', traceId: 'trace-1', itemIndex: 1, text: 'Convert' },
          { type: 'delta', sequence: '3', traceId: 'trace-1', itemIndex: 1, text: 'ing.' },
          { type: 'tool-call', sequence: '4', traceId: 'trace-1', itemIndex: 2, toolCall },
          { type: 'completed', sequence: '5', traceId: 'trace-1', finishReason: 'tool-calls' },
        ]
      : [
          { type: 'delta', sequence: '1', traceId: 'trace-2', itemIndex: 0, text: '30 cm is 11.811 inches.' },
          { type: 'completed', sequence: '2', traceId: 'trace-2', finishReason: 'stop' },
        ],
  });
  const result = await runLabCapability({ capabilityId: 'text.tools', prompt: 'Convert 30 cm.', parameters: { scenario: 'tool-call', delivery: 'stream' }, onPartial: text => partials.push(text) }, ready(fake.client));
  assert.equal(result.ok, true, result.message);
  assert.equal(fake.calls.execute.length, 0, 'the streaming delivery never falls back to execute');
  const [first, second] = fake.calls.streamTurn;
  assert.deepEqual(first.tools.map((tool) => tool.name), ['lab_convert_centimeters']);
  assert.equal(first.toolChoice, 'auto');
  assert.equal(first.type, undefined);
  assert.deepEqual(second.messages[1].turnItems, [
    { type: 'output', output: continuity },
    { type: 'output', output: { type: 'text', text: 'Converting.' } },
    { type: 'output', output: { type: 'tool-call', toolCall } },
    { type: 'tool-result', toolResult: { toolCallId: 'call-7', toolName: 'lab_convert_centimeters', result: { centimeters: 30, inches: 11.811 }, isError: false } },
  ]);
  assert.deepEqual(result.output.steps.map((step) => step.traceId), ['trace-1', undefined, 'trace-2']);
  assert.equal(result.output.text, '30 cm is 11.811 inches.');
  assert.equal(fake.calls.streamCancel, 2, 'each finished stream is released');
  assert.deepEqual(partials, ['Convert', 'Converting.', '30 cm is 11.811 inches.'], 'preview accumulates real text per model step without exposing opaque reasoning or tools');

  const { t } = await load('shell/i18n/index.js');
  for (const [events, expected] of [
    [[{ type: 'delta', sequence: '1', traceId: 't', itemIndex: 0, text: '{' }], t('CapabilityTests.textTools.streamIncomplete')],
    [[{ type: 'failed', sequence: '1', traceId: 't', reasonCode: 'AI_PROVIDER_UNAVAILABLE', actionHint: 'retry_later' }], 'AI_PROVIDER_UNAVAILABLE'],
  ]) {
    const broken = fakeClient({ streamTurn: () => events });
    const failed = await runLabCapability({ capabilityId: 'text.tools', prompt: 'x', parameters: { scenario: 'structured-output', delivery: 'stream' } }, ready(broken.client));
    assert.equal(failed.ok, false);
    assert.ok(JSON.stringify(failed).includes(expected), JSON.stringify(failed));
  }
});

test('text.tools fails explicitly for an undeclared tool or invalid arguments and never runs anything else', async () => {
  const { runLabCapability } = await load('lab/lab-runtime.js');
  for (const call of [
    { id: 'c1', name: 'run_shell', arguments: { command: 'rm -rf /' } },
    { id: 'c2', name: 'lab_convert_centimeters', arguments: { centimeters: '30' } },
    { id: 'c3', name: 'lab_convert_centimeters', arguments: { centimeters: 30, extra: true } },
  ]) {
    const fake = fakeClient({ execute: () => ({ output: { type: 'text-generate', items: [{ type: 'tool-call', toolCall: call }], finishReason: 'tool-calls' }, traceId: 't' }) });
    const result = await runLabCapability({ capabilityId: 'text.tools', prompt: 'x', parameters: { scenario: 'tool-call' } }, ready(fake.client));
    assert.equal(result.ok, false, call.name);
    assert.equal(fake.calls.execute.length, 1, 'no follow-up turn after a failed check');
  }
  const noCall = fakeClient({ execute: () => ({ output: { type: 'text-generate', items: [{ type: 'text', text: 'I will not call tools.' }], finishReason: 'stop' }, traceId: 't' }) });
  const refused = await runLabCapability({ capabilityId: 'text.tools', prompt: 'x', parameters: { scenario: 'tool-call' } }, ready(noCall.client));
  assert.equal(refused.ok, false);
  const { t } = await load('shell/i18n/index.js');
  assert.ok(refused.message.includes(t('CapabilityTests.textTools.toolNotCalled', { tool: 'lab_convert_centimeters' })), refused.message);
});

test('text.tools keeps content refusal and never executes a received tool from a failed stream', async () => {
  const { runLabCapability } = await load('lab/lab-runtime.js');
  const fake = fakeClient({ streamTurn: () => [
    { type: 'tool-call', sequence: '1', traceId: 'risk', itemIndex: 0, toolCall: { id: 'c1', name: 'lab_convert_centimeters', arguments: { centimeters: 30 } } },
    { type: 'delta', sequence: '2', traceId: 'risk', itemIndex: 1, text: 'partial' },
    { type: 'failed', sequence: '3', traceId: 'risk', reasonCode: 'ai-content-filter-blocked', actionHint: 'provide_redacted_content_or_change_context' },
  ] });
  const result = await runLabCapability({ capabilityId: 'text.tools', prompt: 'Convert 30 cm.', parameters: { scenario: 'tool-call', delivery: 'stream' } }, ready(fake.client));
  assert.equal(result.ok, false);
  assert.ok(JSON.stringify(result).includes('ai-content-filter-blocked'));
  assert.equal(fake.calls.streamTurn.length, 1, 'no tool result or follow-up model turn from a failed batch');
  assert.equal(fake.calls.execute.length, 0);
});

test('text.tools JSON object mode remains distinct from fixed Schema in sync and stream', async () => {
  const { runLabCapability } = await load('lab/lab-runtime.js');
  const text = '{"answer":43,"details":{"checked":true},"items":["a",2]}';
  for (const delivery of ['sync', 'stream']) {
    const fake = fakeClient(delivery === 'sync'
      ? { execute: () => ({ output: { type: 'text-generate', items: [{ type: 'text', text }], finishReason: 'stop' }, traceId: 'json' }) }
      : { streamTurn: () => [
          { type: 'delta', sequence: '1', traceId: 'json', itemIndex: 0, text: text.slice(0, 12) },
          { type: 'delta', sequence: '2', traceId: 'json', itemIndex: 0, text: text.slice(12) },
          { type: 'completed', sequence: '3', traceId: 'json', finishReason: 'stop' },
        ] });
    const result = await runLabCapability({ capabilityId: 'text.tools', prompt: 'Return JSON.', parameters: { scenario: 'json-object', delivery } }, ready(fake.client));
    assert.equal(result.ok, true, result.message);
    const request = (delivery === 'sync' ? fake.calls.execute : fake.calls.streamTurn)[0];
    assert.deepEqual(request.responseFormat, { type: 'json-object' });
    assert.equal(request.tools, undefined);
    assert.equal(result.output.scenario, 'json-object');
    assert.deepEqual(result.output.structured, JSON.parse(text));
  }
  for (const text of ['not json', '[]', 'null', '{"overflow":1e400}']) {
    const fake = fakeClient({ execute: () => ({ output: { type: 'text-generate', items: [{ type: 'text', text }], finishReason: 'stop' }, traceId: 'json-invalid' }) });
    const result = await runLabCapability({ capabilityId: 'text.tools', prompt: 'Return JSON.', parameters: { scenario: 'json-object' } }, ready(fake.client));
    assert.equal(result.ok, false, text);
  }
});

test('text.tools structured output declares the fixed schema and the App parses and checks the final text', async () => {
  const { runLabCapability } = await load('lab/lab-runtime.js');
  const { t } = await load('shell/i18n/index.js');
  const valid = fakeClient({ execute: () => ({ output: { type: 'text-generate', items: [{ type: 'text', text: '{"title":"Lab tests","priority":"high","tags":["lab"]}' }], finishReason: 'stop' }, traceId: 't' }) });
  const passed = await runLabCapability({ capabilityId: 'text.tools', prompt: 'Release note.', parameters: { scenario: 'structured-output' } }, ready(valid.client));
  assert.equal(passed.ok, true, passed.message);
  assert.equal(valid.calls.execute[0].responseFormat.type, 'json-schema');
  assert.equal(valid.calls.execute[0].responseFormat.name, 'lab_release_note');
  assert.equal(valid.calls.execute[0].tools, undefined);
  assert.deepEqual(passed.output.structured, { title: 'Lab tests', priority: 'high', tags: ['lab'] });
  for (const text of ['not json', '{"title":"x","priority":"urgent","tags":[]}', '{"title":"x","priority":"low","tags":[],"extra":1}']) {
    const fake = fakeClient({ execute: () => ({ output: { type: 'text-generate', items: [{ type: 'text', text }], finishReason: 'stop' }, traceId: 't' }) });
    const failed = await runLabCapability({ capabilityId: 'text.tools', prompt: 'x', parameters: { scenario: 'structured-output' } }, ready(fake.client));
    assert.equal(failed.ok, false, text);
    assert.ok(failed.message.includes(t('CapabilityTests.textTools.structuredCheckFailed', { detail: '' }).trim()), failed.message);
  }
});

// Stop settles a tools/schema run wherever a model step can be pending: the
// synchronous call, the stream open, mid-stream and between tool round trips.
// A result that arrives after Stop never runs the App tool, starts another step
// or succeeds.
test('text.tools Stop settles as stopped wherever a model step is pending and never succeeds late', async () => {
  const { runLabCapability } = await load('lab/lab-runtime.js');
  const { t } = await load('shell/i18n/index.js');
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const settleUntil = async (condition) => {
    for (let turn = 0; turn < 100 && !condition(); turn += 1) await settle();
    assert.ok(condition(), 'the run reached its pending model step');
  };
  const expectStopped = (result, label) => {
    assert.equal(result.ok, false, label);
    assert.equal(result.reason, 'operation-aborted', label);
    assert.equal(result.message, t('CapabilityTests.textTools.stopped'), label);
  };
  const schemaAnswer = { output: { type: 'text-generate', items: [{ type: 'text', text: '{"title":"late","priority":"low","tags":[]}' }], finishReason: 'stop' }, traceId: 'late' };
  const toolAnswer = { output: { type: 'text-generate', items: [{ type: 'tool-call', toolCall: { id: 'call-1', name: 'lab_convert_centimeters', arguments: { centimeters: 30 } } }], finishReason: 'tool-calls' }, traceId: 'step-1' };
  const finalAnswer = { output: { type: 'text-generate', items: [{ type: 'text', text: '30 cm is 11.811 inches.' }], finishReason: 'stop' }, traceId: 'late' };

  // Synchronous step: the call carries the Stop signal. A conforming SDK
  // rejects on abort; a carrier that still resolves afterwards is discarded.
  for (const conforming of [true, false]) {
    let release;
    const fake = fakeClient({ execute: (_spec, _call, options) => new Promise((resolve, reject) => {
      release = () => resolve(schemaAnswer);
      if (conforming) options.signal.addEventListener('abort', () => reject(typedError('OPERATION_ABORTED')), { once: true });
    }) });
    const controller = new AbortController();
    const running = runLabCapability({ capabilityId: 'text.tools', prompt: 'x', parameters: { scenario: 'structured-output' }, signal: controller.signal }, ready(fake.client));
    await settleUntil(() => fake.calls.execute.length === 1);
    assert.equal(fake.calls.executeOptions[0]?.signal, controller.signal, 'the synchronous step carries the Stop signal');
    controller.abort('studio-user-canceled');
    release();
    expectStopped(await running, conforming ? 'sync step, conforming SDK' : 'sync step, late result');
  }

  // The stream is still opening at Stop: the run settles at once and the
  // stream that arrives later is released without being read.
  {
    const fake = fakeClient({});
    let open;
    let read = 0;
    let released = 0;
    fake.client.ai.text.streamTurn = () => new Promise((resolve) => { open = resolve; });
    const controller = new AbortController();
    const running = runLabCapability({ capabilityId: 'text.tools', prompt: 'x', parameters: { scenario: 'structured-output', delivery: 'stream' }, signal: controller.signal }, ready(fake.client));
    await settleUntil(() => open !== undefined);
    controller.abort('studio-user-canceled');
    expectStopped(await running, 'stream still opening');
    open({
      async *[Symbol.asyncIterator]() { read += 1; yield { type: 'completed', sequence: '1', traceId: 'late', finishReason: 'stop' }; },
      async cancel() { released += 1; },
    });
    await settleUntil(() => released === 1);
    assert.equal(read, 0, 'the late stream is never read');
  }

  // Stop mid-stream: the rest is not assembled into a result and the stream is
  // released once.
  {
    const fake = fakeClient({});
    const controller = new AbortController();
    const partials = [];
    let released = 0;
    fake.client.ai.text.streamTurn = async () => ({
      async *[Symbol.asyncIterator]() {
        yield { type: 'delta', sequence: '1', traceId: 't', itemIndex: 0, text: '{"title":"part' };
        controller.abort('studio-user-canceled');
        yield { type: 'delta', sequence: '2', traceId: 't', itemIndex: 0, text: 'ial","priority":"low","tags":[]}' };
        yield { type: 'completed', sequence: '3', traceId: 't', finishReason: 'stop' };
      },
      async cancel() { released += 1; },
    });
    const result = await runLabCapability({ capabilityId: 'text.tools', prompt: 'x', parameters: { scenario: 'structured-output', delivery: 'stream' }, signal: controller.signal, onPartial: text => partials.push(text) }, ready(fake.client));
    expectStopped(result, 'mid-stream');
    assert.equal(released, 1, 'the stopped stream is released once');
    assert.deepEqual(partials, ['{"title":"part'], 'cancellation suppresses late preview text as well as the final result');
  }

  // Tool round trips: a tool call that arrives after Stop is never executed and
  // no further step starts; Stop while the next step is pending discards it.
  for (const stopDuringStep of [1, 2]) {
    let release;
    const fake = fakeClient({ execute: (_spec, call) => call < stopDuringStep
      ? toolAnswer
      : new Promise((resolve) => { release = () => resolve(call === 1 ? toolAnswer : finalAnswer); }) });
    const controller = new AbortController();
    const running = runLabCapability({ capabilityId: 'text.tools', prompt: 'Convert 30 cm.', parameters: { scenario: 'tool-call' }, signal: controller.signal }, ready(fake.client));
    await settleUntil(() => fake.calls.execute.length === stopDuringStep);
    controller.abort('studio-user-canceled');
    release();
    expectStopped(await running, `tool round trip, Stop during step ${stopDuringStep}`);
    assert.equal(fake.calls.execute.length, stopDuringStep, 'no model step starts after Stop');
  }
});

// A Decisions form with a JSON state, a yes/no question and a choice whose
// second candidate has no description.
const decisionForm = () => ({
  stateFormat: 'json',
  state: '{ "query": "quiet headphones", "result": { "title": "Travel headphones tested" } }',
  questions: [
    { id: 'relevant', instructions: 'Does the result answer the query?', kind: 'boolean', candidates: [{ id: 'kept', description: '' }], trueCriterion: 'It answers the query.', falseCriterion: '  ' },
    { id: 'intent', instructions: 'What does the reader want?', kind: 'choice', candidates: [{ id: 'buy', description: 'Buy a pair' }, { id: 'learn', description: '' }, { id: 'compare', description: 'Compare models' }], trueCriterion: '', falseCriterion: '' },
  ],
  timeoutMs: 5000,
});
const decisionAnswers = [
  { questionId: 'relevant', kind: 'boolean', trueProbability: 0.875 },
  { questionId: 'intent', kind: 'choice', selectedCandidateId: 'learn', probabilities: [{ candidateId: 'buy', probability: 0.2 }, { candidateId: 'learn', probability: 0.5 }, { candidateId: 'compare', probability: 0.3 }] },
];
const decided = (answers = decisionAnswers) => ({ output: { type: 'text-decide', answers }, traceId: 'trace-decide' });
const typedError = (reasonCode, message = reasonCode) => Object.assign(new Error(message), { reasonCode, source: 'sdk' });

test('text.decide sends one typed spec built from the form and keeps every answer in submitted order', async () => {
  const { runLabCapability } = await load('lab/lab-runtime.js');
  const { t } = await load('shell/i18n/index.js');
  const fake = fakeClient({ execute: () => decided() });
  const controller = new AbortController();
  const result = await runLabCapability({ capabilityId: 'text.decide', prompt: '', parameters: decisionForm(), signal: controller.signal }, ready(fake.client));
  assert.equal(result.ok, true, result.message);
  assert.equal(fake.calls.execute.length, 1);
  // Blank criteria and descriptions are omitted; everything else is sent as written.
  assert.deepEqual(fake.calls.execute[0], {
    type: 'text-decide',
    state: { json: { query: 'quiet headphones', result: { title: 'Travel headphones tested' } } },
    questions: [
      { id: 'relevant', instructions: { text: 'Does the result answer the query?' }, kind: 'boolean', trueCriterion: { text: 'It answers the query.' } },
      { id: 'intent', instructions: { text: 'What does the reader want?' }, kind: 'choice', candidates: [{ id: 'buy', description: { text: 'Buy a pair' } }, { id: 'learn' }, { id: 'compare', description: { text: 'Compare models' } }] },
    ],
  });
  assert.equal(fake.calls.executeOptions[0].signal, controller.signal);
  assert.equal(fake.calls.executeOptions[0].timeoutMs, 5000);
  assert.deepEqual(result.output, { kind: 'text-decision', answers: decisionAnswers });
  assert.equal(result.trace.traceId, 'trace-decide');
  assert.equal(result.message, t('CapabilityTests.textDecide.completed', { count: 2 }));

  const textState = fakeClient({ execute: () => decided([decisionAnswers[0]]) });
  const text = await runLabCapability({ capabilityId: 'text.decide', prompt: '', parameters: { stateFormat: 'text', state: '  keep spacing ', questions: [decisionForm().questions[0]] } }, ready(textState.client));
  assert.equal(text.ok, true, text.message);
  assert.deepEqual(textState.calls.execute[0].state, { text: '  keep spacing ' });
  assert.deepEqual(textState.calls.executeOptions[0], {}, 'no timeout is sent unless one is set');
});

test('text.decide refuses an invalid form before any call and names the problem', async () => {
  const { runLabCapability } = await load('lab/lab-runtime.js');
  const { t } = await load('shell/i18n/index.js');
  const cases = [
    [{ ...decisionForm(), state: '[1, 2' }, 'stateJsonInvalid'],
    [{ ...decisionForm(), state: '"just a string"' }, 'stateJsonNotContainer'],
    [{ ...decisionForm(), questions: [] }, 'questionCount'],
    [{ ...decisionForm(), questions: [{ ...decisionForm().questions[1], candidates: [{ id: 'only', description: '' }] }] }, 'candidateCount'],
    [{ ...decisionForm(), questions: [decisionForm().questions[0], { ...decisionForm().questions[1], id: 'relevant' }] }, 'questionIdRepeated'],
    [{ ...decisionForm(), timeoutMs: 120001 }, 'timeout'],
  ];
  for (const [parameters, issue] of cases) {
    const fake = fakeClient({ execute: () => decided() });
    const result = await runLabCapability({ capabilityId: 'text.decide', prompt: '', parameters }, ready(fake.client));
    assert.equal(result.ok, false, issue);
    assert.equal(result.reason, 'input-invalid', issue);
    assert.ok(result.message.includes(t(`CapabilityTests.textDecide.issues.${issue}`, { detail: '' }).replace(/[:：]\s*$/u, '')), `${issue}: ${result.message}`);
    assert.equal(fake.calls.execute.length, 0, issue);
  }
});

test('text.decide Stop settles as a caller stop and a late result is never shown', async () => {
  const { runLabCapability } = await load('lab/lab-runtime.js');
  const { t } = await load('shell/i18n/index.js');
  // The SDK settles an aborted call right away with its typed canceled failure.
  const conforming = fakeClient({
    execute: (_spec, _call, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(typedError('OPERATION_ABORTED', 'Local-app scenario execution was canceled by its caller.')), { once: true });
    }),
  });
  const controller = new AbortController();
  const running = runLabCapability({ capabilityId: 'text.decide', prompt: '', parameters: decisionForm(), signal: controller.signal }, ready(conforming.client));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(conforming.calls.execute.length, 1);
  controller.abort('studio-user-canceled');
  const stopped = await running;
  assert.equal(stopped.ok, false);
  assert.equal(stopped.reason, 'operation-aborted');
  assert.equal(stopped.message, t('CapabilityTests.textDecide.stopped'));
  assert.equal(stopped.diagnostics.reasonCode, 'OPERATION_ABORTED');

  // A carrier that still resolves after Stop does not turn the run into a success.
  let release;
  const late = fakeClient({ execute: () => new Promise((resolve) => { release = () => resolve(decided()); }) });
  const lateController = new AbortController();
  const lateRun = runLabCapability({ capabilityId: 'text.decide', prompt: '', parameters: decisionForm(), signal: lateController.signal }, ready(late.client));
  await new Promise((resolve) => setImmediate(resolve));
  lateController.abort('studio-user-canceled');
  release();
  const lateResult = await lateRun;
  assert.equal(lateResult.ok, false);
  assert.equal(lateResult.reason, 'operation-aborted');

  // Stopped before the call: nothing reaches the SDK.
  const early = fakeClient({ execute: () => decided() });
  const aborted = new AbortController();
  aborted.abort('studio-user-canceled');
  const before = await runLabCapability({ capabilityId: 'text.decide', prompt: '', parameters: decisionForm(), signal: aborted.signal }, ready(early.client));
  assert.equal(before.reason, 'operation-aborted');
  assert.equal(early.calls.execute.length, 0);
});

test('text.decide failures keep typed non-success reasons and the input limit has its own copy', async () => {
  const { runLabCapability } = await load('lab/lab-runtime.js');
  const { studioNonSuccessReasonUserMessage, studioNonSuccessReasonUserAction } = await load('ai-studio-core/non-success-presentation.js');
  const { t } = await load('shell/i18n/index.js');
  const run = async (execute) => runLabCapability({ capabilityId: 'text.decide', prompt: '', parameters: decisionForm() }, ready(fakeClient({ execute }).client));
  const cases = [
    ['AI_INPUT_LIMIT_EXCEEDED', 'input-invalid'],
    ['AI_INPUT_INVALID', 'input-invalid'],
    ['SDK_LOCAL_APP_INPUT_INVALID', 'input-invalid'],
    ['OPERATION_TIMEOUT', 'runtime-timeout'],
    ['AI_PROVIDER_TIMEOUT', 'runtime-timeout'],
    ['AI_OUTPUT_INVALID', 'runtime-call-failed'],
    ['AI_ROUTE_UNSUPPORTED', 'runtime-call-failed'],
  ];
  for (const [reasonCode, reason] of cases) {
    const result = await run(() => { throw typedError(reasonCode); });
    assert.equal(result.ok, false, reasonCode);
    assert.equal(result.reason, reason, reasonCode);
    assert.equal(result.diagnostics.reasonCode, reasonCode);
  }
  // The carrier's default deadline (no timeoutMs) is a timeout, not a generic failure.
  const carrierDeadline = await run(() => { throw typedError('timeout'); });
  assert.equal(carrierDeadline.reason, 'runtime-timeout');
  const limit = await run(() => { throw typedError('AI_INPUT_LIMIT_EXCEEDED'); });
  assert.equal(studioNonSuccessReasonUserMessage(limit.reason, t, limit.capabilityId, limit.diagnostics), t('NonSuccess.message.inputLimitExceeded'));
  assert.equal(studioNonSuccessReasonUserAction(limit.reason, t, limit.capabilityId, limit.diagnostics), t('NonSuccess.action.inputLimitExceeded'));
  assert.notEqual(t('NonSuccess.message.inputLimitExceeded'), t('NonSuccess.message.inputInvalid'));

  // A direct call or text-turn stream reads as simply stopped; a Job whose
  // cancellation is unconfirmed keeps the pending-cancellation copy even
  // without a jobId.
  const { isStoppedDirectCall, studioNonSuccessReasonTitle } = await load('ai-studio-core/non-success-presentation.js');
  assert.equal(isStoppedDirectCall('operation-aborted', 'text.decide'), true);
  assert.equal(isStoppedDirectCall('operation-aborted', 'text.tools'), true);
  assert.equal(isStoppedDirectCall('operation-aborted', 'chat.stream'), true);
  assert.equal(isStoppedDirectCall('operation-aborted', 'video.generate'), false);
  assert.equal(studioNonSuccessReasonTitle('operation-aborted', t, 'text.decide'), t('NonSuccess.title.stoppedDirectCall'));
  assert.equal(studioNonSuccessReasonUserMessage('operation-aborted', t, 'video.generate'), t('NonSuccess.message.operationAborted'));
  assert.equal(studioNonSuccessReasonTitle('operation-aborted', t, 'video.generate'), t('NonSuccess.title.operationAborted'));

  // Answers that do not match the submitted questions are never shown.
  const [relevant, intent] = decisionAnswers;
  for (const answers of [
    [intent, relevant],
    [relevant],
    [relevant, { ...intent, probabilities: [intent.probabilities[1], intent.probabilities[0], intent.probabilities[2]] }],
    [relevant, { ...intent, selectedCandidateId: 'unknown' }],
  ]) {
    const mismatch = await run(() => decided(answers));
    assert.equal(mismatch.ok, false);
    assert.equal(mismatch.reason, 'runtime-call-failed');
    assert.equal(mismatch.message, t('CapabilityTests.textDecide.resultMismatch'));
  }
});

test('content filtering keeps its typed reason and requests revised content instead of an unchanged retry', async () => {
  const { runLabCapability } = await load('lab/lab-runtime.js');
  const { studioNonSuccessReasonUserMessage, studioNonSuccessReasonUserAction, studioNonSuccessNeedsTargetReselection } = await load('ai-studio-core/non-success-presentation.js');
  const { t } = await load('shell/i18n/index.js');
  for (const delivery of ['sync', 'stream']) {
    const fake = fakeClient({
      execute: () => { throw typedError('ai-content-filter-blocked'); },
      streamTurn: () => [{ type: 'failed', sequence: '1', traceId: 'risk-copy', reasonCode: 'ai-content-filter-blocked', actionHint: 'provide_redacted_content_or_change_context' }],
    });
    const result = await runLabCapability({ capabilityId: 'text.tools', prompt: 'synthetic test', parameters: { scenario: 'tool-call', delivery } }, ready(fake.client));
    assert.equal(result.ok, false);
    assert.equal(result.diagnostics.reasonCode, 'AI_CONTENT_FILTER_BLOCKED');
    assert.equal(studioNonSuccessReasonUserMessage(result.reason, t, result.capabilityId, result.diagnostics), t('NonSuccess.message.contentFilterBlocked'));
    assert.equal(studioNonSuccessReasonUserAction(result.reason, t, result.capabilityId, result.diagnostics), t('NonSuccess.action.contentFilterBlocked'));
    assert.notEqual(t('NonSuccess.action.contentFilterBlocked'), t('NonSuccess.action.runtimeCallFailed'));
    assert.equal(studioNonSuccessNeedsTargetReselection(result.diagnostics), false);
    assert.equal(fake.calls.execute.length + fake.calls.streamTurn.length, 1);
  }
});

test('a committed target Runtime can no longer run names its cause and leads back to AI configuration', async () => {
  const { runLabCapability } = await load('lab/lab-runtime.js');
  const { studioNonSuccessNeedsTargetReselection, studioNonSuccessReasonUserMessage, studioNonSuccessReasonUserAction } = await load('ai-studio-core/non-success-presentation.js');
  const { t } = await load('shell/i18n/index.js');
  const run = async (execute) => runLabCapability({ capabilityId: 'text.decide', prompt: '', parameters: decisionForm() }, ready(fakeClient({ execute }).client));
  // Protected carriers deliver kebab-case reasons; diagnostics keep the exact Runtime code.
  const cases = [
    ['ai-remote-model-catalog-stale', 'AI_REMOTE_MODEL_CATALOG_STALE', 'catalogStale'],
    ['capability-catalog-mismatch', 'CAPABILITY_CATALOG_MISMATCH', 'catalogMismatch'],
    ['ai-connector-disabled', 'AI_CONNECTOR_DISABLED', 'connectorDisabled'],
    ['ai-connector-credential-missing', 'AI_CONNECTOR_CREDENTIAL_MISSING', 'connectorCredentialMissing'],
    ['ai-connector-not-found', 'AI_CONNECTOR_NOT_FOUND', 'connectorNotFound'],
    ['ai-config-invalid', 'AI_CONFIG_INVALID', 'configInvalid'],
    ['ai-model-not-found', 'AI_MODEL_NOT_FOUND', 'modelNotFound'],
  ];
  for (const [carrierReason, reasonCode, key] of cases) {
    const result = await run(() => { throw typedError(carrierReason); });
    assert.equal(result.ok, false, carrierReason);
    assert.equal(result.reason, 'runtime-call-failed', carrierReason);
    assert.equal(result.diagnostics.reasonCode, reasonCode);
    assert.equal(studioNonSuccessNeedsTargetReselection(result.diagnostics), true, carrierReason);
    for (const [present, kind] of [[studioNonSuccessReasonUserMessage, 'message'], [studioNonSuccessReasonUserAction, 'action']]) {
      const copyKey = `NonSuccess.${kind}.${key}`;
      assert.notEqual(t(copyKey), copyKey, copyKey);
      assert.equal(present(result.reason, t, result.capabilityId, result.diagnostics), t(copyKey));
      assert.notEqual(t(copyKey), t(`NonSuccess.${kind}.runtimeCallFailed`));
    }
  }
  // An unclassified carrier failure is not presented as a stale selection.
  const unclassified = await run(() => { throw typedError('runtime-service-error-unclassified'); });
  assert.equal(unclassified.diagnostics.reasonCode, 'RUNTIME_SERVICE_ERROR_UNCLASSIFIED');
  assert.equal(studioNonSuccessNeedsTargetReselection(unclassified.diagnostics), false);
  assert.notEqual(studioNonSuccessReasonUserAction(unclassified.reason, t, unclassified.capabilityId, unclassified.diagnostics), t('NonSuccess.action.catalogStale'));
  assert.notEqual(t('NonSuccess.openAIConfig'), 'NonSuccess.openAIConfig');
});

test('a provider rate, usage or credit limit stays with the selected account instead of a blind retry', async () => {
  const { runLabCapability } = await load('lab/lab-runtime.js');
  const { studioNonSuccessNeedsTargetReselection, studioNonSuccessReasonUserMessage, studioNonSuccessReasonUserAction } = await load('ai-studio-core/non-success-presentation.js');
  const { t } = await load('shell/i18n/index.js');
  const run = async (execute) => runLabCapability({ capabilityId: 'text.decide', prompt: '', parameters: decisionForm() }, ready(fakeClient({ execute }).client));
  // Protected carriers deliver the kebab-case reason without the Runtime action hint.
  const limited = await run(() => { throw typedError('ai-provider-rate-limited'); });
  assert.equal(limited.reason, 'runtime-call-failed');
  assert.equal(limited.diagnostics.reasonCode, 'AI_PROVIDER_RATE_LIMITED');
  assert.equal(studioNonSuccessNeedsTargetReselection(limited.diagnostics), false);
  assert.equal(studioNonSuccessReasonUserMessage(limited.reason, t, limited.capabilityId, limited.diagnostics), t('NonSuccess.message.providerRateLimited'));
  const action = studioNonSuccessReasonUserAction(limited.reason, t, limited.capabilityId, limited.diagnostics);
  assert.match(action, /balance|余额/u);
  assert.doesNotMatch(action, /chatgpt/iu, 'a shared reason cannot identify a different provider account');
  assert.notEqual(action, t('NonSuccess.action.runtimeCallFailed'));
});

test('unsupported media settings offer parameter correction instead of a blind retry', async () => {
  const { studioNonSuccessReasonUserMessage, studioNonSuccessReasonUserAction } = await load('ai-studio-core/non-success-presentation.js');
  const { t } = await load('shell/i18n/index.js');
  const diagnostics = { reasonCode: 'AI_MEDIA_OPTION_UNSUPPORTED' };
  assert.equal(studioNonSuccessReasonUserMessage('runtime-call-failed', t, 'image.generate', diagnostics), t('NonSuccess.message.mediaOptionUnsupported'));
  assert.equal(studioNonSuccessReasonUserAction('runtime-call-failed', t, 'image.generate', diagnostics), t('NonSuccess.action.mediaOptionUnsupported'));
  assert.equal(studioNonSuccessReasonUserMessage('runtime-call-failed', t, 'vision.locate', diagnostics), t('VisionLocate.geometryUnsupported'));
  assert.equal(studioNonSuccessReasonUserAction('runtime-call-failed', t, 'vision.locate', diagnostics), t('VisionLocate.chooseSupportedGeometry'));
  assert.notEqual(t('NonSuccess.action.mediaOptionUnsupported'), t('NonSuccess.action.runtimeCallFailed'));
});

test('embedding retrieval purpose failures give task-specific bilingual guidance without selecting a purpose', async () => {
  const { runLabCapability } = await load('lab/lab-runtime.js');
  const { studioNonSuccessReasonUserMessage, studioNonSuccessReasonUserAction } = await load('ai-studio-core/non-success-presentation.js');
  const { i18n } = await load('shell/i18n/index.js');
  for (const purpose of [undefined, 'retrieval-query']) {
    const fake = fakeClient({ execute: () => { throw typedError('ai-media-option-unsupported'); } });
    const parameters = { inputs: ['retrieval text'], ...(purpose ? { purpose } : {}) };
    const result = await runLabCapability({ capabilityId: 'text.embed', prompt: '', parameters }, ready(fake.client));
    assert.equal(result.ok, false);
    assert.equal(result.diagnostics.reasonCode, 'AI_MEDIA_OPTION_UNSUPPORTED');
    assert.deepEqual(fake.calls.execute, [{ type: 'text-embed', ...parameters }]);
    for (const locale of ['en', 'zh']) {
      const translate = i18n.getFixedT(locale);
      const message = studioNonSuccessReasonUserMessage(result.reason, translate, result.capabilityId, result.diagnostics);
      const action = studioNonSuccessReasonUserAction(result.reason, translate, result.capabilityId, result.diagnostics);
      assert.equal(message, translate('NonSuccess.message.embeddingPurposeUnsupported'));
      assert.equal(action, translate('NonSuccess.action.embeddingPurposeUnsupported'));
      assert.notEqual(message, 'NonSuccess.message.embeddingPurposeUnsupported');
      assert.match(message, locale === 'en' ? /retrieval purpose/u : /检索用途/u);
      assert.ok(action.includes(translate('Studio.parameters.embeddingPurposeDocument')));
      assert.ok(action.includes(translate('Studio.parameters.embeddingPurposeQuery')));
      assert.doesNotMatch(message + action, /Nomic|reset|重置|media settings|媒体参数/iu);
      for (const capability of ['image.generate', 'video.generate', 'audio.synthesize']) {
        assert.equal(studioNonSuccessReasonUserMessage(result.reason, translate, capability, result.diagnostics), translate('NonSuccess.message.mediaOptionUnsupported'));
        assert.equal(studioNonSuccessReasonUserAction(result.reason, translate, capability, result.diagnostics), translate('NonSuccess.action.mediaOptionUnsupported'));
      }
      assert.equal(studioNonSuccessReasonUserMessage(result.reason, translate, 'text.embed', { reasonCode: 'AI_INPUT_LIMIT_EXCEEDED' }), translate('NonSuccess.message.inputLimitExceeded'));
    }
  }
});

test('embedding retrieval ranks complete same-space vectors and preserves the result in history', async () => {
  const { runLabCapability } = await load('lab/lab-runtime.js');
  const { createStudioRunHistoryRecord, restoreStudioCapabilityRunResult } = await load('ai-studio-core/history.js');
  const fake = fakeClient({ execute: (_spec, call) => ({
    output: { type: 'text-embed', spaceId: 'same-space', vectors: call === 1 ? [[0, 10], [4, 0], [-2, 0]] : [[3, 0]], usage: { totalTokens: call === 1 ? 7 : 3 } },
    traceId: `embedding-${call}`,
  }) });
  const result = await runLabCapability({ capabilityId: 'text.embed', prompt: '', parameters: { inputs: ['unrelated', 'relevant', 'opposite'], retrievalQuery: 'find relevant', dimensions: 2, purpose: 'retrieval-query' } }, ready(fake.client));
  assert.equal(result.ok, true);
  assert.deepEqual(fake.calls.execute, [
    { type: 'text-embed', inputs: ['unrelated', 'relevant', 'opposite'], dimensions: 2, purpose: 'retrieval-document' },
    { type: 'text-embed', inputs: ['find relevant'], dimensions: 2, purpose: 'retrieval-query' },
  ]);
  assert.deepEqual(result.output.retrieval.matches, [
    { inputIndex: 1, excerpt: 'relevant', score: 1 },
    { inputIndex: 0, excerpt: 'unrelated', score: 0 },
    { inputIndex: 2, excerpt: 'opposite', score: -1 },
  ]);
  assert.equal(result.output.totalTokens, 10);
  const record = createStudioRunHistoryRecord({ result, prompt: 'comparison', runId: 'retrieval-one', createdAt: '2026-11-06T00:00:00Z' });
  const restored = restoreStudioCapabilityRunResult(record, () => 'Embeddings');
  assert.deepEqual(restored.output.retrieval, result.output.retrieval);
});

test('embedding retrieval refuses incomparable spaces, incomplete batches and zero vectors', async () => {
  const { runLabCapability } = await load('lab/lab-runtime.js');
  for (const queryOutput of [
    { spaceId: 'other-space', vectors: [[1, 0]] },
    { spaceId: 'same-space', vectors: [[0, 0]] },
    { spaceId: 'same-space', vectors: [[1]] },
    { spaceId: 'same-space', vectors: [[1, 0], [1, 0]] },
  ]) {
    const fake = fakeClient({ execute: (_spec, call) => ({ output: { type: 'text-embed', ...(call === 1 ? { spaceId: 'same-space', vectors: [[1, 0]] } : queryOutput) } }) });
    const result = await runLabCapability({ capabilityId: 'text.embed', prompt: 'document', parameters: { retrievalQuery: 'query' } }, ready(fake.client));
    assert.equal(result.ok, false);
    assert.equal(fake.calls.execute.length, 2);
  }
});

test('embedding retrieval cancellation never starts the second model call', async () => {
  const { runLabCapability } = await load('lab/lab-runtime.js');
  const controller = new AbortController();
  const fake = fakeClient({ execute: (_spec, _call, options) => {
    assert.equal(options.signal, controller.signal);
    controller.abort();
    return { output: { type: 'text-embed', spaceId: 'same-space', vectors: [[1, 0]] } };
  } });
  const result = await runLabCapability({ capabilityId: 'text.embed', prompt: 'document', parameters: { retrievalQuery: 'query' }, signal: controller.signal }, ready(fake.client));
  assert.equal(result.ok, false);
  assert.equal(fake.calls.execute.length, 1);
});

test('music request requirements are checked from resource facts before creating a submission', async () => {
  const { runLabCapability } = await load('lab/lab-runtime.js');
  const { t } = await load('shell/i18n/index.js');
  const { studioNonSuccessReasonUserMessage } = await load('ai-studio-core/non-success-presentation.js');
  for (const [lyricsMode, lyrics, key] of [['required', '', 'Music.lyricsRequired'], ['unsupported', 'a verse', 'Music.lyricsUnsupported']]) {
    const fake = fakeClient();
    fake.client.aiConfig = {
      get: async () => ({
        effectiveSelections: [{
          capabilityContract: 'music.generate',
          state: 'ready',
          capabilityProfile: {
            wireDialect: 'audiocpp.cli',
            inputRoles: [],
            silentIgnoreFields: [],
            detail: {
              oneofKind: 'music',
              music: {
                lyricsMode,
                supportsSeed: false,
                supportsInstrumental: true,
                supportsGeneratedScore: false,
                scoreMode: 'unsupported',
                scoreFormats: [],
                scoreConditioning: [],
                transcriptionParts: [],
                transcriptionOutputFormats: [],
                supportsRange: false,
                supportedOutputFormats: ['wav'],
              },
            },
          },
          resource: { oneofKind: 'local', local: {} },
        }],
      }),
    };
    const result = await runLabCapability({ capabilityId: 'music.generate', prompt: 'acoustic song', parameters: { lyrics } }, ready(fake.client));
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'input-invalid');
    assert.equal(result.message, t(key));
    assert.equal(fake.calls.submit.length, 0);
    assert.equal(fake.calls.write.length, 0);
    assert.equal(studioNonSuccessReasonUserMessage(result.reason, t, 'music.generate', undefined, result.message), t(key));
  }
});

test('media specification rejection is an input outcome rather than a retry suggestion', async () => {
  const { projectStudioRuntimeError } = await load('ai-studio-core/runtime.js');
  const result = projectStudioRuntimeError({ capability: { id: 'music.generate' }, host: { nonSuccess: (_capability, reason) => ({ reason }) } }, typedError('ai-media-spec-invalid'));
  assert.equal(result.reason, 'input-invalid');
});

test('missing local execution configuration leads to Home setup without retrying or changing the App target', async () => {
  const { runLabCapability } = await load('lab/lab-runtime.js');
  const { studioNonSuccessReasonUserMessage, studioNonSuccessReasonUserAction, studioNonSuccessNeedsTargetReselection } = await load('ai-studio-core/non-success-presentation.js');
  const { t } = await load('shell/i18n/index.js');
  const fake = fakeClient({ execute: () => { throw typedError('ai-local-configuration-not-configured'); } });
  const result = await runLabCapability({ capabilityId: 'text.decide', prompt: '', parameters: decisionForm() }, ready(fake.client));
  assert.equal(result.ok, false);
  assert.equal(result.diagnostics.reasonCode, 'AI_LOCAL_CONFIGURATION_NOT_CONFIGURED');
  assert.equal(studioNonSuccessNeedsTargetReselection(result.diagnostics), false);
  assert.equal(studioNonSuccessReasonUserMessage(result.reason, t, result.capabilityId, result.diagnostics), t('NonSuccess.message.localConfigurationMissing'));
  const action = studioNonSuccessReasonUserAction(result.reason, t, result.capabilityId, result.diagnostics);
  assert.equal(action, t('NonSuccess.action.localConfigurationMissing'));
  assert.match(action, /Nimi Home/u);
  assert.notEqual(action, t('NonSuccess.action.runtimeCallFailed'));
  assert.equal(fake.calls.execute.length, 1);
});

test('local loading failures offer input and setup checks', async () => {
  const { studioNonSuccessReasonUserMessage, studioNonSuccessReasonUserAction } = await load('ai-studio-core/non-success-presentation.js');
  const { t } = await load('shell/i18n/index.js');
  const diagnostics = { reasonCode: 'AI_LOCAL_EXECUTION_LOAD_FAILED', source: 'runtime' };
  assert.equal(studioNonSuccessReasonUserMessage('runtime-call-failed', t, 'text.annotate', diagnostics), t('NonSuccess.message.localLoadFailed'));
  assert.equal(studioNonSuccessReasonUserAction('runtime-call-failed', t, 'text.annotate', diagnostics), t('NonSuccess.action.localLoadFailed'));
  assert.notEqual(t('NonSuccess.action.localLoadFailed'), t('NonSuccess.action.runtimeCallFailed'));
});

test('speech synthesis voice failures explain the prerequisite without naming a model', async () => {
  const { studioNonSuccessReasonUserMessage, studioNonSuccessReasonUserAction } = await load('ai-studio-core/non-success-presentation.js');
  const { projectStudioRunnerNonSuccess } = await load('ai-studio-core/runtime.js');
  const { t } = await load('shell/i18n/index.js');
  for (const [reasonCode, key] of [
    ['AI_VOICE_INPUT_INVALID', 'voiceInputRequired'],
    ['AI_VOICE_TARGET_MODEL_MISMATCH', 'voiceTargetMismatch'],
    ['AI_VOICE_ASSET_NOT_FOUND', 'voiceUnavailable'],
    ['AI_VOICE_ASSET_EXPIRED', 'voiceUnavailable'],
  ]) {
    const diagnostics = { reasonCode };
    const message = studioNonSuccessReasonUserMessage('input-invalid', t, 'audio.synthesize', diagnostics);
    const action = studioNonSuccessReasonUserAction('input-invalid', t, 'audio.synthesize', diagnostics);
    assert.equal(message, t(`NonSuccess.message.${key}`));
    assert.equal(action, t(`NonSuccess.action.${key}`));
    assert.notEqual(action, t('NonSuccess.action.runtimeCallFailed'));
    const projected = projectStudioRunnerNonSuccess({
      capability: { id: 'audio.synthesize' },
      host: { nonSuccess: (_capability, reason, _message, returnedDiagnostics) => ({ reason, diagnostics: returnedDiagnostics }) },
    }, { ok: false, reason: 'runtime-call-failed', message: 'voice prerequisite', error: { reasonCode } });
    assert.equal(projected.reason, 'input-invalid');
    assert.equal(projected.diagnostics.reasonCode, reasonCode);
  }
});

test('image-assisted text history keeps and verifies the saved source image', async () => {
  const { createStudioRunHistoryRecord, restoreStudioCapabilityRunResult, projectStudioManagedHistory } = await load('ai-studio-core/history.js');
  const sourceImage = {
    relativePath: 'studio/text-generate-inputs/one.jpg', mediaType: 'image/jpeg', sizeBytes: 4,
    sha256: `sha256:${'a'.repeat(64)}`, displayName: 'cats.jpg', previewSource: 'managed-asset',
  };
  const record = createStudioRunHistoryRecord({
    result: {
      ok: true, capabilityId: 'text.generate', capabilityLabel: 'Text Studio', message: 'Image described.',
      output: { kind: 'text', text: 'Two cats and two remotes.', finishReason: 'stop', streamed: false, sourceImage },
      trace: { traceId: 'trace-image-text' },
    },
    prompt: 'Describe the attached image.', runId: 'image-text-run',
    createdAt: '2026-09-29T08:00:00.000Z',
  });
  assert.deepEqual(record.result.sourceImage, sourceImage);
  const restored = restoreStudioCapabilityRunResult(record, () => 'Text Studio');
  assert.deepEqual(restored.output.sourceImage, sourceImage);
  const projected = await projectStudioManagedHistory({
    runHistory: { 'text.generate': [record] },
    statArtifact: async () => ({ sha256: sourceImage.sha256, sizeBytes: sourceImage.sizeBytes }),
  });
  assert.equal(projected.runHistory['text.generate'][0].status, 'ready');
  const missing = await projectStudioManagedHistory({
    runHistory: { 'text.generate': [record] },
    statArtifact: async () => { throw new Error('saved image missing'); },
  });
  assert.equal(missing.runHistory['text.generate'][0].status, 'unavailable');
});

test('missing media codec points to the Desktop component setup before retry', async () => {
  const {
    studioNonSuccessReasonUserMessage,
    studioNonSuccessReasonUserAction,
    studioNonSuccessNeedsTargetReselection,
  } = await load('ai-studio-core/non-success-presentation.js');
  const { t } = await load('shell/i18n/index.js');
  const diagnostics = { reasonCode: 'AI_MEDIA_CODEC_UNAVAILABLE' };
  assert.equal(studioNonSuccessReasonUserMessage('runtime-call-failed', t, 'audio.separate', diagnostics), t('NonSuccess.message.mediaCodecUnavailable'));
  assert.equal(studioNonSuccessReasonUserAction('runtime-call-failed', t, 'audio.separate', diagnostics), t('NonSuccess.action.mediaCodecUnavailable'));
  assert.equal(studioNonSuccessNeedsTargetReselection(diagnostics), false);
  assert.notEqual(t('NonSuccess.action.mediaCodecUnavailable'), t('NonSuccess.action.runtimeCallFailed'));
});

test('text.decide history records the exact spec, restores the form and the answers', async () => {
  const { createStudioRunHistoryRecord, restoreStudioCapabilityRunResult, getStudioRunMetricSummary, getStudioRunResultTags } = await load('ai-studio-core/history.js');
  const { labTextDecideParameters, encodeLabTextDecideRequest, decodeLabTextDecideRequest } = await load('lab/lab-only/text-decide.js');
  const form = decisionForm();
  const prompt = encodeLabTextDecideRequest(form);
  assert.equal(labTextDecideParameters.recordedInput.encode(form), prompt);
  assert.deepEqual(JSON.parse(prompt).questions.map((question) => question.id), ['relevant', 'intent']);
  const record = createStudioRunHistoryRecord({
    result: { ok: true, capabilityId: 'text.decide', capabilityLabel: 'Decisions', message: 'ok', output: { kind: 'text-decision', answers: decisionAnswers }, trace: { traceId: 'trace-decide' } },
    prompt, runId: 'run-decide', createdAt: '2026-09-24T00:00:00.000Z',
  });
  assert.equal(record.prompt, prompt);
  assert.equal(record.result.kind, 'text-decision');
  assert.equal(record.result.questionCount, 2);
  assert.equal(record.result.summary, 'relevant: true 0.88 / intent: learn 0.50');
  assert.equal(getStudioRunMetricSummary(record), '2 questions');
  assert.deepEqual(getStudioRunResultTags(record), ['Decision', '2 questions']);
  const restored = restoreStudioCapabilityRunResult(record, () => 'Decisions');
  assert.deepEqual(restored.output, { kind: 'text-decision', answers: decisionAnswers });
  assert.equal(restored.trace.traceId, 'trace-decide');
  assert.equal(restoreStudioCapabilityRunResult({ ...record, result: { ...record.result, answers: undefined } }, () => 'Decisions'), null);

  // The form comes back from the record; the call timeout is not part of it.
  const decoded = decodeLabTextDecideRequest(prompt);
  assert.equal(decoded.stateFormat, 'json');
  assert.deepEqual(JSON.parse(decoded.state), JSON.parse(form.state));
  assert.deepEqual(decoded.questions.map((question) => [question.id, question.kind, question.instructions]), [
    ['relevant', 'boolean', 'Does the result answer the query?'],
    ['intent', 'choice', 'What does the reader want?'],
  ]);
  assert.deepEqual(decoded.questions[0], { id: 'relevant', instructions: 'Does the result answer the query?', kind: 'boolean', candidates: [], trueCriterion: 'It answers the query.', falseCriterion: '' });
  assert.deepEqual(decoded.questions[1].candidates, [{ id: 'buy', description: 'Buy a pair' }, { id: 'learn', description: '' }, { id: 'compare', description: 'Compare models' }]);
  assert.equal('timeoutMs' in decoded, false);
  assert.equal(encodeLabTextDecideRequest({ ...form, ...decoded }), prompt, 're-encoding a restored form sends the same spec');
  // A truncated preview or a spec the form cannot represent is not restored.
  assert.equal(decodeLabTextDecideRequest(prompt.slice(0, 40)), null);
  const jsonInstructions = JSON.parse(prompt);
  jsonInstructions.questions[0].instructions = { json: { ask: 'relevance' } };
  assert.equal(decodeLabTextDecideRequest(JSON.stringify(jsonInstructions)), null);
});

test('media-only rubric decisions survive history restoration', async () => {
  const { buildLabTextDecideRequest, encodeLabTextDecideRequest, decodeLabTextDecideRequest } = await load('lab/lab-only/text-decide.js');
  const form = { stateFormat:'text',state:'', attachments:[{name:'shipment.pdf', artifactId:'file-7',mediaKind:'document'}],
    questions:[{id:'severity',instructions:'Rate severity',kind:'score',levels:['Low','High'],candidates:[],trueCriterion:'',falseCriterion:''}] };
  const built = buildLabTextDecideRequest(form);
  assert.equal(built.ok,true);
  assert.deepEqual(built.request.spec.inputs,[{role:'source',ref:{artifactId:'file-7',displayName:'shipment.pdf'},mediaKind:'document'}]);
  assert.deepEqual(decodeLabTextDecideRequest(encodeLabTextDecideRequest(form)),form);
});

test('text.decide runs on the Local or Cloud route saved in AIConfig and keeps its request on both', async () => {
  const { labTextDecideParameters } = await load('lab/lab-only/text-decide.js');
  const { isLabLocalRouteOnlyCapability } = await load('lab/lab-only/capability-test-descriptors.js');
  const form = decisionForm();
  assert.deepEqual(labTextDecideParameters.project('local', form), form);
  assert.deepEqual(labTextDecideParameters.project('cloud', form), form);
  for (const source of ['local', 'cloud']) {
    assert.ok(labTextDecideParameters.presentation(source).every((item) => item.state === 'enabled'), source);
  }
  assert.equal(isLabLocalRouteOnlyCapability('text.decide'), false);
  assert.equal(labTextDecideParameters.hasAlternativeInput(labTextDecideParameters.initial()), true, 'the loaded example is runnable');
  assert.equal(labTextDecideParameters.hasAlternativeInput({ ...form, state: '' }), false);
});

test('history keeps equal-dimension embeddings from different spaces apart after reopening', async () => {
  const { createStudioRunHistoryRecord, restoreStudioCapabilityRunResult, getStudioRunMetricSummary } = await load('ai-studio-core/history.js');
  const record = (spaceId, runId) => createStudioRunHistoryRecord({
    result: { ok: true, capabilityId: 'text.embed', capabilityLabel: 'Embeddings', message: 'ok', output: { kind: 'embedding', vectorCount: 1, dimensions: 768, spaceId, sample: [0.1] } },
    prompt: 'same', runId, createdAt: '2026-09-23T00:00:00.000Z',
  });
  const first = record('cloud:space-a', 'run-a');
  const second = record('local:space-b', 'run-b');
  assert.notEqual(first.result.summary, second.result.summary);
  assert.notEqual(getStudioRunMetricSummary(first), getStudioRunMetricSummary(second));
  const label = () => 'Embeddings';
  assert.equal(restoreStudioCapabilityRunResult(first, label).output.spaceId, 'cloud:space-a');
  assert.equal(restoreStudioCapabilityRunResult(second, label).output.spaceId, 'local:space-b');
});

function fakeVideoSessions({ results = [], openError, submitError } = {}) {
  const calls = { open: [], submit: [], close: [] };
  const queue = [...results];
  let closed = false;
  return {
    calls,
    client: {
      async open(input) {
        calls.open.push(input);
        if (openError) throw openError;
        return { videoSessionId: 'vs-1', generation: '1', format: input.format, maximumInFlightSubmissions: 2 };
      },
      async submitFrame(input) {
        calls.submit.push(input);
        if (submitError) throw submitError;
        return { accepted: true, sequence: input.sequence };
      },
      async read() {
        if (closed) throw Object.assign(new Error('closed'), { reasonCode: 'SDK_LOCAL_APP_OPERATION_UNAVAILABLE' });
        await new Promise((resolve) => setImmediate(resolve));
        return queue.shift() ?? null;
      },
      async close(input) { calls.close.push(input); closed = true; return { closed: true }; },
    },
  };
}

async function waitFor(condition, label) {
  for (let attempt = 0; attempt < 2000; attempt += 1) {
    if (condition()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.fail(`timed out waiting for ${label}`);
}

test('video Session opens with the App-owned reference, separates receipts from correlated results and closes', async () => {
  const { createLabVideoSessionController, labVideoSessionSummary, labRgbaToRgb8, labRgb8ToRgba, labContainRect, LAB_VIDEO_SESSION_FRAME_BYTES } = await load('lab/lab-only/video-face-swap-session.js');
  const frame = new Uint8Array(LAB_VIDEO_SESSION_FRAME_BYTES);
  const fake = fakeVideoSessions({ results: [
    { videoSessionId: 'vs-1', generation: '1', type: 'transformed', sequence: '1', timestampUs: '0', frame },
    { videoSessionId: 'vs-1', generation: '1', type: 'no-target-face', sequence: '2', timestampUs: '33333', reasonCode: 'AI_FACE_TARGET_MISSING' },
  ] });
  const states = [];
  const session = createLabVideoSessionController({ client: fake.client, now: () => new Date('2026-09-23T00:00:00.000Z'), onState: (state) => states.push(state) });
  await session.open('upload-ref');
  assert.deepEqual(fake.calls.open[0], { referenceImageArtifactId: 'upload-ref', format: { width: 1280, height: 720, pixelFormat: 'rgb8' } });
  await session.submit(frame);
  assert.equal(session.getState().frames[0].receipt, 'accepted');
  await session.submit(frame);
  await waitFor(() => session.getState().frames.every((entry) => entry.result), 'correlated Session results');
  const [first, second] = session.getState().frames;
  assert.deepEqual([first.sequence, first.timestampUs, first.result.type], ['1', '0', 'transformed']);
  assert.deepEqual([second.sequence, second.timestampUs, second.result.type], ['2', '33333', 'no-target-face']);
  await session.close();
  assert.equal(session.getState().phase, 'closed');
  assert.equal(fake.calls.close.length, 1);
  const { t } = await load('shell/i18n/index.js');
  await assert.rejects(() => session.submit(frame), { message: t('CapabilityTests.videoSession.notOpen') });
  const summary = labVideoSessionSummary(session.getState());
  assert.equal(summary.ending, 'closed');
  assert.equal(summary.observed.transformed, 1);
  assert.equal(summary.observed['no-target-face'], 1);
  assert.equal(summary.observed.accepted, 2);
  // Fixed-format conversion keeps pixel order and places images without stretching.
  const rgba = new Uint8ClampedArray(1280 * 720 * 4).fill(9);
  rgba[0] = 1; rgba[1] = 2; rgba[2] = 3;
  const rgb = labRgbaToRgb8(rgba);
  assert.deepEqual([...rgb.slice(0, 4)], [1, 2, 3, 9]);
  assert.equal(labRgb8ToRgba(rgb)[3], 255);
  assert.deepEqual(labContainRect(640, 640), { x: 280, y: 0, width: 720, height: 720 });
});

test('video Session reports owner termination and open failure without claiming a result', async () => {
  const { createLabVideoSessionController, labVideoSessionSummary } = await load('lab/lab-only/video-face-swap-session.js');
  const fake = fakeVideoSessions({ results: [{ videoSessionId: 'vs-1', generation: '1', type: 'session-terminal', reasonCode: 'AI_VIDEO_SESSION_OVERLOADED' }] });
  const session = createLabVideoSessionController({ client: fake.client, now: () => new Date(), onState: () => {} });
  await session.open('upload-ref');
  await waitFor(() => session.getState().phase === 'terminated', 'owner termination');
  assert.equal(session.getState().phase, 'terminated');
  assert.equal(labVideoSessionSummary(session.getState()).terminalReason, 'AI_VIDEO_SESSION_OVERLOADED');
  const failing = fakeVideoSessions({ openError: Object.assign(new Error('no loadout'), { reasonCode: 'AI_LOCAL_CONFIGURATION_NOT_CONFIGURED' }) });
  const refused = createLabVideoSessionController({ client: failing.client, now: () => new Date(), onState: () => {} });
  await assert.rejects(() => refused.open('upload-ref'), /no loadout/u);
  assert.equal(refused.getState().terminalReason, 'AI_LOCAL_CONFIGURATION_NOT_CONFIGURED');
});

// The event stream stays open until Close unless a test ends it on purpose.
for (const ending of ['interrupt', 'drain', 'close']) {
  test(`Lab completed playback ends by ${ending} without changing Runtime lifecycle or inventing an acknowledgement`, async () => {
    const { createLabRealtimeController, LAB_AI_REALTIME_INPUT_AUDIO } = await load('lab/lab-only/ai-realtime-session.js');
    const fake = fakeRealtime({ events: [
      { type: 'audio-frame', requestId: 'r1', outputTrackId: 'track-1', frameSequence: '1', frame: new Uint8Array(640), format: LAB_AI_REALTIME_INPUT_AUDIO },
      { type: 'output-track', requestId: 'r1', outputTrackId: 'track-1', lifecycle: 'completed', reasonCode: '' },
      { type: 'request-terminal', requestId: 'r1', finishReason: 'stop', usage: null, reasonCode: '' },
    ] });
    const drain = Promise.withResolvers();
    let stopped = 0;
    let updates = 0;
    const session = createLabRealtimeController({ client: fake.client, now: () => new Date(), createId: () => 'r1', onState: () => { updates++; },
      playback: { writeAudioFrame: async () => {}, finishOutputTrack: () => drain.promise,
        interruptOutputTrack: async () => { stopped++; drain.resolve(); }, close: async () => { drain.resolve(); } },
    });
    await session.open({ instruction: '', turnDetection: 'manual', audioOutputEnabled: true });
    await session.sendText('hello');
    await waitFor(() => session.getState().observed['request-terminal'] === 1, 'completed response');
    assert.equal(session.getState().tracks[0].playbackPending, true);
    assert.equal(session.getState().tracks[0].lifecycle, 'completed');
    if (ending === 'interrupt') await session.interrupt('track-1');
    else if (ending === 'drain') drain.resolve();
    else await session.close();
    await waitFor(() => session.getState().tracks[0].playbackPending === false, 'physical playback release');
    assert.equal(stopped, ending === 'interrupt' ? 1 : 0);
    assert.equal(session.getState().tracks[0].lifecycle, 'completed');
    assert.equal(fake.calls.interrupt.length, 0, 'a completed Runtime track receives no interruption request');
    assert.equal(session.getState().observed.interrupt ?? 0, 0, 'no Runtime interruption is claimed');
    await session.close();
    const closedUpdates = updates;
    drain.resolve();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(updates, closedUpdates, 'late drain callbacks cannot publish after close');
  });
}

test('Lab close fences a late audio write and does not replay following frames', async () => {
  const { createLabRealtimeController, LAB_AI_REALTIME_INPUT_AUDIO } = await load('lab/lab-only/ai-realtime-session.js');
  const fake = fakeRealtime({ events: ['1', '2'].map((frameSequence) => ({
    type: 'audio-frame', requestId: 'r1', outputTrackId: 'track', frameSequence, frame: new Uint8Array(640), format: LAB_AI_REALTIME_INPUT_AUDIO,
  })) });
  const writing = Promise.withResolvers();
  let writes = 0;
  let closes = 0;
  let updates = 0;
  const session = createLabRealtimeController({ client: fake.client, now: () => new Date(), createId: () => 'r1', onState: () => { updates++; },
    playback: { writeAudioFrame: async () => { writes++; await writing.promise; }, finishOutputTrack: async () => {},
      interruptOutputTrack: async () => {}, close: async () => { closes++; } },
  });
  await session.open({ instruction: '', turnDetection: 'manual', audioOutputEnabled: true });
  await waitFor(() => writes === 1, 'audio write waiting to resume');
  await session.close();
  assert.equal(session.getState().tracks[0].playbackPending, false);
  const closedUpdates = updates;
  writing.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(writes, 1);
  assert.equal(closes, 1);
  assert.equal(updates, closedUpdates, 'late audio continuation does not mutate a closed session');
});

test('Lab interruption does not dispatch to Runtime if generation completes during physical stop', async () => {
  const { createLabRealtimeController, LAB_AI_REALTIME_INPUT_AUDIO } = await load('lab/lab-only/ai-realtime-session.js');
  const fake = fakeRealtime({ events: [
    { type: 'audio-frame', requestId: 'r1', outputTrackId: 'track', frameSequence: '1', frame: new Uint8Array(640), format: LAB_AI_REALTIME_INPUT_AUDIO },
    { type: 'output-track', requestId: 'r1', outputTrackId: 'track', lifecycle: 'completed', reasonCode: '' },
  ] });
  const ownerCompletion = Promise.withResolvers();
  const stopping = Promise.withResolvers();
  const drain = Promise.withResolvers();
  const client = { ...fake.client, async subscribe() {
    const subscription = await fake.client.subscribe();
    return { async *[Symbol.asyncIterator]() {
      for await (const envelope of subscription) {
        if (envelope.event.type === 'output-track') await ownerCompletion.promise;
        yield envelope;
      }
    }, cancel: () => subscription.cancel() };
  } };
  const session = createLabRealtimeController({ client, now: () => new Date(), createId: () => 'r1', onState: () => {},
    playback: { writeAudioFrame: async () => {}, finishOutputTrack: () => drain.promise,
      interruptOutputTrack: () => stopping.promise, close: async () => { drain.resolve(); } },
  });
  await session.open({ instruction: '', turnDetection: 'manual', audioOutputEnabled: true });
  await waitFor(() => session.getState().tracks[0]?.playbackPending, 'audio pending');
  const interrupting = session.interrupt('track');
  ownerCompletion.resolve();
  await waitFor(() => session.getState().tracks[0].lifecycle === 'completed', 'owner completed during local stop');
  stopping.resolve();
  await interrupting;
  assert.equal(fake.calls.interrupt.length, 0);
  assert.equal(session.getState().tracks[0].playbackPending, false);
  assert.equal(session.getState().tracks[0].lifecycle, 'completed');
  await session.close();
});

test('Lab interruption fences following frames after an in-flight audio write resumes', async () => {
  const { createLabRealtimeController, LAB_AI_REALTIME_INPUT_AUDIO } = await load('lab/lab-only/ai-realtime-session.js');
  const fake = fakeRealtime({ events: ['1', '2'].map((frameSequence) => ({
    type: 'audio-frame', requestId: 'r1', outputTrackId: 'track', frameSequence, frame: new Uint8Array(640), format: LAB_AI_REALTIME_INPUT_AUDIO,
  })) });
  const writing = Promise.withResolvers();
  let writes = 0;
  const session = createLabRealtimeController({ client: fake.client, now: () => new Date(), createId: () => 'r1', onState: () => {},
    playback: { writeAudioFrame: async () => { writes++; await writing.promise; }, finishOutputTrack: async () => {},
      interruptOutputTrack: async () => {}, close: async () => {} },
  });
  await session.open({ instruction: '', turnDetection: 'manual', audioOutputEnabled: true });
  await waitFor(() => writes === 1, 'audio write awaiting resume');
  await session.interrupt('track');
  writing.resolve();
  await waitFor(() => session.getState().observed['audio-frame'] === 2, 'later provider frame observed');
  assert.equal(writes, 1, 'interrupted audio is not handed to the Host again');
  assert.equal(fake.calls.interrupt.length, 1, 'the active track is interrupted through its real owner');
  assert.equal(session.getState().tracks[0].playbackPending, false);
  assert.equal(session.getState().tracks[0].lifecycle, 'active', 'local playback does not fabricate the owner terminal');
  await session.close();
});

test('Lab Realtime keeps reading owner terminal events while completed playback drains', async () => {
  const { createLabRealtimeController } = await load('lab/lab-only/ai-realtime-session.js');
  const fake = fakeRealtime({ events: [
    { type: 'output-track', requestId: 'r1', outputTrackId: 'track-1', lifecycle: 'completed', reasonCode: '' },
    { type: 'request-terminal', requestId: 'r1', finishReason: 'stop', usage: null, reasonCode: '' },
  ] });
  let release;
  const drained = new Promise((resolve) => { release = resolve; });
  const session = createLabRealtimeController({
    client: fake.client, now: () => new Date(), createId: () => 'r1', onState: () => {},
    playback: { writeAudioFrame: async () => {}, finishOutputTrack: () => drained,
      interruptOutputTrack: async () => { release(); }, close: async () => { release(); } },
  });
  await session.open({ instruction: '', turnDetection: 'manual', audioOutputEnabled: true });
  await session.sendText('hello');
  await waitFor(() => session.getState().observed['request-terminal'] === 1, 'terminal despite queued playback');
  assert.equal(session.getState().responsePending, false);
  await session.close();
});

test('Lab Realtime Close waits for device release once before resolving', async () => {
  const { createLabRealtimeController } = await load('lab/lab-only/ai-realtime-session.js');
  const fake = fakeRealtime();
  let releaseDevice;
  const deviceReleased = new Promise((resolve) => { releaseDevice = resolve; });
  let closeCount = 0;
  const session = createLabRealtimeController({
    client: fake.client, now: () => new Date(), createId: (prefix) => prefix, onState: () => {},
    playback: { writeAudioFrame: async () => {}, finishOutputTrack: async () => {}, interruptOutputTrack: async () => {},
      close: async () => { closeCount += 1; await deviceReleased; } },
  });
  await session.open({ instruction: '', turnDetection: 'server-vad', audioOutputEnabled: true });
  let returned = false;
  const closing = session.close().then(() => { returned = true; });
  await waitFor(() => closeCount === 1, 'device closing');
  assert.equal(returned, false, 'owner Close must not resolve with a live playback device');
  releaseDevice();
  await closing;
  await session.close();
  assert.equal(closeCount, 1);
  assert.equal(session.getState().phase, 'closed');
});

function fakeRealtime({ events = [], openError, ackOk = true, endStream = false } = {}) {
  const calls = { open: [], append: [], control: [], interrupt: [], close: [] };
  let release;
  const released = new Promise((resolve) => { release = resolve; });
  const control = (lifecycle = 'ready', terminalReason = '') => ({ realtimeSessionId: 'rt-1', channelId: 'ch', subscriptionId: '', adapterKind: 'ai', lifecycle, generation: '1', sequence: '1', correlationId: 'c', backpressure: 'normal', bufferedItems: 0, bufferCapacity: 64, terminalReason, actionHint: '', occurredAt: null });
  const operation = () => ({ ack: { ok: ackOk, reasonCode: ackOk ? '' : 'AI_INPUT_INVALID', actionHint: '' }, control: control() });
  return {
    calls,
    client: {
      async open(input) {
        calls.open.push(input);
        if (openError) throw openError;
        return { realtimeSessionId: 'rt-1', generation: '1', channelId: 'ch', interactionMode: input.interactionMode ?? 'owner-controlled', negotiatedInputAudio: input.inputAudio, negotiatedOutputAudio: null, control: control() };
      },
      async appendInput(input) { calls.append.push(input); return operation(); },
      async submitOwnerControl(input) { calls.control.push(input); return operation(); },
      async subscribe() {
        return {
          async *[Symbol.asyncIterator]() {
            for (const event of events) { await new Promise((resolve) => setImmediate(resolve)); yield { control: control(), event }; }
            if (!endStream) await released;
          },
          async cancel() { release(); },
        };
      },
      async interruptOutput(input) { calls.interrupt.push(input); return operation(); },
      async close(input) { calls.close.push(input); release(); return { ack: { ok: true, reasonCode: '', actionHint: '' }, control: control('closed', 'cancelled'), closure:{localResourcesReleased:true,providerSessionClosed:false} }; },
    },
  };
}

test('direct AI Realtime opens without an Agent using the legal 16 kHz PCM format, sends text with an explicit response start and closes', async () => {
  const { createLabRealtimeController, labRealtimeSessionSummary } = await load('lab/lab-only/ai-realtime-session.js');
  const fake = fakeRealtime({ events: [
    { type: 'opened', inputAudio: { codec: 'pcm-s16le', sampleRateHz: 16000, channelCount: 1, frameDurationMs: 20, maximumFrameBytes: 640 }, outputAudio: null, turnDetection: 'manual' },
    { type: 'text-output', requestId: 'lab-text-1', outputTrackId: 'track-1', text: 'Hel', final: false },
    { type: 'text-output', requestId: 'lab-text-1', outputTrackId: 'track-1', text: 'lo!', final: false },
    { type: 'text-output', requestId: 'lab-text-1', outputTrackId: 'track-1', text: 'Hello!', final: true },
    { type: 'output-track', requestId: 'lab-text-1', outputTrackId: 'track-1', lifecycle: 'completed', reasonCode: '' },
    { type: 'request-terminal', requestId: 'lab-text-1', finishReason: 'stop', usage: null, reasonCode: '' },
  ] });
  let id = 0;
  const session = createLabRealtimeController({ client: fake.client, now: () => new Date('2026-09-23T00:00:00.000Z'), createId: (prefix) => `${prefix}-${++id}`, onState: () => {} });
  await session.open({ instruction: '  Be brief.  ', turnDetection: 'manual', audioOutputEnabled: false });
  assert.deepEqual(fake.calls.open[0], {
    inputAudio: { codec: 'pcm-s16le', sampleRateHz: 16000, channelCount: 1, frameDurationMs: 20, maximumFrameBytes: 640 },
    audioOutputEnabled: false,
    interactionMode: 'owner-controlled',
    turnDetection: 'manual',
    initialInstruction: 'Be brief.',
  });
  assert.equal('agentHandle' in fake.calls.open[0], false);
  const requestId = await session.sendText('Say hello');
  assert.deepEqual(fake.calls.append[0].input, { type: 'text', requestId, text: 'Say hello' });
  assert.deepEqual(fake.calls.control[0], { realtimeSessionId: 'rt-1', generation: '1', requestId, control: 'start-response' });
  await waitFor(() => session.getState().observed['request-terminal'] === 1, 'request terminal');
  assert.equal(session.getState().phase, 'open', 'a finished response does not end the Session');
  assert.equal(session.getState().tracks[0].text, 'Hello!', 'the complete final text replaces the deltas instead of repeating them');
  assert.equal(session.getState().tracks[0].lifecycle, 'completed');
  await session.close();
  const summary = labRealtimeSessionSummary(session.getState());
  assert.equal(summary.ending, 'closed');
  assert.equal(summary.terminalReason, 'cancelled');
  assert.equal(summary.observed['text-input'], 1);
  assert.equal(summary.observed['text-output'], 3);
});

test('direct AI Realtime blocks another response before the first output track arrives and releases the control after terminal or Close', async () => {
  const { createLabRealtimeController } = await load('lab/lab-only/ai-realtime-session.js');
  const { t } = await load('shell/i18n/index.js');
  const fake = fakeRealtime({ events: [
    { type: 'request-terminal', requestId: 'lab-text-1', finishReason: 'stop', usage: null, reasonCode: '' },
  ] });
  const responseGate = gated(fake.client.submitOwnerControl);
  let releaseEvents;
  const eventsGate = new Promise((resolve) => { releaseEvents = resolve; });
  const client = {
    ...fake.client,
    submitOwnerControl: responseGate.call,
    async subscribe() {
      const subscription = await fake.client.subscribe();
      return {
        async *[Symbol.asyncIterator]() { await eventsGate; yield* subscription; },
        cancel: () => subscription.cancel(),
      };
    },
  };
  let id = 0;
  const session = createLabRealtimeController({ client, now: () => new Date(), createId: (prefix) => `${prefix}-${++id}`, onState: () => {} });
  await session.open({ instruction: '', turnDetection: 'manual', audioOutputEnabled: false });
  const sending = session.sendText('Say hello');
  assert.equal(session.getState().responsePending, true, 'the control locks before the provider ack or output-track event');
  await assert.rejects(() => session.ownerControl('start-response'), { message: t('CapabilityTests.aiRealtime.responseAlreadyPending') });
  await assert.rejects(() => session.sendText('Say it again'), { message: t('CapabilityTests.aiRealtime.responseAlreadyPending') });
  assert.equal(fake.calls.append.length, 1);
  assert.equal(fake.calls.control.length, 0, 'no duplicate owner start reaches the provider while the first ack is pending');
  responseGate.release();
  await sending;
  assert.equal(session.getState().responsePending, true, 'the control stays locked between ack and provider terminal');
  assert.equal(fake.calls.control.length, 1);
  releaseEvents();
  await waitFor(() => session.getState().responsePending === false, 'response terminal release');
  assert.equal(session.getState().phase, 'open');
  await session.ownerControl('commit-input');
  assert.equal(session.getState().responsePending, false, 'manual microphone commit does not start a response');
  await session.ownerControl('start-response');
  assert.equal(session.getState().responsePending, true, 'the manual committed-input response uses the same pending guard');
  await assert.rejects(() => session.ownerControl('start-response'), { message: t('CapabilityTests.aiRealtime.responseAlreadyPending') });
  await session.close();
  assert.equal(session.getState().responsePending, false);

  const closingFake = fakeRealtime();
  const closing = createLabRealtimeController({ client: closingFake.client, now: () => new Date(), createId: (prefix) => prefix, onState: () => {} });
  await closing.open({ instruction: '', turnDetection: 'manual', audioOutputEnabled: false });
  await closing.sendText('Say hello');
  assert.equal(closing.getState().responsePending, true);
  await closing.close();
  assert.equal(closing.getState().responsePending, false);
});

test('direct AI Realtime reports the owner reason for a refused Local route, a rejected ack and an ended event stream', async () => {
  const { createLabRealtimeController, labRealtimeSessionSummary } = await load('lab/lab-only/ai-realtime-session.js');
  const local = fakeRealtime({ openError: Object.assign(new Error('Local driver unavailable'), { reasonCode: 'AI_LOCAL_DRIVER_UNAVAILABLE' }) });
  const refused = createLabRealtimeController({ client: local.client, now: () => new Date(), createId: (prefix) => prefix, onState: () => {} });
  await assert.rejects(() => refused.open({ instruction: '', turnDetection: 'manual', audioOutputEnabled: false }), /Local driver unavailable/u);
  assert.equal(refused.getState().terminalReason, 'AI_LOCAL_DRIVER_UNAVAILABLE');
  assert.equal(labRealtimeSessionSummary(refused.getState()).ending, 'terminated');

  const rejecting = fakeRealtime({ ackOk: false });
  const session = createLabRealtimeController({ client: rejecting.client, now: () => new Date(), createId: (prefix) => prefix, onState: () => {} });
  await session.open({ instruction: '', turnDetection: 'manual', audioOutputEnabled: false });
  const { t } = await load('shell/i18n/index.js');
  await assert.rejects(() => session.sendText('hi'), { message: t('CapabilityTests.aiRealtime.notAcknowledged', { operation: 'append-text' }) });
  assert.equal(rejecting.calls.control.length, 0, 'no response starts after a rejected input');
  assert.equal(session.getState().responsePending, false, 'a refused input releases the control');
  await session.close();

  const ending = fakeRealtime({ endStream: true, events: [
    { type: 'output-track', requestId: 'done', outputTrackId: 'completed', lifecycle: 'completed', reasonCode: '' },
    { type: 'text-output', requestId: 'active', outputTrackId: 'active', text: 'Actual partial output', final: false },
    { type: 'session-terminal', reasonCode: 'AI_PROVIDER_UNAVAILABLE', closure:{localResourcesReleased:true,providerSessionClosed:false} },
  ] });
  const releasedTracks = [];
  const ended = createLabRealtimeController({ client: ending.client, now: () => new Date(), createId: (prefix) => prefix, onState: () => {},
    playback: { writeAudioFrame: async () => {}, interruptOutputTrack: async () => { throw new Error('must not invent native interrupt'); },
      finishOutputTrack: async (track) => { releasedTracks.push(track); }, close: async () => {} },
  });
  await ended.open({ instruction: '', turnDetection: 'manual', audioOutputEnabled: false });
  await waitFor(() => ended.getState().phase === 'terminated', 'owner terminal');
  assert.equal(ended.getState().terminalReason, 'AI_PROVIDER_UNAVAILABLE');
  assert.equal(ended.getState().tracks[0].lifecycle, 'completed');
  assert.deepEqual(ended.getState().tracks[1], { outputTrackId: 'active', requestId: 'active', text: 'Actual partial output', audioFrames: 0, lifecycle: 'failed', playbackPending: false, reasonCode: 'AI_PROVIDER_UNAVAILABLE' });
  assert.deepEqual(releasedTracks, [{ outputTrackId: 'completed', lifecycle: 'completed' }, { outputTrackId: 'active', lifecycle: 'failed' }]);

  const silent = fakeRealtime({ endStream: true });
  const dropped = createLabRealtimeController({ client: silent.client, now: () => new Date(), createId: (prefix) => prefix, onState: () => {} });
  await dropped.open({ instruction: '', turnDetection: 'manual', audioOutputEnabled: false });
  await waitFor(() => dropped.getState().phase === 'interrupted', 'ended stream');
  assert.equal(dropped.getState().terminalReason, 'event-stream-ended', 'an event stream that ends is not a successful close');
  await dropped.close();
  assert.equal(silent.calls.close.length, 1);
  assert.equal(dropped.getState().phase, 'closed');
});

// Holds an owner call until the test releases it, so Close can happen first.
function gated(call) {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  return { call: async (...args) => { await gate; return call(...args); }, release };
}

test('closing a video Session while Open is pending closes the Session the owner returns', async () => {
  const { createLabVideoSessionController, labVideoSessionSummary } = await load('lab/lab-only/video-face-swap-session.js');
  const fake = fakeVideoSessions();
  const open = gated(fake.client.open);
  let reads = 0;
  const read = fake.client.read;
  const client = { ...fake.client, open: open.call, read: async (scope) => { reads += 1; return read(scope); } };
  const phases = [];
  const session = createLabVideoSessionController({ client, now: () => new Date(), onState: (state) => phases.push(state.phase) });
  const opening = session.open('upload-ref');
  const closing = session.close();
  assert.equal(session.getState().phase, 'closing');
  assert.equal(fake.calls.close.length, 0, 'nothing is closed before the owner answers Open');
  open.release();
  await Promise.all([opening, closing]);
  assert.deepEqual(fake.calls.close, [{ videoSessionId: 'vs-1', generation: '1' }]);
  assert.equal(phases.includes('open'), false, 'a late Open never reopens a closing controller');
  assert.equal(reads, 0);
  assert.equal(session.getState().terminalReason, 'closed-during-open');
  assert.equal(labVideoSessionSummary(session.getState()).ending, 'closed');

  // An Open that fails after Close has nothing to close and keeps its reason.
  const failing = fakeVideoSessions({ openError: Object.assign(new Error('no loadout'), { reasonCode: 'AI_LOCAL_CONFIGURATION_NOT_CONFIGURED' }) });
  const failingOpen = gated(failing.client.open);
  const refused = createLabVideoSessionController({ client: { ...failing.client, open: failingOpen.call }, now: () => new Date(), onState: () => {} });
  const refusedOpening = refused.open('upload-ref');
  const refusedClosing = refused.close();
  failingOpen.release();
  await assert.rejects(() => refusedOpening, /no loadout/u);
  await refusedClosing;
  assert.equal(failing.calls.close.length, 0);
  assert.equal(refused.getState().terminalReason, 'AI_LOCAL_CONFIGURATION_NOT_CONFIGURED');

  // Closed while the reference was still uploading: Open never reaches the owner.
  const early = fakeVideoSessions();
  const idle = createLabVideoSessionController({ client: early.client, now: () => new Date(), onState: () => {} });
  await idle.close();
  await idle.open('upload-ref');
  assert.equal(early.calls.open.length, 0);
  assert.equal(idle.getState().terminalReason, 'closed-before-open');
});

test('closing a direct AI Realtime Session while Open is pending closes the returned Session without subscribing', async () => {
  const { createLabRealtimeController, labRealtimeSessionSummary } = await load('lab/lab-only/ai-realtime-session.js');
  const options = { instruction: '', turnDetection: 'manual', audioOutputEnabled: false };
  const fake = fakeRealtime();
  const open = gated(fake.client.open);
  let subscribed = 0;
  const subscribe = fake.client.subscribe;
  const client = { ...fake.client, open: open.call, subscribe: async (scope) => { subscribed += 1; return subscribe(scope); } };
  const phases = [];
  const session = createLabRealtimeController({ client, now: () => new Date(), createId: (prefix) => prefix, onState: (state) => phases.push(state.phase) });
  const opening = session.open(options);
  const closing = session.close();
  assert.equal(fake.calls.close.length, 0, 'nothing is closed before the owner answers Open');
  open.release();
  await Promise.all([opening, closing]);
  assert.deepEqual(fake.calls.close, [{ realtimeSessionId: 'rt-1', generation: '1' }]);
  assert.equal(subscribed, 0);
  assert.equal(phases.includes('open'), false, 'a late Open never reopens a closing controller');
  const summary = labRealtimeSessionSummary(session.getState());
  assert.equal(summary.ending, 'closed');
  assert.equal(summary.observed['closed-during-open'], 1);

  // A Close that starts while the event stream attaches cancels that stream.
  const attaching = fakeRealtime();
  const attach = gated(attaching.client.subscribe);
  let canceled = 0;
  const late = createLabRealtimeController({
    client: {
      ...attaching.client,
      subscribe: async (scope) => {
        const subscription = await attach.call(scope);
        return { [Symbol.asyncIterator]: () => subscription[Symbol.asyncIterator](), cancel: async () => { canceled += 1; await subscription.cancel(); } };
      },
    },
    now: () => new Date(),
    createId: (prefix) => prefix,
    onState: () => {},
  });
  const lateOpening = late.open(options);
  await waitFor(() => late.getState().phase === 'open', 'Open returned');
  await late.close();
  attach.release();
  await lateOpening;
  assert.equal(canceled, 1);
  assert.equal(late.getState().phase, 'closed');
  assert.equal(attaching.calls.close.length, 1);
});

test('Local-only Lab entries keep their inputs out of a Cloud request and present them as route-limited', async () => {
  const { labTextAnnotateParameters } = await load('lab/lab-only/text-annotate.js');
  const { labImageFaceSwapParameters, labVideoFaceSwapParameters } = await load('lab/lab-only/face-swap.js');
  const media = { name: 'a.png', mimeType: 'image/png', sizeBytes: 1, bytes: new Uint8Array([1]) };
  const cases = [
    [labTextAnnotateParameters, { language: 'en', documents: ['Second document.'] }],
    [labImageFaceSwapParameters, { reference: media, target: media }],
    [labVideoFaceSwapParameters, { reference: media, target: media, noFacePolicy: 'fail' }],
  ];
  for (const [contract, parameters] of cases) {
    assert.deepEqual(contract.project('local', parameters), parameters);
    assert.deepEqual(contract.project('cloud', parameters), {});
    assert.ok(contract.presentation('cloud').every((item) => item.state === 'disabled' && item.unavailableBecause === 'route'));
    assert.ok(contract.presentation('local').every((item) => item.state === 'enabled'));
  }
});

// A protected App text namespace that answers each turn with the given Local
// App stream events and records what it was sent.
function conversationTextAI(turns) {
  const inputs = [];
  const ai = {
    text: {
      async streamTurn(input) {
        const events = turns[inputs.length] ?? [];
        inputs.push(input);
        return Object.assign((async function* stream() { yield* events; })(), { cancel: async () => {} });
      },
    },
  };
  return { ai, inputs };
}

function conversationStorage() {
  const files = new Map();
  return {
    files,
    storage: {
      async readJson(relativePath) {
        if (!files.has(relativePath)) {
          throw Object.assign(new Error('missing'), { reasonCode: 'APP_STORAGE_ENTRY_NOT_FOUND' });
        }
        return { value: JSON.parse(files.get(relativePath)) };
      },
      async writeJson(relativePath, value) {
        files.set(relativePath, JSON.stringify(value));
        return {};
      },
    },
  };
}

test('a conversation saves authorized summaries separately and replays them with continuity after reload', async () => {
  const conversation = await load('lab/lab-only/text-conversation.js');
  const carrier = { kind: 'anthropic.messages.thinking', version: 1, payload: [1, 2, 3, 4] };
  const { ai, inputs } = conversationTextAI([
    [
      { type: 'reasoning-summary', sequence: '1', traceId: 'trace-1', itemIndex: 0, text: 'Identify capital', itemCompleted: false },
      { type: 'reasoning-summary', sequence: '2', traceId: 'trace-1', itemIndex: 0, text: '', itemCompleted: true },
      { type: 'reasoning-continuity', sequence: '3', traceId: 'trace-1', itemIndex: 1, carrier },
      { type: 'delta', sequence: '4', traceId: 'trace-1', text: 'Paris.', itemIndex: 2 },
      { type: 'completed', sequence: '5', traceId: 'trace-1', finishReason: 'stop' },
    ],
    [
      { type: 'delta', sequence: '1', traceId: 'trace-2', text: 'About 2.1 million.', itemIndex: 0 },
      { type: 'completed', sequence: '2', traceId: 'trace-2', finishReason: 'stop' },
    ],
  ]);
  const { storage } = conversationStorage();
  const empty = await conversation.loadLabTextConversation(storage);
  assert.deepEqual(empty.messages, []);

  const first = await conversation.runLabTextConversationTurn({
    ai, history: conversation.labTextConversationHistory(empty.messages), userText: 'Capital of France?',
    reasoning: { activation: 'required', effort: 'low', presentation: 'summary' },
    turnId: 'turn-1', signal: new AbortController().signal,
  });
  assert.equal(first.status, 'completed');
  assert.equal(first.text, 'Paris.');
  await conversation.saveLabTextConversation(storage, {
    version: 1,
    messages: [
      { id: 'turn-1:user', role: 'user', text: 'Capital of France?', createdAt: '2026-09-30T12:00:00.000Z' },
      { id: 'turn-1:assistant', role: 'assistant', text: first.text, createdAt: '2026-09-30T12:00:02.000Z', outputItems: first.outputItems },
    ],
  });

  // A renderer reload reads the App document back before the next turn.
  const reloaded = await conversation.loadLabTextConversation(storage);
  const history = conversation.labTextConversationHistory(reloaded.messages);
  assert.deepEqual(conversation.labTextConversationContinuity(history), { items: 1, bytes: 4 });
  const second = await conversation.runLabTextConversationTurn({
    ai, history, userText: 'Population?', turnId: 'turn-2', signal: new AbortController().signal,
  });
  assert.equal(second.status, 'completed');
  assert.equal(second.text, 'About 2.1 million.');
  assert.equal(second.outputItems, undefined);
  assert.deepEqual(inputs[1].messages, [
    { role: 'user', text: 'Capital of France?' },
    {
      role: 'assistant',
      text: '',
      turnItems: [
        { type: 'output', output: { type: 'reasoning-summary', text: 'Identify capital' } },
        { type: 'output', output: { type: 'reasoning-continuity', carrier } },
        { type: 'output', output: { type: 'text', text: 'Paris.' } },
      ],
    },
    { role: 'user', text: 'Population?' },
  ]);
});

test('a conversation returns only completed exchanges and refuses a damaged document', async () => {
  const conversation = await load('lab/lab-only/text-conversation.js');
  const at = '2026-09-30T12:00:00.000Z';
  const messages = [
    { id: 'a', role: 'user', text: 'one', createdAt: at },
    { id: 'b', role: 'assistant', text: 'partial', createdAt: at, status: 'stopped' },
    { id: 'c', role: 'user', text: 'two', createdAt: at },
    { id: 'd', role: 'assistant', text: '', createdAt: at, status: 'failed', reasonCode: 'AI_PROVIDER_UNAVAILABLE' },
    { id: 'e', role: 'user', text: 'three', createdAt: at },
    { id: 'f', role: 'assistant', text: 'done', createdAt: at },
  ];
  assert.deepEqual(conversation.labTextConversationHistory(messages).map((message) => message.id), ['e', 'f']);
  assert.deepEqual(conversation.readLabTextConversationDocument({ version: 1, messages }).messages, messages);
  assert.throws(() => conversation.readLabTextConversationDocument({ version: 2, messages: [] }), /invalid/u);
  assert.throws(() => conversation.readLabTextConversationDocument({
    version: 1,
    messages: [{ id: 'x', role: 'user', text: 'hi', createdAt: at, outputItems: [{ type: 'text', text: 'hi' }] }],
  }), /outputItems/u);

  const long = 'x'.repeat(50_000);
  const oversized = {
    version: 1,
    messages: Array.from({ length: 12 }, (_, index) => ({ id: String(index), role: index % 2 ? 'assistant' : 'user', text: long, createdAt: at })),
  };
  assert.throws(() => conversation.boundLabTextConversation(oversized), conversation.LabTextConversationTooLargeError);
  assert.equal(oversized.messages.length, 12, 'capacity refusal preserves the original history');
});

test('stopping a reply closes the protected App stream and keeps the partial text as stopped', async () => {
  const conversation = await load('lab/lab-only/text-conversation.js');
  let release = () => {};
  const released = new Promise((resolve) => { release = resolve; });
  let canceled = 0;
  const ai = {
    text: {
      async streamTurn() {
        return Object.assign((async function* stream() {
          yield { type: 'delta', sequence: '1', traceId: 'trace-stop', text: 'partial', itemIndex: 0 };
          await released;
        })(), {
          cancel: async () => {
            canceled += 1;
            release();
          },
        });
      },
    },
  };
  const controller = new AbortController();
  const result = await conversation.runLabTextConversationTurn({
    ai, history: [], userText: 'Write a long story.', turnId: 'turn-stop', signal: controller.signal,
    onText: () => controller.abort(),
  });
  assert.deepEqual(result, { status: 'stopped', text: 'partial' });
  assert.ok(canceled > 0);
});

// Each protected call runs the next scripted reply; a reply may wait for the
// test (or for its stream to be closed) before it finishes.
function scriptedConversationAI(replies) {
  const inputs = [];
  const ai = {
    text: {
      async streamTurn(input) {
        const reply = replies[inputs.length];
        inputs.push(input);
        const closed = Promise.withResolvers();
        return Object.assign(reply(closed.promise), { cancel: async () => closed.resolve() });
      },
    },
  };
  return { ai, inputs };
}

const replyWith = (text, carrier) => async function* reply() {
  if (carrier) yield { type: 'reasoning-continuity', sequence: '1', traceId: 'trace', itemIndex: 0, carrier };
  yield { type: 'delta', sequence: '2', traceId: 'trace', text, itemIndex: carrier ? 1 : 0 };
  yield { type: 'completed', sequence: '3', traceId: 'trace', finishReason: 'stop' };
};

function conversationSession(conversation, storage, ai) {
  const states = [];
  let turn = 0;
  const session = conversation.createLabTextConversationController({
    storage, ai, now: () => '2026-10-01T09:00:00.000Z', createTurnId: () => `turn-${turn += 1}`,
    onState: (state) => states.push(state),
    getAIConfig: async () => ({
      effectiveSelections: [{
        capabilityContract: 'text.generate',
        state: 'ready',
        capabilityProfile: {
          wireDialect: 'anthropic.messages',
          inputRoles: [],
          silentIgnoreFields: [],
          detail: {
            oneofKind: 'text',
            text: {
              replay: { acceptedCarriers: [{ kind: 'anthropic.messages.thinking', version: 1, executionModes: ['stream'] }] },
              supportsStreaming: true,
              acceptedAttachmentMimes: [],
            },
          },
        },
      }],
    }),
  });
  const until = async (predicate) => {
    for (let attempt = 0; attempt < 200 && !predicate(session.getState()); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    assert.ok(predicate(session.getState()), 'the session never reached the expected state');
  };
  return { session, states, until };
}

function recordingStorage() {
  const { files, storage } = conversationStorage();
  const writes = [];
  let held = null;
  return {
    files,
    writes,
    hold() {
      held = Promise.withResolvers();
      return held.resolve;
    },
    storage: {
      readJson: storage.readJson,
      async writeJson(relativePath, value) {
        writes.push(value.messages.map((message) => message.id));
        const gate = held;
        held = null;
        await gate?.promise;
        return storage.writeJson(relativePath, value);
      },
    },
  };
}

test('starting over while a reply streams keeps that reply from returning or being saved', async () => {
  const conversation = await load('lab/lab-only/text-conversation.js');
  const release = Promise.withResolvers();
  const { ai } = scriptedConversationAI([
    replyWith('Paris.'),
    async function* reply(closed) {
      yield { type: 'delta', sequence: '1', traceId: 'trace', text: 'partial', itemIndex: 0 };
      await Promise.race([release.promise, closed]);
      yield { type: 'delta', sequence: '2', traceId: 'trace', text: ' late', itemIndex: 0 };
      yield { type: 'completed', sequence: '3', traceId: 'trace', finishReason: 'stop' };
    },
  ]);
  const { files, writes, storage } = recordingStorage();
  const { session, states, until } = conversationSession(conversation, storage, ai);
  await session.load();
  await session.send('Capital of France?');
  const second = session.send('Write a long story.');
  await until((state) => state.pending?.text === 'partial');

  const startOver = session.startOver();
  const afterStartOver = states.length;
  release.resolve();
  await Promise.all([second, startOver]);

  assert.deepEqual(writes, [['turn-1:user', 'turn-1:assistant'], []]);
  assert.deepEqual(JSON.parse(files.get(conversation.LAB_TEXT_CONVERSATION_PATH)).messages, []);
  assert.deepEqual(session.getState().conversation.messages, []);
  assert.equal(session.getState().pending, null);
  assert.ok(states.slice(afterStartOver).every((state) => state.pending === null && state.conversation.messages.length === 0));
});

test('saves land in order: Start over after a save in flight wins, and a reopened page reads the save', async () => {
  const conversation = await load('lab/lab-only/text-conversation.js');
  const { ai } = scriptedConversationAI([replyWith('Paris.'), replyWith('About 2.1 million.')]);
  const { files, writes, storage, hold } = recordingStorage();
  const { session, states, until } = conversationSession(conversation, storage, ai);
  await session.load();

  let releaseWrite = hold();
  const first = session.send('Capital of France?');
  await until((state) => state.saving);
  assert.equal(session.send('And its population?'), null, 'a turn cannot start while the previous one is saving');
  // The page closes and reopens while the save is still in flight.
  session.dispose();
  const reopened = conversationSession(conversation, storage, ai);
  const reload = reopened.session.load();
  releaseWrite();
  await Promise.all([first, reload]);
  assert.deepEqual(reopened.session.getState().conversation.messages.map((message) => message.id), ['turn-1:user', 'turn-1:assistant']);

  releaseWrite = hold();
  const second = reopened.session.send('And its population?');
  await reopened.until((state) => state.saving);
  const startOver = reopened.session.startOver();
  const afterStartOver = reopened.states.length;
  releaseWrite();
  await Promise.all([second, startOver]);

  assert.deepEqual(writes.map((ids) => ids.length), [2, 4, 0]);
  assert.deepEqual(JSON.parse(files.get(conversation.LAB_TEXT_CONVERSATION_PATH)).messages, []);
  assert.deepEqual(reopened.session.getState().saved.messages, []);
  assert.ok(reopened.states.slice(afterStartOver).every((state) => state.conversation.messages.length === 0));
  assert.ok(states.every((state) => state.conversation === null || state.conversation.messages.length <= 2));
});

test('a turn too large to save keeps the saved conversation and says so', async () => {
  const conversation = await load('lab/lab-only/text-conversation.js');
  const at = '2026-10-01T08:00:00.000Z';
  const earlier = [
    { id: 'turn-0:user', role: 'user', text: 'Hello', createdAt: at },
    { id: 'turn-0:assistant', role: 'assistant', text: 'Hi.', createdAt: at },
  ];
  // A 125 KiB reply is kept twice (the text and its ordered output), which
  // with its continuity does not fit the 240 KiB document on its own.
  const carrier = { kind: 'anthropic.messages.thinking', version: 1, payload: Array.from({ length: 1104 }, (_, index) => index % 256) };
  const { ai } = scriptedConversationAI([replyWith('x'.repeat(125 * 1024), carrier), replyWith('Short.')]);
  const { files, writes, storage } = recordingStorage();
  files.set(conversation.LAB_TEXT_CONVERSATION_PATH, JSON.stringify({ version: 1, messages: earlier }));
  const { session } = conversationSession(conversation, storage, ai);
  await session.load();

  await session.send('Write 125 KiB.');
  const state = session.getState();
  assert.deepEqual(writes, [], 'nothing is written for a turn that does not fit');
  assert.deepEqual(JSON.parse(files.get(conversation.LAB_TEXT_CONVERSATION_PATH)).messages, earlier);
  assert.deepEqual(state.saved.messages, earlier);
  assert.equal(state.conversation.messages.length, 4, 'the reply stays on the page');
  assert.equal(state.notices.length, 1);
  assert.equal(state.notices[0].type, 'turn-too-large');
  assert.ok(state.notices[0].bytes > conversation.LAB_TEXT_CONVERSATION_MAX_BYTES);
  assert.throws(
    () => conversation.boundLabTextConversation({ version: 1, messages: state.conversation.messages.slice(2) }),
    conversation.LabTextConversationTooLargeError,
  );

  // More input cannot make the oversized history disappear.
  await session.send('Now something short.');
  assert.deepEqual(JSON.parse(files.get(conversation.LAB_TEXT_CONVERSATION_PATH)).messages, earlier);
  assert.ok(session.getState().conversation.messages.length >= 4);
  assert.ok(session.getState().notices.some((notice) => notice.type === 'turn-too-large'));
});

test('an oversized inference history is explicitly refused without dropping original exchanges', async () => {
  const conversation = await load('lab/lab-only/text-conversation.js');
  const at = '2026-10-01T08:00:00.000Z';
  const carrier = { type: 'reasoning-continuity', kind: 'anthropic.messages.thinking', version: 1, payloadBase64: 'AAECAw==' };
  const messages = Array.from({ length: 14 }, (_, index) => [
    { id: `old-${index}:user`, role: 'user', text: `Question ${index}`, createdAt: at },
    {
      id: `old-${index}:assistant`, role: 'assistant', text: `Answer ${index}`, createdAt: at,
      ...(index === 0 || index === 13 ? { outputItems: [carrier, { type: 'text', text: `Answer ${index}` }] } : {}),
    },
  ]).flat();
  const { ai, inputs } = scriptedConversationAI([
    replyWith('Fifteen.'),
    async function* refused() {
      yield { type: 'failed', sequence: '1', traceId: 'trace', reasonCode: 'AI_TEXT_BEHAVIOR_UNSUPPORTED', actionHint: '' };
    },
  ]);
  const { files, storage } = recordingStorage();
  files.set(conversation.LAB_TEXT_CONVERSATION_PATH, JSON.stringify({ version: 1, messages }));
  const { session } = conversationSession(conversation, storage, ai);
  await session.load();
  assert.equal(conversation.labTextConversationHistory(messages).length, 28);
  assert.deepEqual(conversation.labTextConversationContinuity(messages), { items: 2, bytes: 8 });

  await session.send('Question 14');
  assert.equal(inputs.length, 0, 'no shortened request was dispatched');
  assert.equal(session.getState().lastRequest, null);
  assert.match(session.getState().notices[0].detail, /history budget/u);
  assert.deepEqual(session.getState().conversation.messages.slice(0, messages.length), messages);

});

test('the session hook page returns completed exchanges with their recorded output and saves under its own path', async () => {
  const session = await load('lab/lab-only/chat-session.js');
  const conversation = await load('lab/lab-only/text-conversation.js');
  const at = '2026-10-01T09:00:00.000Z';
  const carrier = { type: 'reasoning-continuity', kind: 'anthropic.messages.thinking', version: 1, payloadBase64: 'AAECAw==' };
  const messages = [
    { id: 'a', role: 'user', content: 'one', timestamp: at, status: 'complete' },
    { id: 'b', role: 'assistant', content: 'partial', timestamp: at, status: 'canceled' },
    { id: 'c', role: 'user', content: 'two', timestamp: at, status: 'complete' },
    { id: 'd', role: 'assistant', content: 'Error: overloaded', timestamp: at, status: 'error', error: 'overloaded' },
    { id: 'e', role: 'user', content: 'three', timestamp: at, status: 'complete' },
    { id: 'f', role: 'assistant', content: 'done', timestamp: at, status: 'complete', outputItems: [carrier, { type: 'text', text: 'done' }] },
    { id: 'g', role: 'user', content: 'four', timestamp: at, status: 'complete' },
  ];
  // The hook passes the new prompt as the last message.
  assert.deepEqual(session.labChatSessionInput(messages, 'four'), [
    { role: 'user', content: 'three' },
    { role: 'assistant', content: 'done', outputItems: [carrier, { type: 'text', text: 'done' }] },
    { role: 'user', content: 'four' },
  ]);

  const document = session.toLabChatSessionDocument(messages.slice(0, 6));
  assert.deepEqual(document.messages.map((message) => message.status ?? 'completed'), ['completed', 'stopped', 'completed', 'failed', 'completed', 'completed']);
  assert.deepEqual(conversation.readLabTextConversationDocument(JSON.parse(JSON.stringify(document))), document);
  assert.deepEqual(
    session.fromLabChatSessionDocument(document).map((message) => [message.id, message.status, message.outputItems?.length ?? 0]),
    [['a', 'complete', 0], ['b', 'canceled', 0], ['c', 'complete', 0], ['d', 'error', 0], ['e', 'complete', 0], ['f', 'complete', 2]],
  );
  assert.throws(() => session.toLabChatSessionDocument([{ ...messages[5], status: 'streaming' }]), /streaming/u);

  const { files, storage } = conversationStorage();
  await conversation.saveLabTextConversation(storage, document, session.LAB_CHAT_SESSION_PATH);
  assert.deepEqual([...files.keys()], [session.LAB_CHAT_SESSION_PATH]);
  assert.deepEqual(await conversation.loadLabTextConversation(storage, session.LAB_CHAT_SESSION_PATH), document);
  assert.deepEqual((await conversation.loadLabTextConversation(storage)).messages, []);
});


test('model-switch reset persists before dispatch, preserves carriers and survives reopening', async () => {
  const conversation = await load('lab/lab-only/text-conversation.js');
  const at = '2026-10-01T13:00:00Z';
  const outputItems = [{ type: 'reasoning-continuity', kind: 'example.signed', version: 1, payloadBase64: 'AAECAw==' }, { type: 'text', text: 'Blue mug.' }];
  const messages = [{ id: 'u', role: 'user', text: 'Remember my blue mug.', createdAt: at }, { id: 'a', role: 'assistant', text: 'Blue mug.', createdAt: at, outputItems }];
  const { files, storage } = recordingStorage();
  files.set(conversation.LAB_TEXT_CONVERSATION_PATH, JSON.stringify({ version: 1, messages }));
  let compatible = false;
  let calls = 0;
  const ai = { text: { async streamTurn(input) {
    calls += 1;
    assert.equal(JSON.parse(files.get(conversation.LAB_TEXT_CONVERSATION_PATH)).contextStart, 2, 'context persisted before request');
    assert.equal(input.messages[1].turnItems.some((item) => item.output?.type === 'reasoning-continuity'), false);
    return Object.assign(replyWith('Your mug is blue.')(), { cancel: async () => {} });
  } } };
  const make = () => conversation.createLabTextConversationController({
    storage, ai, now: () => at, createTurnId: () => `switch-${calls}`, onState: () => {},
    getAIConfig: async () => ({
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
              replay: { acceptedCarriers: compatible ? [{ kind: 'example.signed', version: 1, executionModes: ['stream'] }] : [] },
              supportsStreaming: true,
              acceptedAttachmentMimes: [],
            },
          },
        },
      }],
    }),
  });
  const first = make(); await first.load(); await first.send('What color?');
  assert.equal(first.getState().conversation.contextStart, 2);
  assert.deepEqual(first.getState().conversation.messages[1].outputItems, outputItems);
  compatible = true;
  const reopened = make(); await reopened.load(); await reopened.send('And now?');
  assert.equal(calls, 2);
  assert.deepEqual(reopened.getState().conversation.messages[1].outputItems, outputItems);
});


test('the Hook document conversion preserves earlier typed failures during a model change', async () => {
  const session = await load('lab/lab-only/chat-session.js');
  const document = { version: 1, contextStart: 0, messages: [
    { id: 'u', role: 'user', text: 'Earlier input', createdAt: '2026-10-01T13:00:00Z' },
    { id: 'a', role: 'assistant', text: 'Earlier failure', createdAt: '2026-10-01T13:00:01Z', status: 'failed', reasonCode: 'AI_INPUT_INVALID' },
  ] };
  assert.deepEqual(session.toLabChatSessionDocument(session.fromLabChatSessionDocument(document), document.contextStart), document);
});


test('a failed context checkpoint blocks every retry until the new boundary is durably saved', async () => {
  const conversation = await load('lab/lab-only/text-conversation.js');
  const at = '2026-10-01T15:00:00Z';
  const original = { version: 1, messages: [
    { id: 'u', role: 'user', text: 'Remember blue.', createdAt: at },
    { id: 'a', role: 'assistant', text: 'Blue.', createdAt: at, outputItems: [
      { type: 'reasoning-continuity', kind: 'example.signed', version: 1, payloadBase64: 'AAECAw==' },
      { type: 'text', text: 'Blue.' },
    ] },
  ] };
  let durable = structuredClone(original);
  let fail = true;
  let writes = 0;
  let calls = 0;
  const storage = {
    async readJson() { return { value: structuredClone(durable) }; },
    async writeJson(_path, value) {
      writes += 1;
      if (fail) throw new Error('storage unavailable');
      durable = structuredClone(value);
    },
  };
  const ai = { text: { async streamTurn(input) {
    calls += 1;
    assert.equal(durable.contextStart, 2, 'the boundary must be durable before dispatch');
    assert.equal(input.messages[1].turnItems.some((item) => item.output?.type === 'reasoning-continuity'), false);
    return Object.assign(replyWith('Still blue.')(), { cancel: async () => {} });
  } } };
  let compatible = false;
  const makeController = () => conversation.createLabTextConversationController({
    storage, ai, now: () => at, createTurnId: () => `retry-${writes}`, onState: () => {},
    getAIConfig: async () => ({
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
              replay: { acceptedCarriers: compatible ? [{ kind: 'example.signed', version: 1, executionModes: ['stream'] }] : [] },
              supportsStreaming: true,
              acceptedAttachmentMimes: [],
            },
          },
        },
      }],
    }),
  });
  const controller = makeController();
  await controller.load();
  await controller.send('First attempt');
  assert.equal(controller.getState().conversation.contextStart, 2, 'the unsaved boundary stays visible');
  assert.equal(controller.getState().saved.contextStart, undefined);
  await controller.send('Second attempt');
  assert.equal(writes, 2, 'each retry attempts the still-unconfirmed checkpoint');
  assert.equal(calls, 0, 'no model request may bypass a failed checkpoint');
  assert.deepEqual(durable, original, 'failed saves leave the original persisted history and carrier unchanged');
  fail = false;
  await controller.send('Now continue');
  assert.equal(calls, 1);
  assert.equal(durable.contextStart, 2);
  assert.deepEqual(durable.messages.slice(0, 2), original.messages);
  compatible = true;
  const reopened = makeController();
  await reopened.load();
  await reopened.send('Continue after reload and switch-back');
  assert.equal(calls, 2);
  assert.equal(durable.contextStart, 2);
  assert.deepEqual(durable.messages.slice(0, 2), original.messages);
});


test('a failed New conversation save cannot bypass a pending checkpoint whose boundary index is still zero', async () => {
  const conversation = await load('lab/lab-only/text-conversation.js');
  const original = { version: 1, messages: [
    { id: 'u', role: 'user', text: 'Earlier message', createdAt: '2026-10-01T15:00:00Z' },
    { id: 'a', role: 'assistant', text: 'Earlier answer', createdAt: '2026-10-01T15:00:01Z' },
  ] };
  let writes = 0;
  let calls = 0;
  const controller = conversation.createLabTextConversationController({
    storage: { async readJson() { return { value: original }; }, async writeJson() { writes++; throw new Error('storage unavailable'); } },
    ai: { text: { async streamTurn() { calls++; throw new Error('must not dispatch'); } } },
    now: () => '2026-10-01T15:00:02Z', createTurnId: () => 'new-conversation', onState: () => {},
    getAIConfig: async () => ({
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
              replay: { acceptedCarriers: [] },
              supportsStreaming: true,
              acceptedAttachmentMimes: [],
            },
          },
        },
      }],
    }),
  });
  await controller.load();
  await controller.startOver();
  await controller.send('New message');
  assert.equal(writes, 2);
  assert.equal(calls, 0);
  assert.deepEqual(controller.getState().saved, original);
});


test('the shared media non-success projection keeps only a known bounded Job ID through history reload', async () => {
  const { projectStudioRunnerNonSuccess, projectStudioRuntimeError } = await load('ai-studio-core/runtime.js');
  const { capabilityNonSuccess } = await load('lab/lab-non-success.js');
  const { createStudioRunHistoryResultSnapshot, restoreStudioCapabilityRunResult } = await load('ai-studio-core/history.js');
  const context = { capability: { id: 'audio.synthesize', label: 'Speech' }, host: { nonSuccess: capabilityNonSuccess } };
  const error = Object.assign(new Error('canceled'), { reasonCode: 'ACTION_EXECUTED', source: 'runtime', details: { jobId: 'issued-audio-job' } });
  const projected = projectStudioRunnerNonSuccess(context, { ok: false, reason: 'runtime-canceled', message: 'canceled', error });
  assert.equal(projected.jobId, 'issued-audio-job');
  assert.equal(projectStudioRuntimeError(context, error).jobId, 'issued-audio-job');
  const snapshot = createStudioRunHistoryResultSnapshot(projected);
  assert.equal(snapshot.jobId, 'issued-audio-job');
  const reopened = restoreStudioCapabilityRunResult({ id: 'r', capabilityId: 'audio.synthesize', prompt: 'test', createdAt: '2026-10-01T17:00:00Z', status: 'canceled', message: 'canceled', result: JSON.parse(JSON.stringify(snapshot)) });
  assert.equal(reopened.jobId, 'issued-audio-job');
  for (const jobId of [undefined, '', 'foreign\nselector', 'x'.repeat(129)]) {
    const failed = projectStudioRunnerNonSuccess(context, { ok: false, reason: 'runtime-call-failed', message: 'failed', error: { reasonCode: 'AI_INPUT_INVALID', details: { jobId } } });
    assert.equal(failed.jobId, undefined);
  }
});

test('Realtime controller sends the explicit neutral PCM tuple and retains the negotiated format', async () => {
 const {createLabRealtimeController, labRealtimeInputAudio} = await load('lab/lab-only/ai-realtime-session.js');
 const fake=fakeRealtime();
 let request;
 const client={...fake.client,async open(input) {request=input; const result=await fake.client.open(input); return {...result,negotiatedInputAudio:input.inputAudio};}};
 const controller=createLabRealtimeController({client,now:()=>new Date(),createId:(prefix)=>prefix,onState:()=>{}});
 const inputAudio=labRealtimeInputAudio(24000);
 await controller.open({instruction:'',turnDetection:'manual',audioOutputEnabled:true,inputAudio});
 assert.deepEqual(request.inputAudio,{codec:'pcm-s16le',sampleRateHz:24000,channelCount:1,frameDurationMs:20,maximumFrameBytes:960});
 assert.deepEqual(controller.getState().negotiatedInputAudio,inputAudio);
 await controller.close();
});

test('Realtime input display and recording use the negotiated tuple without changing the next Open preference', async () => {
  const { createLabRealtimeController, labRealtimeInputAudio, labRealtimeCurrentInputAudio } = await load('lab/lab-only/ai-realtime-session.js');
  const { readLabRealtimeRecording } = await load('lab/lab-only/ai-realtime-recording.js');
  const fake = fakeRealtime();
  const negotiated = labRealtimeInputAudio(24000);
  const requests = [];
  const client = { ...fake.client, async open(input) {
    requests.push(input.inputAudio);
    return { ...await fake.client.open(input), negotiatedInputAudio: negotiated };
  } };
  const controller = createLabRealtimeController({ client, now: () => new Date(), createId: prefix => prefix, onState: () => {} });
  assert.equal(labRealtimeCurrentInputAudio(controller.getState(), 16000).sampleRateHz, 16000);
  await controller.open({ instruction: '', turnDetection: 'manual', audioOutputEnabled: true, inputAudio: labRealtimeInputAudio(16000) });
  const current = labRealtimeCurrentInputAudio(controller.getState(), 16000);
  assert.equal(requests[0].sampleRateHz, 16000);
  assert.equal(current.sampleRateHz, 24000);
  assert.equal(current.maximumFrameBytes, 960);
  const wav = new ArrayBuffer(44 + 960);
  const view = new DataView(wav);
  const bytes = new Uint8Array(wav);
  for (const [offset, text] of [[0, 'RIFF'], [8, 'WAVE'], [12, 'fmt '], [36, 'data']]) bytes.set(new TextEncoder().encode(text), offset);
  view.setUint32(4, wav.byteLength - 8, true); view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, 24000, true);
  view.setUint32(28, 48000, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); view.setUint32(40, 960, true);
  assert.equal(readLabRealtimeRecording(wav, current.sampleRateHz)[0].byteLength, 960);
  assert.throws(() => readLabRealtimeRecording(wav, requests[0].sampleRateHz));
  await controller.close();
  assert.equal(labRealtimeCurrentInputAudio(controller.getState(), 16000).sampleRateHz, 16000);
});

test('Realtime interruption releases its request while a late old terminal cannot unlock the next response', async () => {
 const {createLabRealtimeController} = await load('lab/lab-only/ai-realtime-session.js');
 const fake=fakeRealtime();
 const queued=[];
 let wake;
 let control;
 const emit=(event)=>{if(wake){const resolve=wake;wake=null;resolve(event);}else queued.push(event);};
 const client={...fake.client,
  async open(input){const result=await fake.client.open(input);control=result.control;return result;},
  async subscribe(){return {
   async *[Symbol.asyncIterator](){while(true){const event=queued.length?queued.shift():await new Promise(resolve=>{wake=resolve;});if(!event)return;yield {event,control};}},
   async cancel(){emit(null);}
  };}
 };
 let ids=0;
 const session=createLabRealtimeController({client,now:()=>new Date(),createId:(prefix)=>`${prefix}-${++ids}`,onState:()=>{}});
 await session.open({instruction:'',turnDetection:'manual',audioOutputEnabled:false});
 const first=await session.sendText('First actual owner input');
 emit({type:'output-track',requestId:first,outputTrackId:'track-first',lifecycle:'active',reasonCode:''});
 await waitFor(()=>session.getState().tracks.length===1,'first output track');
 await session.interrupt('track-first');
 assert.equal(session.getState().responsePending,true,'an interrupt receipt alone does not fabricate completion');
 emit({type:'output-track',requestId:first,outputTrackId:'track-first',lifecycle:'interrupted',reasonCode:'ACTION_EXECUTED'});
 await waitFor(()=>!session.getState().responsePending,'observed interrupted terminal');
 const second=await session.sendText('Explicit next input');
 emit({type:'request-terminal',requestId:first,finishReason:'stop',usage:null,reasonCode:''});
 emit({type:'failure',requestId:first,outputTrackId:'track-first',reasonCode:'AI_STREAM_BROKEN'});
 await waitFor(()=>session.getState().observed['failure']===1,'late old events');
 assert.equal(session.getState().responsePending,true,'old terminal must not release the new request');
 await assert.rejects(()=>session.sendText('Duplicate next input'));
 assert.equal(fake.calls.append.length,2);
 emit({type:'request-terminal',requestId:second,finishReason:'stop',usage:null,reasonCode:''});
 await waitFor(()=>!session.getState().responsePending,'second own terminal');
 await session.close();
});

test('video input validation shows the App correction and retains Runtime error presentation', async () => {
  const { studioNonSuccessReasonUserMessage } = await load('ai-studio-core/non-success-presentation.js');
  const t = (key) => key;
  const correction = 'Enter the first-frame image HTTPS URL in Parameters.';
  assert.equal(studioNonSuccessReasonUserMessage('input-invalid', t, 'video.generate', undefined, correction), correction);
  assert.equal(studioNonSuccessReasonUserMessage('input-invalid', t, 'video.generate', { reasonCode: 'AI_INPUT_INVALID', source: 'runtime', retryable: false }, 'provider detail'), 'NonSuccess.message.inputInvalid');
});

test('unsupported inputs and options direct the user to change the request before another run', async () => {
  const { studioNonSuccessReasonUserMessage, studioNonSuccessReasonUserAction } = await load('ai-studio-core/non-success-presentation.js');
  const t = (key) => key;
  const diagnostics = { reasonCode: 'AI_MODALITY_NOT_SUPPORTED', source: 'runtime', retryable: false };
  assert.equal(studioNonSuccessReasonUserMessage('runtime-call-failed', t, 'image.generate', diagnostics), 'NonSuccess.message.modalityUnsupported');
  assert.equal(studioNonSuccessReasonUserAction('runtime-call-failed', t, 'image.generate', diagnostics), 'NonSuccess.action.modalityUnsupported');
});

for (const ending of ['eof', 'throw']) {
  test('Realtime ' + ending + ' retains its scope for Close retry and dispose without replay', async () => {
    const { createLabRealtimeController } = await load('lab/lab-only/ai-realtime-session.js');
    const fake = fakeRealtime();
    fake.client.subscribe = async () => ({ async *[Symbol.asyncIterator]() { if (ending === 'throw') throw Error('reader lost'); }, async cancel() {} });
    const originalClose = fake.client.close;
    let attempts = 0;
    fake.client.close = async scope => { attempts++; if (attempts === 1) throw Error('close transport lost'); return originalClose(scope); };
    const session = createLabRealtimeController({client:fake.client,now:()=>new Date(),createId:p=>p,onState:()=>{}});
    await session.open({instruction:'original',turnDetection:'manual',audioOutputEnabled:false});
    await waitFor(()=>session.getState().phase==='interrupted','observation failure');
    const scope = session.getState().scope;
    await assert.rejects(session.close(),/close transport lost/);
    assert.equal(session.getState().phase,'interrupted');
    assert.deepEqual(session.getState().scope,scope);
    await session.dispose();
    assert.equal(session.getState().phase,'closed');
    assert.equal(attempts,2);
    assert.deepEqual(fake.calls.close,[scope]);
    assert.equal(fake.calls.open.length,1);
    assert.equal(fake.calls.append.length,0);
    assert.equal(fake.calls.control.length,0);
    await session.close();assert.equal(attempts,2);
  });
}
test('Realtime confirmed terminal and explicit connection revocation need no duplicate Close', async()=>{
  const { createLabRealtimeController } = await load('lab/lab-only/ai-realtime-session.js');
  for(const revoked of [false,true]){
    const fake=fakeRealtime({events:[{type:'session-terminal',reasonCode:'owner-ended',closure:{localResourcesReleased:true,providerSessionClosed:false}}],endStream:true});
    if(revoked)fake.client.subscribe=async()=>({async *[Symbol.asyncIterator](){throw Object.assign(Error('revoked'),{reasonCode:'revoked'});},async cancel(){}});
    const session=createLabRealtimeController({client:fake.client,now:()=>new Date(),createId:p=>p,onState:()=>{}});
    await session.open({instruction:'',turnDetection:'manual',audioOutputEnabled:false});
    await waitFor(()=>session.getState().phase==='terminated','confirmed termination');
    await session.close();await session.dispose();assert.equal(fake.calls.close.length,0);
  }
});
test('Realtime unconfirmed Close acknowledgement stays retryable',async()=>{
  const { createLabRealtimeController } = await load('lab/lab-only/ai-realtime-session.js');
  const fake=fakeRealtime({endStream:true});const close=fake.client.close;let attempts=0;
  fake.client.close=async scope=>{attempts++;if(attempts===1)return{ack:{ok:false,reasonCode:'unconfirmed',actionHint:''},control:{lifecycle:'ready'}};return close(scope)};
  const session=createLabRealtimeController({client:fake.client,now:()=>new Date(),createId:p=>p,onState:()=>{}});
  await session.open({instruction:'',turnDetection:'manual',audioOutputEnabled:false});
  await waitFor(()=>session.getState().phase==='interrupted','ended reader');
  await assert.rejects(session.close());assert.equal(session.getState().phase,'interrupted');
  await session.close();assert.equal(session.getState().phase,'closed');assert.equal(attempts,2);
});

test('Realtime Close timeout is bounded and a retry cannot be overwritten by a late first reply', {timeout:8000},async()=>{
 const {createLabRealtimeController}=await load('lab/lab-only/ai-realtime-session.js');
 const fake=fakeRealtime({endStream:true}),close=fake.client.close,pending=Promise.withResolvers();let attempts=0;
 fake.client.close=scope=>++attempts===1?pending.promise:close(scope);
 const session=createLabRealtimeController({client:fake.client,now:()=>new Date(),createId:p=>p,onState:()=>{}});
 await session.open({instruction:'',turnDetection:'manual',audioOutputEnabled:false});
 await waitFor(()=>session.getState().phase==='interrupted','reader ended');
 await assert.rejects(session.close(),e=>e.reasonCode==='close-timeout');assert.equal(session.getState().phase,'interrupted');
 await session.dispose();assert.equal(session.getState().phase,'closed');
 pending.resolve({ack:{ok:false,reasonCode:'late',actionHint:''},control:{lifecycle:'ready'}});
 await new Promise(r=>setImmediate(r));assert.equal(session.getState().phase,'closed');assert.equal(attempts,2);
 assert.equal(fake.calls.open.length,1);assert.equal(fake.calls.append.length,0);
});
test('Realtime dispose closes an interrupted scope without replaying Open or input',async()=>{
 const {createLabRealtimeController}=await load('lab/lab-only/ai-realtime-session.js');const fake=fakeRealtime({endStream:true});
 const session=createLabRealtimeController({client:fake.client,now:()=>new Date(),createId:p=>p,onState:()=>{}});
 await session.open({instruction:'',turnDetection:'manual',audioOutputEnabled:false});await waitFor(()=>session.getState().phase==='interrupted','reader ended');
 const scope=session.getState().scope;await session.dispose();assert.deepEqual(fake.calls.close,[scope]);assert.equal(fake.calls.open.length,1);assert.equal(fake.calls.append.length,0);
});

test('Realtime lost Close reply recovers only from an owner terminal receipt',async()=>{
 const {createLabRealtimeController,labRealtimeSessionSummary}=await load('lab/lab-only/ai-realtime-session.js');
 const fake=fakeRealtime({endStream:true}),close=fake.client.close;let receipt,ownerLive=true,attempts=0;
 fake.client.close=async scope=>{attempts++;if(ownerLive){receipt=await close(scope);ownerLive=false;throw Error('reply lost after owner close');}return structuredClone(receipt);};
 const session=createLabRealtimeController({client:fake.client,now:()=>new Date(),createId:p=>p,onState:()=>{}});
 await session.open({instruction:'',turnDetection:'manual',audioOutputEnabled:false});await waitFor(()=>session.getState().phase==='interrupted','reader ended');
 const scope=session.getState().scope;
 await assert.rejects(session.close(),/reply lost/);assert.equal(ownerLive,false);assert.equal(session.getState().phase,'interrupted');assert.throws(()=>labRealtimeSessionSummary(session.getState()));
 await session.close();assert.equal(session.getState().phase,'closed');assert.equal(labRealtimeSessionSummary(session.getState()).ending,'closed');
 assert.deepEqual(fake.calls.close,[scope]);assert.equal(attempts,2);assert.equal(fake.calls.open.length,1);assert.equal(fake.calls.append.length,0);assert.equal(fake.calls.control.length,0);
});

for(const reasonCode of ['APP_SCOPE_FORBIDDEN','AI_REALTIME_SESSION_NOT_FOUND']){
 test('Realtime '+reasonCode+' alone cannot assert a closed owner',async()=>{
  const {createLabRealtimeController,labRealtimeSessionSummary}=await load('lab/lab-only/ai-realtime-session.js');
  const fake=fakeRealtime({endStream:true});fake.client.close=async()=>{throw Object.assign(Error(reasonCode),{reasonCode});};
  const session=createLabRealtimeController({client:fake.client,now:()=>new Date(),createId:p=>p,onState:()=>{}});
  await session.open({instruction:'',turnDetection:'manual',audioOutputEnabled:false});await waitFor(()=>session.getState().phase==='interrupted','reader ended');
  await assert.rejects(session.close());assert.equal(session.getState().phase,'interrupted');assert.throws(()=>labRealtimeSessionSummary(session.getState()));
 });
}


test('cloud reference upload errors identify session, file and cleanup actions', async () => {
  const { studioNonSuccessReasonUserMessage, studioNonSuccessReasonUserAction } = await load('ai-studio-core/non-success-presentation.js');
  const t = key => key;
  for (const [reasonCode, segment] of [['AI_MEDIA_STORAGE_NOT_CONFIGURED','mediaStorageMissing'], ['AI_MEDIA_STORAGE_AUTH_FAILED','mediaStorageCredentials'], ['AI_MEDIA_STORAGE_OPTION_UNSUPPORTED','mediaStorageFormat'], ['AI_MEDIA_STORAGE_UNAVAILABLE','mediaStorageUnavailable'], ['AI_MEDIA_STORAGE_CLEANUP_UNCONFIRMED','mediaStorageCleanup']]) {
    const diagnostics = { reasonCode };
    assert.equal(studioNonSuccessReasonUserMessage('runtime-call-failed',t,'video.generate',diagnostics), `NonSuccess.message.${segment}`);
    assert.equal(studioNonSuccessReasonUserAction('runtime-call-failed',t,'video.generate',diagnostics), `NonSuccess.action.${segment}`);
  }
});


test('continuous Lab sessions keep one input stream, explicit App context and final native audio usage', async () => {
  const { createLabRealtimeController, labRealtimeSessionSummary } = await load('lab/lab-only/ai-realtime-session.js');
  const fake = fakeRealtime({ events: [
    {type:'continuous-transcript',direction:'input',textDelta:'hello ',startMs:0,endMs:100},
    {type:'context-request',contextRequestId:'runtime-context',offsetMs:100},
    {type:'session-usage',usage:{audioSeconds:2.5,final:false}},
    {type:'session-usage',usage:{audioSeconds:4.8,final:false}},
  ] });
  const close=fake.client.close;
  fake.client.close=async scope=>({...await close(scope),usage:{audioSeconds:4.8,final:true},closure:{localResourcesReleased:true,providerSessionClosed:true}});
  let id=0;
  const session=createLabRealtimeController({client:fake.client,now:()=>new Date(),createId:prefix=>`${prefix}-${++id}`,onState:()=>{}});
  await session.open({interactionMode:'continuous',instruction:'Caller owns work.',turnDetection:'manual',audioOutputEnabled:true});
  assert.equal(fake.calls.open[0].interactionMode,'continuous');
  assert.equal('turnDetection' in fake.calls.open[0],false);
  await session.appendAudioFrame({inputTrackId:'capture-a',utteranceId:'old-utterance-a',frameSequence:'1',frame:Uint8Array.of(0,0)});
  await session.appendAudioFrame({inputTrackId:'capture-b',utteranceId:'old-utterance-b',frameSequence:'1',frame:Uint8Array.of(0,0)});
  assert.equal(fake.calls.append[0].input.inputTrackId,fake.calls.append[1].input.inputTrackId);
  assert.deepEqual(fake.calls.append.slice(0,2).map(value=>[value.input.utteranceId,value.input.frameSequence]),[['','1'],['','2']]);
  await waitFor(()=>session.getState().sessionUsage?.audioSeconds===4.8,'cumulative usage');
  assert.equal(session.getState().continuousTranscripts[0].textDelta,'hello ');
  assert.equal(fake.calls.control.length,0,'no fake commit or response start');
  await session.appendOwnerContext('App result','sanitized-result','runtime-context');
  assert.equal(fake.calls.append.at(-1).input.contextRequestId,'runtime-context');
  assert.equal(session.getState().contextRequests[0].replied,true);
  await assert.rejects(session.sendText('not a user-text transport'));
  await assert.rejects(session.ownerControl('start-response'));
  await session.ownerControl('mute-input');assert.equal(session.getState().inputMuted,true);
  await session.ownerControl('unmute-input');assert.equal(session.getState().inputMuted,false);
  await session.close();
  assert.deepEqual(labRealtimeSessionSummary(session.getState()).audioUsage,{audioSeconds:4.8,final:true});
});

test('a native completed continuous session is recorded as closed rather than failed', async () => {
  const { createLabRealtimeController, labRealtimeSessionSummary } = await load('lab/lab-only/ai-realtime-session.js');
  const fake = fakeRealtime();
  let opened;
  const open = fake.client.open;
  fake.client.open = async input => (opened = await open(input));
  fake.client.subscribe = async () => ({
    async *[Symbol.asyncIterator]() {
      await new Promise(resolve => setImmediate(resolve));
      yield { control: { ...opened.control, lifecycle: 'closed', terminalReason: 'completed' },
        event: { type: 'session-terminal', reasonCode: 'ACTION_EXECUTED', usage: { audioSeconds: 0, final: true }, closure:{localResourcesReleased:true,providerSessionClosed:true} } };
    },
    async cancel() {},
  });
  const session = createLabRealtimeController({ client: fake.client, now: () => new Date(), createId: prefix => prefix, onState: () => {} });
  await session.open({ interactionMode: 'continuous', instruction: '', audioOutputEnabled: true });
  await waitFor(() => session.getState().phase === 'closed', 'native completion');
  assert.equal(session.getState().terminalReason, 'completed');
  assert.equal(labRealtimeSessionSummary(session.getState()).ending, 'closed');
  assert.deepEqual(labRealtimeSessionSummary(session.getState()).audioUsage, { audioSeconds: 0, final: true });
  assert.equal(fake.calls.close.length, 0, 'a native completed session does not require another Close call');
});

test('untimed continuous interruption discards queued playback and records only local closure', async () => {
  const { createLabRealtimeController, labRealtimeSessionSummary } = await load('lab/lab-only/ai-realtime-session.js');
  const fake=fakeRealtime({events:[
    {type:'continuous-transcript',direction:'output',textDelta:' native untimed '},
    {type:'audio-frame',requestId:'',outputTrackId:'audio',frameSequence:'1',frame:new Uint8Array([1,0]),format:{codec:'pcm-s16le',sampleRateHz:24000,channelCount:1,frameDurationMs:20,maximumFrameBytes:960}},
    {type:'output-track',requestId:'',outputTrackId:'audio',lifecycle:'completed',reasonCode:''},
    {type:'continuous-interruption',outputTrackId:''},
  ]});
  let finishPlayback;
  const pendingPlayback=new Promise(resolve=>{finishPlayback=resolve;});
  const interrupted=[];
  const session=createLabRealtimeController({client:fake.client,now:()=>new Date(),createId:p=>p,onState:()=>{},playback:{
    async writeAudioFrame(){},async finishOutputTrack(){await pendingPlayback;},
    async interruptOutputTrack(input){interrupted.push(input.outputTrackId);finishPlayback();},async close(){finishPlayback();},
  }});
  await session.open({interactionMode:'continuous',instruction:'',audioOutputEnabled:true});
  await waitFor(()=>interrupted.length===1,'native interruption clears pending audio');
  assert.deepEqual(interrupted,['audio']);
  assert.equal(session.getState().continuousTranscripts[0].startMs,undefined);
  assert.equal(session.getState().continuousTranscripts[0].textDelta,' native untimed ');
  await session.close();
  const summary=labRealtimeSessionSummary(session.getState());
  assert.equal(summary.audioUsage,undefined);
  assert.deepEqual(summary.closure,{localResourcesReleased:true,providerSessionClosed:false});
});

test('Lab: studioNonSuccessDiagnostics captures structured ExecutionDiagnostic and audio.transcribe forwards localOnly and inputs[]', async () => {
  const { createNimiError } = await import('@nimiplatform/sdk/types');
  const { studioNonSuccessDiagnostics } = await load('ai-studio-core/runtime.js');
  const { studioVoiceRuntimeHandlers } = await load('studio-modules/studio-voice/runtime.js');

  const diagnostic = {
    layer: 'upstream_or_engine',
    dialect: 'openai.audio_transcriptions',
    field: 'local_only',
    upstreamStatus: 400,
    upstreamCode: 'unsupported_flag',
    upstreamMessage: 'local_only rejected by upstream',
    retryable: false,
  };
  const err = createNimiError({
    message: 'Transcription failed',
    reasonCode: 'AI_INPUT_INVALID',
    source: 'runtime',
    diagnostic,
  });
  const details = studioNonSuccessDiagnostics(err);
  assert.equal(details?.reasonCode, 'AI_INPUT_INVALID');
  assert.deepEqual(details?.diagnostic, diagnostic);

  const transcribeCalls = [];
  const result = await studioVoiceRuntimeHandlers['audio.transcribe']({
    capability: { id: 'audio.transcribe', label: 'Speech Transcribe' },
    prompt: 'https://example.com/sample.wav',
    scenarioId: 'scenario-asr-1',
    input: {
      parameters: { localOnly: true, mimeType: 'audio/wav' },
    },
    host: {
      appId: 'nimi.lab',
      surfaceId: 'lab.test',
      abortReason: 'aborted',
      client: { ai: {} },
      createScenarioJobClient: () => ({}),
      runners: {
        speechTranscribe: async (call) => {
          transcribeCalls.push(call);
          return {
            ok: true,
            message: 'ok',
            output: { text: 'hello world', jobId: 'job-1', jobStatus: 'completed', artifactCount: 0 },
            trace: { traceId: 'tr-asr-1' },
          };
        },
      },
      nonSuccess: () => { throw new Error('unexpected nonSuccess'); },
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.output.text, 'hello world');
  assert.equal(transcribeCalls.length, 1);
  assert.equal(transcribeCalls[0].localOnly, true);
  assert.deepEqual(transcribeCalls[0].inputs, [{ role: 'source', mediaKind: 'audio', ref: { httpsUrl: 'https://example.com/sample.wav' } }]);
  assert.equal(transcribeCalls[0].audioUrl, undefined);
  assert.equal(transcribeCalls[0].audio, undefined);
});

test('P1-C09c/d streaming failure preserves diagnostic/traceId/interruption and text.tools does not gate submit on CapabilityProfile', async () => {
  const { runLabCapability } = await load('lab/lab-runtime.js');
  const { labTextExchangeParameters } = await load('lab/lab-only/text-exchange.js');
  const diagnostic = {
    layer: 'dialect_surface',
    dialect: 'openai.responses',
    field: 'tools',
    upstreamStatus: 400,
    upstreamCode: 'unsupported_tool_mode',
    upstreamMessage: 'tools rejected on this model',
    retryable: false,
  };
  const interruption = { cause: 'upstream-error', resubmitDisposition: 'outcome-uncertain' };

  // text.tools allows submitting even when CapabilityProfile does not advertise the combination.
  assert.equal(
    labTextExchangeParameters.requiredInputIssue(
      { scenario: 'tool-call', delivery: 'stream' },
      {
        capabilityContract: 'text.generate',
        state: 'ready',
        capabilityProfile: {
          wireDialect: 'openai.responses',
          inputRoles: [],
          silentIgnoreFields: [],
          detail: { oneofKind: 'text', text: { supportsStreaming: true, acceptedAttachmentMimes: [] } },
        },
        resource: { oneofKind: 'cloud', cloud: { target: {} } },
        reasons: [],
      },
    ),
    undefined,
  );

  // Streaming failure in text.tools preserves traceId and diagnostic.
  const failedStream = fakeClient({
    streamTurn: () => [
      {
        type: 'failed',
        sequence: '1',
        traceId: 'trace-stream-fail-1',
        reasonCode: 'AI_TEXT_BEHAVIOR_UNSUPPORTED',
        actionHint: 'retry_without_tools',
        diagnostic,
        interruption,
      },
    ],
  });
  const toolsRes = await runLabCapability(
    { capabilityId: 'text.tools', prompt: 'Convert 10 cm.', parameters: { scenario: 'tool-call', delivery: 'stream' } },
    ready(failedStream.client),
  );
  assert.equal(toolsRes.ok, false);
  assert.equal(toolsRes.diagnostics?.traceId, 'trace-stream-fail-1');
  assert.deepEqual(toolsRes.diagnostics?.diagnostic, diagnostic);

  // Streaming failure in chat.stream also preserves traceId and diagnostic.
  const chatRes = await runLabCapability(
    { capabilityId: 'chat.stream', prompt: 'Hello stream' },
    ready(failedStream.client),
  );
  assert.equal(chatRes.ok, false);
  assert.equal(chatRes.diagnostics?.traceId, 'trace-stream-fail-1');
  assert.deepEqual(chatRes.diagnostics?.diagnostic, diagnostic);
});
