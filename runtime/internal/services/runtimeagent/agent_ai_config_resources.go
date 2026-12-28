package runtimeagent

import (
	"context"
	"strconv"
	"strings"
	"unicode/utf8"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aiconfig"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"
)

const sharedAIConfigOptionsLimit = 100
const sharedPresetVoiceIDMaxRunes = 128
const sharedPresetVoiceNameMaxRunes = 256
const sharedPresetVoiceLangMaxRunes = 64
const sharedPresetVoiceLangsLimit = 32

type sharedLocalAgentPresetVoiceResolver interface {
	ListPresetVoicesForCapturedIntent(context.Context, *runtimev1.ListPresetVoicesRequest) (*runtimev1.ListPresetVoicesResponse, error)
}

func validSharedAIConfigRevision(value string) bool {
	if value == "" || (len(value) > 1 && value[0] == '0') {
		return false
	}
	_, err := strconv.ParseUint(value, 10, 64)
	return err == nil
}

func (s *Service) validateChangedSharedAIConfigResourceReferences(
	ctx context.Context,
	accountNamespace string,
	candidate *runtimev1.AIConfig,
) error {
	current, _, found, err := s.aiConfigStore.Get(ctx, accountNamespace, aiconfig.LocalAgentSubsystemOwner())
	if err != nil {
		return sharedLocalAgentAIConfigPersistenceError(err)
	}
	currentByCapability := make(map[string]*runtimev1.AIConfigCapabilityIntent)
	if found {
		for _, capability := range current.GetCapabilities() {
			currentByCapability[capability.GetCapabilityContract()] = capability
		}
	}
	for _, capability := range candidate.GetCapabilities() {
		if proto.Equal(currentByCapability[capability.GetCapabilityContract()], capability) {
			continue
		}
		if capability.GetLocal() != nil {
			// Local intent is route-only. Current machine selection is validated
			// independently by effective projection and Job admission.
			continue
		}
		if cloud := capability.GetCloud(); cloud != nil {
			resolution, err := connector.ValidateAIConfigCloudSelection(
				s.connectorStore, s.modelCatalog, accountNamespace,
				capability.GetCapabilityContract(), cloud.GetConnectorRef(), cloud.GetTarget(),
			)
			if err != nil {
				return err
			}
			cloud.Target = resolution.Target
			continue
		}
		if ext := capability.GetExternal(); ext != nil {
			if s == nil || s.externalExecSvc == nil {
				return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
			}
			if err := s.externalExecSvc.ValidateAIConfigSelection(
				ctx,
				accountNamespace,
				ext.GetExecutorRef(),
				ext.GetTargetRef(),
				capability.GetCapabilityContract(),
			); err != nil {
				return err
			}
		}
	}
	return nil
}

