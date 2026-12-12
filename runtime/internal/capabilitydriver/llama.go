package capabilitydriver

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math"
	"path/filepath"
	"strconv"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/ggufmeta"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/textbehavior"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/structpb"
)

const (
	inputImageFeature = "input.image"
	inputAudioFeature = "input.audio"
	inputVideoFeature = "input.video"

	// LlamaOpenAIChatWireDialect is the canonical D-02 wire dialect projected
	// by LlamaTextDriver in CapabilityProfileSpec.
	LlamaOpenAIChatWireDialect = "llama.openai_chat"

	LlamaUnifiedMaxRequestBytes = 64 << 20
)

// LlamaTextDriver projects llama.cpp text resource intent, CapabilityProfileSpec,
// and `--jinja` OpenAI-chat invocation plans.
type LlamaTextDriver struct{}

var (
	_ CapabilityProfileProjector = LlamaTextDriver{}
	_ RecipeCatalogDriver        = LlamaTextDriver{}
)

func (LlamaTextDriver) DeclaredRecipes(capabilityContract string, identity Identity) []RecipeDescriptor {
	return []RecipeDescriptor{
		{
			RecipeID:           LlamaGenericGGUFRecipeID,
			RecipeRevision:     "1",
			Title:              "GGUF Chat (llama.cpp)",
			CapabilityContract: capabilityContract,
			Identity:           identity,
			SupportedFeatures:  []string{inputImageFeature},
			SlotDisplayLabels: map[string]string{
				MainGGUFRequirementID:        "Main model",
				CompanionMMProjRequirementID: "Vision projector",
			},
		},
	}
}

type llamaTextRecipeSpec struct {
	supportedFeatures      []string
	supportedArchitectures []string
	ownedMediaMaxBytes     int64
}

func llamaTextRecipeSpecFor(recipeID string) (llamaTextRecipeSpec, bool) {
	switch strings.TrimSpace(recipeID) {
	case LlamaGenericGGUFRecipeID:
		return llamaTextRecipeSpec{
			supportedFeatures:      []string{inputImageFeature},
			supportedArchitectures: llamaSupportedTextArchitectures,
			ownedMediaMaxBytes:     LlamaUnifiedMaxRequestBytes,
		}, true
	default:
		return llamaTextRecipeSpec{}, false
	}
}

func (LlamaTextDriver) RequiresVideoCodec(recipeID string, configuredFeatures []string) bool {
	if _, ok := llamaTextRecipeSpecFor(recipeID); !ok {
		return false
	}
	return contains(configuredFeatures, inputVideoFeature)
}

func (LlamaTextDriver) OwnedMediaMaxRequestBytes(recipeID string) int64 {
	spec, ok := llamaTextRecipeSpecFor(recipeID)
	if !ok {
		return 0
	}
	return spec.ownedMediaMaxBytes
}

// ModelAssetFormatProbeBytes declares the legacy raw-prefix contract ceiling
// only. Production localservice calls LlamaTextDriver through
// ModelAssetStructuredProbeDriver.ProbeModelAsset, which walks GGUF metadata
// over io.ReaderAt with a 64 KiB rolling buffer up to
// maxStructuredGGUFMetadataBytes (64 MiB) and emits a bounded JSON probe.
func (LlamaTextDriver) ModelAssetFormatProbeBytes(input ModelAssetFormatProbeInput) int64 {
	if _, ok := llamaTextRecipeSpecFor(input.RecipeID); ok &&
		(input.RequirementID == MainGGUFRequirementID || input.RequirementID == CompanionMMProjRequirementID) &&
		input.Entry && ggufmeta.IsGGUFExtension(input.RelativePath) {
		return MaxDriverAssetFormatProbeBytes
	}
	return MaxAssetFormatProbeBytes
}

