package connector

import (
	"errors"
	"strings"

	"google.golang.org/grpc/codes"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	aicatalog "github.com/nimiplatform/nimi/runtime/internal/aicatalog"
	"github.com/nimiplatform/nimi/runtime/internal/bedrocktarget"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
)

func mapCatalogProviderSource(_ aicatalog.ProviderSource) runtimev1.ModelCatalogProviderSource {
	return runtimev1.ModelCatalogProviderSource_MODEL_CATALOG_PROVIDER_SOURCE_BUILTIN
}

func mapCatalogModelSource(_ aicatalog.ModelSource) runtimev1.CatalogModelSource {
	return runtimev1.CatalogModelSource_CATALOG_MODEL_SOURCE_BUILTIN
}

func modelCatalogProviderEntryFromRecord(record aicatalog.CatalogProviderRecord) *runtimev1.ModelCatalogProviderEntry {
	entry := ProviderCatalog[record.Provider]
	cap := ProviderCapabilities[record.Provider]
	return &runtimev1.ModelCatalogProviderEntry{
		Provider:                 record.Provider,
		Version:                  int32(record.Version),
		CatalogVersion:           record.CatalogVersion,
		Source:                   mapCatalogProviderSource(record.Source),
		ModelCount:               uint32(record.ModelCount),
		VoiceCount:               uint32(record.VoiceCount),
		Yaml:                     record.YAML,
		DefaultTextModel:         record.DefaultTextModel,
		Capabilities:             append([]string(nil), record.Capabilities...),
		DefaultEndpoint:          entry.DefaultEndpoint,
		RequiresExplicitEndpoint: entry.RequiresExplicitEndpoint,
		RuntimePlane:             cap.RuntimePlane,
		ExecutionModule:          cap.ExecutionModule,
		ManagedSupported:         cap.ManagedSupported,
	}
}

func (s *Service) listCatalogConnectorModels(subjectUserID string, provider string, rec ConnectorRecord) ([]*runtimev1.ConnectorModelDescriptor, error) {
	modelCatalog := s.modelCatalogResolver()
	if modelCatalog == nil {
		return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_MODULE_CONFIG_INVALID)
	}

	provider = strings.TrimSpace(provider)
	models, _, err := modelCatalog.ListCatalogModelsForProvider(provider)
	if err != nil {
		if errors.Is(err, aicatalog.ErrProviderUnsupported) {
			return []*runtimev1.ConnectorModelDescriptor{}, nil
		}
		return nil, s.internalProviderError("list_connector_models.catalog_models", err)
	}

	officialDefaultEndpoint := IsOfficialDefaultEndpoint(rec)
	descriptors := make([]*runtimev1.ConnectorModelDescriptor, 0, len(models))
	descriptorByProviderModelID := make(map[string]int, len(models))
	for _, model := range models {
		providerModelID := catalogProviderModelID(model.Model)
		caps := catalogConnectorModelCapabilities(modelCatalog, subjectUserID, provider, model.Model.ModelID, model.Model.Capabilities)
		defaults, selectable := ProviderDialectProjections(provider, caps)
		applyCatalogModelDialectOverrides(provider, defaults, model.Model.WireDialectOverrides)
		verification := runtimev1.VerificationState_VERIFICATION_STATE_UNVERIFIED
		if officialDefaultEndpoint && len(defaults) > 0 {
			verification = runtimev1.VerificationState_VERIFICATION_STATE_VERIFIED
		}
		var ctxWindow *uint64
		if verification == runtimev1.VerificationState_VERIFICATION_STATE_VERIFIED && model.Model.ContextWindowTokens > 0 {
			v := model.Model.ContextWindowTokens
			ctxWindow = &v
		}
		candidate := &runtimev1.ConnectorModelDescriptor{
			ModelLabel:                     model.Model.ModelID,
			Available:                      true,
			Capabilities:                   caps,
			ProviderModelId:                providerModelID,
			Provider:                       provider,
			TargetSource:                   runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_CATALOG,
			VerificationState:              verification,
			DefaultWireDialectByCapability: defaults,
			SelectableDialects:             selectable,
			ContextWindowTokens:            ctxWindow,
		}
		if index, ok := descriptorByProviderModelID[providerModelID]; ok {
			existing := descriptors[index]
			existing.Capabilities = mergeConnectorModelCapabilities(existing.GetCapabilities(), candidate.GetCapabilities())
			mergedDefaults, mergedSelectable := ProviderDialectProjections(provider, existing.GetCapabilities())
			for capKey, dialectID := range existing.DefaultWireDialectByCapability {
				if _, ok := mergedDefaults[capKey]; ok && dialectID != "" {
					mergedDefaults[capKey] = dialectID
				}
			}
			applyCatalogModelDialectOverrides(provider, mergedDefaults, model.Model.WireDialectOverrides)
			existing.DefaultWireDialectByCapability = mergedDefaults
			existing.SelectableDialects = mergedSelectable
			if existing.ContextWindowTokens == nil && candidate.ContextWindowTokens != nil {
				v := *candidate.ContextWindowTokens
				existing.ContextWindowTokens = &v
			}
			continue
		}
		descriptorByProviderModelID[providerModelID] = len(descriptors)
		descriptors = append(descriptors, candidate)
	}
	return descriptors, nil
}

