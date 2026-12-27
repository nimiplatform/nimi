package runtimeagent

import (
	"context"
	"math"
	"strconv"
	"strings"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/timestamppb"
)

type agentPresentationMutation struct {
	profile            *runtimev1.AgentPresentationProfile
	patch              *runtimev1.AgentPresentationProfilePatch
	clear              bool
	selectResourcePack bool
	clearResourcePack  bool
	importedAssets     map[runtimev1.AgentPresentationAssetRole]*validatedPresentationAsset
}

type preparedAgentPresentationMutation struct {
	currentProfile      *runtimev1.AgentPresentationProfile
	previousProfile     *runtimev1.AgentPresentationProfile
	nextProfile         *runtimev1.AgentPresentationProfile
	nextPreviousProfile *runtimev1.AgentPresentationProfile
	nextResourcePack    *runtimev1.AgentResourcePackSelection
	appearanceMutation  bool
}

// @nimi-authority: definition.nimi.runtime.agent-participation.presentation-profile-plane
// @nimi-authority: rule.nimi.runtime.agent-participation.r193
// commitAgentPresentation is the single presentation replacement algorithm
// used by both first-party and local-app carriers. Validation produces no
// durable state. Official asset rows, profile replacement, previous-selection
// retention, revision advance, and orphan cleanup share one SQLite transaction.
func (s *Service) commitAgentPresentation(
	ctx context.Context,
	identity localAgentIdentity,
	callerAppID string,
	expectedRevision uint64,
	mutation agentPresentationMutation,
) (*runtimev1.AgentPresentationProfile, *runtimev1.AgentPresentationProfile, *runtimev1.AgentResourcePackSelection, uint64, error) {
	imported := mutation.importedAssets
	if mutation.clear && len(imported) != 0 {
		return nil, nil, nil, 0, presentationValidationError(runtimev1.ReasonCode_AGENT_PRESENTATION_ASSET_STRUCTURE_INVALID, "structure", "", "", "", "A clear presentation commit cannot import assets.", "remove_imported_asset_material")
	}

	prepared, err := s.prepareAgentPresentationCandidate(identity, expectedRevision, mutation, imported)
	if err != nil {
		return nil, nil, nil, 0, err
	}
	if err := s.bindReviewedPreset(ctx, identity, mutation, prepared); err != nil {
		return nil, nil, nil, 0, err
	}
	if err := s.validatePresentationCandidateAssets(ctx, identity.LocalAgentRef, prepared.currentProfile, prepared.nextProfile, imported); err != nil {
		return nil, nil, nil, 0, err
	}
	if prepared.appearanceMutation && prepared.currentProfile.GetDefaultVoiceReference() != prepared.nextProfile.GetDefaultVoiceReference() {
		if err := validateAgentPresentationVoiceAssetBinding(ctx, s.currentVoiceAssetResolver(), identity, callerAppID, prepared.nextProfile); err != nil {
			return nil, nil, nil, 0, err
		}
	}

	s.displays.mu.Lock()
	defer s.displays.mu.Unlock()
	s.mu.Lock()
	defer s.mu.Unlock()
	current := s.agents[identity.LocalAgentRef]
	if current == nil {
		return nil, nil, nil, 0, status.Error(codes.NotFound, "agent not found")
	}
	if err := validateLocalAgentRecordIdentity(current.Agent, identity); err != nil {
		return nil, nil, nil, 0, err
	}
	if err := validatePersistedAgentPresentationProfile(current.Agent); err != nil {
		return nil, nil, nil, 0, err
	}
	currentRevision := current.Agent.GetPresentationProfileRevision()
	if currentRevision != expectedRevision {
		return nil, nil, nil, 0, agentPresentationRevisionConflict(expectedRevision, currentRevision)
	}
	committedRevision := currentRevision + 1
	candidate := clonePresentationProfile(prepared.nextProfile)
	if candidate != nil {
		candidate.Revision = committedRevision
		if sameWork(prepared.currentProfile, candidate) && !(current.presentation.damageCurrent && (imported[bodyRole] != nil || imported[motionRole] != nil)) {
			candidate.WorkRevision = prepared.currentProfile.GetWorkRevision()
		} else if candidate.GetAvatarAssetRef() != "" {
			candidate.WorkRevision = committedRevision
		} else {
			candidate.WorkRevision = 0
		}
	}
	retainedPrevious := clonePresentationProfile(prepared.nextPreviousProfile)
	selectedResourcePack := cloneResourcePackSelection(prepared.nextResourcePack)
	next := cloneAgentEntry(current)
	if err := next.presentation.afterCommit(mutation, prepared.currentProfile, candidate); err != nil {
		return nil, nil, nil, 0, err
	}
	next.Agent.PresentationProfile = candidate
	next.Agent.PreviousPresentationProfile = retainedPrevious
	next.Agent.ResourcePackSelection = selectedResourcePack
	next.Agent.PresentationProfileRevision = committedRevision
	next.Agent.UpdatedAt = timestamppb.New(time.Now().UTC())
	if err := validatePersistedAgentPresentationProfile(next.Agent); err != nil {
		return nil, nil, nil, 0, err
	}

	for _, asset := range imported {
		switch asset.role {
		case bodyRole:
			asset.contentFormat = candidate.GetContentFormat()
		case motionRole:
			asset.contentFormat = vrmaFormat
		case backgroundRole:
			asset.contentFormat = runtimev1.AgentPresentationFormat_AGENT_PRESENTATION_FORMAT_IMAGE
		}
	}
	// Validation and asset decoding may outlive the stream's original admission.
	// Hold current account and registration authority through the SQLite commit.
	persist := func(writer context.Context) error {
		return s.stateRepo.persistAgentDeltaContext(writer, next, nil, s.sequence, presentationAssetCommitHook(identity.LocalAgentRef, imported, next))
	}
	if decision, ok := accountservice.AuthorizedLocalAppDecisionFromContext(ctx); ok {
		err = s.commitLocalAppOwnerMutation(ctx, localappop.IngressAgentPresentationCommit, decision, persist)
	} else {
		err = persist(ctx)
	}
	if err != nil {
		return nil, nil, nil, 0, err
	}
	s.agents[identity.LocalAgentRef] = next
	for _, r := range s.displays.requests {
		if r.agent != identity.LocalAgentRef || r.state != "active" {
			continue
		}
		if !s.displayWorkCurrentLocked(r) {
			r.release()
			continue
		}
		r.autoplay = candidate.GetAvatarAutoplay()
		if !r.autoplay || prepared.currentProfile.GetDefaultVoiceReference() != candidate.GetDefaultVoiceReference() {
			r.speech = nil
		}
	}
	return clonePresentationProfile(candidate), clonePresentationProfile(retainedPrevious), cloneResourcePackSelection(selectedResourcePack), committedRevision, nil
}

