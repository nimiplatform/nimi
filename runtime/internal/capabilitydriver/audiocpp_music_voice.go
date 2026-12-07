// @nimi-authority: rule.nimi.runtime.ai-provider.audio-separation
// @nimi-authority: rule.nimi.runtime.ai-provider.music-generation
// @nimi-authority: rule.nimi.runtime.ai-provider.music-transcription
// @nimi-authority: rule.nimi.runtime.ai-provider.voice-conversion
// @nimi-authority: rule.nimi.runtime.local-compute.vevo2-macos-cpu
// @nimi-authority: rule.nimi.runtime.local-compute.seed-vc-svc-driver

package capabilitydriver

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/ggufmeta"
	"github.com/nimiplatform/nimi/runtime/internal/musicscore"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/structpb"
)

// --- 2. MiniMaxMusic3AudioCppDriver (music.generate) ---

type MiniMaxMusic3AudioCppDriver struct{}

var (
	_ MusicInvocationDriver           = MiniMaxMusic3AudioCppDriver{}
	_ RecipeCatalogDriver             = MiniMaxMusic3AudioCppDriver{}
	_ CapabilityProfileProjector      = MiniMaxMusic3AudioCppDriver{}
	_ ModelAssetStructuredProbeDriver = MiniMaxMusic3AudioCppDriver{}
)

func (MiniMaxMusic3AudioCppDriver) DeclaredRecipes(capabilityContract string, identity Identity) []RecipeDescriptor {
	return audioCppDeclaredRecipes(capabilityContract, identity)
}

func (MiniMaxMusic3AudioCppDriver) ProbeModelAsset(input ModelAssetFormatProbeInput, source io.ReaderAt, size int64) ([]byte, error) {
	return probeAudioCppAssetFile(input, source, size)
}

