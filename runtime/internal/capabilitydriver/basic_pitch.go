package capabilitydriver

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"path/filepath"
	"runtime"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/structpb"
)

const (
	BasicPitchONNXRuntimeConsumerID       = "onnxruntime.cpu"
	BasicPitchONNXRuntimeDependencyFamily = "native-engine-package.onnxruntime"
	BasicPitchONNXRuntimeDependencyID     = "onnxruntime.package"
	BasicPitchONNXRuntimeVersion          = "1.31.0"
	BasicPitchONNXRuntimeSelectedVersion  = "release-1.31.0@ort-api-31"
	BasicPitchONNXRuntimeAPIVersion       = 31
	BasicPitchImplementationID            = "local.music.transcribe.basic-pitch.onnx-cpu"
	BasicPitchDriverID                    = "nimi.runtime.driver.onnxruntime.basic-pitch"
	BasicPitchDriverDialect               = "onnxruntime/basic-pitch/music-transcribe/v1"
	BasicPitchRecipeID                    = "basic-pitch.onnx-cpu.v1"
	BasicPitchRequirementID               = "music.model"
)

// @nimi-authority: rule.nimi.runtime.ai-provider.basic-pitch-onnx-note-events
type BasicPitchDriver struct{}

var _ MusicTranscriptionInvocationDriver = BasicPitchDriver{}
var _ ONNXRuntimeMusicTranscriptionDriver = BasicPitchDriver{}
var _ CapabilityProfileProjector = BasicPitchDriver{}
var _ RecipeCatalogDriver = BasicPitchDriver{}
var _ ModelAssetStructuredProbeDriver = BasicPitchDriver{}

func (BasicPitchDriver) DeclaredRecipes(capabilityContract string, identity Identity) []RecipeDescriptor {
	if capabilityContract != MusicTranscribeCapabilityContract {
		return nil
	}
	return []RecipeDescriptor{{
		RecipeID:           BasicPitchRecipeID,
		RecipeRevision:     "1",
		CapabilityContract: capabilityContract,
		Title:              "Basic Pitch note estimates",
		Identity:           identity,
		SlotDisplayLabels: map[string]string{
			BasicPitchRequirementID: "Basic Pitch ONNX model",
		},
	}}
}