func (driver LlamaTextDriver) ImplementationSupportedFeatures(recipeID string) ([]string, runtimev1.LocalCapabilityReason) {
	spec, ok := llamaTextRecipeSpecFor(recipeID)
	if !ok {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	return append([]string(nil), spec.supportedFeatures...), runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

// ProfileBindingFactsFromGGUFSummary constructs ProfileBindingFacts directly
// from a parsed ggufmeta.Summary, reusing ggufmeta.TokenizerFacts and Jinja
// comment-stripped template capability detection without fabricating defaults.
func ProfileBindingFactsFromGGUFSummary(requirementID string, summary ggufmeta.Summary) ProfileBindingFacts {
	ctxLen, _ := ggufmeta.LLMContextLength(summary)
	templateID, _ := ggufmeta.LLMEffectiveChatTemplateIdentity(summary)
	templateCaps := ggufmeta.LLMChatTemplateCapabilities(summary)
	return ProfileBindingFacts{
		RequirementID:            strings.TrimSpace(requirementID),
		ModelContextWindowTokens: OptionalContextWindowTokens(ctxLen),
		TemplateIdentity:         templateID,
		Architecture:             ggufmeta.LLMDetectedArchitecture(summary),
		TokenizerFacts:           LlamaTokenizerFactsFromGGUF(summary.Tokenizer, templateCaps.ToolUse, templateCaps.Reasoning),
	}
}

func llamaReasoningControls(facts LlamaTokenizerFacts, cohort LlamaVerifiedCohort, matched bool) *runtimev1.ReasoningInputCapabilities {
	controls := &runtimev1.ReasoningInputCapabilities{
		FollowsModelDefault: true, SupportsDisabled: true,
		Presentations: []string{"hidden"},
	}
	if matched {
		if !cohort.SupportsReasoning {
			return controls
		}
		controls.Efforts = append([]string(nil), cohort.ReasoningEfforts...)
		if len(controls.Efforts) == 0 {
			controls.Efforts = []string{"model-default"}
		}
	} else {
		if !LlamaTemplateSupportsReasoning(facts) {
			return controls
		}
		controls.Efforts = []string{"model-default", "minimal", "low", "medium", "high", "xhigh", "maximum"}
	}
	controls.SupportsRequired = true
	controls.SupportsAdaptive = true
	controls.SupportsBudget = true
	return controls
}

// ProjectCapabilityProfile implements CapabilityProfileProjector for
// LlamaTextDriver. Cohort matching against descriptors/llama_verified_cohorts.yaml
// derives VerificationStateVerified vs VerificationStateUnverified (D-14) ONLY;
// unknown non-empty tokenizer.chat_template GGUFs project VerificationStateUnverified
// with `--jinja` enabled and derive tool/reasoning projections honestly from
// ggufmeta.TokenizerFacts while never fabricating an unknown context window.
func (driver LlamaTextDriver) ProjectCapabilityProfile(ctx ProfileContext) (*CapabilityProfileSpec, VerificationState, runtimev1.LocalCapabilityReason) {
	if contract := strings.TrimSpace(ctx.CapabilityContract); contract != "" && contract != LlamaCapabilityContract {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_IMPLEMENTATION_UNSUPPORTED
	}
	var (
		recipeSpec llamaTextRecipeSpec
		hasRecipe  bool
	)
	if recipeID := strings.TrimSpace(ctx.RecipeID); recipeID != "" {
		spec, ok := llamaTextRecipeSpecFor(recipeID)
		if !ok {
			return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
		}
		recipeSpec = spec
		hasRecipe = true
	}
	portable, reason := parsePortableConfig(ctx.PortableConfig, false)
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		return nil, "", reason
	}

	var mainBindings []ProfileBindingFacts
	hasMMProj := false
	for _, binding := range ctx.Bindings {
		switch strings.TrimSpace(binding.RequirementID) {
		case MainGGUFRequirementID:
			mainBindings = append(mainBindings, binding)
		case CompanionMMProjRequirementID:
			hasMMProj = true
		}
	}
	if len(mainBindings) > 1 {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
	}

	var (
		contextWindow     *uint64
		verificationState = VerificationStateUnverified
		hasChatTemplate   bool
		matchedCohort     LlamaVerifiedCohort
		cohortMatched     bool
		mainArch          string
		mainTokenizer     LlamaTokenizerFacts
	)
	if len(mainBindings) == 1 {
		main := mainBindings[0]
		mainArch = strings.TrimSpace(main.Architecture)
		mainTokenizer = main.TokenizerFacts
		if main.ModelContextWindowTokens != nil && *main.ModelContextWindowTokens > 0 {
			effective := *main.ModelContextWindowTokens
			if portable.contextSize > 0 {
				if uint64(portable.contextSize) > effective {
					return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
				}
				effective = uint64(portable.contextSize)
			}
			contextWindow = &effective
		}
		templateID := strings.TrimSpace(main.TemplateIdentity)
		hasChatTemplate = templateID != ""
		if hasChatTemplate {
			matchedCohort, cohortMatched = LookupLlamaVerifiedCohort(templateID, mainArch, mainTokenizer)
			if cohortMatched {
				verificationState = VerificationStateVerified
			}
		}
	}

	textProfile := &TextCapabilityProfileSpec{
		SupportsStreaming: true,
		Reasoning:         llamaReasoningControls(mainTokenizer, matchedCohort, cohortMatched),
		Replay:            &runtimev1.TextReplayCompatibility{},
	}

	if cohortMatched {
		if matchedCohort.SupportsToolUse {
			if matchedCohort.ToolUseProfile == llamaToolUseProfileSingleCallAutoSync {
				textProfile.ToolUse = Qwen35ToolUseCapabilityProjection()
			} else {
				textProfile.ToolUse = LlamaFunctionToolUseCapabilityProjection()
			}
		}
		if matchedCohort.SupportsStructuredOutput {
			if matchedCohort.ToolUseProfile == llamaToolUseProfileSingleCallAutoSync {
				textProfile.StructuredOutput = &runtimev1.StructuredOutputCapabilityProjection{
					StrictJsonSchemaSync: true,
				}
			} else {
				textProfile.StructuredOutput = &runtimev1.StructuredOutputCapabilityProjection{
					JsonObjectSync:         true,
					JsonObjectStream:       true,
					StrictJsonSchemaSync:   true,
					StrictJsonSchemaStream: true,
				}
			}
		}
	} else if hasChatTemplate {
		textProfile.StructuredOutput = &runtimev1.StructuredOutputCapabilityProjection{
			JsonObjectSync:         true,
			JsonObjectStream:       true,
			StrictJsonSchemaSync:   true,
			StrictJsonSchemaStream: true,
		}
		if LlamaTemplateSupportsToolUse(mainTokenizer) {
			textProfile.ToolUse = LlamaFunctionToolUseCapabilityProjection()
		}
	}

	allowedFeatures := []string{inputImageFeature, inputAudioFeature, inputVideoFeature}
	if hasRecipe {
		allowedFeatures = recipeSpec.supportedFeatures
	}
	activeFeatures, featureReason := normalizeLlamaFeatures(ctx.ConfiguredFeatures, allowedFeatures)
	if featureReason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		return nil, "", featureReason
	}
	if len(activeFeatures) == 0 && hasMMProj {
		if hasRecipe {
			activeFeatures = recipeSpec.supportedFeatures
		} else {
			activeFeatures = []string{inputImageFeature}
		}
	}
	var inputRoles []MediaRoleCapabilitySpec
	var attachmentMIMEs []string
	if contains(activeFeatures, inputImageFeature) {
		imageMIMEs := []string{"image/png", "image/jpeg", "image/webp"}
		inputRoles = append(inputRoles, MediaRoleCapabilitySpec{
			Role:              MediaInputRoleReference,
			MediaKind:         MediaKindImage,
			AcceptedMIMETypes: imageMIMEs,
			CarrierMode:       MediaCarrierModeArtifactOnly,
		})
		attachmentMIMEs = append(attachmentMIMEs, imageMIMEs...)
	}
	if contains(activeFeatures, inputAudioFeature) {
		audioMIMEs := []string{"audio/wav", "audio/mpeg"}
		inputRoles = append(inputRoles, MediaRoleCapabilitySpec{
			Role:              MediaInputRoleReference,
			MediaKind:         MediaKindAudio,
			AcceptedMIMETypes: audioMIMEs,
			CarrierMode:       MediaCarrierModeArtifactOnly,
		})
		attachmentMIMEs = append(attachmentMIMEs, audioMIMEs...)
	}
	if contains(activeFeatures, inputVideoFeature) {
		videoMIMEs := []string{"video/mp4"}
		inputRoles = append(inputRoles, MediaRoleCapabilitySpec{
			Role:              MediaInputRoleReference,
			MediaKind:         MediaKindVideo,
			AcceptedMIMETypes: videoMIMEs,
			CarrierMode:       MediaCarrierModeArtifactOnly,
		})
		attachmentMIMEs = append(attachmentMIMEs, videoMIMEs...)
	}
	textProfile.AcceptedAttachmentMIMEs = attachmentMIMEs

	profile, err := NormalizeCapabilityProfileSpec(&CapabilityProfileSpec{
		ContextWindowTokens: contextWindow,
		WireDialect:         LlamaOpenAIChatWireDialect,
		InputRoles:          inputRoles,
		Text:                textProfile,
	})
	if err != nil {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	return profile, verificationState, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

// @nimi-authority: rule.nimi.runtime.ai-provider.r121
func qwen35TextBehaviorProjections(state runtimev1.TextBehaviorConfigurationState) []*runtimev1.TextBehaviorCapabilityProjection {
	result := make([]*runtimev1.TextBehaviorCapabilityProjection, 0, 3)
	for _, kind := range []runtimev1.TextBehaviorKind{
		runtimev1.TextBehaviorKind_TEXT_BEHAVIOR_KIND_TOOL_USE,
		runtimev1.TextBehaviorKind_TEXT_BEHAVIOR_KIND_REASONING,
		runtimev1.TextBehaviorKind_TEXT_BEHAVIOR_KIND_STRUCTURED_OUTPUT,
	} {
		projection := &runtimev1.TextBehaviorCapabilityProjection{Kind: kind, ImplementationSupported: true}
		if kind == runtimev1.TextBehaviorKind_TEXT_BEHAVIOR_KIND_REASONING {
			projection.ConfigurationState = runtimev1.TextBehaviorConfigurationState_TEXT_BEHAVIOR_CONFIGURATION_STATE_UNAVAILABLE
			projection.Reasons = []runtimev1.LocalCapabilityReason{runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_TEXT_BEHAVIOR_UNAVAILABLE}
		} else {
			projection.ConfigurationState = state
			switch state {
			case runtimev1.TextBehaviorConfigurationState_TEXT_BEHAVIOR_CONFIGURATION_STATE_UNAVAILABLE:
				projection.Reasons = []runtimev1.LocalCapabilityReason{runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_TEXT_BEHAVIOR_UNAVAILABLE}
			case runtimev1.TextBehaviorConfigurationState_TEXT_BEHAVIOR_CONFIGURATION_STATE_AMBIGUOUS:
				projection.Reasons = []runtimev1.LocalCapabilityReason{runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_TEXT_BEHAVIOR_AMBIGUOUS}
			}
			if kind == runtimev1.TextBehaviorKind_TEXT_BEHAVIOR_KIND_TOOL_USE {
				projection.ImplementationToolUse = LlamaFunctionToolUseCapabilityProjection()
				if state == runtimev1.TextBehaviorConfigurationState_TEXT_BEHAVIOR_CONFIGURATION_STATE_CONFIGURED {
					projection.ConfiguredToolUse = Qwen35ToolUseCapabilityProjection()
				}
			}
		}
		result = append(result, projection)
	}
	return result
}

func llamaTemplateDetectedTextBehaviorProjections(facts LlamaTokenizerFacts) []*runtimev1.TextBehaviorCapabilityProjection {
	toolSupported := LlamaTemplateSupportsToolUse(facts)
	reasoningSupported := LlamaTemplateSupportsReasoning(facts)
	result := make([]*runtimev1.TextBehaviorCapabilityProjection, 0, 3)
	for _, kind := range []runtimev1.TextBehaviorKind{
		runtimev1.TextBehaviorKind_TEXT_BEHAVIOR_KIND_TOOL_USE,
		runtimev1.TextBehaviorKind_TEXT_BEHAVIOR_KIND_REASONING,
		runtimev1.TextBehaviorKind_TEXT_BEHAVIOR_KIND_STRUCTURED_OUTPUT,
	} {
		projection := &runtimev1.TextBehaviorCapabilityProjection{Kind: kind, ImplementationSupported: true}
		switch kind {
		case runtimev1.TextBehaviorKind_TEXT_BEHAVIOR_KIND_STRUCTURED_OUTPUT:
			projection.ConfigurationState = runtimev1.TextBehaviorConfigurationState_TEXT_BEHAVIOR_CONFIGURATION_STATE_CONFIGURED
		case runtimev1.TextBehaviorKind_TEXT_BEHAVIOR_KIND_TOOL_USE:
			projection.ImplementationToolUse = LlamaFunctionToolUseCapabilityProjection()
			if toolSupported {
				projection.ConfigurationState = runtimev1.TextBehaviorConfigurationState_TEXT_BEHAVIOR_CONFIGURATION_STATE_CONFIGURED
				projection.ConfiguredToolUse = LlamaFunctionToolUseCapabilityProjection()
			} else {
				projection.ConfigurationState = runtimev1.TextBehaviorConfigurationState_TEXT_BEHAVIOR_CONFIGURATION_STATE_UNAVAILABLE
				projection.Reasons = []runtimev1.LocalCapabilityReason{runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_TEXT_BEHAVIOR_UNAVAILABLE}
			}
		case runtimev1.TextBehaviorKind_TEXT_BEHAVIOR_KIND_REASONING:
			if reasoningSupported {
				projection.ConfigurationState = runtimev1.TextBehaviorConfigurationState_TEXT_BEHAVIOR_CONFIGURATION_STATE_CONFIGURED
			} else {
				projection.ConfigurationState = runtimev1.TextBehaviorConfigurationState_TEXT_BEHAVIOR_CONFIGURATION_STATE_UNAVAILABLE
				projection.Reasons = []runtimev1.LocalCapabilityReason{runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_TEXT_BEHAVIOR_UNAVAILABLE}
			}
		}
		result = append(result, projection)
	}
	return result
}

func llamaFullTextBehaviorProjections(state runtimev1.TextBehaviorConfigurationState) []*runtimev1.TextBehaviorCapabilityProjection {
	result := make([]*runtimev1.TextBehaviorCapabilityProjection, 0, 3)
	for _, kind := range []runtimev1.TextBehaviorKind{
		runtimev1.TextBehaviorKind_TEXT_BEHAVIOR_KIND_TOOL_USE,
		runtimev1.TextBehaviorKind_TEXT_BEHAVIOR_KIND_REASONING,
		runtimev1.TextBehaviorKind_TEXT_BEHAVIOR_KIND_STRUCTURED_OUTPUT,
	} {
		projection := &runtimev1.TextBehaviorCapabilityProjection{Kind: kind, ImplementationSupported: true, ConfigurationState: state}
		switch state {
		case runtimev1.TextBehaviorConfigurationState_TEXT_BEHAVIOR_CONFIGURATION_STATE_UNAVAILABLE:
			projection.Reasons = []runtimev1.LocalCapabilityReason{runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_TEXT_BEHAVIOR_UNAVAILABLE}
		case runtimev1.TextBehaviorConfigurationState_TEXT_BEHAVIOR_CONFIGURATION_STATE_AMBIGUOUS:
			projection.Reasons = []runtimev1.LocalCapabilityReason{runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_TEXT_BEHAVIOR_AMBIGUOUS}
		}
		if kind == runtimev1.TextBehaviorKind_TEXT_BEHAVIOR_KIND_TOOL_USE {
			projection.ImplementationToolUse = LlamaFunctionToolUseCapabilityProjection()
			if state == runtimev1.TextBehaviorConfigurationState_TEXT_BEHAVIOR_CONFIGURATION_STATE_CONFIGURED {
				projection.ConfiguredToolUse = LlamaFunctionToolUseCapabilityProjection()
			}
		}
		result = append(result, projection)
	}
	return result
}

// Exact registrations opt into this common llama.cpp function-tool dialect.
// The projection does not admit another weight, template, or recipe by itself.
func LlamaFunctionToolUseCapabilityProjection() *runtimev1.ToolUseCapabilityProjection {
	return &runtimev1.ToolUseCapabilityProjection{
		SupportedToolSpecKinds: []runtimev1.ToolSpecKind{runtimev1.ToolSpecKind_TOOL_SPEC_KIND_FUNCTION},
		SupportedToolChoiceModes: []runtimev1.ToolChoiceMode{
			runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_AUTO, runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_NONE,
			runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_REQUIRED, runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_TOOL,
		},
		SupportsSingleCall: true, SupportsMultipleCalls: true, SupportsParallelCalls: true,
		SupportsSync: true, SupportsStream: true, SupportsToolOnlyResponse: true,
		SupportsToolResultRoundTrip: true, SupportsMixedTextAndToolCalls: true,
	}
}

func (LlamaTextDriver) EffectiveRequestDefaults(_ string, _ *structpb.Struct) map[string]string {
	// These are the request defaults owned by the pinned llama-server dialect
	// when llamaTextRequestBody omits unset sampling fields.
	return map[string]string{
		"temperature":      "0.8",
		"topP":             "0.95",
		"topK":             "40",
		"maxTokens":        "-1",
		"presencePenalty":  "0",
		"frequencyPenalty": "0",
		"seed":             "random",
	}
}

func (driver LlamaTextDriver) ProjectRecipe(recipeID string, options *structpb.Struct, supportedFeatures []string) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	if len(driver.recipeModelArchitectures(recipeID, MainGGUFRequirementID)) == 0 {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	return driver.Interpret(InterpretInput{RecipeID: recipeID, PortableConfig: options, SupportedFeatures: supportedFeatures})
}

func (driver LlamaTextDriver) ProjectRecipeForHost(recipeID string, options *structpb.Struct, supportedFeatures []string, _ string) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	if _, ok := llamaTextRecipeSpecFor(recipeID); !ok {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	return driver.ProjectRecipe(recipeID, options, supportedFeatures)
}

func (LlamaTextDriver) recipeModelArchitectures(recipeID string, slotID string) []string {
	if slotID != MainGGUFRequirementID {
		return nil
	}
	spec, ok := llamaTextRecipeSpecFor(recipeID)
	if !ok {
		return nil
	}
	return spec.supportedArchitectures
}

func requirementRequiresAudioProjector(requirement *LocalCapabilityRequirement) bool {
	if requirement == nil {
		return false
	}
	return contains(requirement.GetConditionalFeatures(), inputAudioFeature) ||
		contains(requirement.GetConditionalFeatures(), inputVideoFeature)
}

func (driver LlamaTextDriver) ProjectModelAssetBinding(input ModelAssetBindingInput) (ModelAssetBindingProjection, runtimev1.LocalCapabilityReason) {
	facts, err := decodeLlamaGGUFProbe(input)
	invalid := runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	if err != nil || facts.EmbeddingDimension != 0 || facts.EmbeddingInputProtocol != "" {
		return ModelAssetBindingProjection{}, invalid
	}
	descriptor := ModelAssetDescriptor{Engine: "llama", FormatProbe: input.Entry.FormatProbe}
	switch input.Requirement.GetRequirementId() {
	case MainGGUFRequirementID:
		if facts.Kind != runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_CHAT ||
			facts.ContextWindow == 0 ||
			!contains(driver.recipeModelArchitectures(input.RecipeID, MainGGUFRequirementID), facts.Architecture) {
			return ModelAssetBindingProjection{}, invalid
		}
		descriptor.Kind, descriptor.ArtifactRoles = facts.Kind, []string{"llm"}
	case CompanionMMProjRequirementID:
		if facts.Kind != runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_AUXILIARY ||
			facts.ContextWindow != 0 || facts.TemplateIdentity != "" || facts.Architecture != "clip" {
			return ModelAssetBindingProjection{}, invalid
		}
		if requirementRequiresAudioProjector(input.Requirement) {
			if !llamaAdmittedVisionProjectorType(facts.ProjectorType) || facts.AudioProjectorType == "" ||
				facts.VisionProjectionDim == 0 || facts.AudioProjectionDim == 0 {
				return ModelAssetBindingProjection{}, invalid
			}
		} else {
			if !llamaAdmittedVisionProjectorType(facts.ProjectorType) || facts.VisionProjectionDim == 0 {
				return ModelAssetBindingProjection{}, invalid
			}
			if facts.ProjectorType == "qwen3vl_merger" && facts.ProjectorMergerWidth == 0 {
				return ModelAssetBindingProjection{}, invalid
			}
		}
		descriptor.Kind, descriptor.ArtifactRoles = facts.Kind, []string{"mmproj"}
	default:
		return ModelAssetBindingProjection{}, invalid
	}
	projection, reason := validatedModelAssetBindingProjection(input, descriptor, facts.ContextWindow, driver.ValidateBinding)
	if reason == runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		projection.TemplateIdentity = facts.TemplateIdentity
		projection.Architecture = facts.Architecture
		projection.TokenizerFacts = LlamaTokenizerFactsFromGGUF(ggufmeta.TokenizerFacts{
			BOSToken:      facts.TokenizerBOSToken,
			EOSToken:      facts.TokenizerEOSToken,
			SpecialTokens: facts.TokenizerSpecialTokens,
		}, facts.TemplateToolUse, facts.TemplateReasoning)
	}
	return projection, reason
}

func (LlamaTextDriver) Interpret(input InterpretInput) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	allowedFeatures := []string{inputImageFeature}
	if recipeID := strings.TrimSpace(input.RecipeID); recipeID != "" {
		if spec, ok := llamaTextRecipeSpecFor(recipeID); ok {
			allowedFeatures = spec.supportedFeatures
		}
	}
	features, reason := normalizeLlamaFeatures(input.SupportedFeatures, allowedFeatures)
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		return nil, reason
	}
	_, reason = parsePortableConfig(input.PortableConfig, len(features) > 0)
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		return nil, reason
	}
	hasAudioVideo := contains(features, inputAudioFeature) || contains(features, inputVideoFeature)

	main := llamaRequirement(
		MainGGUFRequirementID,
		LocalCapabilityRequirementRoleMain,
		"gguf",
		"llm",
		"Main model",
	)
	requirements := []*LocalCapabilityRequirement{main}
	if len(features) > 0 {
		projector := llamaRequirement(
			CompanionMMProjRequirementID,
			LocalCapabilityRequirementRoleCompanion,
			"mmproj",
			"mmproj",
			"Vision projector",
		)
		projector.Presence = runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_OPTIONAL_CONDITIONAL
		projector.ConditionalFeatures = append([]string(nil), features...)
		if hasAudioVideo {
			projector.DisplayLabel = "Unified image and audio projection"
		}
		requirements = append(requirements, projector)
	}
	return requirements, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (driver LlamaTextDriver) ValidateBinding(requirement *LocalCapabilityRequirement, binding *ModelAssetExactBinding, asset ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	if requirement == nil || binding == nil || binding.GetRequirementId() != requirement.GetRequirementId() {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
	}
	if binding.GetModelAssetId() == "" || asset.ModelAssetID == "" {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_NOT_FOUND
	}
	if binding.GetVerifiedContentId() == "" || binding.GetEntrySha256() == "" || asset.VerifiedContentID == "" || asset.EntrySHA256 == "" {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_CONTENT_UNVERIFIED
	}
	if binding.GetModelAssetId() != asset.ModelAssetID || binding.GetVerifiedContentId() != asset.VerifiedContentID || binding.GetEntrySha256() != asset.EntrySHA256 {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_CONTENT_MISMATCH
	}
	if !llamaCompatible(requirement, asset) {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (driver LlamaTextDriver) ValidateCombination(requirements []*LocalCapabilityRequirement, bindings []*ModelAssetExactBinding, assets []ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	if len(requirements) == 0 {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_REQUIRED_BINDING_MISSING
	}
	if len(bindings) > len(requirements) || len(assets) > len(bindings) {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
	}
	if len(assets) < len(bindings) {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_NOT_FOUND
	}
	byRequirement := make(map[string]struct{}, len(requirements))
	for _, requirement := range requirements {
		if requirement == nil || requirement.GetRequirementId() == "" {
			return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
		}
		if _, exists := byRequirement[requirement.GetRequirementId()]; exists {
			return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
		}
		byRequirement[requirement.GetRequirementId()] = struct{}{}
	}
	byBinding := make(map[string]int, len(bindings))
	for index, binding := range bindings {
		if binding == nil || binding.GetRequirementId() == "" {
			return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
		}
		if _, exists := byRequirement[binding.GetRequirementId()]; !exists {
			return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
		}
		if _, exists := byBinding[binding.GetRequirementId()]; exists {
			return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
		}
		byBinding[binding.GetRequirementId()] = index
	}
	for _, requirement := range requirements {
		index, exists := byBinding[requirement.GetRequirementId()]
		if !exists {
			if requirement.GetPresence() == runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_OPTIONAL_CONDITIONAL {
				continue
			}
			return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_REQUIRED_BINDING_MISSING
		}
		if reason := driver.ValidateBinding(requirement, bindings[index], assets[index]); reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
			return reason
		}
	}
	if projectorIndex, configured := byBinding[CompanionMMProjRequirementID]; configured {
		mainIndex, ok := byBinding[MainGGUFRequirementID]
		if !ok {
			return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_REQUIRED_BINDING_MISSING
		}
		if len(assets[mainIndex].FormatProbe) > 0 || len(assets[projectorIndex].FormatProbe) > 0 {
			mainFacts, mainErr := decodeLlamaGGUFProbeBytes(assets[mainIndex].FormatProbe)
			projFacts, projErr := decodeLlamaGGUFProbeBytes(assets[projectorIndex].FormatProbe)
			if mainErr != nil || projErr != nil || !llamaProjectorCompatibleWithMain(mainFacts, projFacts, llamaRequirementsRequireAudioProjector(requirements)) {
				return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
			}
		}
	}
	return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func llamaRequirementsRequireAudioProjector(requirements []*LocalCapabilityRequirement) bool {
	for _, requirement := range requirements {
		if requirementRequiresAudioProjector(requirement) {
			return true
		}
	}
	return false
}

func (driver LlamaTextDriver) PlanTextInvocation(input TextInvocationInput) (*TextInvocationPlan, error) {
	bindings, hasMMProj, err := exactLlamaInvocationBindings(input.ExactBindings)
	if err != nil {
		return nil, invocationError(InvocationFailureInvalidBinding, err)
	}
	mainBinding := bindings[MainGGUFRequirementID]
	behaviorMatch, err := driver.validateTextBehaviorAdapterMatchFacts(input.BehaviorMatch, mainBinding)
	if err != nil {
		return nil, invocationError(InvocationFailureInvalidBinding, err)
	}
	portable, reason := parsePortableConfig(input.PortableConfig, hasMMProj)
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		return nil, invocationError(InvocationFailureInvalidConfig, fmt.Errorf("llama portable config: %s", reason.String()))
	}
	hasChatTemplate := strings.TrimSpace(mainBinding.TemplateIdentity) != ""
	hasCapturedVideoCodec := llamaHasCapturedVideoCodec(input.ExactDependencySources)
	supportsUnifiedAV := hasMMProj && hasCapturedVideoCodec

	mainTokenizerFacts := effectiveLlamaTokenizerFacts(mainBinding.TokenizerFacts, behaviorMatch.TokenizerFacts)
	matchedCohort, cohortMatched := LookupLlamaVerifiedCohort(mainBinding.TemplateIdentity, mainBinding.Architecture, mainTokenizerFacts)
	if input.Request.GetReasoning() != nil && cohortMatched {
		controls := llamaReasoningControls(mainTokenizerFacts, matchedCohort, true)
		if err := textbehavior.ValidateReasoningControls(LlamaOpenAIChatWireDialect, controls, input.Request.Reasoning); err != nil {
			return nil, err
		}
	}
	needsOrderedSystem := textbehavior.RequiresOrderedSystemMessages(input.Request)

	requestContentType := "application/json"
	var requestBody []byte
	var behaviorInvocation *textbehavior.Invocation
	if input.BehaviorAdapter != nil {
		if err := validateLlamaTextRequestMedia(input.Request, hasMMProj, supportsUnifiedAV); err != nil {
			return nil, err
		}
		if err := input.BehaviorAdapter.ValidateTemplateIdentity(behaviorMatch.TemplateIdentity); err != nil {
			return nil, invocationError(InvocationFailureInvalidBinding, err)
		}
		behaviorInvocation, err = input.BehaviorAdapter.Bind(input.Request)
		if err != nil {
			return nil, invocationError(InvocationFailureTextBehaviorUnsupported, err)
		}
		serialized, serializeErr := behaviorInvocation.Serialize(input.Stream)
		if serializeErr != nil {
			if _, typed := grpcerr.ExtractReasonCode(serializeErr); typed {
				return nil, serializeErr
			}
			return nil, invocationError(InvocationFailureInvalidRequest, serializeErr)
		}
		requestContentType = serialized.ContentType
		requestBody = serialized.Payload
	} else if hasChatTemplate && (llamaRequestNeedsTemplateDialect(input.Request) || needsOrderedSystem) {
		if err := validateLlamaTextRequestMedia(input.Request, hasMMProj, supportsUnifiedAV); err != nil {
			return nil, err
		}
		if needsOrderedSystem && (!cohortMatched || !matchedCohort.SupportsOrderedSystemMessage) {
			return nil, invocationError(InvocationFailureTextBehaviorUnsupported, fmt.Errorf("ordered system messages are not supported by this llama.cpp template"))
		}
		var (
			genericAdapter *textbehavior.Adapter
			adapterErr     error
		)
		if needsOrderedSystem {
			genericAdapter, adapterErr = llamaOpenAIChatOrderedSystemTextBehaviorAdapter()
		} else {
			genericAdapter, adapterErr = llamaOpenAIChatTextBehaviorAdapter()
		}
		if adapterErr != nil {
			return nil, invocationError(InvocationFailureInvalidConfig, adapterErr)
		}
		behaviorInvocation, err = genericAdapter.Bind(input.Request)
		if err != nil {
			return nil, invocationError(InvocationFailureTextBehaviorUnsupported, err)
		}
		serialized, serializeErr := behaviorInvocation.Serialize(input.Stream)
		if serializeErr != nil {
			if _, typed := grpcerr.ExtractReasonCode(serializeErr); typed {
				return nil, serializeErr
			}
			return nil, invocationError(InvocationFailureInvalidRequest, serializeErr)
		}
		requestContentType = serialized.ContentType
		requestBody = serialized.Payload
	} else {
		requestBody, err = llamaTextRequestBody(input.Request, input.Stream, hasMMProj, supportsUnifiedAV)
		if err != nil {
			return nil, err
		}
	}
	if llamaRequestContainsInlineAV(input.Request) && len(requestBody) > LlamaUnifiedMaxRequestBytes {
		return nil, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("unified model request exceeds 64 MiB"))
	}
	contextWindow, err := driver.TextContextWindow(input.PortableConfig, input.ModelContextWindowTokens)
	if err != nil {
		return nil, err
	}

	reasoningSupported := LlamaTemplateSupportsReasoning(mainTokenizerFacts)
	if cohortMatched && !matchedCohort.SupportsReasoning {
		reasoningSupported = false
	}
	reasoningRequestedDirect := input.BehaviorAdapter == nil && llamaBehaviorReasoningEnabled(input.Request)

	const modelAlias = "nimi-selected-local"
	processArgs := make([]string, 0, 16)
	if !reasoningSupported && !reasoningRequestedDirect {
		processArgs = append(processArgs, "--reasoning", "off")
	}
	if hasChatTemplate {
		processArgs = append(processArgs, "--jinja")
	}
	processArgs = append(processArgs,
		// @nimi-authority: rule.nimi.runtime.ai-provider.local-app-text-behaviors
		// Assistant input is completed transcript, not an unfinished response.
		// llama.cpp otherwise reinterprets a final assistant message as prefill.
		"--no-prefill-assistant",
		"--model", mainBinding.AbsolutePath,
		"--alias", modelAlias,
		"--ctx-size", strconv.FormatUint(contextWindow, 10),
	)
	if companion, ok := bindings[CompanionMMProjRequirementID]; ok {
		processArgs = append(processArgs, "--mmproj", companion.AbsolutePath)
	}
	if hasMMProj && hasCapturedVideoCodec {
		codecDir, err := llamaCapturedVideoCodecDirectory(input.ExactDependencySources)
		if err != nil {
			return nil, invocationError(InvocationFailureInvalidConfig, err)
		}
		processArgs = append(processArgs, "--video-ffmpeg-dir", codecDir, "--video-fps", "4")
	}
	if portable.cacheTypeK != "" {
		processArgs = append(processArgs, "--cache-type-k", portable.cacheTypeK)
	}
	if portable.cacheTypeV != "" {
		processArgs = append(processArgs, "--cache-type-v", portable.cacheTypeV)
	}
	if portable.flashAttention != nil {
		value := "off"
		if *portable.flashAttention {
			value = "on"
		}
		processArgs = append(processArgs, "--flash-attn", value)
	}
	if portable.gpuLayers != nil {
		processArgs = append(processArgs, "--n-gpu-layers", strconv.Itoa(*portable.gpuLayers))
	}

	hash := sha256.New()
	for _, arg := range processArgs {
		_, _ = hash.Write([]byte(arg))
		_, _ = hash.Write([]byte{0})
	}
	for _, requirementID := range []string{MainGGUFRequirementID, CompanionMMProjRequirementID} {
		binding, ok := bindings[requirementID]
		if !ok {
			continue
		}
		for _, value := range invocationExactBindingIdentity(binding) {
			_, _ = hash.Write([]byte(value))
			_, _ = hash.Write([]byte{0})
		}
	}
	for _, source := range input.ExactDependencySources {
		for _, value := range invocationExactDependencySourceIdentity(source) {
			_, _ = hash.Write([]byte(value))
			_, _ = hash.Write([]byte{0})
		}
	}
	if input.BehaviorAdapter != nil {
		identityValues, identityErr := input.BehaviorAdapter.ProcessIdentityValues(behaviorMatch.TemplateIdentity)
		if identityErr != nil {
			return nil, invocationError(InvocationFailureInvalidBinding, identityErr)
		}
		for _, value := range identityValues {
			_, _ = hash.Write([]byte(value))
			_, _ = hash.Write([]byte{0})
		}
	}
	modelFiles := make([]InvocationExactBinding, 0, len(bindings))
	for _, requirementID := range []string{MainGGUFRequirementID, CompanionMMProjRequirementID} {
		if binding, ok := bindings[requirementID]; ok {
			modelFiles = append(modelFiles, cloneInvocationExactBindings([]InvocationExactBinding{binding})[0])
		}
	}
	return &TextInvocationPlan{
		processKey:         hex.EncodeToString(hash.Sum(nil)),
		processArgs:        processArgs,
		modelFiles:         modelFiles,
		dependencySources:  cloneInvocationExactDependencySources(input.ExactDependencySources),
		requestPath:        "/v1/chat/completions",
		requestContentType: requestContentType,
		requestBody:        requestBody,
		stream:             input.Stream,
		contextWindow:      contextWindow,
		behaviorMatch:      behaviorMatch,
		behaviorInvocation: behaviorInvocation,
	}, nil
}

