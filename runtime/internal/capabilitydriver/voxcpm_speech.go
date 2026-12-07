package capabilitydriver

import (
	"encoding/json"
	"fmt"
	"path/filepath"
	"runtime"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/structpb"
)

// @nimi-authority: rule.nimi.runtime.ai-provider.r112
// @nimi-authority: rule.nimi.runtime.local-compute.r106
const (
	VoxCPMFamily              = "voxcpm"
	VoxCPMImplementationID    = "local.audio.synthesize.voxcpm"
	VoxCPMDriverID            = "nimi.runtime.driver.voxcpm"
	VoxCPMDriverDialect       = "voxcpm/audio-synthesize/v2"
	VoxCPMModelRequirementID  = "tts.model"
	VoxCPMModelArtifactRole   = "tts_model"
	VoxCPMRecipeID            = "voxcpm2"
	VoxCPMBackendStandard     = "standard"
	VoxCPMBackendMLX          = "mlx"
	VoxCPMMLXConsumerID       = "mlx.voxcpm2.metal"
	VoxCPMMLXDependencyFamily = "native-engine-package.mlx"
	VoxCPMMLXDependencyID     = "mlx.package"
	VoxCPMMLXPackageVersion   = "release-0.2.1@nimi-mlx-runner/1"
	VoxCPMSpeechWireDialect   = "voxcpm.speech"
)

// VoxCPMDriver owns the one public VoxCPM synthesis dialect. Runtime-private
// Host composition selects the standard or MLX backend after this exact plan
// has fixed the capability, Driver identity, model binding, and request.
type VoxCPMDriver struct{}

var (
	_ RecipeCatalogDriver        = VoxCPMDriver{}
	_ CapabilityProfileProjector = VoxCPMDriver{}
)

func (VoxCPMDriver) DeclaredRecipes(capabilityContract string, identity Identity) []RecipeDescriptor {
	if capabilityContract != AudioSynthesizeContract {
		return nil
	}
	return []RecipeDescriptor{{
		RecipeID:           VoxCPMRecipeID,
		RecipeRevision:     "3",
		Title:              "VoxCPM2 speech synthesis",
		CapabilityContract: AudioSynthesizeContract,
		Identity:           identity,
		SlotDisplayLabels:  map[string]string{VoxCPMModelRequirementID: "TTS model"},
	}}
}

