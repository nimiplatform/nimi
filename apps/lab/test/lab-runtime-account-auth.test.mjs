import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { buildWithTsc } from './tsc-build.mjs';

const root = path.resolve(import.meta.dirname, '..');

let buildDir = null;

function buildModule() {
  if (buildDir) return buildDir;
  mkdirSync(path.join(root, '.tmp'), { recursive: true });
  buildDir = mkdtempSync(path.join(root, '.tmp', 'runtime-account-auth-'));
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
    'src/shell/auth/runtime-platform.ts',
    'src/shell/local-app-runtime-platform.ts',
    'src/lab/lab-ai-config-store.ts',
    'src/lab/lab-runtime.ts',
  ], {
    cwd: root,
    stdio: 'pipe',
  });
  return buildDir;
}

async function importRuntimePlatform() {
  return import(pathToFileURL(path.join(buildModule(), 'shell/auth/runtime-platform.js')).href);
}

async function importLocalAppRuntimePlatform() {
  return import(pathToFileURL(path.join(buildModule(), 'shell/local-app-runtime-platform.js')).href);
}

async function importLabRuntime() {
  return import(pathToFileURL(path.join(buildModule(), 'lab/lab-runtime.js')).href);
}

function ownerUnavailable(command) {
  return Object.assign(new Error('Admitted App operation owner is unavailable'), {
    code: 'runtime-permission-denied',
    reasonCode: 'local-app-owner-unavailable',
    actionHint: 'refresh_local_app_runtime_projection',
    source: 'runtime',
    details: { command, retryable: false },
  });
}

test.after(() => {
  if (buildDir) rmSync(buildDir, { recursive: true, force: true });
});

test('Lab Electron lifecycle has no protected-session termination coupling', () => {
  const electronMain = readFileSync(path.join(root, 'src-electron/main.ts'), 'utf8');
  assert.doesNotMatch(electronMain, /onProtectedSessionFailure|supervised-host-reopen/u);
  assert.match(electronMain, /registerNimiElectronAppBridge\(\{/u);
  assert.match(electronMain, /await createMainWindow\(\)/u);
});

test('Lab Electron Host binds actual windows through the shared chrome host', () => {
  const electronMain = readFileSync(path.join(root, 'src-electron/main.ts'), 'utf8');
  // macOS edit shortcuts and Quit need application menu roles.
  assert.doesNotMatch(electronMain, /setApplicationMenu\(null\)/u);
  assert.match(electronMain, /createNimiElectronAppChromeHost\(\{/u);
  assert.match(electronMain, /chromeHost\.bindWindow\(window\)/u);
  assert.match(electronMain, /chromeHost,/u);
});

test('Lab local-app projection fails closed before a protected carrier is available', async () => {
  const runtimePlatform = await importRuntimePlatform();

  assert.equal(runtimePlatform.runtimeAccountLoginEnabled, false);
  const projection = await runtimePlatform.getRuntimePlatformProjection();
  assert.equal(projection.status, 'action-required');
  assert.equal(projection.mode, 'local-app');
  assert.equal(projection.reasonCode, 'renderer-standard-shell-host-unavailable');
  assert.equal(projection.actionHint, 'start_fixed_runtime_service');
  assert.equal('client' in projection, false);
  assert.equal('accountCaller' in projection, false);
  assert.equal('accountRuntime' in projection, false);
});

test('Lab presents typed unavailable posture without terminating its App carrier', async () => {
  const previousElectronTest = globalThis.__NIMI_ELECTRON_TEST__;
  const calls = [];
  globalThis.__NIMI_ELECTRON_TEST__ = {
    async invoke(command, payload) {
      calls.push({ command, payload });
      throw Object.assign(new Error('Protected App Access is unavailable'), {
        code: 'runtime-permission-denied',
        reasonCode: 'local-app-operation-unavailable',
        actionHint: 'refresh_local_app_runtime_projection',
        source: 'runtime',
        details: { command, retryable: true },
      });
    },
    listen() { return () => {}; },
  };
  try {
    const runtimePlatform = await importRuntimePlatform();
    runtimePlatform.clearRuntimePlatformProjection();
    const projection = await runtimePlatform.getRuntimePlatformProjection();
    assert.deepEqual(projection, {
      status: 'action-required',
      mode: 'local-app',
      reasonCode: 'local-app-operation-unavailable',
      actionHint: 'wait_for_app_access_admission',
      message: 'Protected App Access is unavailable until Runtime admits a fresh access session.',
      messageKey: 'Auth.runtime.messages.operationUnavailable',
    });
    assert.deepEqual(calls, [
      { command: 'nimi.shell.localApp.sessionStatus', payload: {} },
    ]);
  } finally {
    if (previousElectronTest === undefined) delete globalThis.__NIMI_ELECTRON_TEST__;
    else globalThis.__NIMI_ELECTRON_TEST__ = previousElectronTest;
  }
});

test('Lab names a signed-out account without reporting carrier distrust', async () => {
  const previousElectronTest = globalThis.__NIMI_ELECTRON_TEST__;
  globalThis.__NIMI_ELECTRON_TEST__ = {
    async invoke(command) {
      throw Object.assign(new Error('Runtime account is not authenticated'), {
        code: 'runtime-unauthenticated',
        reasonCode: 'runtime-unauthenticated',
        actionHint: 'open_request_empty_local_app_session',
        source: 'runtime',
        details: { command, retryable: false },
      });
    },
    listen() { return () => {}; },
  };
  try {
    const runtimePlatform = await importRuntimePlatform();
    runtimePlatform.clearRuntimePlatformProjection();
    const projection = await runtimePlatform.getRuntimePlatformProjection();
    assert.deepEqual(projection, {
      status: 'action-required',
      mode: 'local-app',
      reasonCode: 'runtime-unauthenticated',
      actionHint: 'sign_in_to_nimi_desktop',
      message: 'No Nimi account is signed in. Sign in through Nimi Desktop, then retry.',
      messageKey: 'Auth.runtime.messages.unauthenticated',
    });
    assert.doesNotMatch(projection.message, /untrusted|carrier|machine/iu);
  } finally {
    if (previousElectronTest === undefined) delete globalThis.__NIMI_ELECTRON_TEST__;
    else globalThis.__NIMI_ELECTRON_TEST__ = previousElectronTest;
  }
});

test('Lab preserves a bound identity session without treating it as App Access', async () => {
  const previousElectronTest = globalThis.__NIMI_ELECTRON_TEST__;
  const calls = [];
  globalThis.__NIMI_ELECTRON_TEST__ = {
    async invoke(command, payload) {
      calls.push({ command, payload });
      assert.equal(command, 'nimi.shell.localApp.sessionStatus');
      return {
        state: 'ready',
        reasonCode: 'action-executed',
        retryable: false,
        currentUser: {
          state: 'ready',
          value: { handle: '@halliday', displayName: 'Halliday', avatarUrl: null },
          reasonCode: 'action-executed',
          retryable: false,
        },
      };
    },
    listen() { return () => {}; },
  };
  try {
    const runtimePlatform = await importRuntimePlatform();
    runtimePlatform.clearRuntimePlatformProjection();
    const projection = await runtimePlatform.getRuntimePlatformProjection();
    assert.equal(projection.status, 'ready');
    assert.equal(projection.mode, 'local-app');
    assert.deepEqual(projection.localAppSession, {
      mode: 'local-app',
      state: 'session-bound',
      sessionBound: true,
      reasonCode: 'action-executed',
      actionHint: 'continue_local_app_session',
      retryable: false,
    });
    assert.deepEqual(calls, [{ command: 'nimi.shell.localApp.sessionStatus', payload: {} }]);
  } finally {
    if (previousElectronTest === undefined) delete globalThis.__NIMI_ELECTRON_TEST__;
    else globalThis.__NIMI_ELECTRON_TEST__ = previousElectronTest;
  }
});

test('Lab app-private storage reaches typed ingress and preserves owner-unavailable', async () => {
  const previousElectronTest = globalThis.__NIMI_ELECTRON_TEST__;
  const calls = [];
  globalThis.__NIMI_ELECTRON_TEST__ = {
    async invoke(command, payload) {
      calls.push({ command, payload });
      throw ownerUnavailable(command);
    },
    listen() { return () => {}; },
  };
  try {
    const { getLabLocalAppClient } = await importLocalAppRuntimePlatform();
    assert.equal(getLabLocalAppClient(), getLabLocalAppClient());

    await assert.rejects(
      getLabLocalAppClient().storage.writeJson('settings/profile.json', { theme: 'calm' }),
      (error) => {
        assert.equal(error?.code, 'runtime-permission-denied');
        assert.equal(error?.reasonCode, 'local-app-owner-unavailable');
        return true;
      },
    );
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.command, 'nimi.shell.storage.writeJson');
  } finally {
    if (previousElectronTest === undefined) delete globalThis.__NIMI_ELECTRON_TEST__;
    else globalThis.__NIMI_ELECTRON_TEST__ = previousElectronTest;
  }
});

test('Lab reports typed owner unavailability after protected ingress', async () => {
  const previousElectronTest = globalThis.__NIMI_ELECTRON_TEST__;
  const calls = [];
  globalThis.__NIMI_ELECTRON_TEST__ = {
    async invoke(command, payload) {
      calls.push({ command, payload });
      if (command === 'nimi.shell.localApp.sessionStatus') {
        return {
          state: 'ready',
          reasonCode: 'action-executed',
          retryable: false,
          currentUser: {
            state: 'ready',
            value: { handle: '@halliday', displayName: 'Halliday', avatarUrl: null },
            reasonCode: 'action-executed',
            retryable: false,
          },
        };
      }
      throw ownerUnavailable(command);
    },
    listen() { return () => {}; },
  };
  try {
    const runtimePlatform = await importRuntimePlatform();
    const { runLabCapability } = await importLabRuntime();
    runtimePlatform.clearRuntimePlatformProjection();

    const result = await runLabCapability({
      capabilityId: 'text.generate',
      prompt: 'Write an acceptance note.',
      parameters: { temperature: 0.7, topP: 0.9, maxTokens: 1024 },
    });

    assert.equal(result.ok, false);
    assert.equal(result.reason, 'runtime-call-failed');
    assert.match(result.message, /owner is unavailable/u);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0], { command: 'nimi.shell.localApp.sessionStatus', payload: {} });
    assert.equal(calls[1]?.command, 'nimi.shell.localApp.textGenerateCandidate');
  } finally {
    if (previousElectronTest === undefined) delete globalThis.__NIMI_ELECTRON_TEST__;
    else globalThis.__NIMI_ELECTRON_TEST__ = previousElectronTest;
  }
});

function readyRuntimeDependencies(client, overrides = {}) {
  return {
    async getRuntimeProjection() { return { status: 'ready', mode: 'local-app' }; },
    getLocalAppClient() { return client; },
    ...overrides,
  };
}

function fakeLocalAppClient(overrides = {}) {
  const adoptedAssetMetadata = new Map();
  const assetBodies = new Map();
  const recoveryDocuments = new Map();
  let latestJob;
  const sha256Of = (bytes) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
  const unavailable = (name) => async () => {
    throw Object.assign(new Error(`${name} was not configured by this test.`), {
      reasonCode: 'TEST_METHOD_UNAVAILABLE',
    });
  };
  const readRecoveryEntries = (capability) => {
    const prefix = `studio/recovery/${capability}/`;
    return [...adoptedAssetMetadata.keys()]
      .filter((key) => key.startsWith(prefix))
      .map((key) => JSON.parse(new TextDecoder().decode(assetBodies.get(key))))
      .filter((entry) => entry.state !== 'rejected')
      .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.clientSubmissionId.localeCompare(b.clientSubmissionId));
  };
  const seedRecoveryEntry = (capability, entry) => {
    const normalized = { id: entry.clientSubmissionId, state: entry.result ? 'completed' : entry.jobId ? 'acknowledged' : 'pending', ...entry };
    const relativePath = `studio/recovery/${capability}/${encodeURIComponent(normalized.id)}.json`;
    const bytes = new TextEncoder().encode(JSON.stringify(normalized));
    adoptedAssetMetadata.set(relativePath, { relativePath, mediaType: 'application/json', sizeBytes: bytes.byteLength, sha256: sha256Of(bytes) });
    assetBodies.set(relativePath, bytes);
  };
  return {
    adoptedAssetMetadata,
    assetBodies,
    readRecoveryEntries,
    seedRecoveryEntry,
    ai: {
      text: {
        generateCandidate: overrides.generateCandidate ?? unavailable('text.generateCandidate'),
        streamTurn: overrides.streamTurn ?? unavailable('text.streamTurn'),
      },
      scenario: {
        execute: overrides.executeScenario ?? unavailable('scenario.execute'),
      },
      scenarioJobs: {
        submit: overrides.submitScenarioJob ?? unavailable('scenarioJobs.submit'),
        get: async (...args) => { const response = await (overrides.getScenarioJob ?? unavailable('scenarioJobs.get'))(...args); return latestJob ? { ...response, job: latestJob } : response; },
        subscribe: async (...args) => { const upstream = await (overrides.subscribeScenarioJob ?? unavailable('scenarioJobs.subscribe'))(...args); return { async *[Symbol.asyncIterator]() { for await (const event of upstream) { latestJob = event.job; yield event; } }, cancel: () => upstream.cancel() }; },
        cancel: overrides.cancelScenarioJob ?? unavailable('scenarioJobs.cancel'),
      },
      artifacts: {
        read: overrides.readArtifact ?? unavailable('artifacts.read'),
        upload: overrides.uploadArtifact ?? unavailable('artifacts.upload'),
      },
      voiceAssets: {
        list: overrides.listVoiceAssets ?? unavailable('voiceAssets.list'),
      },
    },
    storage: {
      async readJson(key) { if (!recoveryDocuments.has(key)) throw { code: 'not-found' }; return { value: structuredClone(recoveryDocuments.get(key)) }; },
      async writeJson(key, value) { recoveryDocuments.set(key, structuredClone(value)); return { value }; },
      assets: {
        async list({ prefix = '' } = {}) { return { assets: [...adoptedAssetMetadata.values()].filter(asset => asset.relativePath.startsWith(prefix)).map(asset => structuredClone(asset)), nextCursor: '' }; },
        async read({ relativePath }) {
          const asset = await this.stat(relativePath);
          const bytes = assetBodies.get(relativePath) ?? new Uint8Array(asset.sizeBytes);
          return { asset, range: { offset: 0, length: bytes.byteLength, totalSize: bytes.byteLength }, body: (async function* () { yield bytes; })() };
        },
        adoptArtifact: async input => {
          const metadata = await (overrides.adoptArtifact ?? unavailable('storage.assets.adoptArtifact'))(input);
          adoptedAssetMetadata.set(metadata.relativePath, structuredClone(metadata));
          return metadata;
        },
        stat: async path => {
          if (!adoptedAssetMetadata.has(path)) throw Object.assign(new Error('missing test asset'), { code: 'not-found' });
          return structuredClone(adoptedAssetMetadata.get(path));
        },
        write: async input => {
          if (overrides.writeAsset) return overrides.writeAsset(input);
          const bytes = input.body instanceof Uint8Array ? new Uint8Array(input.body) : new TextEncoder().encode(String(input.body));
          const existing = adoptedAssetMetadata.get(input.relativePath);
          if (input.expectedSha256 !== undefined) {
            if (existing?.sha256 !== input.expectedSha256) {
              throw Object.assign(new Error('asset cas conflict'), { reasonCode: 'APP_STORAGE_CONFLICT' });
            }
          } else if (input.overwrite === false && existing) {
            throw Object.assign(new Error('asset exists'), { reasonCode: 'APP_STORAGE_CONFLICT' });
          }
          const metadata = { relativePath: input.relativePath, mediaType: input.mediaType, sizeBytes: bytes.byteLength, sha256: sha256Of(bytes) };
          adoptedAssetMetadata.set(input.relativePath, metadata);
          assetBodies.set(input.relativePath, bytes);
          return structuredClone(metadata);
        },
        remove: async path => {
          if (overrides.removeAsset) return overrides.removeAsset(path);
          assetBodies.delete(path);
          return { removed: adoptedAssetMetadata.delete(path) };
        },
      },
    },
  };
}

function localTextSubscription(events) {
  return {
    async *[Symbol.asyncIterator]() {
      for (const event of events) yield event;
    },
    async cancel() {},
  };
}

function localScenarioJobSubscription(events) {
  return {
    async *[Symbol.asyncIterator]() {
      for (const event of events) yield event;
    },
    async cancel() {},
  };
}

function localVoiceJob(status, source, overrides = {}) {
  return {
    jobId: `job-${source}`,
    scenarioType: 'voice-create',
    status,
    progressPercent: status === 'completed' ? 100 : 0,
    progressCurrentStep: status === 'completed' ? 1 : 0,
    progressTotalSteps: 1,
    reasonCode: '',
    reasonDetail: '',
    artifacts: [],
    traceId: `trace-${source}`,
    createdAt: null,
    updatedAt: null,
    ...overrides,
  };
}

function localVoiceAsset(source) {
  return {
    voiceAssetId: `voice-${source}`,
    creationSource: source,
    status: 'active',
    createdAt: null,
    updatedAt: null,
    expiresAt: null,
  };
}

function artifactRunnerSuccess(capabilityId, mimeType, previewUrl, previewSource = 'inline-bytes') {
  const artifact = {
    artifactId: `artifact:${capabilityId}`,
    mimeType,
    ...(previewUrl ? { previewUrl } : {}),
    previewSource,
    ...(capabilityId === 'music.generate' ? { sha256: 'a'.repeat(64), sizeBytes: 33 * 1024 * 1024 } : {}),
  };
  return {
    ok: true,
    capabilityId,
    message: `${capabilityId} completed`,
    output: {
      kind: capabilityId === 'music.generate' ? 'music-artifacts' : 'test-artifacts',
      ...(capabilityId === 'music.generate' ? { generation: { mixArtifactId: artifact.artifactId, termination: 'budget-limit', audioInfo: { sampleRateHz: 44100, channels: 2, frameCount: 882000, durationMs: 20000 } } } : {}),
      jobId: `job:${capabilityId}`,
      jobStatus: 'COMPLETED',
      artifactCount: 1,
      firstArtifact: artifact,
      artifacts: [artifact],
    },
    trace: { traceId: `trace:${capabilityId}` },
  };
}

