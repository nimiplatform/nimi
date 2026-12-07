package capabilitydriver

import (
	"bytes"
	"fmt"
	"path/filepath"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/structpb"
)

// @nimi-authority: rule.nimi.runtime.ai-provider.demucs-local-separation
const (
	AudioSeparateContract    = "audio.separate"
	DemucsImplementationID   = "local.audio.separate.demucs"
	DemucsDriverID           = "nimi.runtime.driver.demucs"
	DemucsDriverDialect      = "demucs/audio-separate/v1"
	DemucsRecipeID           = "demucs-vocals-background"
	DemucsModelRequirementID = "separation.model"
	DemucsArtifactRole       = "audio_separation_model"
)

type AudioSeparateInvocationInput struct {
	RecipeID          string
	DependencySources []InvocationExactDependencySource
	PortableConfig    *structpb.Struct
	ExactBindings     []InvocationExactBinding
	Request           *runtimev1.AudioSeparateScenarioSpec
	AudioBytes        []byte
	MIMEType          string
	// Owned canonical audio input for local separation. Mutually
	// exclusive with the inline AudioBytes carrier.
	Package    AudioCppRuntimePackageInput
	SourcePath string
	SourceInfo *runtimev1.LocalAppAudioInfo
	StagingDir string
}

type AudioSeparateInvocationPlan struct {
	modelFiles []InvocationExactBinding
	request    *runtimev1.AudioSeparateScenarioSpec
	audioBytes []byte
	mimeType   string

	native                bool
	nativeProcessKey      string
	nativeDriverIdentity  Identity
	nativeModelRoot       string
	nativeAudioCppPackage AudioCppRuntimePackageInput
	nativeCLIArgs         []string
	sourcePath            string
	sourceInfo            *runtimev1.LocalAppAudioInfo
	nativeOutDir          string
	includeInstrument     bool
	python                *PythonInvocationPlan
	spleeterGroup         int
}

func (p *AudioSeparateInvocationPlan) PythonExecution() *PythonInvocationPlan {
	if p == nil || p.python == nil {
		return nil
	}
	v := *p.python
	return &v
}
func (p *AudioSeparateInvocationPlan) SpleeterGroup() int {
	if p == nil {
		return 0
	}
	return p.spleeterGroup
}
func (p *AudioSeparateInvocationPlan) IsNative() bool { return p != nil && p.native }
func (p *AudioSeparateInvocationPlan) NativeProcessKey() string {
	if p == nil {
		return ""
	}
	return p.nativeProcessKey
}
func (p *AudioSeparateInvocationPlan) NativeDriverIdentity() Identity {
	if p == nil {
		return Identity{}
	}
	return p.nativeDriverIdentity
}
func (p *AudioSeparateInvocationPlan) NativeModelRoot() string {
	if p == nil {
		return ""
	}
	return p.nativeModelRoot
}
func (p *AudioSeparateInvocationPlan) NativeAudioCppPackage() AudioCppRuntimePackageInput {
	if p == nil {
		return AudioCppRuntimePackageInput{}
	}
	return p.nativeAudioCppPackage
}
func (p *AudioSeparateInvocationPlan) NativeCLIArgs() []string {
	if p == nil {
		return nil
	}
	return append([]string(nil), p.nativeCLIArgs...)
}
func (p *AudioSeparateInvocationPlan) SourcePath() string {
	if p == nil {
		return ""
	}
	return p.sourcePath
}
func (p *AudioSeparateInvocationPlan) SourceInfo() *runtimev1.LocalAppAudioInfo {
	if p == nil || p.sourceInfo == nil {
		return nil
	}
	return proto.Clone(p.sourceInfo).(*runtimev1.LocalAppAudioInfo)
}
func (p *AudioSeparateInvocationPlan) NativeOutDir() string {
	if p == nil {
		return ""
	}
	return p.nativeOutDir
}
func (p *AudioSeparateInvocationPlan) IncludeInstrumentParts() bool {
	return p != nil && p.includeInstrument
}
func (p *AudioSeparateInvocationPlan) NativeModelBinding() InvocationExactBinding {
	if p == nil || len(p.modelFiles) != 1 {
		return InvocationExactBinding{}
	}
	return p.modelFiles[0]
}

