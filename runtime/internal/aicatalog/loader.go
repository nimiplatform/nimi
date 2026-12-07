package catalog

import (
	"errors"
	"fmt"
	"io/fs"
	"path"
	"sort"
	"strings"
	"sync"

	runtimecatalog "github.com/nimiplatform/nimi/runtime/catalog"
	"github.com/nimiplatform/nimi/runtime/internal/providerregistry"
	"gopkg.in/yaml.v3"
)

const providerFileExt = ".yaml"

type mergedProviderDocument struct {
	document      ProviderDocument
	source        ProviderSource
	modelSources  map[string]ModelSource
	effectiveYAML string
}

var supportedProvidersOrdered = func() []string {
	ids := append([]string(nil), providerregistry.RemoteProviders...)
	sort.Strings(ids)
	return ids
}()

var supportedProviderSet = func() map[string]struct{} {
	set := make(map[string]struct{}, len(supportedProvidersOrdered))
	for _, provider := range supportedProvidersOrdered {
		set[provider] = struct{}{}
	}
	return set
}()

func SupportedProviders() []string {
	return append([]string(nil), supportedProvidersOrdered...)
}

func isSupportedProvider(provider string) bool {
	_, ok := supportedProviderSet[normalizeProvider(provider)]
	return ok
}

func loadBuiltInProviderDocuments() (map[string]ProviderDocument, error) {
	entries, err := fs.ReadDir(runtimecatalog.CloudProvidersFS, "cloud")
	if err != nil {
		return nil, fmt.Errorf("read built-in cloud providers directory: %w", err)
	}
	providers := make(map[string]ProviderDocument, len(entries))
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		name := strings.TrimSpace(entry.Name())
		if !strings.HasSuffix(strings.ToLower(name), providerFileExt) {
			continue
		}
		raw, readErr := fs.ReadFile(runtimecatalog.CloudProvidersFS, path.Join("cloud", name))
		if readErr != nil {
			return nil, fmt.Errorf("read built-in cloud provider file %q: %w", name, readErr)
		}
		doc, parseErr := parseProviderDocumentYAML(raw, name)
		if parseErr != nil {
			if errors.Is(parseErr, ErrProviderUnsupported) {
				continue
			}
			return nil, fmt.Errorf("parse built-in cloud provider file %q: %w", name, parseErr)
		}
		providers[doc.Provider] = doc
	}
	if len(providers) == 0 {
		return nil, errors.New("built-in cloud provider catalog is empty")
	}
	return providers, nil
}

func parseProviderDocumentYAML(raw []byte, _ string) (ProviderDocument, error) {
	var parsed ProviderDocument
	if err := yaml.Unmarshal(raw, &parsed); err != nil {
		return ProviderDocument{}, err
	}
	doc, err := normalizeProviderDocument(parsed)
	if err != nil {
		return ProviderDocument{}, err
	}
	doc.RawYAML = normalizeYAMLString(string(raw))
	if doc.RawYAML == "" {
		marshaled, marshalErr := yaml.Marshal(doc)
		if marshalErr != nil {
			return ProviderDocument{}, marshalErr
		}
		doc.RawYAML = normalizeYAMLString(string(marshaled))
	}
	return doc, nil
}