func (s *Service) prepareAgentPresentationCandidate(identity localAgentIdentity, expectedRevision uint64, mutation agentPresentationMutation, imported map[runtimev1.AgentPresentationAssetRole]*validatedPresentationAsset) (*preparedAgentPresentationMutation, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	current := s.agents[identity.LocalAgentRef]
	if current == nil {
		return nil, status.Error(codes.NotFound, "agent not found")
	}
	if err := validateLocalAgentRecordIdentity(current.Agent, identity); err != nil {
		return nil, err
	}
	if err := validatePersistedAgentPresentationProfile(current.Agent); err != nil {
		return nil, err
	}
	currentRevision := current.Agent.GetPresentationProfileRevision()
	if currentRevision != expectedRevision {
		return nil, agentPresentationRevisionConflict(expectedRevision, currentRevision)
	}
	if currentRevision == math.MaxUint64 {
		return nil, status.Error(codes.FailedPrecondition, "agent presentation revision exhausted")
	}
	currentProfile := clonePresentationProfile(current.Agent.GetPresentationProfile())
	previousProfile := clonePresentationProfile(current.Agent.GetPreviousPresentationProfile())
	currentResourcePack := cloneResourcePackSelection(current.Agent.GetResourcePackSelection())
	appearanceMutation := mutation.profile != nil || mutation.patch != nil || mutation.clear
	resourcePackMutation := mutation.selectResourcePack || mutation.clearResourcePack
	if appearanceMutation == resourcePackMutation {
		return nil, invalidAgentPresentationProfile()
	}
	prepared := &preparedAgentPresentationMutation{
		currentProfile: currentProfile, previousProfile: previousProfile,
		nextProfile: clonePresentationProfile(currentProfile), nextPreviousProfile: clonePresentationProfile(previousProfile),
		nextResourcePack: currentResourcePack, appearanceMutation: appearanceMutation,
	}
	packAsset := imported[runtimev1.AgentPresentationAssetRole_AGENT_PRESENTATION_ASSET_ROLE_RESOURCE_PACK]
	if resourcePackMutation {
		if mutation.selectResourcePack {
			if mutation.clearResourcePack || packAsset == nil || len(imported) != 1 {
				return nil, invalidAgentPresentationProfile()
			}
			prepared.nextResourcePack = resourcePackSelection(packAsset.ref)
		} else {
			if len(imported) != 0 {
				return nil, invalidAgentPresentationProfile()
			}
			prepared.nextResourcePack = nil
		}
		return prepared, nil
	}
	if packAsset != nil {
		return nil, invalidAgentPresentationProfile()
	}
	candidate, err := resolveAgentPresentationMutation(currentProfile, mutation, imported)
	if err != nil {
		return nil, err
	}
	prepared.nextProfile = candidate
	if !current.presentation.damageCurrent && !sameWork(currentProfile, candidate) && currentProfile.GetAvatarAssetRef() != "" {
		prepared.nextPreviousProfile = selectedWork(currentProfile)
	}
	return prepared, nil
}

