import type { RuntimeTypedClient } from '../../core-generated/runtime-typed-client.js';
import { sourceRefsEqual, type NimiRuntimeAgentSourceRef } from '../../runtime/runtime-agent-context-projections.js';
import { toRuntimeCharacterSourceRefV3, strictMaterializationRequestId } from '../../runtime/runtime-materialization-input.js';
import type { CharacterSourceRefV3 } from '../../core-generated/runtime-protobuf/runtime/v1/agent_source_materialization.js';
import { safeAgentAvatarUrl, createNimiLocalAppAgentReferencesClient, type NimiLocalAppAgentReference } from './local-app-runtime-platform-agent-references.js';
import { asRecord, assertExactKeys, assertExactProjectionKeys, localAppProjectionError } from './local-app-runtime-platform-validation.js';

export type NimiAppCharacterSourceRef = NimiRuntimeAgentSourceRef;
export type NimiAppCharacterPublicMedia = Readonly<{
  profileCoverUrl: string | null; portraitUrl: string | null; referenceImageUrls: readonly string[];
  voicePreviewUrl: string | null; hasUnavailableMedia: boolean;
}>;
export type NimiAppCharacterSource = Readonly<{
  publicMedia?: NimiAppCharacterPublicMedia;
  sourceRef: NimiAppCharacterSourceRef; displayName: string; summary: string; worldName: string;
  avatarUrl: string | null; disposition: string; traits: readonly string[]; topics: readonly string[];
  connectable: boolean; existingPartner: NimiLocalAppAgentReference | null;
}>;
export type NimiAppCharacterQuery = { query?: string; cursor?: string; pageSize?: number; sourceRef?: NimiAppCharacterSourceRef };
export type NimiAppCharacterConnectInput = { sourceRef: NimiAppCharacterSourceRef; requestId: string };
export type NimiAppCharacterDiscoveryShell = {
  listCharacters(input: NimiAppCharacterQuery): Promise<unknown>;
  connectCharacter(input: NimiAppCharacterConnectInput): Promise<unknown>;
};
export type NimiAppCharacterDiscoveryClient = {
  listCharacters(input?: NimiAppCharacterQuery): Promise<{ items: readonly NimiAppCharacterSource[]; nextCursor: string }>;
  connectCharacter(input: NimiAppCharacterConnectInput): Promise<{ partner: NimiLocalAppAgentReference; created: boolean }>;
};

export function validateNimiAppCharacterQuery(input: NimiAppCharacterQuery): void {
  assertExactKeys(input, ['query', 'cursor', 'pageSize', 'sourceRef'], 'character query');
  if (input.sourceRef !== undefined) {
    if (input.query !== undefined || input.cursor !== undefined || input.pageSize !== undefined) throw Error('An exact character query cannot be paginated or searched.');
    toRuntimeCharacterSourceRefV3(input.sourceRef);
  }
  if (input.query !== undefined && (typeof input.query !== 'string' || input.query.length > 256)
    || input.cursor !== undefined && (typeof input.cursor !== 'string' || input.cursor.length > 4096)
    || input.pageSize !== undefined && (!Number.isInteger(input.pageSize) || input.pageSize < 1 || input.pageSize > 50)) throw new Error('Invalid character query.');
}
export function validateNimiAppCharacterConnect(input: NimiAppCharacterConnectInput): void {
  assertExactKeys(input, ['sourceRef', 'requestId'], 'character acquisition');
  toRuntimeCharacterSourceRefV3(input.sourceRef);
  if (strictMaterializationRequestId(input.requestId).length > 128) throw new Error('Invalid request identity.');
}
const reference = async (value: unknown) => (await createNimiLocalAppAgentReferencesClient({ listReferences: async () => [value] }).listReferences())[0]!;

