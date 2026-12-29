import type {
  CreateMediaDirectUploadDto, RealmCreateAudioDirectUploadOperationRequest,
  RealmCreateImageDirectUploadOperationRequest, RealmCreateVideoDirectUploadOperationRequest,
  RealmFinalizeResourceOperationRequest, RealmGetResourceUploadOperationRequest,
  RealmCancelResourceUploadOperationRequest, RealmTypedCallOptions, ResourceUploadReceiptDto,
  ResourceDirectUploadSessionDto,
} from '../core-generated/realm-typed-client';
import { createNimiError } from '../types';
import { createSha256Hasher } from '../types/sha256.js';

export type NimiRealmResourceUploadKind = 'image' | 'video' | 'audio';
export type NimiRealmResourceUploadDeliveryAccess = 'PUBLIC' | 'SIGNED';
export type NimiRealmResourceUploadSession = ResourceDirectUploadSessionDto;
export type NimiRealmResourceUploadResource = ResourceUploadReceiptDto;
export type NimiRealmResourceUploadMetadata = Omit<CreateMediaDirectUploadDto, 'requestId' | 'hashSha256' | 'sizeBytes' | 'mimeType' | 'deliveryAccess' | 'destination'>;

export interface NimiRealmResourceUploadApi {
  readonly resources: {
    createAudioDirectUpload(request: RealmCreateAudioDirectUploadOperationRequest, options?: RealmTypedCallOptions): Promise<ResourceDirectUploadSessionDto>;
    createImageDirectUpload(request: RealmCreateImageDirectUploadOperationRequest, options?: RealmTypedCallOptions): Promise<ResourceDirectUploadSessionDto>;
    createVideoDirectUpload(request: RealmCreateVideoDirectUploadOperationRequest, options?: RealmTypedCallOptions): Promise<ResourceDirectUploadSessionDto>;
    finalizeResource(request: RealmFinalizeResourceOperationRequest, options?: RealmTypedCallOptions): Promise<ResourceUploadReceiptDto>;
    getResourceUpload(request: RealmGetResourceUploadOperationRequest, options?: RealmTypedCallOptions): Promise<ResourceUploadReceiptDto>;
    cancelResourceUpload(request: RealmCancelResourceUploadOperationRequest, options?: RealmTypedCallOptions): Promise<ResourceUploadReceiptDto>;
  };
}

/** Metadata for bytes already accepted by the upload transport. Contains no upload URL or credentials. */
export interface NimiRealmTransferredFile {
  readonly resourceId: string;
  readonly requestId: string;
  readonly resourceType: ResourceDirectUploadSessionDto['resourceType'];
  readonly deliveryAccess: NimiRealmResourceUploadDeliveryAccess;
  readonly hashSha256: string;
  readonly sizeBytes: number;
  readonly contentType: string;
}

export interface NimiRealmResourceUploadInput {
  readonly onTransferred?: (transfer: NimiRealmTransferredFile) => Promise<void>;
  readonly kind: NimiRealmResourceUploadKind;
  readonly destination: CreateMediaDirectUploadDto['destination'];
  readonly file: Blob;
  readonly fetchImpl?: typeof fetch;
  readonly fileName?: string;
  readonly contentType?: string;
  readonly deliveryAccess?: NimiRealmResourceUploadDeliveryAccess;
  readonly metadata?: NimiRealmResourceUploadMetadata;
  readonly requestId?: string;
  readonly processingTimeoutMs?: number;
  /** An account-scoped caller must not start a fresh cleanup write after losing its principal. */
  readonly cancelOnAbort?: boolean;
  readonly onProgress?: (progress: { phase: 'hashing' | 'uploading' | 'processing'; bytes: number; totalBytes: number }) => void;
  readonly failureMessage?: string;
  readonly options?: RealmTypedCallOptions;
}
export interface NimiRealmResourceUploadResult {
  readonly resourceId: string;
  readonly session: ResourceDirectUploadSessionDto;
  readonly resource: ResourceUploadReceiptDto;
}

function fail(phase: string, message: string, resourceId?: string, code?: string, requestId?: string): never {
  throw createNimiError({ message, reasonCode: phase === 'input' ? 'SDK_REALM_RESOURCE_UPLOAD_INPUT_INVALID' : 'REALM_RESOURCE_UPLOAD_FAILED', actionHint: phase === 'processing' ? 'inspect_or_resume_resource_processing' : 'inspect_realm_resource_upload', retryable: phase === 'processing', source: 'realm', details: { phase, ...(requestId ? { requestId } : {}), ...(resourceId ? { resourceId } : {}), ...(code ? { code } : {}) } });
}

async function hashFile(file: Blob, signal: AbortSignal | undefined, progress: NimiRealmResourceUploadInput['onProgress']): Promise<string> {
  const hash = createSha256Hasher();
  for (let offset = 0; offset < file.size; offset += 1024 * 1024) {
    signal?.throwIfAborted();
    const end = Math.min(offset + 1024 * 1024, file.size);
    hash.update(new Uint8Array(await file.slice(offset, end).arrayBuffer()));
    progress?.({ phase: 'hashing', bytes: end, totalBytes: file.size });
  }
  return hash.hex();
}