func agentPresentationRevisionConflict(expected, committed uint64) error {
	return grpcerr.WithReasonCodeOptions(codes.Aborted, runtimev1.ReasonCode_AGENT_PRESENTATION_REVISION_CONFLICT, grpcerr.ReasonOptions{
		ActionHint: "refresh_presentation_snapshot",
		Metadata: map[string]string{
			"expected_revision": uint64Decimal(expected), "committed_revision": uint64Decimal(committed),
		},
	})
}

func resolveAgentPresentationMutation(current *runtimev1.AgentPresentationProfile, mutation agentPresentationMutation, imported map[runtimev1.AgentPresentationAssetRole]*validatedPresentationAsset) (*runtimev1.AgentPresentationProfile, error) {
	if mutation.clear {
		if mutation.profile != nil || mutation.patch != nil {
			return nil, invalidAgentPresentationProfile()
		}
		return nil, nil
	}
	if (mutation.profile == nil) == (mutation.patch == nil) {
		return nil, invalidAgentPresentationProfile()
	}
	if mutation.profile != nil {
		raw := clonePresentationProfile(mutation.profile)
		if err := applyImportedPresentationRefs(raw, imported); err != nil {
			return nil, err
		}
		return normalizeAgentPresentationProfile(raw)
	}
	patch := proto.Clone(mutation.patch).(*runtimev1.AgentPresentationProfilePatch)
	if asset := imported[motionRole]; asset != nil {
		if patch.GetMotionAssetRef() != "" {
			return nil, invalidAgentPresentationProfile()
		}
		patch.MotionAssetRef = proto.String(asset.ref)
	}
	if asset := imported[runtimev1.AgentPresentationAssetRole_AGENT_PRESENTATION_ASSET_ROLE_AVATAR]; asset != nil {
		if patch.AvatarAssetRef != nil && strings.TrimSpace(patch.GetAvatarAssetRef()) != "" {
			return nil, presentationValidationError(runtimev1.ReasonCode_AGENT_PRESENTATION_ASSET_NOT_VALIDATED, "validation", "avatar", asset.mediaType, "", "Imported avatar material cannot be paired with a caller-selected asset ref.", "remove_unvalidated_asset_ref")
		}
		patch.AvatarAssetRef = proto.String(asset.ref)
	}
	if asset := imported[runtimev1.AgentPresentationAssetRole_AGENT_PRESENTATION_ASSET_ROLE_BACKGROUND]; asset != nil {
		if patch.BackgroundAssetRef != nil && strings.TrimSpace(patch.GetBackgroundAssetRef()) != "" {
			return nil, presentationValidationError(runtimev1.ReasonCode_AGENT_PRESENTATION_ASSET_NOT_VALIDATED, "validation", "background", asset.mediaType, "", "Imported background material cannot be paired with a caller-selected asset ref.", "remove_unvalidated_asset_ref")
		}
		patch.BackgroundAssetRef = proto.String(asset.ref)
	}
	return normalizeAgentPresentationProfilePatch(current, patch)
}

