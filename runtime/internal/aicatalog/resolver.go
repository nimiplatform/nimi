package catalog

import (
	"log/slog"
	"sort"
	"strings"

	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
)

type indexedSnapshot struct {
	catalogVersion   string
	models           map[string]map[string]ModelEntry
	voicesBySet      map[string][]VoiceEntry
	workflowModels   map[string]map[string]VoiceWorkflowModel
	workflowBindings map[string]map[string]ModelWorkflowBinding
	workflowPolicies map[string][]VoiceHandlePolicy
}

type providerState struct {
	record       CatalogProviderRecord
	document     ProviderDocument
	modelSources map[string]ModelSource
}

type catalogState struct {
	snapshot  *indexedSnapshot
	providers map[string]providerState
	source    CatalogSource
}

// @nimi-authority: definition.nimi.runtime.model-catalog.catalog-plane
// @nimi-authority: rule.nimi.runtime.model-catalog.r006
type Resolver struct {
	logger *slog.Logger

	builtInProviders map[string]ProviderDocument
	globalState      *catalogState
}

func NewResolver(cfg ResolverConfig) (*Resolver, error) {
	logger := cfg.Logger
	if logger == nil {
		logger = slog.Default()
	}

	builtInProviders, err := loadBuiltInProviderDocuments()
	if err != nil {
		return nil, err
	}

	resolver := &Resolver{
		logger:           logger,
		builtInProviders: builtInProviders,
	}

	if err := resolver.initGlobalState(); err != nil {
		return nil, err
	}

	return resolver, nil
}

func (r *Resolver) ResolveVoices(providerType string, modelID string) (ResolveVoicesResult, error) {
	provider := normalizeProvider(providerType)
	normalizedModel := normalizeLookupModelID(modelID, provider)
	if provider == "" || normalizedModel == "" {
		return ResolveVoicesResult{}, ErrModelNotFound
	}

	state := r.globalState
	if state == nil || state.snapshot == nil {
		return ResolveVoicesResult{}, ErrModelNotFound
	}

	modelEntry, ok := resolveModelEntry(state.snapshot, provider, normalizedModel)
	if !ok {
		return ResolveVoicesResult{}, ErrModelNotFound
	}

	voiceSetKey := provider + ":" + normalizeID(modelEntry.VoiceSetID)
	voiceEntries := state.snapshot.voicesBySet[voiceSetKey]
	if len(voiceEntries) == 0 {
		return ResolveVoicesResult{}, ErrVoiceSetEmpty
	}

	voices := make([]VoiceDescriptor, 0, len(voiceEntries))
	for _, entry := range voiceEntries {
		if !voiceMatchesModel(entry, modelEntry.ModelID) {
			continue
		}
		supportedLangs := normalizeStringSlice(entry.Langs)
		lang := ""
		if len(supportedLangs) > 0 {
			lang = supportedLangs[0]
		}
		voices = append(voices, VoiceDescriptor{
			VoiceID:        strings.TrimSpace(entry.VoiceID),
			Name:           strings.TrimSpace(entry.Name),
			Lang:           lang,
			SupportedLangs: supportedLangs,
		})
	}
	if len(voices) == 0 {
		return ResolveVoicesResult{}, ErrVoiceSetEmpty
	}

	return ResolveVoicesResult{
		Provider:       provider,
		ModelID:        strings.TrimSpace(modelEntry.ModelID),
		CatalogVersion: state.snapshot.catalogVersion,
		Source:         state.source,
		Voices:         voices,
	}, nil
}

func (r *Resolver) ResolveModelEntry(providerType string, modelID string) (ModelEntry, error) {
	provider := normalizeProvider(providerType)
	normalizedModel := normalizeLookupModelID(modelID, provider)
	if provider == "" || normalizedModel == "" {
		return ModelEntry{}, ErrModelNotFound
	}

	state := r.globalState
	if state == nil || state.snapshot == nil {
		return ModelEntry{}, ErrModelNotFound
	}
	modelEntry, ok := resolveModelEntry(state.snapshot, provider, normalizedModel)
	if !ok {
		return ModelEntry{}, ErrModelNotFound
	}
	return modelEntry, nil
}

// ResolveTextContextMetadata resolves the context-capacity facts for the exact
// provider/model catalog row selected for a Runtime Agent turn. A missing
// capacity or catalog identity fails closed; callers must not replace it with
// an app or Runtime constant.
func (r *Resolver) ResolveTextContextMetadata(providerType string, modelID string) (TextContextMetadata, error) {
	return r.resolveContextMetadata(providerType, modelID, aicapabilities.TextGenerate)
}

