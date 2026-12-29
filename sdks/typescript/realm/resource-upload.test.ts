import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import type { ResourceUploadReceiptDto, ResourceDirectUploadSessionDto, CreateMediaDirectUploadDto } from '../core-generated/realm-typed-client';
import { finalizeNimiRealmTransferredFile, uploadNimiRealmResourceFile, type NimiRealmResourceUploadApi } from './resource-upload.js';

const destination = { kind: 'profile', objectId: 'owner', purpose: 'avatar' } as const;
const file = new Blob(['verified original'], { type: 'image/png' });
test('account retirement during the last hashing chunk stops the first upload request', async () => {
  const controller = new AbortController();
  let preparations = 0;
  const realm = { resources: { createImageDirectUpload() { preparations++; throw Error('unexpected prepare'); } } } as unknown as NimiRealmResourceUploadApi;
  await assert.rejects(uploadNimiRealmResourceFile(realm, { kind: 'image', destination, file, failureMessage: 'upload failed',
    options: { signal: controller.signal }, onProgress: p => { if (p.phase === 'hashing') controller.abort(); } }), { name: 'AbortError' });
  assert.equal(preparations, 0);
});

const hash = createHash('sha256').update('verified original').digest('hex');
function detail(state: 'PROCESSING' | 'PUBLISHING' | 'READY' | 'FAILED' = 'READY'): ResourceUploadReceiptDto {
  return { id: 'resource-1', resourceType: 'IMAGE', mimeType: 'image/png', status: state === 'PROCESSING' ? 'PENDING' : state === 'FAILED' ? 'FAILED' : 'READY', hashSha256: hash, sizeBytes: file.size, controllerId: 'owner', controllerKind: 'ACCOUNT', deliveryAccess: 'SIGNED', width: 100, height: 100, durationSec: null, worldId: null, sourceRef:null, publicationGeneration: state==='READY'?1:null,
    deliveryStatus: { state, failureCode: state === 'FAILED' ? 'MEDIA_ORIGINAL_HASH_MISMATCH' : null, revocationNotBefore: null },
    delivery: state === 'READY' ? { resourceId: 'resource-1', contentVersion: hash, publicationGeneration: 1, policyVersion: 'v1', expiresAt: '2026-10-26T00:05:00Z', images: [], previewUrl: null, originalUrl: 'https://media.example/original', video: null } : null };
}
function fake(initial: ResourceUploadReceiptDto = detail()) {
  let prepared: CreateMediaDirectUploadDto | undefined;
  let finalized: unknown;
  let cancelled = false;
  let polls = 0;
  const prepare = async (request: { body: CreateMediaDirectUploadDto }): Promise<ResourceDirectUploadSessionDto> => {
    prepared = request.body;
    return { resourceId: 'resource-1', requestId: request.body.requestId, resourceType: 'IMAGE', deliveryAccess: 'SIGNED', status: 'PENDING', transport: { method: 'PUT', bodyKind: 'BINARY', contentType: request.body.mimeType }, uploadUrl: 'https://upload.example/staging', expiresIn: 300 };
  };
  const receipt = (row: ResourceUploadReceiptDto): ResourceUploadReceiptDto => ({
    ...row, deliveryStatus:{ ...row.deliveryStatus, upload: {
      expectedHash: prepared!.hashSha256, expectedSize:prepared!.sizeBytes, expectedMime:prepared!.mimeType,
      requestId: prepared!.requestId, expiresAt:'2031-01-01T00:00:00.000Z',
      state:row.status==='READY'?'COMMITTED':row.status==='FAILED'?'FAILED':'QUEUED',
    }},
  });
  const api: NimiRealmResourceUploadApi = { resources: {
    createImageDirectUpload: prepare, createVideoDirectUpload: prepare, createAudioDirectUpload: prepare,
    finalizeResource: async (request) => { finalized = request; return receipt(initial); },
    getResourceUpload: async ({path}) => { assert.equal(path.requestId,prepared?.requestId); polls++; return receipt(detail()); },
    cancelResourceUpload: async () => { cancelled = true; return detail('FAILED'); },
  } };
  return { api, prepared: () => prepared, finalized: () => finalized, polls: () => polls, cancelled: () => cancelled };
}

test('uploads exact bytes through the declared binary transport and commits only the intent ID', async () => {
  const x = fake(); let transport: RequestInit | undefined;
  const result = await uploadNimiRealmResourceFile(x.api, { kind: 'image', destination, file, requestId: 'request-1', metadata: { label: 'Example' }, fetchImpl: async (_url, init) => { transport = init; return new Response(null, { status: 200 }); } });
  assert.equal(x.prepared()?.hashSha256, hash); assert.equal(x.prepared()?.sizeBytes, file.size);
  assert.deepEqual(x.prepared()?.destination, destination);
  assert.equal(x.prepared()?.deliveryAccess, 'SIGNED');
  assert.deepEqual(x.finalized(), { path: { resourceId: 'resource-1' }, body: { requestId: 'request-1' } });
  assert.equal(transport?.body, file); assert.equal(transport?.method, 'PUT'); assert.equal(transport?.credentials, 'omit');
  assert.equal(result.resource.deliveryStatus.state, 'READY');
});

test('does not mistake prepared bytes for effective publication', async () => {
  const x = fake(detail('PUBLISHING'));
  await uploadNimiRealmResourceFile(x.api, { kind: 'image', destination, file, fetchImpl: async () => new Response(null, { status: 200 }) });
  assert.equal(x.polls(), 1);
});

