// Both production catalogs receive two worlds grouped by their source order.
const hash = 'a'.repeat(64);
const catalogItems = [
  {
    id: 'char-1',
    sourceRef: { kind: 'worldCharacter', id: 'char-1', worldId: 'w-1', worldEntityRef: { kind: 'worldEntity', worldId: 'w-1', entityId: 'e-1' }, sourceHash: hash },
    displayName: 'Chi Wanzhao',
    summary: 'A free-spirited flutist wandering spring hills.',
    role: 'Flutist',
    worldName: 'Spring Breeze: Lantern Harbor',
    avatarMedia: null,
    avatarUrl: null,
    portraitMedia: null,
    portraitUrl: 'https://assets-preview.nimi.ai/p1.webp',
    voiceSampleUrl: 'https://assets-preview.nimi.ai/v1.mp3',
    relation: { state: 'connectable' },
  },
  {
    id: 'char-2',
    sourceRef: { kind: 'worldCharacter', id: 'char-2', worldId: 'w-2', worldEntityRef: { kind: 'worldEntity', worldId: 'w-2', entityId: 'e-2' }, sourceHash: hash },
    displayName: 'Lan E',
    summary: 'Steady deep-sea ecological observer.',
    role: null,
    worldName: 'Deepblue Stations',
    avatarMedia: null,
    avatarUrl: 'https://assets-preview.nimi.ai/a2.webp',
    portraitMedia: null,
    portraitUrl: null,
    voiceSampleUrl: null,
    relation: { state: 'connectable' },
  },
];
const firstCharacter = catalogItems[0]!;
for (const number of [3, 4, 5]) {
  const id = `char-${number}`;
  catalogItems.push({
    ...firstCharacter,
    id,
    displayName: `Traveler ${number}`,
    sourceRef: {
      ...firstCharacter.sourceRef,
      id,
      worldEntityRef: { ...firstCharacter.sourceRef.worldEntityRef, entityId: `e-${number}` },
    },
  });
}

export const groupedCharacters = [catalogItems[0]!, ...catalogItems.slice(2), catalogItems[1]!];
export const discoveryOrder = ['Chi Wanzhao', 'Lan E', 'Traveler 3', 'Traveler 4', 'Traveler 5'];
