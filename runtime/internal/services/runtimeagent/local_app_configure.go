package runtimeagent

import (
	"context"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"
)

const maxSharedLocalAgentVoiceAssetOptions = 100

// GetPersonalAgentReadiness returns the effective posture, without exposing
// the shared configuration, selections, connector identities or diagnostics.
func (s *Service) GetPersonalAgentReadiness(ctx context.Context, _ *runtimev1.GetPersonalAgentReadinessRequest) (*runtimev1.GetPersonalAgentReadinessResponse, error) {
	decision, err := authorizedLocalAppSharedAIConfig(ctx, localappop.OperationPersonalAgentReadiness)
	if err != nil || !decision.HasActivatedDomain(string(localappop.DomainAgentPersonal)) {
		return nil, localAppAgentAccessDenied()
	}
	config, _, _, err := s.readSharedLocalAgentAIConfig(ctx, decision.AccountID)
	if err != nil {
		return nil, err
	}
	effective := s.projectSharedAIConfigEffectiveSelections(ctx, decision.AccountID, config)
	if err := ctx.Err(); err != nil {
		return nil, status.FromContextError(err).Err()
	}
	result := &runtimev1.GetPersonalAgentReadinessResponse{}
	for _, item := range projectLocalAgentCapabilityParticipation() {
		key := item.GetCapabilityContract()
		intent := sharedLocalAgentCapabilityIntent(config, key)
		entry := &runtimev1.PersonalAgentReadiness{CapabilityContract: key}
		switch {
		case intent.GetLocal() != nil:
			entry.Route = runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL
		case intent.GetCloud() != nil:
			entry.Route = runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD
		case intent.GetExternal() != nil:
			entry.Route = runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL
		}
		for _, selection := range effective {
			if selection.GetCapabilityContract() == key {
				entry.State = selection.GetState()
				break
			}
		}
		result.Capabilities = append(result.Capabilities, entry)
	}
	return result, nil
}

// authorizedLocalAppSharedAIConfig verifies the shared subsystem AIConfig
// operations. They resolve the singular subsystem owner from the authorized
// account scope and never take an Agent handle.
func authorizedLocalAppSharedAIConfig(ctx context.Context, operation accountservice.LocalAppOperation) (accountservice.LocalAppCallerDecision, error) {
	decision, ok := authorizedLocalAppAgentDecision(ctx, operation)
	classification, classificationErr := localappop.ClassifyOperation(operation)
	if !ok || classificationErr != nil || decision.OperationCapability != string(classification.Domain) ||
		strings.TrimSpace(decision.LocalAgentID) != "" {
		return accountservice.LocalAppCallerDecision{}, localAppAgentAccessDenied()
	}
	return decision, nil
}

// @nimi-authority: definition.nimi.platform.app-ecosystem.agent-configuration-operation-family
// @nimi-authority: rule.nimi.platform.app-ecosystem.p-agid-010a
// @nimi-authority: rule.nimi.platform.app-ecosystem.p-agid-010b
func (s *Service) GetLocalAppSharedLocalAgentAIConfig(ctx context.Context, req *runtimev1.GetLocalAppSharedLocalAgentAIConfigRequest) (*runtimev1.GetLocalAppSharedLocalAgentAIConfigResponse, error) {
	if err := ctx.Err(); err != nil {
		return nil, status.FromContextError(err).Err()
	}
	if req == nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	decision, err := authorizedLocalAppSharedAIConfig(ctx, accountservice.LocalAppOperationSharedAIConfigGet)
	if err != nil {
		return nil, err
	}
	config, revision, found, err := s.readSharedLocalAgentAIConfig(ctx, decision.AccountID)
	if contextErr := ctx.Err(); contextErr != nil {
		return nil, status.FromContextError(contextErr).Err()
	}
	if err != nil {
		return nil, err
	}
	var effective []*runtimev1.AIConfigEffectiveSelection
	if found {
		effective = s.projectSharedAIConfigEffectiveSelections(ctx, decision.AccountID, config)
	}
	if err := ctx.Err(); err != nil {
		return nil, status.FromContextError(err).Err()
	}
	return &runtimev1.GetLocalAppSharedLocalAgentAIConfigResponse{
		Projection: localAppSharedAIConfigProjection(config, revision, effective),
	}, nil
}

