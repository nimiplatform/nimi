import type { NimiAppRuntimeClient } from '@nimiplatform/sdk/app';

type Client = NimiAppRuntimeClient['integration'];
type Assets = NimiAppRuntimeClient['storage']['assets'];
export type Target = Awaited<ReturnType<Client['listCatalog']>>[number];
export type Operation = Target['operations'][number];
type Call = Awaited<ReturnType<Client['getCall']>>;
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
  admittedAt?: number;
  resultExpired?: boolean;
};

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

export function verifyReceipt(call: Call, expected: Pick<Call, 'targetRef' | 'operation' | 'callId'>) {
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

export async function observeCall(client: Client, first: Call, signal: AbortSignal, waitMs: number) {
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
): Promise<Delivery | undefined> {
  signal?.throwIfAborted();
  const { body } = await assets.read({ relativePath });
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
    typeof item.result === 'string' &&
    Array.isArray(item.files) &&
    item.files.every((f: unknown) => typeof f === 'string') &&
    Number.isFinite(item.receivedAt) &&
    (item.resultExpired === undefined || typeof item.resultExpired === 'boolean') &&
    (!requireCallMeta ||
      (typeof item.callId === 'string' &&
        item.callId.length > 0 &&
        typeof item.operation === 'string' &&
        typeof item.media === 'string'))
  ) {
    return item as Delivery;
  }
  return undefined;
}

export async function savePendingDelivery(assets: Assets, session: string, entry: Delivery) {
  const pending: Delivery = { ...entry, admittedAt: entry.admittedAt ?? Date.now() };
  const bytes = new TextEncoder().encode(JSON.stringify(pending));
  await assets.write({
    relativePath: pendingPath(session, entry.id),
    body: (async function* () {
      yield bytes;
    })(),
    mediaType: 'application/json',
    overwrite: false,
  });
  return pending;
}

export async function removePendingDelivery(
  assets: Pick<Assets, 'remove'>,
  session: string,
  id: string
) {
  await assets.remove(pendingPath(session, id)).catch(() => {});
}

export async function saveDelivery(assets: Assets, session: string, entry: Delivery, call: Call) {
  verifyReceipt(call, entry);
  if (call.status === 'accepted') return;
  const expiredCompleted = call.status === 'completed' && call.errorCode === 'INTEGRATION_RESULT_EXPIRED';
  if (call.status !== 'completed' || (call.errorCode && !expiredCompleted)) {
    await removePendingDelivery(assets, session, entry.id);
    return;
  }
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
  const delivery: Delivery = {
    ...entry,
    result: expiredCompleted ? '' : call.resultJson,
    ...(expiredCompleted ? { resultExpired: true } : {}),
    receivedAt: Date.now(),
  };
  // Independent immutable receipts. Listing or removing this session requires no current provider.
  const relativePath = receiptPath(session, entry.id);
  const bytes = new TextEncoder().encode(JSON.stringify(delivery));
  try {
    await assets.write({
      relativePath,
      body: (async function* () {
        yield bytes;
      })(),
      mediaType: 'application/json',
      overwrite: false,
    });
  } catch (error) {
    const existing = await readDeliveryRecord(assets, relativePath, entry.id).catch(() => undefined);
    if (existing && existing.callId === entry.callId) {
      await removePendingDelivery(assets, session, entry.id);
      return existing;
    }
    throw error;
  }
  await removePendingDelivery(assets, session, entry.id);
  return delivery;
}

export async function settlePendingDelivery(
  client: Pick<Client, 'getCall'>,
  assets: Assets,
  session: string,
  entry: Delivery,
  signal?: AbortSignal
): Promise<{ call: Call; delivery?: Delivery; pending: boolean }> {
  const call = await client.getCall({ callId: entry.callId });
  signal?.throwIfAborted();
  verifyReceipt(call, entry);
  if (call.status === 'accepted') {
    return { call, pending: true };
  }
  const delivery = await saveDelivery(assets, session, entry, call);
  return { call, delivery, pending: false };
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
  authorize?: () => void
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
    signal.throwIfAborted();
    authorize?.();
    uncertain = true;
    const first = await client.invoke({
      targetRef: target.targetRef,
      operation: op.name,
      inputJson: JSON.stringify(args),
      ...((inputs.length > 0 || outputPath) ? { files: { inputs, outputPath } } : {}),
    });
    const entry: Delivery = {
      id,
      callId: first.callId,
      source: target.displayName,
      targetRef: target.targetRef,
      operation: op.name,
      title: op.displayName || op.name,
      files: materials.map((m) => m.label),
      media,
      result: '',
      receivedAt: 0,
      admittedAt: Date.now(),
    };
    verifyReceipt(first, entry);
    // Persist the pending call before observation so panel unmount or reload cannot orphan delivered files.
    let pendingSaved = true;
    try {
      await savePendingDelivery(assets, session, entry);
    } catch {
      pendingSaved = false;
    }
    admitted(entry);
    const result = await observeCall(client, first, signal, op.files ? 125_000 : 5_000);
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
  const items: Delivery[] = [];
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
      if (item) items.push(item);
    }
    cursor = page.nextCursor;
  } while (cursor);
  return items;
}

export async function loadDeliveries(assets: Assets, session: string, signal: AbortSignal) {
  const items = await loadDeliveryBucket(assets, `sessions/${session}/receipts/`, signal, false);
  return items.sort((a, b) => b.receivedAt - a.receivedAt);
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

export function receiptChoices(items: Delivery[], targetRef: string, bound: { field: string; from: string }) {
  if (!bound.from) return [];
  return items.flatMap((item) => {
    if (item.targetRef !== targetRef || item.operation !== bound.from || item.resultExpired || !item.result) return [];
    const result = JSON.parse(item.result);
    const value = result?.[bound.field];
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