func normalizeProviderDocument(parsed ProviderDocument) (ProviderDocument, error) {
	provider := normalizeProvider(parsed.Provider)
	if provider == "" {
		return ProviderDocument{}, errors.New("provider is required")
	}
	if provider == localProviderID || !isSupportedProvider(provider) {
		return ProviderDocument{}, fmt.Errorf("%w: %s", ErrProviderUnsupported, provider)
	}

	doc := ProviderDocument{
		SchemaVersion:         parsed.SchemaVersion,
		Provider:              provider,
		CatalogVersion:        strings.TrimSpace(parsed.CatalogVersion),
		Runtime:               normalizeCloudProviderRuntimeMetadata(parsed.Runtime),
		DefaultTextModel:      strings.TrimSpace(parsed.DefaultTextModel),
		Models:                append([]ModelEntry(nil), parsed.Models...),
		Voices:                append([]VoiceEntry(nil), parsed.Voices...),
		VoiceWorkflowModels:   append([]VoiceWorkflowModel(nil), parsed.VoiceWorkflowModels...),
		ModelWorkflowBindings: append([]ModelWorkflowBinding(nil), parsed.ModelWorkflowBindings...),
		VoiceHandlePolicies:   append([]VoiceHandlePolicy(nil), parsed.VoiceHandlePolicies...),
	}
	if doc.SchemaVersion <= 0 {
		doc.SchemaVersion = 4
	}
	if doc.SchemaVersion != 4 {
		return ProviderDocument{}, fmt.Errorf("provider %q has unsupported schema_version %d", provider, doc.SchemaVersion)
	}
	if doc.CatalogVersion == "" {
		doc.CatalogVersion = "unknown"
	}

	for i := range doc.Models {
		entryProvider := normalizeProvider(doc.Models[i].Provider)
		if entryProvider != "" && entryProvider != provider {
			return ProviderDocument{}, fmt.Errorf("model %q provider mismatch: expected %q", doc.Models[i].ModelID, provider)
		}
		doc.Models[i].Provider = provider
		if normalizeID(doc.Models[i].ModelID) == "" {
			return ProviderDocument{}, errors.New("model entry missing model_id")
		}
	}

	for i := range doc.Voices {
		entryProvider := normalizeProvider(doc.Voices[i].Provider)
		if entryProvider != "" && entryProvider != provider {
			return ProviderDocument{}, fmt.Errorf("voice %q provider mismatch: expected %q", doc.Voices[i].VoiceID, provider)
		}
		doc.Voices[i].Provider = provider
		if normalizeID(doc.Voices[i].VoiceSetID) == "" || strings.TrimSpace(doc.Voices[i].VoiceID) == "" {
			return ProviderDocument{}, errors.New("voice entry missing voice_set_id/voice_id")
		}
	}

	for i := range doc.VoiceWorkflowModels {
		doc.VoiceWorkflowModels[i].Provider = provider
		doc.VoiceWorkflowModels[i].WorkflowFamily = strings.TrimSpace(doc.VoiceWorkflowModels[i].WorkflowFamily)
		if normalizeID(doc.VoiceWorkflowModels[i].WorkflowModelID) == "" || doc.VoiceWorkflowModels[i].WorkflowFamily == "" {
			return ProviderDocument{}, errors.New("voice workflow model missing workflow_model_id/workflow_family")
		}
	}
	for i := range doc.ModelWorkflowBindings {
		doc.ModelWorkflowBindings[i].Provider = provider
		if normalizeID(doc.ModelWorkflowBindings[i].ModelID) == "" {
			return ProviderDocument{}, errors.New("model workflow binding missing model_id")
		}
	}
	for _, policy := range doc.VoiceHandlePolicies {
		if normalizeID(policy.PolicyID) == "" {
			return ProviderDocument{}, errors.New("voice handle policy missing policy_id")
		}
	}
	for i := range doc.VoiceHandlePolicies {
		doc.VoiceHandlePolicies[i].Provider = provider
	}

	snapshot := Snapshot{
		CatalogVersion:        doc.CatalogVersion,
		Models:                append([]ModelEntry(nil), doc.Models...),
		Voices:                append([]VoiceEntry(nil), doc.Voices...),
		VoiceWorkflowModels:   append([]VoiceWorkflowModel(nil), doc.VoiceWorkflowModels...),
		ModelWorkflowBindings: append([]ModelWorkflowBinding(nil), doc.ModelWorkflowBindings...),
		VoiceHandlePolicies:   append([]VoiceHandlePolicy(nil), doc.VoiceHandlePolicies...),
	}
	if err := validateSnapshot(snapshot); err != nil {
		return ProviderDocument{}, err
	}

	return doc, nil
}

func buildEffectiveProviderDocuments(base map[string]ProviderDocument) (map[string]mergedProviderDocument, error) {
	merged := make(map[string]mergedProviderDocument, len(base))
	for provider, baseDoc := range base {
		result, err := finalizeBuiltInProviderDocument(baseDoc)
		if err != nil {
			return nil, err
		}
		merged[provider] = result
	}
	return merged, nil
}