func applyImportedPresentationRefs(profile *runtimev1.AgentPresentationProfile, imported map[runtimev1.AgentPresentationAssetRole]*validatedPresentationAsset) error {
	if profile == nil {
		return invalidAgentPresentationProfile()
	}
	if asset := imported[motionRole]; asset != nil {
		if profile.GetMotionAssetRef() != "" {
			return invalidAgentPresentationProfile()
		}
		profile.MotionAssetRef = asset.ref
	}
	if asset := imported[bodyRole]; asset != nil {
		if strings.TrimSpace(profile.GetAvatarAssetRef()) != "" {
			return presentationValidationError(runtimev1.ReasonCode_AGENT_PRESENTATION_ASSET_NOT_VALIDATED, "validation", "avatar", asset.mediaType, "", "Imported avatar material cannot be paired with a caller-selected asset ref.", "remove_unvalidated_asset_ref")
		}
		profile.AvatarAssetRef = asset.ref
	}
	if asset := imported[runtimev1.AgentPresentationAssetRole_AGENT_PRESENTATION_ASSET_ROLE_BACKGROUND]; asset != nil {
		if strings.TrimSpace(profile.GetBackgroundAssetRef()) != "" {
			return presentationValidationError(runtimev1.ReasonCode_AGENT_PRESENTATION_ASSET_NOT_VALIDATED, "validation", "background", asset.mediaType, "", "Imported background material cannot be paired with a caller-selected asset ref.", "remove_unvalidated_asset_ref")
		}
		profile.BackgroundAssetRef = asset.ref
	}
	return nil
}

// Only work fields participate in restoration. Never copy a previous voice,
// background, or playback preference into the next revision.
func selectedWork(profile *runtimev1.AgentPresentationProfile) *runtimev1.AgentPresentationProfile {
	if profile.GetAvatarAssetRef() == "" {
		return nil
	}
	return &runtimev1.AgentPresentationProfile{ContentFormat: profile.ContentFormat, AvatarAssetRef: profile.AvatarAssetRef, MotionAssetRef: profile.MotionAssetRef, ExpressionProfileRef: profile.ExpressionProfileRef, IdlePreset: profile.IdlePreset, InteractionPolicyRef: profile.InteractionPolicyRef, WorkRevision: profile.WorkRevision, Revision: profile.Revision}
}

func sameWork(a, b *runtimev1.AgentPresentationProfile) bool {
	return a.GetAvatarAssetRef() == b.GetAvatarAssetRef() && a.GetContentFormat() == b.GetContentFormat() && a.GetMotionAssetRef() == b.GetMotionAssetRef() && a.GetExpressionProfileRef() == b.GetExpressionProfileRef() && a.GetIdlePreset() == b.GetIdlePreset() && a.GetInteractionPolicyRef() == b.GetInteractionPolicyRef()
}

