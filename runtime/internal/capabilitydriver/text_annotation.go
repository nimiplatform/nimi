package capabilitydriver

import (
	"encoding/json"
	"fmt"
	"path/filepath"
	"strings"
	"unicode/utf8"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/structpb"
)

// @nimi-authority: rule.nimi.runtime.ai-provider.spacy-local-annotation
const (
	TextAnnotateContract    = "text.annotate"
	SpacyImplementationID   = "local.text.annotate.spacy"
	SpacyDriverID           = "nimi.runtime.driver.spacy"
	SpacyDriverDialect      = "spacy/text-annotate/v1"
	SpacyConsumerID         = "text.spacy.python"
	SpacyTrfDriverDialect   = "spacy/text-annotate/curated-trf/v1"
	SpacyTrfConsumerID      = "text.spacy-curated.python"
	SpacyTrfRecipeID        = "spacy-trf-en"
	SpacyTrfGermanRecipeID  = "spacy-trf-de"
	SpacyTrfChineseRecipeID = "spacy-trf-zh"
	SpacyProtocol           = "nimi-text-annotate/1"
	SpacyModelSlot          = "text.model"
	spacyTrfArtifactRole    = "curated_transformer"
)

type SpacyDriver struct{}

var (
	_ CapabilityProfileProjector = SpacyDriver{}
	_ RecipeCatalogDriver        = SpacyDriver{}
	_ CapabilityProfileProjector = SpacyTrfDriver{}
	_ RecipeCatalogDriver        = SpacyTrfDriver{}
)

type spacyLanguageSpec struct {
	code  string
	label string
}

var spacyMediumLanguages = []spacyLanguageSpec{
	{code: "en", label: "English"},
	{code: "de", label: "German"},
	{code: "es", label: "Spanish"},
	{code: "fr", label: "French"},
	{code: "it", label: "Italian"},
	{code: "ru", label: "Russian"},
	{code: "zh", label: "Chinese"},
	{code: "ja", label: "Japanese"},
}

func SpacyRecipeLanguage(recipeID string) string {
	for _, spec := range spacyMediumLanguages {
		if recipeID == "spacy-md-"+spec.code {
			return spec.code
		}
	}
	return ""
}

func (SpacyDriver) EffectiveRequestDefaults(string, *structpb.Struct) map[string]string { return nil }

