import type { Realm } from '@nimiplatform/sdk/realm';
import type { RealmModel } from '@nimiplatform/sdk/realm/generated';

export type CharacterRef = RealmModel<'WorldPublicSourceCardDto'>['sourceRef'];
export type CharacterLocation = Pick<CharacterRef, 'kind' | 'worldId' | 'id'>;
export type ExploreTab = 'worlds' | 'characters';
export type ExploreLocale = 'zh' | 'en';
export type World = RealmModel<'WorldPublicItemDto'>;
export type CatalogCharacter = RealmModel<'WorldPublicCharacterCatalogItemDto'>;
export type SourceCard = RealmModel<'WorldPublicSourceCardDto'>;
export type CatalogEntry =
  | { type: 'world'; world: World }
  | { type: 'character'; character: CatalogCharacter };
export type CatalogPage = {
  items: CatalogEntry[];
  totalCount: number;
  nextCursor: string | null;
};

export function resolveExploreTab(search: string): ExploreTab {
  return new URLSearchParams(search).get('tab') === 'characters' ? 'characters' : 'worlds';
}

export function characterPath({ kind, worldId, id }: CharacterLocation): string {
  return `/account/explore/characters/${[kind, worldId, id].map(encodeURIComponent).join('/')}`;
}

export function worldPath(worldId: string): string {
  return `/account/explore/worlds/${encodeURIComponent(worldId)}`;
}

export async function loadCatalog(
  realm: Realm,
  tab: ExploreTab,
  q: string,
  cursor: string | null,
  signal: AbortSignal,
  limit = 20,
): Promise<CatalogPage> {
  const query = {
    limit,
    ...(q ? { q } : {}),
    ...(cursor ? { cursor } : {}),
  };
  if (tab === 'worlds') {
    const page = await realm.worldPublic.worldPublicControllerListWorldCatalog(
      { path: {}, query: { ...query, media: 'cover' } },
      { signal },
    );
    return {
      items: page.items.map((world) => ({ type: 'world', world })),
      nextCursor: page.nextCursor,
      totalCount: page.totalCount,
    };
  }
  const page = await realm.worldPublic.worldPublicControllerListCharacterCatalog(
    { path: {}, query },
    { signal },
  );
  return {
    items: page.items.map((character) => ({ type: 'character', character })),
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

  const nameFor = await relationshipNames(
    realm,
    connections.map((connection) => connection.target),
    signal,
  );
  const relationships = connections.flatMap((connection) => {
    const name = nameFor(connection.target);
    return name ? [{ ...connection, name }] : [];
  });

  return {
    card,
    narrative: core.profile.narrative.summary,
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
