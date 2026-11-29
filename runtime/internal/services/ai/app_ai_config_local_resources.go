package ai

import (
	"context"
	"fmt"
	"strings"
	"unicode"
	"unicode/utf8"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aiconfig"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/structpb"
)

const appAIConfigOptionsLimit = 100

const (
	appAIConfigPresetVoiceIDMaxRunes   = 128
	appAIConfigPresetVoiceNameMaxRunes = 256
	appAIConfigPresetVoiceLangMaxRunes = 64
	appAIConfigPresetVoiceLangsLimit   = 32
)

// @nimi-authority: rule.nimi.platform.core-protocol.p-caiex-006
func (s *Service) validateChangedAppAIConfigResourceReferences(
	ctx context.Context,
	accountNamespace string,
	owner *runtimev1.AIConfigOwner,
	candidate *runtimev1.AIConfig, edit *runtimev1.AppAIConfigRecordEdit,
) error {
	var current *runtimev1.AIConfig
	var found bool
	var err error
	if edit == nil {
		current, _, found, err = s.aiConfigStore.Get(ctx, accountNamespace, owner)
	} else if edit.GetCreateName() == "" {
		records, ok := s.aiConfigStore.(aiconfig.RecordStore)
		if !ok {
			return appAIConfigPersistenceError(fmt.Errorf("named records unavailable"))
		}
		r, e := records.ReadRecord(ctx, accountNamespace, owner, edit.GetConfigRef(), false)
		current, found, err = r.Config, r.Record != nil, e
	}
	if err != nil {
		return appAIConfigPersistenceError(err)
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
			target := cloud.GetProviderModelTarget().GetFields()
			if _, _, err := connector.ValidateAIConfigCloudSelection(
				s.connStore, s.speechCatalog, accountNamespace,
				capability.GetCapabilityContract(), cloud.GetImplementation(),
				connector.RemoteModelCatalogRef{
					ConnectorID:          cloud.GetConnectorRef(),
					Provider:             target["provider"].GetStringValue(),
					ProviderModelID:      target["providerModelId"].GetStringValue(),
					RemoteModelCatalogID: target["remoteModelCatalogId"].GetStringValue(),
				},
			); err != nil {
				return err
			}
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

func (s *Service) projectAppAIConfigEffectiveSelections(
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
			result = append(result, s.projectCloudEffectiveSelection(ctx, accountNamespace, capability.GetCapabilityContract(), cloud, capability.GetRequiredFeatures()))
			continue
		}
		if ext := capability.GetExternal(); ext != nil {
			result = append(result, s.projectExternalEffectiveSelection(ctx, accountNamespace, capability.GetCapabilityContract(), ext, capability.GetRequiredFeatures()))
			continue
		}
		local := capability.GetLocal()
		selection := &runtimev1.AIConfigEffectiveSelection{
			CapabilityContract: capability.GetCapabilityContract(),
		}
		if local == nil {
			continue
		}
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
			selection.Reasons = appendReasonStringOnce(selection.Reasons, runtimev1.ReasonCode_AI_LOCAL_CAPABILITY_MISMATCH.String())
		}
		if option.Implementation != nil && strings.TrimSpace(option.DisplayName) != "" {
			selection.Resource = &runtimev1.AIConfigEffectiveSelection_Local{Local: s.projectLocalResourceProjection(option)}
		}
		// Configuration reads project current identity. They must not enter Job
		// admission and hash model payloads while holding inventory locks.
		if identity := option.TextBehaviorIdentity; capability.GetCapabilityContract() == "text.generate" && selection.State == runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_READY && identity != nil {
			if option.LoadoutRevision != "" {
				selection.LocalLoadoutRevision = proto.String(option.LoadoutRevision)
			}
			if option.ContextWindowTokens > 0 {
				selection.ContextWindowTokens = proto.Uint64(option.ContextWindowTokens)
			}
			facts, factsErr := localTextBehaviorIdentityFacts(option.Implementation, identity.RecipeCustody, identity.PortableConfig, identity.Match)
			if factsErr == nil {
				selection.TextReplay = projectTextReplay(s.textBehaviorAdapters, facts)
				adapter := uniqueTextBehaviorAdapter(s.textBehaviorAdapters, facts)
				selection.ReasoningInput = projectReasoningInput(adapter)
				selection.StructuredOutput = projectStructuredOutput(adapter)
			}
		}
		result = append(result, selection)
	}
	return result
}

