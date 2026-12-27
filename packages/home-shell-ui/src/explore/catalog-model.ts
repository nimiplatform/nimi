import type { MediaDeliveryDto } from '@nimiplatform/kit/core/sdk-contract';
import type { MediaImagePurpose } from '@nimiplatform/kit/features/media/headless';

// Cover-only catalogs may publish card renditions without the hero family.
// MediaImage requires one exact purpose and never invents an original URL.
export function exploreImagePurpose(delivery: MediaDeliveryDto | null | undefined, preferred: MediaImagePurpose) {
  const purposes: MediaImagePurpose[] = [preferred, 'detail', 'hero', 'card', 'avatar'];
  return purposes.find(purpose => delivery?.images.some(set => set.purpose === purpose && set.families.length)) ?? preferred;
}

export type ExploreWorldItem = {
  id: string;
  name: string;
  type: string;
  genre?: string | null;
  topicIds?: readonly string[];
  description?: string | null;
  tagline?: string | null;
  bannerUrl?: string | null;
  bannerMedia?: MediaDeliveryDto | null;
  heroMedia?: MediaDeliveryDto | null;
  characterCount: number;
  personaCharacterCount: number;
};

export type ExploreCharacterItem = {
  sourceRef: { kind: string; worldId: string; id: string };
  name: string;
  summary: string;
  role?: string | null;
  worldName: string;
  avatarUrl?: string | null;
  avatarMedia?: MediaDeliveryDto | null;
  portraitUrl?: string | null;
  portraitMedia?: MediaDeliveryDto | null;
  voiceSampleUrl?: string | null;
};

export const WORLD_DISCOVERY_PAGE_SIZE = 36;

export function characterDiscoveryQuery(query: string, worldId: string) {
  const diversify = !query.trim() && !worldId;
  return { diversify, limit: diversify ? 100 : 24 };
}

export function exploreCharacterKey(ref: ExploreCharacterItem['sourceRef']) {
  return JSON.stringify([ref.kind, ref.worldId, ref.id]);
}

// Repeated boundary rows must not change the selection or shift already visible cards.
function uniquePages<T>(pages: readonly { items: readonly T[] }[], key: (item: T) => string, order: (items: T[]) => T[]) {
  const seen = new Set<string>();
  return pages.flatMap(page => order(page.items.filter(item => {
    const id = key(item);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  })));
}

export function interleaveCharactersByWorld<T extends { sourceRef: { worldId: string } }>(items: readonly T[]): T[] {
  const buckets = new Map<string, T[]>();
  for (const item of items) {
    const key = item.sourceRef.worldId;
    const bucket = buckets.get(key);
    if (bucket) bucket.push(item);
    else buckets.set(key, [item]);
  }
  const queues = [...buckets.values()];
  const result: T[] = [];
  let index = 0;
  let remaining = items.length;
  while (remaining > 0) {
    for (const queue of queues) {
      if (index < queue.length) {
        result.push(queue[index]!);
        remaining -= 1;
      }
    }
    index += 1;
  }
  return result;
}

export function selectExploreCharacters<T extends Pick<ExploreCharacterItem, 'sourceRef'>>(
  pages: readonly { items: readonly T[] }[],
  diversify: boolean,
) {
  return uniquePages(pages, item => exploreCharacterKey(item.sourceRef),
    items => diversify ? interleaveCharactersByWorld(items) : items);
}

export function normalizeWorldType(type: string | null | undefined): string {
  return String(type || '').trim().toUpperCase();
}

export function isMainWorldType(type: string | null | undefined): boolean {
  const normalized = normalizeWorldType(type);
  return normalized === 'OASIS'
    || normalized === 'MAIN'
    || normalized === 'MAIN_WORLD'
    || normalized === 'PRIMARY'
    || normalized === 'ROOT';
}

