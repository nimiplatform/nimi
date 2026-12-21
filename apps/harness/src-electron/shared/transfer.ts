import {
  isNimiStorageConflictError,
  isNimiStorageNotFoundError,
  type NimiAppRuntimeClient,
} from '@nimiplatform/sdk/app';

type Client = NimiAppRuntimeClient['integration'];
type Assets = NimiAppRuntimeClient['storage']['assets'];
export type Target = Awaited<ReturnType<Client['listCatalog']>>[number];
export type Operation = Target['operations'][number];
export type Call = Pick<Awaited<ReturnType<Client['getCall']>>,
  'callId' | 'targetRef' | 'operation' | 'status' | 'errorCode' | 'resultJson' | 'receivedInputs'>;
export type Material = { label: string; mediaType: string; bytes: Uint8Array };
export type Delivery = {
  id: string;
  callId: string;
  targetRef: string;
  source: string;
  operation: string;
  title: string;
  files: string[];
  result: string;
  media: string;
  receivedAt: number;
  receivedInputs?: number;
  admittedAt?: number;
  resultExpired?: boolean;
};

export type SavedDelivery = Delivery & {
  body: { status: 'available'; value: unknown } | { status: 'expired' | 'damaged' };
};

type UnsuccessfulCall = Pick<Call, 'errorCode' | 'receivedInputs'> & {
  status: Exclude<Call['status'], 'accepted' | 'completed'>;
};
type StoredReceipt = Delivery & { outcome?: UnsuccessfulCall };
type ReceiptVersion = { record: StoredReceipt; sha256: string };
type CheckedDelivery = { call: Call; delivery?: SavedDelivery; pending: boolean };
export type SessionReceipt = SavedDelivery | (Delivery & { outcome: UnsuccessfulCall });

// The local receipt and its delivered file can outlive the temporary result.
// Decode the nested body without changing the stored record.
function savedDelivery(entry: Delivery): SavedDelivery {
  if (entry.resultExpired) return { ...entry, body: { status: 'expired' } };
  try {
    const value: unknown = JSON.parse(entry.result);
    return { ...entry, body: { status: 'available', value } };
  } catch {
    return { ...entry, body: { status: 'damaged' } };
  }
}

export function ambiguousTarget(catalog: readonly Target[], target: Target) {
  return catalog.some(
    (other) =>
      other.targetRef !== target.targetRef &&
      other.kind === target.kind &&
      other.displayName === target.displayName &&
      other.permittedOperations.length > 0
  );
}

// Lost admission responses may still leave a live invocation reading its sources.
// Only in that case retain a copy past the two minute Runtime deadline.
export async function releaseSource(
  assets: { remove(path: string): Promise<unknown> },
  path: string,
  uncertain: boolean,
  delay = 125_000
) {
  const remove = () => assets.remove(path).catch(() => {});
  if (!uncertain) {
    await remove();
    return;
  }
  const expiry = setTimeout(() => void remove(), delay);
  if (typeof expiry === 'object') expiry.unref();
}

type ReceiptIdentity = Pick<Call, 'targetRef' | 'operation' | 'callId'>;

export function verifyReceipt(call: ReceiptIdentity, expected: ReceiptIdentity) {
  if (
    call.callId !== expected.callId ||
    call.targetRef !== expected.targetRef ||
    call.operation !== expected.operation
  )
    throw Error('Receipt mismatch.');
}

export function validateSelection(op: Operation, materials: Material[]) {
  const spec = op.files;
  if (
    materials.length < (spec?.minInputs ?? 0) ||
    materials.length > (spec?.maxInputs ?? 0) ||
    materials.reduce((size, m) => size + m.bytes.length, 0) > 64 * 1024 * 1024 ||
    materials.some(
      (m) =>
        !m.bytes.length ||
        m.bytes.length > 32 * 1024 * 1024 ||
        (spec?.inputMediaType !== '*/*' && spec?.inputMediaType !== m.mediaType)
    )
  ) {
    throw Error('Invalid file selection.');
  }
}

function waitForPoll(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener('abort', finish, { once: true });
  });
}