function wait(milliseconds: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); reject(signal?.reason ?? new DOMException('Aborted', 'AbortError')); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, milliseconds);
    signal?.addEventListener('abort', abort, { once: true });
  });
}

type FinalizeOptions = Pick<NimiRealmResourceUploadInput, 'options' | 'failureMessage' | 'processingTimeoutMs' | 'onProgress'>;

/** A saved transfer can outlive a successful submission whose reply was lost. */
export function finalizeNimiRealmTransferredFile(realm: NimiRealmResourceUploadApi, transfer: NimiRealmTransferredFile,
  input: FinalizeOptions = {}): Promise<ResourceUploadReceiptDto> {
  return finishTransfer(realm, transfer, input, 'resume');
}

async function finishTransfer(realm: NimiRealmResourceUploadApi, transfer: NimiRealmTransferredFile,
  input: FinalizeOptions, source: 'upload' | 'resume'): Promise<ResourceUploadReceiptDto> {
  const { resourceId, requestId } = transfer;
  const signal = input.options?.signal;
  signal?.throwIfAborted();
  const processingTimeout = input.processingTimeoutMs ?? 600000;
  if (!Number.isFinite(processingTimeout) || processingTimeout < 1 || processingTimeout > 7200000) fail('input', 'Invalid media processing timeout.');
  function failIntent(phase: string, message: string, id: string, code?: string): never { return fail(phase, message, id, code, requestId); }
  const submit = () => realm.resources.finalizeResource({ path: { resourceId }, body: { requestId } }, input.options);
  const read = () => realm.resources.getResourceUpload({ path: { requestId } }, input.options);
  let recovering = source === 'resume';
  let resource = await (recovering ? read() : submit());
  const deadline = Date.now() + processingTimeout;
  while (true) {
    signal?.throwIfAborted();
    const upload = resource.deliveryStatus.upload;
    if (resource.id !== resourceId || resource.resourceType !== transfer.resourceType
      || resource.deliveryAccess !== transfer.deliveryAccess || upload?.requestId !== requestId
      || upload.expectedHash !== transfer.hashSha256 || upload.expectedMime !== transfer.contentType
      || upload.expectedSize !== transfer.sizeBytes) {
      failIntent('finalize', 'The upload receipt does not match this operation.', resourceId);
    }
    if (upload.state === 'FAILED' || upload.state === 'CANCELED' || resource.status === 'FAILED'
      || resource.status === 'DELETED' || ['FAILED','UNAVAILABLE','REVOKING','REVOKED'].includes(resource.deliveryStatus.state)) failIntent('finalize', input.failureMessage || 'The media could not be verified or processed.', resourceId, resource.deliveryStatus.failureCode ?? undefined);
    if (upload.state === 'COMMITTED' && (resource.hashSha256 !== transfer.hashSha256
      || resource.sizeBytes !== transfer.sizeBytes || resource.mimeType !== transfer.contentType)) {
      failIntent('finalize', 'The accepted original does not match the uploaded bytes.', resourceId);
    }
    if (resource.status === 'READY' && resource.deliveryStatus.state === 'READY') {
      const delivery = resource.delivery;
      if (upload.state !== 'COMMITTED' || !Number.isSafeInteger(resource.publicationGeneration)
        || resource.publicationGeneration === null || resource.publicationGeneration < 1
        || (delivery && (delivery.resourceId !== resourceId
        || delivery.publicationGeneration !== resource.publicationGeneration || delivery.contentVersion !== transfer.hashSha256))) {
        failIntent('finalize', 'The accepted original does not match the uploaded bytes.', resourceId);
      }
      return resource;
    }
    const pending = resource.status === 'PENDING' && resource.deliveryStatus.state === 'PROCESSING'
      && ['PREPARED', 'QUEUED', 'FREEZING', 'PROCESSING'].includes(upload.state);
    const publishing = resource.status === 'READY' && resource.deliveryStatus.state === 'PUBLISHING' && upload.state === 'COMMITTED';
    if ((!pending && !publishing) || resource.publicationGeneration !== null || resource.delivery !== null) {
      failIntent('finalize', 'The upload receipt has an inconsistent processing state.', resourceId);
    }
    if (upload.state === 'PREPARED') {
      if (!recovering || !(Date.parse(upload.expiresAt) > Date.now())) {
        failIntent('finalize', 'The upload cannot be submitted in its current state.', resourceId);
      }
      recovering = false;
      resource = await submit();
      continue;
    }
    recovering = false;
    input.onProgress?.({ phase: 'processing', bytes: transfer.sizeBytes, totalBytes: transfer.sizeBytes });
    if (Date.now() >= deadline) failIntent('processing', 'Upload was received and is still processing. Check the resource status before retrying.', resourceId);
    await wait(Math.min(1000, Math.max(1, deadline - Date.now())), signal);
    resource = await read();
  }
}