func appendReasonStringOnce(reasons []string, candidate string) []string {
	for _, reason := range reasons {
		if reason == candidate {
			return reasons
		}
	}
	return append(reasons, candidate)
}

func (s *Service) projectCloudEffectiveSelection(
	ctx context.Context,
	accountNamespace string,
	capabilityContract string,
	cloud *runtimev1.AIConfigCloudIntent,
	requiredFeatures []string,
) *runtimev1.AIConfigEffectiveSelection {
	selection := &runtimev1.AIConfigEffectiveSelection{CapabilityContract: capabilityContract}
	if s == nil || s.connStore == nil || s.speechCatalog == nil {
		selection.State = runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_UNAVAILABLE
		selection.Reasons = []string{runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE.String()}
		return selection
	}
	target := cloud.GetProviderModelTarget().GetFields()
	record, binding, err := connector.ValidateAIConfigCloudSelection(
		s.connStore, s.speechCatalog, accountNamespace, capabilityContract, cloud.GetImplementation(),
		connector.RemoteModelCatalogRef{
			ConnectorID: cloud.GetConnectorRef(), Provider: target["provider"].GetStringValue(),
			ProviderModelID:      target["providerModelId"].GetStringValue(),
			RemoteModelCatalogID: target["remoteModelCatalogId"].GetStringValue(),
		},
	)
	if err != nil {
		selection.State = connector.AIConfigEffectiveFailureState(err)
		if reason, ok := grpcerr.ExtractReasonCode(err); ok {
			selection.Reasons = []string{reason.String()}
		}
		return selection
	}
	if connector.AIConfigAccountModelBlocked(ctx, s.connStore, record, target["providerModelId"].GetStringValue()) {
		// The Connector's current account does not list this exact model.
		selection.State = runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_BLOCKED
		selection.Reasons = []string{connector.AIConfigAccountModelMissingReason.String()}
		return selection
	}
	implementation, _ := proto.Clone(cloud.GetImplementation()).(*runtimev1.CapabilityImplementationIdentity)
	providerTarget, _ := proto.Clone(cloud.GetProviderModelTarget()).(*structpb.Struct)
	label := strings.TrimSpace(record.Label)
	if label == "" {
		label = strings.TrimSpace(record.Provider)
	}
	selection.State = runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_READY
	if err := requireCloudRequiredFeatures(requiredFeatures, binding); err != nil {
		selection.State = runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_BLOCKED
		selection.Reasons = []string{runtimev1.ReasonCode_AI_CONFIG_INVALID.String()}
	}
	targetReady := selection.State == runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_READY
	var textBehaviors []*runtimev1.TextBehaviorCapabilityProjection
	if capabilityContract == "text.generate" {
		facts := textBehaviorAdapterResolutionFacts{
			ImplementationID: implementation.GetImplementationId(), DriverID: implementation.GetDriverId(), DriverDialect: implementation.GetDriverDialect(),
			CloudTarget: &textBehaviorCloudTarget{Provider: binding.Provider, ProviderModelID: binding.ProviderModelID},
		}
		if targetReady {
			selection.TextReplay = projectTextReplay(s.textBehaviorAdapters, facts)
			adapter := uniqueTextBehaviorAdapter(s.textBehaviorAdapters, facts)
			selection.ReasoningInput = projectReasoningInput(adapter)
			selection.StructuredOutput = projectStructuredOutput(adapter)
		}
		textBehaviors = projectCloudTextBehaviors(s.textBehaviorAdapters, facts, targetReady)
	}
	selection.Resource = &runtimev1.AIConfigEffectiveSelection_Cloud{Cloud: &runtimev1.AIConfigCloudResourceProjection{
		Connector: &runtimev1.AIConfigCloudConnectorProjection{
			ConnectorRef: cloud.GetConnectorRef(), Label: label, Provider: record.Provider,
			State: runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_READY,
		},
		Target: &runtimev1.AIConfigCloudTargetProjection{
			ConnectorRef: cloud.GetConnectorRef(), Label: target["providerModelId"].GetStringValue(),
			CapabilityContract: capabilityContract, Implementation: implementation,
			ProviderModelTarget: providerTarget, State: selection.State, Reasons: append([]string(nil), selection.Reasons...),
			SupportedFeatures:   append([]string(nil), binding.Features...),
			ReferenceAudioInput: connector.VoiceReferenceInputProjection(s.speechCatalog, accountNamespace, binding.Provider, binding.ProviderModelID, capabilityContract),
			MusicInput:          capabilitydriver.CloudMusicInputCapabilities(binding.Provider, binding.ProviderModelID, capabilityContract),
			TextBehaviors:       textBehaviors,
		},
	}}
	if capabilityContract == "text.generate" && targetReady {
		metadata, err := s.speechCatalog.ResolveTextContextMetadataForSubject(accountNamespace, binding.Provider, binding.ProviderModelID)
		if err == nil && metadata.ContextWindowTokens > 0 {
			selection.RequestCapacityFloorTokens = proto.Uint64(metadata.ContextWindowTokens)
		}
	}
	return selection
}

