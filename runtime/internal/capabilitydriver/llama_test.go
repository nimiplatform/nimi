package capabilitydriver

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/ggufmeta"
	"github.com/nimiplatform/nimi/runtime/internal/textbehavior"
	"google.golang.org/protobuf/types/known/structpb"
)

const success = runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED

func TestProductionRegistryReturnsContractScopedResolveReasons(t *testing.T) {
	registry := NewProductionRegistry()
	identity := Identity{ImplementationID: LlamaImplementationID, DriverID: LlamaDriverID, DriverDialect: LlamaDriverDialect}
	if _, reason := registry.Resolve(LlamaCapabilityContract, identity); reason != success {
		t.Fatalf("exact llama identity reason = %v", reason)
	}
	if _, reason := registry.Resolve("image.generate", identity); reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_IMPLEMENTATION_UNSUPPORTED {
		t.Fatalf("wrong contract reason = %v", reason)
	}
	stableDiffusionIdentity := Identity{
		ImplementationID: StableDiffusionImplementationID,
		DriverID:         StableDiffusionDriverID,
		DriverDialect:    StableDiffusionDriverDialect,
	}
	if driver, reason := registry.Resolve(StableDiffusionCapabilityContract, stableDiffusionIdentity); reason != success || driver == nil {
		t.Fatalf("exact stable-diffusion identity = driver=%T reason=%v", driver, reason)
	}
	wrongDriver := identity
	wrongDriver.DriverID = "nimi.runtime.driver.other"
	if _, reason := registry.Resolve(LlamaCapabilityContract, wrongDriver); reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_NOT_FOUND {
		t.Fatalf("wrong driver reason = %v", reason)
	}
	wrongDialect := identity
	wrongDialect.DriverDialect = "llama.cpp/text-generate/v1"
	if _, reason := registry.Resolve(LlamaCapabilityContract, wrongDialect); reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED {
		t.Fatalf("wrong dialect reason = %v", reason)
	}
	wrongImplementation := identity
	wrongImplementation.ImplementationID = "local.text.generate.other"
	if _, reason := registry.Resolve(LlamaCapabilityContract, wrongImplementation); reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_IMPLEMENTATION_UNSUPPORTED {
		t.Fatalf("wrong implementation reason = %v", reason)
	}
}

func TestLlamaInterpretTextProjectsOneStableMainRequirement(t *testing.T) {
	requirements, reason := (LlamaTextDriver{}).Interpret(InterpretInput{})
	if reason != success {
		t.Fatalf("interpret text reason = %v", reason)
	}
	if len(requirements) != 1 || requirements[0].GetRequirementId() != MainGGUFRequirementID || requirements[0].GetRole() != LocalCapabilityRequirementRoleMain {
		t.Fatalf("requirements = %#v", requirements)
	}
	if requirements[0].GetPolicy() != LocalCapabilityRequirementPolicySubstitutable ||
		requirements[0].GetPreferredVerifiedContentId() != "" || requirements[0].GetOccurrenceOrdinal() != 0 || requirements[0].GetDisplayLabel() != "Main model" {
		t.Fatalf("main defaults = %#v", requirements[0])
	}
	constraints := requirements[0].GetCompatibilityConstraints().AsMap()
	if constraints["engine"] != "llama" || constraints["artifact_role"] != "llm" {
		t.Fatalf("main compatibility constraints = %#v", constraints)
	}
	if _, exists := constraints["format"]; exists {
		t.Fatalf("main compatibility constraints contain non-canonical format: %#v", constraints)
	}
}

func TestLlamaInterpretImageProjectsDeterministicMainThenCompanion(t *testing.T) {
	requirements, reason := (LlamaTextDriver{}).Interpret(InterpretInput{SupportedFeatures: []string{inputImageFeature, inputImageFeature}})
	if reason != success {
		t.Fatalf("interpret image reason = %v", reason)
	}
	if len(requirements) != 2 || requirements[0].GetRequirementId() != MainGGUFRequirementID || requirements[1].GetRequirementId() != CompanionMMProjRequirementID {
		t.Fatalf("ordered requirements = %#v", requirements)
	}
	if requirements[0].GetPresence() != runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED ||
		requirements[1].GetPresence() != runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_OPTIONAL_CONDITIONAL ||
		!slices.Equal(requirements[1].GetConditionalFeatures(), []string{inputImageFeature}) {
		t.Fatalf("llama conditional slot presence = %#v", requirements)
	}
	if requirements[1].GetOccurrenceOrdinal() != 0 || requirements[1].GetDisplayLabel() != "Vision projector" {
		t.Fatalf("mmproj occurrence presentation = %#v", requirements[1])
	}
	constraints := requirements[1].GetCompatibilityConstraints().AsMap()
	if _, exists := constraints["engine"]; exists || constraints["artifact_role"] != "mmproj" {
		t.Fatalf("mmproj compatibility constraints = %#v", constraints)
	}
}

func TestLlamaProductionRecipePublishesConditionalImageAndRetiresV2Recipes(t *testing.T) {
	driver := LlamaTextDriver{}
	features, reason := driver.ImplementationSupportedFeatures(LlamaGenericGGUFRecipeID)
	if reason != success || !slices.Equal(features, []string{inputImageFeature}) {
		t.Fatalf("production recipe feature declaration = %v reason=%v", features, reason)
	}
	for _, retiredRecipeID := range []string{
		"llama.text-generate.gemma-4-e2b-it.v1",
		"llama.text-generate.gemma-4-26b-a4b-it.v1",
		"llama.text-generate.gemma4.v1",
		"llama.text-generate.qwen35-4b.v1",
		"llama.text-generate.qwen35-4b-vision.v1",
		"llama.text-generate.qwen38-27b.v1",
		"llama.text-generate.lfm3-1.7b.v1",
		"llama.text-generate.inkling2-mini.v1",
	} {
		if _, retiredReason := driver.ImplementationSupportedFeatures(retiredRecipeID); retiredReason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED {
			t.Fatalf("retired recipe %q reason = %v", retiredRecipeID, retiredReason)
		}
	}
}

func TestLlamaFormatProbeBudgetIsScopedToGGUFMainAndProjectorEntries(t *testing.T) {
	driver := LlamaTextDriver{}
	for _, test := range []struct {
		name  string
		input ModelAssetFormatProbeInput
		want  int64
	}{
		{
			name: "generic v3 main .gguf entry",
			input: ModelAssetFormatProbeInput{
				RecipeID: LlamaGenericGGUFRecipeID, RequirementID: MainGGUFRequirementID,
				RelativePath: "model.gguf", Entry: true,
			},
			want: MaxDriverAssetFormatProbeBytes,
		},
		{
			name: "generic v3 main .gguf_file entry",
			input: ModelAssetFormatProbeInput{
				RecipeID: LlamaGenericGGUFRecipeID, RequirementID: MainGGUFRequirementID,
				RelativePath: "Inkling-2-Mini.gguf_file", Entry: true,
			},
			want: MaxDriverAssetFormatProbeBytes,
		},
		{
			name: "generic v3 projector entry",
			input: ModelAssetFormatProbeInput{
				RecipeID: LlamaGenericGGUFRecipeID, RequirementID: CompanionMMProjRequirementID,
				RelativePath: "mmproj.gguf", Entry: true,
			},
			want: MaxDriverAssetFormatProbeBytes,
		},
		{
			name: "non-entry file",
			input: ModelAssetFormatProbeInput{
				RecipeID: LlamaGenericGGUFRecipeID, RequirementID: MainGGUFRequirementID,
				RelativePath: "tokenizer.gguf", Entry: false,
			},
			want: MaxAssetFormatProbeBytes,
		},
		{
			name: "retired recipe",
			input: ModelAssetFormatProbeInput{
				RecipeID: "llama.text-generate.gemma4.v1", RequirementID: MainGGUFRequirementID,
				RelativePath: "model.gguf", Entry: true,
			},
			want: MaxAssetFormatProbeBytes,
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			if got := driver.ModelAssetFormatProbeBytes(test.input); got != test.want {
				t.Fatalf("probe budget = %d, want %d", got, test.want)
			}
		})
	}
}

func TestLlamaGemma4BindingCapturesTemplateBeyondGenericProbePrefix(t *testing.T) {
	template := "{{ messages }}"
	probe := llamaGGUFProbeWithPaddingForTest(t, template, MaxAssetFormatProbeBytes+128)
	if len(probe) <= MaxAssetFormatProbeBytes || len(probe) > MaxDriverAssetFormatProbeBytes {
		t.Fatalf("test probe length = %d", len(probe))
	}
	driver := LlamaTextDriver{}
	requirements, reason := driver.ProjectRecipe(LlamaGenericGGUFRecipeID, nil, nil)
	if reason != success || len(requirements) != 1 {
		t.Fatalf("ProjectRecipe = requirements=%d reason=%v", len(requirements), reason)
	}
	binding := &ModelAssetExactBinding{
		RequirementId: MainGGUFRequirementID, ModelAssetId: "gemma",
		VerifiedContentId: "sha256:" + strings.Repeat("a", 64), EntrySha256: strings.Repeat("b", 64),
	}
	projection, gotReason := projectLlamaBindingForTest(driver, ModelAssetBindingInput{
		RecipeID: LlamaGenericGGUFRecipeID, Requirement: requirements[0], Binding: binding,
		Entry: ModelAssetFileFact{RelativePath: "model.gguf", SizeBytes: int64(len(probe)), FormatProbe: probe},
	})
	if gotReason != success || projection.TemplateIdentity != "sha256:f24189f08c85a1eb19a737306c3a13e85462ee33d964f28108d64a2485fa2171" {
		t.Fatalf("template identity = %q reason=%v", projection.TemplateIdentity, gotReason)
	}
}

func TestLlamaBindingProjectionCarriesExactOptionalChatTemplateIdentity(t *testing.T) {
	driver := LlamaTextDriver{}
	requirements, reason := driver.ProjectRecipe(LlamaGenericGGUFRecipeID, nil, nil)
	if reason != success || len(requirements) != 1 {
		t.Fatalf("ProjectRecipe = requirements=%d reason=%v", len(requirements), reason)
	}
	binding := &ModelAssetExactBinding{
		RequirementId: MainGGUFRequirementID, ModelAssetId: "gemma", VerifiedContentId: "sha256:" + strings.Repeat("a", 64), EntrySha256: strings.Repeat("b", 64),
	}
	for _, test := range []struct {
		name     string
		template *string
		want     string
	}{
		{name: "present", template: testString("{{ messages }}"), want: "sha256:f24189f08c85a1eb19a737306c3a13e85462ee33d964f28108d64a2485fa2171"},
		{name: "missing"},
	} {
		t.Run(test.name, func(t *testing.T) {
			probe := llamaGGUFProbeForTest(t, test.template)
			projection, gotReason := projectLlamaBindingForTest(driver, ModelAssetBindingInput{
				RecipeID: LlamaGenericGGUFRecipeID, Requirement: requirements[0], Binding: binding,
				Entry: ModelAssetFileFact{RelativePath: "model.gguf", SizeBytes: int64(len(probe)), FormatProbe: probe},
			})
			if gotReason != success || projection.TemplateIdentity != test.want || projection.ModelContextWindowTokens != 262144 {
				t.Fatalf("projection = %+v reason=%v", projection, gotReason)
			}
		})
	}
}

func llamaGGUFProbeForTest(t *testing.T, template *string) []byte {
	t.Helper()
	entries := 2
	if template != nil {
		entries++
	}
	var buffer bytes.Buffer
	buffer.WriteString("GGUF")
	for _, value := range []any{uint32(3), uint64(1), uint64(entries)} {
		if err := binary.Write(&buffer, binary.LittleEndian, value); err != nil {
			t.Fatal(err)
		}
	}
	writeString := func(value string) {
		t.Helper()
		if err := binary.Write(&buffer, binary.LittleEndian, uint64(len(value))); err != nil {
			t.Fatal(err)
		}
		buffer.WriteString(value)
	}
	writeString("general.architecture")
	_ = binary.Write(&buffer, binary.LittleEndian, uint32(8))
	writeString("gemma4")
	writeString("gemma4.context_length")
	_ = binary.Write(&buffer, binary.LittleEndian, uint32(4))
	_ = binary.Write(&buffer, binary.LittleEndian, uint32(262144))
	if template != nil {
		writeString("tokenizer.chat_template")
		_ = binary.Write(&buffer, binary.LittleEndian, uint32(8))
		writeString(*template)
	}
	writeLlamaProbeTensor(t, &buffer, "token_embd.weight", 0, 4)
	writeLlamaProbePayload(&buffer, 16)
	return buffer.Bytes()
}

func llamaGGUFProbeWithPaddingForTest(t *testing.T, template string, paddingBytes int) []byte {
	t.Helper()
	var buffer bytes.Buffer
	buffer.WriteString("GGUF")
	for _, value := range []any{uint32(3), uint64(1), uint64(4)} {
		if err := binary.Write(&buffer, binary.LittleEndian, value); err != nil {
			t.Fatal(err)
		}
	}
	writeString := func(value string) {
		if err := binary.Write(&buffer, binary.LittleEndian, uint64(len(value))); err != nil {
			t.Fatal(err)
		}
		buffer.WriteString(value)
	}
	writeString("general.architecture")
	_ = binary.Write(&buffer, binary.LittleEndian, uint32(8))
	writeString("gemma4")
	writeString("gemma4.context_length")
	_ = binary.Write(&buffer, binary.LittleEndian, uint32(4))
	_ = binary.Write(&buffer, binary.LittleEndian, uint32(262144))
	writeString("test.padding")
	_ = binary.Write(&buffer, binary.LittleEndian, uint32(9))
	_ = binary.Write(&buffer, binary.LittleEndian, uint32(8))
	const paddingStringBytes = 1024
	paddingValues := (paddingBytes + paddingStringBytes - 1) / paddingStringBytes
	if err := binary.Write(&buffer, binary.LittleEndian, uint64(paddingValues)); err != nil {
		t.Fatal(err)
	}
	padding := strings.Repeat("x", paddingStringBytes)
	for index := 0; index < paddingValues; index++ {
		writeString(padding)
	}
	writeString("tokenizer.chat_template")
	_ = binary.Write(&buffer, binary.LittleEndian, uint32(8))
	writeString(template)
	writeLlamaProbeTensor(t, &buffer, "token_embd.weight", 0, 4)
	writeLlamaProbePayload(&buffer, 16)
	return buffer.Bytes()
}