func (s *Service) OverwriteLocalAppSharedLocalAgentAIConfig(ctx context.Context, req *runtimev1.OverwriteLocalAppSharedLocalAgentAIConfigRequest) (*runtimev1.OverwriteLocalAppSharedLocalAgentAIConfigResponse, error) {
	if req == nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	decision, err := authorizedLocalAppSharedAIConfig(ctx, accountservice.LocalAppOperationSharedAIConfigOverwrite)
	if err != nil {
		return nil, err
	}
	config, revision, committed, err := s.overwriteSharedLocalAgentAIConfig(
		ctx, decision.AccountID, req.GetExpectedRevision(), req.GetCapabilities(),
	)
	if err != nil {
		return nil, err
	}
	effective := s.projectSharedAIConfigEffectiveSelections(ctx, decision.AccountID, config)
	if err := ctx.Err(); err != nil {
		return nil, status.FromContextError(err).Err()
	}
	response := &runtimev1.OverwriteLocalAppSharedLocalAgentAIConfigResponse{
		Projection: localAppSharedAIConfigProjection(
			config, revision, effective,
		),
		Committed: committed,
	}
	if !committed {
		response.ReasonCode = runtimev1.ReasonCode_AGENT_AI_CONFIG_REVISION_CONFLICT
	}
	return response, nil
}

func (s *Service) ListLocalAppSharedLocalAgentAIConfigOptions(
	ctx context.Context,
	req *runtimev1.ListLocalAppSharedLocalAgentAIConfigOptionsRequest,
) (*runtimev1.ListLocalAppSharedLocalAgentAIConfigOptionsResponse, error) {
	if req == nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	decision, err := authorizedLocalAppSharedAIConfig(ctx, accountservice.LocalAppOperationSharedAIConfigOptions)
	if err != nil {
		return nil, err
	}
	response := &runtimev1.ListLocalAppSharedLocalAgentAIConfigOptionsResponse{}
	switch query := req.GetQuery().(type) {
	case *runtimev1.ListLocalAppSharedLocalAgentAIConfigOptionsRequest_LocalLoadouts:
		options, truncated, err := s.listSharedAIConfigLocalOptions(ctx, query.LocalLoadouts)
		if err != nil {
			return nil, err
		}
		response.Result = &runtimev1.ListLocalAppSharedLocalAgentAIConfigOptionsResponse_LocalLoadouts{LocalLoadouts: &runtimev1.AIConfigLocalLoadoutOptions{Options: options}}
		response.Truncated = truncated
	case *runtimev1.ListLocalAppSharedLocalAgentAIConfigOptionsRequest_CloudConnectors:
		options, truncated, err := s.listSharedAIConfigCloudConnectorOptions(decision.AccountID, query.CloudConnectors)
		if err != nil {
			return nil, err
		}
		response.Result = &runtimev1.ListLocalAppSharedLocalAgentAIConfigOptionsResponse_CloudConnectors{CloudConnectors: &runtimev1.AIConfigCloudConnectorOptions{Options: options}}
		response.Truncated = truncated
	case *runtimev1.ListLocalAppSharedLocalAgentAIConfigOptionsRequest_CloudTargets:
		options, truncated, err := s.listSharedAIConfigCloudTargetOptions(ctx, decision.AccountID, query.CloudTargets)
		if err != nil {
			return nil, err
		}
		response.Result = &runtimev1.ListLocalAppSharedLocalAgentAIConfigOptionsResponse_CloudTargets{CloudTargets: &runtimev1.AIConfigCloudTargetOptions{Options: options}}
		response.Truncated = truncated
	case *runtimev1.ListLocalAppSharedLocalAgentAIConfigOptionsRequest_PresetVoices:
		options, truncated, err := s.listSharedAIConfigPresetVoiceOptions(ctx, decision.AccountID, decision.AppID)
		if err != nil {
			return nil, err
		}
		response.Result = &runtimev1.ListLocalAppSharedLocalAgentAIConfigOptionsResponse_PresetVoices{PresetVoices: options}
		response.Truncated = truncated
	case *runtimev1.ListLocalAppSharedLocalAgentAIConfigOptionsRequest_VoiceAssets:
		voiceAssetIDs, truncated, err := s.currentVoiceAssetResolver().ListBindableVoiceAssets(
			ctx,
			decision.AppID,
			decision.AccountID,
			maxSharedLocalAgentVoiceAssetOptions,
		)
		if err != nil {
			return nil, err
		}
		options := make([]*runtimev1.SharedLocalAgentVoiceAssetOption, 0, len(voiceAssetIDs))
		for _, voiceAssetID := range voiceAssetIDs {
			options = append(options, &runtimev1.SharedLocalAgentVoiceAssetOption{VoiceAssetId: voiceAssetID})
		}
		response.Result = &runtimev1.ListLocalAppSharedLocalAgentAIConfigOptionsResponse_VoiceAssets{
			VoiceAssets: &runtimev1.SharedLocalAgentVoiceAssetOptions{Options: options},
		}
		response.Truncated = truncated
	case *runtimev1.ListLocalAppSharedLocalAgentAIConfigOptionsRequest_ExternalExecutors:
		options, truncated, err := s.listSharedAIConfigExternalExecutorOptions(decision.AccountID, query.ExternalExecutors)
		if err != nil {
			return nil, err
		}
		response.Result = &runtimev1.ListLocalAppSharedLocalAgentAIConfigOptionsResponse_ExternalExecutors{ExternalExecutors: &runtimev1.AIConfigExternalExecutorOptions{Options: options}}
		response.Truncated = truncated
	case *runtimev1.ListLocalAppSharedLocalAgentAIConfigOptionsRequest_ExternalTargets:
		options, truncated, err := s.listSharedAIConfigExternalTargetOptions(ctx, decision.AccountID, query.ExternalTargets)
		if err != nil {
			return nil, err
		}
		response.Result = &runtimev1.ListLocalAppSharedLocalAgentAIConfigOptionsResponse_ExternalTargets{ExternalTargets: &runtimev1.AIConfigExternalTargetOptions{Options: options}}
		response.Truncated = truncated
	default:
		return nil, invalidSharedLocalAgentAIConfigError()
	}
	return response, nil
}