func effectiveLlamaTokenizerFacts(bindingFacts, matchFacts LlamaTokenizerFacts) LlamaTokenizerFacts {
	if bindingFacts.BOSToken != "" || bindingFacts.EOSToken != "" || len(bindingFacts.SpecialTokens) > 0 ||
		bindingFacts.TemplateToolUse || bindingFacts.TemplateReasoning {
		return bindingFacts
	}
	return matchFacts
}

func llamaHasCapturedVideoCodec(sources []InvocationExactDependencySource) bool {
	for _, source := range sources {
		if source.DependencyFamily == "native-tool.media-codec" && source.DependencyID == "ffmpeg.codec" {
			return true
		}
	}
	return false
}

func llamaRequestContainsInlineAV(spec *runtimev1.TextGenerateScenarioSpec) bool {
	if spec == nil {
		return false
	}
	for _, message := range spec.GetInput() {
		for _, part := range message.GetParts() {
			switch part.GetType() {
			case runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_AUDIO_URL,
				runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_VIDEO_URL:
				return true
			}
		}
	}
	return false
}

func llamaRequestNeedsTemplateDialect(spec *runtimev1.TextGenerateScenarioSpec) bool {
	if spec == nil {
		return false
	}
	if len(spec.GetTools()) > 0 || spec.GetToolChoice() != runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_UNSPECIFIED ||
		strings.TrimSpace(spec.GetToolChoiceName()) != "" {
		return true
	}
	if format := spec.GetResponseFormat(); format != nil &&
		format.GetKind() != runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_UNSPECIFIED &&
		format.GetKind() != runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_TEXT {
		return true
	}
	if llamaBehaviorReasoningEnabled(spec) ||
		spec.GetReasoning().GetActivation() == runtimev1.ReasoningActivation_REASONING_ACTIVATION_DISABLED {
		return true
	}
	for _, message := range spec.GetInput() {
		for _, item := range message.GetTurnItems() {
			if item == nil {
				continue
			}
			if item.GetToolResult() != nil {
				return true
			}
			if output := item.GetOutput(); output != nil {
				switch output.GetItem().(type) {
				case *runtimev1.TextOutputItem_ToolCall,
					*runtimev1.TextOutputItem_ReasoningSummary,
					*runtimev1.TextOutputItem_ReasoningContinuity:
					return true
				}
			}
		}
	}
	return false
}

