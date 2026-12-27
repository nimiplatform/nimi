import {
  WORLD_ATLAS_LEAD_WORLD_IDS, WORLD_DISCOVERY_OPENING_IDS, WORLD_DISCOVERY_PAGE_SIZE, WORLD_SUMMARY_BATCH_SIZE,
  characterDiscoveryQuery,
  type ExploreWorldItem, type WorldAtlasTopic,
} from '@nimiplatform/home-shell-ui/explore';
import { isExploreUnavailable } from './explore-session.js';
import type { Realm } from '@nimiplatform/sdk/realm';
import type { RealmModel } from '@nimiplatform/sdk/realm/generated';

export type CharacterRef = RealmModel<'WorldPublicSourceCardDto'>['sourceRef'];
export type CharacterLocation = Pick<CharacterRef, 'kind' | 'worldId' | 'id'>;
export type ExploreTab = 'worlds' | 'characters';
export type ExploreLocale = 'zh' | 'en';
export type World = RealmModel<'WorldPublicItemDto'>;
export type CatalogCharacter = RealmModel<'WorldPublicCharacterCatalogItemDto'>;
export type SourceCard = RealmModel<'WorldPublicSourceCardDto'>;

type Batch =
  | { type: 'world'; items: ExploreWorldItem[] }
  | { type: 'character'; items: ReturnType<typeof projectCharacter>[] }
  | { type: 'topic'; items: readonly WorldAtlasTopic[] };
export type CatalogPage = {
  // Preserve the service page boundaries so appending uses the same
  // interleaving and de-duplication as a multi-page desktop query.
  items: Batch[];
  totalCount: number;
  nextCursor: string | null;
};

export const openingWorldIds = [...WORLD_DISCOVERY_OPENING_IDS, ...WORLD_ATLAS_LEAD_WORLD_IDS];

export type ExploreRequest = {
  kind: ExploreTab | 'topics' | 'opening' | 'favorites';
  favoriteIds?: readonly string[];
  q?: string;
  topicId?: string;
  worldId?: string;
};

export function projectWorld(world: World): ExploreWorldItem {
  const { assets, external } = world.media;
  return {
    id: world.id, name: world.name, genre: world.genre, type: world.type,
    description: world.summary, tagline: world.tagline, topicIds: world.topicIds ?? undefined,
    bannerMedia: assets.banner?.delivery ?? assets.hero?.delivery,
    heroMedia: assets.hero?.delivery ?? assets.banner?.delivery,
    bannerUrl: assets.banner?.externalUrl ?? external.bannerUrl ?? assets.hero?.externalUrl ?? external.heroUrl,
    characterCount: world.stats.characterCount, personaCharacterCount: world.stats.personaCharacterCount,
  };
}

function projectCharacter(character: CatalogCharacter) {
  return {
    sourceRef: character.sourceRef, name: character.displayName, summary: character.summary,
    worldName: character.worldName, role: character.role,
    avatarUrl: character.avatarUrl, avatarMedia: character.avatarMedia,
    portraitUrl: character.portraitUrl, portraitMedia: character.portraitMedia,
    voiceSampleUrl: character.voiceSampleUrl && /^https?:\/\//i.test(character.voiceSampleUrl.trim())
      ? character.voiceSampleUrl.trim() : null,
  };
}

export function characterPath({ kind, worldId, id }: CharacterLocation): string {
  return `/account/explore/characters/${[kind, worldId, id].map(encodeURIComponent).join('/')}`;
}

export function worldPath(worldId: string): string {
  return `/account/explore/worlds/${encodeURIComponent(worldId)}`;
}

export function catalogLimit({ kind, q = '', worldId = '' }: ExploreRequest) {
  return kind === 'characters' ? characterDiscoveryQuery(q, worldId).limit : WORLD_DISCOVERY_PAGE_SIZE;
}