test('Lab first-frame video requires its image URL before submitting a Job', async () => {
  const { runLabCapability } = await importLabRuntime();
  let calls = 0;
  for (const firstFrameImageUrl of [undefined, '', '   ']) {
    const result = await runLabCapability({ capabilityId: 'video.generate', prompt: 'Animate this scene',
      parameters: { mode: 'i2v-first-frame', ...(firstFrameImageUrl !== undefined ? { firstFrameImageUrl } : {}) },
    }, readyRuntimeDependencies(fakeLocalAppClient(), { runners: {
      async videoGenerate() { calls++; throw new Error('missing first frame reached submission'); },
    } }));
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'input-invalid');
    assert.match(result.message, /首帧|first-frame|videoFirstFrameRequired/u);
  }
  assert.equal(calls, 0);
});

const MEDIA_HAPPY_CASES = [
  ['image.generate', 'imageGenerate', 'image/png', 'data:image/png;base64,AQ=='],
  ['video.generate', 'videoGenerate', 'video/mp4', 'data:video/mp4;base64,AQ=='],
  ['music.generate', 'musicGenerate', 'audio/wav', 'data:audio/wav;base64,AQ=='],
  ['audio.synthesize', 'speechSynthesize', 'audio/mpeg', 'data:audio/mpeg;base64,AQ=='],
];

for (const [capabilityId, runnerName, mimeType, previewUrl, firstFrameCase] of [...MEDIA_HAPPY_CASES, [...MEDIA_HAPPY_CASES.find((entry) => entry[0] === 'video.generate'), true]]) {
  test(`Lab ${capabilityId}${firstFrameCase ? " first-frame URL" : ""} assembles the Local App Scenario Job adapter and projects artifact preview`, async () => {
    const { runLabCapability } = await importLabRuntime();
    const adoptionCalls = [];
    const client = fakeLocalAppClient({
      async adoptArtifact(input) {
        adoptionCalls.push(input);
        const extension = new Map([
          ['image/png', '.png'], ['video/mp4', '.mp4'], ['audio/wav', '.wav'], ['audio/mpeg', '.mp3'],
        ]).get(mimeType) ?? '.bin';
        return {
          relativePath: input.relativePath.replace(/\.asset$/u, extension),
          mediaType: mimeType,
          sizeBytes: 33 * 1024 * 1024,
          sha256: `sha256:${'a'.repeat(64)}`,
          createdAt: '2026-08-09T00:00:00.000Z',
          updatedAt: '2026-08-09T00:00:00.000Z',
        };
      },
    });
    if (capabilityId === 'music.generate') {
      client.aiConfig = {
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
                  lyricsMode: 'required',
                  maxDurationSeconds: 180,
                  defaultDurationSeconds: 20,
                  supportsSeed: true,
                  supportsInstrumental: false,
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
    }
    const jobClient = { marker: `job-client:${capabilityId}` };
    const calls = [];
    const parameters = capabilityId === 'image.generate'
      ? { negativePrompt: 'no fog', count: 2, size: '768x512', seed: 0, aspectRatio: '3:2', quality: 'hd', style: 'natural', referenceImageArtifactId: 'artifact-reference', mask: 'https://example.test/mask.png' }
      : capabilityId === 'video.generate'
        ? { ...(firstFrameCase ? { mode: 'i2v-first-frame', firstFrameImageUrl: 'https://example.test/first-frame.png' } : { mode: 'i2v-reference', referenceArtifactId: 'artifact-reference' }), negativePrompt: 'no shake', resolution: '720p', frames: 49, seed: 0, generateAudio: false, ratio: '16:9', durationSeconds: 2, fps: 24, cameraFixed: false, watermark: true, draft: false, returnLastFrame: true, serviceTier: 'standard', executionExpiresAfterSeconds: 60 }
        : capabilityId === 'music.generate'
          ? { lyrics: '[Verse]\nCity lights are waking.' }
          : { voiceKind: 'preset', voicePreset: 'voice-preset', language: 'en', audioFormat: 'mp3', sampleRateHz: 0, speed: 0, pitch: 0, volume: 0, emotion: 'calm', timingMode: 'word' };
    const result = await runLabCapability({ capabilityId, prompt: `run ${capabilityId}`, scenarioId: 'scenario-1', parameters }, readyRuntimeDependencies(client, {
      createScenarioJobClient(ai) {
        if (capabilityId === 'music.generate') { assert.equal(ai.artifacts, client.ai.artifacts); assert.notEqual(ai.scenarioJobs.submit, client.ai.scenarioJobs.submit); }
        else assert.equal(ai, client.ai);
        return jobClient;
      },
      runners: {
        async [runnerName](input) {
          calls.push(input);
          assert.equal(input.runtime.ai.marker, jobClient.marker);
          assert.equal(input.appId, 'nimi.lab');
          assert.equal(input.scenarioId, 'scenario-1');
          return artifactRunnerSuccess(capabilityId, mimeType, previewUrl);
        },
      },
    }));

    assert.equal(result.ok, true, result.message);
    assert.equal(result.output.kind, 'artifacts');
    assert.equal(result.output.firstArtifact.mediaType, mimeType);
    assert.equal(result.output.firstArtifact.sizeBytes, 33 * 1024 * 1024);
    assert.equal(result.output.firstArtifact.sha256, `sha256:${'a'.repeat(64)}`);
    const extension = new Map([
      ['image/png', 'png'], ['video/mp4', 'mp4'], ['audio/wav', 'wav'], ['audio/mpeg', 'mp3'],
    ]).get(mimeType) ?? 'bin';
    const musicDirectory = '/result';
    assert.match(result.output.firstArtifact.relativePath, new RegExp(`^media/${capabilityId.replaceAll('.', '-')}/[0-9a-f]{64}${musicDirectory}\\.${extension}$`, 'u'));
    assert.equal(result.output.firstArtifact.previewSource, 'managed-asset');
    assert.equal('artifactId' in result.output.firstArtifact, false);
    assert.equal('url' in result.output.firstArtifact, false);
    assert.equal(adoptionCalls.length, 1);
    assert.equal(adoptionCalls[0].artifactId, `artifact:${capabilityId}`);
    assert.match(adoptionCalls[0].relativePath, new RegExp(`^media/${capabilityId.replaceAll('.', '-')}/[0-9a-f]{64}${musicDirectory}\\.asset$`, 'u'));
    assert.equal(adoptionCalls[0].overwrite, false);
    assert.equal(calls.length, 1);
    if (capabilityId === 'image.generate') {
      assert.equal(calls[0].negativePrompt, 'no fog');
      assert.equal(calls[0].count, 2);
      assert.equal(calls[0].seed, 0);
      assert.deepEqual(calls[0].inputs, [
        { role: 'reference', mediaKind: 'image', ref: { artifactId: 'artifact-reference' } },
        { role: 'mask', mediaKind: 'image', ref: { httpsUrl: 'https://example.test/mask.png' } },
      ]);
    } else if (capabilityId === 'video.generate') {
      assert.equal(calls[0].mode, firstFrameCase ? 'i2v-first-frame' : 'i2v-reference');
      assert.deepEqual(calls[0].inputs, firstFrameCase
        ? [{ role: 'first_frame', mediaKind: 'image', ref: { httpsUrl: 'https://example.test/first-frame.png' } }]
        : [{ role: 'reference', mediaKind: 'image', ref: { artifactId: 'artifact-reference' } }]);
      assert.deepEqual(calls[0].options, {
        resolution: '720p', ratio: '16:9', durationSeconds: 2, frames: 49, fps: 24, seed: 0,
        cameraFixed: false, watermark: true, generateAudio: false, draft: false,
        returnLastFrame: true,
      });
    } else if (capabilityId === 'music.generate') {
      assert.equal(calls[0].prompt, 'run music.generate');
      assert.equal(calls[0].lyrics, '[Verse]\nCity lights are waking.');
      assert.equal(result.output.musicGeneration.termination, 'budget-limit');
      const recovery = client.readRecoveryEntries('music.generate');
      assert.equal(recovery.length, 1);
      assert.equal(recovery[0].result.musicGeneration.mixRelativePath, result.output.firstArtifact.relativePath);
    } else {
      assert.deepEqual(calls[0].voiceRef, { kind: 'preset_voice_id', presetVoiceId: 'voice-preset' });
      assert.equal(calls[0].sampleRateHz, 0);
      assert.equal(calls[0].speed, 0);
      assert.equal(calls[0].pitch, 0);
      assert.equal(calls[0].volume, 0);
      assert.equal(calls[0].timingMode, 'word');
    }
  });
}

test('Lab adopts every returned video artifact including the requested last frame', async () => {
  const { runLabCapability } = await importLabRuntime();
  const adoptionCalls = [];
  const client = fakeLocalAppClient({
    async adoptArtifact(input) {
      adoptionCalls.push(input);
      const lastFrame = input.artifactId === 'artifact:last-frame';
      return {
        relativePath: input.relativePath,
        mediaType: lastFrame ? 'image/png' : 'video/mp4',
        sizeBytes: lastFrame ? 2048 : 4096,
        sha256: `sha256:${lastFrame ? 'b' : 'a'}`.padEnd(71, lastFrame ? 'b' : 'a'),
        createdAt: '2026-08-09T00:00:00.000Z',
        updatedAt: '2026-08-09T00:00:00.000Z',
      };
    },
  });
  const videoArtifact = {
    artifactId: 'artifact:video',
    mimeType: 'video/mp4',
    previewSource: 'metadata-only',
  };
  const lastFrameArtifact = {
    artifactId: 'artifact:last-frame',
    mimeType: 'image/png',
    previewSource: 'metadata-only',
  };
  const result = await runLabCapability({
    capabilityId: 'video.generate',
    prompt: 'ocean wave',
    parameters: { returnLastFrame: true },
  }, readyRuntimeDependencies(client, {
    createScenarioJobClient() { return { marker: 'job-client:video.generate' }; },
    runners: {
      async videoGenerate() {
        return {
          ok: true,
          capabilityId: 'video.generate',
          message: 'video.generate completed',
          output: {
            kind: 'video-artifacts',
            jobId: 'job:video-with-last-frame',
            jobStatus: 'COMPLETED',
            artifactCount: 2,
            firstArtifact: videoArtifact,
            artifacts: [videoArtifact, lastFrameArtifact],
          },
        };
      },
    },
  }));

  assert.equal(result.ok, true, result.message);
  assert.equal(result.output.kind, 'artifacts');
  assert.equal(result.output.artifacts.length, 2);
  assert.deepEqual(result.output.artifacts.map((artifact) => artifact.mediaType), ['video/mp4', 'image/png']);
  assert.equal(result.output.firstArtifact.relativePath, result.output.artifacts[0].relativePath);
  assert.equal(new Set(result.output.artifacts.map((artifact) => artifact.relativePath)).size, 2);
  assert.deepEqual(adoptionCalls.map((call) => call.artifactId), ['artifact:video', 'artifact:last-frame']);
});

test('Lab forwards the user cancellation signal to the video ScenarioJob runner', async () => {
  const { runLabCapability } = await importLabRuntime();
  const controller = new AbortController();
  let capturedSignal;
  let capturedAbortReason;
  const client = fakeLocalAppClient({
    async adoptArtifact(input) {
      return {
        relativePath: input.relativePath,
        mediaType: 'video/mp4',
        sizeBytes: 1,
        sha256: `sha256:${'a'.repeat(64)}`,
        createdAt: '2026-08-18T00:00:00.000Z',
        updatedAt: '2026-08-18T00:00:00.000Z',
      };
    },
  });
  const result = await runLabCapability({
    capabilityId: 'video.generate',
    prompt: 'cancel this video',
    signal: controller.signal,
  }, readyRuntimeDependencies(client, {
    createScenarioJobClient() { return { marker: 'job-client:video.generate' }; },
    runners: {
      async videoGenerate(input) {
        capturedSignal = input.signal;
        capturedAbortReason = input.abortReason;
        return artifactRunnerSuccess('video.generate', 'video/mp4', 'data:video/mp4;base64,AQ==');
      },
    },
  }));

  assert.equal(result.ok, true, result.message);
  assert.equal(capturedSignal, controller.signal);
  assert.equal(capturedAbortReason, 'lab-user-canceled');
});

test('Lab preserves caller-local operation-aborted without fabricating a Runtime cancellation', async () => {
  const { runLabCapability } = await importLabRuntime();
  const client = fakeLocalAppClient();
  const result = await runLabCapability({
    capabilityId: 'video.generate',
    prompt: 'cancel this video',
  }, readyRuntimeDependencies(client, {
    createScenarioJobClient() { return { marker: 'job-client:video.generate' }; },
    runners: {
      async videoGenerate() {
        return {
          ok: false,
          capabilityId: 'video.generate',
          reason: 'operation-aborted',
          message: 'The caller stopped waiting before Runtime confirmed a terminal state.',
        };
      },
    },
  }));

  assert.equal(result.ok, false);
  assert.equal(result.reason, 'operation-aborted');
  assert.notEqual(result.reason, 'runtime-canceled');
});

test('Locate preserves typed input rejection through the Local App bridge', async () => {
  const { runLabCapability } = await importLabRuntime();
  for (const reasonCode of ['ai-input-invalid', 'AI_INPUT_INVALID']) {
    const client = fakeLocalAppClient({
      async uploadArtifact() { return { artifactId:'image-1', sizeBytes:3, mimeType:'image/png' }; },
      async adoptArtifact(input) { return { relativePath: input.relativePath.replace('.asset', '.png'), sizeBytes: 3, mediaType: 'image/png', sha256: 'sha256:' + 'a'.repeat(64) }; },
      async submitScenarioJob() { throw Object.assign(new Error(reasonCode), { reasonCode }); },
    });
    const result = await runLabCapability({
      capabilityId:'vision.locate', prompt:'the button',
      attachments:[{id:'image-1',kind:'image',mimeType:'image/png',dataUrl:'data:image/png;base64,AQID'}],
    }, readyRuntimeDependencies(client));
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'input-invalid');
    assert.equal(result.diagnostics.reasonCode, 'AI_INPUT_INVALID');
  }
});

test('Lab embedding SDK input rejection asks for correction and keeps its diagnostics', async () => {
  const { runLabCapability } = await importLabRuntime();
  const client = fakeLocalAppClient({
    async executeScenario() {
      throw Object.assign(new Error('text embed dimensions is invalid'), {
        reasonCode: 'SDK_LOCAL_APP_INPUT_INVALID', source: 'sdk', retryable: false,
      });
    },
  });
  const result = await runLabCapability({
    capabilityId: 'text.embed', prompt: 'hello', parameters: { dimensions: 0 },
  }, readyRuntimeDependencies(client));
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'input-invalid');
  assert.deepEqual(result.diagnostics, {
    reasonCode: 'SDK_LOCAL_APP_INPUT_INVALID', source: 'sdk', retryable: false,
  });
  assert.equal(result.jobId, undefined);
});

for (const phase of ['before-upload', 'during-upload', 'upload-rejected']) {
  test(`Locate ${phase} cancellation stays caller-local and never submits a Job`, async () => {
    const { runLabCapability } = await importLabRuntime();
    const controller = new AbortController();
    const started = Promise.withResolvers();
    const uploaded = Promise.withResolvers();
    let uploads = 0;
    let submissions = 0;
    const client = fakeLocalAppClient({
      uploadArtifact() { uploads++; started.resolve(); return uploaded.promise; },
      async submitScenarioJob() { submissions++; throw new Error('must not submit after cancellation'); },
    });
    if (phase === 'before-upload') controller.abort('studio-user-canceled');
    const pending = runLabCapability({
      capabilityId: 'vision.locate', prompt: 'the button', signal: controller.signal,
      attachments: [{ id:'image-1', kind:'image', mimeType:'image/png', dataUrl:'data:image/png;base64,AQID' }],
    }, readyRuntimeDependencies(client));
    if (phase !== 'before-upload') {
      await started.promise;
      controller.abort('studio-user-canceled');
      if (phase === 'upload-rejected') uploaded.reject(new Error('upload stopped'));
      else uploaded.resolve({ artifactId:'image-1', sizeBytes:3, mimeType:'image/png' });
    }
    const result = await pending;
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'operation-aborted');
    assert.equal(uploads, phase === 'before-upload' ? 0 : 1);
    assert.equal(submissions, 0);
  });
}

test('Lab removes already adopted artifacts when a later artifact adoption fails', async () => {
  const { runLabCapability } = await importLabRuntime();
  const adoptionCalls = [];
  const removalCalls = [];
  const client = fakeLocalAppClient({
    async adoptArtifact(input) {
      adoptionCalls.push(input);
      if (input.artifactId === 'artifact:last-frame') throw new Error('last-frame adoption unavailable');
      return {
        relativePath: input.relativePath,
        mediaType: 'video/mp4',
        sizeBytes: 4096,
        sha256: `sha256:${'a'.repeat(64)}`,
        createdAt: '2026-08-09T00:00:00.000Z',
        updatedAt: '2026-08-09T00:00:00.000Z',
      };
    },
    async removeAsset(relativePath) {
      removalCalls.push(relativePath);
      return { removed: true };
    },
  });
  const result = await runLabCapability({
    capabilityId: 'video.generate',
    prompt: 'ocean wave',
    parameters: { returnLastFrame: true },
  }, readyRuntimeDependencies(client, {
    createScenarioJobClient() { return { marker: 'job-client:video.generate' }; },
    runners: {
      async videoGenerate() {
        return {
          ok: true,
          capabilityId: 'video.generate',
          message: 'video.generate completed',
          output: {
            kind: 'video-artifacts',
            jobId: 'job:video-partial-adoption',
            jobStatus: 'COMPLETED',
            artifactCount: 2,
            firstArtifact: { artifactId: 'artifact:video', mimeType: 'video/mp4', previewSource: 'metadata-only' },
            artifacts: [
              { artifactId: 'artifact:video', mimeType: 'video/mp4', previewSource: 'metadata-only' },
              { artifactId: 'artifact:last-frame', mimeType: 'image/png', previewSource: 'metadata-only' },
            ],
          },
        };
      },
    },
  }));

  assert.equal(result.ok, false);
  assert.equal(result.reason, 'runtime-call-failed');
  assert.deepEqual(adoptionCalls.map((call) => call.artifactId), ['artifact:video', 'artifact:last-frame']);
  assert.deepEqual(removalCalls, [adoptionCalls[0].relativePath]);
});

