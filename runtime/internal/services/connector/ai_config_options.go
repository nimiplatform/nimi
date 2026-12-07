package connector

import (
	"context"
	"sort"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	aicatalog "github.com/nimiplatform/nimi/runtime/internal/aicatalog"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

type AIConfigCloudConnectorOption struct {
	ConnectorRef          string
	Label                 string
	Provider              string
	State                 runtimev1.AIConfigEffectiveState
	Reasons               []runtimev1.ReasonCode
	SupportsLiveDiscovery bool
}

type AIConfigCloudTargetOption struct {
	ConnectorRef      string
	Label             string
	Capability        string
	Target            *runtimev1.CloudModelTarget
	SupportedFeatures []string
	VerificationState runtimev1.VerificationState
	CapabilityProfile *runtimev1.CapabilityProfile
	State             runtimev1.AIConfigEffectiveState
	Reasons           []runtimev1.ReasonCode
}

// @nimi-authority: rule.nimi.platform.core-protocol.p-caiex-006
// AIConfigEffectiveFailureState distinguishes an exact resource problem from
// a Runtime dependency failure while preserving the original reason separately.
func AIConfigEffectiveFailureState(err error) runtimev1.AIConfigEffectiveState {
	if err == nil {
		return runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_READY
	}
	if code := status.Code(err); code == codes.Internal || code == codes.Unavailable {
		return runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_UNAVAILABLE
	}
	if reason, ok := grpcerr.ExtractReasonCode(err); ok {
		if reason == runtimev1.ReasonCode_AI_CONNECTOR_NOT_FOUND {
			return runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_MISSING
		}
		return runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_BLOCKED
	}
	return runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_UNAVAILABLE
}

// ValidateAIConfigCloudSelection closes the safe configuration boundary for
// one exact Connector, capability, and CloudModelTarget using the unified 4
// lightweight validation rules (v2.1 §4.3). It performs no credential
// projection, provider probe, routing, or fallback, and accepts unlisted
// DIRECT and DISCOVERED model IDs on both official and compatible Connectors.
func ValidateAIConfigCloudSelection(
	store *ConnectorStore,
	modelCatalog *aicatalog.Resolver,
	accountID string,
	capabilityContract string,
	connectorRef string,
	target *runtimev1.CloudModelTarget,
) (CloudTargetResolution, error) {
	return ResolveAccountCloudTarget(store, modelCatalog, accountID, capabilityContract, connectorRef, target)
}

func ListAIConfigCloudConnectorOptions(
	store *ConnectorStore,
	modelCatalog *aicatalog.Resolver,
	accountID string,
	capabilityContract string,
	search string,
	limit int,
) ([]AIConfigCloudConnectorOption, bool, error) {
	accountID = strings.TrimSpace(accountID)
	capabilityContract = strings.TrimSpace(capabilityContract)
	search = strings.ToLower(strings.TrimSpace(search))
	if store == nil || accountID == "" || capabilityContract == "" || limit <= 0 {
		return nil, false, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	catalogProviders := make(map[string]aicatalog.CatalogProviderRecord)
	if modelCatalog != nil {
		for _, provider := range modelCatalog.ListProviders() {
			catalogProviders[strings.TrimSpace(provider.Provider)] = provider
		}
	}
	records, err := store.Load()
	if err != nil {
		return nil, false, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, err, grpcerr.ReasonOptions{})
	}
	options := make([]AIConfigCloudConnectorOption, 0)
	for _, record := range records {
		provider := strings.TrimSpace(record.Provider)
		providerCapability, supported := ProviderCapabilities[provider]
		if !supported || providerCapability.RuntimePlane != "remote" || !providerCapability.ManagedSupported ||
			record.Kind != runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED ||
			record.OwnerType != runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_REALM_USER || record.OwnerID != accountID {
			continue
		}
		capSupported := ProviderSupportsCapability(provider, capabilityContract)
		if !capSupported {
			if catalogProvider, found := catalogProviders[provider]; found && containsExact(catalogProvider.Capabilities, capabilityContract) {
				capSupported = true
			}
		}
		if !capSupported {
			continue
		}
		label := strings.TrimSpace(record.Label)
		if label == "" {
			label = provider
		}
		if search != "" && !strings.Contains(strings.ToLower(label+" "+provider), search) {
			continue
		}
		state := runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_READY
		reasons := []runtimev1.ReasonCode{}
		if record.Status != runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE {
			state = runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_BLOCKED
			reasons = append(reasons, runtimev1.ReasonCode_AI_CONNECTOR_DISABLED)
		}
		if !record.HasCredential {
			state = runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_BLOCKED
			reasons = append(reasons, runtimev1.ReasonCode_AI_CONNECTOR_CREDENTIAL_MISSING)
		}
		policy, _ := ProviderDialectPolicyFor(provider)
		options = append(options, AIConfigCloudConnectorOption{
			ConnectorRef:          record.ConnectorID,
			Label:                 label,
			Provider:              provider,
			State:                 state,
			Reasons:               reasons,
			SupportsLiveDiscovery: policy.SupportsLiveDiscovery,
		})
	}
	sort.Slice(options, func(i, j int) bool {
		if options[i].Label == options[j].Label {
			return options[i].ConnectorRef < options[j].ConnectorRef
		}
		return options[i].Label < options[j].Label
	})
	if len(options) > limit {
		return options[:limit], true, nil
	}
	return options, false, nil
}

// @nimi-authority: rule.nimi.runtime.security-core.r048
func ListAIConfigCloudTargetOptions(
	ctx context.Context,
	store *ConnectorStore,
	modelCatalog *aicatalog.Resolver,
	accountID string,
	capabilityContract string,
	connectorRef string,
	search string,
	limit int,
) ([]AIConfigCloudTargetOption, bool, error) {
	accountID = strings.TrimSpace(accountID)
	capabilityContract = strings.TrimSpace(capabilityContract)
	connectorRef = strings.TrimSpace(connectorRef)
	search = strings.ToLower(strings.TrimSpace(search))
	if store == nil || modelCatalog == nil || accountID == "" || capabilityContract == "" || connectorRef == "" || limit <= 0 {
		return nil, false, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	record, found, err := store.Get(connectorRef)
	if err != nil {
		return nil, false, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, err, grpcerr.ReasonOptions{})
	}
	provider := strings.TrimSpace(record.Provider)
	providerCapability, supported := ProviderCapabilities[provider]
	if !found || !supported || providerCapability.RuntimePlane != "remote" || !providerCapability.ManagedSupported ||
		record.Kind != runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED ||
		record.OwnerType != runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_REALM_USER || record.OwnerID != accountID {
		return nil, false, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AI_CONNECTOR_NOT_FOUND)
	}
	models, _, err := modelCatalog.ListCatalogModelsForProvider(provider)
	if err != nil {
		// Providers without built-in static rows (e.g. openai_compatible, nimillm)
		// still support DIRECT and DISCOVERED targets cleanly.
		models = nil
	}
	state := runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_READY
	reasons := []runtimev1.ReasonCode{}
	if record.Status != runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE {
		state = runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_BLOCKED
		reasons = append(reasons, runtimev1.ReasonCode_AI_CONNECTOR_DISABLED)
	}
	if !record.HasCredential {
		state = runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_BLOCKED
		reasons = append(reasons, runtimev1.ReasonCode_AI_CONNECTOR_CREDENTIAL_MISSING)
	}
	// A Connector whose account list is readable projects the same availability
	// its model listing and dispatch gate use; an unreadable list stays unknown.
	listed, listedKnown := map[string]struct{}(nil), false
	if state == runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_READY {
		listed, listedKnown = store.accountListedModels(ctx, record)
	}
	options := make([]AIConfigCloudTargetOption, 0)
	seenTargets := make(map[string]struct{})
	matchingTargets := make(map[string]bool)
	officialDefaultEndpoint := IsOfficialDefaultEndpoint(record)
	defaultDialect, dialectOK := ResolveProviderWireDialect(provider, capabilityContract, "")
	for _, model := range models {
		caps := catalogConnectorModelCapabilities(modelCatalog, accountID, provider, model.Model.ModelID, model.Model.Capabilities)
		if !containsExact(caps, capabilityContract) {
			continue
		}
		cp := model
		modelDialect, modelDialectOK := ResolveCloudModelWireDialect(provider, capabilityContract, "", &cp)
		if !modelDialectOK {
			continue
		}
		modelState := state
		modelReasons := append([]runtimev1.ReasonCode(nil), reasons...)
		providerModelID := catalogProviderModelID(model.Model)
		deployment := ""
		if provider == "azure" {
			deployment = AzureDeploymentForModel(record.AzureDeployments, providerModelID)
			if deployment == "" {
				modelState = runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_BLOCKED
				modelReasons = append(modelReasons, runtimev1.ReasonCode_AI_CONFIG_INVALID)
			}
		}
		if provider == "bedrock" {
			deployment = BedrockInvocationForModel(record.BedrockInvocations, providerModelID)
			if deployment == "" {
				modelState = runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_BLOCKED
				modelReasons = append(modelReasons, runtimev1.ReasonCode_AI_CONFIG_INVALID)
			}
		}
		if _, offered := listed[providerModelID]; listedKnown && !offered {
			modelState = runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_BLOCKED
			modelReasons = append(modelReasons, AIConfigAccountModelMissingReason)
		}
		label := strings.TrimSpace(model.Model.ModelID)
		if label == "" {
			label = providerModelID
		}
		if deployment != "" {
			label += " · " + deployment
		}
		if search == "" || strings.Contains(strings.ToLower(label+" "+providerModelID+" "+provider), search) {
			matchingTargets[providerModelID] = true
		}
		if _, found := seenTargets[providerModelID]; found {
			continue
		}
		seenTargets[providerModelID] = struct{}{}
		verification := runtimev1.VerificationState_VERIFICATION_STATE_UNVERIFIED
		if officialDefaultEndpoint {
			verification = runtimev1.VerificationState_VERIFICATION_STATE_VERIFIED
		}
		profile := ProjectCloudCapabilityProfile(provider, capabilityContract, providerModelID, modelDialect, verification, &cp, nil)
		supportedFeatures := ResolveCloudSupportedFeatures(provider, capabilityContract, modelDialect, &cp, true)
		options = append(options, AIConfigCloudTargetOption{
			ConnectorRef: connectorRef,
			Label:        label,
			Capability:   capabilityContract,
			Target: &runtimev1.CloudModelTarget{
				Provider:          provider,
				ModelId:           providerModelID,
				WireDialect:       modelDialect,
				TargetSource:      runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_CATALOG,
				ProviderBindingId: deployment,
			},
			SupportedFeatures: supportedFeatures,
			VerificationState: verification,
			CapabilityProfile: profile,
			State:             modelState,
			Reasons:           modelReasons,
		})
	}
	// For ChatGPT Plan connectors, include any account-listed Day-0 models not yet
	// in the built-in catalog as DISCOVERED/UNVERIFIED options.
	if listedKnown && dialectOK {
		discoveredFeatures, _ := DeriveCloudDialectFeatures(provider, capabilityContract, defaultDialect)
		for providerModelID := range listed {
			if _, seen := seenTargets[providerModelID]; seen {
				continue
			}
			if search != "" && !strings.Contains(strings.ToLower(providerModelID+" "+provider), search) {
				continue
			}
			seenTargets[providerModelID] = struct{}{}
			matchingTargets[providerModelID] = true
			profile := ProjectCloudCapabilityProfile(provider, capabilityContract, providerModelID, defaultDialect, runtimev1.VerificationState_VERIFICATION_STATE_UNVERIFIED, nil, nil)
			options = append(options, AIConfigCloudTargetOption{
				ConnectorRef: connectorRef,
				Label:        providerModelID,
				Capability:   capabilityContract,
				Target: &runtimev1.CloudModelTarget{
					Provider:     provider,
					ModelId:      providerModelID,
					WireDialect:  defaultDialect,
					TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DISCOVERED,
				},
				SupportedFeatures: append([]string(nil), discoveredFeatures...),
				VerificationState: runtimev1.VerificationState_VERIFICATION_STATE_UNVERIFIED,
				CapabilityProfile: profile,
				State:             state,
				Reasons:           append([]runtimev1.ReasonCode(nil), reasons...),
			})
		}
	}
	filtered := options[:0]
	for _, option := range options {
		if matchingTargets[option.Target.GetModelId()] {
			filtered = append(filtered, option)
		}
	}
	options = filtered
	sort.Slice(options, func(i, j int) bool { return options[i].Label < options[j].Label })
	if len(options) > limit {
		return options[:limit], true, nil
	}
	return options, false, nil
}

func containsExact(values []string, expected string) bool {
	for _, value := range values {
		if strings.TrimSpace(value) == expected {
			return true
		}
	}
	return false
}