func mergeConnectorModelCapabilities(left, right []string) []string {
	merged := make([]string, 0, len(left)+len(right))
	seen := make(map[string]struct{}, len(left)+len(right))
	for _, capabilities := range [][]string{left, right} {
		for _, capability := range capabilities {
			normalized := strings.TrimSpace(capability)
			if normalized == "" {
				continue
			}
			if _, ok := seen[normalized]; ok {
				continue
			}
			seen[normalized] = struct{}{}
			merged = append(merged, normalized)
		}
	}
	return merged
}

// CloudTargetResolution holds the validated, frozen Cloud target binding and
// its orthogonally derived VerificationState and CapabilityProfile.
type CloudTargetResolution struct {
	Discovered              *nimillm.ProbeModel
	Record                  ConnectorRecord
	Target                  *runtimev1.CloudModelTarget
	CapabilityContract      string
	VerificationState       runtimev1.VerificationState
	CapabilityProfile       *runtimev1.CapabilityProfile
	CatalogModel            *aicatalog.CatalogModelRecord
	EmbeddingDimension      int32
	Features                []string
	DialectFeatures         []string
	DialectFeaturesResolved bool
	AzureDeployment         string
	BedrockInvocation       string
}

// ResolveAccountCloudTarget implements the unified 4 lightweight validation
// rules (v2.1 §4.3) for CATALOG, DISCOVERED, and DIRECT Cloud model targets:
//  1. Connector exists, is remote managed, owned by accountID, active, and has credential.
//  2. wire_dialect is an implemented L2 dialect admitted for (provider, capabilityContract)
//     (empty wire_dialect is resolved and frozen to the provider default).
//  3. model_id is syntactically valid (1..256 printable chars, no URL/file refs)
//     and target_source is CATALOG, DISCOVERED, or DIRECT.
//  4. Azure/Bedrock provider binding (preferring target.provider_binding_id,
//     falling back to Connector.azure_deployments / bedrock_invocations) is valid.
//
// It never performs outbound network calls and never rejects unlisted DIRECT or
// DISCOVERED model IDs with AI_MODEL_NOT_FOUND or AI_REMOTE_MODEL_CATALOG_STALE.
func ResolveAccountCloudTarget(
	store *ConnectorStore,
	modelCatalog *aicatalog.Resolver,
	accountID string,
	capabilityContract string,
	connectorRef string,
	target *runtimev1.CloudModelTarget,
) (CloudTargetResolution, error) {
	accountID = strings.TrimSpace(accountID)
	capabilityContract = strings.TrimSpace(capabilityContract)
	connectorRef = strings.TrimSpace(connectorRef)
	if store == nil || accountID == "" || connectorRef == "" {
		return CloudTargetResolution{}, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONNECTOR_NOT_FOUND)
	}
	if capabilityContract == "" || target == nil {
		return CloudTargetResolution{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}

	record, found, err := store.Get(connectorRef)
	if err != nil {
		return CloudTargetResolution{}, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, err, grpcerr.ReasonOptions{Message: "connector registry could not be read"})
	}
	return store.resolveAccountCloudTargetFromRecord(record, found, modelCatalog, accountID, capabilityContract, target)
}

func (resolution CloudTargetResolution) ProviderBindingID() string {
	if id := strings.TrimSpace(resolution.Target.GetProviderBindingId()); id != "" {
		return id
	}
	if id := strings.TrimSpace(resolution.AzureDeployment); id != "" {
		return id
	}
	return strings.TrimSpace(resolution.BedrockInvocation)
}