test('Lab adopts metadata-only video without reading the source artifact body', async () => {
  const { runLabCapability } = await importLabRuntime();
  let readCalls = 0;
  const client = fakeLocalAppClient({
    async readArtifact() {
      readCalls += 1;
      throw new Error('source artifact body must not be read');
    },
    async adoptArtifact(input) {
      return {
        relativePath: input.relativePath,
        mediaType: 'video/mp4',
        sizeBytes: 35 * 1024 * 1024,
        sha256: `sha256:${'b'.repeat(64)}`,
        createdAt: '2026-08-09T00:00:00.000Z',
        updatedAt: '2026-08-09T00:00:00.000Z',
      };
    },
  });
  const result = await runLabCapability({
    capabilityId: 'video.generate',
    prompt: 'ocean wave',
  }, readyRuntimeDependencies(client, {
    createScenarioJobClient() { return { marker: 'job-client:video.generate' }; },
    runners: {
      async videoGenerate() {
        return artifactRunnerSuccess('video.generate', 'video/mp4', undefined, 'metadata-only');
      },
    },
  }));

  assert.equal(result.ok, true, result.message);
  assert.equal(result.output.kind, 'artifacts');
  assert.equal(result.output.firstArtifact.previewSource, 'managed-asset');
  assert.equal(result.output.firstArtifact.sizeBytes, 35 * 1024 * 1024);
  assert.equal(result.output.firstArtifact.mediaType, 'video/mp4');
  assert.equal(readCalls, 0);
});

test('Lab reports non-success when adoption fails and never falls back to artifact read', async () => {
  const { runLabCapability } = await importLabRuntime();
  let readCalls = 0;
  const client = fakeLocalAppClient({
    async readArtifact() { readCalls += 1; },
    async adoptArtifact() { throw new Error('adoption unavailable'); },
  });
  const result = await runLabCapability({
    capabilityId: 'video.generate',
    prompt: 'ocean wave',
  }, readyRuntimeDependencies(client, {
    createScenarioJobClient() { return { marker: 'job-client:video.generate' }; },
    runners: {
      async videoGenerate() {
        return artifactRunnerSuccess('video.generate', 'video/mp4', undefined, 'metadata-only');
      },
    },
  }));

  assert.equal(result.ok, false);
  assert.equal(result.reason, 'runtime-call-failed');
  assert.equal(readCalls, 0);
});

test('Lab text.generate projects the protected Local App candidate happy path without sampling fallbacks', async () => {
  const { runLabCapability } = await importLabRuntime();
  const calls = [];
  const client = fakeLocalAppClient({
    async generateCandidate(input) {
      calls.push(input);
      return { text: 'generated text', finishReason: 'stop', traceId: 'trace-text' };
    },
  });
  const result = await runLabCapability({ capabilityId: 'text.generate', prompt: 'hello' }, readyRuntimeDependencies(client));
  assert.deepEqual(calls, [{ messages: [{ role: 'user', text: 'hello' }] }]);
  assert.deepEqual(result.output, { kind: 'text', text: 'generated text', finishReason: 'stop', streamed: false });
  assert.equal(result.trace.traceId, 'trace-text');
});

test('Lab text.generate uploads one image and sends ordered text plus owned artifact reference', async () => {
  const { runLabCapability } = await importLabRuntime();
  const calls = [];
  const bytes = Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]);
  const dataUrl = `data:image/jpeg;base64,${Buffer.from(bytes).toString('base64')}`;
  const client = fakeLocalAppClient({
    async uploadArtifact(input) {
      calls.push(['upload', input]);
      return { artifactId: 'owned-image-1' };
    },
    async executeScenario(input) {
      calls.push(['execute', input]);
      return { traceId: 'trace-image-text', output: {
        type: 'text-generate', finishReason: 'stop',
        items: [{ type: 'text', text: 'Two cats are beside a remote control.' }],
      } };
    },
    async writeAsset(input) {
      calls.push(['write', input]);
      return { relativePath: input.relativePath, sizeBytes: bytes.byteLength, sha256: `sha256:${'a'.repeat(64)}` };
    },
    async generateCandidate() { throw new Error('image request used the text-only candidate'); },
  });
  const result = await runLabCapability({
    capabilityId: 'text.generate',
    prompt: 'Describe the image.',
    attachments: [{ id: 'selected-image', kind: 'image', name: 'cats.jpg', mimeType: 'image/jpeg', dataUrl }],
  }, readyRuntimeDependencies(client));
  assert.equal(result.ok, true, result.message);
  assert.deepEqual(calls[0], ['upload', { bytes, mimeType: 'image/jpeg' }]);
  assert.deepEqual(calls[1], ['execute', {
    type: 'text-generate',
    messages: [{ role: 'user', text: '', parts: [
      { type: 'text', text: 'Describe the image.' },
      { type: 'artifact-ref', artifactId: 'owned-image-1', mediaType: 'image/jpeg', displayName: 'cats.jpg' },
    ] }],
  }]);
  assert.match(calls[2][1].relativePath, /^studio\/text-generate-inputs\/[0-9a-f-]+\.jpg$/u);
  assert.deepEqual(calls[2][1].body, bytes);
  assert.equal(calls[2][1].mediaType, 'image/jpeg');
  assert.equal(calls[2][1].overwrite, false);
  assert.deepEqual(result.output, {
    kind: 'text', text: 'Two cats are beside a remote control.', finishReason: 'stop', streamed: false,
    sourceImage: {
      relativePath: calls[2][1].relativePath, mediaType: 'image/jpeg', sizeBytes: bytes.byteLength,
      sha256: `sha256:${'a'.repeat(64)}`, displayName: 'cats.jpg', previewSource: 'managed-asset',
    },
  });
  assert.equal(result.trace.traceId, 'trace-image-text');
});

test('Lab image-assisted text forwards cancellation and never saves a late result', async () => {
  const { runLabCapability } = await importLabRuntime();
  for (const abortDuring of ['execution', 'storage']) {
    const controller = new AbortController();
    let receivedSignal;
    let writes = 0;
    const removed = [];
    const client = fakeLocalAppClient({
      async uploadArtifact() { return { artifactId: 'owned-image-cancel' }; },
      async executeScenario(_input, options) {
        receivedSignal = options?.signal;
        if (abortDuring === 'execution') controller.abort();
        return { output: { type: 'text-generate', finishReason: 'stop', items: [{ type: 'text', text: 'Late answer.' }] } };
      },
      async writeAsset(input) {
        writes += 1;
        controller.abort();
        return { relativePath: input.relativePath, sizeBytes: 4, sha256: `sha256:${'a'.repeat(64)}` };
      },
      async removeAsset(relativePath) { removed.push(relativePath); return { removed: true }; },
    });
    const result = await runLabCapability({
      capabilityId: 'text.generate', prompt: 'Describe the image.', signal: controller.signal,
      attachments: [{ id: 'image', kind: 'image', name: 'cats.jpg', mimeType: 'image/jpeg', dataUrl: 'data:image/jpeg;base64,/9j/2Q==' }],
    }, readyRuntimeDependencies(client));
    assert.equal(receivedSignal, controller.signal, 'the real owner call must receive cancellation');
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'operation-aborted');
    assert.equal(writes, abortDuring === 'storage' ? 1 : 0);
    assert.equal(removed.length, writes, 'a source saved across cancellation must be removed');
  }
});

test('Lab preserves actual image-generated text when saving the source image fails', async () => {
  const { runLabCapability } = await importLabRuntime();
  const bytes = Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]);
  const client = fakeLocalAppClient({
    async uploadArtifact() { return { artifactId: 'owned-image-2' }; },
    async executeScenario() { return { traceId: 'trace-image-unsaved', output: {
      type: 'text-generate', finishReason: 'stop', items: [{ type: 'text', text: 'Two cats.' }],
    } }; },
    async writeAsset() { throw new Error('storage unavailable'); },
  });
  const result = await runLabCapability({
    capabilityId: 'text.generate', prompt: 'Describe the image.',
    attachments: [{ id: 'selected-image', kind: 'image', name: 'cats.jpg', mimeType: 'image/jpeg',
      dataUrl: `data:image/jpeg;base64,${Buffer.from(bytes).toString('base64')}` }],
  }, readyRuntimeDependencies(client));
  assert.equal(result.ok, true, result.message);
  assert.deepEqual(result.output, { kind: 'text', text: 'Two cats.', finishReason: 'stop', streamed: false });
  assert.match(result.message, /source media|原媒体/u);
});

test('Lab image-assisted text skips opaque reasoning continuity and still requires one text answer', async () => {
  const { runLabCapability } = await importLabRuntime();
  const carrier = { type: 'reasoning-continuity', carrier: { kind: 'anthropic.messages.thinking', version: 1, payload: Uint8Array.from([1, 2, 3]) } };
  const run = (items) => runLabCapability({
    capabilityId: 'text.generate', prompt: 'Describe the image.',
    attachments: [{ id: 'image', kind: 'image', name: 'cats.jpg', mimeType: 'image/jpeg', dataUrl: 'data:image/jpeg;base64,/9j/2Q==' }],
  }, readyRuntimeDependencies(fakeLocalAppClient({
    async uploadArtifact() { return { artifactId: 'owned-image-thinking' }; },
    async executeScenario() { return { traceId: 'trace-image-thinking', output: { type: 'text-generate', finishReason: 'stop', items } }; },
    async writeAsset(input) { return { relativePath: input.relativePath, sizeBytes: 4, sha256: `sha256:${'a'.repeat(64)}` }; },
  })));
  const answered = await run([carrier, { type: 'text', text: 'Two cats and two remotes.' }]);
  assert.equal(answered.ok, true, answered.message);
  assert.equal(answered.output.text, 'Two cats and two remotes.');
  for (const items of [
    [carrier],
    [carrier, { type: 'text', text: 'One.' }, { type: 'text', text: 'Two.' }],
    [carrier, { type: 'tool-call', toolCall: { id: 'call-1', name: 'lookup', arguments: {} } }],
  ]) {
    const result = await run(items);
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'runtime-call-failed');
  }
});

test('Lab text.generate rejects unsupported image formats before upload and saves PNG/WebP/GIF with matching extensions', async () => {
  const { runLabCapability } = await importLabRuntime();
  let uploads = 0;
  const rejectClient = fakeLocalAppClient({ async uploadArtifact() { uploads += 1; throw new Error('unreachable'); } });
  const rejected = await runLabCapability({
    capabilityId: 'text.generate', prompt: 'Describe the image.',
    attachments: [{ id: 'image', kind: 'image', name: 'image.bmp', mimeType: 'image/bmp', dataUrl: 'data:image/bmp;base64,AQID' }],
  }, readyRuntimeDependencies(rejectClient));
  assert.equal(rejected.ok, false);
  assert.equal(rejected.reason, 'input-invalid');
  assert.equal(uploads, 0);

  for (const [mimeType, ext] of [['image/png', 'png'], ['image/webp', 'webp'], ['image/gif', 'gif']]) {
    const writes = [];
    const client = fakeLocalAppClient({
      async uploadArtifact(input) { assert.equal(input.mimeType, mimeType); return { artifactId: `owned-${ext}` }; },
      async executeScenario(input) {
        assert.equal(input.messages[0].parts[1].mediaType, mimeType);
        return { output: { type: 'text-generate', finishReason: 'stop', items: [{ type: 'text', text: `ok ${ext}` }] } };
      },
      async writeAsset(input) {
        writes.push(input);
        return { relativePath: input.relativePath, sizeBytes: input.body.byteLength, sha256: `sha256:${'a'.repeat(64)}` };
      },
    });
    const ok = await runLabCapability({
      capabilityId: 'text.generate', prompt: 'Describe the image.',
      attachments: [{ id: `img-${ext}`, kind: 'image', name: `sample.${ext}`, mimeType, dataUrl: `data:${mimeType};base64,AQID` }],
    }, readyRuntimeDependencies(client));
    assert.equal(ok.ok, true, ok.message);
    assert.match(writes[0].relativePath, new RegExp(`\\.${ext}$`, 'u'));
    assert.equal(ok.output.sourceImage.mediaType, mimeType);
  }
});

test('Lab text.generate uploads owned audio and saves its original input beside the answer', async () => {
  const { runLabCapability } = await importLabRuntime();
  const wave = Buffer.alloc(76);
  wave.write('RIFF'); wave.writeUInt32LE(68,4); wave.write('WAVEfmt ',8); wave.writeUInt32LE(16,16);
  wave.writeUInt16LE(1,20);wave.writeUInt16LE(1,22);wave.writeUInt32LE(16000,24);wave.writeUInt32LE(32000,28);wave.writeUInt16LE(2,32);wave.writeUInt16LE(16,34);wave.write('data',36);wave.writeUInt32LE(32,40);
  const calls=[];
  const client=fakeLocalAppClient({
    async uploadArtifact(input){calls.push(['upload',input]);return {artifactId:'owned-audio'};},
    async executeScenario(input){calls.push(['execute',input]);return {output:{type:'text-generate',finishReason:'stop',items:[{type:'text',text:'The model answer.'}]}};},
    async writeAsset(input){calls.push(['write',input]);return {relativePath:input.relativePath,sizeBytes:wave.length,sha256:`sha256:${'a'.repeat(64)}`};},
    async generateCandidate(){throw Error('media used text-only candidate');},
  });
  const result=await runLabCapability({capabilityId:'text.generate',prompt:'Describe this recording.',attachments:[{id:'audio',kind:'audio',name:'speech.wav',mimeType:'audio/wav',dataUrl:`data:audio/wav;base64,${wave.toString('base64')}`}]},readyRuntimeDependencies(client));
  assert.equal(result.ok,true);
  assert.equal(calls[0][1].mimeType,'audio/wav');
  assert.deepEqual(calls[1][1].messages[0].parts,[{type:'text',text:'Describe this recording.'},{type:'artifact-ref',artifactId:'owned-audio',mediaType:'audio/wav',displayName:'speech.wav'}]);
  assert.match(calls[2][1].relativePath,/\.wav$/u);
  assert.equal(result.output.sourceImage.mediaType,'audio/wav');
  assert.deepEqual(Buffer.from(calls[2][1].body),wave);
});

test('Lab text.generate preserves only the exact foreground parameter set including explicit zero values', async () => {
  const { runLabCapability } = await importLabRuntime();
  const calls = [];
  const client = fakeLocalAppClient({
    async generateCandidate(input) {
      calls.push(input);
      return { text: 'generated text', finishReason: 'stop' };
    },
  });
  await runLabCapability({
    capabilityId: 'text.generate',
    prompt: 'hello',
    parameters: { temperature: 0, topP: 0, maxTokens: 0, topK: 0, presencePenalty: 0, frequencyPenalty: 0, stop: ['END'], seed: 0 },
  }, readyRuntimeDependencies(client));
  assert.deepEqual(calls[0], {
    messages: [{ role: 'user', text: 'hello' }],
    temperature: 0, topP: 0, maxTokens: 0,
  });
});

test('Lab chat.stream runs the Kit streaming face and forwards accumulated partials', async () => {
  const { runLabCapability } = await importLabRuntime();
  const streamInputs = [];
  const partials = [];
  const client = fakeLocalAppClient({
    async streamTurn(input) {
      streamInputs.push(input);
      return localTextSubscription([
        { type: 'delta', sequence: '1', traceId: 'trace-stream', text: 'hello ' },
        { type: 'reasoning-continuity', sequence: '2', traceId: 'trace-stream', itemIndex: 1,
          carrier: { kind: 'test.opaque', version: 1, payload: [1, 2] } },
        { type: 'delta', sequence: '3', traceId: 'trace-stream', text: 'world' },
        { type: 'completed', sequence: '4', traceId: 'trace-stream', finishReason: 'stop' },
      ]);
    },
  });
  const result = await runLabCapability({
    capabilityId: 'chat.stream',
    prompt: 'say hello',
    scenarioId: 'chat-1',
    onPartial(value) { partials.push(value); },
    parameters: { temperature: 0, topP: 0, maxTokens: 0, topK: 0, presencePenalty: 0, frequencyPenalty: 0, stop: ['END'], seed: 0 },
  }, readyRuntimeDependencies(client));

  assert.equal(result.ok, true, result.message);
  assert.deepEqual(result.output, { kind: 'text', text: 'hello world', finishReason: 'stop', streamed: true });
  assert.deepEqual(partials, ['hello ', 'hello world']);
  assert.equal(streamInputs[0].messages.at(-1).text, 'say hello');
  assert.deepEqual({ ...streamInputs[0], messages: undefined }, {
    messages: undefined,
    temperature: 0, topP: 0, maxTokens: 0, topK: 0,
    presencePenalty: 0, frequencyPenalty: 0, stop: ['END'], seed: 0,
  });
});

test('Lab chat.stream preserves cancellation when the subscription ends after a partial', async () => {
  const { runLabCapability } = await importLabRuntime();
  const controller = new AbortController();
  const partials = [];
  let cancelCalls = 0;
  const client = fakeLocalAppClient({
    async streamTurn() {
      let finish;
      const ended = new Promise((resolve) => { finish = resolve; });
      return {
        async *[Symbol.asyncIterator]() {
          yield { type: 'delta', sequence: '1', traceId: 'trace-cancel', text: 'partial text' };
          await ended;
        },
        async cancel() { cancelCalls += 1; finish(); },
      };
    },
  });
  const result = await runLabCapability({
    capabilityId: 'chat.stream', prompt: 'keep streaming', signal: controller.signal,
    onPartial(value) { partials.push(value); controller.abort('lab-user-canceled'); },
  }, readyRuntimeDependencies(client));
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'operation-aborted');
  assert.equal(result.diagnostics.reasonCode, 'OPERATION_ABORTED');
  assert.deepEqual(partials, ['partial text']);
  assert.equal(cancelCalls, 1);
});