func testString(value string) *string { return &value }

func TestLlamaValidateCombinationAllowsAbsentOptionalProjector(t *testing.T) {
	driver := LlamaTextDriver{}
	requirements, reason := driver.Interpret(InterpretInput{SupportedFeatures: []string{inputImageFeature}})
	if reason != success {
		t.Fatalf("interpret conditional image = %v", reason)
	}
	bindings := []*ModelAssetExactBinding{{
		RequirementId: MainGGUFRequirementID, ModelAssetId: "model", VerifiedContentId: "model-content", EntrySha256: "model-sha",
	}}
	assets := []ModelAssetDescriptor{{
		ModelAssetID: "model", VerifiedContentID: "model-content", EntrySHA256: "model-sha",
		Kind: runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_CHAT, Engine: "llama", ArtifactRoles: []string{"llm"},
	}}
	if reason := driver.ValidateCombination(requirements, bindings, assets); reason != success {
		t.Fatalf("absent optional projector combination = %v", reason)
	}
}

func TestLlamaV3ProductionRecipeOwnsStructuralProjectorPairingAndBehaviorProjection(t *testing.T) {
	driver := LlamaTextDriver{}
	features, reason := driver.ImplementationSupportedFeatures(LlamaGenericGGUFRecipeID)
	if reason != success || len(features) != 1 || features[0] != inputImageFeature {
		t.Fatalf("v3 production features = %#v reason=%v", features, reason)
	}
	requirements, reason := driver.ProjectRecipe(LlamaGenericGGUFRecipeID, nil, features)
	if reason != success || len(requirements) != 2 ||
		requirements[1].GetPresence() != runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_OPTIONAL_CONDITIONAL ||
		requirements[1].GetConditionalFeatures()[0] != inputImageFeature {
		t.Fatalf("v3 production requirements = %#v reason=%v", requirements, reason)
	}
	mainSHA := strings.Repeat("a", 64)
	mainProbe, _ := encodeLlamaGGUFProbe(llamaGGUFProbe{
		Schema: llamaGGUFProbeSchema, RecipeID: LlamaGenericGGUFRecipeID, RequirementID: MainGGUFRequirementID,
		Kind: runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_CHAT, Architecture: "gemma4", ContextWindow: 131072,
		EmbeddingLength: 1536, TemplateIdentity: mustLlamaVerifiedCohortIdentity("gemma4-e2b"),
	})
	mainBinding := &ModelAssetExactBinding{
		RequirementId: MainGGUFRequirementID, ModelAssetId: "main", VerifiedContentId: "sha256:" + mainSHA, EntrySha256: mainSHA,
	}
	mainAsset := ModelAssetDescriptor{
		ModelAssetID: "main", VerifiedContentID: "sha256:" + mainSHA, EntrySHA256: mainSHA,
		Kind: runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_CHAT, Engine: "llama", ArtifactRoles: []string{"llm"}, FormatProbe: mainProbe,
	}
	if reason := driver.ValidateCombination(requirements, []*ModelAssetExactBinding{mainBinding}, []ModelAssetDescriptor{mainAsset}); reason != success {
		t.Fatalf("text-only Gemma 4 combination = %v", reason)
	}
	projSHA := strings.Repeat("b", 64)
	matchingProjProbe, _ := encodeLlamaGGUFProbe(llamaGGUFProbe{
		Schema: llamaGGUFProbeSchema, RecipeID: LlamaGenericGGUFRecipeID, RequirementID: CompanionMMProjRequirementID,
		Kind: runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_AUXILIARY, Architecture: "clip", ProjectorType: "gemma4v", VisionProjectionDim: 1536,
	})
	projectorBinding := &ModelAssetExactBinding{
		RequirementId: CompanionMMProjRequirementID, ModelAssetId: "projector", VerifiedContentId: "sha256:" + projSHA, EntrySha256: projSHA,
	}
	projectorAsset := ModelAssetDescriptor{
		ModelAssetID: "projector", VerifiedContentID: "sha256:" + projSHA, EntrySHA256: projSHA,
		Kind: runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_AUXILIARY, ArtifactRoles: []string{"mmproj"}, FormatProbe: matchingProjProbe,
	}
	if reason := driver.ValidateCombination(requirements, []*ModelAssetExactBinding{mainBinding, projectorBinding}, []ModelAssetDescriptor{mainAsset, projectorAsset}); reason != success {
		t.Fatalf("paired Gemma 4 E2B projector combination = %v", reason)
	}
	wrongWidthProjProbe, _ := encodeLlamaGGUFProbe(llamaGGUFProbe{
		Schema: llamaGGUFProbeSchema, RecipeID: LlamaGenericGGUFRecipeID, RequirementID: CompanionMMProjRequirementID,
		Kind: runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_AUXILIARY, Architecture: "clip", ProjectorType: "gemma4v", VisionProjectionDim: 2816,
	})
	wrongAsset := projectorAsset
	wrongAsset.FormatProbe = wrongWidthProjProbe
	if reason := driver.ValidateCombination(requirements, []*ModelAssetExactBinding{mainBinding, projectorBinding}, []ModelAssetDescriptor{mainAsset, wrongAsset}); reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE {
		t.Fatalf("mismatched Gemma 4 26B projector on E2B main reason = %v", reason)
	}
	projectBehaviors := func(bindings ...ProfileBindingFacts) []*runtimev1.TextBehaviorCapabilityProjection {
		spec, _, r := driver.ProjectCapabilityProfile(ProfileContext{
			CapabilityContract: LlamaCapabilityContract,
			RecipeID:           LlamaGenericGGUFRecipeID,
			Bindings:           bindings,
		})
		if r != success || spec == nil {
			t.Fatalf("ProjectCapabilityProfile failed: spec=%+v reason=%v", spec, r)
		}
		return TextBehaviorProjectionsFromCapabilityProfile(spec, len(bindings) > 0)
	}
	configured := projectBehaviors(ProfileBindingFacts{
		RequirementID: MainGGUFRequirementID, VerifiedContentID: "sha256:" + mainSHA,
		EntrySHA256: mainSHA, TemplateIdentity: mustLlamaVerifiedCohortIdentity("gemma4-e2b"), Architecture: "gemma4",
		TokenizerFacts: LlamaTokenizerFactsForProtocol(LlamaTokenizerProtocolGemma4),
	})
	if len(configured) != 3 {
		t.Fatalf("configured Gemma 4 behaviors = %#v", configured)
	}
	for _, behavior := range configured {
		if !behavior.GetImplementationSupported() || behavior.GetConfigurationState() != runtimev1.TextBehaviorConfigurationState_TEXT_BEHAVIOR_CONFIGURATION_STATE_CONFIGURED || len(behavior.GetReasons()) != 0 {
			t.Fatalf("configured Gemma 4 behavior = %#v", behavior)
		}
	}
	// Same Gemma 4 template + architecture but missing tokenizer evidence -> Tier 2 (StructuredOutput only).
	missingTokenizer := projectBehaviors(ProfileBindingFacts{
		RequirementID: MainGGUFRequirementID, VerifiedContentID: "sha256:" + mainSHA,
		EntrySHA256: mainSHA, TemplateIdentity: mustLlamaVerifiedCohortIdentity("gemma4-e2b"), Architecture: "gemma4",
	})
	if missingTokenizer[0].GetConfigurationState() != runtimev1.TextBehaviorConfigurationState_TEXT_BEHAVIOR_CONFIGURATION_STATE_UNAVAILABLE ||
		missingTokenizer[1].GetConfigurationState() != runtimev1.TextBehaviorConfigurationState_TEXT_BEHAVIOR_CONFIGURATION_STATE_UNAVAILABLE ||
		missingTokenizer[2].GetConfigurationState() != runtimev1.TextBehaviorConfigurationState_TEXT_BEHAVIOR_CONFIGURATION_STATE_CONFIGURED {
		t.Fatalf("missing-tokenizer known-template behavior projection = %#v", missingTokenizer)
	}
	// Known template copied onto a different architecture -> Tier 2 (StructuredOutput only).
	wrongArch := projectBehaviors(ProfileBindingFacts{
		RequirementID: MainGGUFRequirementID, VerifiedContentID: "sha256:" + mainSHA,
		EntrySHA256: mainSHA, TemplateIdentity: mustLlamaVerifiedCohortIdentity("gemma4-e2b"), Architecture: "llama",
	})
	if wrongArch[0].GetConfigurationState() != runtimev1.TextBehaviorConfigurationState_TEXT_BEHAVIOR_CONFIGURATION_STATE_UNAVAILABLE ||
		wrongArch[1].GetConfigurationState() != runtimev1.TextBehaviorConfigurationState_TEXT_BEHAVIOR_CONFIGURATION_STATE_UNAVAILABLE ||
		wrongArch[2].GetConfigurationState() != runtimev1.TextBehaviorConfigurationState_TEXT_BEHAVIOR_CONFIGURATION_STATE_CONFIGURED {
		t.Fatalf("wrong-arch known-template behavior projection = %#v", wrongArch)
	}
	// Unknown non-empty plain template -> StructuredOutput CONFIGURED; ToolUse & Reasoning UNAVAILABLE.
	unknownTemplate := projectBehaviors(ProfileBindingFacts{
		RequirementID: MainGGUFRequirementID, VerifiedContentID: "sha256:" + mainSHA,
		EntrySHA256: mainSHA, TemplateIdentity: "sha256:" + strings.Repeat("f", 64),
	})
	if unknownTemplate[0].GetConfigurationState() != runtimev1.TextBehaviorConfigurationState_TEXT_BEHAVIOR_CONFIGURATION_STATE_UNAVAILABLE ||
		unknownTemplate[1].GetConfigurationState() != runtimev1.TextBehaviorConfigurationState_TEXT_BEHAVIOR_CONFIGURATION_STATE_UNAVAILABLE ||
		unknownTemplate[2].GetConfigurationState() != runtimev1.TextBehaviorConfigurationState_TEXT_BEHAVIOR_CONFIGURATION_STATE_CONFIGURED {
		t.Fatalf("unknown-template behavior projection = %#v", unknownTemplate)
	}
	// Community GGUF template with detected tool & reasoning capabilities -> all three CONFIGURED without SHA-256 whitelist.
	communityDetected := projectBehaviors(ProfileBindingFacts{
		RequirementID: MainGGUFRequirementID, VerifiedContentID: "sha256:" + mainSHA,
		EntrySHA256: mainSHA, TemplateIdentity: "sha256:" + strings.Repeat("e", 64), Architecture: "llama",
		TokenizerFacts: LlamaTokenizerFacts{TemplateToolUse: true, TemplateReasoning: true},
	})
	for _, behavior := range communityDetected {
		if behavior.GetConfigurationState() != runtimev1.TextBehaviorConfigurationState_TEXT_BEHAVIOR_CONFIGURATION_STATE_CONFIGURED {
			t.Fatalf("community detected template behavior projection = %#v", communityDetected)
		}
	}
	// Base path never hard-rejects explicit REASONING_ACTIVATION_DISABLED (hidden, no intensity)
	// and serializes chat_template_kwargs.enable_thinking=false on wire.
	disabledReq := &runtimev1.TextGenerateScenarioSpec{
		Input: []*runtimev1.ChatMessage{{Role: "user", Content: "hi"}},
		Reasoning: &runtimev1.ReasoningConfig{
			Activation:   runtimev1.ReasoningActivation_REASONING_ACTIVATION_DISABLED,
			Presentation: runtimev1.ReasoningPresentation_REASONING_PRESENTATION_HIDDEN,
		},
	}
	if err := validateLlamaReasoningConfig(disabledReq.GetReasoning()); err != nil {
		t.Fatalf("base llama path rejected explicit REASONING_ACTIVATION_DISABLED: %v", err)
	}
	if !llamaRequestNeedsTemplateDialect(disabledReq) {
		t.Fatalf("expected llamaRequestNeedsTemplateDialect to be true for explicit REASONING_ACTIVATION_DISABLED")
	}
	wirePayload, err := LlamaStructuredOutputRequestSerializer(disabledReq, false)
	if err != nil {
		t.Fatalf("LlamaStructuredOutputRequestSerializer(DISABLED): %v", err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(wirePayload.Payload, &decoded); err != nil {
		t.Fatalf("unmarshal serialized llama request: %v", err)
	}
	kwargs, ok := decoded["chat_template_kwargs"].(map[string]any)
	if !ok || kwargs["enable_thinking"] != false {
		t.Fatalf("expected chat_template_kwargs.enable_thinking=false, got %#v", decoded["chat_template_kwargs"])
	}
	// Base intensity validator accepts REASONING_EFFORT_XHIGH.
	if err := validateLlamaReasoningIntensity(&runtimev1.ReasoningConfig{
		Activation:   runtimev1.ReasoningActivation_REASONING_ACTIVATION_ADAPTIVE,
		Intensity:    &runtimev1.ReasoningConfig_Effort{Effort: runtimev1.ReasoningEffort_REASONING_EFFORT_XHIGH},
		Presentation: runtimev1.ReasoningPresentation_REASONING_PRESENTATION_HIDDEN,
	}); err != nil {
		t.Fatalf("validateLlamaReasoningIntensity rejected REASONING_EFFORT_XHIGH: %v", err)
	}
	// Empty template -> Tier 3: all behaviors UNAVAILABLE.
	noTemplate := projectBehaviors(ProfileBindingFacts{
		RequirementID: MainGGUFRequirementID, VerifiedContentID: "sha256:" + mainSHA, EntrySHA256: mainSHA,
	})
	for _, behavior := range noTemplate {
		if behavior.GetConfigurationState() != runtimev1.TextBehaviorConfigurationState_TEXT_BEHAVIOR_CONFIGURATION_STATE_UNAVAILABLE {
			t.Fatalf("untemplated behavior projection = %#v", noTemplate)
		}
	}
}

func TestLlamaInterpretReturnsPublicReasons(t *testing.T) {
	driver := LlamaTextDriver{}
	_, reason := driver.Interpret(InterpretInput{SupportedFeatures: []string{"input.audio"}})
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED {
		t.Fatalf("unsupported feature reason = %v", reason)
	}
	for _, fields := range []map[string]any{
		{"mainRequirementPolicy": "strict"},
		{"mainRequirementPolicy": true},
		{"mainVerifiedContentId": true},
		{"mainVerifiedContentId": "md5:" + strings.Repeat("a", 64)},
		{"mainVerifiedContentId": "sha256:abcd"},
		{"mainVerifiedContentId": "sha256:" + strings.Repeat("z", 64)},
		{"contextSize": 0},
		{"contextSize": 1.5},
		{"contextSize": "8192"},
		{"contextSize": 1e300},
		{"cacheTypeK": "q5_0"},
		{"cacheTypeV": true},
		{"flashAttention": "true"},
		{"gpuLayers": -2},
		{"gpuLayers": 1.5},
		{"gpuLayers": "all"},
		{"gpuLayers": 1e300},
		{"threads": 8},
		{"modelPath": "/models/main.gguf"},
		{"mmprojPath": "/models/mmproj.gguf"},
	} {
		portable, err := structpb.NewStruct(fields)
		if err != nil {
			t.Fatalf("portable struct: %v", err)
		}
		_, reason = driver.Interpret(InterpretInput{PortableConfig: portable})
		if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID {
			t.Fatalf("fields %#v: reason = %v", fields, reason)
		}
	}
}

func TestLlamaInterpretAcceptsTypedExecutionOptionsWithoutModelPins(t *testing.T) {
	portable, err := structpb.NewStruct(map[string]any{
		"contextSize":    8192,
		"cacheTypeK":     "q8_0",
		"cacheTypeV":     "f16",
		"flashAttention": true,
		"gpuLayers":      -1,
	})
	if err != nil {
		t.Fatal(err)
	}
	requirements, reason := (LlamaTextDriver{}).Interpret(InterpretInput{PortableConfig: portable, SupportedFeatures: []string{inputImageFeature}})
	if reason != success {
		t.Fatalf("interpret reason = %v", reason)
	}
	for _, requirement := range requirements {
		if requirement.GetPolicy() != LocalCapabilityRequirementPolicySubstitutable || requirement.GetPreferredVerifiedContentId() != "" {
			t.Fatalf("model pin entered projected requirement: %#v", requirement)
		}
	}
}

func TestLlamaValidateCombinationReturnsPublicReasons(t *testing.T) {
	driver := LlamaTextDriver{}
	mainContentID := "sha256:" + strings.Repeat("a", 64)
	portable, err := structpb.NewStruct(map[string]any{})
	if err != nil {
		t.Fatal(err)
	}
	requirements, reason := driver.Interpret(InterpretInput{PortableConfig: portable})
	if reason != success {
		t.Fatalf("interpret reason = %v", reason)
	}
	binding := &ModelAssetExactBinding{RequirementId: MainGGUFRequirementID, ModelAssetId: "asset-main", VerifiedContentId: mainContentID, EntrySha256: "sha-main"}
	asset := ModelAssetDescriptor{ModelAssetID: "asset-main", VerifiedContentID: mainContentID, EntrySHA256: "sha-main", Kind: runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_CHAT, Engine: "llama", ArtifactRoles: []string{"llm"}}
	if reason := driver.ValidateCombination(requirements, []*ModelAssetExactBinding{binding}, []ModelAssetDescriptor{asset}); reason != success {
		t.Fatalf("valid substitutable binding reason = %v", reason)
	}
	for _, test := range []struct {
		name     string
		want     runtimev1.LocalCapabilityReason
		bindings []*ModelAssetExactBinding
		assets   []ModelAssetDescriptor
	}{
		{name: "missing", want: runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_REQUIRED_BINDING_MISSING, bindings: nil, assets: nil},
		{name: "extra", want: runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS, bindings: []*ModelAssetExactBinding{binding, binding}, assets: []ModelAssetDescriptor{asset, asset}},
		{name: "wrong requirement", want: runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS, bindings: []*ModelAssetExactBinding{{RequirementId: CompanionMMProjRequirementID, ModelAssetId: "asset-main", VerifiedContentId: mainContentID, EntrySha256: "sha-main"}}, assets: []ModelAssetDescriptor{asset}},
		{name: "incompatible role", want: runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE, bindings: []*ModelAssetExactBinding{binding}, assets: []ModelAssetDescriptor{{ModelAssetID: "asset-main", VerifiedContentID: mainContentID, EntrySHA256: "sha-main", Kind: runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_CHAT, Engine: "llama", ArtifactRoles: []string{"mmproj"}}}},
		{name: "incompatible content", want: runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_CONTENT_MISMATCH, bindings: []*ModelAssetExactBinding{binding}, assets: []ModelAssetDescriptor{{ModelAssetID: "asset-main", VerifiedContentID: "other", EntrySHA256: "sha-main", Kind: runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_CHAT, Engine: "llama", ArtifactRoles: []string{"llm"}}}},
	} {
		t.Run(test.name, func(t *testing.T) {
			if reason := driver.ValidateCombination(requirements, test.bindings, test.assets); reason != test.want {
				t.Fatalf("reason = %v, want %v", reason, test.want)
			}
		})
	}
}

func TestLlamaValidateCombinationMatchesBindingsByStableID(t *testing.T) {
	driver := LlamaTextDriver{}
	requirements, reason := driver.Interpret(InterpretInput{SupportedFeatures: []string{inputImageFeature}})
	if reason != success {
		t.Fatalf("interpret reason = %v", reason)
	}
	bindings := []*ModelAssetExactBinding{
		{RequirementId: CompanionMMProjRequirementID, ModelAssetId: "projector", VerifiedContentId: "projector-content", EntrySha256: "projector-sha"},
		{RequirementId: MainGGUFRequirementID, ModelAssetId: "model", VerifiedContentId: "model-content", EntrySha256: "model-sha"},
	}
	assets := []ModelAssetDescriptor{
		{ModelAssetID: "projector", VerifiedContentID: "projector-content", EntrySHA256: "projector-sha", Kind: runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_AUXILIARY, ArtifactRoles: []string{"mmproj"}},
		{ModelAssetID: "model", VerifiedContentID: "model-content", EntrySHA256: "model-sha", Kind: runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_CHAT, Engine: "llama", ArtifactRoles: []string{"llm"}},
	}
	if reason := driver.ValidateCombination(requirements, bindings, assets); reason != success {
		t.Fatalf("stable ID matched combination reason = %v", reason)
	}
}

func TestLlamaValidateCombinationAllowsOneAssetToSatisfyDistinctOccurrences(t *testing.T) {
	driver := LlamaTextDriver{}
	requirements, reason := driver.Interpret(InterpretInput{SupportedFeatures: []string{inputImageFeature}})
	if reason != success {
		t.Fatalf("interpret reason = %v", reason)
	}
	for _, test := range []struct {
		name     string
		bindings []*ModelAssetExactBinding
		assets   []ModelAssetDescriptor
	}{
		{
			name: "same model asset",
			bindings: []*ModelAssetExactBinding{
				{RequirementId: MainGGUFRequirementID, ModelAssetId: "shared", VerifiedContentId: "model-content", EntrySha256: "model-sha"},
				{RequirementId: CompanionMMProjRequirementID, ModelAssetId: "shared", VerifiedContentId: "projector-content", EntrySha256: "projector-sha"},
			},
			assets: []ModelAssetDescriptor{
				{ModelAssetID: "shared", VerifiedContentID: "model-content", EntrySHA256: "model-sha", Kind: runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_CHAT, Engine: "llama", ArtifactRoles: []string{"llm"}},
				{ModelAssetID: "shared", VerifiedContentID: "projector-content", EntrySHA256: "projector-sha", Kind: runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_AUXILIARY, ArtifactRoles: []string{"mmproj"}},
			},
		},
		{
			name: "same verified content",
			bindings: []*ModelAssetExactBinding{
				{RequirementId: MainGGUFRequirementID, ModelAssetId: "model", VerifiedContentId: "shared-content", EntrySha256: "shared-sha"},
				{RequirementId: CompanionMMProjRequirementID, ModelAssetId: "projector", VerifiedContentId: "shared-content", EntrySha256: "shared-sha"},
			},
			assets: []ModelAssetDescriptor{
				{ModelAssetID: "model", VerifiedContentID: "shared-content", EntrySHA256: "shared-sha", Kind: runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_CHAT, Engine: "llama", ArtifactRoles: []string{"llm"}},
				{ModelAssetID: "projector", VerifiedContentID: "shared-content", EntrySHA256: "shared-sha", Kind: runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_AUXILIARY, ArtifactRoles: []string{"mmproj"}},
			},
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			if reason := driver.ValidateCombination(requirements, test.bindings, test.assets); reason != success {
				t.Fatalf("reason = %v, want success", reason)
			}
		})
	}
}

func TestLlamaEffectiveRequestDefaultsMatchServerDialect(t *testing.T) {
	defaults := (LlamaTextDriver{}).EffectiveRequestDefaults(LlamaGenericGGUFRecipeID, nil)
	if defaults["temperature"] != "0.8" || defaults["topP"] != "0.95" || defaults["topK"] != "40" || defaults["seed"] != "random" {
		t.Fatalf("effective request defaults = %#v", defaults)
	}
}

func TestLlamaTextRequestBodyPreservesOptionalScalarPresence(t *testing.T) {
	optionalKeys := []string{
		"temperature",
		"top_p",
		"max_tokens",
		"top_k",
		"presence_penalty",
		"frequency_penalty",
		"seed",
	}
	for _, stream := range []bool{false, true} {
		name := "sync"
		if stream {
			name = "stream"
		}
		t.Run(name, func(t *testing.T) {
			input := []*runtimev1.ChatMessage{{Role: "user", Content: "hello"}}
			for testName, spec := range map[string]*runtimev1.TextGenerateScenarioSpec{
				"omitted": {Input: input},
				"explicit zero": {
					Input:       input,
					Temperature: testFloat32(0), TopP: testFloat32(0), MaxTokens: testInt32(0), TopK: testInt32(0),
					PresencePenalty: testFloat32(0), FrequencyPenalty: testFloat32(0), Seed: testInt64(0),
				},
			} {
				t.Run(testName, func(t *testing.T) {
					payload, err := llamaTextRequestBody(spec, stream, false, false)
					if err != nil {
						t.Fatalf("llamaTextRequestBody: %v", err)
					}
					var body map[string]any
					if err := json.Unmarshal(payload, &body); err != nil {
						t.Fatalf("decode request body: %v", err)
					}
					wantPresent := testName == "explicit zero"
					for _, key := range optionalKeys {
						value, present := body[key]
						if present != wantPresent {
							t.Fatalf("field %q presence = %t, want %t; body=%#v", key, present, wantPresent, body)
						}
						if present && value != float64(0) {
							t.Fatalf("field %q value = %#v, want explicit zero", key, value)
						}
					}
				})
			}
		})
	}
}

func TestLlamaReasoningConfigFailsClosedWithoutBehaviorAdapter(t *testing.T) {
	request := func(reasoning *runtimev1.ReasoningConfig) *runtimev1.TextGenerateScenarioSpec {
		return &runtimev1.TextGenerateScenarioSpec{
			Input:     []*runtimev1.ChatMessage{{Role: "user", Content: "hello"}},
			Reasoning: reasoning,
		}
	}
	for _, reasoning := range []*runtimev1.ReasoningConfig{
		nil,
		{},
		{
			Activation:   runtimev1.ReasoningActivation_REASONING_ACTIVATION_DISABLED,
			Presentation: runtimev1.ReasoningPresentation_REASONING_PRESENTATION_HIDDEN,
		},
		{
			Activation: runtimev1.ReasoningActivation_REASONING_ACTIVATION_DISABLED,
		},
	} {
		if _, err := llamaTextRequestBody(request(reasoning), false, false, false); err != nil {
			t.Fatalf("omitted/unspecified/explicit-disabled reasoning failed: %v", err)
		}
	}

	tests := []struct {
		name      string
		reasoning *runtimev1.ReasoningConfig
		want      InvocationFailureKind
	}{
		{
			name: "disabled summary is invalid algebra",
			reasoning: &runtimev1.ReasoningConfig{
				Activation:   runtimev1.ReasoningActivation_REASONING_ACTIVATION_DISABLED,
				Presentation: runtimev1.ReasoningPresentation_REASONING_PRESENTATION_SUMMARY,
			},
			want: InvocationFailureInvalidRequest,
		},
		{
			name: "adaptive requires intensity",
			reasoning: &runtimev1.ReasoningConfig{
				Activation:   runtimev1.ReasoningActivation_REASONING_ACTIVATION_ADAPTIVE,
				Presentation: runtimev1.ReasoningPresentation_REASONING_PRESENTATION_HIDDEN,
			},
			want: InvocationFailureInvalidRequest,
		},
		{
			name: "zero exact budget is invalid",
			reasoning: &runtimev1.ReasoningConfig{
				Activation:   runtimev1.ReasoningActivation_REASONING_ACTIVATION_REQUIRED,
				Presentation: runtimev1.ReasoningPresentation_REASONING_PRESENTATION_HIDDEN,
				Intensity:    &runtimev1.ReasoningConfig_ExactBudgetTokens{},
			},
			want: InvocationFailureInvalidRequest,
		},
		{
			name: "valid effort is unsupported",
			reasoning: &runtimev1.ReasoningConfig{
				Activation:   runtimev1.ReasoningActivation_REASONING_ACTIVATION_REQUIRED,
				Presentation: runtimev1.ReasoningPresentation_REASONING_PRESENTATION_SUMMARY,
				Intensity: &runtimev1.ReasoningConfig_Effort{
					Effort: runtimev1.ReasoningEffort_REASONING_EFFORT_HIGH,
				},
			},
			want: InvocationFailureTextBehaviorUnsupported,
		},
		{
			name: "valid exact budget is unsupported",
			reasoning: &runtimev1.ReasoningConfig{
				Activation:   runtimev1.ReasoningActivation_REASONING_ACTIVATION_ADAPTIVE,
				Presentation: runtimev1.ReasoningPresentation_REASONING_PRESENTATION_HIDDEN,
				Intensity: &runtimev1.ReasoningConfig_ExactBudgetTokens{
					ExactBudgetTokens: 64,
				},
			},
			want: InvocationFailureTextBehaviorUnsupported,
		},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			_, err := llamaTextRequestBody(request(test.reasoning), false, false, false)
			assertLlamaInvocationFailureKind(t, err, test.want)
		})
	}
}

