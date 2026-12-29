import test from 'node:test';
import assert from 'node:assert/strict';
import { createNimiAppPersonaMediaClient, createNimiAppPersonaMediaRuntimeClient, projectPersonaReadiness,
  type NimiPersonaMediaInput, type NimiPersonaMediaReceipt, type NimiPersonaMediaAccessInput } from './local-app-persona-media.js';

const hash = 'a'.repeat(64);
const base = { personaCharacterId: 'p', baseContentHash: hash, baseContentRevision: 3, role: 'avatar' as const };
const media = { ...base, action: 'prepare' as const, relativePath: 'art/portrait.png', mediaType: 'image/png', sizeBytes: 2048,
  sha256: 'sha256:' + hash, requestId: 'selected-1' };
const selected = { ...base, resourceId: 'file-1' };
const receipt: NimiPersonaMediaReceipt = {
  resourceId: 'file-1', role: 'avatar', publicationGeneration: null, ready: false, sha256: media.sha256, mediaType: media.mediaType, sizeBytes: 2048,
  deliveryAccess: 'SIGNED', deliveryState: 'PROCESSING', uploadState: 'PREPARED', putConfirmed: false,
  failureCode: '', expiresAt: '2027-01-05T11:13:24.000Z', revocationNotBefore: '',
};
const ready = { ...receipt, publicationGeneration: 7, uploadState: 'COMMITTED' as const, deliveryState: 'READY' as const, ready: true };
const access = { ...selected, expectedPublicationGeneration: ready.publicationGeneration, sha256: media.sha256, confirmed: true as const, expectedAccess: 'SIGNED' as const, deliveryAccess: 'PUBLIC' as const };
const projection = { personaCharacterId: 'p', worldId: 'w', sourceHash: hash, contentHash: hash, contentRevision: 3,
  validityStatus: 'valid', coverageStatus: 'blocked', publicMediaIssues: [], discoveryBlockers: ['source_not_public'], packetBlockers: ['profile_incomplete'] };
const fail = async (): Promise<never> => { throw new Error('unexpected call'); };

test('private media binds a reviewed file, revision and action, never a caller-selected destination', async () => {
  let calls = 0;
  const client = createNimiAppPersonaMediaClient({ inspectMedia: fail, setAccess: fail,
    async storeMedia() { calls++; return receipt; },
  });
  for (const change of [{ ownerAccountId: 'x' }, { relativePath: '../x' }, { mediaType: 'text/html' }, { sizeBytes: 0 },
    { requestId: ' ' }, { role: 'voiceSample' }, { deliveryAccess: 'PUBLIC' }, { uploadUrl: 'https://example.invalid' },
    { action: 'status' }, { expectedPublicationGeneration: 1 }, { resourceId: 'file-other' }, { action: 'publish' }, { baseContentRevision: -1 }]) {
    await assert.rejects(client.storeMedia({ ...media, ...change } as NimiPersonaMediaInput));
  }
  assert.equal(calls, 0);
  assert.deepEqual(await client.storeMedia(media), receipt);
  await assert.rejects(client.storeMedia({ ...media, action: 'status', resourceId: 'other' }));
});

test('existing Realm cover formats are readable without widening managed uploads', async () => {
  const role = 'profileCover';
  const personaCharacterId = 'p'.repeat(512);
  let stores = 0;
  for (const mediaType of ['image/avif', 'image/svg+xml']) {
    const client = createNimiAppPersonaMediaClient({
      async storeMedia() { stores++; return { ...receipt, role, mediaType }; },
      async inspectMedia() { return { ...ready, role, mediaType }; },
      async setAccess(input) { return { ...ready, role, mediaType, deliveryAccess: input.deliveryAccess, publicationGeneration: 8 }; },
    });
    assert.equal((await client.inspectMedia({ ...selected, personaCharacterId, role })).mediaType, mediaType);
    assert.equal((await client.setAccess({ ...access, personaCharacterId, role })).mediaType, mediaType);
    await assert.rejects(client.inspectMedia({ ...selected, personaCharacterId: personaCharacterId + 'p', role }));
    await assert.rejects(client.storeMedia({ ...media, role, mediaType }));
  }
  assert.equal(stores, 0);
  const bad = createNimiAppPersonaMediaClient({ storeMedia: fail, setAccess: fail, inspectMedia: async () => ({ ...ready, mediaType: 'image/bmp' }) });
  await assert.rejects(bad.inspectMedia(selected));
});