function snapshotSource(ref: NimiAppCharacterSourceRef): NimiAppCharacterSourceRef {
  return Object.freeze(ref.kind === 'worldCharacter'
    ? { ...ref, worldEntityRef: Object.freeze({ ...ref.worldEntityRef }) }
    : { ...ref });
}

function publicPresentation(value: unknown): NimiAppCharacterPublicMedia {
  const media = asRecord(value);
  assertExactProjectionKeys(media, ['profileCoverUrl', 'portraitUrl', 'referenceImageUrls', 'voicePreviewUrl', 'hasUnavailableMedia'], 'public character media');
  function shown(url: unknown, audio = false) {
    if (url === null) return null;
    if (typeof url !== 'string' || !safeAgentAvatarUrl(url) || url.includes('?') || url.includes('#')
      || new URL(url).pathname.endsWith('/original.bin') || (audio && !url.endsWith('/audio-preview.mp3'))) localAppProjectionError('public character media');
    return url;
  }
  if (typeof media.hasUnavailableMedia !== 'boolean' || !Array.isArray(media.referenceImageUrls)
    || media.referenceImageUrls.length > 12) localAppProjectionError('public character media');
  const refs = media.referenceImageUrls.map(v => shown(v) ?? localAppProjectionError('public reference image'));
  return Object.freeze({ profileCoverUrl: shown(media.profileCoverUrl), portraitUrl: shown(media.portraitUrl),
    voicePreviewUrl: shown(media.voicePreviewUrl, true), referenceImageUrls: Object.freeze(refs), hasUnavailableMedia: media.hasUnavailableMedia });
}

// @nimi-authority: rule.nimi.sdks.feature-clients.character-discovery
export function createNimiAppCharacterDiscoveryClient(shell: NimiAppCharacterDiscoveryShell): NimiAppCharacterDiscoveryClient {
  return Object.freeze({
    async listCharacters(input: NimiAppCharacterQuery = {}) {
      validateNimiAppCharacterQuery(input);
      // Keep the lookup and its response bound to the same edition across awaits.
      const sourceRef = input.sourceRef && snapshotSource(input.sourceRef);
      const sent = Object.freeze({ ...input, ...(sourceRef ? { sourceRef } : {}) });
      const page = asRecord(await shell.listCharacters(sent));
      assertExactProjectionKeys(page, ['items', 'nextCursor'], 'character catalog');
      if (!Array.isArray(page.items) || page.items.length > (sent.pageSize ?? 20) || typeof page.nextCursor !== 'string' || page.nextCursor.length > 4096) localAppProjectionError('character catalog');
      const items = await Promise.all(page.items.map(async raw => {
        const item = asRecord(raw);
        assertExactProjectionKeys(item, ['sourceRef', 'displayName', 'summary', 'worldName', 'avatarUrl', 'disposition', 'traits', 'topics', 'connectable', 'existingPartner', ...(Object.hasOwn(item ?? {}, 'publicMedia') ? ['publicMedia'] : [])], 'character source');
        const returnedSource = snapshotSource(parseNimiAppCharacterSourceRef(item.sourceRef));
        for (const key of ['displayName', 'summary', 'worldName', 'disposition']) if (typeof item[key] !== 'string' || (item[key] as string).length > 16384) localAppProjectionError('character text');
        for (const key of ['traits', 'topics']) if (!Array.isArray(item[key]) || (item[key] as unknown[]).length > 64 || (item[key] as unknown[]).some(v => typeof v !== 'string' || v.length > 1024)) localAppProjectionError('character topics');
        if (typeof item.connectable !== 'boolean' || item.avatarUrl !== null && (typeof item.avatarUrl !== 'string' || !item.avatarUrl.startsWith('https://'))) localAppProjectionError('character source');
        if (Object.hasOwn(item, 'publicMedia') && (item.publicMedia === undefined || sourceRef?.kind !== 'personaCharacter')) localAppProjectionError('media outside exact Persona detail');
        const publicMedia = item.publicMedia === undefined ? undefined : publicPresentation(item.publicMedia);
        return Object.freeze({ ...item, sourceRef: returnedSource, ...(publicMedia ? { publicMedia } : {}), existingPartner: item.existingPartner === null ? null : await reference(item.existingPartner) }) as NimiAppCharacterSource;
      }));
      if (sourceRef && (items.length !== 1 || page.nextCursor || !sourceRefsEqual(items[0]!.sourceRef, sourceRef))) {
        localAppProjectionError('exact character source');
      }
      return { items: Object.freeze(items), nextCursor: page.nextCursor };
    },
    async connectCharacter(input: NimiAppCharacterConnectInput) {
      validateNimiAppCharacterConnect(input);
      const result = asRecord(await shell.connectCharacter(input));
      assertExactProjectionKeys(result, ['partner', 'created'], 'character acquisition');
      if (typeof result.created !== 'boolean') localAppProjectionError('character acquisition');
      return { partner: await reference(result.partner), created: result.created };
    },
  });
}