func finalizeBuiltInProviderDocument(base ProviderDocument) (mergedProviderDocument, error) {
	modelsByID := make(map[string]ModelEntry, len(base.Models))
	modelSources := make(map[string]ModelSource, len(base.Models))
	for _, model := range base.Models {
		key := normalizeID(model.ModelID)
		modelsByID[key] = model
		modelSources[key] = ModelSourceBuiltin
	}

	voicesByID := make(map[string]VoiceEntry, len(base.Voices))
	for _, voice := range base.Voices {
		voicesByID[voiceEntryKey(voice)] = voice
	}

	workflowModelsByID := make(map[string]VoiceWorkflowModel, len(base.VoiceWorkflowModels))
	for _, workflow := range base.VoiceWorkflowModels {
		workflowModelsByID[normalizeID(workflow.WorkflowModelID)] = workflow
	}
	handlePoliciesByID := make(map[string]VoiceHandlePolicy, len(base.VoiceHandlePolicies))
	for _, policy := range base.VoiceHandlePolicies {
		handlePoliciesByID[normalizeID(policy.PolicyID)] = policy
	}

	bindingsByModelID := make(map[string]ModelWorkflowBinding, len(base.ModelWorkflowBindings))
	for _, binding := range base.ModelWorkflowBindings {
		bindingsByModelID[normalizeID(binding.ModelID)] = binding
	}

	mergedDoc := cloneProviderDocument(base)
	mergedDoc.Models = mapValuesSorted(modelsByID, func(left, right ModelEntry) bool {
		leftID := strings.ToLower(strings.TrimSpace(left.ModelID))
		rightID := strings.ToLower(strings.TrimSpace(right.ModelID))
		if leftID == rightID {
			return strings.TrimSpace(left.UpdatedAt) > strings.TrimSpace(right.UpdatedAt)
		}
		return leftID < rightID
	})

	referencedVoiceSets := make(map[string]struct{}, len(mergedDoc.Models))
	for _, model := range mergedDoc.Models {
		if !modelRequiresVoice(model) {
			continue
		}
		setKey := normalizeProvider(model.Provider) + ":" + normalizeID(model.VoiceSetID)
		if setKey == ":" {
			continue
		}
		referencedVoiceSets[setKey] = struct{}{}
	}

	voiceItems := make([]VoiceEntry, 0, len(voicesByID))
	for _, voice := range voicesByID {
		if _, ok := referencedVoiceSets[normalizeProvider(voice.Provider)+":"+normalizeID(voice.VoiceSetID)]; !ok {
			continue
		}
		voiceItems = append(voiceItems, voice)
	}
	sort.Slice(voiceItems, func(i, j int) bool {
		return voiceEntryKey(voiceItems[i]) < voiceEntryKey(voiceItems[j])
	})
	mergedDoc.Voices = voiceItems

	mergedDoc.VoiceWorkflowModels = mapValuesSorted(workflowModelsByID, func(left, right VoiceWorkflowModel) bool {
		return normalizeID(left.WorkflowModelID) < normalizeID(right.WorkflowModelID)
	})
	mergedDoc.ModelWorkflowBindings = mapValuesSorted(bindingsByModelID, func(left, right ModelWorkflowBinding) bool {
		return normalizeID(left.ModelID) < normalizeID(right.ModelID)
	})
	mergedDoc.VoiceHandlePolicies = mapValuesSorted(handlePoliciesByID, func(left, right VoiceHandlePolicy) bool {
		return normalizeID(left.PolicyID) < normalizeID(right.PolicyID)
	})

	snapshot := Snapshot{
		CatalogVersion:        mergedDoc.CatalogVersion,
		Models:                append([]ModelEntry(nil), mergedDoc.Models...),
		Voices:                append([]VoiceEntry(nil), mergedDoc.Voices...),
		VoiceWorkflowModels:   append([]VoiceWorkflowModel(nil), mergedDoc.VoiceWorkflowModels...),
		ModelWorkflowBindings: append([]ModelWorkflowBinding(nil), mergedDoc.ModelWorkflowBindings...),
		VoiceHandlePolicies:   append([]VoiceHandlePolicy(nil), mergedDoc.VoiceHandlePolicies...),
	}
	if err := validateSnapshot(snapshot); err != nil {
		return mergedProviderDocument{}, err
	}

	effectiveYAML, err := marshalProviderDocumentYAML(mergedDoc)
	if err != nil {
		return mergedProviderDocument{}, err
	}

	return mergedProviderDocument{
		document:      mergedDoc,
		source:        ProviderSourceBuiltin,
		modelSources:  modelSources,
		effectiveYAML: effectiveYAML,
	}, nil
}