func (p *AudioSeparateInvocationPlan) DriverID() string {
	if p != nil && (p.native || p.python != nil) {
		return p.nativeDriverIdentity.DriverID
	}
	return DemucsDriverID
}
func (p *AudioSeparateInvocationPlan) ModelAssetID() string {
	if p == nil || len(p.modelFiles) != 1 {
		return ""
	}
	return p.modelFiles[0].ModelAssetID
}
func (p *AudioSeparateInvocationPlan) ModelFiles() []InvocationExactBinding {
	if p == nil {
		return nil
	}
	return cloneSpeechInvocationBindings(p.modelFiles)
}
func (p *AudioSeparateInvocationPlan) Request() *runtimev1.AudioSeparateScenarioSpec {
	if p == nil {
		return nil
	}
	cloned, _ := proto.Clone(p.request).(*runtimev1.AudioSeparateScenarioSpec)
	return cloned
}
func (p *AudioSeparateInvocationPlan) AudioBytes() []byte {
	if p == nil {
		return nil
	}
	return append([]byte(nil), p.audioBytes...)
}
func (p *AudioSeparateInvocationPlan) MIMEType() string {
	if p == nil {
		return ""
	}
	return p.mimeType
}

type AudioSeparateInvocationDriver interface {
	RecipeDriver
	PlanAudioSeparateInvocation(AudioSeparateInvocationInput) (*AudioSeparateInvocationPlan, error)
}

type DemucsDriver struct{}

var (
	_ AudioSeparateInvocationDriver = DemucsDriver{}
	_ CapabilityProfileProjector    = DemucsDriver{}
	_ RecipeCatalogDriver           = DemucsDriver{}
)

func (DemucsDriver) DeclaredRecipes(capabilityContract string, identity Identity) []RecipeDescriptor {
	if capabilityContract != AudioSeparateContract {
		return nil
	}
	return []RecipeDescriptor{{
		RecipeID:           DemucsRecipeID,
		RecipeRevision:     "1",
		CapabilityContract: capabilityContract,
		Title:              "Demucs separation (weight terms unconfirmed)",
		Identity:           identity,
		SlotDisplayLabels: map[string]string{
			DemucsModelRequirementID: "Demucs checkpoint (explicit research import)",
		},
	}}
}