func (s *Service) projectExternalEffectiveSelection(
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
		!externalSupportedFeaturesMatch(requiredFeatures, res.GetTarget().GetSupportedFeatures()) {
		state = runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_BLOCKED
		reasons = appendReasonStringOnce(reasons, runtimev1.ReasonCode_AI_CONFIG_INVALID.String())
		res.Target.State = state
		res.Target.Reasons = append([]string(nil), reasons...)
	}
	selection.State = state
	selection.Reasons = reasons
	if res != nil {
		// ContextWindowTokens is Local-only (capability_configuration.proto);
		// External selections project context length on target.ContextLength.
		selection.Resource = &runtimev1.AIConfigEffectiveSelection_External{External: res}
	}
	return selection
}

func externalSupportedFeaturesMatch(required []string, supported []string) bool {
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

// @nimi-authority: definition.nimi.platform.core-protocol.app-operation-contract
func (s *Service) ListAppAIConfigOptions(
	ctx context.Context,
	req *runtimev1.ListAppAIConfigOptionsRequest,
) (*runtimev1.ListAppAIConfigOptionsResponse, error) {
	if err := ctx.Err(); err != nil {
		return nil, status.FromContextError(err).Err()
	}
	caller, err := authenticatedAppAIConfigCaller(ctx)
	if err != nil {
		return nil, err
	}
	if req == nil || req.GetQuery() == nil {
		return nil, invalidAppAIConfigError()
	}
	owner, err := s.appAIConfigOwnerForCaller(
		ctx,
		caller,
		req.GetOwner(),
		accountservice.LocalAppOperationAppAIConfigOptionsList,
	)
	if err != nil {
		return nil, err
	}
	switch query := req.GetQuery().(type) {
	case *runtimev1.ListAppAIConfigOptionsRequest_LocalLoadouts:
		if !validAIConfigOptionsText(query.LocalLoadouts.GetCapabilityContract(), false) ||
			!validAIConfigOptionsText(query.LocalLoadouts.GetSearch(), true) {
			return nil, invalidAppAIConfigError()
		}
		if s == nil || s.localExecution == nil {
			return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_PERSISTENCE_UNAVAILABLE)
		}
		option, found, err := s.localExecution.ProjectSelectedLocalLoadout(ctx, query.LocalLoadouts.GetCapabilityContract())
		if ctx.Err() != nil {
			return nil, status.FromContextError(ctx.Err()).Err()
		}
		if err != nil {
			return nil, err
		}
		projected := make([]*runtimev1.AIConfigLocalResourceProjection, 0, 1)
		search := strings.ToLower(query.LocalLoadouts.GetSearch())
		if found && (search == "" || strings.Contains(strings.ToLower(option.LoadoutID), search) || strings.Contains(strings.ToLower(option.DisplayName), search)) &&
			option.Implementation != nil && strings.TrimSpace(option.DisplayName) != "" {
			projected = append(projected, s.projectLocalResourceProjection(option))
		}
		return &runtimev1.ListAppAIConfigOptionsResponse{
			Result:    &runtimev1.ListAppAIConfigOptionsResponse_LocalLoadouts{LocalLoadouts: &runtimev1.AIConfigLocalLoadoutOptions{Options: projected}},
			Truncated: false,
		}, nil
	case *runtimev1.ListAppAIConfigOptionsRequest_CloudConnectors:
		cloudQuery := query.CloudConnectors
		if !validAIConfigOptionsText(cloudQuery.GetCapabilityContract(), false) || !validAIConfigOptionsText(cloudQuery.GetSearch(), true) {
			return nil, invalidAppAIConfigError()
		}
		options, truncated, err := connector.ListAIConfigCloudConnectorOptions(
			s.connStore, s.speechCatalog, caller.accountNamespace,
			cloudQuery.GetCapabilityContract(), cloudQuery.GetSearch(), appAIConfigOptionsLimit,
		)
		if err != nil {
			return nil, err
		}
		projected := make([]*runtimev1.AIConfigCloudConnectorProjection, 0, len(options))
		for _, option := range options {
			projected = append(projected, projectCloudConnectorOption(option))
		}
		return &runtimev1.ListAppAIConfigOptionsResponse{
			Result:    &runtimev1.ListAppAIConfigOptionsResponse_CloudConnectors{CloudConnectors: &runtimev1.AIConfigCloudConnectorOptions{Options: projected}},
			Truncated: truncated,
		}, nil
	case *runtimev1.ListAppAIConfigOptionsRequest_CloudTargets:
		cloudQuery := query.CloudTargets
		if !validAIConfigOptionsText(cloudQuery.GetCapabilityContract(), false) || !validAIConfigOptionsText(cloudQuery.GetConnectorRef(), false) ||
			!validAIConfigOptionsText(cloudQuery.GetSearch(), true) {
			return nil, invalidAppAIConfigError()
		}
		options, truncated, err := connector.ListAIConfigCloudTargetOptions(
			ctx, s.connStore, s.speechCatalog, caller.accountNamespace,
			cloudQuery.GetCapabilityContract(), cloudQuery.GetConnectorRef(), cloudQuery.GetSearch(), appAIConfigOptionsLimit,
		)
		if err != nil {
			return nil, err
		}
		projected := make([]*runtimev1.AIConfigCloudTargetProjection, 0, len(options))
		for _, option := range options {
			projected = append(projected, s.projectCloudTargetOption(option))
		}
		return &runtimev1.ListAppAIConfigOptionsResponse{
			Result:    &runtimev1.ListAppAIConfigOptionsResponse_CloudTargets{CloudTargets: &runtimev1.AIConfigCloudTargetOptions{Options: projected}},
			Truncated: truncated,
		}, nil
	case *runtimev1.ListAppAIConfigOptionsRequest_PresetVoices:
		if query.PresetVoices == nil || len(query.PresetVoices.ProtoReflect().GetUnknown()) != 0 {
			return nil, invalidAppAIConfigError()
		}
		options, truncated, err := s.listAppAIConfigPresetVoiceOptions(ctx, caller.accountNamespace, owner)
		if err != nil {
			return nil, err
		}
		return &runtimev1.ListAppAIConfigOptionsResponse{
			Result:    &runtimev1.ListAppAIConfigOptionsResponse_PresetVoices{PresetVoices: options},
			Truncated: truncated,
		}, nil
	case *runtimev1.ListAppAIConfigOptionsRequest_ExternalExecutors:
		extQuery := query.ExternalExecutors
		if extQuery == nil || !validAIConfigOptionsText(extQuery.GetCapabilityContract(), false) || !validAIConfigOptionsText(extQuery.GetSearch(), true) {
			return nil, invalidAppAIConfigError()
		}
		if s == nil || s.externalExecSvc == nil {
			return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
		}
		options, truncated, err := s.externalExecSvc.ListExecutorProjectionsForCapability(
			caller.accountNamespace,
			extQuery.GetCapabilityContract(),
			extQuery.GetSearch(),
			appAIConfigOptionsLimit,
		)
		if err != nil {
			return nil, err
		}
		return &runtimev1.ListAppAIConfigOptionsResponse{
			Result:    &runtimev1.ListAppAIConfigOptionsResponse_ExternalExecutors{ExternalExecutors: &runtimev1.AIConfigExternalExecutorOptions{Options: options}},
			Truncated: truncated,
		}, nil
	case *runtimev1.ListAppAIConfigOptionsRequest_ExternalTargets:
		extQuery := query.ExternalTargets
		if extQuery == nil || !validAIConfigOptionsText(extQuery.GetCapabilityContract(), false) ||
			!validAIConfigOptionsText(extQuery.GetExecutorRef(), false) || !validAIConfigOptionsText(extQuery.GetSearch(), true) {
			return nil, invalidAppAIConfigError()
		}
		if s == nil || s.externalExecSvc == nil {
			return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
		}
		options, truncated, err := s.externalExecSvc.ListTargetProjectionsFiltered(
			ctx,
			caller.accountNamespace,
			extQuery.GetExecutorRef(),
			extQuery.GetCapabilityContract(),
			extQuery.GetSearch(),
			appAIConfigOptionsLimit,
		)
		if err != nil {
			return nil, err
		}
		return &runtimev1.ListAppAIConfigOptionsResponse{
			Result:    &runtimev1.ListAppAIConfigOptionsResponse_ExternalTargets{ExternalTargets: &runtimev1.AIConfigExternalTargetOptions{Options: options}},
			Truncated: truncated,
		}, nil
	default:
		return nil, invalidAppAIConfigError()
	}
}