test('the managed file limit does not cap metadata for a Realm voice sample', async () => {
  const role = 'voiceSample' as const;
  const mediaType = 'audio/wav';
  const localLimit = 32 * 1024 * 1024;
  const realmLimit = 128 * 1024 * 1024;
  let stored = 0;
  let sizeBytes = localLimit;
  const client = createNimiAppPersonaMediaClient({
    async storeMedia() { stored++; return { ...receipt, role, mediaType, sizeBytes }; },
    async inspectMedia(target) {
      return { ...ready, role: target.role, mediaType: target.role === role ? mediaType : 'image/png', sizeBytes };
    },
    async setAccess(input) {
      return { ...ready, role, mediaType, sizeBytes, deliveryAccess: input.deliveryAccess, publicationGeneration: 8 };
    },
  });
  const upload = { ...media, role, mediaType, sizeBytes };
  assert.equal((await client.storeMedia(upload)).sizeBytes, localLimit);
  await assert.rejects(client.storeMedia({ ...upload, sizeBytes: localLimit + 1 }));
  assert.equal(stored, 1);
  for (sizeBytes of [localLimit + 1, realmLimit]) {
    assert.equal((await client.inspectMedia({ ...selected, role })).sizeBytes, sizeBytes);
    assert.equal((await client.setAccess({ ...access, role })).sizeBytes, sizeBytes);
    await assert.rejects(client.inspectMedia(selected));
    await assert.rejects(client.storeMedia(upload));
  }
  sizeBytes = realmLimit + 1;
  await assert.rejects(client.inspectMedia({ ...selected, role }));
  await assert.rejects(client.setAccess({ ...access, role }));
});

test('abandoning a published unclaimed upload conveys withdrawal without a generation', async () => {
  const canceled = { ...receipt, uploadState: 'CANCELED', deliveryAccess: 'PUBLIC', deliveryState: 'REVOKING' };
  const client = createNimiAppPersonaMediaClient({ inspectMedia: fail, setAccess: fail, storeMedia: async () => canceled });
  assert.deepEqual(await client.storeMedia({ ...media, action: 'cancel', resourceId: receipt.resourceId }), canceled);
});

test('media actions reject an unrelated upload phase and out-of-range inspection revisions', async () => {
  let inspections = 0;
  const client = createNimiAppPersonaMediaClient({
    async inspectMedia() { inspections++; return ready; },
    async setAccess() { return { ...receipt, uploadState: 'CANCELED', deliveryAccess: 'PUBLIC', deliveryState: 'REVOKING' }; },
    async storeMedia() { return receipt; },
  });
  await assert.rejects(client.storeMedia({ ...media, action: 'cancel', resourceId: receipt.resourceId }));
  await assert.rejects(client.storeMedia({ ...media, action: 'finalize', resourceId: receipt.resourceId }));
  await assert.rejects(client.setAccess(access));
  await assert.rejects(client.inspectMedia({ ...selected, baseContentRevision: 2147483648 }));
  await assert.rejects(client.setAccess({ ...access, baseContentRevision: 2147483648 }));
  assert.equal(inspections, 0);
  assert.deepEqual(await client.inspectMedia({ ...selected, baseContentRevision: 2147483647 }), ready);
});

test('the typed client checks an existing resource without a second prepare', async () => {
  let checks = 0;
  const client = createNimiAppPersonaMediaRuntimeClient({
    async storeLocalAppPersonaMedia(input) {
      assert.deepEqual(input, { ...media, action: checks ? 'status' : 'prepare', resourceId: checks ? 'file-1' : '' });
      const wire = checks++ ? ready : receipt;
      return { receipt: { ...wire, publicationGeneration: wire.publicationGeneration ?? undefined } };
    },
    inspectLocalAppPersonaMedia: fail, setLocalAppPersonaMediaAccess: fail, getLocalAppPersonaReadiness: fail,
  });
  const received = await client.storeMedia(media);
  assert.equal(received.ready, false);
  assert.equal((await client.storeMedia({ ...media, action: 'status', resourceId: received.resourceId })).ready, true);
  assert.equal(checks, 2);
});