func (driver LlamaTextDriver) validateTextBehaviorAdapterMatchFacts(facts TextBehaviorAdapterMatchFacts, main InvocationExactBinding) (TextBehaviorAdapterMatchFacts, error) {
	for _, value := range []string{facts.RecipeID, facts.RecipeRevision, facts.DriverDialect, facts.ModelAssetID, facts.VerifiedContentID, facts.EntrySHA256} {
		if value == "" || value != strings.TrimSpace(value) {
			return TextBehaviorAdapterMatchFacts{}, fmt.Errorf("llama text behavior match facts are incomplete")
		}
	}
	if len(driver.recipeModelArchitectures(facts.RecipeID, MainGGUFRequirementID)) == 0 || facts.DriverDialect != LlamaDriverDialect ||
		facts.ModelAssetID != main.ModelAssetID || facts.VerifiedContentID != main.VerifiedContentID || facts.EntrySHA256 != main.EntrySHA256 ||
		facts.TemplateIdentity != main.TemplateIdentity || facts.Architecture != main.Architecture || !canonicalInvocationSHA256(facts.VerifiedContentID, facts.EntrySHA256) ||
		facts.TemplateIdentity != "" && !canonicalSHA256Identity(facts.TemplateIdentity) {
		return TextBehaviorAdapterMatchFacts{}, fmt.Errorf("llama text behavior match facts do not match the exact main GGUF binding")
	}
	return facts, nil
}