func (s *Service) validatePresentationCandidateAssets(ctx context.Context, localAgentRef string, current, candidate *runtimev1.AgentPresentationProfile, imported map[runtimev1.AgentPresentationAssetRole]*validatedPresentationAsset) error {
	if !sameWork(current, candidate) || imported[bodyRole] != nil || imported[motionRole] != nil {
		if _, _, err := s.validatedWork(ctx, localAgentRef, candidate, imported); err != nil {
			return err
		}
	}
	if ref := candidate.GetBackgroundAssetRef(); ref != "" && (ref != current.GetBackgroundAssetRef() || imported[backgroundRole] != nil) {
		_, err := s.verifiedMaterial(ctx, localAgentRef, ref, backgroundRole, runtimev1.AgentPresentationFormat_AGENT_PRESENTATION_FORMAT_IMAGE, imported)
		return err
	}
	return nil
}

func (s *Service) validatedWork(ctx context.Context, agent string, profile *runtimev1.AgentPresentationProfile, imported map[runtimev1.AgentPresentationAssetRole]*validatedPresentationAsset) (body, motion *validatedPresentationAsset, err error) {
	if profile.GetAvatarAssetRef() == "" {
		if profile.GetMotionAssetRef() != "" || imported[motionRole] != nil {
			return nil, nil, invalidAgentPresentationProfile()
		}
		return nil, nil, nil
	}
	body, err = s.verifiedMaterial(ctx, agent, profile.AvatarAssetRef, bodyRole, profile.ContentFormat, imported)
	if err != nil {
		return nil, nil, err
	}
	if profile.MotionAssetRef != "" {
		motion, err = s.verifiedMaterial(ctx, agent, profile.MotionAssetRef, motionRole, vrmaFormat, imported)
		if err != nil {
			return nil, nil, err
		}
		if body.kind != "vrm" || validateWorkGLB(motion.content, true, body.sha256) != nil {
			return nil, nil, presentationValidationError(runtimev1.ReasonCode_AGENT_PRESENTATION_ASSET_DEPENDENCY_MISSING, "dependency", "motion", motion.mediaType, "vrma", "Animation dependency does not match the selected body.", "select_matching_body")
		}
	}
	return body, motion, nil
}

func (s *Service) verifiedMaterial(ctx context.Context, agent, ref string, role runtimev1.AgentPresentationAssetRole, format runtimev1.AgentPresentationFormat, imported map[runtimev1.AgentPresentationAssetRole]*validatedPresentationAsset) (*validatedPresentationAsset, error) {
	asset := imported[role]
	if asset == nil {
		record, exists, err := s.presentationAssetByRef(ctx, agent, ref)
		if err != nil {
			return nil, err
		}
		if !exists || record.ContentFormat != format || !validCommittedAppearanceAsset(record, agent, ref, role) {
			return nil, presentationValidationError(runtimev1.ReasonCode_AGENT_PRESENTATION_ASSET_NOT_VALIDATED, "validation", presentationAssetRoleLabel(role), "", "", "The selected material is missing, corrupt or of the wrong type.", "import_asset_through_protected_shell")
		}
		asset, err = validateCompletedPresentationAsset(agent, role, record.FileName, record.MediaType, record.SHA256, record.Content)
		if err != nil {
			return nil, err
		}
		asset.ref = record.Ref
		asset.contentFormat = record.ContentFormat
	}
	if asset.ref != ref || asset.role != role || !presentationAssetFormatCompatible(asset, format) {
		return nil, presentationValidationError(runtimev1.ReasonCode_AGENT_PRESENTATION_BACKEND_INCOMPATIBLE, "format", presentationAssetRoleLabel(role), asset.mediaType, "", "Selected content format does not match the material.", "select_matching_format")
	}
	return asset, nil
}

func presentationProfileAssetRefs(profile *runtimev1.AgentPresentationProfile) []string {
	if profile == nil {
		return nil
	}
	return []string{profile.GetAvatarAssetRef(), profile.GetMotionAssetRef(), profile.GetBackgroundAssetRef()}
}

func clonePresentationProfile(profile *runtimev1.AgentPresentationProfile) *runtimev1.AgentPresentationProfile {
	if profile == nil {
		return nil
	}
	return proto.Clone(profile).(*runtimev1.AgentPresentationProfile)
}

func uint64Decimal(value uint64) string {
	return strconv.FormatUint(value, 10)
}