func (s *Service) projectSharedAIConfigEffectiveSelections(
	ctx context.Context,
	accountNamespace string,
	config *runtimev1.AIConfig,
) []*runtimev1.AIConfigEffectiveSelection {
	result := make([]*runtimev1.AIConfigEffectiveSelection, 0, len(config.GetCapabilities()))
	for _, capability := range config.GetCapabilities() {
		if ctx.Err() != nil {
			return result
		}
		if cloud := capability.GetCloud(); cloud != nil {
			result = append(result, s.projectSharedCloudEffectiveSelection(ctx, accountNamespace, capability.GetCapabilityContract(), cloud))
			continue
		}
		if ext := capability.GetExternal(); ext != nil {
			result = append(result, s.projectSharedExternalEffectiveSelection(ctx, accountNamespace, capability.GetCapabilityContract(), ext, capability.GetRequiredFeatures()))
			continue
		}
		local := capability.GetLocal()
		if local == nil {
			continue
		}
		selection := &runtimev1.AIConfigEffectiveSelection{CapabilityContract: capability.GetCapabilityContract()}
		if s == nil || s.localExecution == nil {
			selection.State = runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_UNAVAILABLE
			selection.Reasons = []string{runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED.String()}
			result = append(result, selection)
			continue
		}
		option, found, err := s.localExecution.ProjectSelectedLocalLoadout(ctx, capability.GetCapabilityContract())
		if ctx.Err() != nil {
			return result
		}
		if err != nil {
			selection.State = runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_UNAVAILABLE
			if reason, ok := grpcerr.ExtractReasonCode(err); ok {
				selection.Reasons = []string{reason.String()}
			}
			result = append(result, selection)
			continue
		}
		if !found {
			selection.State = runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_MISSING
			selection.Reasons = []string{runtimev1.ReasonCode_AI_LOCAL_SELECTION_NOT_FOUND.String()}
			result = append(result, selection)
			continue
		}
		selection.State = runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_BLOCKED
		for _, reason := range option.Reasons {
			selection.Reasons = append(selection.Reasons, reason.String())
			if reason == runtimev1.ReasonCode_AI_LOADOUT_NOT_FOUND {
				selection.State = runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_MISSING
			}
		}
		if option.ValidationState == runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_CONFIGURED {
			selection.State = runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_READY
		}
		if selection.State != runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_MISSING &&
			!localexecution.SupportsRequiredFeatures(capability.GetRequiredFeatures(), option.ConfiguredFeatures) {
			selection.State = runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_BLOCKED
			selection.Reasons = appendSharedReasonOnce(selection.Reasons, runtimev1.ReasonCode_AI_LOCAL_CAPABILITY_MISMATCH.String())
		}
		if option.Implementation != nil && strings.TrimSpace(option.DisplayName) != "" {
			localProjection := s.projectSharedLocalResource(option)
			selection.Resource = &runtimev1.AIConfigEffectiveSelection_Local{Local: localProjection}
			selection.VerificationState = localProjection.GetVerificationState()
			if localProjection.GetCapabilityProfile() != nil {
				selection.CapabilityProfile, _ = proto.Clone(localProjection.GetCapabilityProfile()).(*runtimev1.CapabilityProfile)
			}
		}
		result = append(result, selection)
	}
	return result
}

func appendSharedReasonOnce(reasons []string, candidate string) []string {
	for _, reason := range reasons {
		if reason == candidate {
			return reasons
		}
	}
	return append(reasons, candidate)
}

func (s *Service) projectSharedCloudEffectiveSelection(
	ctx context.Context,
	accountNamespace string,
	capabilityContract string,
	cloud *runtimev1.AIConfigCloudIntent,
) *runtimev1.AIConfigEffectiveSelection {
	selection := &runtimev1.AIConfigEffectiveSelection{CapabilityContract: capabilityContract}
	if s == nil || s.connectorStore == nil {
		selection.State = runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_UNAVAILABLE
		selection.Reasons = []string{runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE.String()}
		return selection
	}
	resolution, err := connector.ValidateAIConfigCloudSelection(
		s.connectorStore, s.modelCatalog, accountNamespace, capabilityContract,
		cloud.GetConnectorRef(), cloud.GetTarget(),
	)
	if err != nil {
		selection.State = connector.AIConfigEffectiveFailureState(err)
		if reason, ok := grpcerr.ExtractReasonCode(err); ok {
			selection.Reasons = []string{reason.String()}
		}
		return selection
	}
	if connector.AIConfigAccountModelBlocked(ctx, s.connectorStore, resolution.Record, resolution.Target.GetModelId()) {
		// The Connector's current account does not list this exact model.
		selection.State = runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_BLOCKED
		selection.Reasons = []string{connector.AIConfigAccountModelMissingReason.String()}
		return selection
	}
	label := strings.TrimSpace(resolution.Record.Label)
	if label == "" {
		label = strings.TrimSpace(resolution.Record.Provider)
	}
	selection.State = runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_READY
	if resolution.CapabilityProfile != nil {
		selection.CapabilityProfile, _ = proto.Clone(resolution.CapabilityProfile).(*runtimev1.CapabilityProfile)
	}
	targetClone, _ := proto.Clone(resolution.Target).(*runtimev1.CloudModelTarget)
	profileClone, _ := proto.Clone(resolution.CapabilityProfile).(*runtimev1.CapabilityProfile)
	selection.Resource = &runtimev1.AIConfigEffectiveSelection_Cloud{Cloud: &runtimev1.AIConfigCloudResourceProjection{
		Connector: &runtimev1.AIConfigCloudConnectorProjection{
			ConnectorRef:          cloud.GetConnectorRef(),
			Label:                 label,
			Provider:              resolution.Record.Provider,
			State:                 runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_READY,
			SelectableDialects:    selectableSharedCloudConnectorWireDialects(resolution.Record.Provider, capabilityContract),
			SupportsLiveDiscovery: sharedCloudConnectorSupportsLiveDiscovery(resolution.Record.Provider),
		},
		Target: &runtimev1.AIConfigCloudTargetProjection{
			ConnectorRef:       cloud.GetConnectorRef(),
			Label:              resolution.Target.GetModelId(),
			CapabilityContract: capabilityContract,
			Target:             targetClone,
			SupportedFeatures:  append([]string(nil), resolution.Features...),
			State:              runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_READY,
			CapabilityProfile:  profileClone,
		},
	}}
	return selection
}

