import { characterGalleryItems } from '@nimiplatform/home-shell-ui/explore';
import { AgentLifecycleStatus } from '@nimiplatform/sdk/runtime/wire-types';
import type { CharacterDetailView } from '../source-detail/source-detail-model.js';
import type { PartnerDirectoryItem } from './partner-directory-model.js';

// A partner is a local instance. The catalog is only consulted in Explore.
export function capturedPartnerDisplay(partner: PartnerDirectoryItem) {
  const p = partner.capturedProfile;
  const ref = partner.sourceRef;
  if (!p || !ref) return null;
  const media = new Map(p.media.map(item => [item.resourceId, item.dataUrl]));
  const get = (id?: string) => id ? media.get(id) ?? null : null;
  const portrait = get(p.portraitResourceId);
  const reference = get(p.referenceImageResourceId);
  const avatar = get(p.avatarResourceId) ?? portrait ?? reference;
  const voice = get(p.voiceResourceId);
  const voiceSample = voice && p.voiceResourceId
    ? { id: p.voiceResourceId, previewUrl: voice, originalUrl: null, durationSec: null, transcript: null, previewText: null } : null;
  const illustrations = p.media.filter(m => m.kind === 'portrait' || m.kind === 'referenceImage')
    .map(m => ({ id: m.resourceId, kind: m.kind, label: m.label, externalUrl: m.dataUrl }));
  const detail: CharacterDetailView = {
    id: partner.localAgentRef, sourceRef: ref, sourceId: ref.id, sourceKind: ref.kind,
    runtimeSourceRef: partner.runtimeSourceRef, worldId: ref.worldId, worldName: p.worldName,
    sourceState: partner.lifecycle === AgentLifecycleStatus.ACTIVE ? 'local_agent_available' : 'source_materialization_unavailable',
    displayName: partner.displayName, bio: p.shortBio || p.summary,
    avatarMedia: null, avatarUrl: avatar, profileCoverMedia: null, profileCoverUrl: get(p.coverResourceId),
    worldBannerMedia: null, worldBannerUrl: null, referenceImageMedia: null, referenceImageUrl: reference ?? portrait,
    visualGallery: characterGalleryItems(null, illustrations, []), voiceSample, entity: null, works: [],
    relationshipClues: p.relationships.map(r => ({ id: r.id, type: r.kind, summary: r.summary,
      targetLabel: r.name || null, label: null, targetEntityId: r.targetEntityId, details: [] })),
    relationshipTargets: Object.fromEntries(p.relationships.map(r => [r.targetEntityId, {
      name: r.name, kind: r.targetKind, isCharacter: r.targetKind === 'character',
    }])),
    relationshipTargetLabels: {},
    characterProfile: {
      profileLine: p.profileLine, narrativeSummary: p.narrative, disposition: p.disposition,
      ageDescription: p.ageDescription, speciesDescription: p.speciesDescription,
      bodyDescription: p.bodyDescription, lifeStageDescription: p.lifeStageDescription,
      archetype: p.archetype ?? null, role: null, traits: p.traits, drives: p.drives, boundaries: p.boundaries,
      knowledgeTopics: p.topics, knowledgeConstraints: [], interactionModes: p.interactionModes,
      relationshipNotes: [], conversationAnchors: [],
      milestones: p.milestones.map(m => ({ id: m.id, title: m.title, summary: m.summary ?? null, sequence: m.sequence ?? null,
        timeLabel: null, kind: 'biography', derived: false })),
      interaction: { tone: p.tone ?? null, cadence: p.cadence ?? null, scenario: p.scenario ?? null, greeting: p.greeting ?? null,
        meetingScenes: p.meetings.map(m => ({ ...m, sceneId: m.id })) },
      dialogueExemplars: p.exchanges.map(e => ({ ...e, user: e.user ?? null })),
    },
  };
  return {
    detail,
    card: {
      avatarUrl: avatar, portraitUrl: portrait ?? reference, worldName: p.worldName,
      summary: p.shortBio || p.summary,
      preview: { role: p.archetype ?? null, species: p.speciesDescription ?? null, topics: p.topics,
        voice: voice ? { url: voice, durationSec: null } : null },
    },
  };
}