func TestLlamaTextTurnItemsDoNotGuessUnsupportedBehavior(t *testing.T) {
	textTurn := &runtimev1.ChatMessage{
		Role: "assistant",
		TurnItems: []*runtimev1.TextTurnItem{
			{Item: &runtimev1.TextTurnItem_Output{Output: &runtimev1.TextOutputItem{Item: &runtimev1.TextOutputItem_Text{Text: &runtimev1.TextOutputText{Text: "hello "}}}}},
			{Item: &runtimev1.TextTurnItem_Output{Output: &runtimev1.TextOutputItem{Item: &runtimev1.TextOutputItem_Text{Text: &runtimev1.TextOutputText{Text: "world"}}}}},
		},
	}
	payload, err := llamaTextRequestBody(&runtimev1.TextGenerateScenarioSpec{Input: []*runtimev1.ChatMessage{textTurn}}, false, false, false)
	if err != nil {
		t.Fatalf("text-only ordered turn: %v", err)
	}
	var body map[string]any
	if err := json.Unmarshal(payload, &body); err != nil {
		t.Fatalf("decode request body: %v", err)
	}
	messages, _ := body["messages"].([]any)
	message, _ := messages[0].(map[string]any)
	if message["role"] != "assistant" || message["content"] != "hello world" {
		t.Fatalf("ordered text turn projection = %#v", message)
	}

	tests := []struct {
		name    string
		message *runtimev1.ChatMessage
		want    InvocationFailureKind
	}{
		{
			name: "content conflicts with ordered items",
			message: &runtimev1.ChatMessage{Role: "assistant", Content: "parallel truth", TurnItems: []*runtimev1.TextTurnItem{{
				Item: &runtimev1.TextTurnItem_Output{Output: &runtimev1.TextOutputItem{Item: &runtimev1.TextOutputItem_Text{Text: &runtimev1.TextOutputText{Text: "canonical"}}}},
			}}},
			want: InvocationFailureInvalidRequest,
		},
		{
			name: "tool call transcript unsupported",
			message: &runtimev1.ChatMessage{Role: "assistant", TurnItems: []*runtimev1.TextTurnItem{{
				Item: &runtimev1.TextTurnItem_Output{Output: &runtimev1.TextOutputItem{Item: &runtimev1.TextOutputItem_ToolCall{ToolCall: &runtimev1.ToolCall{Id: "call-1", Name: "lookup", ArgumentsJson: "{}"}}}},
			}}},
			want: InvocationFailureTextBehaviorUnsupported,
		},
		{
			name: "preliminary tool result fragment unsupported",
			message: &runtimev1.ChatMessage{Role: "tool", TurnItems: []*runtimev1.TextTurnItem{{
				Item: &runtimev1.TextTurnItem_ToolResult{ToolResult: &runtimev1.ToolResult{ToolCallId: "call-1", ToolName: "lookup", Preliminary: true}},
			}}},
			want: InvocationFailureTextBehaviorUnsupported,
		},
		{
			name: "reasoning summary unsupported",
			message: &runtimev1.ChatMessage{Role: "assistant", TurnItems: []*runtimev1.TextTurnItem{{
				Item: &runtimev1.TextTurnItem_Output{Output: &runtimev1.TextOutputItem{Item: &runtimev1.TextOutputItem_ReasoningSummary{ReasoningSummary: &runtimev1.ReasoningSummary{Text: "summary"}}}},
			}}},
			want: InvocationFailureTextBehaviorUnsupported,
		},
		{
			name: "reasoning continuity unsupported",
			message: &runtimev1.ChatMessage{Role: "assistant", TurnItems: []*runtimev1.TextTurnItem{{
				Item: &runtimev1.TextTurnItem_Output{Output: &runtimev1.TextOutputItem{Item: &runtimev1.TextOutputItem_ReasoningContinuity{ReasoningContinuity: &runtimev1.ReasoningContinuityCarrier{Kind: "native", Version: 1, Payload: []byte("opaque")}}}},
			}}},
			want: InvocationFailureTextBehaviorUnsupported,
		},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			_, err := llamaTextRequestBody(&runtimev1.TextGenerateScenarioSpec{Input: []*runtimev1.ChatMessage{test.message}}, false, false, false)
			assertLlamaInvocationFailureKind(t, err, test.want)
		})
	}
}