func (VoxCPMDriver) ProjectCapabilityProfile(ctx ProfileContext) (*CapabilityProfileSpec, VerificationState, runtimev1.LocalCapabilityReason) {
	if contract := strings.TrimSpace(ctx.CapabilityContract); contract != "" && contract != AudioSynthesizeContract {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_IMPLEMENTATION_UNSUPPORTED
	}
	if rid := strings.TrimSpace(ctx.RecipeID); rid != "" && rid != VoxCPMRecipeID {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	backend := VoxCPMBackendStandard
	if platform := strings.TrimSpace(ctx.PlatformTuple); platform != "" {
		resolved, ok := voxCPMBackendForPlatform(platform)
		if !ok {
			return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
		}
		backend = resolved
	} else if runtime.GOOS == "darwin" {
		backend = VoxCPMBackendMLX
	}
	if !emptySpeechPortableConfig(ctx.PortableConfig) {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	if len(ctx.ConfiguredFeatures) != 0 {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
	}
	var inputRoles []MediaRoleCapabilitySpec
	var maxRefBytes *uint64
	var maxRefSec *uint32
	refTextMode := runtimev1.CapabilityFieldMode_CAPABILITY_FIELD_MODE_UNSPECIFIED
	if backend == VoxCPMBackendStandard {
		one := uint32(1)
		maxBytes := uint64(32 << 20)
		maxSec := uint32(30)
		maxRefBytes = &maxBytes
		maxRefSec = &maxSec
		refTextMode = runtimev1.CapabilityFieldMode_CAPABILITY_FIELD_MODE_REQUIRED
		inputRoles = []MediaRoleCapabilitySpec{
			{
				Role:              MediaInputRoleIdentity,
				MediaKind:         MediaKindAudio,
				MinItems:          0,
				MaxItems:          &one,
				MaxItemBytes:      &maxBytes,
				AcceptedMIMETypes: []string{"audio/wav"},
				CarrierMode:       MediaCarrierModeArtifactOnly,
			},
			{
				Role:              MediaInputRolePerformance,
				MediaKind:         MediaKindAudio,
				MinItems:          0,
				MaxItems:          &one,
				MaxItemBytes:      &maxBytes,
				AcceptedMIMETypes: []string{"audio/wav"},
				CarrierMode:       MediaCarrierModeArtifactOnly,
			},
		}
	}
	spec := &CapabilityProfileSpec{
		WireDialect: VoxCPMSpeechWireDialect,
		InputRoles:  inputRoles,
		Speech: &SpeechCapabilityProfileSpec{
			SupportedAudioFormats:       []string{"wav"},
			SupportsNativeStreaming:     false,
			SupportsLanguageSelection:   false,
			SupportsVoiceCloning:        backend == VoxCPMBackendStandard,
			SupportsLocalOnly:           true,
			SupportedVoiceRefKinds:      []runtimev1.VoiceReferenceKind{runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_PRESET},
			MaxReferenceBytes:           maxRefBytes,
			MaxReferenceDurationSeconds: maxRefSec,
			ReferenceTextMode:           refTextMode,
		},
	}
	normalized, err := NormalizeCapabilityProfileSpec(spec)
	if err != nil {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	state := VerificationStateUnverified
	if profileBindingsHaveVerifiedSlots(ctx.Bindings, VoxCPMModelRequirementID) {
		state = VerificationStateVerified
	}
	return normalized, state, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

// VoxCPMMLXPackage is the immutable pair selected at preparation. Runtime
// verifies both files again before handing the model to the native runner.
type VoxCPMMLXPackage struct {
	Root           string
	RunnerSHA256   string
	MetallibSHA256 string
}

func (p *SpeechSynthesizeInvocationPlan) VoxCPMMLXPackage() *VoxCPMMLXPackage {
	if p == nil || p.mlxPackage == nil {
		return nil
	}
	captured := *p.mlxPackage
	return &captured
}

func captureVoxCPMMLXPackage(sources []InvocationExactDependencySource) (*VoxCPMMLXPackage, error) {
	if len(sources) != 1 {
		return nil, invocationError(InvocationFailureInvalidConfig, fmt.Errorf("VoxCPM2 requires its selected MLX package"))
	}
	source := sources[0]
	if source.DependencyFamily != VoxCPMMLXDependencyFamily || source.DependencyID != VoxCPMMLXDependencyID ||
		source.ConsumerScope != VoxCPMMLXConsumerID || source.Version != VoxCPMMLXPackageVersion || source.SelectedSourceRecordID == "" ||
		!filepath.IsAbs(source.CanonicalRoot) || filepath.Clean(source.CanonicalRoot) != source.CanonicalRoot ||
		!isCanonicalSHA256Hex(source.Hashes["runner_sha256"]) || !isCanonicalSHA256Hex(source.Hashes["metallib_sha256"]) {
		return nil, invocationError(InvocationFailureInvalidConfig, fmt.Errorf("VoxCPM2 MLX package capture is invalid"))
	}
	return &VoxCPMMLXPackage{Root: source.CanonicalRoot, RunnerSHA256: source.Hashes["runner_sha256"], MetallibSHA256: source.Hashes["metallib_sha256"]}, nil
}

func (VoxCPMDriver) ImplementationSupportedFeatures(recipeID string) ([]string, runtimev1.LocalCapabilityReason) {
	if strings.TrimSpace(recipeID) != VoxCPMRecipeID {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (VoxCPMDriver) EffectiveRequestDefaults(string, *structpb.Struct) map[string]string { return nil }

func (VoxCPMDriver) SpeechStreamMode() SpeechStreamMode { return SpeechStreamSimulated }

func (VoxCPMDriver) ListPresetVoices(bindings []InvocationExactBinding) ([]SpeechPresetVoice, error) {
	if _, err := exactQwen3SpeechBinding(bindings, VoxCPMModelRequirementID); err != nil {
		return nil, invocationError(InvocationFailureInvalidConfig, err)
	}
	return []SpeechPresetVoice{{VoiceID: "default", Name: "Default"}}, nil
}

func (driver VoxCPMDriver) Interpret(input InterpretInput) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	return driver.interpretForBackend(input, VoxCPMBackendStandard)
}

func (VoxCPMDriver) interpretForBackend(input InterpretInput, backend string) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	if len(input.SupportedFeatures) != 0 {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
	}
	if !emptySpeechPortableConfig(input.PortableConfig) {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	values := map[string]any{
		"engine":         "speech",
		"family":         VoxCPMFamily,
		"format":         "safetensors",
		"architecture":   "voxcpm2",
		"artifact_role":  VoxCPMModelArtifactRole,
		"driver_backend": backend,
		"required_files": []any{"config.json", "tokenizer.json", "tokenizer_config.json"},
	}
	switch backend {
	case VoxCPMBackendStandard:
		values["tensor_contract"] = "voxcpm2-main-v1"
		values["audio_vae_files"] = []any{"audiovae.safetensors", "audiovae.pth"}
	case VoxCPMBackendMLX:
		values["tensor_contract"] = "voxcpm2-mlx-bundle-v1"
		values["forbidden_files"] = []any{"audiovae.safetensors", "audiovae.pth", "tokenization_voxcpm2.py"}
	default:
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	constraints, _ := structpb.NewStruct(values)
	return []*LocalCapabilityRequirement{{
		RequirementId:            VoxCPMModelRequirementID,
		Role:                     LocalCapabilityRequirementRoleMain,
		Presence:                 runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED,
		ResourceKind:             "tts",
		Policy:                   LocalCapabilityRequirementPolicySubstitutable,
		CompatibilityConstraints: constraints,
		DisplayLabel:             "VoxCPM synthesis model",
	}}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (driver VoxCPMDriver) ProjectRecipe(recipeID string, options *structpb.Struct, supportedFeatures []string) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	return driver.projectRecipeForBackend(recipeID, options, supportedFeatures, VoxCPMBackendStandard)
}

func (driver VoxCPMDriver) ProjectRecipeForHost(recipeID string, options *structpb.Struct, supportedFeatures []string, platformTuple string) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	backend, ok := voxCPMBackendForPlatform(platformTuple)
	if !ok {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	return driver.projectRecipeForBackend(recipeID, options, supportedFeatures, backend)
}

func (driver VoxCPMDriver) projectRecipeForBackend(recipeID string, options *structpb.Struct, supportedFeatures []string, backend string) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	if recipeID != VoxCPMRecipeID {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	return driver.interpretForBackend(InterpretInput{PortableConfig: options, SupportedFeatures: supportedFeatures}, backend)
}

func voxCPMBackendForPlatform(platformTuple string) (string, bool) {
	switch strings.ToLower(strings.TrimSpace(platformTuple)) {
	case "windows/amd64":
		return VoxCPMBackendStandard, true
	case "darwin/arm64":
		return VoxCPMBackendMLX, true
	default:
		return "", false
	}
}

func (driver VoxCPMDriver) ProjectModelAssetBinding(input ModelAssetBindingInput) (ModelAssetBindingProjection, runtimev1.LocalCapabilityReason) {
	if input.Requirement == nil || input.Requirement.GetRequirementId() != VoxCPMModelRequirementID || input.Requirement.GetCompatibilityConstraints() == nil ||
		filepath.Ext(strings.ToLower(input.Entry.RelativePath)) != ".safetensors" {
		return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	tensors, ok := safetensorsTensorFacts(input.Entry.FormatProbe)
	if !ok {
		return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	constraints := input.Requirement.GetCompatibilityConstraints().GetFields()
	required, ok := modelAssetRequirementStrings(input.Requirement, "required_files")
	if !ok || constraints["architecture"].GetStringValue() != "voxcpm2" {
		return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	for _, relativePath := range required {
		if _, exists := modelAssetFileFact(input, relativePath); !exists {
			return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
		}
	}
	config, exists := modelAssetFileFact(input, "config.json")
	if !exists || !voxcpm2ConfigProbeValid(config.FormatProbe) {
		return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	switch constraints["driver_backend"].GetStringValue() {
	case VoxCPMBackendStandard:
		audioVAEFiles, valid := modelAssetRequirementStrings(input.Requirement, "audio_vae_files")
		if !valid || constraints["tensor_contract"].GetStringValue() != "voxcpm2-main-v1" || !modelAssetDeclaresAnyFileFact(input, audioVAEFiles) || !voxcpm2MainTensorFacts(tensors) {
			return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
		}
	case VoxCPMBackendMLX:
		forbidden, valid := modelAssetRequirementStrings(input.Requirement, "forbidden_files")
		if !valid || constraints["tensor_contract"].GetStringValue() != "voxcpm2-mlx-bundle-v1" || modelAssetDeclaresAnyFileFact(input, forbidden) {
			return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
		}
	default:
		return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	return validatedModelAssetBindingProjection(input, ModelAssetDescriptor{
		Kind: runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_TTS, Engine: "speech", Family: VoxCPMFamily,
		ArtifactRoles: []string{VoxCPMModelArtifactRole}, FormatProbe: input.Entry.FormatProbe,
	}, 0, driver.ValidateBinding)
}

func modelAssetRequirementStrings(requirement *LocalCapabilityRequirement, key string) ([]string, bool) {
	if requirement == nil || requirement.GetCompatibilityConstraints() == nil {
		return nil, false
	}
	value := requirement.GetCompatibilityConstraints().GetFields()[key]
	if value == nil || value.GetListValue() == nil || len(value.GetListValue().GetValues()) == 0 {
		return nil, false
	}
	result := make([]string, 0, len(value.GetListValue().GetValues()))
	for _, item := range value.GetListValue().GetValues() {
		text := item.GetStringValue()
		if strings.TrimSpace(text) == "" || text != strings.TrimSpace(text) {
			return nil, false
		}
		result = append(result, text)
	}
	return result, true
}

func modelAssetDeclaresAnyFileFact(input ModelAssetBindingInput, relativePaths []string) bool {
	for _, relativePath := range relativePaths {
		if _, exists := modelAssetFileFact(input, relativePath); exists {
			return true
		}
	}
	return false
}

func voxcpm2ConfigProbeValid(probe []byte) bool {
	var config struct {
		Architecture string `json:"architecture"`
	}
	return json.Unmarshal(probe, &config) == nil && config.Architecture == "voxcpm2"
}

func voxcpm2MainTensorFacts(tensors map[string]safetensorsTensorFact) bool {
	want := map[string][]int64{
		"base_lm.embed_tokens.weight": {73448, 2048},
		"feat_encoder.in_proj.weight": {1024, 64},
		"fsq_layer.in_proj.weight":    {512, 2048},
		"stop_head.weight":            {2, 2048},
	}
	for name, shape := range want {
		tensor, ok := tensors[name]
		if !ok || !int64SlicesEqual(tensor.Shape, shape) {
			return false
		}
	}
	return true
}

func (VoxCPMDriver) ValidateBinding(requirement *LocalCapabilityRequirement, binding *ModelAssetExactBinding, asset ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	if requirement == nil || binding == nil || requirement.GetRequirementId() != VoxCPMModelRequirementID || binding.GetRequirementId() != VoxCPMModelRequirementID {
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
	if asset.Kind != runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_TTS || asset.Engine != "speech" || asset.Family != VoxCPMFamily || !contains(asset.ArtifactRoles, VoxCPMModelArtifactRole) {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (driver VoxCPMDriver) ValidateCombination(requirements []*LocalCapabilityRequirement, bindings []*ModelAssetExactBinding, assets []ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	return validateQwen3SpeechCombination(requirements, bindings, assets, driver.ValidateBinding)
}

func (VoxCPMDriver) PlanSpeechSynthesizeInvocation(input SpeechSynthesizeInvocationInput) (*SpeechSynthesizeInvocationPlan, error) {
	return planVoxCPMSynthesisForHost(input, runtime.GOOS+"/"+runtime.GOARCH)
}

func planVoxCPMSynthesisForHost(input SpeechSynthesizeInvocationInput, platform string) (*SpeechSynthesizeInvocationPlan, error) {
	backend, ok := voxCPMBackendForPlatform(platform)
	if !ok {
		return nil, invocationError(InvocationFailureUnsupported, fmt.Errorf("VoxCPM2 synthesis is unsupported on %s", platform))
	}
	if !emptySpeechPortableConfig(input.PortableConfig) {
		return nil, invocationError(InvocationFailureInvalidConfig, fmt.Errorf("voxcpm portable config must be empty"))
	}
	binding, err := exactQwen3SpeechBinding(input.ExactBindings, VoxCPMModelRequirementID)
	if err != nil {
		return nil, invocationError(InvocationFailureInvalidBinding, err)
	}
	request, err := validateVoxCPMSynthesizeRequest(input.Request)
	if err != nil {
		return nil, err
	}
	identityInput := SpeechSpecIdentityInput(request)
	performanceInput := SpeechSpecPerformanceInput(request)
	if input.References != nil && ((identityInput != nil) != (len(input.References.IdentityAudio) > 0) || (performanceInput != nil) != (len(input.References.PerformanceAudio) > 0)) {
		return nil, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("undeclared speech reference bytes"))
	}
	if identityInput != nil || performanceInput != nil {
		if backend != VoxCPMBackendStandard {
			return nil, invocationError(InvocationFailureUnsupported, fmt.Errorf("reference-conditioned VoxCPM synthesis is not admitted on this backend"))
		}
		if input.References == nil || (identityInput != nil) != (len(input.References.IdentityAudio) > 0) || (performanceInput != nil) != (len(input.References.PerformanceAudio) > 0) || len(input.References.IdentityAudio) > 32<<20 || len(input.References.PerformanceAudio) > 32<<20 {
			return nil, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("VoxCPM captured references are missing or inconsistent"))
		}
	}
	var mlx *VoxCPMMLXPackage
	if backend == VoxCPMBackendMLX {
		if !filepath.IsAbs(binding.BundleDir) || len(binding.DeclaredFiles) == 0 {
			return nil, invocationError(InvocationFailureInvalidBinding, fmt.Errorf("VoxCPM2 MLX requires the captured model directory"))
		}
		mlx, err = captureVoxCPMMLXPackage(input.DependencySources)
		if err != nil {
			return nil, err
		}
	}
	return &SpeechSynthesizeInvocationPlan{
		mlxPackage:   mlx,
		references:   cloneSpeechReferences(input.References),
		driverID:     VoxCPMDriverID,
		modelAssetID: binding.ModelAssetID,
		modelFiles:   []InvocationExactBinding{binding},
		request:      request,
	}, nil
}

func validateVoxCPMSynthesizeRequest(value *runtimev1.SpeechSynthesizeScenarioSpec) (*runtimev1.SpeechSynthesizeScenarioSpec, error) {
	request, _ := proto.Clone(value).(*runtimev1.SpeechSynthesizeScenarioSpec)
	if request == nil || strings.TrimSpace(request.GetText()) == "" {
		return nil, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("voxcpm text is required"))
	}
	if ref := SpeechSpecIdentityInput(request); ref != nil && strings.TrimSpace(ref.GetRef().GetArtifactId()) == "" {
		return nil, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("identity audio artifact is required"))
	}
	if ref := SpeechSpecPerformanceInput(request); ref != nil && (strings.TrimSpace(ref.GetRef().GetArtifactId()) == "" || strings.TrimSpace(ref.GetAttributes().GetTranscriptText()) == "" || len(ref.GetAttributes().GetTranscriptText()) > 4096) {
		return nil, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("performance audio and exact transcript are required"))
	}
	format := strings.ToLower(strings.TrimSpace(request.GetAudioFormat()))
	if format != "" && format != "wav" && format != "wave" {
		return nil, invocationError(InvocationFailureUnsupported, fmt.Errorf("voxcpm supports only wav output"))
	}
	if strings.TrimSpace(request.GetLanguage()) != "" || strings.TrimSpace(request.GetEmotion()) != "" ||
		request.SampleRateHz != nil || request.Speed != nil || request.Pitch != nil || request.Volume != nil ||
		(request.GetTimingMode() != runtimev1.SpeechTimingMode_SPEECH_TIMING_MODE_UNSPECIFIED && request.GetTimingMode() != runtimev1.SpeechTimingMode_SPEECH_TIMING_MODE_NONE) ||
		request.GetVoiceRenderHints() != nil {
		return nil, invocationError(InvocationFailureUnsupported, fmt.Errorf("voxcpm request contains unsupported synthesis options"))
	}
	if reference := request.GetVoiceRef(); reference != nil {
		switch reference.GetKind() {
		case runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_UNSPECIFIED:
		case runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_PRESET:
			if strings.TrimSpace(reference.GetPresetVoiceId()) != "default" {
				return nil, invocationError(InvocationFailureUnsupported, fmt.Errorf("voxcpm first release supports only the default synthesis voice"))
			}
		default:
			return nil, invocationError(InvocationFailureUnsupported, fmt.Errorf("voxcpm voice reference kind is unsupported"))
		}
	}
	return request, nil
}