// ResolveAccountCloudTargetWithRealtimeCredential atomically captures the
// Connector record and its Realtime credential payload under one store lock
// and validates the Cloud model target against that exact captured snapshot.
func ResolveAccountCloudTargetWithRealtimeCredential(
	store *ConnectorStore,
	modelCatalog *aicatalog.Resolver,
	accountID string,
	capabilityContract string,
	connectorRef string,
	target *runtimev1.CloudModelTarget,
) (CloudTargetResolution, []byte, error) {
	accountID = strings.TrimSpace(accountID)
	capabilityContract = strings.TrimSpace(capabilityContract)
	connectorRef = strings.TrimSpace(connectorRef)
	if store == nil || accountID == "" || connectorRef == "" {
		return CloudTargetResolution{}, nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONNECTOR_NOT_FOUND)
	}
	if capabilityContract == "" || target == nil {
		return CloudTargetResolution{}, nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}

	record, payload, found, err := store.CaptureRealtimeSnapshot(accountID, strings.TrimSpace(target.GetProvider()), connectorRef)
	if err != nil {
		return CloudTargetResolution{}, nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONNECTOR_DISABLED)
	}
	resolution, err := store.resolveAccountCloudTargetFromRecord(record, found, modelCatalog, accountID, capabilityContract, target)
	if err != nil {
		return CloudTargetResolution{}, nil, err
	}
	if IsChatGPTPlanRecord(resolution.Record) || strings.TrimSpace(payload) == "" {
		return CloudTargetResolution{}, nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONNECTOR_DISABLED)
	}
	return resolution, []byte(payload), nil
}