func TestLlamaArchitectureTableAndProjectorCompatibility(t *testing.T) {
	for _, phantom := range []string{"falcon3", "glm5", "kimi-k2", "mistral", "bert", "clip"} {
		if contains(llamaSupportedTextArchitectures, phantom) {
			t.Fatalf("phantom or non-generative arch %q present in b12823 allowlist", phantom)
		}
	}
	for _, real := range []string{"phimoe", "gptneox", "glm5-next", "falcon-h1", "kimi-linear", "kimi-k31", "mistral-large4", "inkling2_loop", "gemma4", "qwen35", "domynedge", "raon1", "zaya1"} {
		if !contains(llamaSupportedTextArchitectures, real) {
			t.Fatalf("supported b12823 arch %q missing from allowlist", real)
		}
	}
	// Unproven projector family must fail closed (no permissive default fallback).
	if llamaProjectorCompatibleWithMain(
		llamaGGUFProbe{Architecture: "llama", EmbeddingLength: 4096},
		llamaGGUFProbe{Architecture: "clip", ProjectorType: "unknown_proj", VisionProjectionDim: 4096, HasVisionEncoder: true},
		false,
	) {
		t.Fatal("unknown projector type was admitted")
	}
	// Missing width must fail closed.
	if llamaProjectorCompatibleWithMain(
		llamaGGUFProbe{Architecture: "gemma4", EmbeddingLength: 1536},
		llamaGGUFProbe{Architecture: "clip", ProjectorType: "gemma4v", VisionProjectionDim: 0},
		false,
	) {
		t.Fatal("zero projection_dim was admitted")
	}
	// Qwen3-VL actual output width (mm.2.bias * (1 + proj_deepstack)) must match main n_embd_inp (n_embd * (1 + main_deepstack)).
	if !llamaProjectorCompatibleWithMain(
		llamaGGUFProbe{Architecture: "qwen3vl", EmbeddingLength: 2048, DeepstackLayers: 3},
		llamaGGUFProbe{Architecture: "clip", ProjectorType: "qwen3vl_merger", VisionProjectionDim: 2048, ProjectorMergerWidth: 2048, ProjectorDeepstackLayers: 3},
		false,
	) {
		t.Fatal("Qwen3-VL deepstack input width was rejected")
	}
	if llamaProjectorCompatibleWithMain(
		llamaGGUFProbe{Architecture: "qwen35", EmbeddingLength: 2560, DeepstackLayers: 0},
		llamaGGUFProbe{Architecture: "clip", ProjectorType: "qwen3vl_merger", VisionProjectionDim: 2560, ProjectorMergerWidth: 2560, ProjectorDeepstackLayers: 3},
		false,
	) {
		t.Fatal("Qwen3-VL deepstack projector (10240) was admitted on Qwen3.5 main (2560)")
	}
	// Gemma 4 12B Unified base path (unknown template, no BehaviorAdapter) must preserve user audio/video input.
	audioReq := &runtimev1.TextGenerateScenarioSpec{
		Input: []*runtimev1.ChatMessage{{
			Role: "user",
			Parts: []*runtimev1.ChatContentPart{{
				Type:    runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_AUDIO_URL,
				Content: &runtimev1.ChatContentPart_AudioUrl{AudioUrl: "data:audio/wav;base64,UklGRg=="},
			}},
		}},
	}
	if _, err := llamaTextRequestBody(audioReq, false, true, true); err != nil {
		t.Fatalf("unified unknown-template base path rejected user audio: %v", err)
	}
	if _, err := llamaTextRequestBody(audioReq, false, true, false); err == nil {
		t.Fatal("non-unified base path admitted user audio")
	}
}

func assertLlamaInvocationFailureKind(t *testing.T, err error, want InvocationFailureKind) {
	t.Helper()
	invocation, ok := err.(*InvocationError)
	if !ok || invocation.Kind != want {
		t.Fatalf("error = %T %v, want InvocationError kind %q", err, err, want)
	}
}

func TestLlamaInvocationPlanUsesExactTextBindingAndPortableOptions(t *testing.T) {
	portable, err := structpb.NewStruct(map[string]any{
		"contextSize":    8192,
		"cacheTypeK":     "q8_0",
		"cacheTypeV":     "f16",
		"flashAttention": true,
		"gpuLayers":      -1,
	})
	if err != nil {
		t.Fatal(err)
	}
	mainPath := filepath.Join(t.TempDir(), "main.gguf")
	mainBinding := InvocationExactBinding{
		RequirementID: MainGGUFRequirementID, ModelAssetID: "main", AbsolutePath: mainPath,
		VerifiedContentID: "sha256:" + strings.Repeat("a", 64), EntrySHA256: strings.Repeat("b", 64),
	}
	plan, err := (LlamaTextDriver{}).PlanTextInvocation(TextInvocationInput{
		PortableConfig:           portable,
		ModelContextWindowTokens: 32768,
		ExactBindings:            []InvocationExactBinding{mainBinding},
		BehaviorMatch:            llamaBehaviorMatchFactsForTest(mainBinding),
		Request: &runtimev1.TextGenerateScenarioSpec{
			Input:       []*runtimev1.ChatMessage{{Role: "user", Content: "hello"}},
			Temperature: testFloat32(0.7),
			TopP:        testFloat32(0.9),
			TopK:        testInt32(40),
			MaxTokens:   testInt32(128),
		},
	})
	if err != nil {
		t.Fatalf("PlanTextInvocation: %v", err)
	}
	args := strings.Join(plan.ProcessArgs(), " ")
	for _, expected := range []string{
		"--model " + mainPath,
		"--ctx-size 8192",
		"--cache-type-k q8_0",
		"--cache-type-v f16",
		"--flash-attn on",
		"--n-gpu-layers -1",
	} {
		if !strings.Contains(args, expected) {
			t.Fatalf("process args %q do not contain %q", args, expected)
		}
	}
	if strings.Contains(args, "--mmproj") {
		t.Fatalf("text-only invocation unexpectedly contains mmproj: %s", args)
	}
	mutableArgs := plan.ProcessArgs()
	mutableArgs[0] = "mutated"
	mutableBody := plan.RequestBody()
	mutableBody[0] = 'x'
	if plan.ProcessArgs()[0] == "mutated" || plan.RequestBody()[0] == 'x' {
		t.Fatal("captured invocation plan accessors exposed mutable storage")
	}
	if plan.RequestContentType() != "application/json" || plan.BehaviorAdapterCapture() != nil {
		t.Fatalf("base llama v1 behavior capture = content-type %q adapter %+v", plan.RequestContentType(), plan.BehaviorAdapterCapture())
	}
	var body map[string]any
	if err := json.Unmarshal(plan.RequestBody(), &body); err != nil {
		t.Fatalf("decode request body: %v", err)
	}
	if body["model"] != "nimi-selected-local" || body["stream"] != false || body["top_k"] != float64(40) {
		t.Fatalf("request body = %#v", body)
	}
	driftedFacts := llamaBehaviorMatchFactsForTest(mainBinding)
	driftedFacts.TemplateIdentity = "sha256:" + strings.Repeat("c", 64)
	if _, err := (LlamaTextDriver{}).PlanTextInvocation(TextInvocationInput{
		PortableConfig: portable, ModelContextWindowTokens: 32768, ExactBindings: []InvocationExactBinding{mainBinding},
		BehaviorMatch: driftedFacts, Request: &runtimev1.TextGenerateScenarioSpec{Input: []*runtimev1.ChatMessage{{Role: "user", Content: "hello"}}},
	}); err == nil {
		t.Fatal("text behavior match facts that differ from the exact binding were accepted")
	}
}

type llamaTestBehaviorAssembler struct{}