// Curated flagship r16 worlds for the Explore Hero carousel: alternating
// genre, palette, and tone so first-time visitors see the breadth of Nimi Realm.
export const WORLD_ATLAS_LEAD_WORLD_IDS = [
  'tianting-outsourcing',  // 南天门外包部：西游后五百年 (myth-cyber comedy)
  'changan-demon-ward',    // 长安十二坊：大理寺捉妖录 (Tang night mystery)
  'neon-kowloon-sector9',  // 九龙雨夜：第九义体城寨 (cyberpunk rain mystery)
  'z04',                   // 鲤灯夜游：星河渡水上夜市 (luminous canal fantasy/romance)
  'pawprint-harbor-town',  // 爪印海港镇：全员毛绒自治 (cozy coastal everyday)
] as const;

// Opening discovery grid worlds verified in r16 with full cast, scenes, and voice.
export const WORLD_DISCOVERY_OPENING_IDS = [
  'shanhai-749-market',       // 山海 749：地下异兽收容夜市
  'midnight-apex-circuit',    // 午夜湾岸：零点极速联赛
  'honglou-brocade-mansion',  // 金陵春尽：大观园暗涌
  'cloudvein-oceans',         // 云脉气海：万米浮空商团
  'apocalypse-hotpot-bunker', // 零下六十度：满级地堡涮火锅
] as const;

export const WORLD_DISCOVERY_DEFERRED_IDS: readonly string[] = [] as const;

const WORLD_DISCOVERY_GRID_COLUMNS = 3;
const WORLD_DISCOVERY_DEFERRED_FIRST_ROW = 21;
const WORLD_DISCOVERY_DEFERRED_ROW_GAP = 5;

// Reviewed cover sequence across the r16 catalog so consecutive 3-column rows
// alternate visual mood, era, and topic instead of clustering alphabetical IDs.
const WORLD_DISCOVERY_ORDER: readonly string[] = [
  'fengshen-bronze-ruins',    // Shang-Zhou bronze epic
  'love-show-night-stall',    // Sunlit island romance/comedy
  'global-death-exam',        // High-stakes future arena
  'liaozhai-paper-village',   // Atmospheric folklore mystery
  'junkyard-mecha-girl',      // Scrapyard mecha comedy/arena
  'cwe-b01-u08',              // 1928 Sapphire Express mystery
  'yokai-department-9f',      // Midnight supernatural department store
  'song-frontier-squad',      // Northern Song time-travel frontier
  'rainy-rental-alley',       // Warm rainy-season slice of life
  'tower-livestream-arena',   // Tower livestream spectacle
  'dayong-court-gossip',      // Imperial court mind-reading comedy
  'frontier-cantina-belt',    // Asteroid-belt space cantina
  'escort-of-ghost-road',     // Wilderness rules-horror caravan
  'shanghai-88f-pitch',       // Modern Lujiazui 88F drama/comedy
  'cwe-b02-u10',              // Slacker cultivation mountain
  'x02',                      // Venetian masked falsetto auction
  'eighteen-great-grandma',   // Rejuvenated great-grandma comedy
  'di-fu-bureaucracy',        // Underworld reincarnation lottery
  'u01',                      // Lingnan lion-dance arcade street
  'astral-academy-district',  // Eccentric astral academy
  'jianghu-debt-inn',         // Wuxia debt-ledger inn
  'cwe-b06-u11',              // Holographic wasteland night stall
  'cwe-b01-u07',              // Haunted grand hotel comedy
  'x01',                      // Masked wrestler courtyard
  'general-in-urban-village', // Ancient general in urban village
  'z03',                      // Fog-strait lighthouse & whale-bone post
];

