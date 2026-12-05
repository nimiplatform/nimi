import { NIMI_STANDARD_SHELL_COMMANDS } from '@nimiplatform/kit/shell/capabilities';
import { invoke, invokeChecked } from './invoke.js';
import {
  MAX_ASSET_COMPONENT_BYTES,
  MAX_ASSET_PATH_BYTES,
  MAX_ASSET_PATH_COMPONENTS,
  MAX_IDENTIFIER_LENGTH,
  MAX_STORAGE_DOCUMENT_BYTES,
  MAX_STORAGE_PATH_BYTES,
  assertProjectionKeys,
  nonNegativeInteger,
  requiredText,
  validateStorageJsonValue,
} from './local-app-validation.js';
import { assertRecord } from './types.js';
import type { JsonValue } from './types.js';

export type NimiLocalAppStorageDocument = {
  readonly value: JsonValue;
  readonly sizeBytes: number;
};

export type NimiLocalAppStorageRemoveResult = {
  readonly removed: boolean;
};

export type NimiLocalAppAssetRecord = {
  readonly relativePath: string;
  readonly mediaType?: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly createdAt: string;
  readonly updatedAt: string;
};

export type NimiLocalAppAssetBody = Uint8Array | Blob | AsyncIterable<Uint8Array>;

export type NimiLocalAppAssetReadResult = {
  readonly asset: NimiLocalAppAssetRecord;
  readonly range: { readonly offset: number; readonly length: number; readonly totalSize: number };
  readonly body: AsyncIterable<Uint8Array>;
};

export type NimiLocalAppAssetShell = {
  readonly stat: (relativePath: string) => Promise<NimiLocalAppAssetRecord>;
  readonly list: (input: { readonly prefix: string; readonly cursor?: string; readonly pageSize?: number }) => Promise<{ readonly assets: readonly NimiLocalAppAssetRecord[]; readonly nextCursor: string }>;
  readonly write: (input: { readonly relativePath: string; readonly body: NimiLocalAppAssetBody; readonly mediaType?: string; readonly overwrite?: boolean; readonly expectedSha256?: string }) => Promise<NimiLocalAppAssetRecord>;
  readonly read: (input: { readonly relativePath: string; readonly offset?: number; readonly length?: number }) => Promise<NimiLocalAppAssetReadResult>;
  readonly remove: (relativePath: string) => Promise<NimiLocalAppStorageRemoveResult>;
  readonly move: (input: { readonly from: string; readonly to: string; readonly overwrite?: boolean }) => Promise<NimiLocalAppAssetRecord>;
  readonly reveal: (relativePath: string) => Promise<{ readonly revealed: true }>;
  readonly adoptArtifact: (input: { readonly artifactId: string; readonly relativePath: string; readonly overwrite?: boolean }) => Promise<NimiLocalAppAssetRecord>;
};

export type NimiLocalAppAssetMediaHandle = {
  readonly url: string;
  readonly revoke: () => Promise<void>;
};

export function readNimiLocalAppStorageJson(relativePath: string): Promise<NimiLocalAppStorageDocument> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['storage.readJson'];
  const normalizedPath = canonicalStoragePath(relativePath, command);
  return invokeChecked(
    command,
    { payload: { relativePath: normalizedPath } },
    (value) => parseStorageDocument(value, command),
  );
}

export function writeNimiLocalAppStorageJson(
  relativePath: string,
  value: JsonValue,
): Promise<NimiLocalAppStorageDocument> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['storage.writeJson'];
  const normalizedPath = canonicalStoragePath(relativePath, command);
  validateStorageJsonValue(value, command);
  const encoded = JSON.stringify(value);
  if (new TextEncoder().encode(encoded).byteLength > MAX_STORAGE_DOCUMENT_BYTES) {
    throw new Error(`${command}: value exceeds the JSON document bound`);
  }
  return invokeChecked(
    command,
    { payload: { relativePath: normalizedPath, value } },
    (result) => parseStorageDocument(result, command),
  );
}

export function removeNimiLocalAppStorageJson(relativePath: string): Promise<NimiLocalAppStorageRemoveResult> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['storage.removeJson'];
  const normalizedPath = canonicalStoragePath(relativePath, command);
  return invokeChecked(command, { payload: { relativePath: normalizedPath } }, (value) => {
    const record = assertRecord(value, `${command} returned invalid payload`);
    assertProjectionKeys(record, ['removed'], command, 'storage remove result');
    if (typeof record.removed !== 'boolean') throw new Error(`${command}: removed is invalid`);
    return { removed: record.removed };
  });
}