// RecommendedTextContextOptions preserves all other defaults and maps an
// admitted full-capacity recommendation to the Driver's automatic mode.
func (d LlamaTextDriver) RecommendedTextContextOptions(defaults *structpb.Struct, recommended, authored uint64) (*structpb.Struct, error) {
	if recommended < authored {
		return d.WithTextContextSize(defaults, recommended)
	}
	result := proto.Clone(defaults).(*structpb.Struct)
	delete(result.Fields, "contextSize")
	return result, nil
}

// WithTextContextSize returns options with the explicit portable context
// size set; the rest of options is kept unchanged.
func (LlamaTextDriver) WithTextContextSize(options *structpb.Struct, contextSize uint64) (*structpb.Struct, error) {
	result := &structpb.Struct{Fields: make(map[string]*structpb.Value)}
	for key, value := range options.GetFields() {
		result.Fields[key] = proto.Clone(value).(*structpb.Value)
	}
	result.Fields["contextSize"] = structpb.NewNumberValue(float64(contextSize))
	if _, reason := parsePortableConfig(result, false); reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		return nil, fmt.Errorf("llama context size %d does not form valid portable options: %s", contextSize, reason.String())
	}
	return result, nil
}

func (LlamaTextDriver) TextContextWindow(value *structpb.Struct, modelContextWindowTokens uint64) (uint64, error) {
	if modelContextWindowTokens == 0 {
		return 0, invocationError(InvocationFailureInvalidConfig, fmt.Errorf("llama model-authored context capacity is unavailable"))
	}
	fields := map[string]*structpb.Value(nil)
	if value != nil {
		fields = value.GetFields()
	}
	if reason := validatePortableExecutionOptions(fields); reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		return 0, invocationError(InvocationFailureInvalidConfig, fmt.Errorf("llama portable config: %s", reason.String()))
	}
	if contextSize := fields["contextSize"]; contextSize != nil {
		fixed := uint64(contextSize.GetNumberValue())
		if fixed > modelContextWindowTokens {
			return 0, invocationError(InvocationFailureInvalidConfig, fmt.Errorf("llama fixed context capacity %d exceeds model-authored capacity %d", fixed, modelContextWindowTokens))
		}
		return fixed, nil
	}
	return modelContextWindowTokens, nil
}