func buildSnapshotFromProviderDocuments(providerDocs map[string]mergedProviderDocument) (Snapshot, error) {
	if len(providerDocs) == 0 {
		return Snapshot{}, errors.New("provider catalog is empty")
	}
	providers := make([]string, 0, len(providerDocs))
	for provider := range providerDocs {
		providers = append(providers, provider)
	}
	sort.Strings(providers)

	models := make([]ModelEntry, 0, 32)
	voices := make([]VoiceEntry, 0, 64)
	voiceWorkflowModels := make([]VoiceWorkflowModel, 0, 8)
	modelWorkflowBindings := make([]ModelWorkflowBinding, 0, 8)
	voiceHandlePolicies := make([]VoiceHandlePolicy, 0, 8)
	versionTokens := make([]string, 0, len(providers))
	for _, provider := range providers {
		doc := providerDocs[provider].document
		models = append(models, doc.Models...)
		voices = append(voices, doc.Voices...)
		voiceWorkflowModels = append(voiceWorkflowModels, doc.VoiceWorkflowModels...)
		modelWorkflowBindings = append(modelWorkflowBindings, doc.ModelWorkflowBindings...)
		voiceHandlePolicies = append(voiceHandlePolicies, doc.VoiceHandlePolicies...)
		versionTokens = append(versionTokens, provider+":"+firstNonEmpty(doc.CatalogVersion, "unknown"))
	}

	catalogVersion := strings.Join(versionTokens, ";")
	if len(providers) == 1 {
		catalogVersion = strings.TrimSpace(providerDocs[providers[0]].document.CatalogVersion)
	}
	if strings.TrimSpace(catalogVersion) == "" {
		catalogVersion = "unknown"
	}

	snapshot := Snapshot{
		CatalogVersion:        catalogVersion,
		Models:                models,
		Voices:                voices,
		VoiceWorkflowModels:   voiceWorkflowModels,
		ModelWorkflowBindings: modelWorkflowBindings,
		VoiceHandlePolicies:   voiceHandlePolicies,
	}
	if err := validateSnapshot(snapshot); err != nil {
		return Snapshot{}, err
	}
	return snapshot, nil
}

func marshalProviderDocumentYAML(doc ProviderDocument) (string, error) {
	if strings.TrimSpace(doc.RawYAML) != "" {
		return normalizeYAMLString(doc.RawYAML), nil
	}
	raw, err := yaml.Marshal(doc)
	if err != nil {
		return "", err
	}
	return normalizeYAMLString(string(raw)), nil
}

func normalizeYAMLString(value string) string {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return ""
	}
	return trimmed + "\n"
}

func cloneProviderDocument(doc ProviderDocument) ProviderDocument {
	return ProviderDocument{
		SchemaVersion:         doc.SchemaVersion,
		Provider:              doc.Provider,
		CatalogVersion:        doc.CatalogVersion,
		Runtime:               cloneCloudProviderRuntimeMetadata(doc.Runtime),
		DefaultTextModel:      doc.DefaultTextModel,
		Models:                append([]ModelEntry(nil), doc.Models...),
		Voices:                append([]VoiceEntry(nil), doc.Voices...),
		VoiceWorkflowModels:   append([]VoiceWorkflowModel(nil), doc.VoiceWorkflowModels...),
		ModelWorkflowBindings: append([]ModelWorkflowBinding(nil), doc.ModelWorkflowBindings...),
		VoiceHandlePolicies:   append([]VoiceHandlePolicy(nil), doc.VoiceHandlePolicies...),
		RawYAML:               doc.RawYAML,
	}
}