export function createNimiLocalAppAssetShell(): NimiLocalAppAssetShell {
  return Object.freeze({
    stat: statNimiLocalAppAsset,
    list: listNimiLocalAppAssets,
    write: writeNimiLocalAppAsset,
    read: readNimiLocalAppAsset,
    remove: removeNimiLocalAppAsset,
    move: moveNimiLocalAppAsset,
    reveal: revealNimiLocalAppAsset,
    adoptArtifact: adoptNimiLocalAppArtifact,
  });
}

export function statNimiLocalAppAsset(relativePath: string): Promise<NimiLocalAppAssetRecord> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['storage.assetStat'];
  return invokeChecked(command, { payload: { relativePath: canonicalAssetPath(relativePath, command) } },
    (value) => parseAssetRecord(value, command));
}

export function listNimiLocalAppAssets(input: {
  readonly prefix: string; readonly cursor?: string; readonly pageSize?: number;
}): Promise<{ readonly assets: readonly NimiLocalAppAssetRecord[]; readonly nextCursor: string }> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['storage.assetList'];
  if (!input || typeof input !== 'object') throw new Error(`${command}: input is invalid`);
  const prefix = input.prefix === '' ? '' : canonicalAssetPrefix(input.prefix, command);
  const cursor = input.cursor ?? '';
  const pageSize = input.pageSize ?? 0;
  if (typeof cursor !== 'string' || cursor.length > 4096 || !Number.isSafeInteger(pageSize) || pageSize < 0 || pageSize > 500) {
    throw new Error(`${command}: page is invalid`);
  }
  return invokeChecked(command, { payload: { prefix, cursor, pageSize } }, (value) => {
    const record = assertRecord(value, `${command} returned invalid payload`);
    assertProjectionKeys(record, ['assets', 'nextCursor'], command, 'asset list');
    if (!Array.isArray(record.assets) || record.assets.length > 500 || typeof record.nextCursor !== 'string') {
      throw new Error(`${command}: asset list is invalid`);
    }
    return Object.freeze({ assets: Object.freeze(record.assets.map((asset) => parseAssetRecord(asset, command))), nextCursor: record.nextCursor });
  });
}

export async function writeNimiLocalAppAsset(input: {
  readonly relativePath: string; readonly body: NimiLocalAppAssetBody; readonly mediaType?: string; readonly overwrite?: boolean; readonly expectedSha256?: string;
}): Promise<NimiLocalAppAssetRecord> {
  const openCommand = NIMI_STANDARD_SHELL_COMMANDS['storage.assetWriteOpen'];
  const relativePath = canonicalAssetPath(input.relativePath, openCommand);
  const mediaType = input.mediaType === undefined ? '' : canonicalMediaType(input.mediaType, openCommand);
  if (input.overwrite !== undefined && typeof input.overwrite !== 'boolean') throw new Error(`${openCommand}: overwrite is invalid`);
  const opened = await invokeChecked(openCommand, { payload: { relativePath, mediaType, overwrite: input.overwrite ?? false, ...(input.expectedSha256 === undefined ? {} : { expectedSha256: input.expectedSha256 }) } },
    (value) => parseStreamId(value, openCommand));
  let committed = false;
  try {
    for await (const chunk of assetBodyChunks(input.body, openCommand)) {
      await invokeChecked(NIMI_STANDARD_SHELL_COMMANDS['storage.assetWriteChunk'],
        { payload: { streamId: opened.streamId, bodyChunk: chunk } },
        (value) => parseBooleanResult(value, 'accepted', openCommand));
    }
    const asset = await invokeChecked(NIMI_STANDARD_SHELL_COMMANDS['storage.assetWriteCommit'],
      { payload: { streamId: opened.streamId } }, (value) => parseAssetRecord(value, openCommand));
    committed = true;
    return asset;
  } finally {
    if (!committed) {
      await invoke(NIMI_STANDARD_SHELL_COMMANDS['storage.assetWriteAbort'], { payload: { streamId: opened.streamId } }).catch(() => undefined);
    }
  }
}