export async function observeCall(
  client: Client, first: Call, signal: AbortSignal, waitMs: number,
  onAccepted?: (call: Call) => Promise<Call>
) {
  let call = first;
  const start = Date.now();
  while (call.status === 'accepted' && Date.now() - start < waitMs) {
    await waitForPoll(Date.now() - start < 5000 ? 350 : 1200, signal);
    signal.throwIfAborted();
    try {
      call = await client.getCall({ callId: first.callId });
    } catch {
      signal.throwIfAborted();
      return { call, unavailable: true };
    }
    signal.throwIfAborted();
    verifyReceipt(call, first);
    if (call.status === 'accepted' && onAccepted) call = await onAccepted(call);
  }
  return { call, unavailable: false };
}

function pendingPath(session: string, id: string) {
  return `sessions/${session}/pending/${id}`;
}

function receiptPath(session: string, id: string) {
  return `sessions/${session}/receipts/${id}`;
}

async function readDeliveryRecord(
  assets: Assets,
  relativePath: string,
  expectedId: string,
  signal?: AbortSignal,
  requireCallMeta = false
): Promise<ReceiptVersion | undefined> {
  signal?.throwIfAborted();
  const source = await assets.read({ relativePath }).catch(error => {
    if (!isNimiStorageNotFoundError(error)) throw error;
  });
  if (!source) return;
  const { body, asset } = source;
  const decoder = new TextDecoder();
  let raw = '';
  for await (const chunk of body) {
    signal?.throwIfAborted();
    raw += decoder.decode(chunk, { stream: true });
  }
  const item = JSON.parse(raw + decoder.decode());
  if (
    item?.id === expectedId &&
    typeof item.targetRef === 'string' &&
    typeof item.source === 'string' &&
    typeof item.title === 'string' &&
    (!requireCallMeta || typeof item.result === 'string') &&
    Array.isArray(item.files) &&
    item.files.every((f: unknown) => typeof f === 'string') &&
    Number.isFinite(item.receivedAt) &&
    (item.receivedInputs === undefined || (Number.isInteger(item.receivedInputs) && item.receivedInputs >= 0 && item.receivedInputs <= item.files.length)) &&
    (item.outcome === undefined ||
      ((!requireCallMeta || item.receivedAt > 0) &&
        ['failed', 'canceled', 'unconfirmed'].includes(item.outcome?.status) &&
        typeof item.outcome.errorCode === 'string' &&
        (item.outcome.receivedInputs === undefined ||
          (Number.isInteger(item.outcome.receivedInputs) &&
            item.outcome.receivedInputs >= 0 && item.outcome.receivedInputs <= item.files.length)))) &&
    (item.resultExpired === undefined || typeof item.resultExpired === 'boolean') &&
    ((!requireCallMeta && item.outcome === undefined) ||
      (typeof item.callId === 'string' &&
        (item.callId.length > 0 || item.outcome?.status === 'unconfirmed') &&
        typeof item.operation === 'string' &&
        typeof item.media === 'string'))
  ) {
    return { record: { ...item, result: typeof item.result === 'string' ? item.result : '' }, sha256: asset.sha256 };
  }
  throw Error('Invalid receipt.');
}

async function writeDeliveryRecord(assets: Assets, relativePath: string, record: StoredReceipt, expectedSha256?: string) {
  const bytes = new TextEncoder().encode(JSON.stringify(record));
  await assets.write({
    relativePath,
    body: (async function* () {
      yield bytes;
    })(),
    mediaType: 'application/json',
    ...(expectedSha256 === undefined ? { overwrite: false } : { expectedSha256 }),
  });
}

export async function savePendingDelivery(assets: Assets, session: string, entry: Delivery) {
  const pending: Delivery = { ...entry, admittedAt: entry.admittedAt ?? Date.now() };
  await writeDeliveryRecord(assets, pendingPath(session, entry.id), pending);
  return pending;
}

export async function removePendingDelivery(
  assets: Pick<Assets, 'remove'>,
  session: string,
  id: string
) {
  await assets.remove(pendingPath(session, id)).catch(() => {});
}