test('a policy change needs explicit per-file confirmation and a matching receipt', async () => {
  let calls = 0;
  const client = createNimiAppPersonaMediaClient({ storeMedia: fail, inspectMedia: async () => ready,
    async setAccess(input) { calls++; return { ...ready, deliveryAccess: input.deliveryAccess, deliveryState: 'PUBLISHING', ready: false, publicationGeneration: null }; },
  });
  for (const patch of [{ confirmed: false }, { expectedAccess: 'OTHER' },
    ...[undefined, null, 0, -1, 1.1, 2147483648, '7'].map(expectedPublicationGeneration => ({expectedPublicationGeneration})), { sha256: 'x' }, { role: 'clone' }, { owner: 'other' }]) {
    await assert.rejects(client.setAccess({ ...access, ...patch } as NimiPersonaMediaAccessInput));
  }
  assert.equal(calls, 0);
  assert.equal((await client.inspectMedia(selected)).deliveryAccess, 'SIGNED');
  assert.equal((await client.setAccess(access)).ready, false);
  assert.equal(calls, 1);
});

test('rejects inconsistent media results and server-only fields', async () => {
  for (const patch of [{ ready: true }, { publicationGeneration: 1 }, { resourceId: '' }, { sha256: 'sha256:' + '0'.repeat(64) },
    { uploadUrl: 'https://example.invalid' }, { agentHandle: 'private' }, { deliveryState: 'UNKNOWN' }, { uploadState: 'OTHER' },
    { expiresAt: 'yesterday' }, { putConfirmed: true }, { deliveryAccess: 'PUBLIC' }]) {
    const client = createNimiAppPersonaMediaClient({ storeMedia: async () => ({ ...receipt, ...patch }), setAccess: fail, inspectMedia: fail });
    await assert.rejects(client.storeMedia(media));
  }
});

test('live checks stay distinct from stored profile coverage and are source-bound', () => {
  assert.deepEqual(projectPersonaReadiness(projection, 'p'), projection);
  for (const patch of [{ contentHash: '' }, { personaCharacterId: 'q' }, { ownerAccountId: 'hidden' }, { contentRevision: -1 },
    { discoveryBlockers: ['future'] }, { packetBlockers: null }, { publicMediaIssues: [{ path: 'x', refId: 'r', code: 'unknown' }] }]) {
    assert.throws(() => projectPersonaReadiness({ ...projection, ...patch }, 'p'));
  }
});

test('a delivery generation exists only for a verified receipt and stays pinned through the Runtime request', async () => {
  const controls: number[] = [];
  const client = createNimiAppPersonaMediaRuntimeClient({
    storeLocalAppPersonaMedia: fail, getLocalAppPersonaReadiness: fail,
    async inspectLocalAppPersonaMedia() { return { receipt: ready }; },
    async setLocalAppPersonaMediaAccess(input) {
      controls.push(input.expectedPublicationGeneration);
      return {receipt: { ...ready, deliveryAccess: input.deliveryAccess, publicationGeneration: 8 }};
    },
  });
  const snapshot = await client.inspectMedia(selected);
  assert.equal(snapshot.publicationGeneration, 7);
  assert.equal((await client.setAccess(access)).publicationGeneration, 8);
  assert.deepEqual(controls, [7]);
  await assert.rejects(client.setAccess({ ...access, expectedPublicationGeneration: 6 }));
  await assert.rejects(client.setAccess({ ...access, deliveryAccess: 'SIGNED' }));
  for (const publicationGeneration of [null, undefined, true, 0, 2147483648, 1.5, '7']) {
    const bad = createNimiAppPersonaMediaClient({ storeMedia: fail, setAccess: fail, inspectMedia: async () => ({ ...ready, publicationGeneration }) });
    await assert.rejects(bad.inspectMedia(selected));
  }
  const same = createNimiAppPersonaMediaClient({ storeMedia: fail, inspectMedia: fail, setAccess: async ({ deliveryAccess }) =>
    ({ ...ready, deliveryAccess }) });
  await assert.rejects(same.setAccess(access));
  assert.equal((await same.setAccess({ ...access, deliveryAccess: 'SIGNED' })).publicationGeneration, 7);
  const queued = createNimiAppPersonaMediaRuntimeClient({
    storeLocalAppPersonaMedia: fail, getLocalAppPersonaReadiness: fail, inspectLocalAppPersonaMedia: fail,
    async setLocalAppPersonaMediaAccess() {
      return { receipt: { ...ready, ready: false, deliveryAccess: 'PUBLIC', deliveryState: 'PUBLISHING', publicationGeneration: undefined } };
    },
  });
  assert.equal((await queued.setAccess(access)).publicationGeneration, null);
  await assert.rejects(queued.setAccess({ ...access, deliveryAccess: 'SIGNED' }));
});
