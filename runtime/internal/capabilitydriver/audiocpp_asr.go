// @nimi-authority: rule.nimi.runtime.local-compute.audio-cpp-speech-slot-dialects
// @nimi-authority: rule.nimi.runtime.ai-provider.r109

package capabilitydriver

import (
	"fmt"
	"io"
	"path/filepath"
	"strings"
	"unicode/utf8"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/structpb"
)

type AudioCppASRTranscribeInvocationInput struct {
	LoadoutID          string
	RecipeID           string
	PortableConfig     *structpb.Struct
	ExactBindings      []InvocationExactBinding
	Runtime            AudioCppSpeechRuntimeInput
	Request            *runtimev1.SpeechTranscribeScenarioSpec
	AudioBytes         []byte
	MIMEType           string
	StagingAudioPath   string
	StagingTextOutPath string
}

type AudioCppASRTranscribeInvocationDriver interface {
	Driver
	PlanAudioCppASRTranscription(AudioCppASRTranscribeInvocationInput) (*AudioCppASRTranscribePlan, error)
}

type AudioCppASRTranscribePlan struct {
	processKey                     string
	loadoutID                      string
	driverID                       string
	family                         string
	modelAssetID                   string
	modelFiles                     []InvocationExactBinding
	request                        *runtimev1.SpeechTranscribeScenarioSpec
	audioBytes                     []byte
	mimeType                       string
	cliArgs                        []string
	audioCppPackageID              string
	audioCppSelectedSourceRecordID string
	audioCppRoot                   string
	audioCppExecutablePath         string
	cuda13DependencyID             string
	cuda13SelectedSourceRecordID   string
	cuda13Root                     string
	stagingAudioPath               string
	stagingTextOutPath             string
}

func (p *AudioCppASRTranscribePlan) DriverID() string {
	if p == nil {
		return ""
	}
	return p.driverID
}
func (p *AudioCppASRTranscribePlan) ProcessKey() string {
	if p == nil {
		return ""
	}
	return p.processKey
}
func (p *AudioCppASRTranscribePlan) LoadoutID() string {
	if p == nil {
		return ""
	}
	return p.loadoutID
}
func (p *AudioCppASRTranscribePlan) Family() string {
	if p == nil {
		return ""
	}
	return p.family
}
func (p *AudioCppASRTranscribePlan) ModelAssetID() string {
	if p == nil {
		return ""
	}
	return p.modelAssetID
}
func (p *AudioCppASRTranscribePlan) ModelFiles() []InvocationExactBinding {
	if p == nil {
		return nil
	}
	return cloneInvocationExactBindings(p.modelFiles)
}
func (p *AudioCppASRTranscribePlan) Request() *runtimev1.SpeechTranscribeScenarioSpec {
	if p == nil {
		return nil
	}
	value, _ := proto.Clone(p.request).(*runtimev1.SpeechTranscribeScenarioSpec)
	return value
}
func (p *AudioCppASRTranscribePlan) AudioBytes() []byte {
	if p == nil {
		return nil
	}
	return append([]byte(nil), p.audioBytes...)
}
func (p *AudioCppASRTranscribePlan) AudioSizeBytes() int {
	if p == nil {
		return 0
	}
	return len(p.audioBytes)
}
func (p *AudioCppASRTranscribePlan) WriteAudioTo(writer io.Writer) (int, error) {
	if p == nil || writer == nil {
		return 0, fmt.Errorf("audio.cpp ASR audio writer is unavailable")
	}
	return writer.Write(p.audioBytes)
}
func (p *AudioCppASRTranscribePlan) MIMEType() string {
	if p == nil {
		return ""
	}
	return p.mimeType
}
func (p *AudioCppASRTranscribePlan) CLIArgs() []string {
	if p == nil {
		return nil
	}
	return append([]string(nil), p.cliArgs...)
}
func (p *AudioCppASRTranscribePlan) AudioCppPackageID() string {
	if p == nil {
		return ""
	}
	return p.audioCppPackageID
}
func (p *AudioCppASRTranscribePlan) AudioCppSelectedSourceRecordID() string {
	if p == nil {
		return ""
	}
	return p.audioCppSelectedSourceRecordID
}
func (p *AudioCppASRTranscribePlan) AudioCppRoot() string {
	if p == nil {
		return ""
	}
	return p.audioCppRoot
}
func (p *AudioCppASRTranscribePlan) AudioCppExecutablePath() string {
	if p == nil {
		return ""
	}
	return p.audioCppExecutablePath
}
func (p *AudioCppASRTranscribePlan) CUDA13DependencyID() string {
	if p == nil {
		return ""
	}
	return p.cuda13DependencyID
}
func (p *AudioCppASRTranscribePlan) CUDA13SelectedSourceRecordID() string {
	if p == nil {
		return ""
	}
	return p.cuda13SelectedSourceRecordID
}
func (p *AudioCppASRTranscribePlan) CUDA13Root() string {
	if p == nil {
		return ""
	}
	return p.cuda13Root
}
func (p *AudioCppASRTranscribePlan) StagingAudioPath() string {
	if p == nil {
		return ""
	}
	return p.stagingAudioPath
}
func (p *AudioCppASRTranscribePlan) StagingTextOutPath() string {
	if p == nil {
		return ""
	}
	return p.stagingTextOutPath
}