// A later observation can omit the prefix after a Runtime restart. Keep the largest
// confirmed count from this exact invocation, independent of its current status.
function largestCount(a?: number, b?: number) {
  return (a ?? -1) > (b ?? -1) ? a : b;
}

export function confirmedInputs(entry: Delivery, call: ReceiptIdentity & Pick<Call, 'receivedInputs'>) {
  verifyReceipt(call, entry);
  if (call.receivedInputs !== undefined && call.receivedInputs > entry.files.length)
    throw Error('Receipt exceeds the submitted file count.');
  return largestCount(entry.receivedInputs, call.receivedInputs);
}

async function checkCompleted(assets: Assets, session: string, entry: Delivery, call: Call) {
  const expiredCompleted = call.errorCode === 'INTEGRATION_RESULT_EXPIRED';
  if (call.errorCode && !expiredCompleted) throw Error(call.errorCode);
  if (!expiredCompleted && !call.resultJson) throw Error('Missing operation result.');
  if (
    entry.files.length &&
    (!expiredCompleted || call.receivedInputs !== undefined) &&
    entry.files.length !== call.receivedInputs
  )
    throw Error('Incomplete input receipt.');
  if (entry.media) {
    const meta = await assets.stat(`sessions/${session}/in/${entry.id}`);
    if (!meta.sizeBytes || (entry.media !== '*/*' && meta.mediaType !== entry.media))
      throw Error('Missing or mismatched result.');
  }
}

function observationRecord(entry: Delivery, call: Call, receivedInputs?: number): StoredReceipt {
  if (call.status === 'accepted') return { ...entry, receivedInputs, receivedAt: 0 };
  if (call.status !== 'completed') {
    return {
      ...entry,
      receivedInputs,
      outcome: { status: call.status, errorCode: call.errorCode, receivedInputs },
      result: '',
      media: '',
      receivedAt: Date.now(),
    };
  }
  const expiredCompleted = call.errorCode === 'INTEGRATION_RESULT_EXPIRED';
  return {
    ...entry,
    receivedInputs,
    result: expiredCompleted ? '' : call.resultJson,
    resultExpired: expiredCompleted || undefined,
    receivedAt: Date.now(),
  };
}

// The first settlement fixes the status and identity. A concurrent observer can
// still have a longer confirmed prefix or a result fetched before it expired.
async function mergeReceipt(
  assets: Assets, path: string, current: ReceiptVersion, observed: StoredReceipt | Call, signal?: AbortSignal
): Promise<StoredReceipt> {
  for (;;) {
    const { record, sha256 } = current;
    const receivedInputs = largestCount(record.outcome?.receivedInputs, confirmedInputs(record, observed));
    const completeResult = record.resultExpired && !record.outcome && 'receivedAt' in observed &&
      observed.receivedAt > 0 && !observed.outcome && savedDelivery(observed).body.status === 'available';
    if (receivedInputs === record.receivedInputs && !completeResult) return record;
    const next = { ...record, receivedInputs };
    if (record.outcome) next.outcome = { ...record.outcome, receivedInputs };
    if (completeResult) {
      next.result = observed.result;
      delete next.resultExpired;
    }
    signal?.throwIfAborted();
    try {
      await writeDeliveryRecord(assets, path, next, sha256);
      return next;
    } catch (error) {
      if (!isNimiStorageConflictError(error)) throw error;
      const newer = await readDeliveryRecord(assets, path, record.id, signal);
      if (!newer || ((newer.record.receivedInputs ?? -1) <= (record.receivedInputs ?? -1) &&
          !(record.resultExpired && !newer.record.resultExpired))) throw error;
      current = newer;
    }
  }
}

// A fresh partner lookup reports Runtime's current status and body, even when
// another observer has since extended the locally confirmed file prefix.
export async function refreshReceiptInputs(
  assets: Assets, session: string, entry: Delivery, call: Call, signal: AbortSignal
) {
  const receivedInputs = confirmedInputs(entry, call);
  if (!entry.files.length || entry.receivedInputs === entry.files.length) return receivedInputs;
  const path = receiptPath(session, entry.id);
  const current = await readDeliveryRecord(assets, path, entry.id, signal);
  if (!current) return receivedInputs;
  const receipt = await mergeReceipt(assets, path, current, { ...call, receivedInputs }, signal);
  return receipt.receivedInputs;
}