export async function loadCatalog(
  realm: Realm,
  request: ExploreRequest,
  cursor: string | null,
  signal: AbortSignal,
): Promise<CatalogPage> {
  const { kind, q = '', topicId = '', worldId = '' } = request;
  if (kind === 'topics') {
    const topics = await realm.worldPublic.worldPublicControllerListWorldTopics({ path: {} }, { signal });
    return { items: [{ type: 'topic', items: topics }], totalCount: topics.length, nextCursor: null };
  }
  if (kind === 'opening' || kind === 'favorites') {
    const ids = kind === 'opening' ? openingWorldIds : request.favoriteIds ?? [];
    const rows: World[] = [];
    for (let i = 0; i < ids.length; i += WORLD_SUMMARY_BATCH_SIZE) {
      const worldIds = ids.slice(i, i + WORLD_SUMMARY_BATCH_SIZE);
      const batch = await realm.worldPublic.worldPublicControllerGetWorldCatalogByIds(
        { path: {}, body: { worldIds, media: 'cover' } }, { signal },
      );
      rows.push(...batch);
    }
    return { items: [{ type: 'world', items: rows.map(projectWorld) }], totalCount: rows.length, nextCursor: null };
  }
  const query = {
    limit: catalogLimit(request),
    ...(q ? { q } : {}),
    ...(topicId ? { topicId } : {}),
    ...(cursor ? { cursor } : {}),
  };
  if (kind === 'worlds') {
    const page = await realm.worldPublic.worldPublicControllerListWorldCatalog(
      { path: {}, query: { ...query, media: 'cover' } }, { signal },
    );
    return {
      items: [{ type: 'world', items: page.items.map(projectWorld) }],
      nextCursor: page.nextCursor,
      totalCount: page.totalCount,
    };
  }
  const page = await realm.worldPublic.worldPublicControllerListCharacterCatalog(
    { path: {}, query: { ...query, ...(worldId ? { worldId } : {}) } }, { signal },
  );
  return {
    items: [{ type: 'character', items: page.items.map(projectCharacter) }],
    nextCursor: page.nextCursor,
    totalCount: page.totalCount,
  };
}

type Endpoint = { worldId: string; entityId: string };
type Connection = { id: string; target: Endpoint; summary?: string; type: string };

async function relationshipNames(realm: Realm, endpoints: Endpoint[], signal: AbortSignal) {
  const worlds = new Map<string, Set<string>>();
  for (const target of endpoints) {
    const ids = worlds.get(target.worldId) ?? new Set<string>();
    ids.add(target.entityId);
    worlds.set(target.worldId, ids);
  }
  const names = new Map<string, Map<string, string>>();
  for (const [worldId, ids] of worlds) {
    const entityIds = [...ids];
    const worldNames = new Map<string, string>();
    for (let i = 0; i < entityIds.length; i += 100) {
      const requested = entityIds.slice(i, i + 100);
      const rows = await realm.worldCore.worldCoreControllerGetRelationshipTargets(
        { path: { worldId }, body: { entityIds: requested } },
        { signal },
      );
      for (const row of rows) {
        worldNames.set(row.entityId, row.name);
      }
    }
    names.set(worldId, worldNames);
  }
  return (target: Endpoint) => names.get(target.worldId)?.get(target.entityId);
}