func (SpacyDriver) ImplementationSupportedFeatures(recipeID string) ([]string, runtimev1.LocalCapabilityReason) {
	if SpacyRecipeLanguage(recipeID) == "" {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (SpacyDriver) DeclaredRecipes(capabilityContract string, identity Identity) []RecipeDescriptor {
	if capabilityContract != TextAnnotateContract {
		return nil
	}
	recipes := make([]RecipeDescriptor, 0, len(spacyMediumLanguages))
	for _, spec := range spacyMediumLanguages {
		recipes = append(recipes, RecipeDescriptor{
			RecipeID:           "spacy-md-" + spec.code,
			RecipeRevision:     "1",
			CapabilityContract: capabilityContract,
			Title:              spec.label + " language analysis",
			Identity:           identity,
			SlotDisplayLabels: map[string]string{
				SpacyModelSlot: spec.label + " language analysis model",
			},
		})
	}
	return recipes
}

func (SpacyDriver) ProjectCapabilityProfile(ctx ProfileContext) (*CapabilityProfileSpec, VerificationState, runtimev1.LocalCapabilityReason) {
	if contract := strings.TrimSpace(ctx.CapabilityContract); contract != "" && contract != TextAnnotateContract {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_IMPLEMENTATION_UNSUPPORTED
	}
	language := SpacyRecipeLanguage(strings.TrimSpace(ctx.RecipeID))
	if language == "" {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	if len(ctx.PortableConfig.GetFields()) != 0 {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	if len(ctx.ConfiguredFeatures) != 0 {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
	}
	normalized, err := NormalizeCapabilityProfileSpec(&CapabilityProfileSpec{
		WireDialect: "spacy.annotate",
	})
	if err != nil {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	state := VerificationStateUnverified
	if profileBindingsHaveVerifiedSlots(ctx.Bindings, SpacyModelSlot) {
		state = VerificationStateVerified
	}
	return normalized, state, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (driver SpacyDriver) Interpret(input InterpretInput) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	return driver.ProjectRecipe(input.RecipeID, input.PortableConfig, input.SupportedFeatures)
}

func (SpacyDriver) ProjectRecipe(recipeID string, options *structpb.Struct, features []string) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	language := SpacyRecipeLanguage(recipeID)
	if language == "" || len(options.GetFields()) != 0 {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	if len(features) != 0 {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
	}
	constraints, _ := structpb.NewStruct(map[string]any{"family": "spacy", "language": language, "artifact_role": "text_analysis_model"})
	return []*LocalCapabilityRequirement{{
		RequirementId: SpacyModelSlot, DisplayLabel: "Language analysis model (" + language + ")", ResourceKind: "auxiliary",
		Role:                     LocalCapabilityRequirementRoleMain,
		Presence:                 runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED,
		Policy:                   LocalCapabilityRequirementPolicySubstitutable,
		CompatibilityConstraints: constraints,
	}}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (SpacyDriver) ModelAssetFormatProbeBytes(input ModelAssetFormatProbeInput) int64 {
	if input.RelativePath == "meta.json" || input.RelativePath == "config.cfg" {
		return 64 << 10
	}
	return 4096
}

func (driver SpacyDriver) ProjectModelAssetBinding(input ModelAssetBindingInput) (ModelAssetBindingProjection, runtimev1.LocalCapabilityReason) {
	invalid := runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	if SpacyRecipeLanguage(input.RecipeID) == "" {
		return ModelAssetBindingProjection{}, invalid
	}
	if _, exists := modelAssetFileFact(input, "config.cfg"); !exists {
		return ModelAssetBindingProjection{}, invalid
	}
	metadata, ok := modelAssetFileFact(input, "meta.json")
	if !ok {
		return ModelAssetBindingProjection{}, invalid
	}
	var meta struct {
		Language string `json:"lang"`
		Version  string `json:"version"`
		Name     string `json:"name"`
	}
	if json.Unmarshal(metadata.FormatProbe, &meta) != nil || meta.Language != SpacyRecipeLanguage(input.RecipeID) || !strings.HasPrefix(meta.Version, "3.8.") || !strings.HasSuffix(meta.Name, "_md") {
		return ModelAssetBindingProjection{}, invalid
	}
	// The Chinese and Japanese pipelines serialize their language-specific
	// tokenizer as a directory; the others serialize one tokenizer file.
	tokenizer := "tokenizer"
	if meta.Language == "zh" || meta.Language == "ja" {
		tokenizer = "tokenizer/cfg"
	}
	for _, name := range []string{tokenizer, "parser/model", "tok2vec/model", "vocab/strings.json"} {
		if _, exists := modelAssetFileFact(input, name); !exists {
			return ModelAssetBindingProjection{}, invalid
		}
	}
	return validatedModelAssetBindingProjection(input, ModelAssetDescriptor{
		Kind: runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_AUXILIARY, Family: "spacy", ArtifactRoles: []string{"text_analysis_model"}, FormatProbe: []byte(meta.Language),
	}, 0, driver.ValidateBinding)
}

func (SpacyDriver) ValidateBinding(requirement *LocalCapabilityRequirement, binding *ModelAssetExactBinding, asset ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	if requirement.GetRequirementId() != SpacyModelSlot || binding.GetRequirementId() != SpacyModelSlot {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
	}
	if binding.GetModelAssetId() == "" || binding.GetModelAssetId() != asset.ModelAssetID {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_NOT_FOUND
	}
	if binding.GetVerifiedContentId() == "" || binding.GetEntrySha256() == "" || binding.GetVerifiedContentId() != asset.VerifiedContentID || binding.GetEntrySha256() != asset.EntrySHA256 {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_CONTENT_MISMATCH
	}
	pipeline := requirement.GetCompatibilityConstraints().GetFields()["pipeline"].GetStringValue()
	if pipeline == "" && contains(asset.ArtifactRoles, spacyTrfArtifactRole) {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	if asset.Kind != runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_AUXILIARY || asset.Family != "spacy" || !contains(asset.ArtifactRoles, "text_analysis_model") ||
		string(asset.FormatProbe) != requirement.GetCompatibilityConstraints().GetFields()["language"].GetStringValue() {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (driver SpacyDriver) ValidateCombination(requirements []*LocalCapabilityRequirement, bindings []*ModelAssetExactBinding, assets []ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	if len(requirements) != 1 || len(bindings) != 1 || len(assets) != 1 {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
	}
	return driver.ValidateBinding(requirements[0], bindings[0], assets[0])
}

type TextAnnotationInvocationInput struct {
	RecipeID          string
	Request           *runtimev1.TextAnnotateScenarioSpec
	Bindings          []InvocationExactBinding
	DependencySources []InvocationExactDependencySource
}

type TextAnnotationInvocationPlan struct {
	Request            *runtimev1.TextAnnotateScenarioSpec
	Binding            InvocationExactBinding
	ProfileConsumerID  string
	ProfileRoot        string
	ProfileDigest      string
	DriverBundleDigest string
	DriverProtocol     string
}

func (SpacyDriver) PlanTextAnnotationInvocation(input TextAnnotationInvocationInput) (*TextAnnotationInvocationPlan, error) {
	return planSpacyAnnotationInvocation(input, SpacyRecipeLanguage(input.RecipeID), SpacyConsumerID)
}

func planSpacyAnnotationInvocation(input TextAnnotationInvocationInput, language, consumerID string) (*TextAnnotationInvocationPlan, error) {
	if language == "" || input.Request == nil || input.Request.Language != language || len(input.Bindings) != 1 || input.Bindings[0].RequirementID != SpacyModelSlot {
		return nil, fmt.Errorf("annotation language must match its captured model recipe")
	}
	var profile *InvocationExactDependencySource
	for index := range input.DependencySources {
		source := &input.DependencySources[index]
		if source.DependencyFamily == "python.package-set" && source.ConsumerScope == consumerID {
			if profile != nil {
				return nil, fmt.Errorf("annotation profile capture is ambiguous")
			}
			profile = source
		}
	}
	if profile == nil || !filepath.IsAbs(profile.CanonicalRoot) || profile.SelectedSourceRecordID == "" || profile.Hashes["profile_digest"] == "" ||
		profile.Hashes["driver_bundle_sha256"] == "" || profile.Version != profile.Hashes["profile_digest"] {
		return nil, fmt.Errorf("annotation requires an exact managed CPU profile")
	}
	return &TextAnnotationInvocationPlan{
		Request: proto.Clone(input.Request).(*runtimev1.TextAnnotateScenarioSpec), Binding: cloneInvocationExactBindings(input.Bindings)[0],
		ProfileConsumerID: consumerID,
		ProfileRoot:       profile.CanonicalRoot, ProfileDigest: profile.Version, DriverBundleDigest: profile.Hashes["driver_bundle_sha256"], DriverProtocol: SpacyProtocol,
	}, nil
}

// SpacyTrfDriver shares one curated-transformer protocol across exact language
// pipelines, with structural config.cfg pipeline checks and a CPU profile
// distinct from medium models.
// @nimi-authority: rule.nimi.runtime.ai-provider.spacy-local-annotation
type SpacyTrfDriver struct{ SpacyDriver }

type spacyTrfModelContract struct {
	recipeID         string
	language         string
	label            string
	name             string
	requiredFiles    []string
	requiredPipeline []string
}

func spacyTrfContracts() []spacyTrfModelContract {
	common := []string{
		"transformer/cfg", "transformer/model", "tagger/model", "parser/model", "vocab/strings.json",
	}
	return []spacyTrfModelContract{
		{
			recipeID:         SpacyTrfRecipeID,
			language:         "en",
			label:            "English",
			name:             "core_web_trf",
			requiredFiles:    append(append([]string(nil), common...), "tokenizer", "ner/model"),
			requiredPipeline: []string{"transformer", "tagger", "parser", "ner"},
		},
		{
			recipeID:         SpacyTrfGermanRecipeID,
			language:         "de",
			label:            "German",
			name:             "dep_news_trf",
			requiredFiles:    append(append([]string(nil), common...), "tokenizer", "morphologizer/model", "lemmatizer/model", "lemmatizer/trees"),
			requiredPipeline: []string{"transformer", "tagger", "morphologizer", "parser", "lemmatizer"},
		},
		{
			recipeID:         SpacyTrfChineseRecipeID,
			language:         "zh",
			label:            "Chinese",
			name:             "core_web_trf",
			requiredFiles:    append(append([]string(nil), common...), "ner/model", "tokenizer/cfg", "tokenizer/pkuseg_model/features.msgpack", "tokenizer/pkuseg_model/weights.npz", "tokenizer/pkuseg_processors"),
			requiredPipeline: []string{"transformer", "tagger", "parser", "ner"},
		},
	}
}

func spacyTrfModelForRecipe(recipeID string) (spacyTrfModelContract, bool) {
	for _, contract := range spacyTrfContracts() {
		if contract.recipeID == recipeID {
			return contract, true
		}
	}
	return spacyTrfModelContract{}, false
}

func spacyTrfModelForLanguage(language string) (spacyTrfModelContract, bool) {
	for _, contract := range spacyTrfContracts() {
		if contract.language == language {
			return contract, true
		}
	}
	return spacyTrfModelContract{}, false
}

func (SpacyTrfDriver) ImplementationSupportedFeatures(recipeID string) ([]string, runtimev1.LocalCapabilityReason) {
	if _, ok := spacyTrfModelForRecipe(recipeID); !ok {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (SpacyTrfDriver) DeclaredRecipes(capabilityContract string, identity Identity) []RecipeDescriptor {
	if capabilityContract != TextAnnotateContract {
		return nil
	}
	contracts := spacyTrfContracts()
	recipes := make([]RecipeDescriptor, 0, len(contracts))
	for _, contract := range contracts {
		recipes = append(recipes, RecipeDescriptor{
			RecipeID:           contract.recipeID,
			RecipeRevision:     "1",
			CapabilityContract: capabilityContract,
			Title:              contract.label + " transformer language analysis",
			Identity:           identity,
			SlotDisplayLabels: map[string]string{
				SpacyModelSlot: contract.label + " transformer language analysis model",
			},
		})
	}
	return recipes
}

func (SpacyTrfDriver) ProjectCapabilityProfile(ctx ProfileContext) (*CapabilityProfileSpec, VerificationState, runtimev1.LocalCapabilityReason) {
	if contract := strings.TrimSpace(ctx.CapabilityContract); contract != "" && contract != TextAnnotateContract {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_IMPLEMENTATION_UNSUPPORTED
	}
	if _, ok := spacyTrfModelForRecipe(strings.TrimSpace(ctx.RecipeID)); !ok {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	if len(ctx.PortableConfig.GetFields()) != 0 {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	if len(ctx.ConfiguredFeatures) != 0 {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
	}
	normalized, err := NormalizeCapabilityProfileSpec(&CapabilityProfileSpec{
		WireDialect: "spacy.annotate",
	})
	if err != nil {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	state := VerificationStateUnverified
	if profileBindingsHaveVerifiedSlots(ctx.Bindings, SpacyModelSlot) {
		state = VerificationStateVerified
	}
	return normalized, state, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (driver SpacyTrfDriver) Interpret(input InterpretInput) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	return driver.ProjectRecipe(input.RecipeID, input.PortableConfig, input.SupportedFeatures)
}

func (SpacyTrfDriver) ProjectRecipe(recipeID string, options *structpb.Struct, features []string) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	model, ok := spacyTrfModelForRecipe(recipeID)
	if !ok {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	if len(options.GetFields()) != 0 {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	if len(features) != 0 {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
	}
	constraints, _ := structpb.NewStruct(map[string]any{"family": "spacy", "language": model.language, "artifact_role": "text_analysis_model", "pipeline": spacyTrfArtifactRole})
	return []*LocalCapabilityRequirement{{
		RequirementId: SpacyModelSlot, DisplayLabel: "Curated transformer analysis model (" + model.language + ")", ResourceKind: "auxiliary",
		Role:                     LocalCapabilityRequirementRoleMain,
		Presence:                 runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED,
		Policy:                   LocalCapabilityRequirementPolicyStrict,
		CompatibilityConstraints: constraints,
	}}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func parseSpacyINISections(raw []byte) (map[string]map[string]string, bool) {
	if len(raw) == 0 || !utf8.Valid(raw) {
		return nil, false
	}
	sections := map[string]map[string]string{}
	currentSection := ""
	lines := strings.Split(string(raw), "\n")
	for _, rawLine := range lines {
		line := strings.TrimSpace(strings.TrimSuffix(rawLine, "\r"))
		if line == "" || strings.HasPrefix(line, "#") || strings.HasPrefix(line, ";") {
			continue
		}
		if strings.HasPrefix(line, "[") && strings.HasSuffix(line, "]") {
			name := strings.TrimSpace(line[1 : len(line)-1])
			if name == "" {
				return nil, false
			}
			currentSection = name
			if _, exists := sections[currentSection]; !exists {
				sections[currentSection] = map[string]string{}
			}
			continue
		}
		if currentSection == "" {
			return nil, false
		}
		eq := strings.IndexByte(line, '=')
		if eq <= 0 {
			return nil, false
		}
		key := strings.TrimSpace(line[:eq])
		val := strings.TrimSpace(line[eq+1:])
		if key == "" {
			return nil, false
		}
		sections[currentSection][key] = val
	}
	return sections, len(sections) > 0
}

func spacyINIUnquote(val string) (string, bool) {
	var parsed string
	if json.Unmarshal([]byte(val), &parsed) == nil {
		return parsed, true
	}
	if len(val) >= 2 && val[0] == '\'' && val[len(val)-1] == '\'' {
		return val[1 : len(val)-1], true
	}
	return "", false
}

func validateSpacyCuratedTransformerConfig(raw []byte, model spacyTrfModelContract) bool {
	sections, ok := parseSpacyINISections(raw)
	if !ok {
		return false
	}
	nlp := sections["nlp"]
	if nlp == nil {
		return false
	}
	lang, ok := spacyINIUnquote(nlp["lang"])
	if !ok || lang != model.language {
		return false
	}
	var pipeline []string
	if json.Unmarshal([]byte(nlp["pipeline"]), &pipeline) != nil || len(pipeline) == 0 {
		return false
	}
	for _, requiredComponent := range model.requiredPipeline {
		if !contains(pipeline, requiredComponent) {
			return false
		}
	}
	trf := sections["components.transformer"]
	if trf == nil {
		return false
	}
	factory, ok := spacyINIUnquote(trf["factory"])
	if !ok || factory != spacyTrfArtifactRole {
		return false
	}
	trfModel := sections["components.transformer.model"]
	if trfModel == nil {
		return false
	}
	arch, ok := spacyINIUnquote(trfModel["@architectures"])
	if !ok || !strings.HasPrefix(arch, "spacy-curated-transformers.") {
		return false
	}
	return true
}

func (SpacyTrfDriver) ProjectModelAssetBinding(input ModelAssetBindingInput) (ModelAssetBindingProjection, runtimev1.LocalCapabilityReason) {
	invalid := runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	model, ok := spacyTrfModelForRecipe(input.RecipeID)
	if !ok || input.Binding == nil {
		return ModelAssetBindingProjection{}, invalid
	}
	config, configOK := modelAssetFileFact(input, "config.cfg")
	metadata, metadataOK := modelAssetFileFact(input, "meta.json")
	if !configOK || !metadataOK || config.SizeBytes <= 0 || config.SizeBytes != int64(len(config.FormatProbe)) {
		return ModelAssetBindingProjection{}, invalid
	}
	if !validateSpacyCuratedTransformerConfig(config.FormatProbe, model) {
		return ModelAssetBindingProjection{}, invalid
	}
	var meta struct {
		Language string `json:"lang"`
		Version  string `json:"version"`
		Name     string `json:"name"`
	}
	if json.Unmarshal(metadata.FormatProbe, &meta) != nil || meta.Language != model.language || !strings.HasPrefix(meta.Version, "3.8.") || meta.Name != model.name {
		return ModelAssetBindingProjection{}, invalid
	}
	for _, name := range model.requiredFiles {
		if _, exists := modelAssetFileFact(input, name); !exists {
			return ModelAssetBindingProjection{}, invalid
		}
	}
	return validatedModelAssetBindingProjection(input, ModelAssetDescriptor{
		Kind:          runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_AUXILIARY,
		Family:        "spacy",
		ArtifactRoles: []string{"text_analysis_model", spacyTrfArtifactRole},
		FormatProbe:   []byte(model.language),
	}, 0, (SpacyTrfDriver{}).ValidateBinding)
}

func (SpacyTrfDriver) ValidateBinding(requirement *LocalCapabilityRequirement, binding *ModelAssetExactBinding, asset ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	_, ok := spacyTrfModelForLanguage(requirement.GetCompatibilityConstraints().GetFields()["language"].GetStringValue())
	if !ok || requirement.GetCompatibilityConstraints().GetFields()["pipeline"].GetStringValue() != spacyTrfArtifactRole ||
		!contains(asset.ArtifactRoles, spacyTrfArtifactRole) {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	return (SpacyDriver{}).ValidateBinding(requirement, binding, asset)
}

func (driver SpacyTrfDriver) ValidateCombination(requirements []*LocalCapabilityRequirement, bindings []*ModelAssetExactBinding, assets []ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	if len(requirements) != 1 || len(bindings) != 1 || len(assets) != 1 {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
	}
	return driver.ValidateBinding(requirements[0], bindings[0], assets[0])
}

func (SpacyTrfDriver) PlanTextAnnotationInvocation(input TextAnnotationInvocationInput) (*TextAnnotationInvocationPlan, error) {
	model, _ := spacyTrfModelForRecipe(input.RecipeID)
	return planSpacyAnnotationInvocation(input, model.language, SpacyTrfConsumerID)
}
