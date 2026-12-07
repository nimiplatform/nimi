// @nimi-authority: rule.nimi.runtime.local-compute.audio-cpp-speech-slot-dialects
// @nimi-authority: rule.nimi.runtime.ai-provider.r109

package capabilitydriver

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf8"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/ggufmeta"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/structpb"
)

type AudioCppReferenceVoiceInput struct {
	ProviderVoiceRef string
	WAVPath          string
	WAVBytes         []byte
	MIMEType         string
	ReferenceText    string
}

type AudioCppTTSSynthesizeInvocationInput struct {
	LoadoutID      string
	RecipeID       string
	PortableConfig *structpb.Struct
	ExactBindings  []InvocationExactBinding
	Runtime        AudioCppSpeechRuntimeInput
	ReferenceVoice *AudioCppReferenceVoiceInput
	Request        *runtimev1.SpeechSynthesizeScenarioSpec
	StagingWAVPath string
}

type AudioCppTTSSynthesizeInvocationDriver interface {
	SpeechPresetVoiceDriver
	PlanAudioCppTTSSynthesis(AudioCppTTSSynthesizeInvocationInput) (*AudioCppTTSSynthesizePlan, error)
	SpeechStreamMode() SpeechStreamMode
}

type AudioCppTTSSynthesizePlan struct {
	processKey                     string
	loadoutID                      string
	driverID                       string
	family                         string
	modelAssetID                   string
	modelFiles                     []InvocationExactBinding
	request                        *runtimev1.SpeechSynthesizeScenarioSpec
	cliArgs                        []string
	audioCppPackageID              string
	audioCppSelectedSourceRecordID string
	audioCppRoot                   string
	audioCppExecutablePath         string
	cuda13DependencyID             string
	cuda13SelectedSourceRecordID   string
	cuda13Root                     string
	stagingWAVPath                 string
	referenceWAVPath               string
	referenceWAVBytes              []byte
	referenceText                  string
}

func (p *AudioCppTTSSynthesizePlan) DriverID() string {
	if p == nil {
		return ""
	}
	return p.driverID
}
func (p *AudioCppTTSSynthesizePlan) ProcessKey() string {
	if p == nil {
		return ""
	}
	return p.processKey
}
func (p *AudioCppTTSSynthesizePlan) LoadoutID() string {
	if p == nil {
		return ""
	}
	return p.loadoutID
}
func (p *AudioCppTTSSynthesizePlan) Family() string {
	if p == nil {
		return ""
	}
	return p.family
}
func (p *AudioCppTTSSynthesizePlan) ModelAssetID() string {
	if p == nil {
		return ""
	}
	return p.modelAssetID
}
func (p *AudioCppTTSSynthesizePlan) ModelFiles() []InvocationExactBinding {
	if p == nil {
		return nil
	}
	return cloneInvocationExactBindings(p.modelFiles)
}
func (p *AudioCppTTSSynthesizePlan) Request() *runtimev1.SpeechSynthesizeScenarioSpec {
	if p == nil {
		return nil
	}
	value, _ := proto.Clone(p.request).(*runtimev1.SpeechSynthesizeScenarioSpec)
	return value
}
func (p *AudioCppTTSSynthesizePlan) CLIArgs() []string {
	if p == nil {
		return nil
	}
	return append([]string(nil), p.cliArgs...)
}
func (p *AudioCppTTSSynthesizePlan) AudioCppPackageID() string {
	if p == nil {
		return ""
	}
	return p.audioCppPackageID
}
func (p *AudioCppTTSSynthesizePlan) AudioCppSelectedSourceRecordID() string {
	if p == nil {
		return ""
	}
	return p.audioCppSelectedSourceRecordID
}
func (p *AudioCppTTSSynthesizePlan) AudioCppRoot() string {
	if p == nil {
		return ""
	}
	return p.audioCppRoot
}
func (p *AudioCppTTSSynthesizePlan) AudioCppExecutablePath() string {
	if p == nil {
		return ""
	}
	return p.audioCppExecutablePath
}
func (p *AudioCppTTSSynthesizePlan) CUDA13DependencyID() string {
	if p == nil {
		return ""
	}
	return p.cuda13DependencyID
}
func (p *AudioCppTTSSynthesizePlan) CUDA13SelectedSourceRecordID() string {
	if p == nil {
		return ""
	}
	return p.cuda13SelectedSourceRecordID
}
func (p *AudioCppTTSSynthesizePlan) CUDA13Root() string {
	if p == nil {
		return ""
	}
	return p.cuda13Root
}
func (p *AudioCppTTSSynthesizePlan) StagingWAVPath() string {
	if p == nil {
		return ""
	}
	return p.stagingWAVPath
}
func (p *AudioCppTTSSynthesizePlan) ReferenceWAVPath() string {
	if p == nil {
		return ""
	}
	return p.referenceWAVPath
}
func (p *AudioCppTTSSynthesizePlan) ReferenceWAVBytes() []byte {
	if p == nil {
		return nil
	}
	return append([]byte(nil), p.referenceWAVBytes...)
}
func (p *AudioCppTTSSynthesizePlan) ReferenceWAVSizeBytes() int {
	if p == nil {
		return 0
	}
	return len(p.referenceWAVBytes)
}
func (p *AudioCppTTSSynthesizePlan) WriteReferenceWAVTo(writer io.Writer) (int, error) {
	if p == nil || writer == nil {
		return 0, fmt.Errorf("audio.cpp TTS reference writer is unavailable")
	}
	return writer.Write(p.referenceWAVBytes)
}
func (p *AudioCppTTSSynthesizePlan) ReferenceText() string {
	if p == nil {
		return ""
	}
	return p.referenceText
}
func (*AudioCppTTSSynthesizePlan) ExpectedWAVFormat() (int, int, int) {
	return 0, 0, audioCppSpeechExpectedBits
}

type AudioCppTTSDriver struct{ spec audioCppTTSSpec }
type AudioCppReferenceVoiceDriver struct{ spec audioCppTTSSpec }

var (
	_ AudioCppTTSSynthesizeInvocationDriver = AudioCppTTSDriver{}
	_ AudioCppSpeechRegisteredDriver        = AudioCppTTSDriver{}
	_ RecipeCatalogDriver                   = AudioCppTTSDriver{}
	_ CapabilityProfileProjector            = AudioCppTTSDriver{}
	_ ModelAssetStructuredProbeDriver       = AudioCppTTSDriver{}
	_ VoiceCreateInvocationDriver           = AudioCppReferenceVoiceDriver{}
	_ AudioCppSpeechRegisteredDriver        = AudioCppReferenceVoiceDriver{}
	_ RecipeCatalogDriver                   = AudioCppReferenceVoiceDriver{}
	_ CapabilityProfileProjector            = AudioCppReferenceVoiceDriver{}
	_ ModelAssetStructuredProbeDriver       = AudioCppReferenceVoiceDriver{}
)

func (d AudioCppTTSDriver) DeclaredRecipes(capabilityContract string, identity Identity) []RecipeDescriptor {
	return audioCppDeclaredRecipes(capabilityContract, identity)
}
func (d AudioCppReferenceVoiceDriver) DeclaredRecipes(capabilityContract string, identity Identity) []RecipeDescriptor {
	return audioCppDeclaredRecipes(capabilityContract, identity)
}
func (AudioCppTTSDriver) ProbeModelAsset(input ModelAssetFormatProbeInput, source io.ReaderAt, size int64) ([]byte, error) {
	return probeAudioCppAssetFile(input, source, size)
}
func (AudioCppReferenceVoiceDriver) ProbeModelAsset(input ModelAssetFormatProbeInput, source io.ReaderAt, size int64) ([]byte, error) {
	return probeAudioCppAssetFile(input, source, size)
}