func (DemucsDriver) ProjectCapabilityProfile(ctx ProfileContext) (*CapabilityProfileSpec, VerificationState, runtimev1.LocalCapabilityReason) {
	if contract := strings.TrimSpace(ctx.CapabilityContract); contract != "" && contract != AudioSeparateContract {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_IMPLEMENTATION_UNSUPPORTED
	}
	if recipeID := strings.TrimSpace(ctx.RecipeID); recipeID != "" && recipeID != DemucsRecipeID {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	if !emptySpeechPortableConfig(ctx.PortableConfig) {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	if len(ctx.ConfiguredFeatures) != 0 {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
	}
	maxOne := uint32(1)
	maxBytes := uint64(32 << 20)
	normalized, err := NormalizeCapabilityProfileSpec(&CapabilityProfileSpec{
		WireDialect: "demucs.separate",
		InputRoles: []MediaRoleCapabilitySpec{{
			Role:              MediaInputRoleSource,
			MediaKind:         MediaKindAudio,
			MinItems:          1,
			MaxItems:          &maxOne,
			MaxItemBytes:      &maxBytes,
			AcceptedMIMETypes: []string{"audio/wav", "audio/mpeg", "audio/flac", "audio/ogg"},
			CarrierMode:       MediaCarrierModeArtifactOnly,
		}},
	})
	if err != nil {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	state := VerificationStateUnverified
	if profileBindingsHaveVerifiedSlots(ctx.Bindings, DemucsModelRequirementID) {
		state = VerificationStateVerified
	}
	return normalized, state, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

// The Demucs format predicate consumes only the ZIP local-header magic.
// Exact binding and full payload verification remain separate requirements.
// @nimi-authority: rule.nimi.runtime.ai-provider.demucs-local-separation
func (DemucsDriver) ModelAssetFormatProbeBytes(ModelAssetFormatProbeInput) int64 { return 4 }

func (DemucsDriver) EffectiveRequestDefaults(string, *structpb.Struct) map[string]string { return nil }

func (DemucsDriver) ImplementationSupportedFeatures(recipeID string) ([]string, runtimev1.LocalCapabilityReason) {
	if recipeID != DemucsRecipeID {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (DemucsDriver) Interpret(input InterpretInput) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	if len(input.SupportedFeatures) != 0 {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
	}
	if !emptySpeechPortableConfig(input.PortableConfig) {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	constraints, _ := structpb.NewStruct(map[string]any{"engine": "speech", "format": "pytorch", "artifact_role": DemucsArtifactRole})
	return []*LocalCapabilityRequirement{{
		RequirementId:            DemucsModelRequirementID,
		Role:                     LocalCapabilityRequirementRoleMain,
		Presence:                 runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED,
		ResourceKind:             "music",
		Policy:                   LocalCapabilityRequirementPolicySubstitutable,
		CompatibilityConstraints: constraints,
		DisplayLabel:             "Source separation model",
	}}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (driver DemucsDriver) ProjectRecipe(recipeID string, options *structpb.Struct, features []string) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	if recipeID != DemucsRecipeID {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	return driver.Interpret(InterpretInput{PortableConfig: options, SupportedFeatures: features})
}

func (driver DemucsDriver) ProjectModelAssetBinding(input ModelAssetBindingInput) (ModelAssetBindingProjection, runtimev1.LocalCapabilityReason) {
	if input.Requirement.GetRequirementId() != DemucsModelRequirementID ||
		filepath.Ext(strings.ToLower(input.Entry.RelativePath)) != ".th" || !bytes.HasPrefix(input.Entry.FormatProbe, []byte{'P', 'K', 3, 4}) {
		return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	return validatedModelAssetBindingProjection(input, ModelAssetDescriptor{
		Kind: runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_MUSIC, Engine: "speech", ArtifactRoles: []string{DemucsArtifactRole}, FormatProbe: input.Entry.FormatProbe,
	}, 0, driver.ValidateBinding)
}

func (DemucsDriver) ValidateBinding(requirement *LocalCapabilityRequirement, binding *ModelAssetExactBinding, asset ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	return validateQwen3SpeechBinding(requirement, binding, asset, DemucsModelRequirementID, runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_MUSIC, DemucsArtifactRole)
}

func (driver DemucsDriver) ValidateCombination(requirements []*LocalCapabilityRequirement, bindings []*ModelAssetExactBinding, assets []ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	return validateQwen3SpeechCombination(requirements, bindings, assets, driver.ValidateBinding)
}

func (DemucsDriver) PlanAudioSeparateInvocation(input AudioSeparateInvocationInput) (*AudioSeparateInvocationPlan, error) {
	if !emptySpeechPortableConfig(input.PortableConfig) {
		return nil, invocationError(InvocationFailureInvalidConfig, fmt.Errorf("Demucs separation does not admit portable options"))
	}
	binding, err := exactQwen3SpeechBinding(input.ExactBindings, DemucsModelRequirementID)
	if err != nil {
		return nil, invocationError(InvocationFailureInvalidBinding, err)
	}
	if input.Request == nil || input.Request.GetIncludeInstrumentParts() {
		return nil, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("Demucs separation returns only vocals and background"))
	}
	if AudioSeparateSourceInput(input.Request) != nil && input.SourcePath != "" {
		info := input.SourceInfo
		if len(input.AudioBytes) != 0 || !filepath.IsAbs(input.SourcePath) || !filepath.IsAbs(input.StagingDir) || filepath.Dir(input.SourcePath) != filepath.Clean(input.StagingDir) || info.GetSampleRateHz() != 44100 || info.GetChannels() != 2 || info.GetFrameCount() == 0 || info.GetFrameCount() > 300*44100 {
			return nil, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("Demucs requires a captured 44100 Hz stereo source of at most 300 seconds"))
		}
		request, _ := proto.Clone(input.Request).(*runtimev1.AudioSeparateScenarioSpec)
		return &AudioSeparateInvocationPlan{modelFiles: []InvocationExactBinding{binding}, request: request,
			sourcePath: input.SourcePath, sourceInfo: proto.Clone(info).(*runtimev1.LocalAppAudioInfo), mimeType: "audio/wav"}, nil
	}
	if input.SourcePath != "" || input.SourceInfo != nil || len(input.AudioBytes) == 0 || len(input.AudioBytes) > 32<<20 {
		return nil, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("audio separation requires bounded source audio"))
	}
	request, _ := proto.Clone(input.Request).(*runtimev1.AudioSeparateScenarioSpec)
	return &AudioSeparateInvocationPlan{modelFiles: []InvocationExactBinding{binding}, request: request, audioBytes: append([]byte(nil), input.AudioBytes...), mimeType: strings.TrimSpace(input.MIMEType)}, nil
}