func localAppSharedAIConfigProjection(
	config *runtimev1.AIConfig,
	revision string,
	effective []*runtimev1.AIConfigEffectiveSelection,
) *runtimev1.LocalAppSharedLocalAgentAIConfigProjection {
	return &runtimev1.LocalAppSharedLocalAgentAIConfigProjection{
		Config: cloneAIConfig(config), Revision: revision, EffectiveSelections: effective,
		Participation: projectLocalAgentCapabilityParticipation(),
	}
}

func (s *Service) GetLocalAppAgentAutonomySnapshot(ctx context.Context, req *runtimev1.GetLocalAppAgentAutonomySnapshotRequest) (*runtimev1.LocalAppAgentAutonomySnapshotResponse, error) {
	if req == nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	resolved, _, err := s.resolveLocalAppAgent(ctx, accountservice.LocalAppOperationAutonomySnapshot, req.GetAgentHandle())
	if err != nil {
		return nil, err
	}
	return &runtimev1.LocalAppAgentAutonomySnapshotResponse{Projection: localAppAutonomyProjection(resolved.entry.GetAutonomy())}, nil
}

func (s *Service) UpdateLocalAppAgentAutonomy(ctx context.Context, req *runtimev1.UpdateLocalAppAgentAutonomyRequest) (*runtimev1.LocalAppAgentUpdateAutonomyResponse, error) {
	if req == nil || req.GetExpectedAutonomyRevision() == 0 || req.GetIntent() == nil ||
		(req.GetIntent().Enabled == nil && req.GetIntent().Config == nil) {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	resolved, _, err := s.resolveLocalAppAgent(ctx, accountservice.LocalAppOperationUpdateAutonomy, req.GetAgentHandle())
	if err != nil {
		return nil, err
	}
	var config *runtimev1.AgentAutonomyConfig
	if req.GetIntent().Config != nil {
		config, err = runtimeAutonomyConfigFromLocalApp(req.GetIntent().GetConfig())
		if err != nil {
			return nil, err
		}
	}
	autonomy, err := s.updateAgentAutonomyCAS(resolved.identity, req.GetExpectedAutonomyRevision(), agentAutonomyMutationIntent{
		enabled: req.GetIntent().Enabled,
		config:  config,
	})
	if err != nil {
		if status.Code(err) == codes.NotFound {
			return nil, localAppAgentAccessDenied()
		}
		return nil, err
	}
	return &runtimev1.LocalAppAgentUpdateAutonomyResponse{Projection: localAppAutonomyProjection(autonomy)}, nil
}

func runtimeAutonomyConfigFromLocalApp(input *runtimev1.LocalAppAgentAutonomyConfig) (*runtimev1.AgentAutonomyConfig, error) {
	if input == nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	return validateAgentAutonomyMutationConfig(&runtimev1.AgentAutonomyConfig{
		DailyTokenBudget: input.GetDailyTokenBudget(), MaxBackgroundOutputTokens: input.GetMaxBackgroundOutputTokens(),
		MinPlanningInterval: input.GetMinPlanningInterval(), SuspendUntil: input.GetSuspendUntil(), Mode: runtimev1.AgentAutonomyMode(input.GetMode()),
		FreeContactEnabled: input.GetFreeContactEnabled(), QuietHours: input.GetQuietHours(), MaxFreeContactsPerDay: input.GetMaxFreeContactsPerDay(),
	})
}

func localAppAutonomyProjection(input *runtimev1.AgentAutonomyState) *runtimev1.LocalAppAgentAutonomyProjection {
	if input == nil {
		return nil
	}
	config := input.GetConfig()
	var projectedConfig *runtimev1.LocalAppAgentAutonomyConfig
	if config != nil {
		projectedConfig = &runtimev1.LocalAppAgentAutonomyConfig{
			DailyTokenBudget: config.GetDailyTokenBudget(), MaxBackgroundOutputTokens: config.GetMaxBackgroundOutputTokens(),
			MinPlanningInterval: config.GetMinPlanningInterval(), SuspendUntil: cloneTimestamp(config.GetSuspendUntil()),
			Mode:               runtimev1.LocalAppAgentAutonomyMode(config.GetMode()),
			FreeContactEnabled: config.GetFreeContactEnabled(), QuietHours: config.GetQuietHours(), MaxFreeContactsPerDay: config.GetMaxFreeContactsPerDay(),
		}
	}
	return &runtimev1.LocalAppAgentAutonomyProjection{
		Enabled: input.GetEnabled(), Config: projectedConfig, UsedTokensInWindow: input.GetUsedTokensInWindow(),
		WindowStartedAt: cloneTimestamp(input.GetWindowStartedAt()), BudgetExhausted: input.GetBudgetExhausted(),
		SuspendedUntil: cloneTimestamp(input.GetSuspendedUntil()), AutonomyRevision: input.GetRevision(),
	}
}

func (s *Service) GetLocalAppAgentPresentationSnapshot(ctx context.Context, req *runtimev1.GetLocalAppAgentPresentationSnapshotRequest) (*runtimev1.LocalAppAgentPresentationSnapshotResponse, error) {
	if req == nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	resolved, _, err := s.resolveLocalAppAgent(ctx, accountservice.LocalAppOperationPresentationSnapshot, req.GetAgentHandle())
	if err != nil {
		return nil, err
	}
	return &runtimev1.LocalAppAgentPresentationSnapshotResponse{
		Projection: localAppPresentationProjection(
			resolved.entry.GetPresentationProfile(),
			resolved.entry.GetPreviousPresentationProfile(),
			resolved.entry.GetResourcePackSelection(),
			resolved.entry.GetPresentationProfileRevision(),
		),
	}, nil
}

func localAppPresentationIntentPatch(input *runtimev1.LocalAppAgentPresentationIntent) *runtimev1.AgentPresentationProfilePatch {
	if input == nil || input.GetPatch() == nil {
		return nil
	}
	return proto.Clone(input.GetPatch()).(*runtimev1.AgentPresentationProfilePatch)
}

func localAppPresentationProjection(profile, previous *runtimev1.AgentPresentationProfile, resourcePack *runtimev1.AgentResourcePackSelection, revision uint64) *runtimev1.LocalAppAgentPresentationProjection {
	voice := ""
	autoplay := false
	if profile != nil {
		voice = profile.GetDefaultVoiceReference()
		autoplay = profile.GetAvatarAutoplay()
	}
	return &runtimev1.LocalAppAgentPresentationProjection{
		Profile: clonePresentationProfile(profile), PreviousProfile: clonePresentationProfile(previous),
		DefaultVoiceReference: voice, PresentationRevision: revision, AvatarAutoplay: autoplay,
		ResourcePackSelection: cloneResourcePackSelection(resourcePack),
	}
}