func (r *Resolver) ResolveRealtimeContextMetadata(providerType string, modelID string) (TextContextMetadata, error) {
	return r.resolveContextMetadata(providerType, modelID, aicapabilities.RealtimeInteract)
}

func (r *Resolver) resolveContextMetadata(providerType string, modelID, requiredCapability string) (TextContextMetadata, error) {
	provider := normalizeProvider(providerType)
	normalizedModel := normalizeLookupModelID(modelID, provider)
	if provider == "" || normalizedModel == "" {
		return TextContextMetadata{}, ErrModelNotFound
	}

	detail, providerRecord, _, err := r.GetModelDetail(provider, normalizedModel)
	if err != nil {
		return TextContextMetadata{}, err
	}
	textCapable := false
	for _, capability := range detail.Model.Capabilities {
		normalized, normalizeErr := aicapabilities.NormalizeCatalogCapability(capability)
		if normalizeErr == nil && normalized == requiredCapability {
			textCapable = true
			break
		}
	}
	if !textCapable {
		return TextContextMetadata{}, ErrModelContextWindowUnavailable
	}
	contextWindow := detail.Model.ContextWindowTokens
	catalogVersion := strings.TrimSpace(providerRecord.CatalogVersion)
	modelRevision := strings.TrimSpace(detail.Model.UpdatedAt)
	if contextWindow == 0 || catalogVersion == "" || modelRevision == "" {
		return TextContextMetadata{}, ErrModelContextWindowUnavailable
	}
	return TextContextMetadata{
		Provider:            provider,
		ModelID:             strings.TrimSpace(detail.Model.ModelID),
		ModelRevision:       modelRevision,
		CatalogVersion:      catalogVersion,
		ContextWindowTokens: contextWindow,
	}, nil
}

func (r *Resolver) ListModelsForProvider(providerType string) ([]ModelEntry, CatalogSource, error) {
	models, source, err := r.ListCatalogModelsForProvider(providerType)
	if err != nil {
		return nil, source, err
	}
	out := make([]ModelEntry, 0, len(models))
	for _, model := range models {
		out = append(out, model.Model)
	}
	return out, source, nil
}

func (r *Resolver) ListCatalogModelsForProvider(providerType string) ([]CatalogModelRecord, CatalogSource, error) {
	provider := normalizeProvider(providerType)
	if provider == "" {
		return nil, SourceBuiltinSnapshot, ErrProviderUnsupported
	}

	state := r.globalState
	if state == nil {
		return nil, SourceBuiltinSnapshot, ErrProviderUnsupported
	}

	providerState, ok := state.providers[provider]
	if !ok {
		return nil, state.source, ErrProviderUnsupported
	}

	models := make([]CatalogModelRecord, 0, len(providerState.document.Models))
	for _, model := range providerState.document.Models {
		key := normalizeID(model.ModelID)
		source := providerState.modelSources[key]
		if source == "" {
			source = ModelSourceBuiltin
		}
		models = append(models, CatalogModelRecord{
			Model:  model,
			Source: source,
		})
	}
	sort.Slice(models, func(i, j int) bool {
		leftID := strings.ToLower(strings.TrimSpace(models[i].Model.ModelID))
		rightID := strings.ToLower(strings.TrimSpace(models[j].Model.ModelID))
		if leftID == rightID {
			return strings.TrimSpace(models[i].Model.UpdatedAt) > strings.TrimSpace(models[j].Model.UpdatedAt)
		}
		return leftID < rightID
	})
	return models, state.source, nil
}

func (r *Resolver) GetModelDetail(providerType string, modelID string) (CatalogModelDetailRecord, CatalogProviderRecord, CatalogSource, error) {
	provider := normalizeProvider(providerType)
	normalizedModel := normalizeLookupModelID(modelID, provider)
	if provider == "" || normalizedModel == "" {
		return CatalogModelDetailRecord{}, CatalogProviderRecord{}, SourceBuiltinSnapshot, ErrModelNotFound
	}
	return r.getModelDetailFromState(r.globalState, provider, modelID)
}