func (s *Service) projectSharedExternalEffectiveSelection(
	ctx context.Context,
	accountNamespace string,
	capabilityContract string,
	ext *runtimev1.AIConfigExternalIntent,
	requiredFeatures []string,
) *runtimev1.AIConfigEffectiveSelection {
	selection := &runtimev1.AIConfigEffectiveSelection{CapabilityContract: capabilityContract}
	if s == nil || s.externalExecSvc == nil {
		selection.State = runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_UNAVAILABLE
		selection.Reasons = []string{runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE.String()}
		return selection
	}
	res, state, reasons := s.externalExecSvc.ProjectEffectiveSelection(
		ctx,
		accountNamespace,
		ext.GetExecutorRef(),
		ext.GetTargetRef(),
		capabilityContract,
	)
	if res != nil && res.GetTarget() != nil && state == runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_READY &&
		!sharedExternalSupportedFeaturesMatch(requiredFeatures, res.GetTarget().GetSupportedFeatures()) {
		state = runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_BLOCKED
		reasons = appendSharedReasonOnce(reasons, runtimev1.ReasonCode_AI_CONFIG_INVALID.String())
		res.Target.State = state
		res.Target.Reasons = append([]string(nil), reasons...)
	}
	selection.State = state
	selection.Reasons = reasons
	if res != nil {
		selection.Resource = &runtimev1.AIConfigEffectiveSelection_External{External: res}
		if res.GetTarget() != nil {
			selection.VerificationState = res.GetTarget().GetVerificationState()
			if res.GetTarget().GetCapabilityProfile() != nil {
				selection.CapabilityProfile, _ = proto.Clone(res.GetTarget().GetCapabilityProfile()).(*runtimev1.CapabilityProfile)
			}
		}
	}
	return selection
}

func sharedExternalSupportedFeaturesMatch(required []string, supported []string) bool {
	if len(required) == 0 {
		return true
	}
	set := make(map[string]struct{}, len(supported))
	for _, f := range supported {
		if trimmed := strings.TrimSpace(f); trimmed != "" {
			set[trimmed] = struct{}{}
		}
	}
	for _, req := range required {
		if trimmed := strings.TrimSpace(req); trimmed != "" {
			if _, ok := set[trimmed]; !ok {
				return false
			}
		}
	}
	return true
}