export async function readNimiLocalAppAsset(input: {
  readonly relativePath: string; readonly offset?: number; readonly length?: number;
}): Promise<NimiLocalAppAssetReadResult> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['storage.assetReadOpen'];
  const payload: Record<string, unknown> = { relativePath: canonicalAssetPath(input.relativePath, command) };
  if (input.offset !== undefined) payload.offset = boundedAssetRange(input.offset, false, command);
  if (input.length !== undefined) payload.length = boundedAssetRange(input.length, true, command);
  const opened = await invokeChecked(command, { payload }, (value) => parseAssetReadOpen(value, command));
  let consumed = false;
  let closing: Promise<unknown> | undefined;
  const close = () => closing ??= invoke(NIMI_STANDARD_SHELL_COMMANDS['storage.assetReadClose'], { payload: { streamId: opened.streamId } }).catch(() => undefined);
  const body = Object.freeze({
    [Symbol.asyncIterator](): AsyncIterator<Uint8Array> {
      if (consumed) throw new Error(`${command}: asset body is already consumed`);
      consumed = true;
      const reader = (async function* () {
        try {
          while (true) {
            const next = await invokeChecked(NIMI_STANDARD_SHELL_COMMANDS['storage.assetReadNext'],
              { payload: { streamId: opened.streamId } }, (value) => parseAssetReadNext(value, command));
            if (next.completed) return;
            yield next.bodyChunk;
          }
        } finally { await close(); }
      })();
      // Generator finally does not run before the first next(), and return()
      // queues behind a pending next(). Close the native resource first.
      return {
        next: () => reader.next(),
        return: async () => { await close(); return reader.return(undefined); },
        throw: async (error) => { await close(); return reader.throw(error); },
      };
    },
  });
  return Object.freeze({ asset: opened.asset, range: opened.range, body });
}

export function removeNimiLocalAppAsset(relativePath: string): Promise<NimiLocalAppStorageRemoveResult> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['storage.assetRemove'];
  return invokeChecked(command, { payload: { relativePath: canonicalAssetPath(relativePath, command) } },
    (value) => parseBooleanResult(value, 'removed', command) as NimiLocalAppStorageRemoveResult);
}

export function moveNimiLocalAppAsset(input: { readonly from: string; readonly to: string; readonly overwrite?: boolean }): Promise<NimiLocalAppAssetRecord> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['storage.assetMove'];
  if (input.overwrite !== undefined && typeof input.overwrite !== 'boolean') throw new Error(`${command}: overwrite is invalid`);
  return invokeChecked(command, { payload: {
    fromRelativePath: canonicalAssetPath(input.from, command),
    toRelativePath: canonicalAssetPath(input.to, command),
    overwrite: input.overwrite ?? false,
  } }, (value) => parseAssetRecord(value, command));
}

export function revealNimiLocalAppAsset(relativePath: string): Promise<{ readonly revealed: true }> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['storage.assetReveal'];
  return invokeChecked(command, { payload: { relativePath: canonicalAssetPath(relativePath, command) } }, (value) => {
    const result = parseBooleanResult(value, 'revealed', command);
    if (result.revealed !== true) throw new Error(`${command}: reveal did not complete`);
    return Object.freeze({ revealed: true as const });
  });
}

export function adoptNimiLocalAppArtifact(input: { readonly artifactId: string; readonly relativePath: string; readonly overwrite?: boolean }): Promise<NimiLocalAppAssetRecord> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['storage.assetAdopt'];
  if (input.overwrite !== undefined && typeof input.overwrite !== 'boolean') throw new Error(`${command}: overwrite is invalid`);
  return invokeChecked(command, { payload: {
    artifactId: requiredText(input.artifactId, 'artifactId', command, MAX_IDENTIFIER_LENGTH),
    relativePath: canonicalAssetPath(input.relativePath, command),
    overwrite: input.overwrite ?? false,
  } }, (value) => parseAssetRecord(value, command));
}

export async function openNimiLocalAppAssetMediaUrl(relativePath: string): Promise<NimiLocalAppAssetMediaHandle> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['storage.assetMediaOpen'];
  const opened = await invokeChecked(command, { payload: { relativePath: canonicalAssetPath(relativePath, command) } }, (value) => {
    const record = assertRecord(value, `${command} returned invalid handle`);
    assertProjectionKeys(record, ['url', 'handle'], command, 'asset media handle');
    const handle = requiredText(record.handle, 'handle', command, 64);
    const url = requiredText(record.url, 'url', command, 256);
    if (url !== `nimi-app-asset://media/${handle}` || !/^[A-Za-z0-9_-]{43}$/u.test(handle)) {
      throw new Error(`${command}: opaque handle is invalid`);
    }
    return { url, handle };
  });
  let active = true;
  return Object.freeze({
    url: opened.url,
    async revoke() {
      if (!active) return;
      active = false;
      await invokeChecked(NIMI_STANDARD_SHELL_COMMANDS['storage.assetMediaRevoke'],
        { payload: { handle: opened.handle } }, (value) => parseBooleanResult(value, 'revoked', command));
    },
  });
}