func (BasicPitchDriver) ProjectCapabilityProfile(ctx ProfileContext) (*CapabilityProfileSpec, VerificationState, runtimev1.LocalCapabilityReason) {
	if contract := strings.TrimSpace(ctx.CapabilityContract); contract != "" && contract != MusicTranscribeCapabilityContract {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_IMPLEMENTATION_UNSUPPORTED
	}
	if recipeID := strings.TrimSpace(ctx.RecipeID); recipeID != "" && recipeID != BasicPitchRecipeID {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	if !musicStructIsEmpty(ctx.PortableConfig) {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	if len(ctx.ConfiguredFeatures) != 0 {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
	}
	maxOne := uint32(1)
	maxBytes := uint64(512 << 20)
	maxDur := uint32(600)
	normalized, err := NormalizeCapabilityProfileSpec(&CapabilityProfileSpec{
		WireDialect: "basic_pitch.onnx",
		InputRoles: []MediaRoleCapabilitySpec{{
			Role:              MediaInputRoleSource,
			MediaKind:         MediaKindAudio,
			MinItems:          1,
			MaxItems:          &maxOne,
			MaxItemBytes:      &maxBytes,
			AcceptedMIMETypes: []string{"audio/wav", "audio/mpeg", "audio/flac", "audio/ogg"},
			CarrierMode:       MediaCarrierModeArtifactOnly,
		}},
		Music: &MusicCapabilityProfileSpec{
			MaxDurationSeconds: &maxDur,
			TranscriptionParts: []runtimev1.MusicTranscriptionPart{
				runtimev1.MusicTranscriptionPart_MUSIC_TRANSCRIPTION_PART_NOTE_EVENTS,
			},
			TranscriptionOutputFormats: []runtimev1.MusicTranscriptionFormat{
				runtimev1.MusicTranscriptionFormat_MUSIC_TRANSCRIPTION_FORMAT_MIDI,
				runtimev1.MusicTranscriptionFormat_MUSIC_TRANSCRIPTION_FORMAT_TIMELINE,
			},
			SupportsRange:          true,
			SupportedOutputFormats: []string{"midi", "timeline"},
		},
	})
	if err != nil {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	state := VerificationStateUnverified
	if profileBindingsHaveVerifiedSlots(ctx.Bindings, BasicPitchRequirementID) {
		state = VerificationStateVerified
	}
	return normalized, state, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (BasicPitchDriver) MusicONNXRuntimeConsumerID() string { return BasicPitchONNXRuntimeConsumerID }

func (BasicPitchDriver) ImplementationSupportedFeatures(recipe string) ([]string, runtimev1.LocalCapabilityReason) {
	if recipe != BasicPitchRecipeID {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}
func (d BasicPitchDriver) ProjectRecipe(recipe string, options *structpb.Struct, features []string) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	return d.Interpret(InterpretInput{RecipeID: recipe, PortableConfig: options, SupportedFeatures: features})
}

func (d BasicPitchDriver) ProjectRecipeForHost(recipe string, options *structpb.Struct, features []string, platformTuple string) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	if platformTuple != "windows/amd64" && platformTuple != "darwin/arm64" {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	return d.ProjectRecipe(recipe, options, features)
}
func (BasicPitchDriver) Interpret(input InterpretInput) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	if input.RecipeID != BasicPitchRecipeID || !musicStructIsEmpty(input.PortableConfig) {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	if len(input.SupportedFeatures) != 0 {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
	}
	constraints, _ := structpb.NewStruct(map[string]any{"asset_kind": "music", "model_family": "basic-pitch", "artifact_role": "music_model", "format": "onnx"})
	return []*LocalCapabilityRequirement{{RequirementId: BasicPitchRequirementID, Role: LocalCapabilityRequirementRoleMain, Presence: runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED, ResourceKind: "music", Policy: LocalCapabilityRequirementPolicySubstitutable, CompatibilityConstraints: constraints, DisplayLabel: "Basic Pitch ONNX model"}}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func basicPitchUniqueONNXFileFact(input ModelAssetBindingInput) (ModelAssetFileFact, bool) {
	files := input.Files
	if len(files) == 0 && strings.TrimSpace(input.Entry.RelativePath) != "" {
		files = []ModelAssetFileFact{input.Entry}
	}
	var match ModelAssetFileFact
	found := false
	for _, file := range files {
		if strings.ToLower(filepath.Ext(file.RelativePath)) != ".onnx" {
			continue
		}
		if found || file.SizeBytes <= 0 {
			return ModelAssetFileFact{}, false
		}
		match, found = file, true
	}
	return match, found
}

func basicPitchResolveONNXModelPath(binding InvocationExactBinding) (string, error) {
	if !filepath.IsAbs(binding.BundleDir) || filepath.Clean(binding.BundleDir) != binding.BundleDir {
		return "", fmt.Errorf("model bundle directory is invalid")
	}
	var match string
	if len(binding.DeclaredFiles) > 0 {
		for _, relative := range binding.DeclaredFiles {
			if strings.ToLower(filepath.Ext(relative)) != ".onnx" {
				continue
			}
			if match != "" {
				return "", fmt.Errorf("model bundle contains multiple ONNX files")
			}
			cleanRel := filepath.Clean(filepath.FromSlash(relative))
			if filepath.IsAbs(cleanRel) || cleanRel == "." || cleanRel == ".." || strings.HasPrefix(cleanRel, ".."+string(filepath.Separator)) {
				return "", fmt.Errorf("model ONNX relative path is unsafe")
			}
			match = filepath.Join(binding.BundleDir, cleanRel)
		}
	} else if filepath.IsAbs(binding.AbsolutePath) && strings.ToLower(filepath.Ext(binding.AbsolutePath)) == ".onnx" {
		match = filepath.Clean(binding.AbsolutePath)
	}
	if match == "" {
		return "", fmt.Errorf("model bundle does not contain a unique ONNX file")
	}
	rel, err := filepath.Rel(binding.BundleDir, match)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", fmt.Errorf("resolved ONNX path escapes bundle root")
	}
	return match, nil
}

func (BasicPitchDriver) ProjectModelAssetBinding(input ModelAssetBindingInput) (ModelAssetBindingProjection, runtimev1.LocalCapabilityReason) {
	invalid := runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	if input.RecipeID != BasicPitchRecipeID || input.Binding == nil {
		return ModelAssetBindingProjection{}, invalid
	}
	onnxFile, ok := basicPitchUniqueONNXFileFact(input)
	if !ok {
		return ModelAssetBindingProjection{}, invalid
	}
	var model onnxModel
	if err := json.Unmarshal(onnxFile.FormatProbe, &model); err != nil || !basicPitchModelInterface(model) {
		return ModelAssetBindingProjection{}, invalid
	}
	descriptor := ModelAssetDescriptor{Kind: runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_MUSIC, Family: "basic-pitch", Engine: "onnxruntime", ArtifactRoles: []string{"music_model"}, FormatProbe: append([]byte(nil), onnxFile.FormatProbe...)}
	return validatedModelAssetBindingProjection(input, descriptor, 0, (BasicPitchDriver{}).ValidateBinding)
}
func (BasicPitchDriver) ValidateBinding(requirement *LocalCapabilityRequirement, binding *ModelAssetExactBinding, asset ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	if requirement == nil || binding == nil || requirement.GetRequirementId() != BasicPitchRequirementID || binding.GetRequirementId() != BasicPitchRequirementID ||
		binding.GetModelAssetId() == "" || binding.GetModelAssetId() != asset.ModelAssetID ||
		binding.GetVerifiedContentId() == "" || binding.GetVerifiedContentId() != asset.VerifiedContentID ||
		binding.GetEntrySha256() == "" || binding.GetEntrySha256() != asset.EntrySHA256 ||
		asset.Kind != runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_MUSIC || asset.Family != "basic-pitch" || asset.Engine != "onnxruntime" {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	var model onnxModel
	if err := json.Unmarshal(asset.FormatProbe, &model); err != nil || !basicPitchModelInterface(model) {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}
func (d BasicPitchDriver) ValidateCombination(requirements []*LocalCapabilityRequirement, bindings []*ModelAssetExactBinding, assets []ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	if len(requirements) != 1 || len(bindings) != 1 || len(assets) != 1 {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
	}
	return d.ValidateBinding(requirements[0], bindings[0], assets[0])
}
func (BasicPitchDriver) EffectiveRequestDefaults(string, *structpb.Struct) map[string]string {
	return nil
}
func (BasicPitchDriver) ModelAssetFormatProbeBytes(input ModelAssetFormatProbeInput) int64 {
	if strings.ToLower(filepath.Ext(input.RelativePath)) == ".onnx" {
		return MaxAssetFormatProbeBytes
	}
	// Non-ONNX companion files (such as LICENSE/NOTICE) need no tensor metadata.
	return 4
}
func (BasicPitchDriver) ProbeModelAsset(input ModelAssetFormatProbeInput, source io.ReaderAt, size int64) ([]byte, error) {
	if strings.ToLower(filepath.Ext(input.RelativePath)) != ".onnx" {
		return nil, nil
	}
	return probeONNXModel(source, size)
}

func basicPitchModelInterface(model onnxModel) bool {
	if model.IRVersion != 8 || len(model.Inputs) != 1 || len(model.Outputs) != 3 {
		return false
	}
	input := model.Inputs[0]
	if input.Name != "serving_default_input_2:0" || input.Type != 1 || len(input.Shape) != 3 || input.Shape[0] != -1 || input.Shape[1] != 43844 || input.Shape[2] != 1 {
		return false
	}
	expected := map[string]int64{"StatefulPartitionedCall:0": 264, "StatefulPartitionedCall:1": 88, "StatefulPartitionedCall:2": 88}
	for _, output := range model.Outputs {
		width, ok := expected[output.Name]
		if !ok || output.Type != 1 || len(output.Shape) != 3 || output.Shape[0] != -1 || output.Shape[1] != 172 || output.Shape[2] != width {
			return false
		}
		delete(expected, output.Name)
	}
	return len(expected) == 0
}

func (BasicPitchDriver) PlanMusicTranscriptionInvocation(input MusicTranscriptionInvocationInput) (*MusicInvocationPlan, error) {
	bad := func(kind InvocationFailureKind, message string) (*MusicInvocationPlan, error) {
		return nil, invocationError(kind, fmt.Errorf("Basic Pitch %s", message))
	}
	if input.RecipeID != BasicPitchRecipeID || !musicStructIsEmpty(input.PortableConfig) {
		return bad(InvocationFailureInvalidConfig, "recipe or options are invalid")
	}
	if len(input.ExactBindings) != 1 || input.ExactBindings[0].RequirementID != BasicPitchRequirementID ||
		strings.TrimSpace(input.ExactBindings[0].VerifiedContentID) == "" || strings.TrimSpace(input.ExactBindings[0].EntrySHA256) == "" {
		return bad(InvocationFailureInvalidBinding, "requires a verified ONNX model binding")
	}
	binding := cloneInvocationExactBindings(input.ExactBindings)[0]
	modelPath, err := basicPitchResolveONNXModelPath(binding)
	if err != nil {
		return bad(InvocationFailureInvalidBinding, err.Error())
	}
	r := input.Request
	if r == nil || len(r.GetRequestedParts()) != 1 || r.GetRequestedParts()[0] != runtimev1.MusicTranscriptionPart_MUSIC_TRANSCRIPTION_PART_NOTE_EVENTS || len(r.GetRequestedFormats()) < 1 || len(r.GetRequestedFormats()) > 2 {
		return bad(InvocationFailureUnsupported, "only note-events MIDI and timeline are supported")
	}
	seen := map[runtimev1.MusicTranscriptionFormat]bool{}
	for _, format := range r.GetRequestedFormats() {
		if seen[format] || (format != runtimev1.MusicTranscriptionFormat_MUSIC_TRANSCRIPTION_FORMAT_MIDI && format != runtimev1.MusicTranscriptionFormat_MUSIC_TRANSCRIPTION_FORMAT_TIMELINE) {
			return bad(InvocationFailureUnsupported, "requested format is unsupported or duplicated")
		}
		seen[format] = true
	}
	info := input.SourceInfo
	if info == nil || info.GetSampleRateHz() < 8000 || info.GetSampleRateHz() > 96000 || info.GetChannels() < 1 || info.GetChannels() > 2 || info.GetFrameCount() == 0 || info.GetFrameCount() > uint64(info.GetSampleRateHz())*600 || !filepath.IsAbs(input.StagingDir) || input.SourcePath != filepath.Join(input.StagingDir, "source.wav") {
		return bad(InvocationFailureInvalidRequest, "canonical source facts or staging are invalid")
	}
	request := proto.Clone(r).(*runtimev1.MusicTranscribeScenarioSpec)
	sourceItem := MusicTranscribeSourceInput(request)
	if sourceItem == nil || sourceItem.GetRef().GetArtifactId() == "" {
		return bad(InvocationFailureInvalidRequest, "source identity is missing")
	}
	if sourceItem.Attributes == nil {
		sourceItem.Attributes = &runtimev1.MediaInputAttributes{}
	}
	if sourceItem.Attributes.AudioRange == nil {
		sourceItem.Attributes.AudioRange = &runtimev1.AudioFrameRange{EndFrame: info.GetFrameCount()}
	}
	span := sourceItem.Attributes.AudioRange
	if span.GetEndFrame() <= span.GetStartFrame() || span.GetEndFrame() > info.GetFrameCount() {
		return bad(InvocationFailureInvalidRequest, "source range is invalid")
	}
	var ortSource *InvocationExactDependencySource
	for index := range input.DependencySources {
		source := &input.DependencySources[index]
		if source.DependencyFamily == BasicPitchONNXRuntimeDependencyFamily && source.DependencyID == BasicPitchONNXRuntimeDependencyID && source.ConsumerScope == BasicPitchONNXRuntimeConsumerID {
			if ortSource != nil {
				return bad(InvocationFailureInvalidConfig, "ONNX Runtime package capture is ambiguous")
			}
			ortSource = source
		}
	}
	if ortSource == nil || !filepath.IsAbs(ortSource.CanonicalRoot) || filepath.Clean(ortSource.CanonicalRoot) != ortSource.CanonicalRoot ||
		strings.TrimSpace(ortSource.SelectedSourceRecordID) == "" || strings.TrimSpace(ortSource.Version) != BasicPitchONNXRuntimeSelectedVersion ||
		len(strings.TrimSpace(ortSource.Hashes["archive_sha256"])) != 64 || len(strings.TrimSpace(ortSource.Hashes["library_sha256"])) != 64 {
		return bad(InvocationFailureInvalidConfig, "requires the captured supervised ONNX Runtime 1.31.0 CPU package")
	}
	mediaCodec, _, err := CaptureMediaCodecInvocationPlan(input.DependencySources)
	if err != nil {
		return bad(InvocationFailureInvalidConfig, err.Error())
	}
	libraryPath, err := basicPitchORTLibraryPath(ortSource.CanonicalRoot, runtime.GOOS+"/"+runtime.GOARCH)
	if err != nil {
		return bad(InvocationFailureUnsupported, err.Error())
	}
	ortPlan := &ONNXRuntimeInvocationPlan{
		PackageVersion:         BasicPitchONNXRuntimeVersion,
		APIVersion:             BasicPitchONNXRuntimeAPIVersion,
		ConsumerID:             BasicPitchONNXRuntimeConsumerID,
		SelectedSourceRecordID: strings.TrimSpace(ortSource.SelectedSourceRecordID),
		PackageRoot:            ortSource.CanonicalRoot,
		LibraryPath:            libraryPath,
		ArchiveSHA256:          strings.ToLower(strings.TrimSpace(ortSource.Hashes["archive_sha256"])),
		LibrarySHA256:          strings.ToLower(strings.TrimSpace(ortSource.Hashes["library_sha256"])),
		ModelPath:              modelPath,
		MediaCodec:             mediaCodec,
	}
	hasher := sha256.New()
	for _, value := range append(
		invocationExactBindingIdentity(binding),
		ortPlan.SelectedSourceRecordID,
		ortSource.Version,
		ortPlan.ArchiveSHA256,
		ortPlan.LibrarySHA256,
		mediaCodec.SelectedSourceRecordID,
		mediaCodec.Version,
		mediaCodec.FFmpegSHA256,
		mediaCodec.FFprobeSHA256,
		BasicPitchDriverDialect,
	) {
		_, _ = hasher.Write([]byte(value))
		_, _ = hasher.Write([]byte{0})
	}
	plan := &MusicInvocationPlan{
		processKey:     hex.EncodeToString(hasher.Sum(nil)),
		loadoutID:      input.LoadoutID,
		recipeID:       BasicPitchRecipeID,
		driverIdentity: Identity{ImplementationID: BasicPitchImplementationID, DriverID: BasicPitchDriverID, DriverDialect: BasicPitchDriverDialect},
		modelBinding:   binding,
		modelRoot:      binding.BundleDir,
		musicORT:       ortPlan,
	}
	capturedInfo := proto.Clone(info).(*runtimev1.LocalAppAudioInfo)
	plan.transcription = &musicTranscriptionPlan{
		sourcePath: input.SourcePath,
		request:    request,
		sourceInfo: capturedInfo,
		normalize: func(_ []byte, events []byte) (*MusicTranscriptionOutput, error) {
			return normalizeBasicPitchNotes(request, capturedInfo, events)
		},
	}
	return plan, nil
}

func basicPitchORTLibraryPath(packageRoot, platformTuple string) (string, error) {
	switch platformTuple {
	case "windows/amd64":
		return filepath.Join(packageRoot, "onnxruntime.dll"), nil
	case "darwin/arm64":
		return filepath.Join(packageRoot, "libonnxruntime.1.31.0.dylib"), nil
	default:
		return "", fmt.Errorf("ONNX Runtime CPU execution is unsupported on %s", platformTuple)
	}
}