type AudioCppASRDriver struct{ spec audioCppASRSpec }

var (
	_ AudioCppASRTranscribeInvocationDriver = AudioCppASRDriver{}
	_ AudioCppSpeechRegisteredDriver        = AudioCppASRDriver{}
	_ RecipeCatalogDriver                   = AudioCppASRDriver{}
	_ CapabilityProfileProjector            = AudioCppASRDriver{}
	_ ModelAssetStructuredProbeDriver       = AudioCppASRDriver{}
)

func (d AudioCppASRDriver) DeclaredRecipes(capabilityContract string, identity Identity) []RecipeDescriptor {
	return audioCppDeclaredRecipes(capabilityContract, identity)
}
func (AudioCppASRDriver) ProbeModelAsset(input ModelAssetFormatProbeInput, source io.ReaderAt, size int64) ([]byte, error) {
	return probeAudioCppAssetFile(input, source, size)
}

func (d AudioCppASRDriver) ProjectCapabilityProfile(ctx ProfileContext) (*CapabilityProfileSpec, VerificationState, runtimev1.LocalCapabilityReason) {
	reg := d.registration()
	if contract := strings.TrimSpace(ctx.CapabilityContract); contract != "" && contract != AudioTranscribeContract {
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
	var langs []string
	supportsLangSel := false
	switch d.spec.languagePolicy {
	case audioCppLanguageFixed:
		if d.spec.fixedLanguage != "" {
			langs = []string{d.spec.fixedLanguage}
		}
	case audioCppLanguageAutoOnly:
		langs = []string{"auto"}
	default:
		langs = append([]string(nil), d.spec.forcedLanguages...)
		supportsLangSel = true
	}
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
		Speech: &SpeechCapabilityProfileSpec{
			SupportedAudioFormats:     []string{"wav"},
			SupportedLanguages:        langs,
			SupportsLanguageSelection: supportsLangSel,
			SupportsTimestamps:        false,
			SupportsDiarization:       false,
			SupportsLocalOnly:         true,
		},
	}
	normalized, err := NormalizeCapabilityProfileSpec(spec)
	if err != nil {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	state := VerificationStateUnverified
	if profileBindingsHaveVerifiedSlots(ctx.Bindings, AudioCppASRModelRequirementID) {
		state = VerificationStateVerified
	}
	return normalized, state, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (d AudioCppASRDriver) ImplementationSupportedFeatures(recipeID string) ([]string, runtimev1.LocalCapabilityReason) {
	if strings.TrimSpace(recipeID) != d.registration().RecipeID {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (AudioCppASRDriver) EffectiveRequestDefaults(string, *structpb.Struct) map[string]string {
	return nil
}

func (d AudioCppASRDriver) registration() AudioCppSpeechRegistration {
	return audioCppASRRegistration(d.spec)
}

func (d AudioCppASRDriver) AudioCppSpeechRegistration() AudioCppSpeechRegistration {
	return d.registration()
}

func (d AudioCppASRDriver) Interpret(input InterpretInput) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	return d.ProjectRecipe(input.RecipeID, input.PortableConfig, input.SupportedFeatures)
}

func (d AudioCppASRDriver) ProjectRecipe(recipeID string, options *structpb.Struct, features []string) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	if recipeID != d.registration().RecipeID || !emptySpeechPortableConfig(options) {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	if len(features) != 0 {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
	}
	label := d.spec.slotDisplayLabel
	if label == "" {
		label = d.spec.displayName + " GGUF"
	}
	return []*LocalCapabilityRequirement{audioCppSpeechRequirement(AudioCppASRModelRequirementID, LocalCapabilityRequirementRoleMain, "stt", d.spec.family, "stt_model", label)}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (d AudioCppASRDriver) ProjectModelAssetBinding(input ModelAssetBindingInput) (ModelAssetBindingProjection, runtimev1.LocalCapabilityReason) {
	if input.Requirement == nil || input.Requirement.GetRequirementId() != AudioCppASRModelRequirementID {
		return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	return projectAudioCppSpeechModelAsset(input, d.spec.family, runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_STT, "stt_model", d.ValidateBinding)
}

func (d AudioCppASRDriver) ValidateBinding(requirement *LocalCapabilityRequirement, binding *ModelAssetExactBinding, asset ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	if requirement == nil || binding == nil || requirement.GetRequirementId() != AudioCppASRModelRequirementID || binding.GetRequirementId() != AudioCppASRModelRequirementID || strings.TrimSpace(binding.GetVerifiedContentId()) == "" || asset.Kind != runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_STT || asset.Family != d.spec.family || asset.Engine != "audio-cpp" || !contains(asset.ArtifactRoles, "stt_model") {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	detected, ok := audioCppEmbeddedFamily(asset.FormatProbe)
	if !ok || detected != d.spec.family {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (d AudioCppASRDriver) ValidateCombination(requirements []*LocalCapabilityRequirement, bindings []*ModelAssetExactBinding, assets []ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	if len(requirements) != 1 || len(bindings) != 1 || len(assets) != 1 {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
	}
	return d.ValidateBinding(requirements[0], bindings[0], assets[0])
}

func (d AudioCppASRDriver) PlanAudioCppASRTranscription(input AudioCppASRTranscribeInvocationInput) (*AudioCppASRTranscribePlan, error) {
	registration := d.registration()
	if input.RecipeID != registration.RecipeID || !emptySpeechPortableConfig(input.PortableConfig) {
		return nil, invocationError(InvocationFailureInvalidConfig, fmt.Errorf("%s audio.cpp recipe is invalid", d.spec.displayName))
	}
	bindings, err := audioCppInvocationBindings(input.ExactBindings, d.spec.family, AudioCppASRModelRequirementID, false)
	if err != nil {
		return nil, err
	}
	backend, err := validateAudioCppSpeechRuntime(input.Runtime, d.spec.family, false)
	if err != nil {
		return nil, invocationError(InvocationFailureInvalidConfig, err)
	}
	request, args, err := d.asrRequestArgs(input.Request)
	if err != nil {
		return nil, err
	}
	mimeType := strings.ToLower(strings.TrimSpace(input.MIMEType))
	if mimeType != "audio/wav" && mimeType != "audio/wave" && mimeType != "audio/x-wav" {
		return nil, invocationError(InvocationFailureUnsupported, fmt.Errorf("audio.cpp ASR accepts only WAV input"))
	}
	if len(input.AudioBytes) == 0 || len(input.AudioBytes) > audioCppMaxTranscriptionWAVSize || !audioCppASRWAVSupported(input.AudioBytes) {
		return nil, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("audio.cpp ASR WAV input is invalid or unsupported"))
	}
	audioPath := strings.TrimSpace(input.StagingAudioPath)
	textPath := strings.TrimSpace(input.StagingTextOutPath)
	if !filepath.IsAbs(audioPath) || !strings.EqualFold(filepath.Ext(audioPath), ".wav") || !filepath.IsAbs(textPath) || !strings.EqualFold(filepath.Ext(textPath), ".txt") || strings.EqualFold(audioPath, textPath) {
		return nil, invocationError(InvocationFailureInvalidConfig, fmt.Errorf("audio.cpp ASR staging paths are invalid"))
	}
	main := bindings[AudioCppASRModelRequirementID]
	args = append([]string{"--task", "asr", "--family", d.spec.family, "--model", main.AbsolutePath, "--backend", backend, "--audio", audioPath, "--text-out", textPath}, args...)
	args = append(args, "--metrics")
	processKey := audioCppSpeechProcessKey(input.ExactBindings, input.Runtime, registration.Identity.DriverDialect)
	return &AudioCppASRTranscribePlan{
		processKey: processKey, loadoutID: strings.TrimSpace(input.LoadoutID), driverID: registration.Identity.DriverID,
		family: d.spec.family, modelAssetID: main.ModelAssetID, modelFiles: cloneInvocationExactBindings(input.ExactBindings),
		request: request, audioBytes: append([]byte(nil), input.AudioBytes...), mimeType: mimeType, cliArgs: args,
		audioCppPackageID: input.Runtime.Package.AudioCppPackageID, audioCppSelectedSourceRecordID: input.Runtime.Package.AudioCppSelectedSourceRecordID,
		audioCppRoot: filepath.Clean(input.Runtime.Package.AudioCppRoot), audioCppExecutablePath: filepath.Clean(input.Runtime.Package.AudioCppExecutablePath),
		cuda13DependencyID: input.Runtime.Package.CUDA13DependencyID, cuda13SelectedSourceRecordID: input.Runtime.Package.CUDA13SelectedSourceRecordID,
		cuda13Root:       cleanIfNonEmpty(input.Runtime.Package.CUDA13Root),
		stagingAudioPath: filepath.Clean(audioPath), stagingTextOutPath: filepath.Clean(textPath),
	}, nil
}

func (d AudioCppASRDriver) asrRequestArgs(value *runtimev1.SpeechTranscribeScenarioSpec) (*runtimev1.SpeechTranscribeScenarioSpec, []string, error) {
	request, _ := proto.Clone(value).(*runtimev1.SpeechTranscribeScenarioSpec)
	if request == nil {
		return nil, nil, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("audio.cpp ASR request is required"))
	}
	if requestMIME := strings.ToLower(strings.TrimSpace(request.GetMimeType())); requestMIME != "" && requestMIME != "audio/wav" && requestMIME != "audio/wave" && requestMIME != "audio/x-wav" {
		return nil, nil, invocationError(InvocationFailureUnsupported, fmt.Errorf("audio.cpp ASR accepts only WAV input"))
	}
	if request.GetTimestamps() || request.GetDiarization() || request.GetSpeakerCount() != 0 {
		return nil, nil, invocationError(InvocationFailureUnsupported, fmt.Errorf("audio.cpp ASR timestamps and diarization are not admitted by this dialect"))
	}
	if format := strings.ToLower(strings.TrimSpace(request.GetResponseFormat())); format != "" && format != "text" && format != "txt" {
		return nil, nil, invocationError(InvocationFailureUnsupported, fmt.Errorf("audio.cpp ASR supports only text responses"))
	}
	args := []string{}
	language := strings.TrimSpace(request.GetLanguage())
	switch d.spec.languagePolicy {
	case audioCppLanguageAutoOnly:
		if language != "" && !strings.EqualFold(language, "auto") {
			return nil, nil, invocationError(InvocationFailureUnsupported, fmt.Errorf("%s does not accept a forced language", d.spec.displayName))
		}
	case audioCppLanguageFixed:
		if language != "" && !strings.EqualFold(language, d.spec.fixedLanguage) {
			return nil, nil, invocationError(InvocationFailureUnsupported, fmt.Errorf("%s requires language %s", d.spec.displayName, d.spec.fixedLanguage))
		}
	default:
		if len(d.spec.forcedLanguages) > 0 && language != "" && !contains(d.spec.forcedLanguages, language) {
			return nil, nil, invocationError(InvocationFailureUnsupported, fmt.Errorf("%s language is unsupported", d.spec.displayName))
		}
		if language != "" {
			args = append(args, "--language", audioCppNativeLanguageToken(language, d.spec.languageTokens))
		}
	}
	prompt := strings.TrimSpace(request.GetPrompt())
	if prompt != "" {
		if utf8.RuneCountInString(prompt) > audioCppMaxRequestTextRunes {
			return nil, nil, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("%s transcription prompt exceeds the CLI input bound", d.spec.displayName))
		}
		if !d.spec.supportsPrompt {
			return nil, nil, invocationError(InvocationFailureUnsupported, fmt.Errorf("%s does not support a transcription prompt", d.spec.displayName))
		}
		args = append(args, "--text", prompt)
	}
	if d.spec.fixedChunkMode != "" {
		args = append(args, "--audio-chunk-mode", d.spec.fixedChunkMode)
	}
	return request, args, nil
}
