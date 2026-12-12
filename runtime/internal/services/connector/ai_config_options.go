package connector

import (
	"context"
	"sort"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	aicatalog "github.com/nimiplatform/nimi/runtime/internal/aicatalog"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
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
	query *runtimev1.AIConfigCloudTargetOptionsQuery,
	limit int,
) ([]AIConfigCloudTargetOption, bool, error) {
	accountID = strings.TrimSpace(accountID)
	capabilityContract := strings.TrimSpace(query.GetCapabilityContract())
	connectorRef := strings.TrimSpace(query.GetConnectorRef())
	search := strings.ToLower(strings.TrimSpace(query.GetSearch()))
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
	defaultDialect, dialectOK := ResolveProviderWireDialect(provider, capabilityContract, "")
	if query.GetRefreshLive() {
		if len(reasons) > 0 {
			return nil, false, grpcerr.WithReasonCode(codes.FailedPrecondition, reasons[0])
		}
		if !dialectOK {
			return nil, false, grpcerr.WithReasonCode(codes.Unimplemented, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
		}
	}

	var liveByID map[string]nimillm.ProbeModel
	var accountListKnown bool
	if state == runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_READY {
		liveByID, accountListKnown, err = store.cloudOptionInventory(ctx, record, query.GetRefreshLive())
		if err != nil {
			return nil, false, err
		}
	}
	// Keep the first matching catalog row for each executable ID. A nil row
	// means the catalog covers this ID, but not for the requested task.
	catalogTargets := make(map[string]*aicatalog.CatalogModelRecord, len(models))
	matchedAlias := make(map[string]bool)
	for i := range models {
		row := &models[i]
		id := catalogProviderModelID(row.Model)
		if _, known := catalogTargets[id]; !known {
			catalogTargets[id] = nil
		}
		caps := catalogConnectorModelCapabilities(modelCatalog, accountID, provider, row.Model.ModelID, row.Model.Capabilities)
		if !containsExact(caps, capabilityContract) {
			continue
		}
		if catalogTargets[id] == nil {
			catalogTargets[id] = row
		}
		if search != "" && strings.Contains(strings.ToLower(row.Model.ModelID), search) {
			matchedAlias[id] = true
		}
	}

	options := make([]AIConfigCloudTargetOption, 0, len(catalogTargets)+len(liveByID))
	official := IsOfficialDefaultEndpoint(record)
	addTarget := func(id, label, dialect string, source runtimev1.CloudModelTargetSource) {
		live, discovered := liveByID[id]
		modelReasons := append([]runtimev1.ReasonCode(nil), reasons...)
		var binding string
		switch provider {
		case "azure":
			binding = AzureDeploymentForModel(record.AzureDeployments, id)
		case "bedrock":
			binding = BedrockInvocationForModel(record.BedrockInvocations, id)
		}
		if (provider == "azure" || provider == "bedrock") && binding == "" {
			modelReasons = append(modelReasons, runtimev1.ReasonCode_AI_CONFIG_INVALID)
		}
		if (accountListKnown && !discovered) || (discovered && !live.Available) {
			modelReasons = append(modelReasons, AIConfigAccountModelMissingReason)
		}
		if label == "" {
			label = id
		}
		if binding != "" {
			label += " · " + binding
		}
		if search != "" && !matchedAlias[id] && !strings.Contains(strings.ToLower(label+" "+live.ModelLabel+" "+id+" "+provider), search) {
			return
		}
		modelState := runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_READY
		if len(modelReasons) != 0 {
			modelState = runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_BLOCKED
		}
		options = append(options, AIConfigCloudTargetOption{
			ConnectorRef: connectorRef,
			Label:        label,
			Capability:   capabilityContract,
			Target: &runtimev1.CloudModelTarget{
				Provider:          provider,
				ModelId:           id,
				WireDialect:       dialect,
				TargetSource:      source,
				ProviderBindingId: binding,
			},

			State:   modelState,
			Reasons: modelReasons,
		})
	}
	for id, row := range catalogTargets {
		if row == nil {
			continue
		}
		label := strings.TrimSpace(row.Model.ModelID)
		if !official && !ProviderCatalog[provider].RequiresExplicitEndpoint {
			row = nil
		}
		if dialect, ok := ResolveCloudModelWireDialect(provider, capabilityContract, "", row); ok {
			addTarget(id, label, dialect, runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_CATALOG)
		}
	}
	if dialectOK {
		for id, item := range liveByID {
			if _, reviewed := catalogTargets[id]; reviewed || !item.Available || !ValidateCloudModelIDSyntax(id) ||
				(item.CapabilitiesDeclared && !containsExact(item.Capabilities, capabilityContract)) {
				continue
			}
			addTarget(id, item.ModelLabel, defaultDialect, runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DISCOVERED)
		}
	}
	defaultTextModel := ""
	if capabilityContract == "text.generate" {
		defaultTextModel = ProviderCatalog[provider].DefaultTextModel
	}
	sort.Slice(options, func(i, j int) bool {
		a, b := options[i], options[j]
		aExact, bExact := strings.EqualFold(a.Target.ModelId, search), strings.EqualFold(b.Target.ModelId, search)
		if aExact != bExact {
			return aExact
		}
		if a.Target.TargetSource != b.Target.TargetSource {
			return a.Target.TargetSource == runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_CATALOG
		}
		if a.Target.TargetSource == runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_CATALOG && defaultTextModel != "" {
			aDefault, bDefault := a.Target.ModelId == defaultTextModel, b.Target.ModelId == defaultTextModel
			if aDefault != bDefault {
				return aDefault
			}
		}
		if a.Label != b.Label {
			return a.Label < b.Label
		}
		return a.Target.ModelId < b.Target.ModelId
	})
	truncated := len(options) > limit
	if truncated {
		options = options[:limit]
	}
	// Resolve profiles only for the bounded result, even on large inventories.
	for i := range options {
		option := &options[i]
		id, dialect := option.Target.ModelId, option.Target.WireDialect
		row := catalogTargets[id]
		if !official {
			row = nil
		}
		live := liveByID[id]
		option.CapabilityProfile = ProjectCloudCapabilityProfile(provider, capabilityContract, id, dialect, row, &live)
		features, resolved := DeriveCloudDialectFeatures(provider, capabilityContract, dialect, id, row)
		option.SupportedFeatures = ResolveCloudSupportedFeatures(features, resolved, row)
	}
	return options, truncated, nil
}

// Only ChatGPT Plan's entitlement list is authoritative for absent models.
// Ordinary discovery adds candidates without invalidating unlisted targets.
func (store *ConnectorStore) cloudOptionInventory(ctx context.Context, record ConnectorRecord, refresh bool) (models map[string]nimillm.ProbeModel, accountListKnown bool, err error) {
	if IsChatGPTPlanRecord(record) {
		models = make(map[string]nimillm.ProbeModel)
		if refresh {
			live, err := store.discoverChatGPTPlanModels(ctx, record)
			if err != nil {
				return nil, false, err
			}
			for _, model := range live {
				models[model.ID] = nimillm.ProbeModel{ModelID: model.ID, ModelLabel: model.ID, Available: true}
			}
			return models, true, nil
		}
		listed, known := store.accountListedModels(ctx, record)
		for id := range listed {
			models[id] = nimillm.ProbeModel{ModelID: id, ModelLabel: id, Available: true}
		}
		return models, known, nil
	}
	var inventory []nimillm.ProbeModel
	if refresh {
		inventory, err = store.refreshModels(ctx, record)
		if err != nil {
			return nil, false, err
		}
	} else {
		inventory, _ = store.cachedModels(record)
	}
	models = make(map[string]nimillm.ProbeModel, len(inventory))
	for _, item := range inventory {
		models[item.ModelID] = item
	}
	return models, false, nil
}

func containsExact(values []string, expected string) bool {
	for _, value := range values {
		if strings.TrimSpace(value) == expected {
			return true
		}
	}
	return false
}