func (d AudioCppTTSDriver) ProjectCapabilityProfile(ctx ProfileContext) (*CapabilityProfileSpec, VerificationState, runtimev1.LocalCapabilityReason) {
	reg := d.registration()
	if contract := strings.TrimSpace(ctx.CapabilityContract); contract != "" && contract != AudioSynthesizeContract {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_IMPLEMENTATION_UNSUPPORTED
	}
	if rid := strings.TrimSpace(ctx.RecipeID); rid != "" && rid != reg.RecipeID {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	if !emptySpeechPortableConfig(ctx.PortableConfig) {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	if len(ctx.ConfiguredFeatures) != 0 {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
	}
	one := uint32(1)
	maxWAV := uint64(audioCppMaxTranscriptionWAVSize)
	var inputRoles []MediaRoleCapabilitySpec
	var voiceRefKinds []runtimev1.VoiceReferenceKind
	if d.spec.presetArgument != "" && (len(d.spec.presetVoices) > 0 || d.spec.embeddedPresetVoices) {
		voiceRefKinds = append(voiceRefKinds, runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_PRESET)
	}
	if d.spec.referencePolicy != audioCppReferenceForbidden {
		voiceRefKinds = append(voiceRefKinds, runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_PROVIDER_VOICE_REF)
		minItems := uint32(0)
		if d.spec.referencePolicy == audioCppReferenceRequired {
			minItems = 1
		}
		inputRoles = append(inputRoles, MediaRoleCapabilitySpec{
			Role:              MediaInputRoleIdentity,
			MediaKind:         MediaKindAudio,
			MinItems:          minItems,
			MaxItems:          &one,
			MaxItemBytes:      &maxWAV,
			AcceptedMIMETypes: []string{"audio/wav"},
			CarrierMode:       MediaCarrierModeArtifactOnly,
		})
	}
	var maxRefDuration *uint32
	if d.spec.referenceMaxSeconds > 0 {
		v := uint32(d.spec.referenceMaxSeconds)
		maxRefDuration = &v
	}
	speech := &SpeechCapabilityProfileSpec{
		SupportedAudioFormats:       []string{"wav"},
		SupportedLanguages:          append([]string(nil), d.spec.languages...),
		SupportsNativeStreaming:     false,
		SupportsLanguageSelection:   !d.spec.noLanguageArgument && len(d.spec.languages) != 1,
		SupportsVoiceCloning:        d.spec.referencePolicy != audioCppReferenceForbidden,
		SupportsLocalOnly:           true,
		SupportedVoiceRefKinds:      voiceRefKinds,
		MaxReferenceDurationSeconds: maxRefDuration,
	}
	if d.spec.referencePolicy != audioCppReferenceForbidden {
		speech.MaxReferenceBytes = &maxWAV
	}
	spec := &CapabilityProfileSpec{
		WireDialect: AudioCppWireDialect,
		InputRoles:  inputRoles,
		Speech:      speech,
	}
	normalized, err := NormalizeCapabilityProfileSpec(spec)
	if err != nil {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	requiredSlots := []string{AudioCppTTSModelRequirementID}
	if d.spec.requiresCodec {
		requiredSlots = append(requiredSlots, AudioCppTTSCodecRequirementID)
	}
	state := VerificationStateUnverified
	if profileBindingsHaveVerifiedSlots(ctx.Bindings, requiredSlots...) {
		state = VerificationStateVerified
	}
	return normalized, state, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (d AudioCppReferenceVoiceDriver) ProjectCapabilityProfile(ctx ProfileContext) (*CapabilityProfileSpec, VerificationState, runtimev1.LocalCapabilityReason) {
	reg := d.AudioCppSpeechRegistration()
	if contract := strings.TrimSpace(ctx.CapabilityContract); contract != "" && contract != VoiceCreateContract {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_IMPLEMENTATION_UNSUPPORTED
	}
	if rid := strings.TrimSpace(ctx.RecipeID); rid != "" && rid != reg.RecipeID {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	if !emptySpeechPortableConfig(ctx.PortableConfig) {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	if len(ctx.ConfiguredFeatures) != 0 && (len(ctx.ConfiguredFeatures) != 1 || ctx.ConfiguredFeatures[0] != "input.audio") {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
	}
	one := uint32(1)
	maxWAV := uint64(audioCppMaxTranscriptionWAVSize)
	var maxRefDuration *uint32
	if d.spec.referenceMaxSeconds > 0 {
		v := uint32(d.spec.referenceMaxSeconds)
		maxRefDuration = &v
	}
	textMode := runtimev1.CapabilityFieldMode_CAPABILITY_FIELD_MODE_OPTIONAL
	if d.spec.referenceTextRequired {
		textMode = runtimev1.CapabilityFieldMode_CAPABILITY_FIELD_MODE_REQUIRED
	}
	spec := &CapabilityProfileSpec{
		WireDialect: AudioCppWireDialect,
		InputRoles: []MediaRoleCapabilitySpec{{
			Role:              MediaInputRoleReference,
			MediaKind:         MediaKindAudio,
			MinItems:          1,
			MaxItems:          &one,
			MaxItemBytes:      &maxWAV,
			AcceptedMIMETypes: []string{"audio/wav"},
			CarrierMode:       MediaCarrierModeArtifactOnly,
		}},
		Speech: &SpeechCapabilityProfileSpec{
			SupportedAudioFormats:       []string{"wav"},
			SupportedLanguages:          append([]string(nil), d.spec.languages...),
			SupportsVoiceCloning:        true,
			SupportsLocalOnly:           true,
			SupportedVoiceRefKinds:      []runtimev1.VoiceReferenceKind{runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_PROVIDER_VOICE_REF},
			MaxReferenceBytes:           &maxWAV,
			MaxReferenceDurationSeconds: maxRefDuration,
			ReferenceTextMode:           textMode,
		},
	}
	normalized, err := NormalizeCapabilityProfileSpec(spec)
	if err != nil {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	state := VerificationStateUnverified
	if profileBindingsHaveVerifiedSlots(ctx.Bindings, AudioCppTTSModelRequirementID) {
		state = VerificationStateVerified
	}
	return normalized, state, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (d AudioCppTTSDriver) ImplementationSupportedFeatures(recipeID string) ([]string, runtimev1.LocalCapabilityReason) {
	if strings.TrimSpace(recipeID) != d.registration().RecipeID {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (d AudioCppReferenceVoiceDriver) ImplementationSupportedFeatures(recipeID string) ([]string, runtimev1.LocalCapabilityReason) {
	if strings.TrimSpace(recipeID) != d.AudioCppSpeechRegistration().RecipeID {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	return []string{"input.audio"}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (AudioCppTTSDriver) EffectiveRequestDefaults(string, *structpb.Struct) map[string]string {
	return nil
}

func (AudioCppReferenceVoiceDriver) EffectiveRequestDefaults(string, *structpb.Struct) map[string]string {
	return nil
}
func (AudioCppTTSDriver) SpeechStreamMode() SpeechStreamMode { return SpeechStreamUnsupported }

func (d AudioCppTTSDriver) registration() AudioCppSpeechRegistration {
	return audioCppTTSRegistration(d.spec)
}

func (d AudioCppTTSDriver) AudioCppSpeechRegistration() AudioCppSpeechRegistration {
	return d.registration()
}

func (d AudioCppReferenceVoiceDriver) AudioCppSpeechRegistration() AudioCppSpeechRegistration {
	return audioCppReferenceVoiceRegistration(d.spec)
}

func (d AudioCppTTSDriver) Interpret(input InterpretInput) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	return d.ProjectRecipe(input.RecipeID, input.PortableConfig, input.SupportedFeatures)
}

func (d AudioCppTTSDriver) ProjectRecipe(recipeID string, options *structpb.Struct, features []string) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	if recipeID != d.registration().RecipeID || !emptySpeechPortableConfig(options) {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	if len(features) != 0 {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
	}
	mainPolicy := LocalCapabilityRequirementPolicySubstitutable
	if d.spec.dialectVersion == 1 {
		mainPolicy = LocalCapabilityRequirementPolicyStrict
	}
	label := d.spec.slotDisplayLabel
	if label == "" {
		label = d.spec.displayName + " GGUF"
	}
	requirements := []*LocalCapabilityRequirement{audioCppSpeechRequirementWithPolicy(AudioCppTTSModelRequirementID, LocalCapabilityRequirementRoleMain, "tts", d.spec.family, "tts_model", label, mainPolicy)}
	if d.spec.requiresCodec {
		requirements = append(requirements, audioCppSpeechRequirement(AudioCppTTSCodecRequirementID, LocalCapabilityRequirementRoleCompanion, "codec", "miocodec", "audio_codec", "MioCodec v2 GGUF"))
	}
	return requirements, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (d AudioCppReferenceVoiceDriver) Interpret(input InterpretInput) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	return d.ProjectRecipe(input.RecipeID, input.PortableConfig, input.SupportedFeatures)
}

func (d AudioCppReferenceVoiceDriver) ProjectRecipe(recipeID string, options *structpb.Struct, features []string) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	registration := d.AudioCppSpeechRegistration()
	if recipeID != registration.RecipeID || !emptySpeechPortableConfig(options) {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	if len(features) != 1 || features[0] != "input.audio" {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
	}
	label := d.spec.slotDisplayLabel
	if label == "" {
		label = d.spec.displayName + " GGUF"
	}
	return []*LocalCapabilityRequirement{audioCppSpeechRequirement(AudioCppTTSModelRequirementID, LocalCapabilityRequirementRoleMain, "tts", d.spec.family, "tts_model", label)}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (d AudioCppReferenceVoiceDriver) ProjectModelAssetBinding(input ModelAssetBindingInput) (ModelAssetBindingProjection, runtimev1.LocalCapabilityReason) {
	if input.Requirement == nil || input.Requirement.GetRequirementId() != AudioCppTTSModelRequirementID {
		return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	return projectAudioCppSpeechModelAsset(input, d.spec.family, runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_TTS, "tts_model", d.ValidateBinding)
}

func (d AudioCppReferenceVoiceDriver) ValidateBinding(requirement *LocalCapabilityRequirement, binding *ModelAssetExactBinding, asset ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	if requirement == nil || binding == nil || requirement.GetRequirementId() != AudioCppTTSModelRequirementID || binding.GetRequirementId() != AudioCppTTSModelRequirementID || strings.TrimSpace(binding.GetVerifiedContentId()) == "" || asset.Kind != runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_TTS || asset.Family != d.spec.family || asset.Engine != "audio-cpp" || !contains(asset.ArtifactRoles, "tts_model") {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	detected, ok := audioCppEmbeddedFamily(asset.FormatProbe)
	if !ok || detected != d.spec.family || d.spec.embeddedPresetVoices && !audioCppPresetProbeValid(asset.FormatProbe, d.spec.family) {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (d AudioCppReferenceVoiceDriver) ValidateCombination(requirements []*LocalCapabilityRequirement, bindings []*ModelAssetExactBinding, assets []ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	if len(requirements) != 1 || len(bindings) != 1 || len(assets) != 1 {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
	}
	return d.ValidateBinding(requirements[0], bindings[0], assets[0])
}

func (d AudioCppReferenceVoiceDriver) PlanVoiceCreateInvocation(input VoiceCreateInvocationInput) (*VoiceCreateInvocationPlan, error) {
	registration := d.AudioCppSpeechRegistration()
	if !emptySpeechPortableConfig(input.PortableConfig) || len(input.SupportedFeatures) != 1 || input.SupportedFeatures[0] != "input.audio" {
		return nil, invocationError(InvocationFailureInvalidConfig, fmt.Errorf("%s reference voice configuration is invalid", d.spec.displayName))
	}
	bindings, err := audioCppInvocationBindings(input.ExactBindings, d.spec.family, AudioCppTTSModelRequirementID, false)
	if err != nil {
		return nil, err
	}
	request, _ := proto.Clone(input.Request).(*runtimev1.VoiceCreateScenarioSpec)
	if request == nil || request.GetReferenceAudio() == nil || request.GetTextDescription() != nil {
		return nil, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("%s requires reference-audio voice creation", d.spec.displayName))
	}
	reference := request.GetReferenceAudio()
	mimeType := strings.ToLower(strings.TrimSpace(input.ReferenceAudioMIME))
	if len(input.ReferenceAudioBytes) == 0 || len(input.ReferenceAudioBytes) > audioCppMaxTranscriptionWAVSize || (mimeType != "audio/wav" && mimeType != "audio/wave" && mimeType != "audio/x-wav") || !audioCppReferenceWAVSupported(input.ReferenceAudioBytes, d.spec) {
		return nil, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("%s reference audio must be a supported WAV", d.spec.displayName))
	}
	referenceText := strings.TrimSpace(reference.GetText())
	if len(referenceText) > audioCppMaxReferenceTextBytes || utf8.RuneCountInString(referenceText) > audioCppMaxReferenceTextRunes || d.spec.referenceTextRequired && referenceText == "" {
		return nil, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("%s reference text is required", d.spec.displayName))
	}
	root := strings.TrimSpace(input.AudioCppReferenceRoot)
	providerRef := strings.TrimSpace(input.AudioCppProviderVoiceRef)
	if !filepath.IsAbs(root) || !validAudioCppReferenceVoiceRef(providerRef) {
		return nil, invocationError(InvocationFailureInvalidConfig, fmt.Errorf("audio.cpp reference voice storage plan is invalid"))
	}
	metadata, err := json.Marshal(map[string]string{"mime_type": mimeType, "reference_text": referenceText})
	if err != nil {
		return nil, invocationError(InvocationFailureInvalidConfig, err)
	}
	main := bindings[AudioCppTTSModelRequirementID]
	return &VoiceCreateInvocationPlan{
		driverID: registration.Identity.DriverID, modelAssetID: main.ModelAssetID, modelFiles: []InvocationExactBinding{main},
		request: request, referenceAudioBytes: append([]byte(nil), input.ReferenceAudioBytes...), referenceAudioMIME: mimeType,
		sourceFeature: "input.audio", workflowModelID: registration.RecipeID,
		audioCppFamily: d.spec.family, audioCppReferenceRoot: filepath.Clean(root), audioCppProviderVoiceRef: providerRef, audioCppReferenceMetadata: metadata,
	}, nil
}

func validAudioCppReferenceVoiceRef(value string) bool {
	if !strings.HasPrefix(value, AudioCppReferenceVoicePrefix) {
		return false
	}
	id := strings.TrimPrefix(value, AudioCppReferenceVoicePrefix)
	if len(id) < 10 || len(id) > 64 {
		return false
	}
	for _, char := range id {
		if (char < 'a' || char > 'z') && (char < 'A' || char > 'Z') && (char < '0' || char > '9') && char != '-' && char != '_' {
			return false
		}
	}
	return true
}

func (d AudioCppTTSDriver) ProjectModelAssetBinding(input ModelAssetBindingInput) (ModelAssetBindingProjection, runtimev1.LocalCapabilityReason) {
	expectedFamily, kind, role, ok := d.bindingContract(input.Requirement.GetRequirementId())
	if !ok {
		return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	if input.Requirement.GetRequirementId() == AudioCppTTSModelRequirementID && !audioCppRequiredStructuralFilesPresent(input.Files, d.spec.requiredFiles, d.spec.requiredGGUFPrefixes) {
		return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	if input.Requirement.GetRequirementId() == AudioCppTTSModelRequirementID && d.spec.modelUsesStandaloneDITEntry {
		if !audioCppStandaloneBundleEntry(input.Entry.FormatProbe, "dit") {
			return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
		}
		descriptor := ModelAssetDescriptor{Kind: kind, Family: d.spec.family, Engine: "audio-cpp", ArtifactRoles: []string{role}, FormatProbe: append([]byte(nil), input.Entry.FormatProbe...)}
		return validatedModelAssetBindingProjection(input, descriptor, 0, d.ValidateBinding)
	}
	return projectAudioCppSpeechModelAsset(input, expectedFamily, kind, role, d.ValidateBinding)
}

// audioCppRequiredStructuralFilesPresent validates presence of real structural
// model/config files without locking exact byte counts or notice/doc files.

func (d AudioCppTTSDriver) bindingContract(requirementID string) (string, runtimev1.LocalAssetKind, string, bool) {
	switch requirementID {
	case AudioCppTTSModelRequirementID:
		return d.spec.family, runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_TTS, "tts_model", true
	case AudioCppTTSCodecRequirementID:
		return "miocodec", runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_AUXILIARY, "audio_codec", d.spec.requiresCodec
	default:
		return "", runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_UNSPECIFIED, "", false
	}
}

func (d AudioCppTTSDriver) ValidateBinding(requirement *LocalCapabilityRequirement, binding *ModelAssetExactBinding, asset ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	if requirement == nil || binding == nil || requirement.GetRequirementId() != binding.GetRequirementId() || strings.TrimSpace(binding.GetVerifiedContentId()) == "" {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	family, kind, role, ok := d.bindingContract(requirement.GetRequirementId())
	if !ok || asset.Kind != kind || asset.Family != family || asset.Engine != "audio-cpp" || !contains(asset.ArtifactRoles, role) {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	if requirement.GetRequirementId() == AudioCppTTSModelRequirementID && d.spec.modelUsesStandaloneDITEntry {
		if !audioCppStandaloneBundleEntry(asset.FormatProbe, "dit") {
			return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
		}
	} else {
		detected, ok := audioCppEmbeddedFamily(asset.FormatProbe)
		if !ok || detected != family || d.spec.embeddedPresetVoices && !audioCppPresetProbeValid(asset.FormatProbe, d.spec.family) {
			return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
		}
	}
	return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (d AudioCppTTSDriver) ValidateCombination(requirements []*LocalCapabilityRequirement, bindings []*ModelAssetExactBinding, assets []ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	expected := 1
	if d.spec.requiresCodec {
		expected = 2
	}
	if len(requirements) != expected || len(bindings) != expected || len(assets) != expected {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
	}
	for index := range requirements {
		if reason := d.ValidateBinding(requirements[index], bindings[index], assets[index]); reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
			return reason
		}
	}
	return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (d AudioCppTTSDriver) withEmbeddedPresetVoices(binding InvocationExactBinding) (AudioCppTTSDriver, error) {
	file, err := os.Open(binding.AbsolutePath)
	if err != nil {
		if d.spec.embeddedPresetVoices {
			return d, invocationError(InvocationFailureInvalidBinding, fmt.Errorf("read selected audio.cpp preset catalog: %w", err))
		}
		return d, nil
	}
	defer func(cleanup func() error) { _ = cleanup() }(file.Close)
	voices, defaultID, err := audioCppPresetSpec(io.NewSectionReader(file, 0, MaxAssetFormatProbeBytes), d.spec.family)
	if err != nil {
		if d.spec.embeddedPresetVoices {
			return d, invocationError(InvocationFailureInvalidBinding, err)
		}
		// Optional enrichment: models without audiocpp.model_spec.json keep descriptor defaults.
		return d, nil
	}
	for i := range voices {
		voices[i].SupportedLangs = append([]string(nil), d.spec.languages...)
	}
	d.spec.presetVoices = voices
	d.spec.defaultPreset = defaultID
	if d.spec.presetArgument == "" {
		d.spec.presetArgument = "--voice-id"
	}
	return d, nil
}

func (d AudioCppTTSDriver) ListPresetVoices(bindings []InvocationExactBinding) ([]SpeechPresetVoice, error) {
	indexed, err := audioCppInvocationBindings(bindings, d.spec.family, AudioCppTTSModelRequirementID, d.spec.requiresCodec)
	if err != nil {
		return nil, err
	}
	d, err = d.withEmbeddedPresetVoices(indexed[AudioCppTTSModelRequirementID])
	if err != nil {
		return nil, err
	}
	voices := make([]SpeechPresetVoice, len(d.spec.presetVoices))
	for index, voice := range d.spec.presetVoices {
		voices[index] = SpeechPresetVoice{VoiceID: voice.VoiceID, Name: voice.Name, SupportedLangs: append([]string(nil), voice.SupportedLangs...)}
	}
	return voices, nil
}

func (d AudioCppTTSDriver) PlanAudioCppTTSSynthesis(input AudioCppTTSSynthesizeInvocationInput) (*AudioCppTTSSynthesizePlan, error) {
	registration := d.registration()
	if input.RecipeID != registration.RecipeID || !emptySpeechPortableConfig(input.PortableConfig) {
		return nil, invocationError(InvocationFailureInvalidConfig, fmt.Errorf("%s audio.cpp recipe is invalid", d.spec.displayName))
	}
	bindings, err := audioCppInvocationBindings(input.ExactBindings, d.spec.family, AudioCppTTSModelRequirementID, d.spec.requiresCodec)
	if err != nil {
		return nil, err
	}
	backend, err := validateAudioCppSpeechRuntime(input.Runtime, d.spec.family, d.spec.requiresESpeak)
	if err != nil {
		return nil, invocationError(InvocationFailureInvalidConfig, err)
	}
	d, err = d.withEmbeddedPresetVoices(bindings[AudioCppTTSModelRequirementID])
	if err != nil {
		return nil, err
	}
	request, args, err := d.ttsRequestArgs(input.Request, input.ReferenceVoice)
	if err != nil {
		return nil, err
	}
	staging := strings.TrimSpace(input.StagingWAVPath)
	if !filepath.IsAbs(staging) || !strings.EqualFold(filepath.Ext(staging), ".wav") {
		return nil, invocationError(InvocationFailureInvalidConfig, fmt.Errorf("audio.cpp TTS staging WAV path is invalid"))
	}
	main := bindings[AudioCppTTSModelRequirementID]
	task := d.spec.cliTask
	if d.spec.referenceTask != "" && request.GetVoiceRef().GetKind() == runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_PROVIDER_VOICE_REF {
		task = d.spec.referenceTask
	}
	args = append([]string{"--task", task, "--family", d.spec.family, "--model", main.AbsolutePath, "--backend", backend}, args...)
	if d.spec.requiresCodec {
		args = append(args, "--session-option", "miotts.codec_model_path="+bindings[AudioCppTTSCodecRequirementID].AbsolutePath)
	}
	if d.spec.requiresESpeak {
		args = append(args, "--session-option", "inflect_v2.espeak_library_path="+input.Runtime.ESpeakLibraryPath, "--session-option", "inflect_v2.espeak_data_path="+input.Runtime.ESpeakDataPath)
	}
	args = append(args, "--out", staging, "--metrics")
	processKey := audioCppSpeechProcessKey(input.ExactBindings, input.Runtime, registration.Identity.DriverDialect)
	var referencePath, referenceText string
	var referenceBytes []byte
	if input.ReferenceVoice != nil {
		referencePath = filepath.Clean(input.ReferenceVoice.WAVPath)
		referenceBytes = append([]byte(nil), input.ReferenceVoice.WAVBytes...)
		referenceText = strings.TrimSpace(input.ReferenceVoice.ReferenceText)
	}
	return &AudioCppTTSSynthesizePlan{
		processKey: processKey, loadoutID: strings.TrimSpace(input.LoadoutID), driverID: registration.Identity.DriverID,
		family: d.spec.family, modelAssetID: main.ModelAssetID, modelFiles: cloneInvocationExactBindings(input.ExactBindings),
		request: request, cliArgs: args,
		audioCppPackageID: input.Runtime.Package.AudioCppPackageID, audioCppSelectedSourceRecordID: input.Runtime.Package.AudioCppSelectedSourceRecordID,
		audioCppRoot: filepath.Clean(input.Runtime.Package.AudioCppRoot), audioCppExecutablePath: filepath.Clean(input.Runtime.Package.AudioCppExecutablePath),
		cuda13DependencyID: input.Runtime.Package.CUDA13DependencyID, cuda13SelectedSourceRecordID: input.Runtime.Package.CUDA13SelectedSourceRecordID,
		cuda13Root:     cleanIfNonEmpty(input.Runtime.Package.CUDA13Root),
		stagingWAVPath: filepath.Clean(staging), referenceWAVPath: referencePath, referenceWAVBytes: referenceBytes, referenceText: referenceText,
	}, nil
}

func (d AudioCppTTSDriver) ttsRequestArgs(value *runtimev1.SpeechSynthesizeScenarioSpec, reference *AudioCppReferenceVoiceInput) (*runtimev1.SpeechSynthesizeScenarioSpec, []string, error) {
	request, _ := proto.Clone(value).(*runtimev1.SpeechSynthesizeScenarioSpec)
	if request == nil || strings.TrimSpace(request.GetText()) == "" {
		return nil, nil, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("%s text is required", d.spec.displayName))
	}
	if utf8.RuneCountInString(request.GetText()) > audioCppMaxRequestTextRunes {
		return nil, nil, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("%s text exceeds the CLI input bound", d.spec.displayName))
	}
	if format := strings.ToLower(strings.TrimSpace(request.GetAudioFormat())); format != "" && format != "wav" && format != "wave" {
		return nil, nil, invocationError(InvocationFailureUnsupported, fmt.Errorf("audio.cpp TTS supports only WAV"))
	}
	if request.SampleRateHz != nil || request.Pitch != nil || request.Volume != nil || (request.GetTimingMode() != runtimev1.SpeechTimingMode_SPEECH_TIMING_MODE_UNSPECIFIED && request.GetTimingMode() != runtimev1.SpeechTimingMode_SPEECH_TIMING_MODE_NONE) || request.GetVoiceRenderHints() != nil {
		return nil, nil, invocationError(InvocationFailureUnsupported, fmt.Errorf("%s request contains unsupported synthesis options", d.spec.displayName))
	}
	if request.Speed != nil && d.spec.speakingRateOption == "" {
		return nil, nil, invocationError(InvocationFailureUnsupported, fmt.Errorf("%s does not support speaking rate", d.spec.displayName))
	}
	if request.Speed != nil && (request.GetSpeed() <= 0 || math.IsNaN(float64(request.GetSpeed())) || math.IsInf(float64(request.GetSpeed()), 0)) {
		return nil, nil, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("%s speaking rate is invalid", d.spec.displayName))
	}
	if request.Speed != nil && ((d.spec.speakingRateMin > 0 && request.GetSpeed() < d.spec.speakingRateMin) || (d.spec.speakingRateMax > 0 && request.GetSpeed() > d.spec.speakingRateMax)) {
		return nil, nil, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("%s speaking rate is outside the supported range", d.spec.displayName))
	}
	if strings.TrimSpace(request.GetEmotion()) != "" && !d.spec.supportsEmotion {
		return nil, nil, invocationError(InvocationFailureUnsupported, fmt.Errorf("%s does not support emotion", d.spec.displayName))
	}
	if len(strings.TrimSpace(request.GetEmotion())) > 64 {
		return nil, nil, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("%s emotion is invalid", d.spec.displayName))
	}
	if emotion := strings.TrimSpace(request.GetEmotion()); emotion != "" && len(d.spec.emotionValues) > 0 && !contains(d.spec.emotionValues, emotion) {
		return nil, nil, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("%s emotion is invalid", d.spec.displayName))
	}
	text := strings.TrimSpace(request.GetText())
	if d.spec.textPrefix != "" && !strings.HasPrefix(text, d.spec.textPrefix) {
		text = d.spec.textPrefix + text
	}
	args := []string{"--text", text}
	if language := strings.TrimSpace(request.GetLanguage()); language != "" {
		if len(language) > 64 {
			return nil, nil, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("audio.cpp TTS language is invalid"))
		}
		if len(d.spec.languages) > 0 && !contains(d.spec.languages, language) {
			return nil, nil, invocationError(InvocationFailureUnsupported, fmt.Errorf("%s language is unsupported", d.spec.displayName))
		}
		if !d.spec.noLanguageArgument {
			args = append(args, "--language", audioCppNativeLanguageToken(language, d.spec.languageTokens))
		}
	}
	if request.Speed != nil {
		args = append(args, "--request-option", d.spec.speakingRateOption+"="+fmt.Sprintf("%g", request.GetSpeed()))
	}
	if emotion := strings.TrimSpace(request.GetEmotion()); emotion != "" {
		args = append(args, "--emotion", emotion)
	}
	ref := request.GetVoiceRef()
	if ref == nil || ref.GetKind() == runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_UNSPECIFIED {
		if d.spec.referencePolicy == audioCppReferenceRequired {
			return nil, nil, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("%s requires a reference voice", d.spec.displayName))
		}
		if d.spec.defaultPreset != "" && d.spec.presetArgument != audioCppPresetNoArgument {
			args = append(args, d.spec.presetArgument, d.spec.defaultPreset)
		}
		return request, args, nil
	}
	switch ref.GetKind() {
	case runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_PRESET:
		voiceID := strings.TrimSpace(ref.GetPresetVoiceId())
		if d.spec.presetArgument == "" || !audioCppPresetAllowed(d.spec.presetVoices, voiceID) {
			return nil, nil, invocationError(InvocationFailureUnsupported, fmt.Errorf("%s preset voice is unsupported", d.spec.displayName))
		}
		if d.spec.presetArgument != audioCppPresetNoArgument {
			args = append(args, d.spec.presetArgument, voiceID)
		}
	case runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_PROVIDER_VOICE_REF:
		if reference == nil {
			return nil, nil, invocationError(InvocationFailureUnsupported, fmt.Errorf("%s reference voice is unavailable", d.spec.displayName))
		}
		mimeType := strings.ToLower(strings.TrimSpace(reference.MIMEType))
		if d.spec.referencePolicy == audioCppReferenceForbidden || strings.TrimSpace(reference.ProviderVoiceRef) == "" || strings.TrimSpace(reference.ProviderVoiceRef) != strings.TrimSpace(ref.GetProviderVoiceRef()) || !filepath.IsAbs(reference.WAVPath) || !strings.EqualFold(filepath.Ext(reference.WAVPath), ".wav") || (mimeType != "audio/wav" && mimeType != "audio/wave" && mimeType != "audio/x-wav") || len(reference.WAVBytes) == 0 || len(reference.WAVBytes) > audioCppMaxTranscriptionWAVSize || !audioCppReferenceWAVSupported(reference.WAVBytes, d.spec) {
			return nil, nil, invocationError(InvocationFailureUnsupported, fmt.Errorf("%s reference voice is unavailable", d.spec.displayName))
		}
		if len(reference.ReferenceText) > audioCppMaxReferenceTextBytes || utf8.RuneCountInString(reference.ReferenceText) > audioCppMaxReferenceTextRunes || (d.spec.referenceTextRequired && strings.TrimSpace(reference.ReferenceText) == "") {
			return nil, nil, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("%s reference text is required", d.spec.displayName))
		}
		if d.spec.referenceArgument == "voice_samples" {
			args = append(args, "--request-option", "voice_samples="+filepath.Clean(reference.WAVPath))
		} else {
			args = append(args, d.spec.referenceArgument, filepath.Clean(reference.WAVPath))
		}
		if strings.TrimSpace(reference.ReferenceText) != "" {
			args = append(args, "--reference-text", strings.TrimSpace(reference.ReferenceText))
		}
	default:
		return nil, nil, invocationError(InvocationFailureUnsupported, fmt.Errorf("%s voice reference kind is unsupported", d.spec.displayName))
	}
	return request, args, nil
}

func audioCppPresetAllowed(voices []SpeechPresetVoice, id string) bool {
	for _, voice := range voices {
		if voice.VoiceID == id {
			return true
		}
	}
	return false
}

// --- 1. Qwen3TTSAudioCppDriver (audio.synthesize) ---

type Qwen3TTSAudioCppInvocationInput struct {
	LoadoutID      string
	RecipeID       string
	PortableConfig *structpb.Struct
	ExactBindings  []InvocationExactBinding
	Package        AudioCppRuntimePackageInput
	Request        *runtimev1.SpeechSynthesizeScenarioSpec
	StagingWAVPath string
}

type Qwen3TTSAudioCppInvocationPlan struct {
	processKey                     string
	loadoutID                      string
	modelBinding                   InvocationExactBinding
	modelPath                      string
	audioCppPackageID              string
	audioCppSelectedSourceRecordID string
	audioCppRoot                   string
	audioCppExecutablePath         string
	cuda13DependencyID             string
	cuda13SelectedSourceRecordID   string
	cuda13Root                     string
	text                           string
	speaker                        string
	language                       string
	cliLanguage                    string
	doSample                       bool
	temperature                    float64
	topK                           int
	topP                           float64
	repetitionPenalty              float64
	maxTokens                      int
	textChunkSize                  int
	seed                           uint64
	memorySaver                    bool
	stagingWAVPath                 string
}

func (p *Qwen3TTSAudioCppInvocationPlan) DriverID() string {
	if p == nil {
		return ""
	}
	return Qwen3TTSAudioCppDriverID
}
func (p *Qwen3TTSAudioCppInvocationPlan) ProcessKey() string {
	if p == nil {
		return ""
	}
	return p.processKey
}
func (p *Qwen3TTSAudioCppInvocationPlan) LoadoutID() string {
	if p == nil {
		return ""
	}
	return p.loadoutID
}
func (p *Qwen3TTSAudioCppInvocationPlan) ModelAssetID() string {
	if p == nil {
		return ""
	}
	return p.modelBinding.ModelAssetID
}
func (p *Qwen3TTSAudioCppInvocationPlan) ModelFiles() []InvocationExactBinding {
	if p == nil {
		return nil
	}
	return cloneInvocationExactBindings([]InvocationExactBinding{p.modelBinding})
}
func (p *Qwen3TTSAudioCppInvocationPlan) ModelPath() string {
	if p == nil {
		return ""
	}
	return p.modelPath
}
func (p *Qwen3TTSAudioCppInvocationPlan) AudioCppPackageID() string {
	if p == nil {
		return ""
	}
	return p.audioCppPackageID
}
func (p *Qwen3TTSAudioCppInvocationPlan) AudioCppSelectedSourceRecordID() string {
	if p == nil {
		return ""
	}
	return p.audioCppSelectedSourceRecordID
}
func (p *Qwen3TTSAudioCppInvocationPlan) AudioCppRoot() string {
	if p == nil {
		return ""
	}
	return p.audioCppRoot
}
func (p *Qwen3TTSAudioCppInvocationPlan) AudioCppExecutablePath() string {
	if p == nil {
		return ""
	}
	return p.audioCppExecutablePath
}
func (p *Qwen3TTSAudioCppInvocationPlan) CUDA13DependencyID() string {
	if p == nil {
		return ""
	}
	return p.cuda13DependencyID
}
func (p *Qwen3TTSAudioCppInvocationPlan) CUDA13SelectedSourceRecordID() string {
	if p == nil {
		return ""
	}
	return p.cuda13SelectedSourceRecordID
}
func (p *Qwen3TTSAudioCppInvocationPlan) CUDA13Root() string {
	if p == nil {
		return ""
	}
	return p.cuda13Root
}
func (p *Qwen3TTSAudioCppInvocationPlan) Text() string {
	if p == nil {
		return ""
	}
	return p.text
}
func (p *Qwen3TTSAudioCppInvocationPlan) Speaker() string {
	if p == nil {
		return ""
	}
	return p.speaker
}
func (p *Qwen3TTSAudioCppInvocationPlan) Language() string {
	if p == nil {
		return ""
	}
	return p.language
}
func (p *Qwen3TTSAudioCppInvocationPlan) CLILanguage() string {
	if p == nil {
		return ""
	}
	return p.cliLanguage
}
func (p *Qwen3TTSAudioCppInvocationPlan) Sampling() (bool, float64, int, float64, float64) {
	if p == nil {
		return false, 0, 0, 0, 0
	}
	return p.doSample, p.temperature, p.topK, p.topP, p.repetitionPenalty
}
func (p *Qwen3TTSAudioCppInvocationPlan) MaxTokens() int {
	if p == nil {
		return 0
	}
	return p.maxTokens
}
func (p *Qwen3TTSAudioCppInvocationPlan) TextChunkSize() int {
	if p == nil {
		return 0
	}
	return p.textChunkSize
}
func (p *Qwen3TTSAudioCppInvocationPlan) Seed() uint64 {
	if p == nil {
		return 0
	}
	return p.seed
}
func (p *Qwen3TTSAudioCppInvocationPlan) MemorySaver() bool { return p != nil && p.memorySaver }
func (p *Qwen3TTSAudioCppInvocationPlan) StagingWAVPath() string {
	if p == nil {
		return ""
	}
	return p.stagingWAVPath
}
func (p *Qwen3TTSAudioCppInvocationPlan) ExpectedWAVFormat() (int, int, int) {
	return qwen3TTSAudioCppExpectedSampleRate, qwen3TTSAudioCppExpectedChannels, qwen3TTSAudioCppExpectedBits
}
func (p *Qwen3TTSAudioCppInvocationPlan) Request() *runtimev1.SpeechSynthesizeScenarioSpec {
	if p == nil {
		return nil
	}
	return &runtimev1.SpeechSynthesizeScenarioSpec{
		Text:        p.text,
		VoiceRef:    &runtimev1.VoiceReference{Kind: runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_PRESET, Reference: &runtimev1.VoiceReference_PresetVoiceId{PresetVoiceId: p.speaker}},
		Language:    p.language,
		AudioFormat: "wav",
	}
}

type Qwen3TTSAudioCppInvocationDriver interface {
	SpeechPresetVoiceDriver
	PlanQwen3TTSAudioCppInvocation(Qwen3TTSAudioCppInvocationInput) (*Qwen3TTSAudioCppInvocationPlan, error)
	SpeechStreamMode() SpeechStreamMode
}

type Qwen3TTSAudioCppDriver struct{}

var (
	_ Qwen3TTSAudioCppInvocationDriver = Qwen3TTSAudioCppDriver{}
	_ RecipeCatalogDriver              = Qwen3TTSAudioCppDriver{}
	_ CapabilityProfileProjector       = Qwen3TTSAudioCppDriver{}
	_ ModelAssetStructuredProbeDriver  = Qwen3TTSAudioCppDriver{}
)

func (Qwen3TTSAudioCppDriver) DeclaredRecipes(capabilityContract string, identity Identity) []RecipeDescriptor {
	return audioCppDeclaredRecipes(capabilityContract, identity)
}

func (Qwen3TTSAudioCppDriver) ProbeModelAsset(input ModelAssetFormatProbeInput, source io.ReaderAt, size int64) ([]byte, error) {
	return probeAudioCppAssetFile(input, source, size)
}

func (Qwen3TTSAudioCppDriver) ProjectCapabilityProfile(ctx ProfileContext) (*CapabilityProfileSpec, VerificationState, runtimev1.LocalCapabilityReason) {
	if contract := strings.TrimSpace(ctx.CapabilityContract); contract != "" && contract != AudioSynthesizeContract {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_IMPLEMENTATION_UNSUPPORTED
	}
	if rid := strings.TrimSpace(ctx.RecipeID); rid != "" && rid != Qwen3TTSAudioCppRecipeID {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	if !emptySpeechPortableConfig(ctx.PortableConfig) {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	if len(ctx.ConfiguredFeatures) != 0 {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
	}
	meta := loadAudioCppDescriptorTable().specializedByID["qwen3_tts_customvoice"]
	spec := &CapabilityProfileSpec{
		WireDialect: AudioCppWireDialect,
		Speech: &SpeechCapabilityProfileSpec{
			SupportedAudioFormats:     []string{"wav"},
			SupportedLanguages:        append([]string(nil), meta.Languages...),
			SupportsNativeStreaming:   false,
			SupportsLanguageSelection: true,
			SupportsVoiceCloning:      false,
			SupportsLocalOnly:         true,
			SupportedVoiceRefKinds:    []runtimev1.VoiceReferenceKind{runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_PRESET},
		},
	}
	normalized, err := NormalizeCapabilityProfileSpec(spec)
	if err != nil {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	state := VerificationStateUnverified
	if profileBindingsHaveVerifiedSlots(ctx.Bindings, Qwen3TTSAudioCppModelRequirementID) {
		state = VerificationStateVerified
	}
	return normalized, state, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (Qwen3TTSAudioCppDriver) ImplementationSupportedFeatures(recipeID string) ([]string, runtimev1.LocalCapabilityReason) {
	if strings.TrimSpace(recipeID) != Qwen3TTSAudioCppRecipeID {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (Qwen3TTSAudioCppDriver) EffectiveRequestDefaults(string, *structpb.Struct) map[string]string {
	return nil
}

func (Qwen3TTSAudioCppDriver) SpeechStreamMode() SpeechStreamMode { return SpeechStreamUnsupported }

func (Qwen3TTSAudioCppDriver) resolvePresetVoices(binding InvocationExactBinding) []SpeechPresetVoice {
	meta := loadAudioCppDescriptorTable().specializedByID["qwen3_tts_customvoice"]
	if binding.AbsolutePath != "" {
		if file, err := os.Open(binding.AbsolutePath); err == nil {
			defer func() { _ = file.Close() }()
			if voices, _, err := audioCppPresetSpec(io.NewSectionReader(file, 0, MaxAssetFormatProbeBytes), meta.Family); err == nil && len(voices) > 0 {
				for i := range voices {
					voices[i].SupportedLangs = append([]string(nil), meta.Languages...)
				}
				return voices
			}
		}
	}
	return audioCppPresetVoices(meta.PresetVoices, meta.Languages)
}

func (d Qwen3TTSAudioCppDriver) ListPresetVoices(bindings []InvocationExactBinding) ([]SpeechPresetVoice, error) {
	if len(bindings) != 1 || bindings[0].RequirementID != Qwen3TTSAudioCppModelRequirementID || strings.TrimSpace(bindings[0].VerifiedContentID) == "" || len(bindings[0].DeclaredFiles) == 0 {
		return nil, invocationError(InvocationFailureInvalidBinding, fmt.Errorf("Qwen3-TTS audio.cpp preset catalog requires a valid GGUF binding"))
	}
	hasGGUF := false
	for _, f := range bindings[0].DeclaredFiles {
		if ggufmeta.IsGGUFExtension(f) {
			hasGGUF = true
			break
		}
	}
	if !hasGGUF {
		return nil, invocationError(InvocationFailureInvalidBinding, fmt.Errorf("Qwen3-TTS audio.cpp binding requires a GGUF file"))
	}
	return d.resolvePresetVoices(bindings[0]), nil
}

func (Qwen3TTSAudioCppDriver) Interpret(input InterpretInput) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	if input.RecipeID != Qwen3TTSAudioCppRecipeID || !emptySpeechPortableConfig(input.PortableConfig) {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	if len(input.SupportedFeatures) != 0 {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
	}
	constraints, _ := structpb.NewStruct(map[string]any{"engine": "audio-cpp", "model_family": "qwen3-tts-customvoice", "artifact_role": "tts_model", "format": "gguf"})
	return []*LocalCapabilityRequirement{{
		RequirementId:            Qwen3TTSAudioCppModelRequirementID,
		Role:                     LocalCapabilityRequirementRoleMain,
		Presence:                 runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED,
		ResourceKind:             "tts",
		Policy:                   LocalCapabilityRequirementPolicySubstitutable,
		CompatibilityConstraints: constraints,
		DisplayLabel:             "Qwen3-TTS CustomVoice 1.7B Q8_0 GGUF",
	}}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (d Qwen3TTSAudioCppDriver) ProjectRecipe(recipeID string, options *structpb.Struct, features []string) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	return d.Interpret(InterpretInput{RecipeID: recipeID, PortableConfig: options, SupportedFeatures: features})
}

func (d Qwen3TTSAudioCppDriver) ProjectModelAssetBinding(input ModelAssetBindingInput) (ModelAssetBindingProjection, runtimev1.LocalCapabilityReason) {
	if input.Requirement == nil || input.Binding == nil || input.Requirement.GetRequirementId() != Qwen3TTSAudioCppModelRequirementID || input.Binding.GetRequirementId() != Qwen3TTSAudioCppModelRequirementID || strings.TrimSpace(input.Binding.GetVerifiedContentId()) == "" {
		return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_CONTENT_MISMATCH
	}
	entry := input.Entry
	if entry.RelativePath == "" && len(input.Files) == 1 {
		entry = input.Files[0]
	}
	if entry.SizeBytes <= 0 || !ggufmeta.IsGGUFExtension(entry.RelativePath) {
		return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	facts, ok := inspectAudioCppGGUFProbe(entry.FormatProbe)
	if !ok || (facts.Family != "" && facts.Family != "qwen3_tts" && facts.Family != "qwen3-tts-customvoice") {
		return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	descriptor := ModelAssetDescriptor{
		Kind:          runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_TTS,
		Family:        "qwen3-tts-customvoice",
		Engine:        "audio-cpp",
		ArtifactRoles: []string{"tts_model"},
		FormatProbe:   append([]byte(nil), entry.FormatProbe...),
	}
	return validatedModelAssetBindingProjection(input, descriptor, 5000, d.ValidateBinding)
}

func (Qwen3TTSAudioCppDriver) ValidateBinding(requirement *LocalCapabilityRequirement, binding *ModelAssetExactBinding, asset ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	if requirement == nil || binding == nil || requirement.GetRequirementId() != Qwen3TTSAudioCppModelRequirementID || binding.GetRequirementId() != Qwen3TTSAudioCppModelRequirementID || strings.TrimSpace(binding.GetVerifiedContentId()) == "" || asset.Kind != runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_TTS || asset.Family != "qwen3-tts-customvoice" || asset.Engine != "audio-cpp" || !contains(asset.ArtifactRoles, "tts_model") {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	facts, ok := inspectAudioCppGGUFProbe(asset.FormatProbe)
	if !ok || (facts.Family != "" && facts.Family != "qwen3_tts" && facts.Family != "qwen3-tts-customvoice") {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (d Qwen3TTSAudioCppDriver) ValidateCombination(requirements []*LocalCapabilityRequirement, bindings []*ModelAssetExactBinding, assets []ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	if len(requirements) != 1 || len(bindings) != 1 || len(assets) != 1 {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
	}
	return d.ValidateBinding(requirements[0], bindings[0], assets[0])
}

func (d Qwen3TTSAudioCppDriver) PlanQwen3TTSAudioCppInvocation(input Qwen3TTSAudioCppInvocationInput) (*Qwen3TTSAudioCppInvocationPlan, error) {
	if input.RecipeID != Qwen3TTSAudioCppRecipeID || !emptySpeechPortableConfig(input.PortableConfig) {
		return nil, invocationError(InvocationFailureInvalidConfig, fmt.Errorf("Qwen3-TTS audio.cpp recipe or portable config is invalid"))
	}
	if len(input.ExactBindings) != 1 {
		return nil, invocationError(InvocationFailureInvalidBinding, fmt.Errorf("Qwen3-TTS audio.cpp requires one exact GGUF"))
	}
	binding := cloneInvocationExactBindings(input.ExactBindings)[0]
	if binding.RequirementID != Qwen3TTSAudioCppModelRequirementID || strings.TrimSpace(binding.VerifiedContentID) == "" || len(binding.DeclaredFiles) == 0 || !filepath.IsAbs(binding.AbsolutePath) || !ggufmeta.IsGGUFExtension(binding.AbsolutePath) {
		return nil, invocationError(InvocationFailureInvalidBinding, fmt.Errorf("Qwen3-TTS audio.cpp GGUF binding is invalid"))
	}
	allowedPresets := d.resolvePresetVoices(binding)
	request, err := validateQwen3TTSAudioCppRequestWithPresets(input.Request, allowedPresets)
	if err != nil {
		return nil, err
	}
	if _, err := resolveAudioCppPackageBackend(input.Package, "qwen3_tts", false); err != nil {
		return nil, invocationError(InvocationFailureInvalidConfig, err)
	}
	staging := strings.TrimSpace(input.StagingWAVPath)
	if !filepath.IsAbs(staging) || !strings.EqualFold(filepath.Ext(staging), ".wav") {
		return nil, invocationError(InvocationFailureInvalidConfig, fmt.Errorf("Qwen3-TTS audio.cpp staging WAV path is invalid"))
	}
	hasher := sha256.New()
	for _, value := range append(invocationExactBindingIdentity(binding), input.Package.AudioCppPackageID, input.Package.AudioCppSelectedSourceRecordID, input.Package.CUDA13DependencyID, input.Package.CUDA13SelectedSourceRecordID, Qwen3TTSAudioCppDriverDialect) {
		_, _ = hasher.Write([]byte(value))
		_, _ = hasher.Write([]byte{0})
	}
	return &Qwen3TTSAudioCppInvocationPlan{
		processKey: hex.EncodeToString(hasher.Sum(nil)), loadoutID: strings.TrimSpace(input.LoadoutID),
		modelBinding: binding, modelPath: filepath.Clean(binding.AbsolutePath),
		audioCppPackageID: input.Package.AudioCppPackageID, audioCppSelectedSourceRecordID: input.Package.AudioCppSelectedSourceRecordID,
		audioCppRoot: filepath.Clean(input.Package.AudioCppRoot), audioCppExecutablePath: filepath.Clean(input.Package.AudioCppExecutablePath),
		cuda13DependencyID: input.Package.CUDA13DependencyID, cuda13SelectedSourceRecordID: input.Package.CUDA13SelectedSourceRecordID,
		cuda13Root: cleanIfNonEmpty(input.Package.CUDA13Root),
		text:       request.GetText(), speaker: request.GetVoiceRef().GetPresetVoiceId(), language: request.GetLanguage(),
		cliLanguage: qwen3TTSAudioCppCLILanguage(request.GetLanguage()),
		doSample:    true, temperature: 0.9, topK: 50, topP: 1.0, repetitionPenalty: 1.05,
		maxTokens: 8192, textChunkSize: 8192, seed: 0, memorySaver: true, stagingWAVPath: filepath.Clean(staging),
	}, nil
}

func qwen3TTSAudioCppCLILanguage(language string) string {
	tokens := loadAudioCppDescriptorTable().languageTokenTables["qwen3_tts"]
	native, ok := tokens[strings.TrimSpace(language)]
	if !ok {
		return ""
	}
	return native
}

func validateQwen3TTSAudioCppRequest(value *runtimev1.SpeechSynthesizeScenarioSpec) (*runtimev1.SpeechSynthesizeScenarioSpec, error) {
	meta := loadAudioCppDescriptorTable().specializedByID["qwen3_tts_customvoice"]
	return validateQwen3TTSAudioCppRequestWithPresets(value, audioCppPresetVoices(meta.PresetVoices, meta.Languages))
}

func validateQwen3TTSAudioCppRequestWithPresets(value *runtimev1.SpeechSynthesizeScenarioSpec, allowedPresets []SpeechPresetVoice) (*runtimev1.SpeechSynthesizeScenarioSpec, error) {
	meta := loadAudioCppDescriptorTable().specializedByID["qwen3_tts_customvoice"]
	request, _ := proto.Clone(value).(*runtimev1.SpeechSynthesizeScenarioSpec)
	if request == nil || strings.TrimSpace(request.GetText()) == "" {
		return nil, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("Qwen3-TTS audio.cpp text is required"))
	}
	if format := strings.ToLower(strings.TrimSpace(request.GetAudioFormat())); format != "" && format != "wav" && format != "wave" {
		return nil, invocationError(InvocationFailureUnsupported, fmt.Errorf("Qwen3-TTS audio.cpp supports only WAV"))
	}
	ref := request.GetVoiceRef()
	if ref == nil || ref.GetKind() != runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_PRESET || !audioCppPresetAllowed(allowedPresets, strings.TrimSpace(ref.GetPresetVoiceId())) {
		return nil, invocationError(InvocationFailureVoiceInput, fmt.Errorf("Qwen3-TTS audio.cpp requires a supported preset voice"))
	}
	if request.SampleRateHz != nil || request.Speed != nil || request.Pitch != nil || request.Volume != nil || (request.GetTimingMode() != runtimev1.SpeechTimingMode_SPEECH_TIMING_MODE_UNSPECIFIED && request.GetTimingMode() != runtimev1.SpeechTimingMode_SPEECH_TIMING_MODE_NONE) || request.GetVoiceRenderHints() != nil {
		return nil, invocationError(InvocationFailureUnsupported, fmt.Errorf("Qwen3-TTS audio.cpp request contains unsupported synthesis options"))
	}
	if language := strings.TrimSpace(request.GetLanguage()); language != "" && !contains(meta.Languages, language) {
		return nil, invocationError(InvocationFailureUnsupported, fmt.Errorf("Qwen3-TTS audio.cpp language is unsupported"))
	}
	return request, nil
}