// @nimi-authority: rule.nimi.sdks.feature-clients.r014
func (s *Service) listAppAIConfigPresetVoiceOptions(
	ctx context.Context,
	accountNamespace string,
	owner *runtimev1.AIConfigOwner,
) (*runtimev1.AppAIConfigPresetVoiceOptions, bool, error) {
	appID, err := exactAppAIConfigOwner(owner)
	if err != nil {
		return nil, false, invalidAppAIConfigError()
	}
	if s == nil || s.aiConfigStore == nil {
		return nil, false, appAIConfigPersistenceError(fmt.Errorf("AIConfig store is unavailable"))
	}
	config, _, found, err := s.aiConfigStore.Get(ctx, accountNamespace, owner)
	if err != nil {
		return nil, false, appAIConfigStoreError(err)
	}
	if !found || config == nil {
		return nil, false, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_NOT_FOUND)
	}
	var speechIntent *runtimev1.AIConfigCapabilityIntent
	for _, capability := range config.GetCapabilities() {
		if capability.GetCapabilityContract() == capabilitydriver.AudioSynthesizeContract {
			speechIntent = capability
			break
		}
	}
	intent, err := executionintent.FromCapability(speechIntent)
	if err != nil || (!intent.IsLocal() && !intent.IsAIConfigCloud()) {
		return nil, false, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	response, err := s.ListPresetVoicesForCapturedIntent(
		executionintent.WithIntent(ctx, intent),
		&runtimev1.ListPresetVoicesRequest{AppId: appID, SubjectUserId: accountNamespace},
	)
	if err != nil {
		return nil, false, err
	}
	return projectAppAIConfigPresetVoiceOptions(response)
}

