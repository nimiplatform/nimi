package catalog

import (
	"sort"
	"strings"

	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
)

func (r *Resolver) initGlobalState() error {
	state, err := buildCatalogState(r.builtInProviders)
	if err != nil {
		return err
	}
	r.globalState = state
	return nil
}

func buildCatalogState(builtIn map[string]ProviderDocument) (*catalogState, error) {
	merged, err := buildEffectiveProviderDocuments(builtIn)
	if err != nil {
		return nil, err
	}
	snapshot, err := buildSnapshotFromProviderDocuments(merged)
	if err != nil {
		return nil, err
	}
	indexed, err := buildIndexedSnapshot(snapshot)
	if err != nil {
		return nil, err
	}

	providers := make(map[string]providerState, len(merged))
	for provider, item := range merged {
		record := CatalogProviderRecord{
			Provider:         provider,
			Version:          item.document.SchemaVersion,
			CatalogVersion:   strings.TrimSpace(item.document.CatalogVersion),
			DefaultTextModel: strings.TrimSpace(item.document.DefaultTextModel),
			Source:           item.source,
			ModelCount:       len(item.document.Models),
			VoiceCount:       len(item.document.Voices),
			Capabilities:     collectProviderCapabilities(item.document),
			Runtime:          cloneCloudProviderRuntimeMetadata(item.document.Runtime),
			YAML:             item.effectiveYAML,
		}
		providers[provider] = providerState{
			record:       record,
			document:     item.document,
			modelSources: item.modelSources,
		}
	}

	return &catalogState{
		snapshot:  indexed,
		providers: providers,
		source:    SourceBuiltinSnapshot,
	}, nil
}

func buildIndexedSnapshot(snapshot Snapshot) (*indexedSnapshot, error) {
	if err := validateSnapshot(snapshot); err != nil {
		return nil, err
	}
	indexed := &indexedSnapshot{
		catalogVersion:   strings.TrimSpace(snapshot.CatalogVersion),
		models:           make(map[string]map[string]ModelEntry),
		voicesBySet:      make(map[string][]VoiceEntry),
		workflowModels:   make(map[string]map[string]VoiceWorkflowModel),
		workflowBindings: make(map[string]map[string]ModelWorkflowBinding),
		workflowPolicies: make(map[string][]VoiceHandlePolicy),
	}
	if indexed.catalogVersion == "" {
		indexed.catalogVersion = "unknown"
	}

	for _, model := range snapshot.Models {
		provider := normalizeProvider(model.Provider)
		if provider == "" {
			continue
		}
		if indexed.models[provider] == nil {
			indexed.models[provider] = make(map[string]ModelEntry)
		}
		key := normalizeLookupModelID(model.ModelID, provider)
		indexed.models[provider][key] = model
	}

	for _, voice := range snapshot.Voices {
		provider := normalizeProvider(voice.Provider)
		voiceSetID := normalizeID(voice.VoiceSetID)
		if provider == "" || voiceSetID == "" {
			continue
		}
		setKey := provider + ":" + voiceSetID
		indexed.voicesBySet[setKey] = append(indexed.voicesBySet[setKey], voice)
	}

	for _, workflowModel := range snapshot.VoiceWorkflowModels {
		provider := normalizeProvider(workflowModel.Provider)
		if provider == "" {
			continue
		}
		if indexed.workflowModels[provider] == nil {
			indexed.workflowModels[provider] = make(map[string]VoiceWorkflowModel)
		}
		indexed.workflowModels[provider][normalizeID(workflowModel.WorkflowModelID)] = workflowModel
	}

	for _, binding := range snapshot.ModelWorkflowBindings {
		provider := normalizeProvider(binding.Provider)
		modelID := normalizeLookupModelID(binding.ModelID, provider)
		if provider == "" || modelID == "" || indexed.models[provider][modelID].ModelID == "" {
			continue
		}
		if indexed.workflowBindings[provider] == nil {
			indexed.workflowBindings[provider] = make(map[string]ModelWorkflowBinding)
		}
		indexed.workflowBindings[provider][modelID] = binding
	}
	for _, policy := range snapshot.VoiceHandlePolicies {
		provider := normalizeProvider(policy.Provider)
		if provider == "" {
			continue
		}
		indexed.workflowPolicies[provider] = append(indexed.workflowPolicies[provider], policy)
	}
	return indexed, nil
}

func resolveModelEntry(snapshot *indexedSnapshot, provider string, normalizedModel string) (ModelEntry, bool) {
	providerModels := snapshot.models[provider]
	if len(providerModels) == 0 {
		return ModelEntry{}, false
	}
	modelEntry, ok := providerModels[normalizedModel]
	return modelEntry, ok
}

func resolveModelWorkflowBinding(snapshot *indexedSnapshot, provider string, normalizedModel string) (ModelWorkflowBinding, bool) {
	providerBindings := snapshot.workflowBindings[provider]
	if len(providerBindings) == 0 {
		return ModelWorkflowBinding{}, false
	}
	binding, ok := providerBindings[normalizedModel]
	return binding, ok
}

func resolveWorkflowModel(snapshot *indexedSnapshot, provider string, workflowModelID string) (VoiceWorkflowModel, bool) {
	providerModels := snapshot.workflowModels[provider]
	if len(providerModels) == 0 {
		return VoiceWorkflowModel{}, false
	}
	normalizedWorkflowModelID := normalizeID(workflowModelID)
	workflowModel, ok := providerModels[normalizedWorkflowModelID]
	return workflowModel, ok
}