func (r *Resolver) ResolveVoiceWorkflow(providerType string, modelID string, workflowType string) (ResolveVoiceWorkflowResult, error) {
	provider := normalizeProvider(providerType)
	normalizedModel := normalizeLookupModelID(modelID, provider)
	if provider == "" || normalizedModel == "" {
		return ResolveVoiceWorkflowResult{}, ErrModelNotFound
	}
	normalizedWorkflowType := normalizeWorkflowType(workflowType)
	if normalizedWorkflowType == "" {
		return ResolveVoiceWorkflowResult{}, ErrVoiceWorkflowUnsupported
	}

	state := r.globalState
	if state == nil || state.snapshot == nil {
		return ResolveVoiceWorkflowResult{}, ErrModelNotFound
	}

	modelEntry, ok := resolveModelEntry(state.snapshot, provider, normalizedModel)
	if !ok {
		return ResolveVoiceWorkflowResult{}, ErrModelNotFound
	}
	binding, ok := resolveModelWorkflowBinding(state.snapshot, provider, normalizedModel)
	if !ok {
		return ResolveVoiceWorkflowResult{}, ErrVoiceWorkflowUnsupported
	}
	if !bindingSupportsWorkflowType(binding, normalizedWorkflowType) {
		return ResolveVoiceWorkflowResult{}, ErrVoiceWorkflowUnsupported
	}
	for _, workflowModelRef := range binding.WorkflowModelRefs {
		workflowModel, workflowModelOK := resolveWorkflowModel(state.snapshot, provider, workflowModelRef)
		if !workflowModelOK {
			continue
		}
		if normalizeWorkflowType(workflowModel.WorkflowType) != normalizedWorkflowType {
			continue
		}
		policy, _ := resolveVoiceHandlePolicy(state.snapshot, provider, normalizedWorkflowType)
		return ResolveVoiceWorkflowResult{
			Provider:                       provider,
			ModelID:                        strings.TrimSpace(modelEntry.ModelID),
			APIModelID:                     strings.TrimSpace(modelEntry.ApiModelID),
			WorkflowType:                   normalizedWorkflowType,
			WorkflowModelID:                strings.TrimSpace(workflowModel.WorkflowModelID),
			WorkflowFamily:                 strings.TrimSpace(workflowModel.WorkflowFamily),
			InputContractRef:               strings.TrimSpace(workflowModel.InputContractRef),
			OutputPersistence:              strings.TrimSpace(workflowModel.OutputPersistence),
			HandlePolicyID:                 strings.TrimSpace(policy.PolicyID),
			HandlePolicyPersistence:        strings.TrimSpace(policy.Persistence),
			HandlePolicyScope:              strings.TrimSpace(policy.Scope),
			HandlePolicyDefaultTTL:         strings.TrimSpace(policy.DefaultTTL),
			HandlePolicyDeleteSemantics:    strings.TrimSpace(policy.DeleteSemantics),
			RuntimeReconciliationRequired:  policy.RuntimeReconciliationRequired,
			RequestOptions:                 workflowModel.RequestOptions,
			RequiresTargetSynthesisBinding: len(binding.WorkflowModelRefs) > 0,
			CatalogVersion:                 state.snapshot.catalogVersion,
			Source:                         state.source,
		}, nil
	}
	return ResolveVoiceWorkflowResult{}, ErrVoiceWorkflowUnsupported
}

func (r *Resolver) ListProviders() []CatalogProviderRecord {
	state := r.globalState
	if state == nil {
		return nil
	}
	providers := make([]string, 0, len(state.providers))
	for provider := range state.providers {
		providers = append(providers, provider)
	}
	sort.Strings(providers)
	records := make([]CatalogProviderRecord, 0, len(providers))
	for _, provider := range providers {
		records = append(records, state.providers[provider].record)
	}
	return records
}

// CloudProviderRuntime returns the parsed CloudProviderRuntimeMetadata for a
// canonical Cloud provider loaded by this Resolver.
func (r *Resolver) CloudProviderRuntime(providerType string) (CloudProviderRuntimeMetadata, bool) {
	provider := normalizeProvider(providerType)
	if provider == "" {
		return CloudProviderRuntimeMetadata{}, false
	}
	state := r.globalState
	if state == nil {
		return CloudProviderRuntimeMetadata{}, false
	}
	ps, ok := state.providers[provider]
	if !ok || ps.document.Runtime == nil {
		return CloudProviderRuntimeMetadata{}, false
	}
	return *cloneCloudProviderRuntimeMetadata(ps.document.Runtime), true
}