// @nimi-authority: rule.nimi.sdks.realm-consumer.r007
export async function uploadNimiRealmResourceFile(realm: NimiRealmResourceUploadApi, input: NimiRealmResourceUploadInput): Promise<NimiRealmResourceUploadResult> {
  if (!['image', 'audio', 'video'].includes(input.kind) || !input.file || typeof input.file.slice !== 'function' || !Number.isSafeInteger(input.file.size) || input.file.size < 1 || input.file.size > 2147483647) fail('input', 'A supported non-empty media file is required.');
  const declaredType = (input.contentType || input.file.type || '').split(';', 1)[0].trim().toLowerCase();
  const contentType = ({ 'image/jpg': 'image/jpeg', 'audio/x-wav': 'audio/wav', 'audio/wave': 'audio/wav', 'audio/mp3': 'audio/mpeg', 'audio/x-m4a': 'audio/mp4' } as Record<string, string>)[declaredType] ?? declaredType;
  if (!contentType) fail('input', 'A media Content-Type is required.');
  if (input.deliveryAccess !== undefined && !['PUBLIC', 'SIGNED'].includes(input.deliveryAccess)) fail('input', 'Unknown media delivery strategy.');
  const fetchImpl = input.fetchImpl ?? globalThis.fetch?.bind(globalThis);
  if (!fetchImpl) fail('input', 'Resource upload requires fetch.');
  const processingTimeout = input.processingTimeoutMs ?? 600000;
  if (!Number.isFinite(processingTimeout) || processingTimeout < 1 || processingTimeout > 7200000) fail('input', 'Invalid media processing timeout.');
  const signal = input.options?.signal;
  signal?.throwIfAborted();
  const requestId = input.requestId ?? globalThis.crypto.randomUUID();
  const hashSha256 = await hashFile(input.file, signal, input.onProgress);
  signal?.throwIfAborted();
  const body: CreateMediaDirectUploadDto = { ...input.metadata, destination: input.destination, requestId, hashSha256, sizeBytes: input.file.size, mimeType: contentType, deliveryAccess: input.deliveryAccess ?? 'SIGNED', label: input.metadata?.label ?? input.fileName };
  const request = { path: {}, body };
  const session = input.kind === 'image' ? await realm.resources.createImageDirectUpload(request, input.options)
    : input.kind === 'video' ? await realm.resources.createVideoDirectUpload(request, input.options)
      : await realm.resources.createAudioDirectUpload(request, input.options);
  const resourceId = session.resourceId;
  function failIntent(phase: string, message: string, id = resourceId, code?: string): never { return fail(phase, message, id, code, requestId); }
  if (!resourceId || session.deliveryAccess !== body.deliveryAccess || session.requestId !== requestId || session.resourceType !== input.kind.toUpperCase() || session.status !== 'PENDING') failIntent('prepare', 'Invalid resource upload identity or lifecycle.', resourceId);
  const transport = session.transport;
  const keys = Object.keys(transport ?? {}).sort();
  if (keys.join(',') !== 'bodyKind,contentType,method' || transport.method !== 'PUT' || transport.bodyKind !== 'BINARY' || transport.contentType !== contentType) failIntent('prepare', 'Unknown resource upload transport; regenerate the SDK from the current Realm contract.', resourceId);
  let completed = false;
  try {
    signal?.throwIfAborted();
    input.onProgress?.({ phase: 'uploading', bytes: 0, totalBytes: input.file.size });
    let response: Response;
    try { response = await fetchImpl(session.uploadUrl, { method: 'PUT', body: input.file, headers: { 'Content-Type': transport.contentType }, credentials: 'omit', redirect: 'error', signal }); }
    catch { signal?.throwIfAborted(); failIntent('transport', input.failureMessage || 'Resource transport failed; the upload URL is not included in diagnostics.', resourceId); }
    if (!response.ok) failIntent('transport', input.failureMessage || `Resource upload returned HTTP ${response.status}.`, resourceId);
    signal?.throwIfAborted();
    const transfer = { resourceId, requestId, resourceType: session.resourceType, deliveryAccess: session.deliveryAccess, hashSha256, sizeBytes: input.file.size, contentType: transport.contentType };
    await input.onTransferred?.(transfer);
    const resource = await finishTransfer(realm, transfer, input, 'upload');
    completed = true;
    return { resourceId, session, resource };
  } finally {
    if (!completed && signal?.aborted && input.cancelOnAbort !== false) {
      // Best-effort cancellation is never reported as confirmed server cancellation.
      try { await realm.resources.cancelResourceUpload({ path: { resourceId }, body: { requestId } }, { ...input.options, signal: AbortSignal.timeout(5000), timeoutMs: 5000 }); } catch { /* The persisted Resource remains queryable. */ }
    }
  }
}
