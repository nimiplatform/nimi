import type { AgentCenterAppearanceProjection, AgentCenterSnapshot } from './types.js';

type SpeechTarget = NonNullable<AgentCenterAppearanceProjection['presetVoiceTarget']>;

export type PresetReview = {
  reference: string;
  name: string;
  target: SpeechTarget;
  sharedRevision: string;
  presentationRevision: string;
};

export function matchesSpeechTarget(a?: SpeechTarget, b?: SpeechTarget) {
  return !!a && !!b && a.provider === b.provider && a.modelId === b.modelId && a.wireDialect === b.wireDialect;
}

// A read of the route is never a decision that a Job can run.
export function speechPresetSettings(snapshot: AgentCenterSnapshot) {
  const { appearance, sharedAIConfig } = snapshot.state;
  const route = sharedAIConfig?.aiConfig.capabilities.find(c => c.capabilityContract === 'audio.synthesize')?.route;
  const cloud = route?.oneofKind === 'cloud';
  const target = cloud ? route.cloud.target : undefined;
  const unknown = snapshot.reads.sharedAIConfig !== 'loaded' || snapshot.reads.presentation !== 'loaded'
    || (cloud && (!target?.provider || !target.modelId || !target.wireDialect));
  const locked = appearance.presetVoiceTarget;
  const mismatch = !!locked && !unknown && !matchesSpeechTarget(locked, target);
  return { cloud, target, unknown, locked, mismatch };
}

export function reviewCloudPreset(snapshot: AgentCenterSnapshot, reference: string): PresetReview | null {
  const { appearance, sharedAIConfig } = snapshot.state;
  const { target, unknown } = speechPresetSettings(snapshot);
  const id = reference.slice('preset_voice_id:'.length);
  if (unknown || !target || !sharedAIConfig?.revision || sharedAIConfig.revision === '0'
    || !appearance.presentationRevision || !reference.startsWith('preset_voice_id:') || !id || id.trim() !== id) return null;
  const label = appearance.voiceCatalog?.state === 'ready'
    ? appearance.voiceCatalog.options.find(option => option.reference === reference)?.name : null;
  return { reference, name: label || id, target, sharedRevision: sharedAIConfig.revision, presentationRevision: appearance.presentationRevision };
}