function orderWorldDiscoveryPage<T extends ExploreWorldItem>(worlds: readonly T[]): T[] {
  const reviewed = worlds.filter(world => WORLD_DISCOVERY_ORDER.includes(world.id))
    .sort((left, right) => WORLD_DISCOVERY_ORDER.indexOf(left.id) - WORLD_DISCOVERY_ORDER.indexOf(right.id));
  const topics = new Map<string, T[]>();
  for (const world of worlds) {
    if (WORLD_DISCOVERY_ORDER.includes(world.id)) continue;
    // Group by the first explicit topic (or genre), never infer from copy/ids.
    const topic = world.topicIds?.[0] || world.genre || '';
    const group = topics.get(topic) ?? [];
    group.push(world);
    topics.set(topic, group);
  }
  const interleaved: T[] = [];
  for (let index = 0; interleaved.length < worlds.length - reviewed.length; index += 1) {
    for (const group of topics.values()) {
      const world = group[index];
      if (world) interleaved.push(world);
    }
  }
  return [...reviewed, ...interleaved];
}

export function selectWorldCatalogWorlds<T extends ExploreWorldItem>(
  pages: readonly { items: readonly T[] }[],
  searchQuery: string,
  topicId: string,
): T[] {
  // Reorder inside each server page so loading more only appends cards. Search
  // and topic results retain their server ranking; favorites use their own list.
  const discovery = !searchQuery.trim() && !topicId;
  return uniquePages(pages, (world) => world.id, items => discovery ? orderWorldDiscoveryPage(items) : items);
}

export function selectWorldSpotlight<T extends ExploreWorldItem>(worlds: readonly T[], leadWorlds: readonly T[], pendingIds: ReadonlySet<string> = new Set()) {
  const byId = new Map([...worlds, ...leadWorlds].map((world) => [world.id, world]));
  const leads: T[] = [];
  for (const id of WORLD_ATLAS_LEAD_WORLD_IDS) {
    const world = byId.get(id);
    if (!world && pendingIds.has(id)) return leads;
    if (world && !isMainWorldType(world.type) && (world.heroMedia || world.bannerMedia || world.bannerUrl)) leads.push(world);
  }
  // Opening cards have reserved positions even before the catalog arrives.
  const reserved = new Set<string>([...WORLD_ATLAS_LEAD_WORLD_IDS, ...WORLD_DISCOVERY_OPENING_IDS]);
  const fallback = worlds.filter(world => !reserved.has(world.id)
    && !isMainWorldType(world.type) && (world.heroMedia || world.bannerMedia || world.bannerUrl));
  return [...leads, ...fallback].slice(0, 5);
}

export function selectWorldDiscoverySlots<T extends ExploreWorldItem>(
  worlds: readonly T[], leadWorlds: readonly T[], pendingIds: ReadonlySet<string>,
  spotlightIds: ReadonlySet<string>,
) {
  const byId = new Map([...worlds, ...leadWorlds].map(world => [world.id, world]));
  const slots: { id: string; world: T | null }[] = [];
  for (const id of WORLD_DISCOVERY_OPENING_IDS) {
    const world = byId.get(id);
    if (world || pendingIds.has(id)) slots.push({ id, world: world ?? null });
  }
  if (WORLD_ATLAS_LEAD_WORLD_IDS.some(id => pendingIds.has(id) && !byId.has(id))) {
    return { slots, waitingForSpotlight: true };
  }

  const reserved = new Set<string>([...WORLD_DISCOVERY_OPENING_IDS, ...WORLD_DISCOVERY_DEFERRED_IDS, ...spotlightIds]);
  for (const world of worlds) {
    if (!reserved.has(world.id)) slots.push({ id: world.id, world });
  }
  const deferred = WORLD_DISCOVERY_DEFERRED_IDS.flatMap(id => {
    const world = byId.get(id);
    return world && !spotlightIds.has(id) ? [world] : [];
  });
  for (const [index, world] of deferred.entries()) {
    const row = WORLD_DISCOVERY_DEFERRED_FIRST_ROW + index * WORLD_DISCOVERY_DEFERRED_ROW_GAP;
    const targetIndex = (row - 1) * WORLD_DISCOVERY_GRID_COLUMNS;
    if (slots.length < targetIndex) break;
    slots.splice(targetIndex, 0, { id: world.id, world });
  }
  return { slots, waitingForSpotlight: false };
}