func bindingSupportsWorkflowType(binding ModelWorkflowBinding, workflowType string) bool {
	normalizedWorkflowType := normalizeWorkflowType(workflowType)
	if normalizedWorkflowType == "" {
		return false
	}
	for _, item := range binding.WorkflowTypes {
		if normalizeWorkflowType(item) == normalizedWorkflowType {
			return true
		}
	}
	return false
}

func resolveVoiceHandlePolicy(snapshot *indexedSnapshot, provider string, workflowType string) (VoiceHandlePolicy, bool) {
	policies := snapshot.workflowPolicies[provider]
	if len(policies) == 0 {
		return VoiceHandlePolicy{}, false
	}
	normalizedWorkflowType := normalizeWorkflowType(workflowType)
	if normalizedWorkflowType == "" {
		return VoiceHandlePolicy{}, false
	}
	for _, policy := range policies {
		for _, item := range policy.AppliesToWorkflowTypes {
			if normalizeWorkflowType(item) == normalizedWorkflowType {
				return policy, true
			}
		}
	}
	return VoiceHandlePolicy{}, false
}

func normalizeLookupModelID(raw string, _ string) string {
	return strings.TrimSpace(raw)
}

func normalizeStringSlice(values []string) []string {
	if len(values) == 0 {
		return nil
	}
	seen := make(map[string]struct{}, len(values))
	out := make([]string, 0, len(values))
	for _, value := range values {
		trimmed := strings.TrimSpace(value)
		if trimmed == "" {
			continue
		}
		key := strings.ToLower(trimmed)
		if _, exists := seen[key]; exists {
			continue
		}
		seen[key] = struct{}{}
		out = append(out, trimmed)
	}
	return out
}

func voiceMatchesModel(entry VoiceEntry, modelID string) bool {
	target := normalizeLookupModelID(modelID, "")
	if target == "" {
		return true
	}
	if len(entry.ModelIDs) == 0 {
		return true
	}
	for _, model := range entry.ModelIDs {
		if normalizeLookupModelID(model, "") == target {
			return true
		}
	}
	return false
}

func collectProviderCapabilities(doc ProviderDocument) []string {
	seen := map[string]struct{}{}
	if doc.Runtime != nil {
		for capability := range doc.Runtime.Dialects {
			normalized, err := aicapabilities.NormalizeCatalogCapability(capability)
			if err != nil {
				continue
			}
			seen[normalized] = struct{}{}
		}
	}
	for _, model := range doc.Models {
		for _, capability := range model.Capabilities {
			normalized, err := aicapabilities.NormalizeCatalogCapability(capability)
			if err != nil {
				continue
			}
			seen[normalized] = struct{}{}
		}
	}
	out := make([]string, 0, len(seen))
	for capability := range seen {
		out = append(out, capability)
	}
	sort.Strings(out)
	return out
}

func (r *Resolver) getModelDetailFromState(state *catalogState, provider string, modelID string) (CatalogModelDetailRecord, CatalogProviderRecord, CatalogSource, error) {
	if state == nil || state.snapshot == nil {
		return CatalogModelDetailRecord{}, CatalogProviderRecord{}, SourceBuiltinSnapshot, ErrModelNotFound
	}
	providerState, ok := state.providers[provider]
	if !ok {
		return CatalogModelDetailRecord{}, CatalogProviderRecord{}, state.source, ErrProviderUnsupported
	}
	model, ok := resolveModelEntry(state.snapshot, provider, normalizeLookupModelID(modelID, provider))
	if !ok {
		return CatalogModelDetailRecord{}, providerState.record, state.source, ErrModelNotFound
	}
	modelKey := normalizeID(model.ModelID)
	source := providerState.modelSources[modelKey]
	if source == "" {
		source = ModelSourceBuiltin
	}
	detail := CatalogModelDetailRecord{
		Model:  model,
		Source: source,
	}
	if strings.TrimSpace(model.VoiceSetID) != "" {
		detail.Voices = append([]VoiceEntry(nil), state.snapshot.voicesBySet[provider+":"+normalizeID(model.VoiceSetID)]...)
	}
	if binding, ok := resolveModelWorkflowBinding(state.snapshot, provider, normalizeLookupModelID(modelID, provider)); ok {
		copyBinding := binding
		detail.ModelWorkflowBinding = &copyBinding
		for _, workflowRef := range binding.WorkflowModelRefs {
			if workflow, workflowOK := resolveWorkflowModel(state.snapshot, provider, workflowRef); workflowOK {
				detail.VoiceWorkflowModels = append(detail.VoiceWorkflowModels, workflow)
			}
		}
		addedPolicies := map[string]struct{}{}
		for _, workflowType := range binding.WorkflowTypes {
			if policy, ok := resolveVoiceHandlePolicy(state.snapshot, provider, workflowType); ok {
				key := normalizeID(policy.PolicyID)
				if _, exists := addedPolicies[key]; exists {
					continue
				}
				addedPolicies[key] = struct{}{}
				detail.VoiceHandlePolicies = append(detail.VoiceHandlePolicies, policy)
			}
		}
	}
	return detail, providerState.record, state.source, nil
}