function parseStorageDocument(value: unknown, command: string): NimiLocalAppStorageDocument {
  const record = assertRecord(value, `${command} returned invalid payload`);
  assertProjectionKeys(record, ['value', 'sizeBytes'], command, 'storage document');
  const sizeBytes = nonNegativeInteger(record.sizeBytes, command, 'sizeBytes');
  if (sizeBytes > MAX_STORAGE_DOCUMENT_BYTES) throw new Error(`${command}: sizeBytes exceeds the document bound`);
  validateStorageJsonValue(record.value, command);
  return { value: record.value as JsonValue, sizeBytes };
}

function parseAssetRecord(value: unknown, command: string): NimiLocalAppAssetRecord {
  const record = assertRecord(value, `${command} returned invalid asset metadata`);
  assertProjectionKeys(record, ['relativePath', 'mediaType', 'sizeBytes', 'sha256', 'createdAt', 'updatedAt'], command, 'asset metadata');
  const relativePath = canonicalAssetPath(requiredText(record.relativePath, 'relativePath', command, MAX_ASSET_PATH_BYTES), command);
  const mediaType = record.mediaType === null ? undefined : canonicalMediaType(record.mediaType, command);
  const sizeBytes = nonNegativeInteger(record.sizeBytes, command, 'sizeBytes');
  if (sizeBytes > Number.MAX_SAFE_INTEGER || typeof record.sha256 !== 'string' || !/^sha256:[0-9a-f]{64}$/u.test(record.sha256)) {
    throw new Error(`${command}: asset integrity metadata is invalid`);
  }
  const createdAt = requiredText(record.createdAt, 'createdAt', command, 64);
  const updatedAt = requiredText(record.updatedAt, 'updatedAt', command, 64);
  if (!Number.isFinite(Date.parse(createdAt)) || !Number.isFinite(Date.parse(updatedAt))) {
    throw new Error(`${command}: asset timestamps are invalid`);
  }
  return Object.freeze({ relativePath, ...(mediaType === undefined ? {} : { mediaType }), sizeBytes, sha256: record.sha256, createdAt, updatedAt });
}

function parseStreamId(value: unknown, command: string): { readonly streamId: string } {
  const record = assertRecord(value, `${command} returned invalid stream`);
  assertProjectionKeys(record, ['streamId'], command, 'asset stream');
  return Object.freeze({ streamId: requiredText(record.streamId, 'streamId', command, 128) });
}

function parseBooleanResult(value: unknown, key: string, command: string): Readonly<Record<string, boolean>> {
  const record = assertRecord(value, `${command} returned invalid result`);
  assertProjectionKeys(record, [key], command, 'asset mutation');
  if (typeof record[key] !== 'boolean') throw new Error(`${command}: ${key} is invalid`);
  return Object.freeze({ [key]: record[key] });
}

function parseAssetReadOpen(value: unknown, command: string): {
  readonly streamId: string; readonly asset: NimiLocalAppAssetRecord;
  readonly range: { readonly offset: number; readonly length: number; readonly totalSize: number };
} {
  const record = assertRecord(value, `${command} returned invalid read metadata`);
  assertProjectionKeys(record, ['streamId', 'asset', 'range'], command, 'asset read');
  const asset = parseAssetRecord(record.asset, command);
  const range = assertRecord(record.range, `${command} returned invalid range`);
  assertProjectionKeys(range, ['offset', 'length', 'totalSize'], command, 'asset range');
  const offset = nonNegativeInteger(range.offset, command, 'offset');
  const length = nonNegativeInteger(range.length, command, 'length');
  const totalSize = nonNegativeInteger(range.totalSize, command, 'totalSize');
  if (totalSize !== asset.sizeBytes || offset > totalSize || length > totalSize - offset) throw new Error(`${command}: range is invalid`);
  return Object.freeze({ streamId: requiredText(record.streamId, 'streamId', command, 128), asset, range: Object.freeze({ offset, length, totalSize }) });
}