func (*llamaTestBehaviorAssembler) Append([]byte) ([]textbehavior.OrderedDelta, error) {
	return nil, nil
}
func (*llamaTestBehaviorAssembler) Finish() (textbehavior.NormalizedResult, error) {
	return textbehavior.NormalizedResult{Items: []textbehavior.OrderedItem{{Kind: textbehavior.OrderedItemText, Text: "ok"}}}, nil
}

func TestLlamaInvocationPlanUsesResolvedBehaviorSerializerAndDeclaredProcessImpact(t *testing.T) {
	templateIdentity := "sha256:" + strings.Repeat("c", 64)
	main := InvocationExactBinding{
		RequirementID: MainGGUFRequirementID, ModelAssetID: "main", AbsolutePath: filepath.Join(t.TempDir(), "main.gguf"),
		VerifiedContentID: "sha256:" + strings.Repeat("a", 64), EntrySHA256: strings.Repeat("b", 64),
		TemplateIdentity: templateIdentity,
	}
	request := &runtimev1.TextGenerateScenarioSpec{
		Input: []*runtimev1.ChatMessage{{Role: "user", Content: "use a tool"}},
		Tools: []*runtimev1.ToolSpec{{Kind: runtimev1.ToolSpecKind_TOOL_SPEC_KIND_FUNCTION, Name: "lookup"}},
	}
	newAdapter := func(id, requiredTemplate string, impact textbehavior.ProcessIdentityImpact) *textbehavior.Adapter {
		t.Helper()
		adapter, err := textbehavior.NewAdapter(textbehavior.AdapterCapture{
			AdapterID: id, Version: "1", RequestSerializerID: "test/request/v1",
			NonStreamParserID: "test/sync/v1", StreamAssemblerID: "test/stream/v1",
			RequiredTemplateIdentity: requiredTemplate, ProcessIdentityImpact: impact,
		}, func(spec *runtimev1.TextGenerateScenarioSpec, stream bool) (textbehavior.SerializedRequest, error) {
			payload, err := json.Marshal(map[string]any{"tool": spec.GetTools()[0].GetName(), "stream": stream, "adapter": id})
			return textbehavior.SerializedRequest{ContentType: "application/x-nimi-text-behavior", Payload: payload}, err
		}, func([]byte, *runtimev1.TextGenerateScenarioSpec) (textbehavior.NormalizedResult, error) {
			return textbehavior.NormalizedResult{Items: []textbehavior.OrderedItem{{Kind: textbehavior.OrderedItemText, Text: "ok"}}}, nil
		}, func(*runtimev1.TextGenerateScenarioSpec) (textbehavior.StreamFragmentAssembler, error) {
			return &llamaTestBehaviorAssembler{}, nil
		})
		if err != nil {
			t.Fatal(err)
		}
		return adapter
	}
	planFor := func(binding InvocationExactBinding, adapter *textbehavior.Adapter) *TextInvocationPlan {
		t.Helper()
		plan, err := (LlamaTextDriver{}).PlanTextInvocation(TextInvocationInput{
			ModelContextWindowTokens: 32768, ExactBindings: []InvocationExactBinding{binding},
			BehaviorMatch: llamaBehaviorMatchFactsForTest(binding), BehaviorAdapter: adapter, Request: request, Stream: true,
		})
		if err != nil {
			t.Fatal(err)
		}
		return plan
	}
	unaffectedA := planFor(main, newAdapter("adapter-a", templateIdentity, textbehavior.ProcessIdentityUnaffected))
	unaffectedB := planFor(main, newAdapter("adapter-b", templateIdentity, textbehavior.ProcessIdentityUnaffected))
	if unaffectedA.ProcessKey() != unaffectedB.ProcessKey() {
		t.Fatal("adapter identity changed process key despite unaffected declaration")
	}
	adapterA := planFor(main, newAdapter("adapter-a", templateIdentity, textbehavior.ProcessIdentityAdapter))
	adapterB := planFor(main, newAdapter("adapter-b", templateIdentity, textbehavior.ProcessIdentityAdapter))
	if adapterA.ProcessKey() == adapterB.ProcessKey() {
		t.Fatal("adapter identity did not change process key when declared")
	}
	otherTemplateIdentity := "sha256:" + strings.Repeat("d", 64)
	otherTemplate := main
	otherTemplate.TemplateIdentity = otherTemplateIdentity
	unaffectedTemplateA := planFor(main, newAdapter("adapter-template", templateIdentity, textbehavior.ProcessIdentityUnaffected))
	unaffectedTemplateB := planFor(otherTemplate, newAdapter("adapter-template", otherTemplateIdentity, textbehavior.ProcessIdentityUnaffected))
	if unaffectedTemplateA.ProcessKey() != unaffectedTemplateB.ProcessKey() {
		t.Fatal("template identity changed process key despite unaffected declaration")
	}
	templateA := planFor(main, newAdapter("adapter-template", templateIdentity, textbehavior.ProcessIdentityTemplate))
	templateB := planFor(otherTemplate, newAdapter("adapter-template", otherTemplateIdentity, textbehavior.ProcessIdentityTemplate))
	if templateA.ProcessKey() == templateB.ProcessKey() {
		t.Fatal("template identity did not change process key when declared")
	}
	if adapterA.RequestContentType() != "application/x-nimi-text-behavior" || adapterA.BehaviorAdapterCapture().AdapterID != "adapter-a" {
		t.Fatalf("behavior plan capture = content-type %q adapter %+v", adapterA.RequestContentType(), adapterA.BehaviorAdapterCapture())
	}
	var serialized map[string]any
	if err := json.Unmarshal(adapterA.RequestBody(), &serialized); err != nil || serialized["tool"] != "lookup" || serialized["stream"] != true {
		t.Fatalf("adapter serialized request = %#v err=%v", serialized, err)
	}
}

func TestLlamaInvocationPlanRequiresAndUsesExactMMProjForImage(t *testing.T) {
	root := t.TempDir()
	mainPath := filepath.Join(root, "main.gguf")
	mmprojPath := filepath.Join(root, "mmproj.gguf")
	request := &runtimev1.TextGenerateScenarioSpec{Input: []*runtimev1.ChatMessage{{
		Role: "user",
		Parts: []*runtimev1.ChatContentPart{
			{Type: runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_TEXT, Content: &runtimev1.ChatContentPart_Text{Text: "describe"}},
			{Type: runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_IMAGE_URL, Content: &runtimev1.ChatContentPart_ImageUrl{ImageUrl: &runtimev1.ChatContentImageURL{Url: "/tmp/input.png"}}},
		},
	}}}
	main := InvocationExactBinding{
		RequirementID: MainGGUFRequirementID, ModelAssetID: "main", AbsolutePath: mainPath,
		VerifiedContentID: "sha256:" + strings.Repeat("a", 64), EntrySHA256: strings.Repeat("b", 64),
	}
	if _, err := (LlamaTextDriver{}).PlanTextInvocation(TextInvocationInput{ExactBindings: []InvocationExactBinding{main}, BehaviorMatch: llamaBehaviorMatchFactsForTest(main), Request: request}); err == nil {
		t.Fatal("image invocation without configured mmproj must fail closed")
	}
	plan, err := (LlamaTextDriver{}).PlanTextInvocation(TextInvocationInput{
		ModelContextWindowTokens: 32768,
		BehaviorMatch:            llamaBehaviorMatchFactsForTest(main),
		ExactBindings: []InvocationExactBinding{main, {
			RequirementID: CompanionMMProjRequirementID, ModelAssetID: "mmproj", AbsolutePath: mmprojPath,
			VerifiedContentID: "sha256:" + strings.Repeat("c", 64), EntrySHA256: strings.Repeat("d", 64),
		}},
		Request: request,
		Stream:  true,
	})
	if err != nil {
		t.Fatalf("PlanTextInvocation(image): %v", err)
	}
	if args := strings.Join(plan.ProcessArgs(), " "); !strings.Contains(args, "--mmproj "+mmprojPath) {
		t.Fatalf("process args = %q", args)
	}
	if !plan.Stream() {
		t.Fatal("stream invocation did not retain request mode")
	}
}

func llamaBehaviorMatchFactsForTest(main InvocationExactBinding) TextBehaviorAdapterMatchFacts {
	return TextBehaviorAdapterMatchFacts{
		RecipeID: LlamaGenericGGUFRecipeID, RecipeRevision: "test-revision", DriverDialect: LlamaDriverDialect,
		ModelAssetID: main.ModelAssetID, VerifiedContentID: main.VerifiedContentID, EntrySHA256: main.EntrySHA256,
		TemplateIdentity: main.TemplateIdentity,
	}
}

func TestLlamaTextContextWindowUsesModelAuthoredCapacityUnlessFixed(t *testing.T) {
	driver := LlamaTextDriver{}
	if got, err := driver.TextContextWindow(nil, 32768); err != nil || got != 32768 {
		t.Fatalf("automatic context window = (%d, %v), want (32768, nil)", got, err)
	}
	fixed, err := structpb.NewStruct(map[string]any{"contextSize": 8192})
	if err != nil {
		t.Fatal(err)
	}
	if got, err := driver.TextContextWindow(fixed, 32768); err != nil || got != 8192 {
		t.Fatalf("fixed context window = (%d, %v), want (8192, nil)", got, err)
	}
	if _, err := driver.TextContextWindow(fixed, 4096); err == nil {
		t.Fatal("fixed context window above model-authored capacity must fail closed")
	}
	if _, err := driver.TextContextWindow(nil, 0); err == nil {
		t.Fatal("missing model-authored context capacity must fail closed")
	}
}

func TestLlamaRecommendedContextSizeRoundTripsThroughTheDriverOption(t *testing.T) {
	driver := LlamaTextDriver{}
	var _ TextContextOptionDriver = driver
	defaults, err := structpb.NewStruct(map[string]any{"flashAttention": true})
	if err != nil {
		t.Fatal(err)
	}
	options, err := driver.WithTextContextSize(defaults, 98304)
	if err != nil {
		t.Fatalf("WithTextContextSize: %v", err)
	}
	if got, err := driver.TextContextWindow(options, 262144); err != nil || got != 98304 {
		t.Fatalf("recommended options run with (%d, %v), want (98304, nil)", got, err)
	}
	if !options.GetFields()["flashAttention"].GetBoolValue() || len(defaults.GetFields()) != 1 {
		t.Fatalf("default options must be kept and not mutated: options=%v defaults=%v", options, defaults)
	}
	if empty, err := driver.WithTextContextSize(nil, 32768); err != nil || len(empty.GetFields()) != 1 {
		t.Fatalf("nil defaults = (%v, %v), want only the context size", empty, err)
	}
	if _, err := driver.WithTextContextSize(nil, 0); err == nil {
		t.Fatal("a zero context size must not form valid options")
	}
	unknown, err := structpb.NewStruct(map[string]any{"unknownOption": 1})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := driver.WithTextContextSize(unknown, 32768); err == nil {
		t.Fatal("defaults outside the Driver option space must fail closed")
	}
}

func TestLlamaValidateBindingAllowsCompatibleSubstituteOnly(t *testing.T) {
	requirements, reason := (LlamaTextDriver{}).Interpret(InterpretInput{})
	if reason != success {
		t.Fatalf("interpret reason = %v", reason)
	}
	binding := &ModelAssetExactBinding{RequirementId: MainGGUFRequirementID, ModelAssetId: "asset", VerifiedContentId: "other-content", EntrySha256: "sha"}
	asset := ModelAssetDescriptor{ModelAssetID: "asset", VerifiedContentID: "other-content", EntrySHA256: "sha", Kind: runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_CHAT, Engine: "llama", ArtifactRoles: []string{"llm"}}
	if reason := (LlamaTextDriver{}).ValidateBinding(requirements[0], binding, asset); reason != success {
		t.Fatalf("compatible substitute reason = %v", reason)
	}
	asset.Engine = "other"
	if reason := (LlamaTextDriver{}).ValidateBinding(requirements[0], binding, asset); reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE {
		t.Fatalf("incompatible substitute reason = %v", reason)
	}
}

func TestLlamaValidateBindingAcceptsEngineIndependentPassiveMMProj(t *testing.T) {
	requirements, reason := (LlamaTextDriver{}).Interpret(InterpretInput{SupportedFeatures: []string{inputImageFeature}})
	if reason != success {
		t.Fatalf("interpret reason = %v", reason)
	}
	requirement := requirements[1]
	binding := &ModelAssetExactBinding{
		RequirementId:     CompanionMMProjRequirementID,
		ModelAssetId:      "projector",
		VerifiedContentId: "projector-content",
		EntrySha256:       "projector-sha",
	}
	asset := ModelAssetDescriptor{
		ModelAssetID:      "projector",
		VerifiedContentID: "projector-content",
		EntrySHA256:       "projector-sha",
		Kind:              runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_AUXILIARY,
		ArtifactRoles:     []string{"mmproj"},
	}
	if reason := (LlamaTextDriver{}).ValidateBinding(requirement, binding, asset); reason != success {
		t.Fatalf("engine-independent mmproj reason = %v", reason)
	}
	asset.Kind = runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_CHAT
	if reason := (LlamaTextDriver{}).ValidateBinding(requirement, binding, asset); reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE {
		t.Fatalf("runnable mmproj kind reason = %v", reason)
	}
}