async function persistObservation(assets: Assets, session: string, entry: Delivery, call: Call, signal?: AbortSignal) {
  let receivedInputs = confirmedInputs(entry, call);
  if (call.status === 'completed') await checkCompleted(assets, session, entry, call);
  // Both the renderer and the partner can observe the same pending call. Commit
  // progress and settlement against the same version before moving the final record.
  const path = pendingPath(session, entry.id);
  let current = await readDeliveryRecord(assets, path, entry.id, signal, true);
  while (current) {
    const { record, sha256 } = current;
    verifyReceipt(record, entry);
    if (record.receivedAt > 0) {
      await storeReceipt(assets, session, record, path, signal);
      break;
    }
    receivedInputs = largestCount(record.receivedInputs, receivedInputs);
    if (call.status === 'accepted' && receivedInputs === record.receivedInputs) {
      entry.receivedInputs = receivedInputs;
      return;
    }
    const next = observationRecord(record, call, receivedInputs);
    signal?.throwIfAborted();
    try {
      await writeDeliveryRecord(assets, path, next, sha256);
    } catch (error) {
      if (!isNimiStorageConflictError(error)) throw error;
      current = await readDeliveryRecord(assets, path, entry.id, signal, true);
      // Only a strictly longer confirmed prefix can require another merge.
      if (current && !current.record.receivedAt &&
          (current.record.receivedInputs ?? -1) <= (record.receivedInputs ?? -1)) throw error;
      continue;
    }
    if (call.status !== 'accepted') return storeReceipt(assets, session, next, path, signal);
    entry.receivedInputs = receivedInputs;
    return;
  }
  const destination = receiptPath(session, entry.id);
  const saved = await readDeliveryRecord(assets, destination, entry.id, signal);
  const observed = observationRecord(entry, call, receivedInputs);
  if (saved) return mergeReceipt(assets, destination, saved, observed, signal);
  // Admission can fail to save locally. Keep observing that call in memory
  // without creating a new pending record from a stale observation.
  if (call.status === 'accepted') {
    entry.receivedInputs = receivedInputs;
    return;
  }
  return storeReceipt(assets, session, observed, undefined, signal);
}

async function storeReceipt(assets: Assets, session: string, delivery: StoredReceipt, from?: string, signal?: AbortSignal) {
  const relativePath = receiptPath(session, delivery.id);
  try {
    if (from) {
      await assets.move({ from, to: relativePath, overwrite: false });
      return delivery;
    }
    await writeDeliveryRecord(assets, relativePath, delivery);
  } catch (error) {
    const existing = await readDeliveryRecord(assets, relativePath, delivery.id).catch(() => undefined);
    if (!existing) throw error;
    delivery = await mergeReceipt(assets, relativePath, existing, delivery, signal);
  }
  await removePendingDelivery(assets, session, delivery.id);
  return delivery;
}

export async function settlePendingDelivery(
  client: Pick<Client, 'getCall'>,
  assets: Assets,
  session: string,
  entry: StoredReceipt,
  signal?: AbortSignal
): Promise<CheckedDelivery> {
  signal?.throwIfAborted();
  // A crash between settlement and the move leaves a complete local receipt.
  if (entry.receivedAt > 0) {
    const saved = await storeReceipt(assets, session, entry, pendingPath(session, entry.id), signal);
    return settledDelivery(saved);
  }
  const call = await client.getCall({ callId: entry.callId });
  signal?.throwIfAborted();
  return saveDelivery(assets, session, entry, call, signal);
}

export async function saveDelivery(
  assets: Assets, session: string, entry: Delivery, call: Call, signal?: AbortSignal
): Promise<CheckedDelivery> {
  const saved = await persistObservation(assets, session, entry, call, signal);
  if (!saved) return { call: { ...call, receivedInputs: entry.receivedInputs }, pending: true };
  if (saved.outcome) entry.receivedInputs = saved.outcome.receivedInputs;
  return settledDelivery(saved);
}