export function createNimiAppCharacterDiscoveryRuntimeClient(runtime: Pick<RuntimeTypedClient, 'listLocalAppCharacterSources' | 'connectLocalAppCharacterSource'>): NimiAppCharacterDiscoveryClient {
  const projectPartner = (value: NonNullable<Awaited<ReturnType<typeof runtime.connectLocalAppCharacterSource>>['partner']>) => ({ ...value, avatarUrl: value.avatarUrl ?? null });
  return createNimiAppCharacterDiscoveryClient({
    async listCharacters(input) {
      const page = await runtime.listLocalAppCharacterSources({ query: input.query ?? '', cursor: input.cursor ?? '',
        pageSize: input.sourceRef ? 0 : input.pageSize ?? 20, ...(input.sourceRef ? { sourceRef: toRuntimeCharacterSourceRefV3(input.sourceRef) } : {}) });
      return { items: page.items.map(({ publicMedia, ...item }) => ({ ...item,
        ...(publicMedia ? { publicMedia: { ...publicMedia, profileCoverUrl: publicMedia.profileCoverUrl ?? null, portraitUrl: publicMedia.portraitUrl ?? null,
          voicePreviewUrl: publicMedia.voicePreviewUrl ?? null } } : {}),
        sourceRef: publicSourceRef(item.sourceRef), avatarUrl: item.avatarUrl ?? null, existingPartner: item.existingPartner ? projectPartner(item.existingPartner) : null })), nextCursor: page.nextCursor };
    },
    async connectCharacter(input) {
      const result = await runtime.connectLocalAppCharacterSource({ sourceRef: toRuntimeCharacterSourceRefV3(input.sourceRef), requestId: input.requestId });
      if (!result.partner) localAppProjectionError('acquired partner');
      return { partner: projectPartner(result.partner), created: result.created };
    },
  });
}

export function parseNimiAppCharacterSourceRef(value: unknown): NimiAppCharacterSourceRef {
  return publicSourceRef(toRuntimeCharacterSourceRefV3(value));
}

function publicSourceRef(value: CharacterSourceRefV3 | undefined): NimiAppCharacterSourceRef {
  const source = value?.source;
  if (source?.oneofKind === 'worldCharacter') {
    const ref = source.worldCharacter;
    if (!ref.worldEntityRef) return localAppProjectionError('character source');
    return { kind: 'worldCharacter', id: ref.id, worldId: ref.worldId, sourceHash: ref.sourceHash, worldEntityRef: { kind: 'worldEntity', worldId: ref.worldEntityRef.worldId, entityId: ref.worldEntityRef.entityId } };
  }
  if (source?.oneofKind === 'personaCharacter') {
    const ref = source.personaCharacter;
    return { kind: 'personaCharacter', id: ref.id, worldId: ref.worldId, sourceHash: ref.sourceHash, ownerAccountId: ref.ownerAccountId };
  }
  return localAppProjectionError('character source');
}