function parseAssetReadNext(value: unknown, command: string):
  | { readonly completed: true }
  | { readonly completed: false; readonly bodyChunk: Uint8Array } {
  const record = assertRecord(value, `${command} returned invalid read chunk`);
  if (record.completed === true) {
    assertProjectionKeys(record, ['completed'], command, 'asset read completion');
    return Object.freeze({ completed: true });
  }
  assertProjectionKeys(record, ['completed', 'bodyChunk'], command, 'asset read chunk');
  if (record.completed !== false || !(record.bodyChunk instanceof Uint8Array)
    || record.bodyChunk.byteLength === 0 || record.bodyChunk.byteLength > 1024 * 1024) {
    throw new Error(`${command}: asset read chunk is invalid`);
  }
  return Object.freeze({ completed: false, bodyChunk: new Uint8Array(record.bodyChunk) });
}

async function* assetBodyChunks(body: NimiLocalAppAssetBody, command: string): AsyncGenerator<Uint8Array> {
  if (body instanceof Uint8Array) {
    yield* splitAssetChunk(body, command);
    return;
  }
  if (typeof Blob !== 'undefined' && body instanceof Blob) {
    const reader = body.stream().getReader();
    try {
      while (true) {
        const next = await reader.read();
        if (next.done) return;
        yield* splitAssetChunk(next.value, command);
      }
    } finally {
      reader.releaseLock();
    }
  }
  if (!body || typeof body !== 'object' || typeof (body as AsyncIterable<Uint8Array>)[Symbol.asyncIterator] !== 'function') {
    throw new Error(`${command}: body is invalid`);
  }
  for await (const chunk of body as AsyncIterable<Uint8Array>) yield* splitAssetChunk(chunk, command);
}

function* splitAssetChunk(chunk: Uint8Array, command: string): Generator<Uint8Array> {
  if (!(chunk instanceof Uint8Array)) throw new Error(`${command}: body chunk is invalid`);
  for (let offset = 0; offset < chunk.byteLength; offset += 1024 * 1024) {
    yield new Uint8Array(chunk.slice(offset, offset + 1024 * 1024));
  }
}

function boundedAssetRange(value: unknown, positive: boolean, command: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < (positive ? 1 : 0)) {
    throw new Error(`${command}: range is invalid`);
  }
  return value;
}

function canonicalMediaType(value: unknown, command: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 255 || value.trim() !== value
    || !/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/u.test(value)) {
    throw new Error(`${command}: mediaType is invalid`);
  }
  return value.toLowerCase();
}

function canonicalAssetPrefix(value: string, command: string): string {
  const suffix = value.endsWith('/') ? '/' : '';
  return `${canonicalAssetPath(value.slice(0, value.length - suffix.length), command)}${suffix}`;
}

function canonicalAssetPath(value: string, command: string): string {
  const components = value.split('/');
  if (!value || value.trim() !== value || !isWellFormedUnicode(value) || value.normalize('NFC') !== value
    || new TextEncoder().encode(value).byteLength > MAX_ASSET_PATH_BYTES
    || value.startsWith('/') || value.endsWith('/') || /[\\\0<>:"|?*]/u.test(value)
    || components.length > MAX_ASSET_PATH_COMPONENTS) throw new Error(`${command}: relativePath is invalid`);
  for (const segment of components) {
    const base = segment.split('.', 1)[0]?.toUpperCase() ?? '';
    if (!segment || segment === '.' || segment === '..'
      || new TextEncoder().encode(segment).byteLength > MAX_ASSET_COMPONENT_BYTES
      || segment.endsWith('.') || segment.endsWith(' ') || /[\u0000-\u001f\u007f]/u.test(segment)
      || /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/u.test(base)
    ) throw new Error(`${command}: relativePath is invalid`);
  }
  return value;
}

function isWellFormedUnicode(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit < 0xd800 || unit > 0xdfff) continue;
    if (unit > 0xdbff || index + 1 >= value.length) return false;
    const next = value.charCodeAt(index + 1);
    if (next < 0xdc00 || next > 0xdfff) return false;
    index += 1;
  }
  return true;
}

function canonicalStoragePath(value: string, command: string): string {
  if (!value || value.trim() !== value
    || new TextEncoder().encode(value).byteLength > MAX_STORAGE_PATH_BYTES
    || !value.endsWith('.json') || value.startsWith('/') || /[\\:\0]/u.test(value)) {
    throw new Error(`${command}: relativePath is invalid`);
  }
  for (const segment of value.split('/')) {
    const base = segment.split('.', 1)[0]?.toUpperCase() ?? '';
    if (!segment || segment === '.' || segment === '..'
      || segment.length > 128 || segment.endsWith('.')
      || /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/u.test(base)
      || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(segment)) {
      throw new Error(`${command}: relativePath is invalid`);
    }
  }
  return value;
}