test('Lab chat.stream forwards the caller cancellation signal to the Kit streaming face', async () => {
  const { runLabCapability } = await importLabRuntime();
  const controller = new AbortController();
  let capturedSignal;
  const result = await runLabCapability({
    capabilityId: 'chat.stream',
    prompt: 'keep streaming',
    scenarioId: 'chat-cancel-1',
    signal: controller.signal,
  }, readyRuntimeDependencies(fakeLocalAppClient(), {
    runners: {
      async aiConsume(input) {
        capturedSignal = input.signal;
        return {
          ok: false,
          capabilityId: 'chat.stream',
          reason: 'operation-aborted',
          message: 'stream canceled',
          error: Object.assign(new Error('stream canceled'), { reasonCode: 'OPERATION_ABORTED' }),
        };
      },
    },
  }));

  assert.equal(capturedSignal, controller.signal);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'operation-aborted');
});

test('Lab text.embed executes the closed Local App scenario face and keeps the embedding space', async () => {
  const { runLabCapability } = await importLabRuntime();
  const calls = [];
  const client = fakeLocalAppClient({
    async executeScenario(spec) {
      calls.push(spec);
      return { output: { type: 'text-embed', vectors: [[0.1, 0.2, 0.3], [0.4, 0.5, 0.6], [0.7, 0.8, 0.9]], spaceId: 'local:embed-space-a', usage: { promptTokens: 7, completionTokens: 0, totalTokens: 7 } }, traceId: 'trace-embed' };
    },
  });
  const result = await runLabCapability({
    capabilityId: 'text.embed',
    prompt: 'embed me',
    parameters: { inputs: ['first', ' second '], dimensions: 3, purpose: 'retrieval-query' },
  }, readyRuntimeDependencies(client));
  assert.deepEqual(calls, [{ type: 'text-embed', inputs: ['embed me', 'first', 'second'], dimensions: 3, purpose: 'retrieval-query' }]);
  assert.deepEqual(result.output, { kind: 'embedding', vectorCount: 3, dimensions: 3, spaceId: 'local:embed-space-a', sample: [0.1, 0.2, 0.3], totalTokens: 7 });
});

test('Lab text.embed keeps equal-dimension results from different spaces apart and rejects a missing space', async () => {
  const { runLabCapability } = await importLabRuntime();
  const run = async (spaceId) => runLabCapability({ capabilityId: 'text.embed', prompt: 'same text' }, readyRuntimeDependencies(fakeLocalAppClient({
    async executeScenario() {
      return { output: { type: 'text-embed', vectors: [[1, 0, 0]], ...(spaceId === undefined ? {} : { spaceId }) }, traceId: 'trace' };
    },
  })));
  const first = await run('cloud:space-a');
  const second = await run('local:space-b');
  assert.equal(first.output.dimensions, second.output.dimensions);
  assert.notEqual(first.output.spaceId, second.output.spaceId);
  const missing = await run(undefined);
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, 'runtime-call-failed');
  assert.match(missing.message, /omitted its embedding space/u);
});

test('Lab audio.transcribe supplies inferred MIME and projects the Kit transcript', async () => {
  const { runLabCapability } = await importLabRuntime();
  const client = fakeLocalAppClient();
  const jobClient = { marker: 'transcribe-job-client' };
  const calls = [];
  const result = await runLabCapability({
    capabilityId: 'audio.transcribe',
    prompt: 'https://example.test/sample.wav',
    scenarioId: 'stt-1',
  }, readyRuntimeDependencies(client, {
    createScenarioJobClient() { return jobClient; },
    runners: {
      async speechTranscribe(input) {
        calls.push(input);
        return {
          ok: true,
          capabilityId: 'audio.transcribe',
          message: 'transcribed',
          output: { kind: 'transcript', text: 'hello audio', jobId: 'job-stt', jobStatus: 'COMPLETED', artifactCount: 1,
            transcription: { status: 'transcribed', text: 'hello audio', language: 'en', words: [
              { text: 'hello', startSeconds: 0.1, endSeconds: 0.6 }, { text: 'audio', startSeconds: 0.7, endSeconds: 1.2 },
            ] } },
          trace: { traceId: 'trace-stt' },
        };
      },
    },
  }));
  assert.equal(calls[0].runtime.ai.marker, jobClient.marker);
  assert.deepEqual(calls[0].inputs, [{ role: 'source', mediaKind: 'audio', ref: { httpsUrl: 'https://example.test/sample.wav' } }]);
  assert.equal(calls[0].audioUrl, undefined);
  assert.equal(calls[0].audio, undefined);
  assert.equal(calls[0].mimeType, 'audio/wav');
  assert.deepEqual(result.output, { kind: 'transcript', text: 'hello audio', jobId: 'job-stt', jobState: 'COMPLETED', artifactCount: 1,
    transcription: { status: 'transcribed', text: 'hello audio', language: 'en', words: [
      { text: 'hello', startSeconds: 0.1, endSeconds: 0.6 }, { text: 'audio', startSeconds: 0.7, endSeconds: 1.2 },
    ] } });
});

test('Lab audio.transcribe uploads local audio to unified artifact_id and forwards complete transcription parameters', async () => {
  const { runLabCapability } = await importLabRuntime();
  const uploads = [];
  const client = fakeLocalAppClient({
    async uploadArtifact(input) {
      uploads.push(input);
      return { artifactId: 'artifact-stt-1', sizeBytes: input.bytes.byteLength, mimeType: input.mimeType };
    },
  });
  const calls = [];
  const bytes = new Uint8Array([1, 2, 3]);
  const result = await runLabCapability({
    capabilityId: 'audio.transcribe',
    prompt: '',
    scenarioId: 'stt-bytes',
    parameters: {
      audioFile: { name: 'sample.wav', mimeType: 'audio/wav', sizeBytes: bytes.byteLength, bytes },
      mimeType: 'audio/wav', language: 'zh', timestamps: false, diarization: true,
      speakerCount: 0, prompt: 'names', responseFormat: 'verbose_json',
    },
  }, readyRuntimeDependencies(client, {
    createScenarioJobClient() { return {}; },
    runners: {
      async speechTranscribe(input) {
        calls.push(input);
        return {
          ok: true, capabilityId: 'audio.transcribe', message: 'transcribed',
          output: { kind: 'transcript', text: 'hello', jobId: 'job', jobStatus: 'COMPLETED', artifactCount: 0 },
        };
      },
    },
  }));
  assert.equal(result.ok, true, result.message);
  assert.equal(uploads.length, 1);
  assert.deepEqual(uploads[0], { bytes, mimeType: 'audio/wav' });
  assert.equal(calls[0].audio, undefined);
  assert.deepEqual(calls[0].inputs, [{ role: 'source', mediaKind: 'audio', ref: { artifactId: 'artifact-stt-1' } }]);
  assert.equal(calls[0].mimeType, 'audio/wav');
  assert.equal(calls[0].timestamps, false);
  assert.equal(calls[0].diarization, true);
  assert.equal(calls[0].speakerCount, 0);
  assert.equal(calls[0].prompt, 'names');
  assert.equal(calls[0].responseFormat, 'verbose_json');
});

test('Lab audio.transcribe rejects empty file bytes before submitting a Job', async () => {
  const { runLabCapability } = await importLabRuntime();
  let submissions = 0;
  const result = await runLabCapability({
    capabilityId: 'audio.transcribe',
    prompt: '',
    parameters: {
      audioFile: { name: 'empty.wav', mimeType: 'audio/wav', sizeBytes: 0, bytes: new Uint8Array() },
    },
  }, readyRuntimeDependencies(fakeLocalAppClient(), {
    runners: { async speechTranscribe() { submissions++; } },
  }));
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'input-invalid');
  assert.equal(submissions, 0);
});

test('Lab voice.create uploads reference audio to unified artifact_id, waits for the Job, and verifies the VoiceAsset catalog projection', async () => {
  const { runLabCapability } = await importLabRuntime();
  const source = 'reference-audio';
  const asset = localVoiceAsset(source);
  const submitted = localVoiceJob('submitted', source);
  const completed = localVoiceJob('completed', source);
  const calls = [];
  const client = fakeLocalAppClient({
    async uploadArtifact(input) {
      calls.push(['upload', input]);
      return { artifactId: 'artifact-voice-ref-1', sizeBytes: input.bytes.byteLength, mimeType: input.mimeType };
    },
    async submitScenarioJob(spec) {
      calls.push(['submit', spec]);
      return { job: submitted };
    },
    async subscribeScenarioJob(jobId) {
      calls.push(['subscribe', jobId]);
      return localScenarioJobSubscription([{ eventType: 'completed', sequence: '1', traceId: completed.traceId, timestamp: null, job: completed }]);
    },
    async getScenarioJob(jobId) {
      calls.push(['get', jobId]);
      return {
        job: completed,
        asset,
        voiceReference: { kind: 'voice_asset_id', voiceAssetId: asset.voiceAssetId },
      };
    },
    async listVoiceAssets(input) {
      calls.push(['list', input]);
      return { assets: [asset], nextPageToken: '' };
    },
  });
  const bytes = new Uint8Array([1, 2, 3]);
  const result = await runLabCapability({
    capabilityId: 'voice.create',
    prompt: '你好，欢迎来到 Nimi。',
    parameters: {
      creationSource: source,
      referenceAudioFile: { name: 'reference.wav', mimeType: 'audio/wav', sizeBytes: bytes.byteLength, bytes },
      languageHints: 'zh, en',
      preferredName: 'Nimi reference voice',
    },
  }, readyRuntimeDependencies(client));
  assert.equal(result.ok, true, result.message);
  assert.deepEqual(calls[0], ['upload', { bytes: new Uint8Array([1, 2, 3]), mimeType: 'audio/wav' }]);
  assert.deepEqual(calls[1], ['submit', {
    type: 'voice-create',
    creationSource: source,
    inputs: [{ role: 'reference', mediaKind: 'audio', ref: { artifactId: 'artifact-voice-ref-1' } }],
    languageHints: ['zh', 'en'],
    preferredName: 'Nimi reference voice',
    text: '你好，欢迎来到 Nimi。',
  }]);
  assert.deepEqual(calls.slice(2), [['get', submitted.jobId], ['subscribe', submitted.jobId], ['list', { pageSize: 100, pageToken: '' }]]);
  assert.deepEqual(result.output, {
    kind: 'voice-asset', jobId: completed.jobId, jobState: 'completed', voiceAssetId: asset.voiceAssetId,
    creationSource: source, assetStatus: 'active', voiceReference: { kind: 'voice_asset_id', voiceAssetId: asset.voiceAssetId },
  });
  assert.equal(result.trace.traceId, completed.traceId);
});

test('Lab voice.create submits a text description through the same canonical contract', async () => {
  const { runLabCapability } = await importLabRuntime();
  const source = 'text-description';
  const asset = localVoiceAsset(source);
  const completed = localVoiceJob('completed', source);
  const submitted = localVoiceJob('submitted', source);
  const calls = [];
  const client = fakeLocalAppClient({
    async submitScenarioJob(spec) {
      calls.push(['submit', spec]);
      return { job: submitted };
    },
    async subscribeScenarioJob(jobId) {
      calls.push(['subscribe', jobId]);
      return localScenarioJobSubscription([{ eventType: 'completed', sequence: '1', traceId: completed.traceId, timestamp: null, job: completed }]);
    },
    async getScenarioJob(jobId) {
      calls.push(['get', jobId]);
      return {
        job: completed,
        asset,
        voiceReference: { kind: 'voice_asset_id', voiceAssetId: asset.voiceAssetId },
      };
    },
    async listVoiceAssets(input) {
      calls.push(['list', input]);
      return { assets: [asset], nextPageToken: '' };
    },
  });
  const result = await runLabCapability({
    capabilityId: 'voice.create',
    prompt: 'Warm, clear Mandarin female voice with a calm and friendly delivery.',
    parameters: {
      creationSource: source,
      previewText: '你好，我是 Nimi。',
      language: 'zh',
      preferredName: 'Nimi designed voice',
    },
  }, readyRuntimeDependencies(client));
  assert.equal(result.ok, true, result.message);
  assert.deepEqual(calls, [
    ['submit', {
      type: 'voice-create',
      creationSource: source,
      instructionText: 'Warm, clear Mandarin female voice with a calm and friendly delivery.',
      previewText: '你好，我是 Nimi。',
      language: 'zh',
      preferredName: 'Nimi designed voice',
    }],
    ['get', completed.jobId],
    ['subscribe', completed.jobId],
    ['list', { pageSize: 100, pageToken: '' }],
  ]);
  assert.equal(result.output.kind, 'voice-asset');
  assert.equal(result.output.voiceAssetId, asset.voiceAssetId);
  assert.equal(result.output.creationSource, source);
});

test('Lab voice.create reports an observation error without inventing a terminal state', async () => {
  const { runLabCapability } = await importLabRuntime();
  const source = 'text-description';
  const submitted = localVoiceJob('submitted', source);
  const running = localVoiceJob('running', source);
  let gets = 0;
  const client = fakeLocalAppClient({
    async submitScenarioJob() { return { job: submitted }; },
    async subscribeScenarioJob() {
      return localScenarioJobSubscription([{ eventType: 'running', sequence: '1', traceId: running.traceId, timestamp: null, job: running }]);
    },
    async getScenarioJob() {
      gets += 1;
      throw new Error('terminal lookup unavailable');
    },
  });
  const result = await runLabCapability({
    capabilityId: 'voice.create',
    prompt: 'Warm, clear Mandarin voice.',
    parameters: { creationSource: source, previewText: '你好', language: 'zh', preferredName: 'Nimi voice' },
  }, readyRuntimeDependencies(client));
  assert.equal(result.ok, false);
  assert.equal(gets, 1);
  assert.equal(result.reason, 'runtime-call-failed');
  assert.match(result.message, /terminal lookup unavailable/i);
  assert.equal(result.jobId, submitted.jobId);
});

for (const status of ['failed', 'canceled', 'timeout']) {
  test(`Lab voice.create preserves the ${status} terminal reason from the required complete Get`, async () => {
    const { runLabCapability } = await importLabRuntime();
    const source = 'text-description';
    const submitted = localVoiceJob('submitted', source);
    const reasonCode = status === 'canceled'
      ? 'ACTION_EXECUTED'
      : status === 'timeout'
        ? 'AI_PROVIDER_TIMEOUT'
        : 'AI_PROVIDER_INTERNAL';
    const terminal = localVoiceJob(status, source, {
      reasonCode,
      reasonDetail: `voice terminal ${status}`,
    });
    let gets = 0;
    const client = fakeLocalAppClient({
      async submitScenarioJob() { return { job: submitted }; },
      async subscribeScenarioJob() {
        return localScenarioJobSubscription([{
          eventType: status,
          sequence: '1',
          traceId: terminal.traceId,
          timestamp: null,
          job: terminal,
        }]);
      },
      async getScenarioJob() {
        gets += 1;
        return { job: terminal, asset: null, voiceReference: null };
      },
    });
    const result = await runLabCapability({
      capabilityId: 'voice.create',
      prompt: 'Warm, clear Mandarin voice.',
      parameters: { creationSource: source, previewText: '你好', language: 'zh', preferredName: 'Nimi voice' },
    }, readyRuntimeDependencies(client));
    assert.equal(result.ok, false);
    assert.equal(result.reason, status === 'canceled'
      ? 'runtime-canceled'
      : status === 'timeout'
        ? 'runtime-timeout'
        : 'runtime-call-failed');
    assert.equal(gets, 1);
    assert.match(result.message, new RegExp(`voice terminal ${status}`, 'u'));
    assert.match(result.message, new RegExp(reasonCode, 'u'));
  });
}

test('Lab speech.bundle runs the Kit voice catalog over the Local App list client', async () => {
  const { runLabCapability } = await importLabRuntime();
  const calls = [];
  const client = fakeLocalAppClient({
    async listVoiceAssets(input) {
      calls.push(input);
      return {
        assets: [{ voiceAssetId: 'voice-1', creationSource: 'reference-audio', status: 'active', createdAt: null, updatedAt: null, expiresAt: null }],
        nextPageToken: '',
      };
    },
  });
  const result = await runLabCapability({ capabilityId: 'speech.bundle', prompt: '' }, readyRuntimeDependencies(client));
  assert.equal(result.ok, true, result.message);
  assert.deepEqual(calls, [{ pageSize: 100, pageToken: '' }]);
  assert.deepEqual(result.output, {
    kind: 'voice-catalog',
    voiceCount: 1,
    sample: [{ voiceId: 'voice-1', creationSource: 'REFERENCE_AUDIO', status: 'ACTIVE' }],
  });
});

const TYPED_FAILURE_CASES = [
  {
    capabilityId: 'text.generate',
    prompt: 'hello',
    expectedReason: 'runtime-call-failed',
    client: () => fakeLocalAppClient({
      async generateCandidate() { throw Object.assign(new Error('text failed'), { reasonCode: 'TEXT_FAILED' }); },
    }),
  },
  {
    capabilityId: 'chat.stream',
    prompt: 'hello',
    expectedReason: 'runtime-call-failed',
    client: () => fakeLocalAppClient({
      async streamTurn() {
        return localTextSubscription([{ type: 'failed', sequence: '1', traceId: 'trace', reasonCode: 'STREAM_FAILED', actionHint: 'retry stream' }]);
      },
    }),
  },
  {
    capabilityId: 'text.embed',
    prompt: 'hello',
    expectedReason: 'runtime-call-failed',
    client: () => fakeLocalAppClient({
      async executeScenario() { throw Object.assign(new Error('embed failed'), { reasonCode: 'EMBED_FAILED' }); },
    }),
  },
  { capabilityId: 'image.generate', prompt: 'image', expectedReason: 'input-invalid', runnerName: 'imageGenerate' },
  { capabilityId: 'video.generate', prompt: 'video', expectedReason: 'runtime-timeout', runnerName: 'videoGenerate' },
  { capabilityId: 'audio.synthesize', prompt: 'speech', expectedReason: 'principal-unauthorized', runnerName: 'speechSynthesize' },
  { capabilityId: 'audio.transcribe', prompt: 'https://example.test/audio.wav', expectedReason: 'runtime-call-failed', runnerName: 'speechTranscribe' },
  {
    capabilityId: 'voice.create',
    prompt: 'voice description',
    parameters: { creationSource: 'text-description' },
    expectedReason: 'runtime-call-failed',
    client: () => fakeLocalAppClient({
      async submitScenarioJob() { throw Object.assign(new Error('voice create failed'), { reasonCode: 'VOICE_CREATE_FAILED' }); },
    }),
  },
  {
    capabilityId: 'speech.bundle',
    prompt: '',
    expectedReason: 'runtime-call-failed',
    client: () => fakeLocalAppClient({
      async listVoiceAssets() { throw Object.assign(new Error('catalog failed'), { reasonCode: 'CATALOG_FAILED' }); },
    }),
  },
];