function settledDelivery(saved: StoredReceipt): CheckedDelivery {
  const { callId, targetRef, operation } = saved;
  if (saved.outcome) {
    return { call: { callId, targetRef, operation, ...saved.outcome, resultJson: '' }, pending: false };
  }
  return {
    call: {
      callId, targetRef, operation, status: 'completed', receivedInputs: saved.receivedInputs,
      resultJson: saved.result, errorCode: saved.resultExpired ? 'INTEGRATION_RESULT_EXPIRED' : '',
    },
    delivery: savedDelivery(saved),
    pending: false,
  };
}

export class UnconfirmedSubmission extends Error {
  constructor() {
    super('Outcome unconfirmed. No receipt ID was returned. Check with the recipient. Do not resubmit.');
  }
}

export async function runOperation(
  client: Client,
  assets: Assets,
  session: string,
  target: Target,
  op: Operation,
  args: unknown,
  materials: Material[],
  signal: AbortSignal,
  admitted: (entry: Delivery) => void,
  authorize: () => void
) {
  validateSelection(op, materials);
  await requireReceipt(assets, session, target.targetRef, op, args, signal);
  const paths: string[] = [];
  const inputs = [];
  let uncertain = false;
  try {
    for (const material of materials) {
      signal.throwIfAborted();
      const relativePath = `sessions/${session}/sending/${crypto.randomUUID()}`;
      const { sha256, sizeBytes, mediaType } = await assets.write({
        relativePath,
        mediaType: material.mediaType,
        overwrite: false,
        body: (async function* () {
          yield material.bytes;
        })(),
      });
      paths.push(relativePath);
      inputs.push({ relativePath, source: { sha256, sizeBytes, mediaType: mediaType ?? material.mediaType } });
    }
    const catalog = await client.listCatalog();
    const current = catalog.find((t) => t.targetRef === target.targetRef);
    const operation = current?.operations.find((o) => o.name === op.name);
    if (
      !current?.available ||
      !operation ||
      operation.snapshotRead ||
      !current.permittedOperations.includes(op.name) ||
      current.displayName !== target.displayName ||
      current.integrationId !== target.integrationId ||
      operation.description !== op.description ||
      operation.displayName !== op.displayName ||
      operation.effect !== op.effect ||
      operation.inputSchemaJson !== op.inputSchemaJson ||
      operation.outputSchemaJson !== op.outputSchemaJson ||
      JSON.stringify(operation.files) !== JSON.stringify(op.files) ||
      ambiguousTarget(catalog, current)
    )
      throw Error('Operation or permission changed. Review the recipient in Home.');
    const id = crypto.randomUUID();
    const media = op.files?.outputMediaType ?? '';
    const outputPath = media ? `sessions/${session}/in/${id}` : '';
    const entry: Delivery = {
      id,
      callId: '',
      source: target.displayName,
      targetRef: target.targetRef,
      operation: op.name,
      title: op.displayName || op.name,
      files: materials.map((m) => m.label),
      media,
      result: '',
      receivedAt: 0,
    };
    const inputJson = JSON.stringify(args);
    signal.throwIfAborted();
    authorize();
    uncertain = true;
    let first: Call;
    try {
      first = await client.invoke({
        targetRef: target.targetRef,
        operation: op.name,
        inputJson,
        ...((inputs.length > 0 || outputPath) ? { files: { inputs, outputPath } } : {}),
      });
      verifyReceipt(first, { ...entry, callId: first.callId });
    } catch {
      // No verified remote ID means no polling and no automatic resubmission.
      await storeReceipt(assets, session, {
        ...entry, media: '', receivedAt: Date.now(), outcome: { status: 'unconfirmed', errorCode: '' },
      }).catch(() => {});
      throw new UnconfirmedSubmission();
    }
    entry.callId = first.callId;
    entry.admittedAt = Date.now();
    if (first.status === 'accepted') entry.receivedInputs = confirmedInputs(entry, first);
    // Persist the pending call before observation so panel unmount or reload cannot orphan delivered files.
    let pendingSaved = true;
    try {
      await savePendingDelivery(assets, session, entry);
    } catch {
      pendingSaved = false;
    }
    admitted(entry);
    const result = await observeCall(client, first, signal, op.files ? 125_000 : 5_000,
      async call => (await saveDelivery(assets, session, entry, call, signal)).call
    );
    uncertain = result.call.status === 'accepted' && result.call.receivedInputs !== paths.length;
    signal.throwIfAborted();
    return { ...result, entry, pendingSaved };
  } finally {
    for (const path of paths) await releaseSource(assets, path, uncertain);
  }
}
async function loadDeliveryBucket(
  assets: Assets,
  prefix: string,
  signal: AbortSignal,
  requireCallMeta = false
) {
  const items: StoredReceipt[] = [];
  let cursor = '';
  do {
    signal.throwIfAborted();
    const page = await assets.list({ prefix, cursor });
    for (const asset of page.assets) {
      const name = asset.relativePath.slice(prefix.length);
      if (!asset.relativePath.startsWith(prefix) || !/^[0-9a-f-]{36}$/.test(name)) continue;
      const item = await readDeliveryRecord(assets, asset.relativePath, name, signal, requireCallMeta).catch(
        () => undefined
      );
      if (item) items.push(item.record);
    }
    cursor = page.nextCursor;
  } while (cursor);
  return items;
}

