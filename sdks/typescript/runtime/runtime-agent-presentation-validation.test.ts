import assert from 'node:assert/strict';
import test from 'node:test';
import { AgentPresentationFormat } from '../core-generated/runtime-typed-client';
import { projectNimiRuntimeAgentPresentationRecord } from './runtime-agent-presentation-validation';

const selection = {
  contentFormat: AgentPresentationFormat.VRM, avatarAssetRef: 'vrm_sample',
  motionAssetRef: 'vrma_listening', revision: '12', workRevision: '8',
  expressionProfileRef: '', idlePreset: '', interactionPolicyRef: '',
  defaultVoiceReference: 'preset_voice_id:chosen', avatarAutoplay: true, backgroundAssetRef: '',
};
const previous = {
  ...selection, revision: '7', workRevision: '6', motionAssetRef: 'vrma_first',
  defaultVoiceReference: '', avatarAutoplay: false,
};

test('work identity remains distinct from a settings revision in both presentation projections', () => {
  const result = projectNimiRuntimeAgentPresentationRecord({
    presentationProfileRevision: '12',
    presentationProfile: selection,
    previousPresentationProfile: previous,
  });
  assert.equal(result.profile?.motionAssetRef, 'vrma_listening');
  assert.equal(result.profile?.workRevision, '8');
  assert.equal(result.previousProfile?.motionAssetRef, 'vrma_first');
  assert.equal(result.previousProfile?.workRevision, '6');
  assert.equal(result.committedRevision, '12');
});

test('a damaged restore point cannot supply settings or hide the current work', () => {
  for (const patch of [{ revision: '12' }, { revision: '13' }, { avatarAutoplay: true },
    { defaultVoiceReference: 'preset_voice_id:other' }, { backgroundAssetRef: 'image_other' }]) {
    const result = projectNimiRuntimeAgentPresentationRecord({
      presentationProfileRevision: '12', presentationProfile: selection,
      previousPresentationProfile: { ...previous, ...patch },
    });
    assert.equal(result.previousProfile, null);
    assert.equal(result.profile?.motionAssetRef, 'vrma_listening');
  }
});

test('a corrupt work reference or an impossible revision cannot project a valid model', () => {
  for (const patch of [{ motionAssetRef: 'file:///bad.vrma' }, { workRevision: '13' },
    { workRevision: '0' }, { contentFormat: AgentPresentationFormat.GLB }]) {
    const result = projectNimiRuntimeAgentPresentationRecord({
      presentationProfileRevision: '12', presentationProfile: { ...selection, ...patch },
    });
    assert.equal(result.profile, null);
  }
});