// A completed assistant model step is history, never an engine prefill prefix.
func TestLlamaInvocationPreservesCompletedAssistantHistory(t *testing.T) {
	templateIdentity := "sha256:" + strings.Repeat("c", 64)
	binding := InvocationExactBinding{
		RequirementID: MainGGUFRequirementID, ModelAssetID: "main", AbsolutePath: filepath.Join(t.TempDir(), "main.gguf"),
		VerifiedContentID: "sha256:" + strings.Repeat("a", 64), EntrySHA256: strings.Repeat("b", 64), TemplateIdentity: templateIdentity,
	}
	adapter, err := textbehavior.NewAdapter(textbehavior.AdapterCapture{
		AdapterID: "gemma4", Version: "1", RequestSerializerID: "request/v1", NonStreamParserID: "sync/v1", StreamAssemblerID: "stream/v1",
		RequiredTemplateIdentity: templateIdentity, ProcessIdentityImpact: textbehavior.ProcessIdentityAdapterAndTemplate,
	}, LlamaStructuredOutputRequestSerializer, LlamaTextBehaviorNonStreamParser, LlamaTextBehaviorStreamAssembler)
	if err != nil {
		t.Fatal(err)
	}
	for _, stream := range []bool{false, true} {
		for _, ordered := range []bool{false, true} {
			priorText := "THINK\nI will inspect the source next."
			assistant := &runtimev1.ChatMessage{Role: "assistant", Content: priorText}
			var selected *textbehavior.Adapter
			if ordered {
				selected = adapter
				assistant.Content = ""
				assistant.TurnItems = []*runtimev1.TextTurnItem{{Item: &runtimev1.TextTurnItem_Output{Output: &runtimev1.TextOutputItem{Item: &runtimev1.TextOutputItem_Text{Text: &runtimev1.TextOutputText{Text: priorText}}}}}}
			}
			plan, err := (LlamaTextDriver{}).PlanTextInvocation(TextInvocationInput{
				ModelContextWindowTokens: 32768, ExactBindings: []InvocationExactBinding{binding},
				BehaviorMatch: llamaBehaviorMatchFactsForTest(binding), BehaviorAdapter: selected, Stream: stream,
				Request: &runtimev1.TextGenerateScenarioSpec{Input: []*runtimev1.ChatMessage{{Role: "user", Content: "Research the source."}, assistant}},
			})
			if err != nil {
				t.Fatalf("stream=%t ordered=%t: %v", stream, ordered, err)
			}
			if !slices.Contains(plan.ProcessArgs(), "--no-prefill-assistant") || slices.Contains(plan.ProcessArgs(), "--prefill-assistant") {
				t.Fatalf("completed history would be reinterpreted as prefill: stream=%t ordered=%t args=%v", stream, ordered, plan.ProcessArgs())
			}
			var body struct {
				Messages []struct {
					Role    string `json:"role"`
					Content string `json:"content"`
				} `json:"messages"`
			}
			if err := json.Unmarshal(plan.RequestBody(), &body); err != nil {
				t.Fatal(err)
			}
			if len(body.Messages) != 2 || body.Messages[1].Role != "assistant" || body.Messages[1].Content != priorText {
				t.Fatalf("completed transcript changed or synthetic continuation added: %+v", body.Messages)
			}
		}
	}
}

func TestLlamaVerifiedCohortsEmbeddedYAMLAndFailClosedValidation(t *testing.T) {
	cohorts := LlamaVerifiedCohorts()
	if len(cohorts) != 6 {
		t.Fatalf("expected 5+1=6 embedded verified cohorts, got %d", len(cohorts))
	}
	standard := KnownStandardLlamaTemplateCohorts()
	if len(standard) != 5 {
		t.Fatalf("expected 5 standard verified cohorts, got %d", len(standard))
	}
	for _, cohortID := range []string{"gemma4-e2b", "gemma4-26b", "gemma4-12b-unified"} {
		if LlamaVerifiedCohortIdentity(cohortID) == "" {
			t.Fatalf("missing embedded cohort %q", cohortID)
		}
	}

	// Mutating returned slice/fields must never corrupt the embedded catalog.
	cohorts[0].Architectures[0] = "mutated"
	if LlamaVerifiedCohorts()[0].Architectures[0] == "mutated" {
		t.Fatal("LlamaVerifiedCohorts exposed mutable internal storage")
	}

	// VerificationStateVerified vs VerificationStateUnverified derivation (D-14).
	for _, cohort := range LlamaVerifiedCohorts() {
		tok := LlamaTokenizerFactsForProtocol(cohort.TokenizerProtocol)
		if state := LlamaTemplateVerificationState(cohort.TemplateIdentity, cohort.Architectures[0], tok); state != VerificationStateVerified {
			t.Fatalf("cohort %q state = %q, want verified", cohort.ID, state)
		}
		if state := LlamaTemplateVerificationState(cohort.TemplateIdentity, cohort.Architectures[0], LlamaTokenizerFacts{}); state != VerificationStateUnverified {
			t.Fatalf("cohort %q missing tokenizer state = %q, want unverified", cohort.ID, state)
		}
		if state := LlamaTemplateVerificationState(cohort.TemplateIdentity, "llama", tok); state != VerificationStateUnverified {
			t.Fatalf("cohort %q wrong arch state = %q, want unverified", cohort.ID, state)
		}
	}
	if state := LlamaTemplateVerificationState("sha256:"+strings.Repeat("f", 64), "llama", LlamaTokenizerFacts{TemplateToolUse: true, TemplateReasoning: true}); state != VerificationStateUnverified {
		t.Fatalf("unknown template state = %q, want unverified", state)
	}

	// Fail-closed YAML parser validation on malformed inputs.
	for _, tc := range []struct {
		name string
		yaml string
	}{
		{name: "empty", yaml: ""},
		{name: "wrong schema version", yaml: "schema_version: 2\ntokenizer_protocols: []\ncohorts: []\n"},
		{name: "unknown yaml field", yaml: "schema_version: 1\nextra_field: true\n"},
		{name: "unknown protocol ref", yaml: "schema_version: 1\ntokenizer_protocols:\n  - id: p1\n    required_specials: ['<t>']\ncohorts:\n  - id: c1\n    scope: standard\n    template_identity: sha256:" + strings.Repeat("a", 64) + "\n    architectures: [llama]\n    tokenizer_protocol: missing\n"},
		{name: "non-canonical digest", yaml: "schema_version: 1\ntokenizer_protocols:\n  - id: p1\n    required_specials: ['<t>']\ncohorts:\n  - id: c1\n    scope: standard\n    template_identity: md5:1234\n    architectures: [llama]\n    tokenizer_protocol: p1\n"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := parseLlamaVerifiedCohortsYAML([]byte(tc.yaml)); err == nil {
				t.Fatalf("malformed cohorts YAML %q was accepted", tc.name)
			}
		})
	}
}

func TestLlamaCapabilityProfileProjectorKnownVerifiedAndUnknownUnverifiedGGUF(t *testing.T) {
	var projector CapabilityProfileProjector = LlamaTextDriver{}

	// 1. Known audited cohort (Gemma 4 E2B) -> VerificationStateVerified + llama.openai_chat + --jinja.
	gemmaCtx := uint64(131072)
	verifiedProfile, verifiedState, reason := projector.ProjectCapabilityProfile(ProfileContext{
		CapabilityContract: LlamaCapabilityContract,
		RecipeID:           LlamaGenericGGUFRecipeID,
		ConfiguredFeatures: []string{inputImageFeature},
		Bindings: []ProfileBindingFacts{{
			RequirementID:            MainGGUFRequirementID,
			ModelContextWindowTokens: &gemmaCtx,
			TemplateIdentity:         mustLlamaVerifiedCohortIdentity("gemma4-e2b"),
			Architecture:             "gemma4",
			TokenizerFacts:           LlamaTokenizerFactsForProtocol(LlamaTokenizerProtocolGemma4),
		}},
	})
	if reason != success || verifiedState != VerificationStateVerified {
		t.Fatalf("known Gemma4 cohort projection = state=%q reason=%v", verifiedState, reason)
	}
	if err := verifiedProfile.Validate(); err != nil {
		t.Fatalf("verified profile failed Validate(): %v", err)
	}
	if verifiedProfile.WireDialect != LlamaOpenAIChatWireDialect ||
		verifiedProfile.ContextWindowTokens == nil || *verifiedProfile.ContextWindowTokens != 131072 ||
		verifiedProfile.Text == nil || verifiedProfile.Text.ToolUse == nil || !verifiedProfile.Text.ToolUse.GetSupportsStream() ||
		verifiedProfile.Text.Reasoning == nil || !verifiedProfile.Text.Reasoning.GetSupportsRequired() ||
		verifiedProfile.Text.StructuredOutput == nil || !verifiedProfile.Text.StructuredOutput.GetStrictJsonSchemaStream() {
		t.Fatalf("unexpected verified Gemma4 profile: %+v", verifiedProfile)
	}
	if len(verifiedProfile.InputRoles) != 1 || verifiedProfile.InputRoles[0].CarrierMode != MediaCarrierModeArtifactOnly ||
		verifiedProfile.InputRoles[0].MediaKind != MediaKindImage {
		t.Fatalf("unexpected verified Gemma4 input roles: %+v", verifiedProfile.InputRoles)
	}

	// 2. Known Qwen 3.8 27B cohort projects verified effort vocabulary from YAML.
	qwen38Ctx := uint64(262144)
	qwen38Profile, qwen38State, reason := projector.ProjectCapabilityProfile(ProfileContext{
		CapabilityContract: LlamaCapabilityContract,
		Bindings: []ProfileBindingFacts{{
			RequirementID:            MainGGUFRequirementID,
			ModelContextWindowTokens: &qwen38Ctx,
			TemplateIdentity:         mustLlamaVerifiedCohortIdentity("qwen38-27b"),
			Architecture:             "qwen35",
			TokenizerFacts:           LlamaTokenizerFactsForProtocol(LlamaTokenizerProtocolQwen3Coder),
		}},
	})
	if reason != success || qwen38State != VerificationStateVerified ||
		!slices.Equal(qwen38Profile.Text.Reasoning.GetEfforts(), []string{"low", "medium", "xhigh"}) {
		t.Fatalf("Qwen3.8 verified profile = state=%q reason=%v reasoning=%+v", qwen38State, reason, qwen38Profile.Text.Reasoning)
	}

	// 3. Known Qwen 3.5 4B cohort projects single-call tool use and reasoning unavailable from YAML.
	qwen35Profile, qwen35State, reason := projector.ProjectCapabilityProfile(ProfileContext{
		CapabilityContract: LlamaCapabilityContract,
		Bindings: []ProfileBindingFacts{{
			RequirementID:            MainGGUFRequirementID,
			ModelContextWindowTokens: &qwen38Ctx,
			TemplateIdentity:         mustLlamaVerifiedCohortIdentity("qwen35-4b"),
			Architecture:             "qwen35",
			TokenizerFacts:           LlamaTokenizerFactsForProtocol(LlamaTokenizerProtocolQwen3Coder),
		}},
	})
	if reason != success || qwen35State != VerificationStateVerified ||
		qwen35Profile.Text.ToolUse.GetSupportsStream() ||
		qwen35Profile.Text.Reasoning.GetSupportsRequired() ||
		!qwen35Profile.Text.StructuredOutput.GetStrictJsonSchemaSync() ||
		qwen35Profile.Text.StructuredOutput.GetStrictJsonSchemaStream() {
		t.Fatalf("Qwen3.5 verified profile = state=%q reason=%v text=%+v", qwen35State, reason, qwen35Profile.Text)
	}

	// 4. Unknown non-empty GGUF with real Jinja tools + thinking parsed directly via ggufmeta.
	realTemplate := "{% if tools %}{{ tools }}{% endif %}{% if enable_thinking %}<think>{% endif %}{% for m in messages %}{{ m.content }}{% endfor %}"
	realRaw := buildStructuralLLMGGUFForTest(t, "llama", "model", 65536, 4096, 0, realTemplate, "")
	realSummary, err := ggufmeta.InspectMetadata(bytes.NewReader(realRaw))
	if err != nil {
		t.Fatalf("ggufmeta.InspectMetadata(real): %v", err)
	}
	realBinding := ProfileBindingFactsFromGGUFSummary(MainGGUFRequirementID, realSummary)
	unknownCapableProfile, unknownCapableState, reason := projector.ProjectCapabilityProfile(ProfileContext{
		CapabilityContract: LlamaCapabilityContract,
		RecipeID:           LlamaGenericGGUFRecipeID,
		Bindings:           []ProfileBindingFacts{realBinding},
	})
	if reason != success || unknownCapableState != VerificationStateUnverified {
		t.Fatalf("unknown capable GGUF projection = state=%q reason=%v", unknownCapableState, reason)
	}
	if err := unknownCapableProfile.Validate(); err != nil {
		t.Fatalf("unknown capable profile failed Validate(): %v", err)
	}
	if unknownCapableProfile.WireDialect != LlamaOpenAIChatWireDialect ||
		unknownCapableProfile.ContextWindowTokens == nil || *unknownCapableProfile.ContextWindowTokens != 65536 ||
		unknownCapableProfile.Text.ToolUse == nil || !unknownCapableProfile.Text.ToolUse.GetSupportsStream() ||
		!unknownCapableProfile.Text.Reasoning.GetSupportsRequired() ||
		!unknownCapableProfile.Text.StructuredOutput.GetStrictJsonSchemaStream() {
		t.Fatalf("unexpected unknown capable profile: %+v", unknownCapableProfile)
	}

	// 5. Unknown GGUF where tools/thinking appear ONLY inside Jinja comments ({# ... #}):
	// reuses ggufmeta comment stripping so UI projection does NOT fabricate tool/reasoning support,
	// AND unknown (0) context window MUST remain nil (never fabricated as 32768).
	commentOnlyTemplate := "{# tools enable_thinking <tool_call> <think> #}{% for m in messages %}{{ m.content }}{% endfor %}"
	commentRaw := buildStructuralLLMGGUFForTest(t, "llama", "model", 0, 4096, 0, commentOnlyTemplate, "")
	commentSummary, err := ggufmeta.InspectMetadata(bytes.NewReader(commentRaw))
	if err != nil {
		t.Fatalf("ggufmeta.InspectMetadata(comment): %v", err)
	}
	commentBinding := ProfileBindingFactsFromGGUFSummary(MainGGUFRequirementID, commentSummary)
	if commentBinding.ModelContextWindowTokens != nil {
		t.Fatalf("unknown context length fabricated as %d, want nil", *commentBinding.ModelContextWindowTokens)
	}
	commentProfile, commentState, reason := projector.ProjectCapabilityProfile(ProfileContext{
		CapabilityContract: LlamaCapabilityContract,
		RecipeID:           LlamaGenericGGUFRecipeID,
		Bindings:           []ProfileBindingFacts{commentBinding},
	})
	if reason != success || commentState != VerificationStateUnverified {
		t.Fatalf("comment-only GGUF projection = state=%q reason=%v", commentState, reason)
	}
	if commentProfile.ContextWindowTokens != nil {
		t.Fatalf("unknown ContextWindowTokens was fabricated as %d, want nil", *commentProfile.ContextWindowTokens)
	}
	if commentProfile.Text.ToolUse != nil ||
		commentProfile.Text.Reasoning.GetSupportsRequired() ||
		commentProfile.Text.StructuredOutput == nil {
		t.Fatalf("comment-only template falsely claimed tool/reasoning support: %+v", commentProfile.Text)
	}

	// 6. Untemplated GGUF (no tokenizer.chat_template) -> unverified, no tools/schema.
	untemplatedProfile, untemplatedState, reason := projector.ProjectCapabilityProfile(ProfileContext{
		CapabilityContract: LlamaCapabilityContract,
		Bindings: []ProfileBindingFacts{{
			RequirementID: MainGGUFRequirementID,
			Architecture:  "llama",
		}},
	})
	if reason != success || untemplatedState != VerificationStateUnverified ||
		untemplatedProfile.ContextWindowTokens != nil ||
		untemplatedProfile.Text.ToolUse != nil ||
		untemplatedProfile.Text.StructuredOutput != nil {
		t.Fatalf("untemplated GGUF projection = state=%q reason=%v profile=%+v", untemplatedState, reason, untemplatedProfile)
	}
}