func projectAppAIConfigPresetVoiceOptions(
	response *runtimev1.ListPresetVoicesResponse,
) (*runtimev1.AppAIConfigPresetVoiceOptions, bool, error) {
	if response == nil {
		return nil, false, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL)
	}
	voices := response.GetVoices()
	truncated := len(voices) > appAIConfigOptionsLimit
	if truncated {
		voices = voices[:appAIConfigOptionsLimit]
	}
	options := make([]*runtimev1.AppAIConfigPresetVoiceOption, 0, len(voices))
	for _, voice := range voices {
		if voice == nil || !validAppAIConfigPresetVoiceText(voice.GetVoiceId(), appAIConfigPresetVoiceIDMaxRunes) ||
			!validAppAIConfigPresetVoiceText(voice.GetName(), appAIConfigPresetVoiceNameMaxRunes) ||
			len(voice.GetSupportedLangs()) > appAIConfigPresetVoiceLangsLimit {
			return nil, false, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL)
		}
		langs := make([]string, 0, len(voice.GetSupportedLangs()))
		for _, lang := range voice.GetSupportedLangs() {
			if !validAppAIConfigPresetVoiceText(lang, appAIConfigPresetVoiceLangMaxRunes) {
				return nil, false, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL)
			}
			langs = append(langs, lang)
		}
		options = append(options, &runtimev1.AppAIConfigPresetVoiceOption{
			VoiceId: voice.GetVoiceId(), Name: voice.GetName(), SupportedLangs: langs,
		})
	}
	return &runtimev1.AppAIConfigPresetVoiceOptions{Options: options}, truncated, nil
}