for (const failureCase of TYPED_FAILURE_CASES) {
  test(`Lab ${failureCase.capabilityId} preserves a typed failure projection`, async () => {
    const { runLabCapability } = await importLabRuntime();
    const client = failureCase.client?.() ?? fakeLocalAppClient();
    const runner = async () => ({
      ok: false,
      capabilityId: failureCase.capabilityId,
      reason: failureCase.expectedReason,
      message: `${failureCase.capabilityId} typed failure`,
      error: {
        reasonCode: 'TYPED_FAILURE',
        actionHint: 'inspect_typed_failure',
        traceId: 'trace-typed-failure',
        retryable: true,
        source: 'runtime',
      },
    });
    const dependencies = readyRuntimeDependencies(client, failureCase.runnerName ? {
      createScenarioJobClient() { return {}; },
      runners: { [failureCase.runnerName]: runner },
    } : {});
    const result = await runLabCapability({ capabilityId: failureCase.capabilityId, prompt: failureCase.prompt, parameters: failureCase.parameters }, dependencies);
    assert.equal(result.ok, false);
    assert.equal(result.reason, failureCase.expectedReason);
    assert.match(result.message, /failed|failure|retry/iu);
    if (failureCase.runnerName) {
      assert.deepEqual(result.diagnostics, {
        reasonCode: 'TYPED_FAILURE',
        actionHint: 'inspect_typed_failure',
        traceId: 'trace-typed-failure',
        retryable: true,
        source: 'runtime',
      });
    }
  });
}


test('Lab records the music author action before Submit and recovers it without replay or new configuration', async () => {
  // Fault-injection contract test, not evidence of a model run or App acceptance.
  const { runLabCapability } = await importLabRuntime();
  let entries = [];
  let submitted = 0;
  let observed = 0;
  let configured = 0;
  let adopted = 0;
  let capturedAI;
  const client = fakeLocalAppClient({
    async submitScenarioJob(_spec, options) {
      submitted += 1;
      const entries = client.readRecoveryEntries('music.generate');
      assert.equal(entries.length, 1);
      assert.equal(options.clientSubmissionId, entries[0].clientSubmissionId);
      throw new Error('submit response was lost after server acceptance');
    },
    async adoptArtifact(input) {
      adopted += 1;
      return { relativePath: input.relativePath, mediaType: 'audio/wav', sizeBytes: 33 * 1024 * 1024,
        sha256: `sha256:${'a'.repeat(64)}`, createdAt: '2026-09-21T00:00:00Z', updatedAt: '2026-09-21T00:00:00Z' };
    },
  });
  client.aiConfig = { get: async () => {
    configured += 1;
    if (configured > 1) throw new Error('Recovery must not resolve a fresh generation configuration');
    return {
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
              lyricsMode: 'required',
              maxDurationSeconds: 180,
              defaultDurationSeconds: 20,
              supportsSeed: true,
              supportsInstrumental: false,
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
    };
  } };
  client.ai.scenarioJobs.lookupSubmission = async (id) => {
    assert.equal(id, client.readRecoveryEntries('music.generate')[0].clientSubmissionId);
    return { job: { jobId: 'original-music-job' } };
  };
  const dependencies = readyRuntimeDependencies(client, {
    createScenarioJobClient(ai) { capturedAI = ai; return { marker: 'protected-observer' }; },
    runners: {
      async musicGenerate() { await capturedAI.scenarioJobs.submit({ type: 'music-generate', prompt: 'folk', lyrics: 'line' }, {}); throw new Error('unreachable'); },
      async musicObserve(input) {
        observed += 1; assert.equal(input.jobId, 'original-music-job');
        const result = artifactRunnerSuccess('music.generate', 'audio/wav');
        return { ...result, output: { ...result.output, jobId: input.jobId } };
      },
    },
  });
  const failed = await runLabCapability({ capabilityId: 'music.generate', prompt: 'folk', parameters: { lyrics: 'line' } }, dependencies);
  assert.equal(failed.ok, false);
  assert.equal(submitted, 1);
  const recoverySubmissionId = client.readRecoveryEntries('music.generate')[0].clientSubmissionId;
  const input = { capabilityId: 'music.generate', prompt: '', parameters: { recoverySubmissionId } };
  const recovered = await runLabCapability(input, dependencies);
  assert.equal(recovered.ok, true, recovered.message);
  assert.equal(recovered.output.musicGeneration.termination, 'budget-limit');
  assert.equal(submitted, 1); assert.equal(observed, 1); assert.equal(adopted, 1);
  const reopened = await runLabCapability(input, dependencies);
  assert.equal(reopened.ok, true, reopened.message);
  assert.deepEqual(reopened.output.musicGeneration, recovered.output.musicGeneration);
  assert.equal(submitted, 1); assert.equal(observed, 1); assert.equal(adopted, 1); assert.equal(configured, 1);
});

test('Lab transcription retains its canonical source and complete result across lost Submit and reopen', async () => {
  // Fault injection verifies recovery semantics; this is not model acceptance.
  const { runLabCapability } = await importLabRuntime();
  let submits = 0; let observations = 0; let preparations = 0; let capturedAI;
  const adoptions = [];
  const metadata = { sampleRateHz: 48000, channels: 2, frameCount: 960000, durationMs: 20000 };
  const output = { ok: true, capabilityId: 'music.transcribe', message: 'estimated score', output: {
    kind: 'music-transcription-artifacts', jobId: 'original-transcription-job', jobStatus: 'completed', artifactCount: 2,
    artifacts: [{ artifactId: 'score-1', mimeType: 'text/vnd.abc', sizeBytes: 512, sha256: 'b'.repeat(64) },
      { artifactId: 'timeline-1', mimeType: 'application/vnd.nimi.music-timeline+json', sizeBytes: 1024, sha256: 'c'.repeat(64) }],
    transcription: { sourceArtifactId: 'source-canonical', sourceInfo: metadata, inputRange: { startFrame: 48000, endFrame: 480000 },
      origin: 'transcribed-estimate', completeness: 'unknown', scores: [{ artifactId: 'score-1', format: 'abc', part: 'lead-sheet' }], timelineArtifactId: 'timeline-1' },
  } };
  const client = fakeLocalAppClient({
    async submitScenarioJob(_spec, options) {
      submits++;
      const entries = client.readRecoveryEntries('music.transcribe');
      assert.equal(entries[0].sourceAudio.mediaType, 'audio/wav');
      assert.equal(options.clientSubmissionId, entries[0].clientSubmissionId); throw new Error('lost Submit response');
    },
    async adoptArtifact(input) {
      adoptions.push(input.artifactId);
      const original = input.artifactId === 'source-canonical';
      const artifact = output.output.artifacts.find(item => item.artifactId === input.artifactId);
      return { relativePath: input.relativePath.replace(/\.asset$/u, '.bin'), mediaType: original ? 'audio/wav' : artifact.mimeType,
        sizeBytes: original ? 7680058 : artifact.sizeBytes, sha256: `sha256:${original ? 'a'.repeat(64) : artifact.sha256}` };
    },
  });
  client.storage.assets.stat = async path => client.adoptedAssetMetadata.get(path)
    ?? { relativePath: 'input/song.mp3', mediaType: 'audio/mpeg', sizeBytes: 1000 };
  client.ai.artifacts.upload = async input => { preparations++; assert.equal(preparations, 1); assert.deepEqual(input.audioPreparation, { profile: 'canonical-pcm-v1' }); return { artifactId: 'source-canonical', mimeType: 'audio/wav', sizeBytes: 7680058, audioInfo: metadata }; };
  client.aiConfig = {
    get: async () => ({
      effectiveSelections: [{
        capabilityContract: 'music.transcribe',
        state: 'ready',
        capabilityProfile: {
          wireDialect: 'audiocpp.cli',
          inputRoles: [{ role: 'source', mediaKind: 'audio', minItems: 1, maxItems: 1, maxItemBytes: 536870912, acceptedMimeTypes: ['audio/wav'], carrierMode: 'artifact_only' }],
          silentIgnoreFields: [],
          detail: {
            oneofKind: 'music',
            music: {
              lyricsMode: 'unsupported',
              maxDurationSeconds: 600,
              supportsSeed: false,
              supportsInstrumental: false,
              supportsGeneratedScore: false,
              scoreMode: 'unsupported',
              scoreFormats: [],
              scoreConditioning: [],
              transcriptionParts: ['lead-sheet'],
              transcriptionOutputFormats: ['abc', 'timeline'],
              supportsRange: true,
              supportedOutputFormats: [],
            },
          },
        },
        resource: { oneofKind: 'local', local: {} },
      }],
    }),
  };
  client.ai.scenarioJobs.lookupSubmission = async () => ({ job: { jobId: 'original-transcription-job' } });
  const dependencies = readyRuntimeDependencies(client, {
    createScenarioJobClient(ai) { capturedAI = ai; return {}; },
    runners: {
      async musicTranscribe(input) { assert.deepEqual(input.sourceAudio.range, { startFrame: 48000, endFrame: 480000 }); await capturedAI.scenarioJobs.submit({}, {}); },
      async musicTranscriptionObserve(input) { observations++; assert.equal(input.jobId, 'original-transcription-job'); return output; },
    },
  });
  const failed = await runLabCapability({ capabilityId: 'music.transcribe', prompt: '', parameters: { sourceRelativePath: 'input/song.mp3', sourceMimeType: 'audio/mpeg', requestedFormats: ['abc','timeline'], requestedPart: 'lead-sheet', startSeconds: 1, endSeconds: 10 } }, dependencies);
  assert.equal(failed.ok, false); assert.equal(submits, 1);
  const entries = client.readRecoveryEntries('music.transcribe');
  const recovery = { capabilityId: 'music.transcribe', prompt: '', parameters: { recoverySubmissionId: entries[0].clientSubmissionId } };
  const recovered = await runLabCapability(recovery, dependencies);
  assert.equal(recovered.ok, true, recovered.message);
  assert.equal(recovered.output.artifacts.length, 2);
  assert.deepEqual(recovered.output.musicTranscription.inputRange, { startFrame: 48000, endFrame: 480000 });
  assert.equal(recovered.output.musicTranscription.sourceAudio.relativePath, entries[0].sourceAudio.relativePath);
  const reopened = await runLabCapability(recovery, dependencies);
  assert.equal(reopened.ok, true, reopened.message);
  assert.deepEqual(reopened.output.musicTranscription, recovered.output.musicTranscription);
  assert.equal(submits, 1); assert.equal(preparations, 1); assert.equal(observations, 1);
  assert.deepEqual(adoptions, ['source-canonical', 'score-1', 'timeline-1']);
});

test('Lab voice conversion retains its distinct inputs and complete result across lost Submit and reopen', async () => {
  // Fault injection verifies recovery semantics; this is not model acceptance.
  const { runLabCapability } = await importLabRuntime();
  let submits = 0; let observations = 0; let preparations = 0; let capturedAI;
  const adoptions = [];
  const sourceInfo = { sampleRateHz: 48000, channels: 2, frameCount: 960000, durationMs: 20000 };
  const targetInfo = { sampleRateHz: 48000, channels: 2, frameCount: 240000, durationMs: 5000 };
  const vocalInfo = { sampleRateHz: 48000, channels: 2, frameCount: 432048, durationMs: 9001 };
  const output = { ok: true, capabilityId: 'audio.voice.convert', message: 'converted vocal', output: {
    kind: 'voice-conversion-artifacts', jobId: 'original-voice-convert-job', jobStatus: 'completed', artifactCount: 1,
    artifacts: [{ artifactId: 'vocal-1', mimeType: 'audio/wav', sizeBytes: 8294444, sha256: 'b'.repeat(64),
      durationMs: 9001, sampleRateHz: 48000, channels: 2, frameCount: 432048 }],
    conversion: { vocalArtifactId: 'vocal-1', sourceArtifactId: 'source-canonical', sourceInfo,
      inputRange: { startFrame: 48000, endFrame: 480000 }, vocalInfo, lengthRelation: 'MODEL_FRAME_ROUNDING', durationDeltaMs: 1 },
  } };
  const client = fakeLocalAppClient({
    async submitScenarioJob(_spec, options) {
      submits++;
      const entries = client.readRecoveryEntries('audio.voice.convert');
      assert.equal(entries[0].sourceAudio.mediaType, 'audio/wav');
      assert.equal(entries[0].targetAudio.mediaType, 'audio/wav');
      assert.equal(options.clientSubmissionId, entries[0].clientSubmissionId); throw new Error('lost Submit response');
    },
    async adoptArtifact(input) {
      adoptions.push(input.artifactId);
      const artifact = output.output.artifacts.find(item => item.artifactId === input.artifactId);
      const original = input.artifactId === 'source-canonical' ? { mediaType: 'audio/wav', sizeBytes: 7680058, sha256: 'a'.repeat(64) }
        : input.artifactId === 'target-canonical' ? { mediaType: 'audio/wav', sizeBytes: 1920058, sha256: 'c'.repeat(64) }
        : { mediaType: artifact.mimeType, sizeBytes: artifact.sizeBytes, sha256: artifact.sha256 };
      return { relativePath: input.relativePath.replace(/\.asset$/u, '.bin'), mediaType: original.mediaType,
        sizeBytes: original.sizeBytes, sha256: `sha256:${original.sha256}` };
    },
  });
  client.storage.assets.stat = async (relativePath) => client.adoptedAssetMetadata.get(relativePath) ?? ({ relativePath,
    mediaType: relativePath.endsWith('vocal.mp3') ? 'audio/mpeg' : 'audio/flac', sizeBytes: 1000 });
  client.ai.artifacts.upload = async input => {
    preparations++; assert.deepEqual(input.audioPreparation, { profile: 'canonical-pcm-v1' });
    return preparations === 1
      ? { artifactId: 'source-canonical', mimeType: 'audio/wav', sizeBytes: 7680058, audioInfo: sourceInfo }
      : { artifactId: 'target-canonical', mimeType: 'audio/wav', sizeBytes: 1920058, audioInfo: targetInfo };
  };
  client.aiConfig = {
    get: async () => ({
      effectiveSelections: [{
        capabilityContract: 'audio.voice.convert',
        state: 'ready',
        capabilityProfile: {
          wireDialect: 'audiocpp.cli',
          inputRoles: [
            { role: 'source', mediaKind: 'audio', minItems: 1, maxItems: 1, maxItemBytes: 536870912, acceptedMimeTypes: ['audio/wav'], carrierMode: 'artifact_only' },
            { role: 'reference', mediaKind: 'audio', minItems: 0, maxItems: 1, maxItemBytes: 134217728, acceptedMimeTypes: ['audio/wav'], carrierMode: 'artifact_only' },
          ],
          silentIgnoreFields: [],
          detail: {
            oneofKind: 'speech',
            speech: {
              supportedAudioFormats: ['wav'],
              supportedLanguages: [],
              supportsNativeStreaming: false,
              supportsLanguageSelection: false,
              supportsTimestamps: false,
              supportsDiarization: false,
              supportsVoiceCloning: false,
              supportsLocalOnly: true,
              supportedVoiceRefKinds: ['preset', 'voice_asset'],
              maxReferenceDurationSeconds: 600,
              maxSourceDurationSeconds: 600,
              supportsRange: true,
              supportsSemitoneShift: true,
              minSemitoneShift: -12,
              maxSemitoneShift: 12,
            },
          },
        },
        resource: { oneofKind: 'local', local: {} },
      }],
    }),
  };
  client.ai.scenarioJobs.lookupSubmission = async () => ({ job: { jobId: 'original-voice-convert-job' } });
  const dependencies = readyRuntimeDependencies(client, {
    createScenarioJobClient(ai) { capturedAI = ai; return {}; },
    runners: {
      async voiceConvert(input) {
        assert.equal(input.sourceKind, 'singing');
        assert.deepEqual(input.sourceVocal.range, { startFrame: 48000, endFrame: 480000 });
        assert.deepEqual(input.targetVoice, { kind: 'reference-audio', artifactId: 'target-canonical', range: { startFrame: 0, endFrame: 240000 } });
        assert.equal(input.semitoneShift, 2);
        await capturedAI.scenarioJobs.submit({}, {});
      },
      async voiceConversionObserve(input) { observations++; assert.equal(input.jobId, 'original-voice-convert-job'); return output; },
    },
  });
  const failed = await runLabCapability({ capabilityId: 'audio.voice.convert', prompt: '', parameters: {
    sourceRelativePath: 'input/vocal.mp3', sourceMimeType: 'audio/mpeg', sourceStartSeconds: 1, sourceEndSeconds: 10,
    targetKind: 'reference-audio', targetRelativePath: 'input/target.flac', targetMimeType: 'audio/flac',
    targetEndSeconds: 5, semitoneShift: 2 } }, dependencies);
  assert.equal(failed.ok, false); assert.equal(submits, 1);
  const entries = client.readRecoveryEntries('audio.voice.convert');
  const recovery = { capabilityId: 'audio.voice.convert', prompt: '', parameters: { recoverySubmissionId: entries[0].clientSubmissionId } };
  const recovered = await runLabCapability(recovery, dependencies);
  assert.equal(recovered.ok, true, recovered.message);
  assert.equal(recovered.output.artifacts.length, 1);
  assert.equal(recovered.output.voiceConversion.lengthRelation, 'MODEL_FRAME_ROUNDING');
  assert.equal(recovered.output.voiceConversion.durationDeltaMs, 1);
  assert.equal(recovered.output.voiceConversion.sourceVocal.relativePath, entries[0].sourceAudio.relativePath);
  assert.equal(recovered.output.voiceConversion.targetVoice.relativePath, entries[0].targetAudio.relativePath);
  const reopened = await runLabCapability(recovery, dependencies);
  assert.equal(reopened.ok, true, reopened.message);
  assert.deepEqual(reopened.output.voiceConversion, recovered.output.voiceConversion);
  assert.equal(submits, 1); assert.equal(preparations, 2); assert.equal(observations, 1);
  assert.deepEqual(adoptions, ['source-canonical', 'target-canonical', 'vocal-1']);
});