export async function loadReceipts(assets: Assets, session: string, signal: AbortSignal): Promise<SessionReceipt[]> {
  const items = await loadDeliveryBucket(assets, `sessions/${session}/receipts/`, signal, false);
  return items.sort((a, b) => b.receivedAt - a.receivedAt).map((item) =>
    item.outcome ? { ...item, outcome: item.outcome } : savedDelivery(item)
  );
}

export async function loadDeliveries(assets: Assets, session: string, signal: AbortSignal) {
  const receipts = await loadReceipts(assets, session, signal);
  return receipts.filter((item): item is SavedDelivery => !('outcome' in item));
}

export async function loadPendingDeliveries(assets: Assets, session: string, signal: AbortSignal) {
  const items = await loadDeliveryBucket(assets, `sessions/${session}/pending/`, signal, true);
  return items.sort((a, b) => (b.admittedAt ?? 0) - (a.admittedAt ?? 0));
}

// A provider may constrain a single identifier to a prior result. This hint
// only restricts input. It never chooses a provider, dispatches or authorizes.
export function receiptField(op: Operation) {
  const schema = JSON.parse(op.inputSchemaJson);
  if (schema?.type !== 'object' || !schema.properties) return;
  const refs = Object.entries(schema.properties).filter(
    ([, spec]) => typeof spec === 'object' && spec && 'x-receipt-from' in spec
  );
  if (!refs.length) return;
  if (refs.length !== 1) return { field: '', from: '' };
  const [field, spec] = refs[0];
  const from = (spec as Record<string, unknown>)['x-receipt-from'];
  if (typeof from !== 'string' || !from) return { field: '', from: '' };
  return { field, from };
}

export function receiptChoices(items: SavedDelivery[], targetRef: string, bound: { field: string; from: string }) {
  if (!bound.from) return [];
  return items.flatMap((item) => {
    if (item.targetRef !== targetRef || item.operation !== bound.from || item.body.status !== 'available') return [];
    const result = item.body.value;
    if (!result || typeof result !== 'object' || !Object.hasOwn(result, bound.field)) return [];
    const value = (result as Record<string, unknown>)[bound.field];
    return typeof value === 'string' && value
      ? [
          {
            id: item.id,
            value,
            label: [item.files.join(', ') || item.title, new Date(item.receivedAt).toLocaleString()].join(
              ' · '
            ),
          },
        ]
      : [];
  });
}

export async function requireReceipt(
  assets: Assets | undefined,
  session: string | undefined,
  targetRef: string,
  op: Operation,
  args: unknown,
  signal: AbortSignal
) {
  const bound = receiptField(op);
  if (!bound) return;
  if (assets && session && args && typeof args === 'object' && Object.hasOwn(args, bound.field)) {
    const items = await loadDeliveries(assets, session, signal);
    if (
      receiptChoices(items, targetRef, bound).some(
        (c) => c.value === (args as Record<string, unknown>)[bound.field]
      )
    )
      return;
  }
  throw Error('Choose a delivery from this work session and provider.');
}