func (MiniMaxMusic3AudioCppDriver) ProjectCapabilityProfile(ctx ProfileContext) (*CapabilityProfileSpec, VerificationState, runtimev1.LocalCapabilityReason) {
	if contract := strings.TrimSpace(ctx.CapabilityContract); contract != "" && contract != MiniMaxMusic3CapabilityContract {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_IMPLEMENTATION_UNSUPPORTED
	}
	if rid := strings.TrimSpace(ctx.RecipeID); rid != "" && rid != MiniMaxMusic3RecipeID {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	if !musicStructIsEmpty(ctx.PortableConfig) {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	if len(ctx.ConfiguredFeatures) != 0 {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
	}
	maxDur := uint32(180)
	defDur := uint32(20)
	spec := &CapabilityProfileSpec{
		WireDialect: AudioCppWireDialect,
		Music: &MusicCapabilityProfileSpec{
			LyricsMode:             runtimev1.CapabilityFieldMode_CAPABILITY_FIELD_MODE_REQUIRED,
			MaxDurationSeconds:     &maxDur,
			DefaultDurationSeconds: &defDur,
			SupportsSeed:           true,
			ScoreMode:              runtimev1.CapabilityFieldMode_CAPABILITY_FIELD_MODE_UNSUPPORTED,
			SupportedOutputFormats: []string{"wav"},
		},
	}
	normalized, err := NormalizeCapabilityProfileSpec(spec)
	if err != nil {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	state := VerificationStateUnverified
	if profileBindingsHaveVerifiedSlots(ctx.Bindings, MiniMaxMusic3RequirementID) {
		state = VerificationStateVerified
	}
	return normalized, state, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (MiniMaxMusic3AudioCppDriver) ImplementationSupportedFeatures(recipeID string) ([]string, runtimev1.LocalCapabilityReason) {
	if strings.TrimSpace(recipeID) != MiniMaxMusic3RecipeID {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (MiniMaxMusic3AudioCppDriver) Interpret(input InterpretInput) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	if input.RecipeID != MiniMaxMusic3RecipeID || !musicStructIsEmpty(input.PortableConfig) {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	if len(input.SupportedFeatures) != 0 {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
	}
	constraints, _ := structpb.NewStruct(map[string]any{"asset_kind": "music", "model_family": "minimax-music3", "artifact_role": "music_model", "format": "gguf-bundle"})
	return []*LocalCapabilityRequirement{{
		RequirementId:            MiniMaxMusic3RequirementID,
		Role:                     LocalCapabilityRequirementRoleMain,
		Presence:                 runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED,
		ResourceKind:             "music",
		Policy:                   LocalCapabilityRequirementPolicySubstitutable,
		CompatibilityConstraints: constraints,
		DisplayLabel:             "MiniMax-Music3 Q4/Q8/Q4 bundle",
	}}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (d MiniMaxMusic3AudioCppDriver) ProjectRecipe(recipeID string, options *structpb.Struct, supportedFeatures []string) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	return d.Interpret(InterpretInput{RecipeID: recipeID, PortableConfig: options, SupportedFeatures: supportedFeatures})
}

func resolveMiniMaxMusic3GGUFs(files []string) (languageModel, rvqDecoder, flowTransformer string, ok bool) {
	meta := loadAudioCppDescriptorTable().specializedByID["minimax_music3"]
	present := make(map[string]bool, len(files))
	for _, raw := range files {
		rel := strings.TrimPrefix(filepath.ToSlash(strings.TrimSpace(raw)), "/")
		if rel == "" {
			continue
		}
		present[rel] = true
		if !ggufmeta.IsGGUFExtension(rel) || strings.Contains(rel, "/") {
			continue
		}
		lower := strings.ToLower(rel)
		switch {
		case strings.HasPrefix(lower, "language_model"):
			if languageModel != "" {
				return "", "", "", false
			}
			languageModel = rel
		case strings.HasPrefix(lower, "rvq_depth_decoder"):
			if rvqDecoder != "" {
				return "", "", "", false
			}
			rvqDecoder = rel
		case strings.HasPrefix(lower, "transformer"):
			if flowTransformer != "" {
				return "", "", "", false
			}
			flowTransformer = rel
		}
	}
	for _, req := range meta.RequiredFiles {
		if !present[req] {
			return "", "", "", false
		}
	}
	if languageModel == "" || rvqDecoder == "" || flowTransformer == "" {
		return "", "", "", false
	}
	return languageModel, rvqDecoder, flowTransformer, true
}

func (MiniMaxMusic3AudioCppDriver) ProjectModelAssetBinding(input ModelAssetBindingInput) (ModelAssetBindingProjection, runtimev1.LocalCapabilityReason) {
	if input.Requirement == nil || input.Binding == nil || input.Requirement.GetRequirementId() != MiniMaxMusic3RequirementID || input.Binding.GetRequirementId() != MiniMaxMusic3RequirementID || strings.TrimSpace(input.Binding.GetVerifiedContentId()) == "" {
		return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	meta := loadAudioCppDescriptorTable().specializedByID["minimax_music3"]
	if !audioCppRequiredStructuralFilesPresent(input.Files, meta.RequiredFiles, meta.RequiredGGUFPrefixes) {
		return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_CONTENT_MISMATCH
	}
	names := make([]string, 0, len(input.Files))
	var langEntry ModelAssetFileFact
	for _, file := range input.Files {
		if file.SizeBytes <= 0 {
			return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
		}
		if ggufmeta.IsGGUFExtension(file.RelativePath) && !musicGGUFProbe(file.FormatProbe) {
			return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
		}
		names = append(names, file.RelativePath)
	}
	langName, _, _, ok := resolveMiniMaxMusic3GGUFs(names)
	if !ok {
		return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_CONTENT_MISMATCH
	}
	langEntry, ok = modelAssetFileFact(input, langName)
	if !ok || !musicGGUFProbe(langEntry.FormatProbe) {
		return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	descriptor := ModelAssetDescriptor{
		Kind:          runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_MUSIC,
		Family:        "minimax-music3",
		Engine:        "audio-cpp",
		ArtifactRoles: []string{"music_model"},
		FormatProbe:   append([]byte(nil), langEntry.FormatProbe...),
	}
	return validatedModelAssetBindingProjection(input, descriptor, 5000, (MiniMaxMusic3AudioCppDriver{}).ValidateBinding)
}

func (MiniMaxMusic3AudioCppDriver) ValidateBinding(requirement *LocalCapabilityRequirement, binding *ModelAssetExactBinding, asset ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	if requirement == nil || binding == nil || requirement.GetRequirementId() != MiniMaxMusic3RequirementID || binding.GetRequirementId() != MiniMaxMusic3RequirementID || strings.TrimSpace(binding.GetVerifiedContentId()) == "" || asset.Kind != runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_MUSIC || asset.Family != "minimax-music3" || asset.Engine != "audio-cpp" || !contains(asset.ArtifactRoles, "music_model") || !musicGGUFProbe(asset.FormatProbe) {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (d MiniMaxMusic3AudioCppDriver) ValidateCombination(requirements []*LocalCapabilityRequirement, bindings []*ModelAssetExactBinding, assets []ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	if len(requirements) != 1 || len(bindings) != 1 || len(assets) != 1 {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
	}
	return d.ValidateBinding(requirements[0], bindings[0], assets[0])
}

func (MiniMaxMusic3AudioCppDriver) EffectiveRequestDefaults(string, *structpb.Struct) map[string]string {
	return nil
}

func (MiniMaxMusic3AudioCppDriver) PlanMusicInvocation(input MusicInvocationInput) (*MusicInvocationPlan, error) {
	backend, err := resolveAudioCppPackageBackend(input.Package, "minimax_music3", true)
	if err != nil {
		if strings.Contains(err.Error(), "float32 output requires version") {
			return nil, invocationError(InvocationFailureUnsupported, err)
		}
		return nil, invocationError(InvocationFailureInvalidConfig, err)
	}
	if input.RecipeID != MiniMaxMusic3RecipeID || !musicStructIsEmpty(input.PortableConfig) {
		return nil, invocationError(InvocationFailureInvalidConfig, fmt.Errorf("MiniMax-Music3 recipe or portable config is invalid"))
	}
	if len(input.ExactBindings) != 1 || input.ExactBindings[0].RequirementID != MiniMaxMusic3RequirementID || strings.TrimSpace(input.ExactBindings[0].VerifiedContentID) == "" {
		return nil, invocationError(InvocationFailureInvalidBinding, fmt.Errorf("MiniMax-Music3 requires one verified bundle"))
	}
	binding := cloneInvocationExactBindings(input.ExactBindings)[0]
	langName, rvqName, transName, ok := resolveMiniMaxMusic3GGUFs(binding.DeclaredFiles)
	if !ok {
		return nil, invocationError(InvocationFailureInvalidBinding, fmt.Errorf("MiniMax-Music3 bundle manifest is incomplete"))
	}
	modelRoot := strings.TrimSpace(binding.BundleDir)
	if modelRoot == "" || !filepath.IsAbs(modelRoot) {
		return nil, invocationError(InvocationFailureInvalidBinding, fmt.Errorf("MiniMax-Music3 bundle root must be absolute"))
	}
	if err := validateMiniMaxMusic3Request(input.Request, input.Extensions); err != nil {
		return nil, err
	}
	staging := strings.TrimSpace(input.StagingWAVPath)
	if !filepath.IsAbs(staging) || !strings.EqualFold(filepath.Ext(staging), ".wav") {
		return nil, invocationError(InvocationFailureInvalidConfig, fmt.Errorf("MiniMax-Music3 staging WAV path is invalid"))
	}
	language := filepath.Join(modelRoot, langName)
	duration := input.Request.GetDurationSeconds()
	if duration == 0 {
		duration = 20
	}
	rvq := filepath.Join(modelRoot, rvqName)
	transformer := filepath.Join(modelRoot, transName)
	hasher := sha256.New()
	for _, value := range append(invocationExactBindingIdentity(binding), input.Package.AudioCppPackageID, input.Package.AudioCppSelectedSourceRecordID, input.Package.CUDA13DependencyID, input.Package.CUDA13SelectedSourceRecordID, MiniMaxMusic3DriverDialect) {
		_, _ = hasher.Write([]byte(value))
		_, _ = hasher.Write([]byte{0})
	}
	plan := &MusicInvocationPlan{
		processKey: hex.EncodeToString(hasher.Sum(nil)), loadoutID: strings.TrimSpace(input.LoadoutID), recipeID: MiniMaxMusic3RecipeID,
		driverIdentity: Identity{ImplementationID: MiniMaxMusic3ImplementationID, DriverID: MiniMaxMusic3DriverID, DriverDialect: MiniMaxMusic3DriverDialect},
		modelBinding:   binding, modelRoot: modelRoot, languageModelPath: language, rvqDepthDecoderPath: rvq, flowTransformerPath: transformer,
		audioCppPackageID: input.Package.AudioCppPackageID, audioCppSelectedSourceRecordID: input.Package.AudioCppSelectedSourceRecordID,
		audioCppRoot: filepath.Clean(input.Package.AudioCppRoot), audioCppExecutablePath: filepath.Clean(input.Package.AudioCppExecutablePath),
		cuda13DependencyID: input.Package.CUDA13DependencyID, cuda13SelectedSourceRecordID: input.Package.CUDA13SelectedSourceRecordID,
		cuda13Root: cleanIfNonEmpty(input.Package.CUDA13Root),
		prompt:     input.Request.GetPrompt(), lyrics: input.Request.GetLyrics(), durationBudgetSeconds: int(duration),
		numInferenceSteps: 30, guidanceScale: 1.7, arGuidanceScale: 1.5, topK: 50, seed: uint64(input.Request.GetSeed()),
		memorySaver: true, stagingWAVPath: filepath.Clean(staging),
		expectedSampleRate: 44100, expectedChannels: 2, expectedBitsPerSample: 32,
	}
	plan.cliArgs = []string{
		"--task", "gen", "--family", "minimax_music3", "--model", plan.modelRoot, "--backend", backend,
		"--session-option", "minimax_music3.language_model_gguf=" + langName,
		"--session-option", "minimax_music3.rvq_depth_decoder_gguf=" + rvqName,
		"--session-option", "minimax_music3.flow_transformer_gguf=" + transName,
		"--session-option", "minimax_music3.mem_saver=" + strconv.FormatBool(plan.memorySaver),
		"--text", plan.prompt, "--request-option", "lyrics=" + plan.lyrics,
		"--request-option", "duration_sec=" + strconv.Itoa(plan.durationBudgetSeconds),
		"--request-option", "num_inference_steps=" + strconv.Itoa(plan.numInferenceSteps),
		"--request-option", "guidance_scale=" + strconv.FormatFloat(plan.guidanceScale, 'g', -1, 64),
		"--request-option", "ar_guidance_scale=" + strconv.FormatFloat(plan.arGuidanceScale, 'g', -1, 64),
		"--request-option", "top_k=" + strconv.Itoa(plan.topK), "--request-option", "seed=" + strconv.FormatUint(plan.seed, 10),
		"--out", plan.stagingWAVPath, "--out-format", "float32", "--metrics",
	}
	return plan, nil
}

func validateMiniMaxMusic3Request(request *runtimev1.MusicGenerateScenarioSpec, extensions []*runtimev1.ScenarioExtension) error {
	if MusicSpecVideoReferenceInput(request) != nil {
		return invocationError(InvocationFailureUnsupported, fmt.Errorf("MiniMax-Music3 does not support video reference input"))
	}
	if request == nil || strings.TrimSpace(request.GetPrompt()) == "" || strings.TrimSpace(request.GetLyrics()) == "" {
		return invocationError(InvocationFailureInvalidRequest, fmt.Errorf("MiniMax-Music3 prompt and lyrics are required"))
	}
	if request.GetNegativePrompt() != "" || request.GetStyle() != "" || request.GetTitle() != "" || request.GetInstrumental() || MusicSpecScoreInput(request) != nil || MusicSpecAudioReferenceInput(request) != nil || request.GetReturnGeneratedScore() || request.GetScoreConditioning() != runtimev1.MusicScoreConditioning_MUSIC_SCORE_CONDITIONING_UNSPECIFIED || request.GetDurationSeconds() < 0 || request.GetDurationSeconds() > 180 || len(extensions) != 0 {
		return invocationError(InvocationFailureUnsupported, fmt.Errorf("MiniMax-Music3 request contains unsupported fields"))
	}
	for _, line := range strings.Split(strings.ReplaceAll(request.GetLyrics(), "\r\n", "\n"), "\n") {
		trimmed := strings.TrimLeft(line, " \t")
		if strings.HasPrefix(trimmed, "[") {
			if closeIdx := strings.Index(trimmed, "]"); closeIdx >= 0 && strings.TrimSpace(trimmed[closeIdx+1:]) != "" {
				return invocationError(InvocationFailureUnsupported, fmt.Errorf("MiniMax-Music3 requires section tags on their own line"))
			}
		}
	}
	return nil
}

// --- 3. YuE2AudioCppDriver (music.generate) ---

type YuE2AudioCppDriver struct{}

var (
	_ MusicInvocationDriver           = YuE2AudioCppDriver{}
	_ RecipeCatalogDriver             = YuE2AudioCppDriver{}
	_ CapabilityProfileProjector      = YuE2AudioCppDriver{}
	_ ModelAssetStructuredProbeDriver = YuE2AudioCppDriver{}
)

func (YuE2AudioCppDriver) DeclaredRecipes(capabilityContract string, identity Identity) []RecipeDescriptor {
	return audioCppDeclaredRecipes(capabilityContract, identity)
}

func (YuE2AudioCppDriver) ProbeModelAsset(input ModelAssetFormatProbeInput, source io.ReaderAt, size int64) ([]byte, error) {
	return probeAudioCppAssetFile(input, source, size)
}

func (YuE2AudioCppDriver) ProjectCapabilityProfile(ctx ProfileContext) (*CapabilityProfileSpec, VerificationState, runtimev1.LocalCapabilityReason) {
	if contract := strings.TrimSpace(ctx.CapabilityContract); contract != "" && contract != MiniMaxMusic3CapabilityContract {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_IMPLEMENTATION_UNSUPPORTED
	}
	if rid := strings.TrimSpace(ctx.RecipeID); rid != "" && rid != YuE2RecipeID {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	if !musicStructIsEmpty(ctx.PortableConfig) {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	if len(ctx.ConfiguredFeatures) != 0 {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
	}
	one := uint32(1)
	maxScore := uint64(1 << 20)
	maxDur := uint32(600)
	defDur := uint32(20)
	spec := &CapabilityProfileSpec{
		WireDialect: AudioCppWireDialect,
		InputRoles: []MediaRoleCapabilitySpec{{
			Role:              MediaInputRoleScore,
			MediaKind:         MediaKindScore,
			MinItems:          0,
			MaxItems:          &one,
			MaxItemBytes:      &maxScore,
			AcceptedMIMETypes: []string{"text/vnd.abc"},
			CarrierMode:       MediaCarrierModeArtifactOnly,
		}},
		Music: &MusicCapabilityProfileSpec{
			LyricsMode:             runtimev1.CapabilityFieldMode_CAPABILITY_FIELD_MODE_REQUIRED,
			MaxDurationSeconds:     &maxDur,
			DefaultDurationSeconds: &defDur,
			SupportsSeed:           true,
			SupportsGeneratedScore: true,
			ScoreMode:              runtimev1.CapabilityFieldMode_CAPABILITY_FIELD_MODE_OPTIONAL,
			ScoreFormats:           []runtimev1.MusicScoreFormat{runtimev1.MusicScoreFormat_MUSIC_SCORE_FORMAT_ABC},
			ScoreConditioning: []runtimev1.MusicScoreConditioning{
				runtimev1.MusicScoreConditioning_MUSIC_SCORE_CONDITIONING_MELODY_ONLY,
				runtimev1.MusicScoreConditioning_MUSIC_SCORE_CONDITIONING_MELODY_AND_HARMONY,
			},
			MaxScoreBytes:          &maxScore,
			SupportedOutputFormats: []string{"wav"},
		},
	}
	normalized, err := NormalizeCapabilityProfileSpec(spec)
	if err != nil {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	state := VerificationStateUnverified
	if profileBindingsHaveVerifiedSlots(ctx.Bindings, YuE2RequirementID) {
		state = VerificationStateVerified
	}
	return normalized, state, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (YuE2AudioCppDriver) ImplementationSupportedFeatures(recipe string) ([]string, runtimev1.LocalCapabilityReason) {
	if recipe != YuE2RecipeID {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (d YuE2AudioCppDriver) ProjectRecipe(recipe string, options *structpb.Struct, features []string) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	return d.Interpret(InterpretInput{RecipeID: recipe, PortableConfig: options, SupportedFeatures: features})
}

func (YuE2AudioCppDriver) Interpret(input InterpretInput) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	if input.RecipeID != YuE2RecipeID || !musicStructIsEmpty(input.PortableConfig) {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	if len(input.SupportedFeatures) != 0 {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
	}
	constraints, _ := structpb.NewStruct(map[string]any{"asset_kind": "music", "model_family": "yue2", "artifact_role": "music_model", "format": "gguf-bundle"})
	return []*LocalCapabilityRequirement{{
		RequirementId:            YuE2RequirementID,
		Role:                     LocalCapabilityRequirementRoleMain,
		Presence:                 runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED,
		ResourceKind:             "music",
		Policy:                   LocalCapabilityRequirementPolicySubstitutable,
		CompatibilityConstraints: constraints,
		DisplayLabel:             "YuE2 Q8 with F16 VAE",
	}}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func resolveYuE2GGUFs(files []string) (mainGGUF, vaeGGUF string, ok bool) {
	meta := loadAudioCppDescriptorTable().specializedByID["yue2"]
	present := make(map[string]bool, len(files))
	for _, raw := range files {
		rel := strings.TrimPrefix(filepath.ToSlash(strings.TrimSpace(raw)), "/")
		if rel == "" {
			continue
		}
		present[rel] = true
		if !ggufmeta.IsGGUFExtension(rel) || strings.Contains(rel, "/") {
			continue
		}
		lower := strings.ToLower(rel)
		if strings.HasPrefix(lower, "yue2-vae") {
			if vaeGGUF != "" {
				return "", "", false
			}
			vaeGGUF = rel
		} else if strings.HasPrefix(lower, "yue2-") {
			if mainGGUF != "" {
				return "", "", false
			}
			mainGGUF = rel
		}
	}
	for _, req := range meta.RequiredFiles {
		if !present[req] {
			return "", "", false
		}
	}
	if mainGGUF == "" || vaeGGUF == "" {
		return "", "", false
	}
	return mainGGUF, vaeGGUF, true
}

func (d YuE2AudioCppDriver) ProjectModelAssetBinding(input ModelAssetBindingInput) (ModelAssetBindingProjection, runtimev1.LocalCapabilityReason) {
	if input.Requirement.GetRequirementId() != YuE2RequirementID || input.Binding.GetRequirementId() != YuE2RequirementID || strings.TrimSpace(input.Binding.GetVerifiedContentId()) == "" {
		return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	meta := loadAudioCppDescriptorTable().specializedByID["yue2"]
	if !audioCppRequiredStructuralFilesPresent(input.Files, meta.RequiredFiles, meta.RequiredGGUFPrefixes) {
		return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_CONTENT_MISMATCH
	}
	names := make([]string, 0, len(input.Files))
	for _, file := range input.Files {
		if file.SizeBytes <= 0 {
			return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
		}
		if ggufmeta.IsGGUFExtension(file.RelativePath) && !musicGGUFProbe(file.FormatProbe) {
			return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
		}
		names = append(names, file.RelativePath)
	}
	mainName, _, ok := resolveYuE2GGUFs(names)
	if !ok {
		return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_CONTENT_MISMATCH
	}
	entry, ok := modelAssetFileFact(input, mainName)
	if !ok || !musicGGUFProbe(entry.FormatProbe) {
		return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	return validatedModelAssetBindingProjection(input, ModelAssetDescriptor{
		Kind: runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_MUSIC, Family: "yue2", Engine: "audio-cpp",
		ArtifactRoles: []string{"music_model"}, FormatProbe: append([]byte(nil), entry.FormatProbe...),
	}, 5000, d.ValidateBinding)
}

func (YuE2AudioCppDriver) ValidateBinding(requirement *LocalCapabilityRequirement, binding *ModelAssetExactBinding, asset ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	if requirement.GetRequirementId() != YuE2RequirementID || binding.GetRequirementId() != YuE2RequirementID || strings.TrimSpace(binding.GetVerifiedContentId()) == "" || asset.Kind != runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_MUSIC || asset.Family != "yue2" || asset.Engine != "audio-cpp" || !contains(asset.ArtifactRoles, "music_model") || !musicGGUFProbe(asset.FormatProbe) {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (d YuE2AudioCppDriver) ValidateCombination(requirements []*LocalCapabilityRequirement, bindings []*ModelAssetExactBinding, assets []ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	if len(requirements) != 1 || len(bindings) != 1 || len(assets) != 1 {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
	}
	return d.ValidateBinding(requirements[0], bindings[0], assets[0])
}

func (YuE2AudioCppDriver) EffectiveRequestDefaults(string, *structpb.Struct) map[string]string {
	return nil
}

func (YuE2AudioCppDriver) PlanMusicInvocation(input MusicInvocationInput) (*MusicInvocationPlan, error) {
	bad := func(kind InvocationFailureKind, message string) (*MusicInvocationPlan, error) {
		return nil, invocationError(kind, fmt.Errorf("YuE2 %s", message))
	}
	if input.RecipeID != YuE2RecipeID || !musicStructIsEmpty(input.PortableConfig) {
		return bad(InvocationFailureInvalidConfig, "recipe or portable config is invalid")
	}
	if len(input.ExactBindings) != 1 || input.ExactBindings[0].RequirementID != YuE2RequirementID || strings.TrimSpace(input.ExactBindings[0].VerifiedContentID) == "" {
		return bad(InvocationFailureInvalidBinding, "requires a verified YuE2 bundle")
	}
	binding := cloneInvocationExactBindings(input.ExactBindings)[0]
	mainName, _, ok := resolveYuE2GGUFs(binding.DeclaredFiles)
	if !ok {
		return bad(InvocationFailureInvalidBinding, "bundle manifest is incomplete")
	}
	if !filepath.IsAbs(binding.BundleDir) || filepath.Clean(binding.AbsolutePath) != filepath.Join(filepath.Clean(binding.BundleDir), mainName) {
		return bad(InvocationFailureInvalidBinding, "bundle entry is invalid")
	}
	pkg := input.Package
	backend, err := resolveAudioCppPackageBackend(pkg, "yue2", true)
	if err != nil {
		return bad(InvocationFailureInvalidConfig, err.Error())
	}
	r := input.Request
	if MusicSpecVideoReferenceInput(r) != nil {
		return bad(InvocationFailureUnsupported, "video reference input is unsupported")
	}
	if r == nil || strings.TrimSpace(r.GetPrompt()) == "" || strings.TrimSpace(r.GetLyrics()) == "" || !utf8.ValidString(r.GetPrompt()) || !utf8.ValidString(r.GetLyrics()) || strings.ContainsRune(r.GetPrompt()+r.GetLyrics(), 0) {
		return bad(InvocationFailureInvalidRequest, "style prompt and lyrics are required")
	}
	if r.GetNegativePrompt() != "" || r.GetStyle() != "" || r.GetTitle() != "" || r.GetInstrumental() || MusicSpecAudioReferenceInput(r) != nil || len(input.Extensions) != 0 || r.GetDurationSeconds() < 0 || r.GetDurationSeconds() > 600 {
		return bad(InvocationFailureUnsupported, "request contains unsupported fields")
	}
	if !filepath.IsAbs(input.StagingWAVPath) || filepath.Base(input.StagingWAVPath) != "music.wav" {
		return bad(InvocationFailureInvalidConfig, "requires a private Job directory containing music.wav")
	}
	duration := int(r.GetDurationSeconds())
	if duration == 0 {
		duration = 20
	}
	scoreInput := MusicSpecScoreInput(r)
	generatedScore := scoreInput == nil
	cot := "full"
	if !generatedScore {
		if scoreInput.GetAttributes().GetScoreFormat() != runtimev1.MusicScoreFormat_MUSIC_SCORE_FORMAT_ABC || r.GetReturnGeneratedScore() {
			return bad(InvocationFailureUnsupported, "does not generate another score from a provided ABC input")
		}
		if r.GetScoreConditioning() == runtimev1.MusicScoreConditioning_MUSIC_SCORE_CONDITIONING_MELODY_ONLY {
			cot = "melody"
		} else if r.GetScoreConditioning() != runtimev1.MusicScoreConditioning_MUSIC_SCORE_CONDITIONING_MELODY_AND_HARMONY {
			return bad(InvocationFailureInvalidRequest, "score conditioning is required")
		}
		if err := musicscore.ValidateABC(input.ScoreABC, cot == "melody"); err != nil {
			return bad(InvocationFailureInvalidRequest, err.Error())
		}
	} else if len(input.ScoreABC) != 0 || r.GetScoreConditioning() != runtimev1.MusicScoreConditioning_MUSIC_SCORE_CONDITIONING_UNSPECIFIED {
		return bad(InvocationFailureInvalidRequest, "score content has no declared reference")
	}
	planningTokens := 0
	if generatedScore {
		planningTokens = 4096
	}
	if len(r.GetPrompt())+len(r.GetLyrics())+len(input.ScoreABC)+duration*25+planningTokens+128 > 24576 {
		return bad(InvocationFailureUnsupported, "input and duration exceed the admitted context budget")
	}
	hasher := sha256.New()
	for _, value := range append(invocationExactBindingIdentity(binding), pkg.AudioCppVersion, pkg.AudioCppSelectedSourceRecordID, pkg.CUDA13SelectedSourceRecordID, YuE2DriverDialect) {
		_, _ = hasher.Write([]byte(value))
		_, _ = hasher.Write([]byte{0})
	}
	plan := &MusicInvocationPlan{
		processKey: hex.EncodeToString(hasher.Sum(nil)), loadoutID: input.LoadoutID, recipeID: YuE2RecipeID,
		driverIdentity: Identity{ImplementationID: YuE2ImplementationID, DriverID: YuE2DriverID, DriverDialect: YuE2DriverDialect},
		modelBinding:   binding, modelRoot: filepath.Clean(binding.BundleDir),
		audioCppPackageID: pkg.AudioCppPackageID, audioCppSelectedSourceRecordID: pkg.AudioCppSelectedSourceRecordID,
		audioCppRoot: pkg.AudioCppRoot, audioCppExecutablePath: pkg.AudioCppExecutablePath,
		cuda13DependencyID: pkg.CUDA13DependencyID, cuda13SelectedSourceRecordID: pkg.CUDA13SelectedSourceRecordID, cuda13Root: pkg.CUDA13Root,
		prompt: r.GetPrompt(), lyrics: r.GetLyrics(), durationBudgetSeconds: duration, seed: 1234,
		stagingWAVPath: input.StagingWAVPath, expectedSampleRate: 48000, expectedChannels: 2, expectedBitsPerSample: 32,
		outputObserver: func() MusicOutputObserver { return &yue2OutputObserver{expectGeneratedScore: generatedScore} },
	}
	if r.Seed != nil {
		plan.seed = uint64(r.GetSeed())
	}
	directory := filepath.Dir(plan.stagingWAVPath)
	options := map[string]string{"style": plan.prompt, "cot": cot, "seed": strconv.FormatUint(plan.seed, 10), "abc_max_tokens": "4096", "semantic_max_tokens": strconv.Itoa(duration * 25)}
	if generatedScore {
		plan.stagingScorePath = filepath.Join(directory, "music", "score.abc")
	} else {
		plan.scoreInputPath = filepath.Join(directory, "input.abc")
		plan.scoreInput = append([]byte(nil), input.ScoreABC...)
		options["abc_file"] = plan.scoreInputPath
	}
	plan.requestJSONPath = filepath.Join(directory, "request.json")
	var encodeErr error
	plan.requestJSON, encodeErr = json.Marshal(map[string]any{"requests": []any{map[string]any{"id": "music", "lyrics": plan.lyrics, "options": options}}})
	if encodeErr != nil {
		return bad(InvocationFailureInvalidRequest, "request could not be encoded")
	}
	plan.cliArgs = []string{"--task", "gen", "--family", "yue2", "--model", plan.modelRoot, "--backend", backend, "--request-sequence", plan.requestJSONPath, "--out-dir", directory, "--out-format", "float32", "--metrics", "--log"}
	return plan, nil
}

func yue2DeclaredFiles() []string {
	meta := loadAudioCppDescriptorTable().specializedByID["yue2"]
	files := append([]string{"yue2-3b-q8_0.gguf", "yue2-vae-f16.gguf"}, meta.RequiredFiles...)
	sort.Strings(files)
	return files
}

// --- 4. HTDemucsAudioCppDriver (audio.separate) ---

type HTDemucsAudioCppDriver struct{}

var (
	_ AudioSeparateInvocationDriver   = HTDemucsAudioCppDriver{}
	_ RecipeCatalogDriver             = HTDemucsAudioCppDriver{}
	_ CapabilityProfileProjector      = HTDemucsAudioCppDriver{}
	_ ModelAssetStructuredProbeDriver = HTDemucsAudioCppDriver{}
)

func (HTDemucsAudioCppDriver) DeclaredRecipes(capabilityContract string, identity Identity) []RecipeDescriptor {
	return audioCppDeclaredRecipes(capabilityContract, identity)
}

func (HTDemucsAudioCppDriver) ProbeModelAsset(input ModelAssetFormatProbeInput, source io.ReaderAt, size int64) ([]byte, error) {
	return probeAudioCppAssetFile(input, source, size)
}

func (HTDemucsAudioCppDriver) ProjectCapabilityProfile(ctx ProfileContext) (*CapabilityProfileSpec, VerificationState, runtimev1.LocalCapabilityReason) {
	if contract := strings.TrimSpace(ctx.CapabilityContract); contract != "" && contract != AudioSeparateContract {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_IMPLEMENTATION_UNSUPPORTED
	}
	if rid := strings.TrimSpace(ctx.RecipeID); rid != "" && rid != HTDemucsRecipeID {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	if !musicStructIsEmpty(ctx.PortableConfig) {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	if len(ctx.ConfiguredFeatures) != 0 {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
	}
	one := uint32(1)
	maxWAV := uint64(audioCppMaxTranscriptionWAVSize)
	spec := &CapabilityProfileSpec{
		WireDialect: AudioCppWireDialect,
		InputRoles: []MediaRoleCapabilitySpec{{
			Role:              MediaInputRoleSource,
			MediaKind:         MediaKindAudio,
			MinItems:          1,
			MaxItems:          &one,
			MaxItemBytes:      &maxWAV,
			AcceptedMIMETypes: []string{"audio/wav"},
			CarrierMode:       MediaCarrierModeArtifactOnly,
		}},
	}
	normalized, err := NormalizeCapabilityProfileSpec(spec)
	if err != nil {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	state := VerificationStateUnverified
	if profileBindingsHaveVerifiedSlots(ctx.Bindings, HTDemucsModelRequirementID) {
		state = VerificationStateVerified
	}
	return normalized, state, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (HTDemucsAudioCppDriver) ImplementationSupportedFeatures(recipe string) ([]string, runtimev1.LocalCapabilityReason) {
	if recipe != HTDemucsRecipeID {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (d HTDemucsAudioCppDriver) ProjectRecipe(recipe string, options *structpb.Struct, features []string) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	return d.Interpret(InterpretInput{RecipeID: recipe, PortableConfig: options, SupportedFeatures: features})
}

func (HTDemucsAudioCppDriver) Interpret(input InterpretInput) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	if input.RecipeID != HTDemucsRecipeID || !musicStructIsEmpty(input.PortableConfig) {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	if len(input.SupportedFeatures) != 0 {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
	}
	constraints, _ := structpb.NewStruct(map[string]any{"asset_kind": "music", "model_family": "htdemucs", "artifact_role": "music_model", "format": "gguf"})
	return []*LocalCapabilityRequirement{{
		RequirementId:            HTDemucsModelRequirementID,
		Role:                     LocalCapabilityRequirementRoleMain,
		Presence:                 runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED,
		ResourceKind:             "music",
		Policy:                   LocalCapabilityRequirementPolicySubstitutable,
		CompatibilityConstraints: constraints,
		DisplayLabel:             "HTDemucs q8 GGUF",
	}}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (d HTDemucsAudioCppDriver) ProjectModelAssetBinding(input ModelAssetBindingInput) (ModelAssetBindingProjection, runtimev1.LocalCapabilityReason) {
	entry := input.Entry
	if entry.RelativePath == "" && len(input.Files) == 1 {
		entry = input.Files[0]
	}
	if input.Binding == nil || strings.TrimSpace(input.Binding.GetVerifiedContentId()) == "" || entry.SizeBytes <= 0 || !ggufmeta.IsGGUFExtension(entry.RelativePath) {
		return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_CONTENT_MISMATCH
	}
	facts, ok := inspectAudioCppGGUFProbe(entry.FormatProbe)
	if !ok || (facts.Family != "" && facts.Family != "htdemucs") {
		return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	return validatedModelAssetBindingProjection(input, ModelAssetDescriptor{
		Kind: runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_MUSIC, Family: "htdemucs", Engine: "audio-cpp",
		ArtifactRoles: []string{"music_model"}, FormatProbe: entry.FormatProbe,
	}, 0, d.ValidateBinding)
}

func (HTDemucsAudioCppDriver) ValidateBinding(requirement *LocalCapabilityRequirement, binding *ModelAssetExactBinding, asset ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	if requirement.GetRequirementId() != HTDemucsModelRequirementID || binding.GetRequirementId() != HTDemucsModelRequirementID || strings.TrimSpace(binding.GetVerifiedContentId()) == "" || asset.Kind != runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_MUSIC || asset.Family != "htdemucs" || asset.Engine != "audio-cpp" || !contains(asset.ArtifactRoles, "music_model") {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	facts, ok := inspectAudioCppGGUFProbe(asset.FormatProbe)
	if !ok || (facts.Family != "" && facts.Family != "htdemucs") {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (d HTDemucsAudioCppDriver) ValidateCombination(requirements []*LocalCapabilityRequirement, bindings []*ModelAssetExactBinding, assets []ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	if len(requirements) != 1 || len(bindings) != 1 || len(assets) != 1 {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
	}
	return d.ValidateBinding(requirements[0], bindings[0], assets[0])
}

func (HTDemucsAudioCppDriver) EffectiveRequestDefaults(string, *structpb.Struct) map[string]string {
	return nil
}

func (HTDemucsAudioCppDriver) PlanAudioSeparateInvocation(input AudioSeparateInvocationInput) (*AudioSeparateInvocationPlan, error) {
	bad := func(kind InvocationFailureKind, message string) (*AudioSeparateInvocationPlan, error) {
		return nil, invocationError(kind, fmt.Errorf("HTDemucs %s", message))
	}
	if !musicStructIsEmpty(input.PortableConfig) {
		return bad(InvocationFailureInvalidConfig, "does not admit portable options")
	}
	if len(input.ExactBindings) != 1 || input.ExactBindings[0].RequirementID != HTDemucsModelRequirementID || strings.TrimSpace(input.ExactBindings[0].VerifiedContentID) == "" {
		return bad(InvocationFailureInvalidBinding, "requires a verified GGUF model")
	}
	binding := cloneInvocationExactBindings(input.ExactBindings)[0]
	if !filepath.IsAbs(binding.AbsolutePath) || !ggufmeta.IsGGUFExtension(binding.AbsolutePath) || len(binding.DeclaredFiles) == 0 {
		return bad(InvocationFailureInvalidBinding, "model entry is invalid")
	}
	pkg := input.Package
	backend, err := resolveAudioCppPackageBackend(pkg, "htdemucs", true)
	if err != nil {
		return bad(InvocationFailureInvalidConfig, err.Error())
	}
	if !filepath.IsAbs(input.StagingDir) || filepath.Clean(input.SourcePath) != filepath.Join(filepath.Clean(input.StagingDir), "source.wav") {
		return bad(InvocationFailureInvalidConfig, "requires a private canonical source.wav")
	}
	info := input.SourceInfo
	if info == nil || info.GetSampleRateHz() != HTDemucsRequiredRateHz || info.GetChannels() != 2 || info.GetFrameCount() == 0 || info.GetFrameCount() > uint64(info.GetSampleRateHz())*600 {
		return bad(InvocationFailureInvalidRequest, "source must be an owned canonical 44100 Hz stereo input")
	}
	request, _ := proto.Clone(input.Request).(*runtimev1.AudioSeparateScenarioSpec)
	if request == nil {
		return bad(InvocationFailureInvalidRequest, "separation request is required")
	}
	outDir := filepath.Join(input.StagingDir, "stems")
	hasher := sha256.New()
	for _, value := range append(invocationExactBindingIdentity(binding), pkg.AudioCppVersion, pkg.AudioCppSelectedSourceRecordID, pkg.CUDA13SelectedSourceRecordID, HTDemucsDriverDialect) {
		_, _ = hasher.Write([]byte(value))
		_, _ = hasher.Write([]byte{0})
	}
	args := []string{"--task", "sep", "--family", "htdemucs", "--model", binding.AbsolutePath, "--backend", backend, "--audio", input.SourcePath, "--out-dir", outDir, "--out-format", "float32"}
	return &AudioSeparateInvocationPlan{
		modelFiles: []InvocationExactBinding{binding}, request: request,
		native: true, nativeProcessKey: hex.EncodeToString(hasher.Sum(nil)),
		nativeDriverIdentity: Identity{ImplementationID: HTDemucsImplementationID, DriverID: HTDemucsDriverID, DriverDialect: HTDemucsDriverDialect},
		nativeModelRoot:      binding.AbsolutePath, nativeAudioCppPackage: pkg,
		nativeCLIArgs: args, sourcePath: input.SourcePath,
		sourceInfo: proto.Clone(info).(*runtimev1.LocalAppAudioInfo), nativeOutDir: outDir,
		includeInstrument: request.GetIncludeInstrumentParts(),
	}, nil
}

// --- 5. SheetSage2AudioCppDriver (music.transcribe) ---

type SheetSage2AudioCppDriver struct{}

var (
	_ MusicTranscriptionInvocationDriver = SheetSage2AudioCppDriver{}
	_ RecipeCatalogDriver                = SheetSage2AudioCppDriver{}
	_ CapabilityProfileProjector         = SheetSage2AudioCppDriver{}
	_ ModelAssetStructuredProbeDriver    = SheetSage2AudioCppDriver{}
)

func (SheetSage2AudioCppDriver) DeclaredRecipes(capabilityContract string, identity Identity) []RecipeDescriptor {
	return audioCppDeclaredRecipes(capabilityContract, identity)
}

func (SheetSage2AudioCppDriver) ProbeModelAsset(input ModelAssetFormatProbeInput, source io.ReaderAt, size int64) ([]byte, error) {
	return probeAudioCppAssetFile(input, source, size)
}

func (SheetSage2AudioCppDriver) ProjectCapabilityProfile(ctx ProfileContext) (*CapabilityProfileSpec, VerificationState, runtimev1.LocalCapabilityReason) {
	if contract := strings.TrimSpace(ctx.CapabilityContract); contract != "" && contract != MusicTranscribeCapabilityContract {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_IMPLEMENTATION_UNSUPPORTED
	}
	if rid := strings.TrimSpace(ctx.RecipeID); rid != "" && rid != SheetSage2RecipeID {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	if !musicStructIsEmpty(ctx.PortableConfig) {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	if len(ctx.ConfiguredFeatures) != 0 {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
	}
	one := uint32(1)
	maxWAV := uint64(audioCppMaxTranscriptionWAVSize)
	maxDur := uint32(600)
	spec := &CapabilityProfileSpec{
		WireDialect: AudioCppWireDialect,
		InputRoles: []MediaRoleCapabilitySpec{{
			Role:              MediaInputRoleSource,
			MediaKind:         MediaKindAudio,
			MinItems:          1,
			MaxItems:          &one,
			MaxItemBytes:      &maxWAV,
			AcceptedMIMETypes: []string{"audio/wav"},
			CarrierMode:       MediaCarrierModeArtifactOnly,
		}},
		Music: &MusicCapabilityProfileSpec{
			MaxDurationSeconds: &maxDur,
			TranscriptionParts: []runtimev1.MusicTranscriptionPart{
				runtimev1.MusicTranscriptionPart_MUSIC_TRANSCRIPTION_PART_LEAD_SHEET,
			},
			TranscriptionOutputFormats: []runtimev1.MusicTranscriptionFormat{
				runtimev1.MusicTranscriptionFormat_MUSIC_TRANSCRIPTION_FORMAT_ABC,
				runtimev1.MusicTranscriptionFormat_MUSIC_TRANSCRIPTION_FORMAT_TIMELINE,
			},
			SupportsRange:          true,
			SupportedOutputFormats: []string{"abc", "timeline"},
		},
	}
	normalized, err := NormalizeCapabilityProfileSpec(spec)
	if err != nil {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	state := VerificationStateUnverified
	if profileBindingsHaveVerifiedSlots(ctx.Bindings, SheetSage2RequirementID) {
		state = VerificationStateVerified
	}
	return normalized, state, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (SheetSage2AudioCppDriver) ImplementationSupportedFeatures(recipe string) ([]string, runtimev1.LocalCapabilityReason) {
	if recipe != SheetSage2RecipeID {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (d SheetSage2AudioCppDriver) ProjectRecipe(recipe string, options *structpb.Struct, features []string) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	return d.Interpret(InterpretInput{RecipeID: recipe, PortableConfig: options, SupportedFeatures: features})
}

func (SheetSage2AudioCppDriver) Interpret(input InterpretInput) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	if input.RecipeID != SheetSage2RecipeID || !musicStructIsEmpty(input.PortableConfig) {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	if len(input.SupportedFeatures) != 0 {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
	}
	constraints, _ := structpb.NewStruct(map[string]any{"asset_kind": "music", "model_family": "sheetsage2", "artifact_role": "music_model", "format": "gguf"})
	return []*LocalCapabilityRequirement{{
		RequirementId:            SheetSage2RequirementID,
		Role:                     LocalCapabilityRequirementRoleMain,
		Presence:                 runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED,
		ResourceKind:             "music",
		Policy:                   LocalCapabilityRequirementPolicySubstitutable,
		CompatibilityConstraints: constraints,
		DisplayLabel:             "SheetSage2 original-dtype GGUF",
	}}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (d SheetSage2AudioCppDriver) ProjectModelAssetBinding(input ModelAssetBindingInput) (ModelAssetBindingProjection, runtimev1.LocalCapabilityReason) {
	entry := input.Entry
	if entry.RelativePath == "" && len(input.Files) == 1 {
		entry = input.Files[0]
	}
	if input.Binding == nil || strings.TrimSpace(input.Binding.GetVerifiedContentId()) == "" || entry.SizeBytes <= 0 || !ggufmeta.IsGGUFExtension(entry.RelativePath) {
		return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_CONTENT_MISMATCH
	}
	facts, ok := inspectAudioCppGGUFProbe(entry.FormatProbe)
	if !ok || (facts.Family != "" && facts.Family != "sheetsage2") {
		return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	return validatedModelAssetBindingProjection(input, ModelAssetDescriptor{
		Kind: runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_MUSIC, Family: "sheetsage2", Engine: "audio-cpp",
		ArtifactRoles: []string{"music_model"}, FormatProbe: entry.FormatProbe,
	}, 5120, d.ValidateBinding)
}

func (SheetSage2AudioCppDriver) ValidateBinding(requirement *LocalCapabilityRequirement, binding *ModelAssetExactBinding, asset ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	if requirement.GetRequirementId() != SheetSage2RequirementID || binding.GetRequirementId() != SheetSage2RequirementID || strings.TrimSpace(binding.GetVerifiedContentId()) == "" || asset.Kind != runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_MUSIC || asset.Family != "sheetsage2" || asset.Engine != "audio-cpp" || !contains(asset.ArtifactRoles, "music_model") {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	facts, ok := inspectAudioCppGGUFProbe(asset.FormatProbe)
	if !ok || (facts.Family != "" && facts.Family != "sheetsage2") {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (d SheetSage2AudioCppDriver) ValidateCombination(requirements []*LocalCapabilityRequirement, bindings []*ModelAssetExactBinding, assets []ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	if len(requirements) != 1 || len(bindings) != 1 || len(assets) != 1 {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
	}
	return d.ValidateBinding(requirements[0], bindings[0], assets[0])
}

func (SheetSage2AudioCppDriver) EffectiveRequestDefaults(string, *structpb.Struct) map[string]string {
	return nil
}

func (SheetSage2AudioCppDriver) PlanMusicTranscriptionInvocation(input MusicTranscriptionInvocationInput) (*MusicInvocationPlan, error) {
	bad := func(kind InvocationFailureKind, message string) (*MusicInvocationPlan, error) {
		return nil, invocationError(kind, fmt.Errorf("SheetSage2 %s", message))
	}
	if input.RecipeID != SheetSage2RecipeID || !musicStructIsEmpty(input.PortableConfig) {
		return bad(InvocationFailureInvalidConfig, "recipe or configuration is invalid")
	}
	if len(input.ExactBindings) != 1 || input.ExactBindings[0].RequirementID != SheetSage2RequirementID || strings.TrimSpace(input.ExactBindings[0].VerifiedContentID) == "" {
		return bad(InvocationFailureInvalidBinding, "requires a verified GGUF model")
	}
	binding := cloneInvocationExactBindings(input.ExactBindings)[0]
	if !filepath.IsAbs(binding.AbsolutePath) || !ggufmeta.IsGGUFExtension(binding.AbsolutePath) || len(binding.DeclaredFiles) == 0 {
		return bad(InvocationFailureInvalidBinding, "model entry is invalid")
	}
	pkg := input.Package
	backend, err := resolveAudioCppPackageBackend(pkg, "sheetsage2", true)
	if err != nil {
		return bad(InvocationFailureInvalidConfig, err.Error())
	}
	if !filepath.IsAbs(input.StagingDir) || filepath.Clean(input.SourcePath) != filepath.Join(filepath.Clean(input.StagingDir), "source.wav") {
		return bad(InvocationFailureInvalidConfig, "requires a private canonical source.wav")
	}
	r := input.Request
	if r == nil || MusicTranscribeSourceInput(r).GetRef().GetArtifactId() == "" || len(r.GetRequestedFormats()) < 1 || len(r.GetRequestedFormats()) > 2 || len(r.GetRequestedParts()) != 1 || r.GetRequestedParts()[0] != runtimev1.MusicTranscriptionPart_MUSIC_TRANSCRIPTION_PART_LEAD_SHEET {
		return bad(InvocationFailureUnsupported, "only lead-sheet ABC and timeline estimates are supported")
	}
	seen := map[runtimev1.MusicTranscriptionFormat]bool{}
	for _, format := range r.GetRequestedFormats() {
		if seen[format] || (format != runtimev1.MusicTranscriptionFormat_MUSIC_TRANSCRIPTION_FORMAT_ABC && format != runtimev1.MusicTranscriptionFormat_MUSIC_TRANSCRIPTION_FORMAT_TIMELINE) {
			return bad(InvocationFailureUnsupported, "requested format is unsupported or duplicated")
		}
		seen[format] = true
	}
	info := input.SourceInfo
	if info == nil || info.GetSampleRateHz() < 8000 || info.GetSampleRateHz() > 96000 || info.GetChannels() < 1 || info.GetChannels() > 2 || info.GetFrameCount() == 0 || info.GetFrameCount() > uint64(info.GetSampleRateHz())*600 {
		return bad(InvocationFailureInvalidRequest, "source audio facts are invalid")
	}
	request := proto.Clone(r).(*runtimev1.MusicTranscribeScenarioSpec)
	sourceItem := MusicTranscribeSourceInput(request)
	if sourceItem.Attributes == nil {
		sourceItem.Attributes = &runtimev1.MediaInputAttributes{}
	}
	if sourceItem.Attributes.AudioRange == nil {
		sourceItem.Attributes.AudioRange = &runtimev1.AudioFrameRange{EndFrame: info.GetFrameCount()}
	}
	rangeValue := sourceItem.Attributes.AudioRange
	if rangeValue.GetEndFrame() <= rangeValue.GetStartFrame() || rangeValue.GetEndFrame() > info.GetFrameCount() {
		return bad(InvocationFailureInvalidRequest, "source range is invalid")
	}
	info = proto.Clone(info).(*runtimev1.LocalAppAudioInfo)
	hasher := sha256.New()
	for _, value := range append(invocationExactBindingIdentity(binding), pkg.AudioCppVersion, pkg.AudioCppSelectedSourceRecordID, pkg.CUDA13SelectedSourceRecordID, SheetSage2DriverDialect) {
		_, _ = hasher.Write([]byte(value))
		_, _ = hasher.Write([]byte{0})
	}
	plan := &MusicInvocationPlan{
		processKey: hex.EncodeToString(hasher.Sum(nil)), loadoutID: input.LoadoutID, recipeID: SheetSage2RecipeID,
		driverIdentity: Identity{ImplementationID: SheetSage2ImplementationID, DriverID: SheetSage2DriverID, DriverDialect: SheetSage2DriverDialect},
		modelBinding:   binding, modelRoot: binding.AbsolutePath,
		audioCppPackageID: pkg.AudioCppPackageID, audioCppSelectedSourceRecordID: pkg.AudioCppSelectedSourceRecordID,
		audioCppRoot: pkg.AudioCppRoot, audioCppExecutablePath: pkg.AudioCppExecutablePath,
		cuda13DependencyID: pkg.CUDA13DependencyID, cuda13SelectedSourceRecordID: pkg.CUDA13SelectedSourceRecordID, cuda13Root: pkg.CUDA13Root,
	}
	plan.transcription = &musicTranscriptionPlan{
		sourcePath: input.SourcePath, scorePath: filepath.Join(input.StagingDir, "score.abc"), eventsPath: filepath.Join(input.StagingDir, "events.json"),
		request: request, sourceInfo: info,
		normalize: func(score, events []byte) (*MusicTranscriptionOutput, error) {
			return normalizeSheetSage2Output(request, info, score, events)
		},
	}
	plan.cliArgs = []string{"--task", "midi", "--family", "sheetsage2", "--model", binding.AbsolutePath, "--audio", input.SourcePath, "--backend", backend, "--out-dir", input.StagingDir, "--metrics", "--log"}
	return plan, nil
}

// --- Shared Voice Conversion Request Validator ---

func validateAudioCppVoiceConvertRequest(input VoiceConvertInvocationInput, family string, maxTargetSeconds uint64) (string, *runtimev1.AudioVoiceConvertScenarioSpec, *runtimev1.LocalAppAudioInfo, *runtimev1.LocalAppAudioInfo, error) {
	bad := func(kind InvocationFailureKind, message string) (string, *runtimev1.AudioVoiceConvertScenarioSpec, *runtimev1.LocalAppAudioInfo, *runtimev1.LocalAppAudioInfo, error) {
		return "", nil, nil, nil, invocationError(kind, fmt.Errorf("voice conversion %s", message))
	}
	backend, err := resolveAudioCppPackageBackend(input.Package, family, true)
	if err != nil {
		return bad(InvocationFailureInvalidConfig, err.Error())
	}
	if !filepath.IsAbs(input.StagingDir) || filepath.Clean(input.SourcePath) != filepath.Join(filepath.Clean(input.StagingDir), "source.wav") {
		return bad(InvocationFailureInvalidConfig, "requires a private canonical source.wav")
	}
	r := input.Request
	sourceVocal := VoiceConvertSourceInput(r)
	if r == nil || sourceVocal.GetRef().GetArtifactId() == "" || r.GetSourceKind() != runtimev1.VoiceConvertSourceKind_VOICE_CONVERT_SOURCE_KIND_SINGING {
		return bad(InvocationFailureUnsupported, "requires an owned singing source vocal")
	}
	target := r.GetTargetVoice()
	reference := VoiceConvertReferenceInput(r)
	switch {
	case reference != nil && target.GetPresetVoiceId() == "" && target.GetVoiceAssetId() == "":
		if reference.GetRef().GetArtifactId() == "" || reference.GetRef().GetArtifactId() == sourceVocal.GetRef().GetArtifactId() {
			return bad(InvocationFailureInvalidRequest, "target reference must be a distinct artifact from the source vocal")
		}
		if filepath.Clean(input.TargetPath) != filepath.Join(filepath.Clean(input.StagingDir), "target.wav") {
			return bad(InvocationFailureInvalidConfig, "requires a private canonical target.wav")
		}
	case target != nil && (target.GetPresetVoiceId() != "" || target.GetVoiceAssetId() != ""):
		return bad(InvocationFailureUnsupported, "this implementation requires a target reference audio carrier")
	default:
		return bad(InvocationFailureInvalidRequest, "exactly one target voice carrier is required")
	}
	shift := int32(0)
	if r.SemitoneShift != nil {
		shift = r.GetSemitoneShift()
	}
	if shift < -12 || shift > 12 {
		return bad(InvocationFailureInvalidRequest, "semitone shift is outside the supported range")
	}
	sourceInfo := input.SourceInfo
	if sourceInfo == nil || sourceInfo.GetSampleRateHz() < 8000 || sourceInfo.GetSampleRateHz() > 96000 || sourceInfo.GetChannels() < 1 || sourceInfo.GetChannels() > 2 || sourceInfo.GetFrameCount() == 0 || sourceInfo.GetFrameCount() > uint64(sourceInfo.GetSampleRateHz())*600 {
		return bad(InvocationFailureInvalidRequest, "source vocal facts are invalid")
	}
	request := proto.Clone(r).(*runtimev1.AudioVoiceConvertScenarioSpec)
	clonedSource := VoiceConvertSourceInput(request)
	if clonedSource.Attributes == nil {
		clonedSource.Attributes = &runtimev1.MediaInputAttributes{}
	}
	if clonedSource.Attributes.AudioRange == nil {
		clonedSource.Attributes.AudioRange = &runtimev1.AudioFrameRange{EndFrame: sourceInfo.GetFrameCount()}
	}
	rangeValue := clonedSource.Attributes.AudioRange
	if rangeValue.GetEndFrame() <= rangeValue.GetStartFrame() || rangeValue.GetEndFrame() > sourceInfo.GetFrameCount() {
		return bad(InvocationFailureInvalidRequest, "source vocal range is invalid")
	}
	sourceInfo = proto.Clone(sourceInfo).(*runtimev1.LocalAppAudioInfo)
	var targetInfo *runtimev1.LocalAppAudioInfo
	if reference != nil {
		targetInfo = proto.Clone(input.TargetInfo).(*runtimev1.LocalAppAudioInfo)
		if targetInfo == nil || targetInfo.GetSampleRateHz() < 8000 || targetInfo.GetSampleRateHz() > 96000 || targetInfo.GetChannels() < 1 || targetInfo.GetChannels() > 2 || targetInfo.GetFrameCount() == 0 || targetInfo.GetFrameCount() > uint64(targetInfo.GetSampleRateHz())*maxTargetSeconds {
			return bad(InvocationFailureInvalidRequest, "target reference facts are invalid")
		}
	}
	return backend, request, sourceInfo, targetInfo, nil
}

// --- 6. VeVo2AudioCppDriver (audio.voice.convert) ---

type VeVo2AudioCppDriver struct{}

var (
	_ VoiceConvertInvocationDriver    = VeVo2AudioCppDriver{}
	_ HostPlatformRecipeDriver        = VeVo2AudioCppDriver{}
	_ RecipeCatalogDriver             = VeVo2AudioCppDriver{}
	_ CapabilityProfileProjector      = VeVo2AudioCppDriver{}
	_ ModelAssetStructuredProbeDriver = VeVo2AudioCppDriver{}
)

func (VeVo2AudioCppDriver) DeclaredRecipes(capabilityContract string, identity Identity) []RecipeDescriptor {
	return audioCppDeclaredRecipes(capabilityContract, identity)
}

func (VeVo2AudioCppDriver) ProbeModelAsset(input ModelAssetFormatProbeInput, source io.ReaderAt, size int64) ([]byte, error) {
	return probeAudioCppAssetFile(input, source, size)
}

func (VeVo2AudioCppDriver) ProjectCapabilityProfile(ctx ProfileContext) (*CapabilityProfileSpec, VerificationState, runtimev1.LocalCapabilityReason) {
	if contract := strings.TrimSpace(ctx.CapabilityContract); contract != "" && contract != VoiceConvertCapabilityContract {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_IMPLEMENTATION_UNSUPPORTED
	}
	if rid := strings.TrimSpace(ctx.RecipeID); rid != "" && rid != VeVo2RecipeID {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	if platform := strings.TrimSpace(ctx.PlatformTuple); platform != "" && platform != "windows/amd64" && platform != "darwin/arm64" {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	if !musicStructIsEmpty(ctx.PortableConfig) {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	if len(ctx.ConfiguredFeatures) != 0 {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
	}
	one := uint32(1)
	maxWAV := uint64(audioCppMaxTranscriptionWAVSize)
	maxSourceSec := uint32(600)
	maxTargetSec := uint32(600)
	minShift := int32(-12)
	maxShift := int32(12)
	spec := &CapabilityProfileSpec{
		WireDialect: AudioCppWireDialect,
		InputRoles: []MediaRoleCapabilitySpec{
			{
				Role:              MediaInputRoleSource,
				MediaKind:         MediaKindAudio,
				MinItems:          1,
				MaxItems:          &one,
				MaxItemBytes:      &maxWAV,
				AcceptedMIMETypes: []string{"audio/wav"},
				CarrierMode:       MediaCarrierModeArtifactOnly,
			},
			{
				Role:              MediaInputRoleReference,
				MediaKind:         MediaKindAudio,
				MinItems:          1,
				MaxItems:          &one,
				MaxItemBytes:      &maxWAV,
				AcceptedMIMETypes: []string{"audio/wav"},
				CarrierMode:       MediaCarrierModeArtifactOnly,
			},
		},
		Speech: &SpeechCapabilityProfileSpec{
			SupportedAudioFormats:       []string{"wav"},
			SupportsLocalOnly:           true,
			MaxReferenceBytes:           &maxWAV,
			MaxReferenceDurationSeconds: &maxTargetSec,
			MinSemitoneShift:            &minShift,
			MaxSemitoneShift:            &maxShift,
			MaxSourceDurationSeconds:    &maxSourceSec,
			SupportsSemitoneShift:       true,
			SupportsRange:               true,
		},
	}
	normalized, err := NormalizeCapabilityProfileSpec(spec)
	if err != nil {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	state := VerificationStateUnverified
	if profileBindingsHaveVerifiedSlots(ctx.Bindings, VeVo2RequirementID) {
		state = VerificationStateVerified
	}
	return normalized, state, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (VeVo2AudioCppDriver) ImplementationSupportedFeatures(recipe string) ([]string, runtimev1.LocalCapabilityReason) {
	if recipe != VeVo2RecipeID {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (d VeVo2AudioCppDriver) ProjectRecipe(recipe string, options *structpb.Struct, features []string) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	return d.Interpret(InterpretInput{RecipeID: recipe, PortableConfig: options, SupportedFeatures: features})
}

func (d VeVo2AudioCppDriver) ProjectRecipeForHost(recipe string, options *structpb.Struct, features []string, platform string) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	if platform != "windows/amd64" && platform != "darwin/arm64" {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	return d.ProjectRecipe(recipe, options, features)
}

func (VeVo2AudioCppDriver) Interpret(input InterpretInput) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	if input.RecipeID != VeVo2RecipeID || !musicStructIsEmpty(input.PortableConfig) {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	if len(input.SupportedFeatures) != 0 {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
	}
	constraints, _ := structpb.NewStruct(map[string]any{"asset_kind": "music", "model_family": "vevo2", "artifact_role": "music_model", "format": "gguf"})
	return []*LocalCapabilityRequirement{{
		RequirementId:            VeVo2RequirementID,
		Role:                     LocalCapabilityRequirementRoleMain,
		Presence:                 runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED,
		ResourceKind:             "music",
		Policy:                   LocalCapabilityRequirementPolicySubstitutable,
		CompatibilityConstraints: constraints,
		DisplayLabel:             "VeVo2 q8 GGUF",
	}}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (d VeVo2AudioCppDriver) ProjectModelAssetBinding(input ModelAssetBindingInput) (ModelAssetBindingProjection, runtimev1.LocalCapabilityReason) {
	entry := input.Entry
	if entry.RelativePath == "" && len(input.Files) == 1 {
		entry = input.Files[0]
	}
	if input.Binding == nil || strings.TrimSpace(input.Binding.GetVerifiedContentId()) == "" || entry.SizeBytes <= 0 || !ggufmeta.IsGGUFExtension(entry.RelativePath) {
		return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_CONTENT_MISMATCH
	}
	facts, ok := inspectAudioCppGGUFProbe(entry.FormatProbe)
	if !ok || (facts.Family != "" && facts.Family != "vevo2") {
		return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	return validatedModelAssetBindingProjection(input, ModelAssetDescriptor{
		Kind: runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_MUSIC, Family: "vevo2", Engine: "audio-cpp",
		ArtifactRoles: []string{"music_model"}, FormatProbe: entry.FormatProbe,
	}, 0, d.ValidateBinding)
}

func (VeVo2AudioCppDriver) ValidateBinding(requirement *LocalCapabilityRequirement, binding *ModelAssetExactBinding, asset ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	if requirement.GetRequirementId() != VeVo2RequirementID || binding.GetRequirementId() != VeVo2RequirementID || strings.TrimSpace(binding.GetVerifiedContentId()) == "" || asset.Kind != runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_MUSIC || asset.Family != "vevo2" || asset.Engine != "audio-cpp" || !contains(asset.ArtifactRoles, "music_model") {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	facts, ok := inspectAudioCppGGUFProbe(asset.FormatProbe)
	if !ok || (facts.Family != "" && facts.Family != "vevo2") {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (d VeVo2AudioCppDriver) ValidateCombination(requirements []*LocalCapabilityRequirement, bindings []*ModelAssetExactBinding, assets []ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	if len(requirements) != 1 || len(bindings) != 1 || len(assets) != 1 {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
	}
	return d.ValidateBinding(requirements[0], bindings[0], assets[0])
}

func (VeVo2AudioCppDriver) EffectiveRequestDefaults(string, *structpb.Struct) map[string]string {
	return nil
}

func (VeVo2AudioCppDriver) PlanVoiceConvertInvocation(input VoiceConvertInvocationInput) (*MusicInvocationPlan, error) {
	bad := func(kind InvocationFailureKind, message string) (*MusicInvocationPlan, error) {
		return nil, invocationError(kind, fmt.Errorf("VeVo2 %s", message))
	}
	if input.RecipeID != VeVo2RecipeID || !musicStructIsEmpty(input.PortableConfig) {
		return bad(InvocationFailureInvalidConfig, "recipe or configuration is invalid")
	}
	if len(input.ExactBindings) != 1 || input.ExactBindings[0].RequirementID != VeVo2RequirementID || strings.TrimSpace(input.ExactBindings[0].VerifiedContentID) == "" {
		return bad(InvocationFailureInvalidBinding, "requires a verified GGUF model")
	}
	binding := cloneInvocationExactBindings(input.ExactBindings)[0]
	if !filepath.IsAbs(binding.AbsolutePath) || !ggufmeta.IsGGUFExtension(binding.AbsolutePath) || len(binding.DeclaredFiles) == 0 {
		return bad(InvocationFailureInvalidBinding, "model entry is invalid")
	}
	backend, request, sourceInfo, targetInfo, err := validateAudioCppVoiceConvertRequest(input, "vevo2", 600)
	if err != nil {
		return nil, err
	}
	pkg := input.Package
	shift := request.GetSemitoneShift()
	outPath := filepath.Join(input.StagingDir, "vocal.wav")
	hasher := sha256.New()
	for _, value := range append(invocationExactBindingIdentity(binding), pkg.AudioCppVersion, pkg.AudioCppPackageID, pkg.AudioCppSelectedSourceRecordID, pkg.CUDA13SelectedSourceRecordID, VeVo2DriverDialect) {
		_, _ = hasher.Write([]byte(value))
		_, _ = hasher.Write([]byte{0})
	}
	plan := &MusicInvocationPlan{
		processKey: hex.EncodeToString(hasher.Sum(nil)), loadoutID: input.LoadoutID, recipeID: VeVo2RecipeID,
		driverIdentity: Identity{ImplementationID: VeVo2ImplementationID, DriverID: VeVo2DriverID, DriverDialect: VeVo2DriverDialect},
		modelBinding:   binding, modelRoot: binding.AbsolutePath,
		audioCppPackageID: pkg.AudioCppPackageID, audioCppSelectedSourceRecordID: pkg.AudioCppSelectedSourceRecordID,
		audioCppRoot: pkg.AudioCppRoot, audioCppExecutablePath: pkg.AudioCppExecutablePath,
		cuda13DependencyID: pkg.CUDA13DependencyID, cuda13SelectedSourceRecordID: pkg.CUDA13SelectedSourceRecordID, cuda13Root: pkg.CUDA13Root,
		stagingWAVPath: outPath, expectedSampleRate: 24000, expectedChannels: 1, expectedBitsPerSample: 32,
	}
	plan.voiceConvert = &voiceConvertPlan{sourcePath: input.SourcePath, targetPath: input.TargetPath, outPath: outPath, request: request, sourceInfo: sourceInfo, targetInfo: targetInfo}
	usePitchShift := shift != 0
	plan.cliArgs = []string{
		"--task", "svc", "--family", "vevo2", "--task-route", "style_preserved_svc", "--model", binding.AbsolutePath, "--backend", backend,
		"--source-audio", input.SourcePath, "--target-voice", input.TargetPath, "--seed", "42", "--num-inference-steps", "32",
		"--request-option", "use_pitch_shift=" + strconv.FormatBool(usePitchShift),
		"--request-option", "source_shift_steps=" + strconv.FormatInt(int64(shift), 10),
		"--request-option", "audio_chunk_duration_sec=20",
		"--request-option", "cross_fade_duration_sec=0.25",
		"--out", outPath, "--out-format", "float32",
	}
	return plan, nil
}

// --- 7. SeedVCAudioCppDriver (audio.voice.convert) ---

func seedVCRequiredFiles() []string {
	meta := loadAudioCppDescriptorTable().specializedByID["seed_vc"]
	return append([]string(nil), meta.RequiredFiles...)
}

func seedVCDeclaredFiles() []string {
	return seedVCRequiredFiles()
}

func seedVCRequiredFilesPresentInNames(files []string) bool {
	present := make(map[string]bool, len(files))
	for _, f := range files {
		present[strings.TrimPrefix(filepath.ToSlash(strings.TrimSpace(f)), "/")] = true
	}
	for _, req := range seedVCRequiredFiles() {
		if !present[req] {
			return false
		}
	}
	return true
}

type SeedVCAudioCppDriver struct{}

var (
	_ VoiceConvertInvocationDriver    = SeedVCAudioCppDriver{}
	_ HostPlatformRecipeDriver        = SeedVCAudioCppDriver{}
	_ RecipeCatalogDriver             = SeedVCAudioCppDriver{}
	_ CapabilityProfileProjector      = SeedVCAudioCppDriver{}
	_ ModelAssetStructuredProbeDriver = SeedVCAudioCppDriver{}
)

func (SeedVCAudioCppDriver) DeclaredRecipes(capabilityContract string, identity Identity) []RecipeDescriptor {
	return audioCppDeclaredRecipes(capabilityContract, identity)
}

func (SeedVCAudioCppDriver) ProjectCapabilityProfile(ctx ProfileContext) (*CapabilityProfileSpec, VerificationState, runtimev1.LocalCapabilityReason) {
	if contract := strings.TrimSpace(ctx.CapabilityContract); contract != "" && contract != VoiceConvertCapabilityContract {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_IMPLEMENTATION_UNSUPPORTED
	}
	if rid := strings.TrimSpace(ctx.RecipeID); rid != "" && rid != SeedVCRecipeID {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	if platform := strings.ToLower(strings.TrimSpace(ctx.PlatformTuple)); platform != "" && strings.HasPrefix(platform, "darwin/") {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	if !musicStructIsEmpty(ctx.PortableConfig) {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	if len(ctx.ConfiguredFeatures) != 0 {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
	}
	one := uint32(1)
	maxWAV := uint64(audioCppMaxTranscriptionWAVSize)
	maxSourceSec := uint32(600)
	maxTargetSec := uint32(25)
	minShift := int32(-12)
	maxShift := int32(12)
	spec := &CapabilityProfileSpec{
		WireDialect: AudioCppWireDialect,
		InputRoles: []MediaRoleCapabilitySpec{
			{
				Role:              MediaInputRoleSource,
				MediaKind:         MediaKindAudio,
				MinItems:          1,
				MaxItems:          &one,
				MaxItemBytes:      &maxWAV,
				AcceptedMIMETypes: []string{"audio/wav"},
				CarrierMode:       MediaCarrierModeArtifactOnly,
			},
			{
				Role:              MediaInputRoleReference,
				MediaKind:         MediaKindAudio,
				MinItems:          1,
				MaxItems:          &one,
				MaxItemBytes:      &maxWAV,
				AcceptedMIMETypes: []string{"audio/wav"},
				CarrierMode:       MediaCarrierModeArtifactOnly,
			},
		},
		Speech: &SpeechCapabilityProfileSpec{
			SupportedAudioFormats:       []string{"wav"},
			SupportsLocalOnly:           true,
			MaxReferenceBytes:           &maxWAV,
			MaxReferenceDurationSeconds: &maxTargetSec,
			MinSemitoneShift:            &minShift,
			MaxSemitoneShift:            &maxShift,
			MaxSourceDurationSeconds:    &maxSourceSec,
			SupportsSemitoneShift:       true,
			SupportsRange:               true,
		},
	}
	normalized, err := NormalizeCapabilityProfileSpec(spec)
	if err != nil {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	state := VerificationStateUnverified
	if profileBindingsHaveVerifiedSlots(ctx.Bindings, SeedVCRequirementID) {
		state = VerificationStateVerified
	}
	return normalized, state, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (SeedVCAudioCppDriver) EffectiveRequestDefaults(string, *structpb.Struct) map[string]string {
	return nil
}

func (SeedVCAudioCppDriver) ImplementationSupportedFeatures(recipe string) ([]string, runtimev1.LocalCapabilityReason) {
	if recipe != SeedVCRecipeID {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (d SeedVCAudioCppDriver) ProjectRecipe(recipe string, opts *structpb.Struct, features []string) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	return d.Interpret(InterpretInput{RecipeID: recipe, PortableConfig: opts, SupportedFeatures: features})
}

func (d SeedVCAudioCppDriver) ProjectRecipeForHost(recipe string, opts *structpb.Struct, features []string, platform string) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	if strings.HasPrefix(strings.ToLower(strings.TrimSpace(platform)), "darwin/") {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	return d.ProjectRecipe(recipe, opts, features)
}

func (SeedVCAudioCppDriver) Interpret(input InterpretInput) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	if input.RecipeID != SeedVCRecipeID || !musicStructIsEmpty(input.PortableConfig) {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	if len(input.SupportedFeatures) != 0 {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
	}
	constraints, _ := structpb.NewStruct(map[string]any{"asset_kind": "music", "model_family": "seed-vc", "artifact_role": "music_model", "format": "safetensors-bundle"})
	return []*LocalCapabilityRequirement{{
		RequirementId:            SeedVCRequirementID,
		Role:                     LocalCapabilityRequirementRoleMain,
		Presence:                 runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED,
		ResourceKind:             "music",
		Policy:                   LocalCapabilityRequirementPolicySubstitutable,
		CompatibilityConstraints: constraints,
		DisplayLabel:             "Seed-VC v1_svc complete native assets",
	}}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (SeedVCAudioCppDriver) ProbeModelAsset(input ModelAssetFormatProbeInput, source io.ReaderAt, size int64) ([]byte, error) {
	if input.RecipeID != SeedVCRecipeID || input.RequirementID != SeedVCRequirementID || size <= 0 {
		return nil, fmt.Errorf("Seed-VC probe has invalid immutable file facts")
	}
	return probeAudioCppAssetFile(input, source, size)
}

func (d SeedVCAudioCppDriver) ProjectModelAssetBinding(input ModelAssetBindingInput) (ModelAssetBindingProjection, runtimev1.LocalCapabilityReason) {
	invalid := runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	if input.RecipeID != SeedVCRecipeID || input.Binding == nil || strings.TrimSpace(input.Binding.GetVerifiedContentId()) == "" || input.Entry.RelativePath != "astral/bsq2048.safetensors" {
		return ModelAssetBindingProjection{}, invalid
	}
	names := make([]string, 0, len(input.Files))
	for _, file := range input.Files {
		if file.SizeBytes <= 0 {
			return ModelAssetBindingProjection{}, invalid
		}
		names = append(names, file.RelativePath)
		if strings.HasSuffix(file.RelativePath, ".safetensors") {
			if _, ok := safetensorsTensorFacts(file.FormatProbe); !ok {
				return ModelAssetBindingProjection{}, invalid
			}
		}
		if strings.HasSuffix(file.RelativePath, ".json") && !json.Valid(file.FormatProbe) {
			return ModelAssetBindingProjection{}, invalid
		}
	}
	if !seedVCRequiredFilesPresentInNames(names) {
		return ModelAssetBindingProjection{}, invalid
	}
	weights, ok := modelAssetFileFact(input, "v1/svc.safetensors")
	if !ok {
		return ModelAssetBindingProjection{}, invalid
	}
	tensors, ok := safetensorsTensorFacts(weights.FormatProbe)
	if !ok {
		return ModelAssetBindingProjection{}, invalid
	}
	for name, shape := range map[string][]int64{"length_regulator.f0_embedding.weight": {256, 768}, "cfm.estimator.cond_embedder.weight": {1024, 768}} {
		tensor, ok := tensors[name]
		if !ok || tensor.DType != "F32" || !int64SlicesEqual(tensor.Shape, shape) {
			return ModelAssetBindingProjection{}, invalid
		}
	}
	cfg, ok := modelAssetFileFact(input, "v1/svc.json")
	if !ok {
		return ModelAssetBindingProjection{}, invalid
	}
	var config struct {
		Preprocess struct {
			SR    int `json:"sr"`
			Spect struct {
				Hop  int `json:"hop_length"`
				Mels int `json:"n_mels"`
			} `json:"spect_params"`
		} `json:"preprocess_params"`
		Model struct {
			DiT struct {
				Hidden int  `json:"hidden_dim"`
				Depth  int  `json:"depth"`
				F0     bool `json:"f0_condition"`
			} `json:"DiT"`
			LR struct {
				F0       bool `json:"f0_condition"`
				Channels int  `json:"channels"`
			} `json:"length_regulator"`
		} `json:"model_params"`
	}
	if json.Unmarshal(cfg.FormatProbe, &config) != nil || config.Preprocess.SR != 44100 || config.Preprocess.Spect.Hop != 512 || config.Preprocess.Spect.Mels != 128 || config.Model.DiT.Hidden != 768 || config.Model.DiT.Depth != 17 || !config.Model.DiT.F0 || !config.Model.LR.F0 || config.Model.LR.Channels != 768 {
		return ModelAssetBindingProjection{}, invalid
	}
	return validatedModelAssetBindingProjection(input, ModelAssetDescriptor{
		Kind: runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_MUSIC, Family: "seed-vc", Engine: "audio-cpp",
		ArtifactRoles: []string{"music_model"}, FormatProbe: input.Entry.FormatProbe,
	}, 0, d.ValidateBinding)
}

func (SeedVCAudioCppDriver) ValidateBinding(req *LocalCapabilityRequirement, b *ModelAssetExactBinding, a ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	if req.GetRequirementId() != SeedVCRequirementID || b.GetRequirementId() != SeedVCRequirementID || b.GetModelAssetId() == "" || b.GetModelAssetId() != a.ModelAssetID || strings.TrimSpace(b.GetVerifiedContentId()) == "" || b.GetVerifiedContentId() != a.VerifiedContentID || strings.TrimSpace(b.GetEntrySha256()) == "" || b.GetEntrySha256() != a.EntrySHA256 || a.Kind != runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_MUSIC || a.Family != "seed-vc" || a.Engine != "audio-cpp" || !contains(a.ArtifactRoles, "music_model") {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	if _, ok := safetensorsTensorFacts(a.FormatProbe); !ok {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (d SeedVCAudioCppDriver) ValidateCombination(r []*LocalCapabilityRequirement, b []*ModelAssetExactBinding, a []ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	if len(r) != 1 || len(b) != 1 || len(a) != 1 {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
	}
	return d.ValidateBinding(r[0], b[0], a[0])
}

func (SeedVCAudioCppDriver) PlanVoiceConvertInvocation(input VoiceConvertInvocationInput) (*MusicInvocationPlan, error) {
	bad := func(message string) (*MusicInvocationPlan, error) {
		return nil, invocationError(InvocationFailureInvalidBinding, fmt.Errorf("Seed-VC %s", message))
	}
	if input.RecipeID != SeedVCRecipeID || !musicStructIsEmpty(input.PortableConfig) {
		return nil, invocationError(InvocationFailureInvalidConfig, fmt.Errorf("Seed-VC recipe or configuration is invalid"))
	}
	if len(input.ExactBindings) != 1 {
		return bad("requires one complete exact bundle")
	}
	binding := cloneInvocationExactBindings(input.ExactBindings)[0]
	if binding.RequirementID != SeedVCRequirementID || strings.TrimSpace(binding.VerifiedContentID) == "" || strings.TrimSpace(binding.EntrySHA256) == "" || !seedVCRequiredFilesPresentInNames(binding.DeclaredFiles) || !filepath.IsAbs(binding.BundleDir) || filepath.Clean(binding.AbsolutePath) != filepath.Join(filepath.Clean(binding.BundleDir), "astral", "bsq2048.safetensors") {
		return bad("captured complete resource identity is invalid")
	}
	backend, request, sourceInfo, targetInfo, err := validateAudioCppVoiceConvertRequest(input, "seed_vc", 25)
	if err != nil {
		return nil, err
	}
	pkg := input.Package
	outPath := filepath.Join(input.StagingDir, "vocal.wav")
	hasher := sha256.New()
	for _, value := range append(invocationExactBindingIdentity(binding), pkg.AudioCppVersion, pkg.AudioCppSelectedSourceRecordID, pkg.CUDA13SelectedSourceRecordID, SeedVCDriverDialect) {
		_, _ = hasher.Write([]byte(value))
		_, _ = hasher.Write([]byte{0})
	}
	plan := &MusicInvocationPlan{
		processKey: hex.EncodeToString(hasher.Sum(nil)), loadoutID: input.LoadoutID, recipeID: SeedVCRecipeID,
		driverIdentity: Identity{ImplementationID: SeedVCImplementationID, DriverID: SeedVCDriverID, DriverDialect: SeedVCDriverDialect},
		modelBinding:   binding, modelRoot: filepath.Clean(binding.BundleDir),
		audioCppPackageID: pkg.AudioCppPackageID, audioCppSelectedSourceRecordID: pkg.AudioCppSelectedSourceRecordID,
		audioCppRoot: pkg.AudioCppRoot, audioCppExecutablePath: pkg.AudioCppExecutablePath,
		cuda13DependencyID: pkg.CUDA13DependencyID, cuda13SelectedSourceRecordID: pkg.CUDA13SelectedSourceRecordID, cuda13Root: pkg.CUDA13Root,
		stagingWAVPath: outPath, expectedSampleRate: 44100, expectedChannels: 1, expectedBitsPerSample: 32,
	}
	plan.voiceConvert = &voiceConvertPlan{sourcePath: input.SourcePath, targetPath: input.TargetPath, outPath: outPath, request: request, sourceInfo: sourceInfo, targetInfo: targetInfo}
	plan.cliArgs = []string{
		"--task", "svc", "--family", "seed_vc", "--task-route", "v1_svc", "--model", plan.modelRoot, "--backend", backend,
		"--audio", input.SourcePath, "--voice-ref", input.TargetPath, "--seed", "42", "--num-inference-steps", "30",
		"--request-option", "f0_condition=true", "--request-option", "auto_f0_adjust=false", "--request-option", "length_adjust=1",
		"--request-option", "semitone_shift=" + strconv.FormatInt(int64(request.GetSemitoneShift()), 10),
		"--out", outPath, "--out-format", "float32",
	}
	return plan, nil
}
