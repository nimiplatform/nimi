package runtimeagent

import (
	"context"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/proto"
)

// @nimi-authority: rule.nimi.runtime.agent-participation.personal-preset-target
// This is a constraint on the shared model selected by the user. It is not
// an execution target, a provider credential, or an author-issued grant.
func validPresetVoiceTarget(ref string, target *runtimev1.AgentPresetVoiceTarget) bool {
	if target == nil {
		return true
	}
	id, preset := strings.CutPrefix(ref, "preset_voice_id:")
	return preset && exactSharedAIConfigIdentity(id) && exactSharedAIConfigIdentity(target.Provider) &&
		exactSharedAIConfigIdentity(target.ModelId) && exactSharedAIConfigIdentity(target.WireDialect)
}

func presetVoiceTargetFromIntent(intent executionintent.Intent) *runtimev1.AgentPresetVoiceTarget {
	if !intent.IsAIConfigCloud() || intent.CapabilityContract != runtimeAgentAIConfigCapabilityAudioSynthesize {
		return nil
	}
	return &runtimev1.AgentPresetVoiceTarget{Provider: intent.Provider(), WireDialect: intent.WireDialect(), ModelId: intent.ModelID()}
}

func presetVoiceTargetMatches(target *runtimev1.AgentPresetVoiceTarget, intent executionintent.Intent) bool {
	return target == nil || proto.Equal(target, presetVoiceTargetFromIntent(intent))
}

// Snapshotting the other owner before the presentation CAS ensures a
// concurrent route switch cannot retarget this voice. Even a later switch
// is checked against the immutable execution intent before each new Job.
func (s *Service) bindReviewedPreset(ctx context.Context, identity localAgentIdentity, mutation agentPresentationMutation, prepared *preparedAgentPresentationMutation) error {
	current, next := prepared.currentProfile, prepared.nextProfile
	patch := mutation.patch
	if patch == nil || patch.ExpectedPresetConfigRevision == nil {
		// Full appearance replacements may echo the existing selection but
		// cannot manufacture or silently drop its binding.
		if mutation.profile != nil && next != nil {
			if next.PresetVoiceTarget != nil && (!proto.Equal(current.GetPresetVoiceTarget(), next.PresetVoiceTarget) || current.GetDefaultVoiceReference() != next.DefaultVoiceReference) {
				return invalidAgentPresentationProfile()
			}
			if current.GetDefaultVoiceReference() == next.DefaultVoiceReference {
				next.PresetVoiceTarget = current.GetPresetVoiceTarget()
			}
		}
		return nil
	}
	expected := patch.GetExpectedPresetConfigRevision()
	if !validSharedAIConfigRevision(expected) || expected == "0" || patch.DefaultVoiceReference == nil || next == nil ||
		!strings.HasPrefix(next.DefaultVoiceReference, "preset_voice_id:") || patch.GetDefaultVoiceReference() != next.DefaultVoiceReference {
		return invalidAgentPresentationProfile()
	}
	config, revision, found, err := s.readSharedLocalAgentAIConfig(ctx, identity.OwnerUserID)
	if err != nil {
		return err
	}
	if !found || expected != revision {
		return grpcerr.WithReasonCode(codes.Aborted, runtimev1.ReasonCode_AGENT_AI_CONFIG_REVISION_CONFLICT)
	}
	speech := sharedLocalAgentCapabilityIntent(config, runtimeAgentAIConfigCapabilityAudioSynthesize)
	if speech == nil {
		return invalidSharedLocalAgentAIConfigError()
	}
	intent, err := executionintent.FromCapability(speech)
	if err != nil {
		return invalidSharedLocalAgentAIConfigError()
	}
	target := presetVoiceTargetFromIntent(intent)
	if target == nil || !validPresetVoiceTarget(next.DefaultVoiceReference, target) {
		return invalidSharedLocalAgentAIConfigError()
	}
	next.PresetVoiceTarget = target
	return nil
}