func exactLlamaInvocationBindings(values []InvocationExactBinding) (map[string]InvocationExactBinding, bool, error) {
	bindings := make(map[string]InvocationExactBinding, len(values))
	for _, binding := range values {
		requirementID := strings.TrimSpace(binding.RequirementID)
		if requirementID != binding.RequirementID || (requirementID != MainGGUFRequirementID && requirementID != CompanionMMProjRequirementID) {
			return nil, false, fmt.Errorf("llama invocation contains an unknown requirement %q", binding.RequirementID)
		}
		if _, exists := bindings[requirementID]; exists {
			return nil, false, fmt.Errorf("llama invocation contains duplicate requirement %q", requirementID)
		}
		if binding.ModelAssetID == "" || binding.ModelAssetID != strings.TrimSpace(binding.ModelAssetID) ||
			binding.VerifiedContentID == "" || binding.VerifiedContentID != strings.TrimSpace(binding.VerifiedContentID) ||
			binding.EntrySHA256 == "" || binding.EntrySHA256 != strings.TrimSpace(binding.EntrySHA256) ||
			!canonicalInvocationSHA256(binding.VerifiedContentID, binding.EntrySHA256) ||
			binding.TemplateIdentity != "" && !canonicalSHA256Identity(binding.TemplateIdentity) ||
			!filepath.IsAbs(binding.AbsolutePath) || filepath.Clean(binding.AbsolutePath) != binding.AbsolutePath {
			return nil, false, fmt.Errorf("llama invocation requirement %q is not an exact absolute binding", requirementID)
		}
		bindings[requirementID] = cloneInvocationExactBindings([]InvocationExactBinding{binding})[0]
	}
	if _, exists := bindings[MainGGUFRequirementID]; !exists {
		return nil, false, fmt.Errorf("llama invocation main GGUF binding is required")
	}
	if len(bindings) > 2 {
		return nil, false, fmt.Errorf("llama invocation contains ambiguous bindings")
	}
	_, hasMMProj := bindings[CompanionMMProjRequirementID]
	return bindings, hasMMProj, nil
}

func canonicalInvocationSHA256(verifiedContentID string, entrySHA256 string) bool {
	if !strings.HasPrefix(verifiedContentID, "sha256:") || verifiedContentID != strings.ToLower(verifiedContentID) ||
		len(verifiedContentID) != len("sha256:")+64 || entrySHA256 != strings.ToLower(entrySHA256) || len(entrySHA256) != 64 {
		return false
	}
	_, verifiedErr := hex.DecodeString(strings.TrimPrefix(verifiedContentID, "sha256:"))
	_, entryErr := hex.DecodeString(entrySHA256)
	return verifiedErr == nil && entryErr == nil
}

func canonicalSHA256Identity(value string) bool {
	if !strings.HasPrefix(value, "sha256:") || value != strings.ToLower(value) || len(value) != len("sha256:")+64 {
		return false
	}
	_, err := hex.DecodeString(strings.TrimPrefix(value, "sha256:"))
	return err == nil
}

// @nimi-authority: rule.nimi.runtime.ai-provider.r051
func llamaTextRequestBody(spec *runtimev1.TextGenerateScenarioSpec, stream bool, hasMMProj bool, unified bool) ([]byte, error) {
	if spec == nil {
		return nil, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("text.generate request is required"))
	}
	if err := validateLlamaTextRequest(spec, hasMMProj, unified); err != nil {
		return nil, err
	}
	messages := make([]map[string]any, 0, len(spec.GetInput())+1)
	if systemPrompt := strings.TrimSpace(spec.GetSystemPrompt()); systemPrompt != "" {
		messages = append(messages, map[string]any{"role": "system", "content": systemPrompt})
	}
	for _, message := range spec.GetInput() {
		projected, ok, err := projectLlamaTextMessage(message)
		if err != nil {
			return nil, err
		}
		if ok {
			messages = append(messages, projected)
		}
	}
	if len(messages) == 0 {
		return nil, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("text.generate request has no renderable input"))
	}
	body := map[string]any{
		"model":    "nimi-selected-local",
		"messages": messages,
		"stream":   stream,
	}
	if stream {
		body["stream_options"] = map[string]any{"include_usage": true}
	}
	if spec.Temperature != nil {
		body["temperature"] = spec.GetTemperature()
	}
	if spec.TopP != nil {
		body["top_p"] = spec.GetTopP()
	}
	if spec.MaxTokens != nil {
		body["max_tokens"] = spec.GetMaxTokens()
	}
	if spec.TopK != nil {
		body["top_k"] = spec.GetTopK()
	}
	if spec.PresencePenalty != nil {
		body["presence_penalty"] = spec.GetPresencePenalty()
	}
	if spec.FrequencyPenalty != nil {
		body["frequency_penalty"] = spec.GetFrequencyPenalty()
	}
	if len(spec.GetStop()) > 0 {
		body["stop"] = append([]string(nil), spec.GetStop()...)
	}
	if spec.Seed != nil {
		body["seed"] = spec.GetSeed()
	}
	payload, err := json.Marshal(body)
	if err != nil {
		return nil, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("encode llama text request: %w", err))
	}
	return payload, nil
}

func validateLlamaTextRequest(spec *runtimev1.TextGenerateScenarioSpec, hasMMProj bool, unified bool) error {
	if err := validateLlamaTextRequestMedia(spec, hasMMProj, unified); err != nil {
		return err
	}
	if len(spec.GetTools()) > 0 || spec.GetToolChoice() != runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_UNSPECIFIED ||
		strings.TrimSpace(spec.GetToolChoiceName()) != "" {
		return invocationError(InvocationFailureTextBehaviorUnsupported, fmt.Errorf("llama text behavior adapter does not support Tool Use"))
	}
	if format := spec.GetResponseFormat(); format != nil &&
		format.GetKind() != runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_UNSPECIFIED &&
		format.GetKind() != runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_TEXT {
		return invocationError(InvocationFailureTextBehaviorUnsupported, fmt.Errorf("llama text behavior adapter does not support the requested response format"))
	}
	return validateLlamaReasoningConfig(spec.GetReasoning())
}