test('Lab voice conversion refuses to merge identical source and target recordings', async () => {
  // Identical prepared inputs must fail closed before Submit; this is not model acceptance.
  const { runLabCapability } = await importLabRuntime();
  let submits = 0;
  const client = fakeLocalAppClient({
    async submitScenarioJob() { submits++; throw new Error('must not submit'); },
    async adoptArtifact(input) { return { relativePath: input.relativePath, mediaType: 'audio/wav', sizeBytes: 44,
      sha256: `sha256:${'a'.repeat(64)}` }; },
  });
  client.storage.assets.stat = async (relativePath) => ({ relativePath, mediaType: 'audio/wav', sizeBytes: 1000 });
  client.ai.artifacts.upload = async () => ({ artifactId: 'same-canonical', mimeType: 'audio/wav', sizeBytes: 44,
    audioInfo: { sampleRateHz: 48000, channels: 1, frameCount: 48000, durationMs: 1000 } });
  client.aiConfig = {
    get: async () => ({
      effectiveSelections: [{
        capabilityContract: 'audio.voice.convert',
        state: 'ready',
        capabilityProfile: {
          wireDialect: 'audiocpp.cli',
          inputRoles: [
            { role: 'source', mediaKind: 'audio', minItems: 1, maxItems: 1, maxItemBytes: 536870912, acceptedMimeTypes: ['audio/wav'], carrierMode: 'artifact_only' },
            { role: 'reference', mediaKind: 'audio', minItems: 0, maxItems: 1, maxItemBytes: 134217728, acceptedMimeTypes: ['audio/wav'], carrierMode: 'artifact_only' },
          ],
          silentIgnoreFields: [],
          detail: {
            oneofKind: 'speech',
            speech: {
              supportedAudioFormats: ['wav'],
              supportedLanguages: [],
              supportsNativeStreaming: false,
              supportsLanguageSelection: false,
              supportsTimestamps: false,
              supportsDiarization: false,
              supportsVoiceCloning: false,
              supportsLocalOnly: true,
              supportedVoiceRefKinds: [],
              maxReferenceDurationSeconds: 600,
              maxSourceDurationSeconds: 600,
              supportsRange: false,
              supportsSemitoneShift: false,
            },
          },
        },
        resource: { oneofKind: 'local', local: {} },
      }],
    }),
  };
  const result = await runLabCapability({ capabilityId: 'audio.voice.convert', prompt: '', parameters: {
    sourceRelativePath: 'input/vocal.wav', sourceMimeType: 'audio/wav',
    targetKind: 'reference-audio', targetRelativePath: 'input/vocal-copy.wav', targetMimeType: 'audio/wav' } },
    readyRuntimeDependencies(client, { createScenarioJobClient() { return {}; },
      runners: { async voiceConvert() { throw new Error('must not run'); } } }));
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'input-invalid');
  assert.equal(submits, 0);
});

function audioSeparationStem(artifactId, digest) {
  return { artifactId, mimeType: 'audio/wav', sizeBytes: 7680058, sha256: digest.repeat(64),
    durationMs: 20000, sampleRateHz: 48000, channels: 2, frameCount: 960000 };
}

function audioSeparationRunnerOutput(jobId, instrumentParts) {
  const artifacts = [audioSeparationStem('vocals-1', 'b'), audioSeparationStem('background-1', 'c'),
    ...(instrumentParts ? [audioSeparationStem('drums-1', 'd'), audioSeparationStem('bass-1', 'e'), audioSeparationStem('other-1', 'f')] : [])];
  return { ok: true, capabilityId: 'audio.separate', message: 'Audio separation returned vocals and background stems.', output: {
    kind: 'audio-separation', jobId, jobStatus: 'completed', artifactCount: artifacts.length, artifacts,
    separation: { vocalsArtifactId: 'vocals-1', backgroundArtifactId: 'background-1',
      ...(instrumentParts ? { instrumentParts } : {}) },
  } };
}

function fakeAudioSeparationClient(overrides = {}) {
  const adoptions = [];
  const client = fakeLocalAppClient({
    async submitScenarioJob(_spec, options) {
      overrides.onSubmit?.(options, client.readRecoveryEntries('audio.separate'));
      return { job: { jobId: 'separation-job-1' } };
    },
    async adoptArtifact(input) {
      adoptions.push(input.artifactId);
      const original = input.artifactId === 'source-converted';
      const stem = audioSeparationRunnerOutput('job', true).output.artifacts.find(item => item.artifactId === input.artifactId);
      return { relativePath: input.relativePath.replace(/\.asset$/u, '.bin'), mediaType: 'audio/wav',
        sizeBytes: original ? 7680058 : stem.sizeBytes, sha256: `sha256:${original ? 'a'.repeat(64) : stem.sha256}` };
    },
  });
  for (const seeded of overrides.entries ?? []) {
    client.seedRecoveryEntry('audio.separate', seeded);
  }
  client.storage.assets.stat = async (relativePath) => client.adoptedAssetMetadata.get(relativePath) ?? ({ relativePath,
    mediaType: relativePath.endsWith('.mp3') ? 'audio/mpeg' : 'audio/wav', sizeBytes: 1000 });
  client.ai.scenarioJobs.get = async jobId => ({ job: { jobId } });
  client.ai.scenarioJobs.lookupSubmission = async () => { throw Object.assign(new Error('Original task is not found or expired'), { reasonCode: 'AI_MEDIA_JOB_NOT_FOUND' }); };
  client.ai.artifacts.upload = async input => {
    if (input.audioPreparation.targetSampleRateHz === 44100) {
      assert.deepEqual(input.audioPreparation, { profile: 'canonical-pcm-v1', targetSampleRateHz: 44100, channelMode: 'PRESERVE' });
      assert.deepEqual(input.source, { kind: 'artifact', artifactId: 'source-canonical' });
      return { artifactId: 'source-converted', mimeType: 'audio/wav', sizeBytes: 7680058,
        audioInfo: { sampleRateHz: 44100, channels: 2, frameCount: 882000, durationMs: 20000 } };
    }
    assert.deepEqual(input.audioPreparation, { profile: 'canonical-pcm-v1' });
    return { artifactId: 'source-canonical', mimeType: 'audio/wav', sizeBytes: 7680058,
      audioInfo: { sampleRateHz: 48000, channels: 2, frameCount: 960000, durationMs: 20000 } };
  };
  client.aiConfig = { get: async () => ({ effectiveSelections: [{ capabilityContract: 'audio.separate', state: 'ready', resource: { oneofKind: 'local', local: {} } }] }) };
  return { client, adoptions, getEntries: () => client.readRecoveryEntries('audio.separate') };
}

test('Lab audio separation persists and submits one client action identity and adopts every returned stem', async () => {
  const { runLabCapability } = await importLabRuntime();
  const output = audioSeparationRunnerOutput('separation-job-1', [{ kind: 'DRUMS', artifactId: 'drums-1' },
    { kind: 'BASS', artifactId: 'bass-1' }, { kind: 'OTHER', artifactId: 'other-1' }]);
  let submits = 0; let capturedAI;
  const { client, adoptions, getEntries } = fakeAudioSeparationClient({
    onSubmit(options, entries) {
      submits++;
      assert.equal(options.clientSubmissionId, entries[0].clientSubmissionId);
      assert.equal(entries.length, 1);
      assert.equal(entries[0].jobId, undefined);
    },
  });
  const dependencies = readyRuntimeDependencies(client, {
    createScenarioJobClient(ai) { capturedAI = ai; return {}; },
    runners: {
      async audioSeparate(input) {
        assert.equal(input.mimeType, 'audio/wav');
        assert.deepEqual(input.inputs, [{
          role: 'source',
          mediaKind: 'audio',
          ref: { artifactId: 'source-converted' },
          attributes: { audioRange: { startFrame: '44100', endFrame: '441000' } },
        }]);
        assert.equal(input.includeInstrumentParts, true);
        assert.equal(input.appId, 'nimi.lab');
        await capturedAI.scenarioJobs.submit({ type: 'audio-separate' }, {});
        return output;
      },
    },
  });
  const result = await runLabCapability({ capabilityId: 'audio.separate', prompt: '', parameters: {
    sourceRelativePath: 'input/mix.mp3', sourceMimeType: 'audio/mpeg', startSeconds: 1, endSeconds: 10, includeInstrumentParts: true } }, dependencies);
  assert.equal(result.ok, true, result.message);
  assert.equal(result.output.artifacts.length, 5);
  assert.equal(result.output.artifactCount, 5);
  const separation = result.output.audioSeparation;
  assert.equal(separation.sourceAudio.mediaType, 'audio/wav');
  assert.deepEqual(separation.request, { kind: 'range', startSeconds: 1, endSeconds: 10 });
  assert.equal(separation.vocals.mediaType, 'audio/wav');
  assert.equal(separation.background.sizeBytes, 7680058);
  assert.deepEqual(separation.instrumentParts.map(part => part.kind), ['DRUMS', 'BASS', 'OTHER']);
  assert.equal(separation.instrumentParts[0].artifact.mediaType, 'audio/wav');
  assert.equal(submits, 1);
  assert.deepEqual(adoptions, ['source-converted', 'vocals-1', 'background-1', 'drums-1', 'bass-1', 'other-1']);
  const entries = getEntries();
  assert.equal(entries[0].jobId, 'separation-job-1');
  assert.deepEqual(entries[0].separationRequest, separation.request);
  assert.deepEqual(entries[0].result.audioSeparation.request, separation.request);
  assert.equal(entries[0].sourceAudio.relativePath, separation.sourceAudio.relativePath);
  assert.equal(entries[0].result.audioSeparation.vocals.relativePath, separation.vocals.relativePath);
});

test('Lab audio separation recovers only from its captured job identity after a lost terminal response', async () => {
  // Fault injection verifies recovery semantics; this is not model acceptance.
  const { runLabCapability } = await importLabRuntime();
  const output = audioSeparationRunnerOutput('separation-job-1', undefined);
  let runs = 0; let submits = 0; let observations = 0; let capturedAI;
  const { client, adoptions, getEntries } = fakeAudioSeparationClient({
    onSubmit() { submits++; },
  });
  const dependencies = readyRuntimeDependencies(client, {
    createScenarioJobClient(ai) { capturedAI = ai; return {}; },
    runners: {
      async audioSeparate(input) {
        runs++;
        await capturedAI.scenarioJobs.submit({ type: 'audio-separate' }, {});
        input.onJobUpdate({ jobId: 'separation-job-1', status: 'RUNNING' });
        throw new Error('lost terminal response');
      },
      async audioSeparationObserve(input) {
        observations++; assert.equal(input.jobId, 'separation-job-1'); return output;
      },
    },
  });
  const failed = await runLabCapability({ capabilityId: 'audio.separate', prompt: '', parameters: {
    sourceRelativePath: 'input/mix.mp3', sourceMimeType: 'audio/mpeg', startSeconds: 2, endSeconds: 9 } }, dependencies);
  assert.equal(failed.ok, false);
  assert.equal(getEntries()[0].jobId, 'separation-job-1');
  const recovery = { capabilityId: 'audio.separate', prompt: '', parameters: {
    recoverySubmissionId: getEntries()[0].clientSubmissionId, sourceRelativePath: 'input/current-draft.wav', startSeconds: 5, endSeconds: 6 } };
  const recovered = await runLabCapability(recovery, dependencies);
  assert.equal(recovered.ok, true, recovered.message);
  assert.equal(recovered.output.artifacts.length, 2);
  assert.equal(recovered.output.audioSeparation.vocals.mediaType, 'audio/wav');
  assert.deepEqual(recovered.output.audioSeparation.request, { kind: 'range', startSeconds: 2, endSeconds: 9 });
  assert.equal(recovered.output.audioSeparation.instrumentParts, undefined);
  assert.equal(recovered.output.audioSeparation.sourceAudio.relativePath, getEntries()[0].sourceAudio.relativePath);
  const reopened = await runLabCapability(recovery, dependencies);
  assert.equal(reopened.ok, true, reopened.message);
  assert.deepEqual(reopened.output.audioSeparation, recovered.output.audioSeparation);
  const musicRecovery = await import(pathToFileURL(path.join(buildModule(), 'ai-studio-core/job-recovery.js')).href);
  const saved = structuredClone(getEntries()[0]);
  delete saved.result.audioSeparation.request;
  assert.deepEqual((await musicRecovery.restoreSavedStudioJobResult(saved, 'Separate', 'audio.separate', client.storage.assets)).output.audioSeparation.request,
    { kind: 'range', startSeconds: 2, endSeconds: 9 }, 'saved recovery uses its own recorded request');
  delete saved.separationRequest;
  assert.equal((await musicRecovery.restoreSavedStudioJobResult(saved, 'Separate', 'audio.separate', client.storage.assets)).output.audioSeparation.request, undefined);
  assert.equal(runs, 1); assert.equal(submits, 1); assert.equal(observations, 1);
  assert.deepEqual(adoptions, ['source-converted', 'vocals-1', 'background-1']);
});

test('Lab audio separation queries an unresolved action and never resubmits when lookup is missing', async () => {
  const { runLabCapability } = await importLabRuntime();
  const musicRecovery = await import(pathToFileURL(path.join(buildModule(), 'ai-studio-core/job-recovery.js')).href);
  let submits = 0; let observations = 0;
  const { client, getEntries } = fakeAudioSeparationClient({
    entries: [{ clientSubmissionId: 'record-without-job', createdAt: '2026-09-21T00:00:00.000Z',
      sourceAudio: { relativePath: 'studio/music/audio-separate-inputs/abandoned/source.wav', mediaType: 'audio/wav',
        sizeBytes: 7680058, sha256: `sha256:${'a'.repeat(64)}`, previewSource: 'managed-asset' } }],
  });
  const dependencies = readyRuntimeDependencies(client, {
    createScenarioJobClient() { return {}; },
    runners: {
      async audioSeparate() { submits++; throw new Error('must not run'); },
      async audioSeparationObserve() { observations++; throw new Error('must not observe'); },
    },
  });
  const result = await runLabCapability({ capabilityId: 'audio.separate', prompt: '', parameters: { recoverySubmissionId: 'record-without-job' } }, dependencies);
  assert.equal(result.ok, false);
  assert.match(result.message, /not found or expired/u);
  assert.equal(submits, 0); assert.equal(observations, 0);
  await musicRecovery.forgetStudioJobRecovery(client.storage.assets, 'record-without-job', 'audio.separate');
  assert.deepEqual(getEntries(), []);
});

test('Lab forwards the user cancellation signal to the audio separation ScenarioJob runner', async () => {
  const { runLabCapability } = await importLabRuntime();
  const controller = new AbortController();
  let capturedSignal;
  let capturedAbortReason;
  const output = audioSeparationRunnerOutput('separation-cancel-job', undefined);
  const { client } = fakeAudioSeparationClient();
  const result = await runLabCapability({
    capabilityId: 'audio.separate',
    prompt: 'cancel this separation',
    signal: controller.signal,
    parameters: { sourceRelativePath: 'input/mix.wav', sourceMimeType: 'audio/wav' },
  }, readyRuntimeDependencies(client, {
    createScenarioJobClient() { return { marker: 'job-client:audio.separate' }; },
    runners: {
      async audioSeparate(input) {
        capturedSignal = input.signal;
        capturedAbortReason = input.abortReason;
        return output;
      },
    },
  }));
  assert.equal(result.ok, true, result.message);
  assert.equal(capturedSignal, controller.signal);
  assert.equal(capturedAbortReason, 'lab-user-canceled');
});

test('Lab audio separation fails closed until its capability contract is ready', async () => {
  const { runLabCapability } = await importLabRuntime();
  let uploads = 0; let submits = 0;
  const { client } = fakeAudioSeparationClient();
  client.ai.artifacts.upload = async () => { uploads++; throw new Error('must not upload'); };
  client.aiConfig = { get: async () => ({ effectiveSelections: [{ capabilityContract: 'audio.separate', state: 'missing', resource: null }] }) };
  client.ai.scenarioJobs.submit = async () => { submits++; throw new Error('must not submit'); };
  const result = await runLabCapability({ capabilityId: 'audio.separate', prompt: '', parameters: {
    sourceRelativePath: 'input/mix.mp3', sourceMimeType: 'audio/mpeg' } },
    readyRuntimeDependencies(client, {
      createScenarioJobClient() { return {}; },
      runners: { async audioSeparate() { throw new Error('must not run'); } },
    }));
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'input-invalid');
  assert.match(result.message, /audio separation configuration|音频分离配置/u);
  assert.equal(uploads, 0); assert.equal(submits, 0);
});