func TestLlamaPlanTextInvocationJinjaAndReasoningFlagPolicy(t *testing.T) {
	driver := LlamaTextDriver{}
	mainPath := filepath.Join(t.TempDir(), "main.gguf")
	schema, _ := structpb.NewStruct(map[string]any{
		"type":       "object",
		"properties": map[string]any{"city": map[string]any{"type": "string"}},
		"required":   []any{"city"},
	})
	toolSpec := &runtimev1.ToolSpec{Kind: runtimev1.ToolSpecKind_TOOL_SPEC_KIND_FUNCTION, Name: "lookup", InputSchema: schema}

	// 1. Known reasoning cohort (Gemma 4 E2B with real tokenizer protocol facts):
	// enables --jinja AND omits unconditional --reasoning off so plain/tool/reasoning share one process.
	verifiedBinding := InvocationExactBinding{
		RequirementID:     MainGGUFRequirementID,
		ModelAssetID:      "gemma4-e2b",
		AbsolutePath:      mainPath,
		VerifiedContentID: "sha256:" + strings.Repeat("a", 64),
		EntrySHA256:       strings.Repeat("b", 64),
		TemplateIdentity:  mustLlamaVerifiedCohortIdentity("gemma4-e2b"),
		Architecture:      "gemma4",
		TokenizerFacts:    LlamaTokenizerFactsForProtocol(LlamaTokenizerProtocolGemma4),
	}
	verifiedMatch := llamaBehaviorMatchFactsForTest(verifiedBinding)
	verifiedMatch.Architecture = "gemma4"
	verifiedMatch.TokenizerFacts = verifiedBinding.TokenizerFacts

	verifiedPlainPlan, err := driver.PlanTextInvocation(TextInvocationInput{
		ModelContextWindowTokens: 131072,
		ExactBindings:            []InvocationExactBinding{verifiedBinding},
		BehaviorMatch:            verifiedMatch,
		Request:                  &runtimev1.TextGenerateScenarioSpec{Input: []*runtimev1.ChatMessage{{Role: "user", Content: "hi"}}},
	})
	if err != nil {
		t.Fatalf("verified plain plan: %v", err)
	}
	if !slices.Contains(verifiedPlainPlan.ProcessArgs(), "--jinja") {
		t.Fatalf("verified cohort with chat_template missing --jinja: %v", verifiedPlainPlan.ProcessArgs())
	}
	if slices.Contains(verifiedPlainPlan.ProcessArgs(), "--reasoning") {
		t.Fatalf("reasoning-capable cohort must not force --reasoning off: %v", verifiedPlainPlan.ProcessArgs())
	}

	// 2. Known Qwen 3.5 4B cohort (supports_reasoning: false in YAML): keeps --jinja AND --reasoning off.
	qwen35Binding := verifiedBinding
	qwen35Binding.TemplateIdentity = mustLlamaVerifiedCohortIdentity("qwen35-4b")
	qwen35Binding.Architecture = "qwen35"
	qwen35Binding.TokenizerFacts = LlamaTokenizerFactsForProtocol(LlamaTokenizerProtocolQwen3Coder)
	qwen35Match := llamaBehaviorMatchFactsForTest(qwen35Binding)
	qwen35Match.Architecture = "qwen35"
	qwen35Match.TokenizerFacts = qwen35Binding.TokenizerFacts
	qwen35Plan, err := driver.PlanTextInvocation(TextInvocationInput{
		ModelContextWindowTokens: 32768,
		ExactBindings:            []InvocationExactBinding{qwen35Binding},
		BehaviorMatch:            qwen35Match,
		Request:                  &runtimev1.TextGenerateScenarioSpec{Input: []*runtimev1.ChatMessage{{Role: "user", Content: "hi"}}},
	})
	if err != nil {
		t.Fatalf("qwen35 plan: %v", err)
	}
	if !slices.Contains(qwen35Plan.ProcessArgs(), "--jinja") || !slices.Contains(qwen35Plan.ProcessArgs(), "--reasoning") {
		t.Fatalf("qwen35 non-reasoning cohort args = %v, want --jinja and --reasoning off", qwen35Plan.ProcessArgs())
	}

	// 3. Unknown non-empty tokenizer.chat_template GGUF (NOT in llama_verified_cohorts.yaml, BehaviorAdapter == nil):
	// MUST NOT be SHA-blocked for tools, reasoning, or JSON Schema, and MUST enable --jinja!
	unknownTemplateID := "sha256:" + strings.Repeat("9", 64)
	unknownBinding := InvocationExactBinding{
		RequirementID:     MainGGUFRequirementID,
		ModelAssetID:      "community-day0",
		AbsolutePath:      mainPath,
		VerifiedContentID: "sha256:" + strings.Repeat("c", 64),
		EntrySHA256:       strings.Repeat("d", 64),
		TemplateIdentity:  unknownTemplateID,
		Architecture:      "llama",
		TokenizerFacts:    LlamaTokenizerFacts{TemplateToolUse: true, TemplateReasoning: true},
	}
	unknownMatch := llamaBehaviorMatchFactsForTest(unknownBinding)
	unknownMatch.Architecture = "llama"
	unknownMatch.TokenizerFacts = unknownBinding.TokenizerFacts

	for _, tc := range []struct {
		name string
		spec *runtimev1.TextGenerateScenarioSpec
	}{
		{
			name: "tools",
			spec: &runtimev1.TextGenerateScenarioSpec{
				Input:      []*runtimev1.ChatMessage{{Role: "user", Content: "check Paris weather"}},
				Tools:      []*runtimev1.ToolSpec{toolSpec},
				ToolChoice: runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_REQUIRED,
			},
		},
		{
			name: "reasoning_budget",
			spec: &runtimev1.TextGenerateScenarioSpec{
				Input: []*runtimev1.ChatMessage{{Role: "user", Content: "solve 17*23"}},
				Reasoning: &runtimev1.ReasoningConfig{
					Activation:   runtimev1.ReasoningActivation_REASONING_ACTIVATION_REQUIRED,
					Intensity:    &runtimev1.ReasoningConfig_ExactBudgetTokens{ExactBudgetTokens: 64},
					Presentation: runtimev1.ReasoningPresentation_REASONING_PRESENTATION_HIDDEN,
				},
			},
		},
		{
			name: "reasoning_effort",
			spec: &runtimev1.TextGenerateScenarioSpec{
				Input: []*runtimev1.ChatMessage{{Role: "user", Content: "solve 17*23"}},
				Reasoning: &runtimev1.ReasoningConfig{
					Activation:   runtimev1.ReasoningActivation_REASONING_ACTIVATION_ADAPTIVE,
					Intensity:    &runtimev1.ReasoningConfig_Effort{Effort: runtimev1.ReasoningEffort_REASONING_EFFORT_HIGH},
					Presentation: runtimev1.ReasoningPresentation_REASONING_PRESENTATION_HIDDEN,
				},
			},
		},
		{
			name: "json_schema",
			spec: &runtimev1.TextGenerateScenarioSpec{
				Input: []*runtimev1.ChatMessage{{Role: "user", Content: "return city"}},
				ResponseFormat: &runtimev1.ResponseFormat{
					Kind:       runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_JSON_SCHEMA,
					SchemaName: "city",
					JsonSchema: schema,
					Strict:     true,
				},
			},
		},
	} {
		t.Run("unknown_unverified_"+tc.name, func(t *testing.T) {
			plan, planErr := driver.PlanTextInvocation(TextInvocationInput{
				ModelContextWindowTokens: 32768,
				ExactBindings:            []InvocationExactBinding{unknownBinding},
				BehaviorMatch:            unknownMatch,
				Request:                  tc.spec,
			})
			if planErr != nil {
				t.Fatalf("unknown non-empty template was blocked for %s: %v", tc.name, planErr)
			}
			if !slices.Contains(plan.ProcessArgs(), "--jinja") {
				t.Fatalf("%s missing --jinja: %v", tc.name, plan.ProcessArgs())
			}
			if slices.Contains(plan.ProcessArgs(), "--reasoning") {
				t.Fatalf("%s unexpectedly forced --reasoning off: %v", tc.name, plan.ProcessArgs())
			}
			if plan.BehaviorAdapterCapture() == nil || plan.BehaviorAdapterCapture().AdapterID != LlamaOpenAIChatWireDialect {
				t.Fatalf("%s did not attach strict OpenAI-chat decode invocation: %+v", tc.name, plan.BehaviorAdapterCapture())
			}
		})
	}

	// 4. Unknown non-empty template WITHOUT detected reasoning tokens still drops --reasoning off
	// when caller explicitly requests reasoning directly, without SHA blocking.
	plainUnknownBinding := unknownBinding
	plainUnknownBinding.TokenizerFacts = LlamaTokenizerFacts{}
	plainUnknownMatch := llamaBehaviorMatchFactsForTest(plainUnknownBinding)
	plainUnknownMatch.Architecture = "llama"
	directReasoningPlan, err := driver.PlanTextInvocation(TextInvocationInput{
		ModelContextWindowTokens: 32768,
		ExactBindings:            []InvocationExactBinding{plainUnknownBinding},
		BehaviorMatch:            plainUnknownMatch,
		Request: &runtimev1.TextGenerateScenarioSpec{
			Input: []*runtimev1.ChatMessage{{Role: "user", Content: "think"}},
			Reasoning: &runtimev1.ReasoningConfig{
				Activation:   runtimev1.ReasoningActivation_REASONING_ACTIVATION_REQUIRED,
				Intensity:    &runtimev1.ReasoningConfig_ExactBudgetTokens{ExactBudgetTokens: 32},
				Presentation: runtimev1.ReasoningPresentation_REASONING_PRESENTATION_HIDDEN,
			},
		},
	})
	if err != nil {
		t.Fatalf("direct reasoning on unknown template failed: %v", err)
	}
	if !slices.Contains(directReasoningPlan.ProcessArgs(), "--jinja") || slices.Contains(directReasoningPlan.ProcessArgs(), "--reasoning") {
		t.Fatalf("direct reasoning args = %v, want --jinja without --reasoning off", directReasoningPlan.ProcessArgs())
	}

	// 5. Untemplated GGUF (empty TemplateIdentity): omits --jinja on plain text and fails closed on tools.
	untemplatedBinding := InvocationExactBinding{
		RequirementID:     MainGGUFRequirementID,
		ModelAssetID:      "base-no-template",
		AbsolutePath:      mainPath,
		VerifiedContentID: "sha256:" + strings.Repeat("e", 64),
		EntrySHA256:       strings.Repeat("f", 64),
	}
	untemplatedPlain, err := driver.PlanTextInvocation(TextInvocationInput{
		ModelContextWindowTokens: 32768,
		ExactBindings:            []InvocationExactBinding{untemplatedBinding},
		BehaviorMatch:            llamaBehaviorMatchFactsForTest(untemplatedBinding),
		Request:                  &runtimev1.TextGenerateScenarioSpec{Input: []*runtimev1.ChatMessage{{Role: "user", Content: "hello"}}},
	})
	if err != nil {
		t.Fatalf("untemplated plain plan: %v", err)
	}
	if slices.Contains(untemplatedPlain.ProcessArgs(), "--jinja") {
		t.Fatalf("untemplated GGUF must not emit --jinja: %v", untemplatedPlain.ProcessArgs())
	}
	if _, err := driver.PlanTextInvocation(TextInvocationInput{
		ModelContextWindowTokens: 32768,
		ExactBindings:            []InvocationExactBinding{untemplatedBinding},
		BehaviorMatch:            llamaBehaviorMatchFactsForTest(untemplatedBinding),
		Request:                  &runtimev1.TextGenerateScenarioSpec{Input: []*runtimev1.ChatMessage{{Role: "user", Content: "tool"}}, Tools: []*runtimev1.ToolSpec{toolSpec}},
	}); err == nil {
		t.Fatal("untemplated GGUF unexpectedly admitted tools")
	}

	// 6. Structural video codec capture works on generic recipe when mmproj + ffmpeg.codec are present.
	if !driver.RequiresVideoCodec(LlamaGenericGGUFRecipeID, []string{inputVideoFeature}) {
		t.Fatal("RequiresVideoCodec should follow input.video structurally without recipe-name hardcoding")
	}
	codecRoot := t.TempDir()
	mmprojPath := filepath.Join(t.TempDir(), "mmproj.gguf")
	avPlan, err := driver.PlanTextInvocation(TextInvocationInput{
		ModelContextWindowTokens: 32768,
		ExactBindings: []InvocationExactBinding{
			unknownBinding,
			{
				RequirementID:     CompanionMMProjRequirementID,
				ModelAssetID:      "mmproj",
				AbsolutePath:      mmprojPath,
				VerifiedContentID: "sha256:" + strings.Repeat("1", 64),
				EntrySHA256:       strings.Repeat("2", 64),
			},
		},
		ExactDependencySources: []InvocationExactDependencySource{{
			DependencyFamily: "native-tool.media-codec",
			DependencyID:     "ffmpeg.codec",
			ConsumerScope:    "media-codec",
			CanonicalRoot:    codecRoot,
		}},
		BehaviorMatch: unknownMatch,
		Request: &runtimev1.TextGenerateScenarioSpec{
			Input: []*runtimev1.ChatMessage{{
				Role: "user",
				Parts: []*runtimev1.ChatContentPart{{
					Type:    runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_AUDIO_URL,
					Content: &runtimev1.ChatContentPart_AudioUrl{AudioUrl: "data:audio/wav;base64,UklGRg=="},
				}},
			}},
		},
	})
	if err != nil {
		t.Fatalf("generic recipe with mmproj + captured video codec failed: %v", err)
	}
	for _, url := range []string{"https://example.com/audio.wav", "file:///etc/passwd", "data:audio/wav;base64,???"} {
		p := &runtimev1.ChatContentPart{Type: runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_AUDIO_URL, Content: &runtimev1.ChatContentPart_AudioUrl{AudioUrl: url}}
		if _, err := llamaInlineAVPart(p); err == nil {
			t.Fatal("unowned or invalid AV source admitted")
		}
	}
	if _, err := llamaCapturedVideoCodecDirectory(nil); err == nil {
		t.Fatal("missing codec fell back to PATH")
	}
	wantCodecFlag := "--video-ffmpeg-dir " + filepath.Join(codecRoot, "bin")
	if args := strings.Join(avPlan.ProcessArgs(), " "); !strings.Contains(args, wantCodecFlag) {
		t.Fatalf("structural video codec flag missing from %q", args)
	}
}