func validAppAIConfigPresetVoiceText(value string, maxRunes int) bool {
	if value == "" || strings.TrimSpace(value) != value || !utf8.ValidString(value) || utf8.RuneCountInString(value) > maxRunes {
		return false
	}
	for _, character := range value {
		if unicode.IsControl(character) {
			return false
		}
	}
	return true
}

func validAIConfigOptionsText(value string, allowEmpty bool) bool {
	return strings.TrimSpace(value) == value && (allowEmpty || value != "")
}

func projectCloudConnectorOption(option connector.AIConfigCloudConnectorOption) *runtimev1.AIConfigCloudConnectorProjection {
	reasons := make([]string, 0, len(option.Reasons))
	for _, reason := range option.Reasons {
		reasons = append(reasons, reason.String())
	}
	return &runtimev1.AIConfigCloudConnectorProjection{
		ConnectorRef: option.ConnectorRef, Label: option.Label, Provider: option.Provider,
		State: option.State, Reasons: reasons,
	}
}

func (s *Service) projectCloudTargetOption(option connector.AIConfigCloudTargetOption) *runtimev1.AIConfigCloudTargetProjection {
	implementation, _ := proto.Clone(option.Implementation).(*runtimev1.CapabilityImplementationIdentity)
	target, _ := proto.Clone(option.ProviderTarget).(*structpb.Struct)
	reasons := make([]string, 0, len(option.Reasons))
	for _, reason := range option.Reasons {
		reasons = append(reasons, reason.String())
	}
	var textBehaviors []*runtimev1.TextBehaviorCapabilityProjection
	if option.Capability == "text.generate" && implementation != nil && target != nil {
		fields := target.GetFields()
		facts := textBehaviorAdapterResolutionFacts{
			ImplementationID: implementation.GetImplementationId(),
			DriverID:         implementation.GetDriverId(),
			DriverDialect:    implementation.GetDriverDialect(),
			CloudTarget: &textBehaviorCloudTarget{
				Provider:        fields["provider"].GetStringValue(),
				ProviderModelID: fields["providerModelId"].GetStringValue(),
			},
		}
		textBehaviors = projectCloudTextBehaviors(s.textBehaviorAdapters, facts, option.State == runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_READY)
	}
	return &runtimev1.AIConfigCloudTargetProjection{
		ConnectorRef: option.ConnectorRef, Label: option.Label, CapabilityContract: option.Capability,
		Implementation: implementation, ProviderModelTarget: target,
		SupportedFeatures: append([]string(nil), option.SupportedFeatures...), State: option.State, Reasons: reasons,
		ReferenceAudioInput: option.ReferenceAudioInput,
		TextBehaviors:       textBehaviors,
	}
}