for (const corruptRetainedAsset of [false, true]) {
  test(`Lab recovers canonical audio and score paths after result persistence fails (corrupt=${corruptRetainedAsset})`, async () => {
    // Inject the storage failure after adoption, without claiming model acceptance.
    const { runLabCapability } = await importLabRuntime();
    let failSave = true;
    let generations = 0;
    const assets = new Map();
    const adoptions = [];
    const removals = [];
    const output = artifactRunnerSuccess('music.generate', 'audio/wav');
    output.output.artifacts.push({ artifactId: 'artifact:score', mimeType: 'text/vnd.abc', sizeBytes: 123, sha256: 'b'.repeat(64), previewSource: 'unavailable' });
    output.output.artifactCount = 2;
    output.output.generation.generatedScore = { artifactId: 'artifact:score', format: 'abc', origin: 'generated-plan', truncated: false };
    const client = fakeLocalAppClient({
      async adoptArtifact(input) {
        adoptions.push(input.artifactId);
        const source = output.output.artifacts.find((item) => item.artifactId === input.artifactId);
        const relativePath = input.relativePath.replace(/\.asset$/u, source.mimeType === 'audio/wav' ? '.wav' : '.bin');
        assert.equal(assets.has(relativePath), false, 'recovery must not adopt the same asset twice');
        const record = { relativePath, mediaType: source.mimeType, sizeBytes: source.sizeBytes, sha256: `sha256:${source.sha256}`,
          createdAt: '2026-09-21T00:00:00Z', updatedAt: '2026-09-21T00:00:00Z' };
        assets.set(relativePath, record);
        return record;
      },
      async removeAsset(relativePath) { removals.push(relativePath); assets.delete(relativePath); return { removed: true }; },
    });
    const baseList = client.storage.assets.list.bind(client.storage.assets);
    client.storage.assets.list = async ({ prefix, pageSize }) => {
      if (prefix.startsWith('studio/recovery/')) return baseList({ prefix, pageSize });
      assert.equal(pageSize, 2);
      assert.match(prefix, /^media\/music-generate\/[0-9a-f]{64}\/$/u);
      return { assets: [...assets.values()].filter((item) => item.relativePath.startsWith(prefix)), nextCursor: '' };
    };
    const baseWrite = client.storage.assets.write.bind(client.storage.assets);
    client.storage.assets.write = async (input) => {
      if (input.relativePath.startsWith('studio/recovery/music.generate/')) {
        const parsed = JSON.parse(new TextDecoder().decode(input.body));
        if (failSave && parsed.result) { failSave = false; throw new Error('result persistence interrupted'); }
      }
      return baseWrite(input);
    };
    client.aiConfig = {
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
                lyricsMode: 'required',
                maxDurationSeconds: 180,
                defaultDurationSeconds: 20,
                supportsSeed: true,
                supportsInstrumental: false,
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
    client.ai.scenarioJobs.lookupSubmission = async () => ({ job: { jobId: output.output.jobId } });
    const dependencies = readyRuntimeDependencies(client, {
      createScenarioJobClient() { return {}; },
      runners: {
        async musicGenerate() { generations += 1; return output; },
        async musicObserve() { return output; },
      },
    });
    const interrupted = await runLabCapability({ capabilityId: 'music.generate', prompt: 'folk', parameters: { lyrics: 'line' } }, dependencies);
    assert.equal(interrupted.ok, false);
    assert.match(interrupted.message, /result persistence interrupted/u);
    assert.equal(client.readRecoveryEntries('music.generate')[0].result, undefined);
    assert.equal(assets.size, 2);
    if (corruptRetainedAsset) assets.values().next().value.sha256 = `sha256:${'c'.repeat(64)}`;
    const recovered = await runLabCapability({ capabilityId: 'music.generate', prompt: '', parameters: { recoverySubmissionId: client.readRecoveryEntries('music.generate')[0].clientSubmissionId } }, dependencies);
    assert.equal(generations, 1);
    assert.deepEqual(adoptions, ['artifact:music.generate', 'artifact:score']);
    assert.deepEqual(removals, [], 'pre-existing adopted assets must not be rolled back');
    assert.equal(recovered.ok, !corruptRetainedAsset);
    if (corruptRetainedAsset) assert.match(recovered.message, /does not match/u);
    else {
      assert.match(recovered.output.musicGeneration.mixRelativePath, /\/result\.wav$/u);
      assert.match(recovered.output.musicGeneration.generatedScore.relativePath, /\/result\.bin$/u);
      assert.equal(client.readRecoveryEntries('music.generate')[0].result.artifacts.length, 2);
    }
  });
}


test('Lab image recovery reuses the original action and adopted target after a lost adopt response', async () => {
  const { runLabCapability } = await importLabRuntime();
  let submits = 0, adoptions = 0, reads = 0;
  const artifact = { artifactId: 'original-output', mimeType: 'image/png', bytes: [], sizeBytes: 3, sha256: 'a'.repeat(64), durationMs: 0, width: 1, height: 1, sampleRateHz: 0, channels: 0 };
  const original = { ...localVoiceJob('completed', 'text-description'), scenarioType: 'image-generate', jobId: 'original-image', artifacts: [artifact] };
  const client = fakeLocalAppClient({
    async submitScenarioJob(_spec, options) {
      submits++;
      const entries = client.readRecoveryEntries('image.generate');
      assert.equal(entries.length, 1);
      assert.equal(entries[0].clientSubmissionId, options.clientSubmissionId);
      return { job: original };
    },
    async getScenarioJob(jobId) { assert.equal(jobId, original.jobId); return { job: original, asset: null, voiceReference: null }; },
    async adoptArtifact(input) {
      adoptions++;
      const asset = { relativePath: input.relativePath.replace('.asset', '.png'), mediaType: 'image/png', sizeBytes: 3, sha256: 'sha256:' + artifact.sha256 };
      client.adoptedAssetMetadata.set(asset.relativePath, asset);
      throw new Error('adopt response lost after commit');
    },
  });
  const read = client.storage.assets.read.bind(client.storage.assets);
  client.storage.assets.read = async input => { reads++; return read(input); };
  const first = await runLabCapability({ capabilityId: 'image.generate', prompt: 'Original image' }, readyRuntimeDependencies(client));
  assert.equal(first.ok, false); assert.match(first.message, /adopt response lost/);
  const [entry] = client.readRecoveryEntries('image.generate');
  assert.equal(entry.jobId, original.jobId); assert.equal(entry.result, undefined);
  const recovered = await runLabCapability({ capabilityId: 'image.generate', prompt: 'Unrelated new draft', parameters: { recoverySubmissionId: entry.clientSubmissionId } }, readyRuntimeDependencies(client));
  assert.equal(recovered.ok, true, recovered.message);
  assert.equal(recovered.output.jobId, original.jobId);
  assert.equal(adoptions, 1); assert.equal(submits, 1); assert.ok(reads > 0);
  assert.equal(client.readRecoveryEntries('image.generate')[0].result.jobId, original.jobId);
});

test('Lab refuses Submit when the author action cannot be saved', async () => {
  const { runLabCapability } = await importLabRuntime();
  let submits = 0;
  const client = fakeLocalAppClient({
    async submitScenarioJob() { submits++; throw new Error('must not Submit'); },
    async writeAsset() { throw new Error('business storage unavailable'); },
  });
  const result = await runLabCapability({ capabilityId: 'image.generate', prompt: 'An image' }, readyRuntimeDependencies(client));
  assert.equal(result.ok, false); assert.match(result.message, /business storage unavailable/); assert.equal(submits, 0);
});

test('Lab video preserves owned first/last frames and ordered reference images', async () => {
  const { runLabCapability } = await importLabRuntime();
  for (const entry of [
    { parameters: { mode: 'i2v-first-frame', firstFrameArtifactId: 'first-owned' }, expected: [{ role: 'first_frame', mediaKind: 'image', ref: { artifactId: 'first-owned' } }] },
    { parameters: { mode: 'i2v-first-last', firstFrameArtifactId: 'first-owned', lastFrameArtifactId: 'last-owned' }, expected: [{ role: 'first_frame', mediaKind: 'image', ref: { artifactId: 'first-owned' } }, { role: 'last_frame', mediaKind: 'image', ref: { artifactId: 'last-owned' } }] },
    { parameters: { mode: 'i2v-reference', referenceArtifactId: 'one', additionalReferenceArtifactIds: ['two', 'three', 'four', 'five', 'six'] }, expected: ['one', 'two', 'three', 'four', 'five', 'six'].map((artifactId) => ({ role: 'reference', mediaKind: 'image', ref: { artifactId } })) },
  ]) {
    const calls = [];
    const result = await runLabCapability({ capabilityId: 'video.generate', prompt: 'Animate the supplied images.', parameters: entry.parameters }, readyRuntimeDependencies(fakeLocalAppClient(), { runners: {
      async videoGenerate(input) { calls.push(input); throw new Error('Stop after testing request assembly'); },
    } }));
    assert.equal(result.ok, false);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].mode, entry.parameters.mode);
    assert.deepEqual(calls[0].inputs, entry.expected);
  }
  let calls = 0;
  for (const parameters of [
    { mode: 'i2v-first-last', firstFrameArtifactId: 'first-owned' },
    { mode: 'i2v-first-frame', firstFrameArtifactId: 'first-owned', firstFrameImageUrl: 'https://example.test/first.png' },
    { mode: 'i2v-reference' },
  ]) {
    const result = await runLabCapability({ capabilityId: 'video.generate', prompt: 'Animate.', parameters }, readyRuntimeDependencies(fakeLocalAppClient(), { runners: { async videoGenerate() { calls++; throw new Error('Invalid input reached submission'); } } }));
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'input-invalid');
  }
  assert.equal(calls, 0);
});

test('Lab video preserves promptless media, automatic duration and explicit false controls', async () => {
  const { runLabCapability } = await importLabRuntime();
  for (const entry of [
    { parameters: { mode: 'i2v-first-frame', firstFrameArtifactId: 'owned' }, expected: [{ role: 'first_frame', mediaKind: 'image', ref: { artifactId: 'owned' } }] },
    { parameters: { mode: 'i2v-reference', referenceVideoArtifactIds: ['owned-video'], referenceVideoUrls: ['https://example.test/clip.mp4'] }, expected: [{ role: 'reference', mediaKind: 'video', ref: { artifactId: 'owned-video' } }, { role: 'reference', mediaKind: 'video', ref: { httpsUrl: 'https://example.test/clip.mp4' } }] },
    { parameters: { mode: 'i2v-reference', referenceAudioArtifactIds: ['voice-one', 'voice-two'], referenceAudioUrls: ['https://example.test/voice.wav'] }, expected: [{ role: 'reference', mediaKind: 'audio', ref: { artifactId: 'voice-one' } }, { role: 'reference', mediaKind: 'audio', ref: { artifactId: 'voice-two' } }, { role: 'reference', mediaKind: 'audio', ref: { httpsUrl: 'https://example.test/voice.wav' } }] },
    { parameters: { mode: 'i2v-reference', referenceVideoUrls: ['https://example.test/clip.mp4'], referenceAudioUrls: ['https://example.test/voice.wav'] }, expected: [{ role: 'reference', mediaKind: 'video', ref: { httpsUrl: 'https://example.test/clip.mp4' } }, { role: 'reference', mediaKind: 'audio', ref: { httpsUrl: 'https://example.test/voice.wav' } }] },
  ]) {
    const calls = [];
    const result = await runLabCapability({ capabilityId: 'video.generate', prompt: '', parameters: { ...entry.parameters, durationSeconds: -1, generateAudio: false, watermark: false } }, readyRuntimeDependencies(fakeLocalAppClient(), { runners: {
      async videoGenerate(input) { calls.push(input); throw new Error('Stop at the tested request boundary'); },
    } }));
    assert.equal(result.ok, false);
    assert.equal(calls.length, 1, result.message);
    assert.equal(calls[0].prompt, '');
    assert.deepEqual(calls[0].inputs, entry.expected);
    assert.equal(calls[0].options.durationSeconds, -1);
    assert.equal(calls[0].options.generateAudio, false);
    assert.equal(calls[0].options.watermark, false);
  }
});

test('the explicit Web carrier never falls back to a previously constructed native client', async () => {
  const platform = await importLocalAppRuntimePlatform();
  const projection = await importRuntimePlatform();
  platform.setLabRemoteRuntime(null);
  assert.throws(() => platform.getLabLocalAppClient());
  assert.equal((await projection.getRuntimePlatformProjection()).mode, 'remote-app');
  assert.equal((await projection.getRuntimePlatformProjection()).status, 'unavailable');
  const controller = new AbortController(); const peer = { client: {}, signal: controller.signal, viewKey: 'test', user: { displayName: 'Unit user' } };
  platform.setLabRemoteRuntime(peer);
  assert.equal(platform.getLabLocalAppClient(), peer.client);
  assert.deepEqual(await projection.getRuntimePlatformProjection(), { status: 'ready', mode: 'remote-app', identity: peer.user });
  controller.abort();
  assert.equal((await projection.getRuntimePlatformProjection()).status, 'unavailable');
  assert.throws(() => platform.getLabLocalAppClient());
  platform.setLabRemoteRuntime(null);
});

test('Lab: image.generate forwards multi-image ordered MediaInputItem references', async () => {
  const { runLabCapability } = await importLabRuntime();
  const calls = [];
  const result = await runLabCapability({
    capabilityId: 'image.generate',
    prompt: 'Combine the reference subjects in studio lighting.',
    parameters: {
      referenceImageArtifactId: 'art-ref-1',
      additionalReferenceImageArtifactIds: ['art-ref-2', 'art-ref-3'],
      referenceImage: 'https://example.test/ref-a.png',
      additionalReferenceImages: ['https://example.test/ref-b.png'],
    },
  }, readyRuntimeDependencies(fakeLocalAppClient(), {
    runners: {
      async imageGenerate(input) {
        calls.push(input);
        throw new Error('stop after inspecting multi-image inputs');
      },
    },
  }));
  assert.equal(result.ok, false);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].inputs, [
    { role: 'reference', mediaKind: 'image', ref: { artifactId: 'art-ref-1' } },
    { role: 'reference', mediaKind: 'image', ref: { artifactId: 'art-ref-2' } },
    { role: 'reference', mediaKind: 'image', ref: { artifactId: 'art-ref-3' } },
    { role: 'reference', mediaKind: 'image', ref: { httpsUrl: 'https://example.test/ref-a.png' } },
    { role: 'reference', mediaKind: 'image', ref: { httpsUrl: 'https://example.test/ref-b.png' } },
  ]);
});

test('Lab: chat.stream and text.generate support ordered multi-attachment uploads including PDF', async () => {
  const { runLabCapability } = await importLabRuntime();
  const uploads = [];
  const streamInputs = [];
  const partials = [];
  const client = fakeLocalAppClient({
    async uploadArtifact(input) {
      const id = `owned-stream-${uploads.length + 1}`;
      uploads.push(input);
      return { artifactId: id, sizeBytes: input.bytes.byteLength, mimeType: input.mimeType };
    },
    async streamTurn(input) {
      streamInputs.push(input);
      return localTextSubscription([
        { type: 'delta', sequence: '1', traceId: 'trace-multi', text: 'Reviewed ' },
        { type: 'delta', sequence: '2', traceId: 'trace-multi', text: 'image and PDF.' },
        { type: 'completed', sequence: '3', traceId: 'trace-multi', finishReason: 'stop' },
      ]);
    },
  });
  const streamResult = await runLabCapability({
    capabilityId: 'chat.stream',
    prompt: 'Compare the diagram and PDF report.',
    onPartial(text) { partials.push(text); },
    attachments: [
      { id: 'att-1', kind: 'image', name: 'diagram.png', mimeType: 'image/png', dataUrl: 'data:image/png;base64,AQID' },
      { id: 'att-2', kind: 'pdf', name: 'report.pdf', mimeType: 'application/pdf', dataUrl: 'data:application/pdf;base64,JVBERi0=' },
    ],
  }, readyRuntimeDependencies(client));
  assert.equal(streamResult.ok, true, streamResult.message);
  assert.equal(streamResult.output.text, 'Reviewed image and PDF.');
  assert.deepEqual(partials, ['Reviewed ', 'Reviewed image and PDF.']);
  assert.deepEqual(uploads.map((item) => item.mimeType), ['image/png', 'application/pdf']);
  assert.deepEqual(streamInputs[0].messages, [{
    role: 'user',
    text: '',
    parts: [
      { type: 'text', text: 'Compare the diagram and PDF report.' },
      { type: 'artifact-ref', artifactId: 'owned-stream-1', mediaType: 'image/png', displayName: 'diagram.png' },
      { type: 'artifact-ref', artifactId: 'owned-stream-2', mediaType: 'application/pdf', displayName: 'report.pdf' },
    ],
  }]);

  const executeInputs = [];
  const textClient = fakeLocalAppClient({
    async uploadArtifact(input) {
      return { artifactId: `owned-text-${input.mimeType}`, sizeBytes: input.bytes.byteLength, mimeType: input.mimeType };
    },
    async executeScenario(input) {
      executeInputs.push(input);
      return { output: { type: 'text-generate', finishReason: 'stop', items: [{ type: 'text', text: 'Both attachments read.' }] } };
    },
  });
  const textResult = await runLabCapability({
    capabilityId: 'text.generate',
    prompt: 'Summarize both attachments.',
    attachments: [
      { id: 'img-1', kind: 'image', name: 'chart.png', mimeType: 'image/png', dataUrl: 'data:image/png;base64,AQID' },
      { id: 'doc-1', kind: 'pdf', name: 'brief.pdf', mimeType: 'application/pdf', dataUrl: 'data:application/pdf;base64,JVBERi0=' },
    ],
  }, readyRuntimeDependencies(textClient));
  assert.equal(textResult.ok, true, textResult.message);
  assert.deepEqual(executeInputs[0].messages[0].parts, [
    { type: 'text', text: 'Summarize both attachments.' },
    { type: 'artifact-ref', artifactId: 'owned-text-image/png', mediaType: 'image/png', displayName: 'chart.png' },
    { type: 'artifact-ref', artifactId: 'owned-text-application/pdf', mediaType: 'application/pdf', displayName: 'brief.pdf' },
  ]);
});