export async function loadCharacter(
  realm: Realm,
  location: CharacterLocation,
  signal: AbortSignal,
) {
  const { id, worldId, kind } = location;
  const core =
    kind === 'personaCharacter'
      ? await realm.worldCore.worldCoreControllerGetPersonaCharacter(
          { path: { personaCharacterId: id } },
          { signal },
        )
      : await realm.worldCore.worldCoreControllerGetWorldCharacter(
          { path: { characterId: id } },
          { signal },
        );

  // Preserve the single public-visibility trust guard so private drafts never leak through direct URLs.
  if (core.id !== id || core.worldId !== worldId || !['public', 'system'].includes(core.visibility)) {
    throw new Error('Character is outside the public catalog');
  }

  const sourceRef: CharacterRef =
    'ownerAccountId' in core
      ? {
          kind: 'personaCharacter',
          id,
          worldId,
          sourceHash: core.sourceHash,
          ownerAccountId: core.ownerAccountId,
        }
      : {
          kind: 'worldCharacter',
          id,
          worldId,
          sourceHash: core.sourceHash,
          worldEntityRef: core.worldEntityRef,
        };

  const card = await realm.worldPublic.worldPublicControllerGetCharacterSource(
    { path: {}, body: { sourceRef } },
    { signal },
  );

  const connections: Connection[] = (core.profile.relationships ?? []).map((row) => ({
    id: row.relationshipId,
    target: row.targetRef,
    type: row.relationType,
    summary: row.summary,
  }));

  let entitySummary: string | undefined;
  if (sourceRef.kind === 'worldCharacter') {
    const self = sourceRef.worldEntityRef.entityId;
    const [entity, edges] = await Promise.all([
      realm.worldCore.worldCoreControllerGetWorldEntity({ path: { entityId: self } }, { signal }),
      realm.worldCore.worldCoreControllerListWorldRelationships(
        { path: { worldId }, query: { entityId: self, take: 500 } },
        { signal },
      ),
    ]);
    entitySummary = entity.core.identity.summary;
    const existing = new Set(connections.map((row) => row.id));
    for (const edge of edges) {
      if (existing.has(edge.id)) continue;
      connections.push({
        id: edge.id,
        target: {
          worldId,
          entityId: edge.sourceEntityId === self ? edge.targetEntityId : edge.sourceEntityId,
        },
        type: edge.type,
        summary: edge.core.presentation.summary,
      });
    }
  }

  const cover = card.media.assets.profileCover;
  const hasCover = Boolean(cover?.delivery || cover?.externalUrl || card.media.external.profileCoverUrl);
  const [nameFor, worlds] = await Promise.all([
    relationshipNames(realm, connections.map(connection => connection.target), signal),
    hasCover ? null : realm.worldPublic.worldPublicControllerGetWorldCatalogByIds(
      { path: {}, body: { worldIds: [worldId], media: 'cover' } }, { signal },
    ).catch(error => {
      if (signal.aborted || isExploreUnavailable(error)) throw error;
      return null;
    }),
  ]);
  const world = worlds?.find(item => item.id === worldId);
  const relationships = connections.flatMap((connection) => {
    const name = nameFor(connection.target);
    return name ? [{ ...connection, name }] : [];
  });

  return {
    card,
    profile: core.profile,
    banner: world ? projectWorld(world) : null,
    entitySummary,
    relationships,
  };
}

export async function loadWorld(realm: Realm, worldId: string, signal: AbortSignal) {
  return realm.worldPublic.worldPublicControllerGetWorldDetailWithCharacters(
    { path: { worldId } },
    { signal },
  );
}

export async function loadWorldRelationships(
  realm: Realm,
  worldId: string,
  afterId: string | null,
  signal: AbortSignal,
) {
  const take = 30;
  const results = await realm.worldCore.worldCoreControllerListWorldRelationships(
    { path: { worldId }, query: { take: take + 1, ...(afterId ? { afterId } : {}) } },
    { signal },
  );
  const edges = results.slice(0, take);
  const endpoints = edges.flatMap((edge) =>
    [edge.sourceEntityId, edge.targetEntityId].map((entityId) => ({ worldId, entityId })),
  );
  const nameFor = await relationshipNames(realm, endpoints, signal);
  return {
    items: edges.map((edge) => ({
      id: edge.id,
      from: nameFor({ worldId, entityId: edge.sourceEntityId }),
      to: nameFor({ worldId, entityId: edge.targetEntityId }),
      type: edge.type,
      summary: edge.core.presentation.summary,
    })),
    next: results.length > take ? edges[take - 1]!.id : null,
  };
}