func TestLlamaUnknownTemplateIgnoringToolsOrSchemaFailsHonestlyAtDecode(t *testing.T) {
	driver := LlamaTextDriver{}
	mainPath := filepath.Join(t.TempDir(), "community.gguf")
	unknownBinding := InvocationExactBinding{
		RequirementID:     MainGGUFRequirementID,
		ModelAssetID:      "community-unknown-template",
		AbsolutePath:      mainPath,
		VerifiedContentID: "sha256:" + strings.Repeat("7", 64),
		EntrySHA256:       strings.Repeat("8", 64),
		TemplateIdentity:  "sha256:" + strings.Repeat("5", 64),
		Architecture:      "llama",
	}
	unknownMatch := llamaBehaviorMatchFactsForTest(unknownBinding)
	unknownMatch.Architecture = "llama"

	citySchema, _ := structpb.NewStruct(map[string]any{
		"type":                 "object",
		"properties":           map[string]any{"city": map[string]any{"type": "string"}},
		"required":             []any{"city"},
		"additionalProperties": false,
	})
	lookupTool := &runtimev1.ToolSpec{Kind: runtimev1.ToolSpecKind_TOOL_SPEC_KIND_FUNCTION, Name: "lookup", InputSchema: citySchema}
	otherTool := &runtimev1.ToolSpec{Kind: runtimev1.ToolSpecKind_TOOL_SPEC_KIND_FUNCTION, Name: "other", InputSchema: citySchema}

	planFor := func(spec *runtimev1.TextGenerateScenarioSpec, stream bool) *TextInvocationPlan {
		t.Helper()
		plan, err := driver.PlanTextInvocation(TextInvocationInput{
			ModelContextWindowTokens: 32768,
			ExactBindings:            []InvocationExactBinding{unknownBinding},
			BehaviorMatch:            unknownMatch,
			Request:                  spec,
			Stream:                   stream,
		})
		if err != nil {
			t.Fatalf("PlanTextInvocation failed for unknown non-empty template: %v", err)
		}
		if !slices.Contains(plan.ProcessArgs(), "--jinja") {
			t.Fatalf("missing --jinja in %v", plan.ProcessArgs())
		}
		if plan.BehaviorAdapterCapture() == nil {
			t.Fatal("missing BehaviorAdapterCapture on generic --jinja plan")
		}
		return plan
	}

	// 1. Unknown template ignores REQUIRED tool_choice and answers plain text -> MUST fail honestly (sync + stream).
	requiredSpec := &runtimev1.TextGenerateScenarioSpec{
		Input:      []*runtimev1.ChatMessage{{Role: "user", Content: "Lookup Paris"}},
		Tools:      []*runtimev1.ToolSpec{lookupTool},
		ToolChoice: runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_REQUIRED,
	}
	ignoredSync := []byte(`{"choices":[{"finish_reason":"stop","message":{"content":"Paris is sunny."}}]}`)
	if _, err := planFor(requiredSpec, false).ParseTextBehaviorResponse(ignoredSync); textBehaviorReasonForDriverTest(err) != runtimev1.ReasonCode_AI_TOOL_CALL_INVALID {
		t.Fatalf("sync ignored required tool error = %v, want AI_TOOL_CALL_INVALID", err)
	}
	streamAsm, err := planFor(requiredSpec, true).NewTextBehaviorStreamAssembler()
	if err != nil {
		t.Fatalf("NewTextBehaviorStreamAssembler: %v", err)
	}
	if _, err := streamAsm.Append([]byte(`{"choices":[{"delta":{"content":"Paris is sunny."},"finish_reason":null}]}`)); err != nil {
		t.Fatalf("Append: %v", err)
	}
	if _, err := streamAsm.Append([]byte(`{"choices":[{"delta":{},"finish_reason":"stop"}]}`)); err != nil {
		t.Fatalf("Append finish: %v", err)
	}
	if _, err := streamAsm.Finish(); textBehaviorReasonForDriverTest(err) != runtimev1.ReasonCode_AI_TOOL_CALL_INVALID {
		t.Fatalf("stream ignored required tool error = %v, want AI_TOOL_CALL_INVALID", err)
	}

	// 2. Unknown template ignores named TOOL choice or calls wrong tool -> MUST fail honestly.
	namedSpec := &runtimev1.TextGenerateScenarioSpec{
		Input:          []*runtimev1.ChatMessage{{Role: "user", Content: "Lookup Paris"}},
		Tools:          []*runtimev1.ToolSpec{lookupTool, otherTool},
		ToolChoice:     runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_TOOL,
		ToolChoiceName: "lookup",
	}
	if _, err := planFor(namedSpec, false).ParseTextBehaviorResponse(ignoredSync); textBehaviorReasonForDriverTest(err) != runtimev1.ReasonCode_AI_TOOL_CALL_INVALID {
		t.Fatalf("ignored named tool error = %v, want AI_TOOL_CALL_INVALID", err)
	}
	wrongToolPayload := []byte(`{"choices":[{"finish_reason":"tool_calls","message":{"content":null,"tool_calls":[{"id":"c1","type":"function","function":{"name":"other","arguments":"{\"city\":\"Paris\"}"}}]}}]}`)
	if _, err := planFor(namedSpec, false).ParseTextBehaviorResponse(wrongToolPayload); textBehaviorReasonForDriverTest(err) != runtimev1.ReasonCode_AI_TOOL_CALL_INVALID {
		t.Fatalf("wrong named tool error = %v, want AI_TOOL_CALL_INVALID", err)
	}

	// 3. Unknown template leaks raw unparsed <tool_call> markup in content under AUTO -> MUST fail honestly (sync + stream).
	autoSpec := &runtimev1.TextGenerateScenarioSpec{
		Input:      []*runtimev1.ChatMessage{{Role: "user", Content: "Lookup Paris"}},
		Tools:      []*runtimev1.ToolSpec{lookupTool},
		ToolChoice: runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_AUTO,
	}
	leakedMarkup := []byte(`{"choices":[{"finish_reason":"stop","message":{"content":"<tool_call>{\"name\":\"lookup\",\"arguments\":{\"city\":\"Paris\"}}</tool_call>"}}]}`)
	if _, err := planFor(autoSpec, false).ParseTextBehaviorResponse(leakedMarkup); textBehaviorReasonForDriverTest(err) != runtimev1.ReasonCode_AI_TOOL_CALL_INVALID {
		t.Fatalf("leaked raw tool_call markup error = %v, want AI_TOOL_CALL_INVALID", err)
	}
	// Valid structured tool_calls on the same unknown template SUCCEED!
	validToolPayload := []byte(`{"choices":[{"finish_reason":"tool_calls","message":{"content":null,"tool_calls":[{"id":"call-1","type":"function","function":{"name":"lookup","arguments":"{\"city\":\"Paris\"}"}}]}}]}`)
	validResult, err := planFor(autoSpec, false).ParseTextBehaviorResponse(validToolPayload)
	if err != nil || len(validResult.Items) != 1 || validResult.Items[0].ToolCall.GetName() != "lookup" {
		t.Fatalf("valid unknown-template tool call = %+v err=%v", validResult, err)
	}

	// 4. TOOL_CHOICE_MODE_NONE forbids tool calls -> fails honestly if model emits them anyway.
	noneSpec := &runtimev1.TextGenerateScenarioSpec{
		Input:      []*runtimev1.ChatMessage{{Role: "user", Content: "Do not call tools"}},
		Tools:      []*runtimev1.ToolSpec{lookupTool},
		ToolChoice: runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_NONE,
	}
	if _, err := planFor(noneSpec, false).ParseTextBehaviorResponse(validToolPayload); textBehaviorReasonForDriverTest(err) != runtimev1.ReasonCode_AI_TOOL_CALL_INVALID {
		t.Fatalf("forbidden tool call under NONE error = %v, want AI_TOOL_CALL_INVALID", err)
	}

	// 5. Unknown template violates requested JSON Schema -> fails honestly with AI_OUTPUT_INVALID.
	schemaSpec := &runtimev1.TextGenerateScenarioSpec{
		Input: []*runtimev1.ChatMessage{{Role: "user", Content: "Return city"}},
		ResponseFormat: &runtimev1.ResponseFormat{
			Kind:       runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_JSON_SCHEMA,
			SchemaName: "city",
			JsonSchema: citySchema,
			Strict:     true,
		},
	}
	badSchemaPayload := []byte(`{"choices":[{"finish_reason":"stop","message":{"content":"{\"city\":123}"}}]}`)
	if _, err := planFor(schemaSpec, false).ParseTextBehaviorResponse(badSchemaPayload); textBehaviorReasonForDriverTest(err) != runtimev1.ReasonCode_AI_OUTPUT_INVALID {
		t.Fatalf("schema violation error = %v, want AI_OUTPUT_INVALID", err)
	}
	goodSchemaPayload := []byte(`{"choices":[{"finish_reason":"stop","message":{"content":"{\"city\":\"Paris\"}"}}]}`)
	if _, err := planFor(schemaSpec, false).ParseTextBehaviorResponse(goodSchemaPayload); err != nil {
		t.Fatalf("valid schema output on unknown template failed: %v", err)
	}

	// 6. Hidden reasoning on unknown template never leaks reasoning_content and fails honestly if content is exhausted.
	reasoningSpec := &runtimev1.TextGenerateScenarioSpec{
		Input: []*runtimev1.ChatMessage{{Role: "user", Content: "Solve"}},
		Reasoning: &runtimev1.ReasoningConfig{
			Activation:   runtimev1.ReasoningActivation_REASONING_ACTIVATION_REQUIRED,
			Intensity:    &runtimev1.ReasoningConfig_ExactBudgetTokens{ExactBudgetTokens: 32},
			Presentation: runtimev1.ReasoningPresentation_REASONING_PRESENTATION_HIDDEN,
		},
	}
	hiddenReasoningPayload := []byte(`{"choices":[{"finish_reason":"stop","message":{"reasoning_content":"secret scratchpad","content":"42"}}]}`)
	reasoningResult, err := planFor(reasoningSpec, false).ParseTextBehaviorResponse(hiddenReasoningPayload)
	if err != nil || len(reasoningResult.Items) != 1 || reasoningResult.Items[0].Text != "42" {
		t.Fatalf("hidden reasoning result = %+v err=%v", reasoningResult, err)
	}
	exhaustedReasoningPayload := []byte(`{"choices":[{"finish_reason":"length","message":{"reasoning_content":"still thinking","content":""}}]}`)
	if _, err := planFor(reasoningSpec, false).ParseTextBehaviorResponse(exhaustedReasoningPayload); textBehaviorReasonForDriverTest(err) != runtimev1.ReasonCode_AI_TEXT_OUTPUT_INCOMPLETE {
		t.Fatalf("exhausted hidden reasoning error = %v, want AI_TEXT_OUTPUT_INCOMPLETE", err)
	}
}