func validateLlamaTextRequestMedia(spec *runtimev1.TextGenerateScenarioSpec, hasMMProj, unified bool) error {
	if spec == nil {
		return invocationError(InvocationFailureInvalidRequest, fmt.Errorf("text.generate request is required"))
	}
	for name, value := range map[string]float64{
		"temperature":       float64(spec.GetTemperature()),
		"top_p":             float64(spec.GetTopP()),
		"presence_penalty":  float64(spec.GetPresencePenalty()),
		"frequency_penalty": float64(spec.GetFrequencyPenalty()),
	} {
		if math.IsNaN(value) || math.IsInf(value, 0) {
			return invocationError(InvocationFailureInvalidRequest, fmt.Errorf("text.generate %s must be finite", name))
		}
	}
	if spec.GetTemperature() < 0 || spec.GetTemperature() > 2 || spec.GetTopP() < 0 || spec.GetTopP() > 1 ||
		spec.GetMaxTokens() < 0 || spec.GetTopK() < 0 ||
		spec.GetPresencePenalty() < -2 || spec.GetPresencePenalty() > 2 ||
		spec.GetFrequencyPenalty() < -2 || spec.GetFrequencyPenalty() > 2 {
		return invocationError(InvocationFailureInvalidRequest, fmt.Errorf("text.generate sampling parameters are outside the supported range"))
	}
	for _, stop := range spec.GetStop() {
		if strings.TrimSpace(stop) == "" {
			return invocationError(InvocationFailureInvalidRequest, fmt.Errorf("text.generate stop values must be non-empty"))
		}
	}
	if spec.GetIncludeRawChunks() {
		return invocationError(InvocationFailureUnsupported, fmt.Errorf("llama text invocation does not support raw chunks"))
	}
	for _, message := range spec.GetInput() {
		for _, part := range message.GetParts() {
			switch part.GetType() {
			case runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_TEXT:
			case runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_IMAGE_URL:
				if unified && message.GetRole() != "user" {
					return invocationError(InvocationFailureUnsupported, fmt.Errorf("unified image input requires user role"))
				}
				if !hasMMProj {
					return invocationError(InvocationFailureUnsupported, fmt.Errorf("text.generate input.image requires the configured mmproj binding"))
				}
			case runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_AUDIO_URL, runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_VIDEO_URL:
				if !unified || !hasMMProj || message.GetRole() != "user" {
					return invocationError(InvocationFailureUnsupported, fmt.Errorf("audio/video requires the exact unified model, projector and user role"))
				}
			default:
				return invocationError(InvocationFailureUnsupported, fmt.Errorf("llama text invocation does not support content part %s", part.GetType().String()))
			}
		}
	}
	return nil
}

// @nimi-authority: rule.nimi.runtime.ai-provider.r088
func validateLlamaReasoningConfig(reasoning *runtimev1.ReasoningConfig) error {
	if reasoning == nil {
		return nil
	}
	activation := reasoning.GetActivation()
	presentation := reasoning.GetPresentation()
	if presentation == runtimev1.ReasoningPresentation_REASONING_PRESENTATION_UNSPECIFIED {
		presentation = runtimev1.ReasoningPresentation_REASONING_PRESENTATION_HIDDEN
	}
	if presentation != runtimev1.ReasoningPresentation_REASONING_PRESENTATION_HIDDEN &&
		presentation != runtimev1.ReasoningPresentation_REASONING_PRESENTATION_SUMMARY {
		return invocationError(InvocationFailureInvalidRequest, fmt.Errorf("text.generate reasoning presentation is invalid"))
	}

	switch activation {
	case runtimev1.ReasoningActivation_REASONING_ACTIVATION_UNSPECIFIED:
		if presentation != runtimev1.ReasoningPresentation_REASONING_PRESENTATION_HIDDEN || reasoning.GetIntensity() != nil {
			return invocationError(InvocationFailureInvalidRequest, fmt.Errorf("unspecified reasoning admits only hidden presentation and no intensity"))
		}
		return nil
	case runtimev1.ReasoningActivation_REASONING_ACTIVATION_DISABLED:
		if presentation != runtimev1.ReasoningPresentation_REASONING_PRESENTATION_HIDDEN || reasoning.GetIntensity() != nil {
			return invocationError(InvocationFailureInvalidRequest, fmt.Errorf("disabled reasoning admits only hidden presentation and no intensity"))
		}
		// llama-server starts with `--reasoning off`, so explicit DISABLED is
		// always honored without requiring a hardcoded template whitelist.
		return nil
	case runtimev1.ReasoningActivation_REASONING_ACTIVATION_ADAPTIVE,
		runtimev1.ReasoningActivation_REASONING_ACTIVATION_REQUIRED:
		if err := validateLlamaReasoningIntensity(reasoning); err != nil {
			return invocationError(InvocationFailureInvalidRequest, err)
		}
		return invocationError(InvocationFailureTextBehaviorUnsupported, fmt.Errorf("llama text behavior adapter does not support reasoning"))
	default:
		return invocationError(InvocationFailureInvalidRequest, fmt.Errorf("text.generate reasoning activation is invalid"))
	}
}

func validateLlamaReasoningIntensity(reasoning *runtimev1.ReasoningConfig) error {
	if reasoning == nil || reasoning.GetIntensity() == nil {
		return fmt.Errorf("adaptive or required reasoning requires exactly one intensity")
	}
	switch intensity := reasoning.GetIntensity().(type) {
	case *runtimev1.ReasoningConfig_Effort:
		switch intensity.Effort {
		case runtimev1.ReasoningEffort_REASONING_EFFORT_MINIMAL,
			runtimev1.ReasoningEffort_REASONING_EFFORT_LOW,
			runtimev1.ReasoningEffort_REASONING_EFFORT_MEDIUM,
			runtimev1.ReasoningEffort_REASONING_EFFORT_HIGH,
			runtimev1.ReasoningEffort_REASONING_EFFORT_XHIGH,
			runtimev1.ReasoningEffort_REASONING_EFFORT_MAXIMUM,
			runtimev1.ReasoningEffort_REASONING_EFFORT_MODEL_DEFAULT:
			return nil
		default:
			return fmt.Errorf("reasoning effort is invalid")
		}
	case *runtimev1.ReasoningConfig_ExactBudgetTokens:
		if intensity.ExactBudgetTokens == 0 {
			return fmt.Errorf("reasoning exact budget must be positive")
		}
		return nil
	default:
		return fmt.Errorf("reasoning intensity is invalid")
	}
}

func projectLlamaTextMessage(message *runtimev1.ChatMessage) (map[string]any, bool, error) {
	if message == nil {
		return nil, false, nil
	}
	if len(message.GetTurnItems()) > 0 {
		return projectLlamaTextTurnMessage(message)
	}
	role := strings.TrimSpace(message.GetRole())
	if role == "" {
		role = "user"
	}
	projected := map[string]any{"role": role}
	if name := strings.TrimSpace(message.GetName()); name != "" {
		projected["name"] = name
	}
	if len(message.GetParts()) == 0 {
		content := strings.TrimSpace(message.GetContent())
		if content != "" {
			projected["content"] = content
		}
		return projected, content != "", nil
	}
	parts := make([]map[string]any, 0, len(message.GetParts()))
	for _, part := range message.GetParts() {
		switch part.GetType() {
		case runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_TEXT:
			if text := strings.TrimSpace(part.GetText()); text != "" {
				parts = append(parts, map[string]any{"type": "text", "text": text})
			}
		case runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_IMAGE_URL:
			if imageURL := strings.TrimSpace(part.GetImageUrl().GetUrl()); imageURL != "" {
				image := map[string]any{"url": imageURL}
				if detail := strings.TrimSpace(part.GetImageUrl().GetDetail()); detail != "" {
					image["detail"] = detail
				}
				parts = append(parts, map[string]any{"type": "image_url", "image_url": image})
			}
		case runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_AUDIO_URL, runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_VIDEO_URL:
			projected, err := llamaInlineAVPart(part)
			if err != nil {
				return nil, false, err
			}
			parts = append(parts, projected)
		}
	}
	if len(parts) > 0 {
		projected["content"] = parts
	}
	return projected, len(parts) > 0, nil
}