func (s *Service) projectLocalResourceProjection(option localexecution.LoadoutOption) *runtimev1.AIConfigLocalResourceProjection {
	implementation, _ := proto.Clone(option.Implementation).(*runtimev1.CapabilityImplementationIdentity)
	state := runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_BLOCKED
	if option.ValidationState == runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_CONFIGURED {
		state = runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_READY
	}
	reasons := make([]string, 0, len(option.Reasons))
	for _, reason := range option.Reasons {
		reasons = append(reasons, reason.String())
	}
	var referenceInput *runtimev1.VoiceReferenceInputCapabilities
	if option.CapabilityContract == capabilitydriver.VoiceCreateContract && s.capabilityDrivers != nil {
		driver, _ := s.capabilityDrivers.Resolve(option.CapabilityContract, capabilitydriver.IdentityFromProto(option.Implementation))
		if projector, ok := driver.(capabilitydriver.VoiceReferenceInputProjector); ok {
			referenceInput = projector.ReferenceAudioInputCapabilities(option.ConfiguredFeatures)
		}
	}
	var musicInput *runtimev1.MusicInputCapabilities
	if (option.CapabilityContract == capabilitydriver.MiniMaxMusic3CapabilityContract || option.CapabilityContract == capabilitydriver.MusicTranscribeCapabilityContract || option.CapabilityContract == capabilitydriver.VoiceConvertCapabilityContract) && s.capabilityDrivers != nil {
		driver, _ := s.capabilityDrivers.Resolve(option.CapabilityContract, capabilitydriver.IdentityFromProto(option.Implementation))
		if projector, ok := driver.(capabilitydriver.MusicInputProjector); ok {
			musicInput = projector.MusicInputCapabilities()
		}
	}
	var speechInput *runtimev1.SpeechInputCapabilities
	if option.CapabilityContract == capabilitydriver.AudioSynthesizeContract && s.capabilityDrivers != nil {
		driver, _ := s.capabilityDrivers.Resolve(option.CapabilityContract, capabilitydriver.IdentityFromProto(option.Implementation))
		if projector, ok := driver.(capabilitydriver.SpeechInputProjector); ok {
			speechInput = projector.SpeechInputCapabilities()
		}
	}
	return &runtimev1.AIConfigLocalResourceProjection{
		SpeechInput: speechInput,
		LoadoutRef:  option.LoadoutID, Label: option.DisplayName,
		CapabilityContract: option.CapabilityContract, Implementation: implementation,
		ImplementationSupportedFeatures: append([]string(nil), option.ImplementationSupportedFeatures...),
		ConfiguredFeatures:              append([]string(nil), option.ConfiguredFeatures...),
		TextBehaviors:                   cloneAITextBehaviorCapabilityProjections(option.TextBehaviors),
		ReferenceAudioInput:             referenceInput,
		MusicInput:                      musicInput,
		State:                           state, Reasons: reasons,
	}
}

func cloneAITextBehaviorCapabilityProjections(values []*runtimev1.TextBehaviorCapabilityProjection) []*runtimev1.TextBehaviorCapabilityProjection {
	result := make([]*runtimev1.TextBehaviorCapabilityProjection, 0, len(values))
	for _, value := range values {
		if value != nil {
			result = append(result, proto.Clone(value).(*runtimev1.TextBehaviorCapabilityProjection))
		}
	}
	return result
}