test('Lab: music-capability-profile reads Seed-VC maxReferenceDurationSeconds (25s) and refuses to guess missing detail', async () => {
  const {
    projectStudioMusicCapabilities,
    projectStudioMusicTranscriptionProfiles,
    projectStudioVoiceConvertProfiles,
  } = await import(pathToFileURL(path.join(buildModule(), 'studio-modules/studio-media/music-capability-profile.js')).href);

  const missingDetailSelection = {
    capabilityContract: 'music.generate',
    state: 'ready',
    capabilityProfile: {
      wireDialect: 'audiocpp.cli',
      inputRoles: [
        { role: 'source', mediaKind: 'audio', minItems: 1, maxItems: 1, maxItemBytes: 536870912, acceptedMimeTypes: ['audio/wav'], carrierMode: 'artifact_only' },
        { role: 'reference', mediaKind: 'audio', minItems: 1, maxItems: 1, maxItemBytes: 536870912, acceptedMimeTypes: ['audio/wav'], carrierMode: 'artifact_only' },
        { role: 'score', mediaKind: 'score', minItems: 0, maxItems: 1, maxItemBytes: 1048576, acceptedMimeTypes: ['text/vnd.abc'], carrierMode: 'artifact_only' },
      ],
      silentIgnoreFields: [],
    },
    resource: { oneofKind: 'local', local: {} },
  };
  assert.equal(projectStudioMusicCapabilities(missingDetailSelection), null);
  assert.deepEqual(projectStudioMusicTranscriptionProfiles(missingDetailSelection), []);
  assert.deepEqual(projectStudioVoiceConvertProfiles(missingDetailSelection), []);

  const seedVcSelection = {
    capabilityContract: 'audio.voice.convert',
    state: 'ready',
    capabilityProfile: {
      wireDialect: 'audiocpp.cli',
      inputRoles: [
        { role: 'source', mediaKind: 'audio', minItems: 1, maxItems: 1, maxItemBytes: 536870912, acceptedMimeTypes: ['audio/wav'], carrierMode: 'artifact_only' },
        { role: 'reference', mediaKind: 'audio', minItems: 1, maxItems: 1, maxItemBytes: 536870912, acceptedMimeTypes: ['audio/wav'], carrierMode: 'artifact_only' },
      ],
      silentIgnoreFields: [],
      detail: {
        oneofKind: 'speech',
        speech: {
          supportedAudioFormats: ['wav'],
          supportedLanguages: [],
          supportsNativeStreaming: false,
          supportsLanguageSelection: false,
          supportsTimestamps: false,
          supportsDiarization: false,
          supportsVoiceCloning: false,
          supportsLocalOnly: true,
          supportedVoiceRefKinds: [],
          maxReferenceBytes: 536870912,
          maxReferenceDurationSeconds: 25,
          maxSourceDurationSeconds: 600,
          supportsSemitoneShift: true,
          minSemitoneShift: -12,
          maxSemitoneShift: 12,
          supportsRange: true,
        },
      },
    },
    resource: { oneofKind: 'local', local: {} },
  };
  const seedVcProfiles = projectStudioVoiceConvertProfiles(seedVcSelection);
  assert.equal(seedVcProfiles.length, 1);
  assert.deepEqual(seedVcProfiles[0].targetKinds, ['reference-audio']);
  assert.equal(seedVcProfiles[0].maxSourceSeconds, 600);
  assert.equal(seedVcProfiles[0].maxTargetSeconds, 25);

  // Omitting maxReferenceDurationSeconds must NOT fall back to 600s.
  const withoutMaxRefDuration = structuredClone(seedVcSelection);
  delete withoutMaxRefDuration.capabilityProfile.detail.speech.maxReferenceDurationSeconds;
  assert.deepEqual(projectStudioVoiceConvertProfiles(withoutMaxRefDuration), []);

  // Typed VoiceReferenceKind values ('preset', 'voice_asset', 'provider_voice_ref') project without guessing.
  const typedRefsSelection = structuredClone(withoutMaxRefDuration);
  typedRefsSelection.capabilityProfile.detail.speech.supportedVoiceRefKinds = ['preset', 'voice_asset', 'provider_voice_ref'];
  const typedRefsProfiles = projectStudioVoiceConvertProfiles(typedRefsSelection);
  assert.equal(typedRefsProfiles.length, 1);
  assert.deepEqual(typedRefsProfiles[0].targetKinds, ['preset', 'voice-asset']);
  assert.equal(typedRefsProfiles[0].maxTargetSeconds, undefined);

  // Music scoreMode='optional' without declared scoreFormats/scoreConditioning must NOT fabricate defaults.
  const incompleteScoreMusic = {
    capabilityContract: 'music.generate',
    state: 'ready',
    capabilityProfile: {
      wireDialect: 'audiocpp.cli',
      inputRoles: [
        { role: 'score', mediaKind: 'score', minItems: 0, maxItems: 1, maxItemBytes: 1048576, acceptedMimeTypes: ['text/vnd.abc'], carrierMode: 'artifact_only' },
      ],
      silentIgnoreFields: [],
      detail: {
        oneofKind: 'music',
        music: {
          lyricsMode: 'required',
          maxDurationSeconds: 180,
          defaultDurationSeconds: 20,
          supportsSeed: true,
          supportsInstrumental: false,
          supportsGeneratedScore: false,
          scoreMode: 'optional',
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
  };
  const projectedMusic = projectStudioMusicCapabilities(incompleteScoreMusic);
  assert.equal(projectedMusic?.generation.length, 1);
  assert.equal(projectedMusic?.generation[0].scoreMode, 'unsupported');
  assert.deepEqual(projectedMusic?.transcription, []);
});

test('Lab: audio.voice.convert enforces Seed-VC 25s maxReferenceDurationSeconds before submit', async () => {
  const { runLabCapability } = await importLabRuntime();
  let submits = 0;
  let uploads = 0;
  const client = fakeLocalAppClient({
    async submitScenarioJob() { submits++; throw new Error('must not submit over-limit target'); },
  });
  client.storage.assets.stat = async (relativePath) => ({ relativePath, mediaType: 'audio/wav', sizeBytes: 1000 });
  client.ai.artifacts.upload = async () => {
    uploads += 1;
    if (uploads === 1) {
      return { artifactId: 'source-20s', mimeType: 'audio/wav', sizeBytes: 1000, audioInfo: { sampleRateHz: 48000, channels: 1, frameCount: 48000 * 20, durationMs: 20000 } };
    }
    return { artifactId: 'target-26s', mimeType: 'audio/wav', sizeBytes: 1000, audioInfo: { sampleRateHz: 48000, channels: 1, frameCount: 48000 * 26, durationMs: 26000 } };
  };
  client.aiConfig = {
    get: async () => ({
      effectiveSelections: [{
        capabilityContract: 'audio.voice.convert',
        state: 'ready',
        capabilityProfile: {
          wireDialect: 'audiocpp.cli',
          inputRoles: [
            { role: 'source', mediaKind: 'audio', minItems: 1, maxItems: 1, maxItemBytes: 536870912, acceptedMimeTypes: ['audio/wav'], carrierMode: 'artifact_only' },
            { role: 'reference', mediaKind: 'audio', minItems: 1, maxItems: 1, maxItemBytes: 536870912, acceptedMimeTypes: ['audio/wav'], carrierMode: 'artifact_only' },
          ],
          silentIgnoreFields: [],
          detail: {
            oneofKind: 'speech',
            speech: {
              supportedAudioFormats: ['wav'],
              supportedLanguages: [],
              supportsNativeStreaming: false,
              supportsLanguageSelection: false,
              supportsTimestamps: false,
              supportsDiarization: false,
              supportsVoiceCloning: false,
              supportsLocalOnly: true,
              supportedVoiceRefKinds: [],
              maxReferenceBytes: 536870912,
              maxReferenceDurationSeconds: 25,
              maxSourceDurationSeconds: 600,
              supportsRange: true,
              supportsSemitoneShift: true,
              minSemitoneShift: -12,
              maxSemitoneShift: 12,
            },
          },
        },
        resource: { oneofKind: 'local', local: {} },
      }],
    }),
  };
  const rejected = await runLabCapability({
    capabilityId: 'audio.voice.convert',
    prompt: '',
    parameters: {
      sourceRelativePath: 'input/vocal.wav',
      sourceMimeType: 'audio/wav',
      targetKind: 'reference-audio',
      targetRelativePath: 'input/target-26s.wav',
      targetMimeType: 'audio/wav',
    },
  }, readyRuntimeDependencies(client, {
    createScenarioJobClient() { return {}; },
    runners: { async voiceConvert() { throw new Error('must not dispatch over-limit Seed-VC target'); } },
  }));
  assert.equal(rejected.ok, false);
  assert.equal(rejected.reason, 'input-invalid');
  assert.equal(submits, 0);
});

test('Lab: voice.create HTTPS reference URI and audio.transcribe FLAC upload use canonical inputs[] rail', async () => {
  const { runLabCapability } = await importLabRuntime();
  const source = 'reference-audio';
  const asset = localVoiceAsset(source);
  const submitted = localVoiceJob('submitted', source);
  const completed = localVoiceJob('completed', source);
  const calls = [];
  const client = fakeLocalAppClient({
    async submitScenarioJob(spec) {
      calls.push(['submit', spec]);
      return { job: submitted };
    },
    async subscribeScenarioJob() {
      return localScenarioJobSubscription([{ eventType: 'completed', sequence: '1', traceId: completed.traceId, timestamp: null, job: completed }]);
    },
    async getScenarioJob() {
      return { job: completed, asset, voiceReference: { kind: 'voice_asset_id', voiceAssetId: asset.voiceAssetId } };
    },
    async listVoiceAssets() {
      return { assets: [asset], nextPageToken: '' };
    },
  });
  const uriResult = await runLabCapability({
    capabilityId: 'voice.create',
    prompt: 'Reference voice transcript',
    parameters: {
      creationSource: source,
      referenceAudioUri: 'https://media.example.test/ref.wav',
      languageHints: 'en',
      preferredName: 'URI voice',
    },
  }, readyRuntimeDependencies(client));
  assert.equal(uriResult.ok, true, uriResult.message);
  assert.deepEqual(calls[0], ['submit', {
    type: 'voice-create',
    creationSource: source,
    inputs: [{ role: 'reference', mediaKind: 'audio', ref: { httpsUrl: 'https://media.example.test/ref.wav' } }],
    languageHints: ['en'],
    preferredName: 'URI voice',
    text: 'Reference voice transcript',
  }]);

  const {
    createNimiLocalAppAIConsumptionClient,
    validateNimiLocalAppArtifactUploadResult,
    validateNimiLocalAppArtifactUploadShellInput,
  } = await import('@nimiplatform/sdk/app');
  const transcribeCalls = [];
  const flacBytes = new Uint8Array([0x66, 0x4c, 0x61, 0x43]);
  const flacClient = fakeLocalAppClient({
    async uploadArtifact(input) {
      const validatedInput = validateNimiLocalAppArtifactUploadShellInput(input);
      assert.deepEqual(validatedInput.audioPreparation, { profile: 'canonical-pcm-v1' });
      return validateNimiLocalAppArtifactUploadResult({
        artifactId: 'artifact-flac-1',
        sizeBytes: 6444,
        mimeType: 'audio/wav',
        expiresAt: { seconds: '1800000000', nanos: 0 },
        audioInfo: { sampleRateHz: 16000, channels: 1, frameCount: 1600, durationMs: 100 },
      }, validatedInput);
    },
  });
  const flacResult = await runLabCapability({
    capabilityId: 'audio.transcribe',
    prompt: '',
    parameters: {
      audioFile: { name: 'clip.flac', mimeType: 'audio/flac', sizeBytes: flacBytes.byteLength, bytes: flacBytes },
      mimeType: 'audio/flac',
    },
  }, readyRuntimeDependencies(flacClient, {
    createScenarioJobClient() { return {}; },
    runners: {
      async speechTranscribe(input) {
        transcribeCalls.push(input);
        return {
          ok: true,
          capabilityId: 'audio.transcribe',
          message: 'transcribed',
          output: { kind: 'transcript', text: 'flac text', jobId: 'job-flac', jobStatus: 'COMPLETED', artifactCount: 0 },
        };
      },
    },
  }));
  assert.equal(flacResult.ok, true, flacResult.message);
  assert.deepEqual(transcribeCalls[0].inputs, [{ role: 'source', mediaKind: 'audio', ref: { artifactId: 'artifact-flac-1' } }]);
  assert.equal(transcribeCalls[0].mimeType, 'audio/wav');
  assert.equal(transcribeCalls[0].audio, undefined);
  assert.equal(transcribeCalls[0].audioUrl, undefined);

  const badMime = await runLabCapability({
    capabilityId: 'audio.transcribe',
    prompt: '',
    parameters: {
      audioFile: { name: 'clip.webm', mimeType: 'audio/webm', sizeBytes: 4, bytes: flacBytes },
      mimeType: 'audio/webm',
    },
  }, readyRuntimeDependencies(flacClient, {
    runners: { async speechTranscribe() { throw new Error('must not dispatch unsupported upload MIME'); } },
  }));
  assert.equal(badMime.ok, false);
  assert.equal(badMime.reason, 'input-invalid');
});

test('Lab studio-voice FLAC transcription and reference-voice creation pass real SDK canonical-pcm-v1 validation end-to-end', async () => {
  const { runLabCapability } = await importLabRuntime();
  const { createNimiLocalAppAIConsumptionClient } = await import('@nimiplatform/sdk/app');

  const flacBytes = new Uint8Array([0x66, 0x4c, 0x61, 0x43, 0x00, 0x00, 0x00, 0x22]);
  const shellUploads = [];
  const submittedJobs = [];
  const source = 'reference-audio';
  const asset = localVoiceAsset(source);
  const submitted = localVoiceJob('submitted', source, { jobId: 'job-flac-voice' });
  const completed = localVoiceJob('completed', source, { jobId: 'job-flac-voice' });
  const unavailable = () => async () => { throw new Error('unexpected shell call'); };

  const realAi = createNimiLocalAppAIConsumptionClient({
    text: { generateCandidate: unavailable(), streamTurn: unavailable() },
    scenario: { execute: unavailable() },
    scenarioJobs: {
      async submit(spec) {
        submittedJobs.push(spec);
        return { job: submitted };
      },
      async get() {
        return {
          job: completed,
          asset,
          voiceReference: { kind: 'voice_asset_id', voiceAssetId: asset.voiceAssetId },
        };
      },
      async subscribe() {
        return localScenarioJobSubscription([{
          eventType: 'completed',
          sequence: '1',
          traceId: completed.traceId,
          timestamp: null,
          job: completed,
        }]);
      },
      cancel: unavailable(),
    },
    artifacts: {
      read: unavailable(),
      async upload(shellInput) {
        shellUploads.push(shellInput);
        assert.equal(shellInput.mimeType, 'audio/flac');
        assert.deepEqual(shellInput.audioPreparation, { profile: 'canonical-pcm-v1' });
        return {
          artifactId: `artifact-flac-canonical-${shellUploads.length}`,
          sizeBytes: 6444,
          mimeType: 'audio/wav',
          expiresAt: { seconds: '1800000000', nanos: 0 },
          audioInfo: { sampleRateHz: 16000, channels: 1, frameCount: 1600, durationMs: 100 },
        };
      },
    },
    voiceAssets: {
      async list() {
        return { assets: [asset], nextPageToken: '' };
      },
      delete: unavailable(),
    },
    videoSessions: {
      open: unavailable(),
      submitFrame: unavailable(),
      read: unavailable(),
      close: unavailable(),
    },
    realtime: {
      open: unavailable(),
      appendInput: unavailable(),
      submitOwnerControl: unavailable(),
      subscribe: unavailable(),
      interruptOutput: unavailable(),
      close: unavailable(),
    },
  });

  // Prove the real SDK validator is active and rejects raw FLAC without canonical-pcm-v1 preparation.
  await assert.rejects(
    () => realAi.artifacts.upload({ bytes: flacBytes, mimeType: 'audio/flac' }),
    /canonical audio preparation/u,
  );
  assert.equal(shellUploads.length, 0);

  const client = {
    ...fakeLocalAppClient(),
    ai: realAi,
  };

  // 1. Speech transcription with real FLAC input through real SDK validation
  const transcribeCalls = [];
  const sttResult = await runLabCapability({
    capabilityId: 'audio.transcribe',
    prompt: '',
    scenarioId: 'stt-flac-real-sdk',
    parameters: {
      audioFile: { name: 'recording.flac', mimeType: 'audio/flac', sizeBytes: flacBytes.byteLength, bytes: flacBytes },
      mimeType: 'audio/flac',
    },
  }, readyRuntimeDependencies(client, {
    createScenarioJobClient() { return {}; },
    runners: {
      async speechTranscribe(input) {
        transcribeCalls.push(input);
        return {
          ok: true,
          capabilityId: 'audio.transcribe',
          message: 'transcribed',
          output: { kind: 'transcript', text: 'canonical flac transcript', jobId: 'job-flac-stt', jobStatus: 'COMPLETED', artifactCount: 0 },
        };
      },
    },
  }));
  assert.equal(sttResult.ok, true, sttResult.message);
  assert.equal(shellUploads.length, 1);
  assert.deepEqual(shellUploads[0].audioPreparation, { profile: 'canonical-pcm-v1' });
  assert.equal(transcribeCalls.length, 1);
  assert.equal(transcribeCalls[0].mimeType, 'audio/wav');
  assert.deepEqual(transcribeCalls[0].inputs, [{
    role: 'source',
    mediaKind: 'audio',
    ref: { artifactId: 'artifact-flac-canonical-1' },
  }]);

  // 2. Reference voice creation with real FLAC input through real SDK validation
  const voiceResult = await runLabCapability({
    capabilityId: 'voice.create',
    prompt: 'FLAC reference voice sample.',
    scenarioId: 'voice-flac-real-sdk',
    parameters: {
      creationSource: source,
      referenceAudioFile: { name: 'reference.flac', mimeType: 'audio/flac', sizeBytes: flacBytes.byteLength, bytes: flacBytes },
      languageHints: 'en',
      preferredName: 'Canonical FLAC Voice',
    },
  }, readyRuntimeDependencies(client));
  assert.equal(voiceResult.ok, true, voiceResult.message);
  assert.equal(shellUploads.length, 2);
  assert.deepEqual(shellUploads[1].audioPreparation, { profile: 'canonical-pcm-v1' });
  assert.equal(submittedJobs.length, 1);
  assert.deepEqual(submittedJobs[0], {
    type: 'voice-create',
    creationSource: source,
    inputs: [{ role: 'reference', mediaKind: 'audio', ref: { artifactId: 'artifact-flac-canonical-2' } }],
    languageHints: ['en'],
    preferredName: 'Canonical FLAC Voice',
    text: 'FLAC reference voice sample.',
  });
  assert.equal(voiceResult.output.voiceAssetId, asset.voiceAssetId);
});