func (s *Service) listSharedAIConfigExternalExecutorOptions(
	accountNamespace string,
	query *runtimev1.AIConfigExternalExecutorOptionsQuery,
) ([]*runtimev1.AIConfigExternalExecutorProjection, bool, error) {
	if query == nil || strings.TrimSpace(query.GetCapabilityContract()) == "" ||
		strings.TrimSpace(query.GetCapabilityContract()) != query.GetCapabilityContract() ||
		strings.TrimSpace(query.GetSearch()) != query.GetSearch() {
		return nil, false, invalidSharedLocalAgentAIConfigError()
	}
	if s == nil || s.externalExecSvc == nil {
		return nil, false, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	return s.externalExecSvc.ListExecutorProjectionsForCapability(
		accountNamespace,
		query.GetCapabilityContract(),
		query.GetSearch(),
		sharedAIConfigOptionsLimit,
	)
}

func (s *Service) listSharedAIConfigExternalTargetOptions(
	ctx context.Context,
	accountNamespace string,
	query *runtimev1.AIConfigExternalTargetOptionsQuery,
) ([]*runtimev1.AIConfigExternalTargetProjection, bool, error) {
	if query == nil || strings.TrimSpace(query.GetCapabilityContract()) == "" ||
		strings.TrimSpace(query.GetCapabilityContract()) != query.GetCapabilityContract() ||
		strings.TrimSpace(query.GetExecutorRef()) == "" || strings.TrimSpace(query.GetExecutorRef()) != query.GetExecutorRef() ||
		strings.TrimSpace(query.GetSearch()) != query.GetSearch() {
		return nil, false, invalidSharedLocalAgentAIConfigError()
	}
	if s == nil || s.externalExecSvc == nil {
		return nil, false, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	return s.externalExecSvc.ListTargetProjectionsFiltered(
		ctx,
		accountNamespace,
		query.GetExecutorRef(),
		query.GetCapabilityContract(),
		query.GetSearch(),
		sharedAIConfigOptionsLimit,
	)
}

func (s *Service) listSharedAIConfigLocalOptions(
	ctx context.Context,
	query *runtimev1.AIConfigLocalLoadoutOptionsQuery,
) ([]*runtimev1.AIConfigLocalResourceProjection, bool, error) {
	if query == nil || strings.TrimSpace(query.GetCapabilityContract()) == "" ||
		strings.TrimSpace(query.GetCapabilityContract()) != query.GetCapabilityContract() ||
		strings.TrimSpace(query.GetSearch()) != query.GetSearch() {
		return nil, false, invalidSharedLocalAgentAIConfigError()
	}
	if s == nil || s.localExecution == nil {
		return nil, false, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_PERSISTENCE_UNAVAILABLE)
	}
	option, found, err := s.localExecution.ProjectSelectedLocalLoadout(ctx, query.GetCapabilityContract())
	if ctx.Err() != nil {
		return nil, false, status.FromContextError(ctx.Err()).Err()
	}
	if err != nil {
		return nil, false, err
	}
	projected := make([]*runtimev1.AIConfigLocalResourceProjection, 0, 1)
	search := strings.ToLower(query.GetSearch())
	if found && (search == "" || strings.Contains(strings.ToLower(option.LoadoutID), search) || strings.Contains(strings.ToLower(option.DisplayName), search)) &&
		option.Implementation != nil && strings.TrimSpace(option.DisplayName) != "" {
		projected = append(projected, s.projectSharedLocalResource(option))
	}
	return projected, false, nil
}

func (s *Service) listSharedAIConfigCloudConnectorOptions(
	accountNamespace string,
	query *runtimev1.AIConfigCloudConnectorOptionsQuery,
) ([]*runtimev1.AIConfigCloudConnectorProjection, bool, error) {
	if query == nil || strings.TrimSpace(query.GetCapabilityContract()) == "" ||
		strings.TrimSpace(query.GetCapabilityContract()) != query.GetCapabilityContract() ||
		strings.TrimSpace(query.GetSearch()) != query.GetSearch() {
		return nil, false, invalidSharedLocalAgentAIConfigError()
	}
	options, truncated, err := connector.ListAIConfigCloudConnectorOptions(
		s.connectorStore, s.modelCatalog, accountNamespace,
		query.GetCapabilityContract(), query.GetSearch(), sharedAIConfigOptionsLimit,
	)
	if err != nil {
		return nil, false, err
	}
	projected := make([]*runtimev1.AIConfigCloudConnectorProjection, 0, len(options))
	for _, option := range options {
		reasons := make([]string, 0, len(option.Reasons))
		for _, reason := range option.Reasons {
			reasons = append(reasons, reason.String())
		}
		projected = append(projected, &runtimev1.AIConfigCloudConnectorProjection{
			ConnectorRef:          option.ConnectorRef,
			Label:                 option.Label,
			Provider:              option.Provider,
			State:                 option.State,
			Reasons:               reasons,
			SelectableDialects:    selectableSharedCloudConnectorWireDialects(option.Provider, query.GetCapabilityContract()),
			SupportsLiveDiscovery: option.SupportsLiveDiscovery,
		})
	}
	return projected, truncated, nil
}

func sharedCloudConnectorSupportsLiveDiscovery(provider string) bool {
	policy, ok := connector.ProviderDialectPolicyFor(provider)
	return ok && policy.SupportsLiveDiscovery
}

func selectableSharedCloudConnectorWireDialects(provider, capabilityContract string) []string {
	policy, ok := connector.ProviderDialectPolicyFor(provider)
	if !ok {
		return nil
	}
	capabilityContract = strings.TrimSpace(capabilityContract)
	if capabilityContract == "" {
		return nil
	}
	if dialects := policy.SelectableByCapability[capabilityContract]; len(dialects) > 0 {
		return append([]string(nil), dialects...)
	}
	if def := strings.TrimSpace(policy.DefaultByCapability[capabilityContract]); def != "" {
		return []string{def}
	}
	return nil
}

func (s *Service) listSharedAIConfigCloudTargetOptions(
	ctx context.Context,
	accountNamespace string,
	query *runtimev1.AIConfigCloudTargetOptionsQuery,
) ([]*runtimev1.AIConfigCloudTargetProjection, bool, error) {
	if query == nil || strings.TrimSpace(query.GetCapabilityContract()) == "" ||
		strings.TrimSpace(query.GetCapabilityContract()) != query.GetCapabilityContract() ||
		strings.TrimSpace(query.GetConnectorRef()) == "" || strings.TrimSpace(query.GetConnectorRef()) != query.GetConnectorRef() ||
		strings.TrimSpace(query.GetSearch()) != query.GetSearch() {
		return nil, false, invalidSharedLocalAgentAIConfigError()
	}
	options, truncated, err := connector.ListAIConfigCloudTargetOptions(
		ctx, s.connectorStore, s.modelCatalog, accountNamespace,
		query, sharedAIConfigOptionsLimit,
	)
	if err != nil {
		return nil, false, err
	}
	projected := make([]*runtimev1.AIConfigCloudTargetProjection, 0, len(options))
	for _, option := range options {
		target, _ := proto.Clone(option.Target).(*runtimev1.CloudModelTarget)
		profile, _ := proto.Clone(option.CapabilityProfile).(*runtimev1.CapabilityProfile)
		reasons := make([]string, 0, len(option.Reasons))
		for _, reason := range option.Reasons {
			reasons = append(reasons, reason.String())
		}
		projected = append(projected, &runtimev1.AIConfigCloudTargetProjection{
			ConnectorRef: option.ConnectorRef, Label: option.Label, CapabilityContract: option.Capability,
			Target: target, CapabilityProfile: profile,
			SupportedFeatures: append([]string(nil), option.SupportedFeatures...), State: option.State, Reasons: reasons,
		})
	}
	return projected, truncated, nil
}

// @nimi-authority: rule.nimi.runtime.agent-participation.r169
// @nimi-authority: rule.nimi.runtime.model-catalog.r050
func (s *Service) listSharedAIConfigPresetVoiceOptions(
	ctx context.Context,
	accountNamespace string,
	appID string,
) (*runtimev1.SharedLocalAgentPresetVoiceOptions, bool, error) {
	config, err := s.requireSharedLocalAgentAIConfig(ctx, accountNamespace)
	if err != nil {
		return nil, false, err
	}
	capability := sharedLocalAgentCapabilityIntent(config, runtimeAgentAIConfigCapabilityAudioSynthesize)
	if capability == nil {
		return nil, false, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	intent, err := executionintent.FromCapability(capability)
	if err != nil || (!intent.IsLocal() && !intent.IsAIConfigCloud()) {
		return nil, false, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	if s == nil || s.sharedPresetVoices == nil {
		return nil, false, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	intent.ConfigOwner = config.GetOwner()
	capturedCtx := executionintent.WithIntent(ctx, intent)
	response, err := s.sharedPresetVoices.ListPresetVoicesForCapturedIntent(capturedCtx, &runtimev1.ListPresetVoicesRequest{
		AppId: strings.TrimSpace(appID), SubjectUserId: strings.TrimSpace(accountNamespace),
	})
	// Caller cancellation and its deadline are independent of the catalog's
	// availability. Never forward a provider's private status text.
	if ctxErr := ctx.Err(); ctxErr != nil {
		return nil, false, status.FromContextError(ctxErr).Err()
	}
	if err != nil {
		if status.Code(err) == codes.DeadlineExceeded {
			return nil, false, grpcerr.WithReasonCode(codes.DeadlineExceeded, runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT)
		}
		return nil, false, grpcerr.WrapWithReasonCode(
			codes.Unavailable,
			runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE,
			err,
			grpcerr.ReasonOptions{Message: "Shared LocalAgent preset voice catalog is unavailable"},
		)
	}
	voices := response.GetVoices()
	truncated := len(voices) > sharedAIConfigOptionsLimit
	if truncated {
		voices = voices[:sharedAIConfigOptionsLimit]
	}
	options := make([]*runtimev1.SharedLocalAgentPresetVoiceOption, 0, len(voices))
	for _, voice := range voices {
		if voice == nil || !validSharedPresetVoiceText(voice.GetVoiceId(), sharedPresetVoiceIDMaxRunes) ||
			!validSharedPresetVoiceText(voice.GetName(), sharedPresetVoiceNameMaxRunes) ||
			len(voice.GetSupportedLangs()) > sharedPresetVoiceLangsLimit {
			return nil, false, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL)
		}
		langs := make([]string, 0, len(voice.GetSupportedLangs()))
		for _, lang := range voice.GetSupportedLangs() {
			if !validSharedPresetVoiceText(lang, sharedPresetVoiceLangMaxRunes) {
				return nil, false, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL)
			}
			langs = append(langs, lang)
		}
		options = append(options, &runtimev1.SharedLocalAgentPresetVoiceOption{
			VoiceId: voice.GetVoiceId(), Name: voice.GetName(), SupportedLangs: langs,
		})
	}
	return &runtimev1.SharedLocalAgentPresetVoiceOptions{Options: options}, truncated, nil
}

func validSharedPresetVoiceText(value string, maxRunes int) bool {
	return value != "" && strings.TrimSpace(value) == value && utf8.ValidString(value) && utf8.RuneCountInString(value) <= maxRunes
}

func (s *Service) projectSharedLocalResource(option localexecution.LoadoutOption) *runtimev1.AIConfigLocalResourceProjection {
	if s == nil {
		return localexecution.ProjectLocalResource(nil, option)
	}
	return localexecution.ProjectLocalResource(s.capabilityDrivers, option)
}