func normalizeCloudProviderRuntimeMetadata(in *CloudProviderRuntimeMetadata) *CloudProviderRuntimeMetadata {
	if in == nil {
		return nil
	}
	out := &CloudProviderRuntimeMetadata{
		RuntimePlane:              strings.ToLower(strings.TrimSpace(in.RuntimePlane)),
		ManagedConnectorSupported: in.ManagedConnectorSupported,
		InlineSupported:           in.InlineSupported,
		DefaultEndpoint:           strings.TrimSpace(in.DefaultEndpoint),
		RequiresExplicitEndpoint:  in.RequiresExplicitEndpoint,
	}
	if in.Auth != nil {
		out.Auth = &CloudProviderAuthMetadata{
			APIKeySupported: in.Auth.APIKeySupported,
			OAuthProfiles:   normalizeStringSlice(in.Auth.OAuthProfiles),
		}
	}
	if in.ConnectorFeatures != nil {
		cf := *in.ConnectorFeatures
		out.ConnectorFeatures = &cf
	}
	if in.Discovery != nil {
		out.Discovery = &CloudProviderDiscoveryMetadata{
			Transport:       strings.TrimSpace(in.Discovery.Transport),
			Path:            strings.TrimSpace(in.Discovery.Path),
			CacheTTLSeconds: in.Discovery.CacheTTLSeconds,
		}
	}
	if len(in.Dialects) > 0 {
		out.Dialects = make(map[string]CloudProviderDialectSpec, len(in.Dialects))
		for rawCap, spec := range in.Dialects {
			capKey := strings.ToLower(strings.TrimSpace(rawCap))
			if capKey == "" {
				continue
			}
			out.Dialects[capKey] = CloudProviderDialectSpec{
				Default:    strings.TrimSpace(spec.Default),
				Selectable: normalizeStringSlice(spec.Selectable),
			}
		}
	}
	return out
}

func cloneCloudProviderRuntimeMetadata(in *CloudProviderRuntimeMetadata) *CloudProviderRuntimeMetadata {
	return normalizeCloudProviderRuntimeMetadata(in)
}

var (
	builtInCloudRuntimeOnce sync.Once
	builtInCloudRuntimeMap  map[string]CloudProviderRuntimeMetadata
	builtInCloudRuntimeErr  error
)

// BuiltInCloudProviderRuntimeMetadata returns a copy of the parsed runtime
// metadata blocks from all embedded runtime/catalog/cloud/*.yaml snapshots.
func BuiltInCloudProviderRuntimeMetadata() (map[string]CloudProviderRuntimeMetadata, error) {
	builtInCloudRuntimeOnce.Do(func() {
		docs, err := loadBuiltInProviderDocuments()
		if err != nil {
			builtInCloudRuntimeErr = err
			return
		}
		out := make(map[string]CloudProviderRuntimeMetadata, len(docs))
		for provider, doc := range docs {
			if doc.Runtime == nil {
				continue
			}
			out[provider] = *cloneCloudProviderRuntimeMetadata(doc.Runtime)
		}
		builtInCloudRuntimeMap = out
	})
	if builtInCloudRuntimeErr != nil {
		return nil, builtInCloudRuntimeErr
	}
	cloned := make(map[string]CloudProviderRuntimeMetadata, len(builtInCloudRuntimeMap))
	for provider, meta := range builtInCloudRuntimeMap {
		cloned[provider] = *cloneCloudProviderRuntimeMetadata(&meta)
	}
	return cloned, nil
}

// LookupBuiltInCloudProviderRuntime looks up the embedded Cloud runtime
// metadata block for a single canonical provider ID.
func LookupBuiltInCloudProviderRuntime(provider string) (CloudProviderRuntimeMetadata, bool) {
	all, err := BuiltInCloudProviderRuntimeMetadata()
	if err != nil {
		return CloudProviderRuntimeMetadata{}, false
	}
	meta, ok := all[normalizeProvider(provider)]
	if !ok {
		return CloudProviderRuntimeMetadata{}, false
	}
	return meta, true
}

func voiceEntryKey(entry VoiceEntry) string {
	return normalizeProvider(entry.Provider) + ":" + normalizeID(entry.VoiceSetID) + ":" + strings.ToLower(strings.TrimSpace(entry.VoiceID))
}

func mapValuesSorted[T any](items map[string]T, less func(left, right T) bool) []T {
	out := make([]T, 0, len(items))
	for _, item := range items {
		out = append(out, item)
	}
	sort.Slice(out, func(i, j int) bool {
		return less(out[i], out[j])
	})
	return out
}