test('resuming a saved transfer reads the exact request and only submits a matching unexpired preparation', async () => {
  const transfer = { resourceId: 'resource-1', requestId: 'saved-1', resourceType: 'IMAGE', deliveryAccess: 'SIGNED',
    hashSha256: hash, sizeBytes: file.size, contentType: 'image/png' } as const;
  const pending = { expectedHash: hash, expectedSize: file.size, expectedMime: 'image/png',
    requestId: transfer.requestId, expiresAt: new Date(Date.now() + 60000).toISOString(), state: 'PREPARED' } as const;
  const complete = detail();
  const ready: ResourceUploadReceiptDto = { ...complete, deliveryStatus: {
    ...complete.deliveryStatus, upload: { ...pending, state: 'COMMITTED' },
  } };
  for (const [patch, expected] of [
    [{}, ['read', 'submit']],
    [{ state: 'QUEUED' }, ['read', 'read']],
    [{ state: 'COMMITTED' }, ['read']],
    [{ expectedSize: file.size + 1 }, null],
    [{ requestId: 'other' }, null],
    [{ expiresAt: new Date(0).toISOString() }, null],
    [{ expiresAt: 'invalid' }, null],
  ] as const) {
    const calls: string[] = [];
    const processing = detail('PROCESSING');
    const row: ResourceUploadReceiptDto = { ...processing, deliveryStatus: {
      ...processing.deliveryStatus, upload: { ...pending, ...patch },
    } };
    const realm: NimiRealmResourceUploadApi = { resources: { ...fake().api.resources,
      async getResourceUpload({ path }) {
        assert.equal(path.requestId, transfer.requestId);
        calls.push('read');
        return calls.length > 1 || row.deliveryStatus.upload?.state === 'COMMITTED' ? ready : row;
      },
      async finalizeResource({ path, body }) {
        assert.deepEqual({ path, body }, { path: { resourceId: transfer.resourceId }, body: { requestId: transfer.requestId } });
        calls.push('submit');
        return ready;
      },
    } };
    const result = finalizeNimiRealmTransferredFile(realm, transfer);
    if (expected) assert.equal(await result, ready);
    else await assert.rejects(result);
    assert.deepEqual(calls, expected ?? ['read']);
  }
});

test('rejects another resource with identical bytes in the delivery', async () => {
  const initial = detail();
  const x = fake({ ...initial, delivery: { ...initial.delivery!, resourceId: 'another-id' } });
  await assert.rejects(uploadNimiRealmResourceFile(x.api, { kind: 'image', destination, file, fetchImpl: async () => new Response(null, { status: 200 }) }), /does not match/);
});

test('rejects measured hash mismatch and real processing failure', async () => {
  for (const resource of [{ ...detail(), hashSha256: 'b'.repeat(64) }, detail('FAILED')]) {
    const x = fake(resource);
    await assert.rejects(uploadNimiRealmResourceFile(x.api, { kind: 'image', destination, file, fetchImpl: async () => new Response(null, { status: 200 }) }));
  }
});

test('a terminal upload state wins over a stale processing projection without a second request', async () => {
  for (const state of ['FAILED','CANCELED'] as const) {
    const x = fake(detail('PROCESSING'));
    const finalize = x.api.resources.finalizeResource;
    const resources = {...x.api.resources, finalizeResource: async (...args: Parameters<typeof finalize>) => {
      const row = await finalize(...args);
      return {...row,deliveryStatus:{...row.deliveryStatus,upload:{...row.deliveryStatus.upload!,state}}};
    }};
    await assert.rejects(uploadNimiRealmResourceFile({resources}, {
      kind:'image', destination, file, fetchImpl: async()=>new Response(null,{status:200}),
    }));
    assert.equal(x.polls(),0);
  }
});

test('aborting processing attempts intent cancellation without forwarding the aborted signal', async () => {
  const abort = new AbortController(); const x = fake(detail('PROCESSING'));
  await assert.rejects(uploadNimiRealmResourceFile(x.api, { kind: 'image', destination, file, options: { signal: abort.signal }, onProgress: (p) => { if (p.phase === 'processing') abort.abort(); }, fetchImpl: async () => new Response(null, { status: 200 }) }));
  assert.equal(x.cancelled(), true);
});

test('does not finalize a failed binary transfer', async () => {
  const x = fake();
  await assert.rejects(uploadNimiRealmResourceFile(x.api, { kind: 'image', destination, file, requestId: 'retryable-request', fetchImpl: async () => new Response(null, { status: 403 }) }), (error: unknown) => {
    const details = (error as { details: Record<string, unknown> }).details;
    assert.equal(details.resourceId, 'resource-1'); assert.equal(details.requestId, 'retryable-request');
    return true;
  });
  assert.equal(x.finalized(), undefined);
});

test('normalizes browser MIME aliases and parameters before preparing the immutable upload', async () => {
  const x = fake({ ...detail(), mimeType: 'image/jpeg' });
  await uploadNimiRealmResourceFile(x.api, { kind: 'image', destination, file, contentType: 'image/jpg; charset=binary', fetchImpl: async (_url, init) => {
    assert.equal(new Headers(init?.headers).get('content-type'), 'image/jpeg'); return new Response(null, { status: 200 });
  } });
  assert.equal(x.prepared()?.mimeType, 'image/jpeg');
});

test('accepts an operation without a new grant and rejects changed access or generation', async () => {
  const run = (row: ResourceUploadReceiptDto) => uploadNimiRealmResourceFile(fake(row).api, {
    kind:'image', destination, file, fetchImpl:async()=>new Response(null,{status:200}),
  });
  assert.equal((await run({...detail(), delivery:null})).resource.delivery, null);
  for (const row of [{...detail(),deliveryAccess:'PUBLIC' as const},{...detail(),publicationGeneration:2},
    { ...detail(), delivery: null, publicationGeneration: 1.5 }]) {
    await assert.rejects(run(row), /does not match/);
  }
});