func (store *ConnectorStore) resolveAccountCloudTargetFromRecord(
	record ConnectorRecord,
	found bool,
	modelCatalog *aicatalog.Resolver,
	accountID string,
	capabilityContract string,
	target *runtimev1.CloudModelTarget,
) (CloudTargetResolution, error) {
	// Rule 1: exact account-owned remote managed connector.
	provider := strings.TrimSpace(record.Provider)
	reqProvider := strings.TrimSpace(target.GetProvider())
	if !found || record.Kind != runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED ||
		record.OwnerType != runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_REALM_USER ||
		record.OwnerID != accountID ||
		(reqProvider != "" && reqProvider != provider) {
		return CloudTargetResolution{}, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONNECTOR_NOT_FOUND)
	}
	if !storedConnectorProviderAdmitted(record) {
		return CloudTargetResolution{}, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONNECTOR_INVALID)
	}
	if record.Status != runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE {
		return CloudTargetResolution{}, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONNECTOR_DISABLED)
	}
	if !record.HasCredential {
		return CloudTargetResolution{}, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONNECTOR_CREDENTIAL_MISSING)
	}

	// Rule 3: model_id and target_source syntax.
	modelID := strings.TrimSpace(target.GetModelId())
	if !ValidateCloudModelIDSyntax(modelID) {
		return CloudTargetResolution{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	source := target.GetTargetSource()
	switch source {
	case runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_CATALOG,
		runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DISCOVERED,
		runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DIRECT:
	default:
		return CloudTargetResolution{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}

	// Rule 2: wire_dialect admitted for (provider, capabilityContract); freeze per-model override or provider default if empty.
	catalogLookup := FindCatalogModelByProviderModelID(modelCatalog, accountID, provider, modelID)
	resolvedDialect, dialectOK := ResolveCloudModelWireDialect(provider, capabilityContract, target.GetWireDialect(), catalogLookup)
	if !dialectOK {
		return CloudTargetResolution{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}

	// Rule 4: provider_binding_id is valid ONLY on Azure and Bedrock (preferring
	// explicit target.provider_binding_id over Connector default map in all target
	// sources); reject non-empty provider_binding_id on all other providers so
	// display model_id never diverges from the wire model.
	providerBindingID := strings.TrimSpace(target.GetProviderBindingId())
	azureDeployment := ""
	bedrockInvocation := ""
	switch provider {
	case "azure":
		configured := AzureDeploymentForModel(record.AzureDeployments, modelID)
		azureDeployment = providerBindingID
		if azureDeployment == "" {
			azureDeployment = configured
		}
		if azureDeployment == "" {
			return CloudTargetResolution{}, AzureDeploymentRequiredError()
		}
		if !ValidateCloudModelIDSyntax(azureDeployment) {
			return CloudTargetResolution{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONFIG_INVALID)
		}
	case "bedrock":
		configured := BedrockInvocationForModel(record.BedrockInvocations, modelID)
		bedrockInvocation = providerBindingID
		if bedrockInvocation == "" {
			bedrockInvocation = configured
		}
		if bedrockInvocation == "" {
			return CloudTargetResolution{}, BedrockInvocationRequiredError()
		}
		if !bedrocktarget.ValidInvocation(modelID, bedrockInvocation) || !bedrocktarget.InvocationRegionAllowed(record.Endpoint, modelID, bedrockInvocation) {
			return CloudTargetResolution{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONFIG_INVALID)
		}
	default:
		if providerBindingID != "" {
			return CloudTargetResolution{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONFIG_INVALID)
		}
	}

	verificationState, catalogModel := DeriveCloudVerificationState(record, modelCatalog, accountID, capabilityContract, modelID, resolvedDialect)
	var discovered *nimillm.ProbeModel
	if capabilityContract == aicapabilities.TextGenerate {
		if models, ok := store.cachedModels(record); ok {
			for i := range models {
				if models[i].ModelID == modelID {
					discovered = &models[i]
					break
				}
			}
		}
	}
	profile := ProjectCloudCapabilityProfile(provider, capabilityContract, modelID, resolvedDialect, verificationState, catalogModel, discovered)

	var embDim int32
	if verificationState == runtimev1.VerificationState_VERIFICATION_STATE_VERIFIED &&
		catalogModel != nil && catalogModel.Model.EmbeddingDimension > 0 {
		embDim = catalogModel.Model.EmbeddingDimension
	}
	catalogSupportsCap := false
	if catalogModel != nil {
		caps := catalogConnectorModelCapabilities(modelCatalog, accountID, provider, catalogModel.Model.ModelID, catalogModel.Model.Capabilities)
		catalogSupportsCap = containsExact(caps, capabilityContract)
	}
	dialectFeatures, dialectFeaturesResolved := DeriveCloudDialectFeatures(provider, capabilityContract, resolvedDialect)
	features := ResolveCloudSupportedFeatures(provider, capabilityContract, resolvedDialect, catalogModel, catalogSupportsCap)

	frozenBindingID := providerBindingID
	if frozenBindingID == "" {
		if azureDeployment != "" {
			frozenBindingID = azureDeployment
		} else if bedrockInvocation != "" {
			frozenBindingID = bedrockInvocation
		}
	}
	frozenTarget := &runtimev1.CloudModelTarget{
		Provider:          provider,
		ModelId:           modelID,
		WireDialect:       resolvedDialect,
		TargetSource:      source,
		ProviderBindingId: frozenBindingID,
	}

	return CloudTargetResolution{
		Discovered:              discovered,
		Record:                  record,
		Target:                  frozenTarget,
		CapabilityContract:      capabilityContract,
		VerificationState:       verificationState,
		CapabilityProfile:       profile,
		CatalogModel:            catalogModel,
		EmbeddingDimension:      embDim,
		Features:                features,
		DialectFeatures:         dialectFeatures,
		DialectFeaturesResolved: dialectFeaturesResolved,
		AzureDeployment:         azureDeployment,
		BedrockInvocation:       bedrockInvocation,
	}, nil
}

func catalogProviderModelID(model aicatalog.ModelEntry) string {
	if apiModelID := strings.TrimSpace(model.ApiModelID); apiModelID != "" {
		return apiModelID
	}
	return strings.TrimSpace(model.ModelID)
}

func applyCatalogModelDialectOverrides(provider string, defaults map[string]string, overrides map[string]string) {
	if len(defaults) == 0 || len(overrides) == 0 {
		return
	}
	for capKey, rawDialect := range overrides {
		capKey = strings.TrimSpace(capKey)
		if _, ok := defaults[capKey]; !ok {
			continue
		}
		if resolved, ok := ResolveProviderWireDialect(provider, capKey, rawDialect); ok && resolved != "" {
			defaults[capKey] = resolved
		}
	}
}

func catalogConnectorModelCapabilities(
	modelCatalog *aicatalog.Resolver,
	subjectUserID string,
	provider string,
	modelID string,
	baseCapabilities []string,
) []string {
	capabilities := append([]string(nil), baseCapabilities...)
	seen := make(map[string]struct{}, len(capabilities)+2)
	for _, capability := range capabilities {
		normalized := strings.TrimSpace(capability)
		if normalized != "" {
			seen[normalized] = struct{}{}
		}
	}
	appendIfSupported := func(scenarioType runtimev1.ScenarioType, capability string) {
		if _, ok := seen[capability]; ok || modelCatalog == nil {
			return
		}
		supported, err := modelCatalog.SupportsScenario(provider, modelID, scenarioType)
		if err != nil || !supported {
			return
		}
		seen[capability] = struct{}{}
		capabilities = append(capabilities, capability)
	}
	appendIfSupported(runtimev1.ScenarioType_SCENARIO_TYPE_VOICE_CREATE, aicapabilities.VoiceCreate)
	return capabilities
}