func projectLlamaTextTurnMessage(message *runtimev1.ChatMessage) (map[string]any, bool, error) {
	if message.GetContent() != "" || len(message.GetParts()) != 0 {
		return nil, false, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("ordered text turn items conflict with content or parts"))
	}
	role := strings.TrimSpace(message.GetRole())
	if role != "assistant" && role != "tool" {
		return nil, false, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("ordered text turn items require assistant or tool role"))
	}
	var text strings.Builder
	for _, item := range message.GetTurnItems() {
		if item == nil {
			return nil, false, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("ordered text turn item is missing"))
		}
		if output := item.GetOutput(); output != nil {
			if role != "assistant" {
				return nil, false, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("tool turn cannot contain text output items"))
			}
			switch value := output.GetItem().(type) {
			case *runtimev1.TextOutputItem_Text:
				if value.Text == nil {
					return nil, false, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("text output item is missing"))
				}
				text.WriteString(value.Text.GetText())
			case *runtimev1.TextOutputItem_ToolCall:
				if value.ToolCall == nil {
					return nil, false, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("tool call output item is missing"))
				}
				return nil, false, invocationError(InvocationFailureTextBehaviorUnsupported, fmt.Errorf("llama text behavior adapter does not support tool-call transcript items"))
			case *runtimev1.TextOutputItem_ReasoningSummary:
				return nil, false, invocationError(InvocationFailureTextBehaviorUnsupported, fmt.Errorf("llama text behavior adapter does not support reasoning summary transcript items"))
			case *runtimev1.TextOutputItem_ReasoningContinuity:
				return nil, false, invocationError(InvocationFailureTextBehaviorUnsupported, fmt.Errorf("llama text behavior adapter does not support reasoning continuity transcript items"))
			default:
				return nil, false, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("text output item kind is unspecified"))
			}
			continue
		}
		if result := item.GetToolResult(); result != nil {
			if role != "tool" {
				return nil, false, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("assistant turn cannot contain tool result items"))
			}
			if result.GetPreliminary() {
				return nil, false, invocationError(InvocationFailureTextBehaviorUnsupported, fmt.Errorf("llama text behavior adapter does not support preliminary tool-result fragments"))
			}
			return nil, false, invocationError(InvocationFailureTextBehaviorUnsupported, fmt.Errorf("llama text behavior adapter does not support tool-result transcript items"))
		}
		return nil, false, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("ordered text turn item kind is unspecified"))
	}
	content := strings.TrimSpace(text.String())
	if content == "" {
		return nil, false, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("ordered assistant text turn has no renderable output"))
	}
	projected := map[string]any{"role": role, "content": content}
	if name := strings.TrimSpace(message.GetName()); name != "" {
		projected["name"] = name
	}
	return projected, true, nil
}

func invocationError(kind InvocationFailureKind, err error) error {
	return &InvocationError{Kind: kind, Err: err}
}

type portableConfig struct {
	contextSize    int
	cacheTypeK     string
	cacheTypeV     string
	flashAttention *bool
	gpuLayers      *int
}

func parsePortableConfig(value *structpb.Struct, _ bool) (portableConfig, runtimev1.LocalCapabilityReason) {
	result := portableConfig{}
	if value == nil {
		return result, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
	}
	fields := value.GetFields()
	for key := range fields {
		switch key {
		case "contextSize", "cacheTypeK", "cacheTypeV", "flashAttention", "gpuLayers":
		default:
			return portableConfig{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
		}
	}
	var reason runtimev1.LocalCapabilityReason
	if reason = validatePortableExecutionOptions(fields); reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		return portableConfig{}, reason
	}
	if value, exists := fields["contextSize"]; exists {
		result.contextSize = int(value.GetNumberValue())
	}
	if value, exists := fields["cacheTypeK"]; exists {
		result.cacheTypeK = value.GetStringValue()
	}
	if value, exists := fields["cacheTypeV"]; exists {
		result.cacheTypeV = value.GetStringValue()
	}
	if value, exists := fields["flashAttention"]; exists {
		enabled := value.GetBoolValue()
		result.flashAttention = &enabled
	}
	if value, exists := fields["gpuLayers"]; exists {
		layers := int(value.GetNumberValue())
		result.gpuLayers = &layers
	}
	return result, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func validatePortableExecutionOptions(fields map[string]*structpb.Value) runtimev1.LocalCapabilityReason {
	if value, exists := fields["contextSize"]; exists && !portableIntegerInRange(value, 1) {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	for _, key := range []string{"cacheTypeK", "cacheTypeV"} {
		if value, exists := fields[key]; exists {
			text, ok := portableStringValue(value)
			if !ok || !supportedCacheType(text) {
				return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
			}
		}
	}
	if value, exists := fields["flashAttention"]; exists {
		if _, ok := value.Kind.(*structpb.Value_BoolValue); !ok {
			return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
		}
	}
	if value, exists := fields["gpuLayers"]; exists && !portableIntegerInRange(value, -1) {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func portableIntegerInRange(value *structpb.Value, minimum float64) bool {
	const maximum = float64(1<<31 - 1)
	if value == nil {
		return false
	}
	if _, ok := value.Kind.(*structpb.Value_NumberValue); !ok {
		return false
	}
	number := value.GetNumberValue()
	return !math.IsNaN(number) && !math.IsInf(number, 0) && math.Trunc(number) == number && number >= minimum && number <= maximum
}

func portableStringValue(value *structpb.Value) (string, bool) {
	if value == nil {
		return "", false
	}
	if _, ok := value.Kind.(*structpb.Value_StringValue); !ok {
		return "", false
	}
	return value.GetStringValue(), true
}

func supportedCacheType(value string) bool {
	switch value {
	case "f32", "f16", "bf16", "q8_0", "q4_0":
		return true
	default:
		return false
	}
}

func llamaRequirement(id string, role LocalCapabilityRequirementRole, resourceKind, artifactRole, displayLabel string) *LocalCapabilityRequirement {
	constraintFields := map[string]any{"artifact_role": artifactRole}
	if id == MainGGUFRequirementID {
		constraintFields["engine"] = "llama"
	}
	constraints, _ := structpb.NewStruct(constraintFields)
	return &LocalCapabilityRequirement{
		RequirementId:            id,
		Role:                     role,
		ResourceKind:             resourceKind,
		Policy:                   LocalCapabilityRequirementPolicySubstitutable,
		CompatibilityConstraints: constraints,
		OccurrenceOrdinal:        0,
		DisplayLabel:             displayLabel,
		Presence:                 runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED,
	}
}

func llamaCompatible(requirement *LocalCapabilityRequirement, asset ModelAssetDescriptor) bool {
	switch requirement.GetRequirementId() {
	case MainGGUFRequirementID:
		return asset.Kind == runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_CHAT && asset.Engine == "llama" && contains(asset.ArtifactRoles, "llm")
	case CompanionMMProjRequirementID:
		return asset.Kind == runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_AUXILIARY && contains(asset.ArtifactRoles, "mmproj")
	default:
		return false
	}
}

func contains(values []string, wanted string) bool {
	for _, value := range values {
		if value == wanted {
			return true
		}
	}
	return false
}

func llamaInlineAVPart(part *runtimev1.ChatContentPart) (map[string]any, error) {
	kind, value := "input_audio", part.GetAudioUrl()
	allowed := []string{"data:audio/wav;base64,", "data:audio/mpeg;base64,"}
	if part.GetType() == runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_VIDEO_URL {
		kind, value = "input_video", part.GetVideoUrl()
		allowed = []string{"data:video/mp4;base64,"}
	}
	for _, prefix := range allowed {
		if !strings.HasPrefix(value, prefix) {
			continue
		}
		encoded := strings.TrimPrefix(value, prefix)
		if encoded == "" || len(encoded) > base64.StdEncoding.EncodedLen(32<<20) {
			break
		}
		if _, err := base64.StdEncoding.DecodeString(encoded); err != nil {
			break
		}
		return map[string]any{"type": kind, kind: map[string]any{"data": encoded}}, nil
	}
	return nil, invocationError(InvocationFailureUnsupported, fmt.Errorf("unified audio/video input requires bounded owned WAV, MP3 or MP4 content"))
}

// @nimi-authority: rule.nimi.runtime.local-compute.media-codec-dependency
func llamaCapturedVideoCodecDirectory(sources []InvocationExactDependencySource) (string, error) {
	var directory string
	for _, source := range sources {
		if source.DependencyFamily != "native-tool.media-codec" || source.DependencyID != "ffmpeg.codec" {
			continue
		}
		if directory != "" || source.ConsumerScope != "media-codec" || !filepath.IsAbs(source.CanonicalRoot) {
			return "", fmt.Errorf("captured media codec source is invalid")
		}
		directory = filepath.Join(source.CanonicalRoot, "bin")
	}
	if directory == "" {
		return "", fmt.Errorf("unified video requires the captured managed media codec")
	}
	return directory, nil
}
