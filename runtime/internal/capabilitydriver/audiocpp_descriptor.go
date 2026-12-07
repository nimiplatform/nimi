// @nimi-authority: rule.nimi.runtime.local-compute.r073
// @nimi-authority: rule.nimi.runtime.model-catalog.r030
// @nimi-authority: rule.nimi.runtime.local-compute.r100
// @nimi-authority: rule.nimi.runtime.local-compute.audio-cpp-speech-slot-dialects
// @nimi-authority: rule.nimi.runtime.local-compute.audio-cpp-package
// @nimi-authority: rule.nimi.runtime.ai-provider.r109
// @nimi-authority: definition.nimi.runtime.ai-provider.multimodal-provider-plane

package capabilitydriver

import (
	"bytes"
	"crypto/sha256"
	_ "embed"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"unicode"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/ggufmeta"
	"google.golang.org/protobuf/types/known/structpb"
	"gopkg.in/yaml.v3"
)

//go:embed descriptors/audiocpp.yaml
var embeddedAudioCppYAML []byte

const (
	// AudioCppWireDialect is the canonical single-primitive wire dialect ID for
	// all audio.cpp CLI capabilities (D-12).
	AudioCppWireDialect         = "audiocpp.cli"
	AudioCppMusicPackageVersion = "0.9.6"

	AudioCppTTSModelRequirementID        = "tts.model"
	AudioCppTTSCodecRequirementID        = "codec.model"
	AudioCppASRModelRequirementID        = "stt.model"
	AudioCppESpeakDependencyID           = "espeak-ng-windows-amd64"
	AudioCppReferenceVoicePrefix         = "audiocpp-reference-v1:"
	AudioCppQwen3TTSBaseImplementationID = "local.audio.synthesize.qwen3-tts-base.audio-cpp"
	audioCppEmbeddedFamilyKey            = "audiocpp.model_spec.family"
	audioCppEmbeddedSpecKey              = "audiocpp.model_spec.json"
	audioCppEmbeddedSpecVersionKey       = "audiocpp.model_spec.version"
	audioCppGGUFProbeSchema              = "audiocpp-gguf-probe/v1"
	audioCppSpeechExpectedBits           = 16
	audioCppMaxReferenceTextBytes        = 8 << 10
	audioCppMaxRequestTextRunes          = 8192
	audioCppMaxReferenceTextRunes        = 4096
	audioCppMaxTranscriptionWAVSize      = 512 << 20
	audioCppPresetNoArgument             = "@none"

	AudioCppWindowsCUDA13PackageID    = "audio-cpp-0.9.6-windows-amd64-cuda13.3"
	AudioCppCUDA13RuntimeDependencyID = "nvidia-cuda13-user-space-runtime"
	AudioCppMacOSPackageID            = "audio-cpp-0.9.6-darwin-arm64-cpu-metal"

	Qwen3TTSAudioCppImplementationID   = "local.audio.synthesize.qwen3-tts.audio-cpp"
	Qwen3TTSAudioCppDriverID           = "nimi.runtime.driver.audio-cpp.qwen3-tts"
	Qwen3TTSAudioCppDriverDialect      = "audio.cpp/qwen3-tts-customvoice/audio-synthesize/v1"
	Qwen3TTSAudioCppRecipeID           = "qwen3-tts-customvoice.audio-cpp.v1"
	Qwen3TTSAudioCppModelRequirementID = "tts.model"
	Qwen3TTSAudioCppModelRelativePath  = "Qwen3-TTS-12Hz-1.7B-CustomVoice-GGUF/qwen3-tts-12hz-1.7b-customvoice-q8_0.gguf"
	Qwen3TTSAudioCppModelSizeBytes     = int64(2817044064)
	Qwen3TTSAudioCppPresetVoiceVivian  = "Vivian"
	qwen3TTSAudioCppExpectedSampleRate = 24000
	qwen3TTSAudioCppExpectedChannels   = 1
	qwen3TTSAudioCppExpectedBits       = 16

	MiniMaxMusic3ImplementationID   = "local.music.generate.minimax-music3.audio-cpp"
	MiniMaxMusic3DriverID           = "nimi.runtime.driver.audio-cpp.minimax-music3"
	MiniMaxMusic3DriverDialect      = "audio.cpp/minimax-music3/music-generate/v1"
	MiniMaxMusic3CapabilityContract = "music.generate"
	MiniMaxMusic3RecipeID           = "minimax-music3.audio-cpp.v1"
	MiniMaxMusic3RequirementID      = "music.bundle"
	MiniMaxMusic3AudioCppPackageID  = AudioCppWindowsCUDA13PackageID
	MiniMaxMusic3CUDA13DependencyID = AudioCppCUDA13RuntimeDependencyID

	YuE2ImplementationID = "local.music.generate.yue2.audio-cpp"
	YuE2DriverID         = "nimi.runtime.driver.audio-cpp.yue2"
	YuE2DriverDialect    = "audio.cpp/yue2/music-generate/v1"
	YuE2RecipeID         = "yue2.audio-cpp.v1"
	YuE2RequirementID    = "music.bundle"

	HTDemucsImplementationID   = "local.audio.separate.htdemucs.audio-cpp"
	HTDemucsDriverID           = "nimi.runtime.driver.audio-cpp.htdemucs"
	HTDemucsDriverDialect      = "audio.cpp/htdemucs/audio-separate/v1"
	HTDemucsRecipeID           = "htdemucs.audio-cpp.v1"
	HTDemucsModelRequirementID = "separation.model"
	HTDemucsModelBytes         = int64(61940768)
	HTDemucsRequiredRateHz     = 44100

	MusicTranscribeCapabilityContract = "music.transcribe"
	SheetSage2ImplementationID        = "local.music.transcribe.sheetsage2.audio-cpp"
	SheetSage2DriverID                = "nimi.runtime.driver.audio-cpp.sheetsage2"
	SheetSage2DriverDialect           = "audio.cpp/sheetsage2/music-transcribe/v1"
	SheetSage2RecipeID                = "sheetsage2.audio-cpp.v1"
	SheetSage2RequirementID           = "music.model"
	SheetSage2ModelBytes              = int64(2708224512)

	VoiceConvertCapabilityContract = "audio.voice.convert"
	VeVo2ImplementationID          = "local.audio.voice.convert.vevo2.audio-cpp"
	VeVo2DriverID                  = "nimi.runtime.driver.audio-cpp.vevo2"
	VeVo2DriverDialect             = "audio.cpp/vevo2/voice-convert/v1"
	VeVo2RecipeID                  = "vevo2.audio-cpp.v1"
	VeVo2RequirementID             = "voice.model"
	VeVo2ModelBytes                = int64(3242124800)

	SeedVCImplementationID = "local.audio.voice.convert.seed-vc.audio-cpp"
	SeedVCDriverID         = "nimi.runtime.driver.audio-cpp.seed-vc"
	SeedVCDriverDialect    = "audio.cpp/seed-vc/voice-convert/v1"
	SeedVCRecipeID         = "seed-vc.v1-svc.audio-cpp.v1"
	SeedVCRequirementID    = "voice.model"
)

type audioCppReferencePolicy uint8

const (
	audioCppReferenceForbidden audioCppReferencePolicy = iota
	audioCppReferenceOptional
	audioCppReferenceRequired
)

type audioCppLanguagePolicy uint8

const (
	audioCppLanguageAny audioCppLanguagePolicy = iota
	audioCppLanguageAutoOnly
	audioCppLanguageFixed
)

// YAML descriptor structs loaded from descriptors/audiocpp.yaml.
type audioCppDescriptorDocument struct {
	SchemaVersion            int                           `yaml:"schema_version"`
	PrimitiveID              string                        `yaml:"primitive_id"`
	WireDialect              string                        `yaml:"wire_dialect"`
	MinFloat32PackageVersion string                        `yaml:"min_float32_package_version"`
	SupportedBackends        []string                      `yaml:"supported_backends"`
	LanguageTokenTables      map[string]map[string]string  `yaml:"language_token_tables"`
	TTSFamilies              []audioCppTTSYAMLSpec         `yaml:"tts_families"`
	ASRFamilies              []audioCppASRYAMLSpec         `yaml:"asr_families"`
	SpecializedFamilies      []audioCppSpecializedYAMLSpec `yaml:"specialized_families"`
}

type audioCppTTSYAMLSpec struct {
	Family                      string   `yaml:"family"`
	ImplementationID            string   `yaml:"implementation_id,omitempty"`
	DisplayName                 string   `yaml:"display_name"`
	RecipeTitle                 string   `yaml:"recipe_title"`
	ReferenceRecipeTitle        string   `yaml:"reference_recipe_title,omitempty"`
	SlotDisplayLabel            string   `yaml:"slot_display_label"`
	DialectVersion              int      `yaml:"dialect_version,omitempty"`
	CLITask                     string   `yaml:"cli_task"`
	ReferenceTask               string   `yaml:"reference_task,omitempty"`
	ReferencePolicy             string   `yaml:"reference_policy"`
	ReferenceTextRequired       bool     `yaml:"reference_text_required,omitempty"`
	ReferenceArgument           string   `yaml:"reference_argument,omitempty"`
	PresetArgument              string   `yaml:"preset_argument,omitempty"`
	DefaultPreset               string   `yaml:"default_preset,omitempty"`
	PresetVoices                []string `yaml:"preset_voices,omitempty"`
	PresetVoiceLanguages        []string `yaml:"preset_voice_languages,omitempty"`
	SupportsEmotion             bool     `yaml:"supports_emotion,omitempty"`
	EmotionValues               []string `yaml:"emotion_values,omitempty"`
	SpeakingRateOption          string   `yaml:"speaking_rate_option,omitempty"`
	SpeakingRateMin             float32  `yaml:"speaking_rate_min,omitempty"`
	SpeakingRateMax             float32  `yaml:"speaking_rate_max,omitempty"`
	RequiresCodec               bool     `yaml:"requires_codec,omitempty"`
	RequiresESpeak              bool     `yaml:"requires_espeak,omitempty"`
	TextPrefix                  string   `yaml:"text_prefix,omitempty"`
	ModelUsesStandaloneDITEntry bool     `yaml:"model_uses_standalone_dit_entry,omitempty"`
	RequiredFiles               []string `yaml:"required_files,omitempty"`
	RequiredGGUFPrefixes        []string `yaml:"required_gguf_prefixes,omitempty"`
	Languages                   []string `yaml:"languages,omitempty"`
	LanguageTokenTable          string   `yaml:"language_token_table,omitempty"`
	NoLanguageArgument          bool     `yaml:"no_language_argument,omitempty"`
	EmbeddedPresetVoices        bool     `yaml:"embedded_preset_voices,omitempty"`
	ReferenceMinSeconds         float64  `yaml:"reference_min_seconds,omitempty"`
	ReferenceMaxSeconds         float64  `yaml:"reference_max_seconds,omitempty"`
}

type audioCppASRYAMLSpec struct {
	Family             string   `yaml:"family"`
	DisplayName        string   `yaml:"display_name"`
	RecipeTitle        string   `yaml:"recipe_title"`
	SlotDisplayLabel   string   `yaml:"slot_display_label"`
	LanguagePolicy     string   `yaml:"language_policy"`
	FixedLanguage      string   `yaml:"fixed_language,omitempty"`
	ForcedLanguages    []string `yaml:"forced_languages,omitempty"`
	LanguageTokenTable string   `yaml:"language_token_table,omitempty"`
	SupportsPrompt     bool     `yaml:"supports_prompt,omitempty"`
	FixedChunkMode     string   `yaml:"fixed_chunk_mode,omitempty"`
}

type audioCppSpecializedYAMLSpec struct {
	ID                     string   `yaml:"id"`
	CapabilityContract     string   `yaml:"capability_contract"`
	RecipeID               string   `yaml:"recipe_id"`
	RecipeRevision         string   `yaml:"recipe_revision"`
	Title                  string   `yaml:"title"`
	ImplementationID       string   `yaml:"implementation_id"`
	DriverID               string   `yaml:"driver_id"`
	DriverDialect          string   `yaml:"driver_dialect"`
	Family                 string   `yaml:"family"`
	ModelFamily            string   `yaml:"model_family"`
	CLITask                string   `yaml:"cli_task"`
	TaskRoute              string   `yaml:"task_route,omitempty"`
	SlotID                 string   `yaml:"slot_id"`
	SlotDisplayLabel       string   `yaml:"slot_display_label"`
	ResourceKind           string   `yaml:"resource_kind"`
	ArtifactRole           string   `yaml:"artifact_role"`
	Format                 string   `yaml:"format"`
	RequiresFloat32Version bool     `yaml:"requires_float32_version,omitempty"`
	SupportedPlatforms     []string `yaml:"supported_platforms,omitempty"`
	DefaultPreset          string   `yaml:"default_preset,omitempty"`
	PresetVoices           []string `yaml:"preset_voices,omitempty"`
	Languages              []string `yaml:"languages,omitempty"`
	LanguageTokenTable     string   `yaml:"language_token_table,omitempty"`
	MaxDurationSeconds     int      `yaml:"max_duration_seconds,omitempty"`
	DefaultDurationSeconds int      `yaml:"default_duration_seconds,omitempty"`
	MaxTargetSeconds       int      `yaml:"max_target_seconds,omitempty"`
	ExpectedSampleRate     int      `yaml:"expected_sample_rate,omitempty"`
	ExpectedChannels       int      `yaml:"expected_channels,omitempty"`
	ExpectedBitsPerSample  int      `yaml:"expected_bits_per_sample,omitempty"`
	RequiredFiles          []string `yaml:"required_files,omitempty"`
	RequiredGGUFPrefixes   []string `yaml:"required_gguf_prefixes,omitempty"`
}

type audioCppTTSSpec struct {
	family                      string
	implementationID            string
	displayName                 string
	recipeTitle                 string
	referenceRecipeTitle        string
	slotDisplayLabel            string
	dialectVersion              int
	cliTask                     string
	referenceTask               string
	referencePolicy             audioCppReferencePolicy
	referenceTextRequired       bool
	referenceArgument           string
	presetArgument              string
	defaultPreset               string
	presetVoices                []SpeechPresetVoice
	supportsEmotion             bool
	emotionValues               []string
	speakingRateOption          string
	speakingRateMin             float32
	speakingRateMax             float32
	requiresCodec               bool
	requiresESpeak              bool
	textPrefix                  string
	modelUsesStandaloneDITEntry bool
	requiredFiles               []string
	requiredGGUFPrefixes        []string
	languages                   []string
	languageTokens              map[string]string
	noLanguageArgument          bool
	embeddedPresetVoices        bool
	referenceMinSeconds         float64
	referenceMaxSeconds         float64
}

type audioCppASRSpec struct {
	family           string
	displayName      string
	recipeTitle      string
	slotDisplayLabel string
	languagePolicy   audioCppLanguagePolicy
	fixedLanguage    string
	forcedLanguages  []string
	languageTokens   map[string]string
	supportsPrompt   bool
	fixedChunkMode   string
}

type audioCppDescriptorTable struct {
	primitiveID              string
	wireDialect              string
	minFloat32PackageVersion string
	supportedBackends        []string
	languageTokenTables      map[string]map[string]string
	ttsSpecs                 []audioCppTTSSpec
	ttsByFamily              map[string]audioCppTTSSpec
	asrSpecs                 []audioCppASRSpec
	asrByFamily              map[string]audioCppASRSpec
	specializedSpecs         []audioCppSpecializedYAMLSpec
	specializedByID          map[string]audioCppSpecializedYAMLSpec
	specializedByRecipe      map[string]audioCppSpecializedYAMLSpec
	allRecipes               []RecipeDescriptor
	recipesByID              map[string]RecipeDescriptor
}

var (
	audioCppDescriptorOnce   sync.Once
	audioCppDescriptorCached audioCppDescriptorTable
	audioCppDescriptorErr    error
)

func loadAudioCppDescriptorTable() audioCppDescriptorTable {
	audioCppDescriptorOnce.Do(func() {
		audioCppDescriptorCached, audioCppDescriptorErr = parseAudioCppDescriptorYAML(embeddedAudioCppYAML)
	})
	if audioCppDescriptorErr != nil {
		panic(fmt.Sprintf("load embedded descriptors/audiocpp.yaml: %v", audioCppDescriptorErr))
	}
	return audioCppDescriptorCached
}

func parseAudioCppDescriptorYAML(raw []byte) (audioCppDescriptorTable, error) {
	if len(bytes.TrimSpace(raw)) == 0 {
		return audioCppDescriptorTable{}, fmt.Errorf("audiocpp descriptor YAML is empty")
	}
	var doc audioCppDescriptorDocument
	decoder := yaml.NewDecoder(bytes.NewReader(raw))
	decoder.KnownFields(true)
	if err := decoder.Decode(&doc); err != nil {
		return audioCppDescriptorTable{}, fmt.Errorf("decode audiocpp descriptor YAML: %w", err)
	}
	if doc.SchemaVersion != 1 {
		return audioCppDescriptorTable{}, fmt.Errorf("unsupported audiocpp descriptor schema_version %d", doc.SchemaVersion)
	}
	if strings.TrimSpace(doc.PrimitiveID) == "" || strings.TrimSpace(doc.WireDialect) != AudioCppWireDialect {
		return audioCppDescriptorTable{}, fmt.Errorf("audiocpp descriptor primitive_id and wire_dialect %q are required", AudioCppWireDialect)
	}
	table := audioCppDescriptorTable{
		primitiveID:              strings.TrimSpace(doc.PrimitiveID),
		wireDialect:              strings.TrimSpace(doc.WireDialect),
		minFloat32PackageVersion: strings.TrimSpace(doc.MinFloat32PackageVersion),
		supportedBackends:        append([]string(nil), doc.SupportedBackends...),
		languageTokenTables:      make(map[string]map[string]string, len(doc.LanguageTokenTables)),
		ttsSpecs:                 make([]audioCppTTSSpec, 0, len(doc.TTSFamilies)),
		ttsByFamily:              make(map[string]audioCppTTSSpec, len(doc.TTSFamilies)),
		asrSpecs:                 make([]audioCppASRSpec, 0, len(doc.ASRFamilies)),
		asrByFamily:              make(map[string]audioCppASRSpec, len(doc.ASRFamilies)),
		specializedSpecs:         make([]audioCppSpecializedYAMLSpec, 0, len(doc.SpecializedFamilies)),
		specializedByID:          make(map[string]audioCppSpecializedYAMLSpec, len(doc.SpecializedFamilies)),
		specializedByRecipe:      make(map[string]audioCppSpecializedYAMLSpec, len(doc.SpecializedFamilies)),
		recipesByID:              make(map[string]RecipeDescriptor),
	}
	for tableName, entries := range doc.LanguageTokenTables {
		cloned := make(map[string]string, len(entries))
		for k, v := range entries {
			cloned[k] = v
		}
		table.languageTokenTables[tableName] = cloned
	}
	for _, rawTTS := range doc.TTSFamilies {
		policy, err := parseAudioCppReferencePolicy(rawTTS.ReferencePolicy)
		if err != nil {
			return audioCppDescriptorTable{}, fmt.Errorf("tts family %q: %w", rawTTS.Family, err)
		}
		dialectVersion := rawTTS.DialectVersion
		if dialectVersion == 0 {
			dialectVersion = 2
		}
		var langTokens map[string]string
		if rawTTS.LanguageTokenTable != "" {
			var ok bool
			langTokens, ok = table.languageTokenTables[rawTTS.LanguageTokenTable]
			if !ok {
				return audioCppDescriptorTable{}, fmt.Errorf("tts family %q references unknown language_token_table %q", rawTTS.Family, rawTTS.LanguageTokenTable)
			}
		}
		spec := audioCppTTSSpec{
			family:                      strings.TrimSpace(rawTTS.Family),
			implementationID:            strings.TrimSpace(rawTTS.ImplementationID),
			displayName:                 strings.TrimSpace(rawTTS.DisplayName),
			recipeTitle:                 strings.TrimSpace(rawTTS.RecipeTitle),
			referenceRecipeTitle:        strings.TrimSpace(rawTTS.ReferenceRecipeTitle),
			slotDisplayLabel:            strings.TrimSpace(rawTTS.SlotDisplayLabel),
			dialectVersion:              dialectVersion,
			cliTask:                     strings.TrimSpace(rawTTS.CLITask),
			referenceTask:               strings.TrimSpace(rawTTS.ReferenceTask),
			referencePolicy:             policy,
			referenceTextRequired:       rawTTS.ReferenceTextRequired,
			referenceArgument:           strings.TrimSpace(rawTTS.ReferenceArgument),
			presetArgument:              strings.TrimSpace(rawTTS.PresetArgument),
			defaultPreset:               strings.TrimSpace(rawTTS.DefaultPreset),
			presetVoices:                audioCppPresetVoices(rawTTS.PresetVoices, rawTTS.PresetVoiceLanguages),
			supportsEmotion:             rawTTS.SupportsEmotion,
			emotionValues:               append([]string(nil), rawTTS.EmotionValues...),
			speakingRateOption:          strings.TrimSpace(rawTTS.SpeakingRateOption),
			speakingRateMin:             rawTTS.SpeakingRateMin,
			speakingRateMax:             rawTTS.SpeakingRateMax,
			requiresCodec:               rawTTS.RequiresCodec,
			requiresESpeak:              rawTTS.RequiresESpeak,
			textPrefix:                  rawTTS.TextPrefix,
			modelUsesStandaloneDITEntry: rawTTS.ModelUsesStandaloneDITEntry,
			requiredFiles:               append([]string(nil), rawTTS.RequiredFiles...),
			requiredGGUFPrefixes:        append([]string(nil), rawTTS.RequiredGGUFPrefixes...),
			languages:                   append([]string(nil), rawTTS.Languages...),
			languageTokens:              langTokens,
			noLanguageArgument:          rawTTS.NoLanguageArgument,
			embeddedPresetVoices:        rawTTS.EmbeddedPresetVoices,
			referenceMinSeconds:         rawTTS.ReferenceMinSeconds,
			referenceMaxSeconds:         rawTTS.ReferenceMaxSeconds,
		}
		if spec.family == "" || spec.displayName == "" || spec.cliTask == "" {
			return audioCppDescriptorTable{}, fmt.Errorf("tts family entry missing required fields: %+v", rawTTS)
		}
		if _, dup := table.ttsByFamily[spec.family]; dup {
			return audioCppDescriptorTable{}, fmt.Errorf("duplicate tts family %q", spec.family)
		}
		table.ttsSpecs = append(table.ttsSpecs, spec)
		table.ttsByFamily[spec.family] = spec
	}
	for _, rawASR := range doc.ASRFamilies {
		policy, err := parseAudioCppLanguagePolicy(rawASR.LanguagePolicy)
		if err != nil {
			return audioCppDescriptorTable{}, fmt.Errorf("asr family %q: %w", rawASR.Family, err)
		}
		var langTokens map[string]string
		if rawASR.LanguageTokenTable != "" {
			var ok bool
			langTokens, ok = table.languageTokenTables[rawASR.LanguageTokenTable]
			if !ok {
				return audioCppDescriptorTable{}, fmt.Errorf("asr family %q references unknown language_token_table %q", rawASR.Family, rawASR.LanguageTokenTable)
			}
		}
		spec := audioCppASRSpec{
			family:           strings.TrimSpace(rawASR.Family),
			displayName:      strings.TrimSpace(rawASR.DisplayName),
			recipeTitle:      strings.TrimSpace(rawASR.RecipeTitle),
			slotDisplayLabel: strings.TrimSpace(rawASR.SlotDisplayLabel),
			languagePolicy:   policy,
			fixedLanguage:    strings.TrimSpace(rawASR.FixedLanguage),
			forcedLanguages:  append([]string(nil), rawASR.ForcedLanguages...),
			languageTokens:   langTokens,
			supportsPrompt:   rawASR.SupportsPrompt,
			fixedChunkMode:   strings.TrimSpace(rawASR.FixedChunkMode),
		}
		if spec.family == "" || spec.displayName == "" {
			return audioCppDescriptorTable{}, fmt.Errorf("asr family entry missing required fields: %+v", rawASR)
		}
		if _, dup := table.asrByFamily[spec.family]; dup {
			return audioCppDescriptorTable{}, fmt.Errorf("duplicate asr family %q", spec.family)
		}
		table.asrSpecs = append(table.asrSpecs, spec)
		table.asrByFamily[spec.family] = spec
	}
	for _, spec := range doc.SpecializedFamilies {
		if spec.ID == "" || spec.RecipeID == "" || spec.CapabilityContract == "" || spec.ImplementationID == "" || spec.DriverID == "" || spec.DriverDialect == "" {
			return audioCppDescriptorTable{}, fmt.Errorf("specialized family %q missing required fields", spec.ID)
		}
		if _, dup := table.specializedByID[spec.ID]; dup {
			return audioCppDescriptorTable{}, fmt.Errorf("duplicate specialized family %q", spec.ID)
		}
		if spec.RecipeRevision == "" {
			spec.RecipeRevision = "1"
		}
		table.specializedSpecs = append(table.specializedSpecs, spec)
		table.specializedByID[spec.ID] = spec
		table.specializedByRecipe[spec.RecipeID] = spec
	}
	// Precompute canonical RecipeDescriptors for all 70 recipes.
	addRecipe := func(desc RecipeDescriptor) error {
		if _, dup := table.recipesByID[desc.RecipeID]; dup {
			return fmt.Errorf("duplicate audiocpp recipe_id %q", desc.RecipeID)
		}
		table.allRecipes = append(table.allRecipes, desc)
		table.recipesByID[desc.RecipeID] = desc
		return nil
	}
	for _, spec := range table.ttsSpecs {
		reg := audioCppTTSRegistration(spec)
		slots := map[string]string{AudioCppTTSModelRequirementID: spec.slotDisplayLabel}
		if spec.requiresCodec {
			slots[AudioCppTTSCodecRequirementID] = "MioCodec v2 GGUF"
		}
		if err := addRecipe(RecipeDescriptor{
			RecipeID:           reg.RecipeID,
			RecipeRevision:     "1",
			Title:              spec.recipeTitle,
			CapabilityContract: reg.CapabilityContract,
			Identity:           reg.Identity,
			SlotDisplayLabels:  slots,
		}); err != nil {
			return audioCppDescriptorTable{}, err
		}
		if spec.referencePolicy != audioCppReferenceForbidden {
			refReg := audioCppReferenceVoiceRegistration(spec)
			if err := addRecipe(RecipeDescriptor{
				RecipeID:           refReg.RecipeID,
				RecipeRevision:     "1",
				Title:              spec.referenceRecipeTitle,
				CapabilityContract: refReg.CapabilityContract,
				Identity:           refReg.Identity,
				SupportedFeatures:  []string{"input.audio"},
				SlotDisplayLabels:  map[string]string{AudioCppTTSModelRequirementID: spec.slotDisplayLabel},
			}); err != nil {
				return audioCppDescriptorTable{}, err
			}
		}
	}
	for _, spec := range table.asrSpecs {
		reg := audioCppASRRegistration(spec)
		if err := addRecipe(RecipeDescriptor{
			RecipeID:           reg.RecipeID,
			RecipeRevision:     "1",
			Title:              spec.recipeTitle,
			CapabilityContract: reg.CapabilityContract,
			Identity:           reg.Identity,
			SlotDisplayLabels:  map[string]string{AudioCppASRModelRequirementID: spec.slotDisplayLabel},
		}); err != nil {
			return audioCppDescriptorTable{}, err
		}
	}
	for _, spec := range table.specializedSpecs {
		if err := addRecipe(RecipeDescriptor{
			RecipeID:           spec.RecipeID,
			RecipeRevision:     spec.RecipeRevision,
			Title:              spec.Title,
			CapabilityContract: spec.CapabilityContract,
			Identity: Identity{
				ImplementationID: spec.ImplementationID,
				DriverID:         spec.DriverID,
				DriverDialect:    spec.DriverDialect,
			},
			SlotDisplayLabels: map[string]string{spec.SlotID: spec.SlotDisplayLabel},
		}); err != nil {
			return audioCppDescriptorTable{}, err
		}
	}
	return table, nil
}

func parseAudioCppReferencePolicy(raw string) (audioCppReferencePolicy, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "forbidden":
		return audioCppReferenceForbidden, nil
	case "optional":
		return audioCppReferenceOptional, nil
	case "required":
		return audioCppReferenceRequired, nil
	default:
		return 0, fmt.Errorf("invalid reference_policy %q", raw)
	}
}

func parseAudioCppLanguagePolicy(raw string) (audioCppLanguagePolicy, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "", "any":
		return audioCppLanguageAny, nil
	case "auto_only":
		return audioCppLanguageAutoOnly, nil
	case "fixed":
		return audioCppLanguageFixed, nil
	default:
		return 0, fmt.Errorf("invalid language_policy %q", raw)
	}
}

func audioCppPresetVoices(ids []string, languages []string) []SpeechPresetVoice {
	if len(ids) == 0 {
		return nil
	}
	voices := make([]SpeechPresetVoice, 0, len(ids))
	for _, id := range ids {
		voices = append(voices, SpeechPresetVoice{VoiceID: id, Name: id, SupportedLangs: append([]string(nil), languages...)})
	}
	return voices
}

// -----------------------------------------------------------------------------
// Bounded GGUF KV & audiocpp.model_spec.json Inspection
// -----------------------------------------------------------------------------

type audioCppGGUFProbe struct {
	Schema                 string   `json:"schema"`
	GGUFVersion            uint32   `json:"ggufVersion"`
	Architecture           string   `json:"architecture,omitempty"`
	Name                   string   `json:"name,omitempty"`
	Family                 string   `json:"family,omitempty"`
	SpecVersion            uint64   `json:"specVersion,omitempty"`
	HasModelSpec           bool     `json:"hasModelSpec,omitempty"`
	ModelSpecValid         bool     `json:"modelSpecValid,omitempty"`
	PresetVoices           []string `json:"presetVoices,omitempty"`
	DefaultPresetVoice     string   `json:"defaultPresetVoice,omitempty"`
	Languages              []string `json:"languages,omitempty"`
	SupportsReferenceAudio bool     `json:"supportsReferenceAudio,omitempty"`
}

type audioCppModelSpecPayload struct {
	SchemaVersion int    `json:"schema_version"`
	Family        string `json:"family"`
	Options       struct {
		Request []struct {
			Name    string          `json:"name"`
			Type    string          `json:"type"`
			Values  []string        `json:"values"`
			Default json.RawMessage `json:"default"`
		} `json:"request"`
	} `json:"options"`
}

func parseAudioCppModelSpecJSON(raw string, expectedFamily string) (family string, voices []SpeechPresetVoice, defaultID string, languages []string, supportsRef bool, err error) {
	var spec audioCppModelSpecPayload
	if err := json.Unmarshal([]byte(raw), &spec); err != nil || spec.SchemaVersion != 1 {
		return "", nil, "", nil, false, fmt.Errorf("embedded audio.cpp model_spec JSON is invalid")
	}
	family = strings.TrimSpace(spec.Family)
	if family == "" || (expectedFamily != "" && family != expectedFamily) {
		return "", nil, "", nil, false, fmt.Errorf("embedded audio.cpp model_spec family mismatch")
	}
	for _, option := range spec.Options.Request {
		switch option.Name {
		case "voice_id":
			if voices != nil || option.Type != "enum" || len(option.Values) == 0 || len(option.Values) > 512 || json.Unmarshal(option.Default, &defaultID) != nil {
				return "", nil, "", nil, false, fmt.Errorf("embedded audio.cpp voice enum is invalid")
			}
			seen := make(map[string]bool, len(option.Values))
			for _, id := range option.Values {
				if id == "" || len(id) > 128 || id != strings.TrimSpace(id) || strings.IndexFunc(id, unicode.IsControl) >= 0 || seen[id] {
					return "", nil, "", nil, false, fmt.Errorf("embedded audio.cpp voice id is invalid")
				}
				seen[id] = true
				voices = append(voices, SpeechPresetVoice{VoiceID: id, Name: id})
			}
			if !seen[defaultID] {
				return "", nil, "", nil, false, fmt.Errorf("embedded audio.cpp default voice is not declared")
			}
		case "language":
			if option.Type == "enum" && len(option.Values) > 0 && len(option.Values) <= 256 {
				for _, lang := range option.Values {
					lang = strings.TrimSpace(lang)
					if lang != "" && len(lang) <= 64 && strings.IndexFunc(lang, unicode.IsControl) < 0 {
						languages = append(languages, lang)
					}
				}
			}
		case "voice_ref", "reference_audio", "target_voice", "voice_samples":
			supportsRef = true
		}
	}
	return family, voices, defaultID, languages, supportsRef, nil
}

func audioCppPresetSpec(reader io.ReadSeeker, family string) ([]SpeechPresetVoice, string, error) {
	summary, err := ggufmeta.InspectMetadataUntilString(reader, audioCppEmbeddedSpecKey)
	if err != nil {
		return nil, "", fmt.Errorf("read embedded audio.cpp voice spec: %w", err)
	}
	raw, ok := summary.StringValue(audioCppEmbeddedSpecKey)
	version, versionOK := summary.Uint64Value(audioCppEmbeddedSpecVersionKey)
	if !ok || !versionOK || version != 1 {
		return nil, "", fmt.Errorf("embedded audio.cpp voice spec is missing")
	}
	_, voices, defaultID, _, _, err := parseAudioCppModelSpecJSON(raw, family)
	if err != nil {
		return nil, "", err
	}
	if len(voices) == 0 {
		return nil, "", fmt.Errorf("embedded audio.cpp package has no preset voices")
	}
	return voices, defaultID, nil
}

func audioCppPresetProbeValid(probe []byte, family string) bool {
	if decoded, ok := decodeAudioCppGGUFProbeJSON(probe); ok {
		return decoded.HasModelSpec && decoded.ModelSpecValid && decoded.Family == family && len(decoded.PresetVoices) > 0 && decoded.DefaultPresetVoice != ""
	}
	_, _, err := audioCppPresetSpec(bytes.NewReader(probe), family)
	return err == nil
}

func probeAudioCppGGUFStream(source io.ReaderAt, size int64) ([]byte, error) {
	reader, err := newGGUFProbeReader(source, size, MaxDriverAssetFormatProbeBytes)
	if err != nil {
		return nil, err
	}
	summary, err := ggufmeta.InspectMetadata(reader)
	if failure := reader.actualFailure(); failure != nil {
		return nil, failure
	}
	if err != nil {
		return nil, fmt.Errorf("inspect audio.cpp GGUF metadata: %w", err)
	}
	facts := extractAudioCppGGUFProbeFacts(summary)
	encoded, err := json.Marshal(facts)
	if err != nil {
		return nil, err
	}
	if len(encoded) > MaxAssetFormatProbeBytes {
		return nil, fmt.Errorf("audio.cpp GGUF probe exceeds bound")
	}
	return encoded, nil
}

func extractAudioCppGGUFProbeFacts(summary ggufmeta.Summary) audioCppGGUFProbe {
	facts := audioCppGGUFProbe{
		Schema:      audioCppGGUFProbeSchema,
		GGUFVersion: summary.Version,
	}
	if arch, ok := summary.StringValue("general.architecture"); ok {
		facts.Architecture = strings.TrimSpace(arch)
	}
	if name, ok := summary.StringValue("general.name"); ok {
		facts.Name = strings.TrimSpace(name)
	}
	if fam, ok := summary.StringValue(audioCppEmbeddedFamilyKey); ok {
		facts.Family = strings.TrimSpace(fam)
	}
	if ver, ok := summary.Uint64Value(audioCppEmbeddedSpecVersionKey); ok {
		facts.SpecVersion = ver
	}
	if rawSpec, ok := summary.StringValue(audioCppEmbeddedSpecKey); ok {
		facts.HasModelSpec = true
		if facts.SpecVersion == 0 || facts.SpecVersion == 1 {
			expectedFamily := facts.Family
			specFamily, voices, defaultID, languages, supportsRef, err := parseAudioCppModelSpecJSON(rawSpec, expectedFamily)
			if err == nil {
				facts.ModelSpecValid = true
				if facts.Family == "" {
					facts.Family = specFamily
				}
				if len(voices) > 0 {
					facts.PresetVoices = make([]string, len(voices))
					for i, v := range voices {
						facts.PresetVoices[i] = v.VoiceID
					}
					facts.DefaultPresetVoice = defaultID
				}
				facts.Languages = languages
				facts.SupportsReferenceAudio = supportsRef
			}
		}
	}
	return facts
}

func decodeAudioCppGGUFProbeJSON(raw []byte) (audioCppGGUFProbe, bool) {
	if len(raw) == 0 || len(raw) > MaxAssetFormatProbeBytes || raw[0] != '{' {
		return audioCppGGUFProbe{}, false
	}
	var facts audioCppGGUFProbe
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&facts); err != nil {
		return audioCppGGUFProbe{}, false
	}
	if decoder.Decode(new(any)) != io.EOF || facts.Schema != audioCppGGUFProbeSchema || facts.GGUFVersion < 2 || facts.GGUFVersion > 3 {
		return audioCppGGUFProbe{}, false
	}
	return facts, true
}

// inspectAudioCppGGUFProbe accepts either the structured JSON output of
// ProbeModelAsset or a valid raw GGUF v2/v3 metadata header. Bare 4-byte
// magic prefixes ("GGUF" without header/KV metadata) are rejected.
func inspectAudioCppGGUFProbe(raw []byte) (audioCppGGUFProbe, bool) {
	if facts, ok := decodeAudioCppGGUFProbeJSON(raw); ok {
		return facts, true
	}
	if len(raw) < 24 || len(raw) > MaxAssetFormatProbeBytes || !bytes.Equal(raw[:4], []byte("GGUF")) {
		return audioCppGGUFProbe{}, false
	}
	summary, err := ggufmeta.InspectMetadata(bytes.NewReader(raw))
	if err != nil {
		return audioCppGGUFProbe{}, false
	}
	return extractAudioCppGGUFProbeFacts(summary), true
}

func probeAudioCppAssetFile(input ModelAssetFormatProbeInput, source io.ReaderAt, size int64) ([]byte, error) {
	if source == nil || size <= 0 {
		return nil, fmt.Errorf("audio.cpp probe has invalid file source or size")
	}
	if ggufmeta.IsGGUFExtension(input.RelativePath) {
		return probeAudioCppGGUFStream(source, size)
	}
	if strings.HasSuffix(strings.ToLower(input.RelativePath), ".safetensors") {
		prefix := make([]byte, 8)
		if _, err := source.ReadAt(prefix, 0); err != nil {
			return nil, err
		}
		n := binary.LittleEndian.Uint64(prefix)
		if n < 2 || n > MaxSafetensorsHeaderBytes || n > uint64(size-8) {
			return nil, fmt.Errorf("audio.cpp safetensors header exceeds bound")
		}
		data := make([]byte, 8+n)
		copy(data, prefix)
		if _, err := source.ReadAt(data[8:], 8); err != nil {
			return nil, err
		}
		facts, ok := safetensorsTensorFacts(data)
		if !ok {
			return nil, fmt.Errorf("audio.cpp safetensors header is invalid")
		}
		for _, tensor := range facts {
			if tensor.DataOffsets[1] > size-int64(n)-8 {
				return nil, fmt.Errorf("audio.cpp safetensors tensor exceeds file")
			}
		}
		return data, nil
	}
	if strings.HasSuffix(strings.ToLower(input.RelativePath), ".json") {
		if size > MaxAssetFormatProbeBytes {
			return nil, fmt.Errorf("audio.cpp JSON file exceeds probe bound")
		}
		data := make([]byte, size)
		if _, err := source.ReadAt(data, 0); err != nil {
			return nil, err
		}
		if !json.Valid(data) {
			return nil, fmt.Errorf("audio.cpp JSON config is invalid")
		}
		return data, nil
	}
	return nil, nil
}

func audioCppEmbeddedFamily(probe []byte) (string, bool) {
	facts, ok := inspectAudioCppGGUFProbe(probe)
	if !ok || facts.Family == "" {
		return "", false
	}
	return facts.Family, true
}

func audioCppStandaloneBundleEntry(probe []byte, expectedName string) bool {
	facts, ok := inspectAudioCppGGUFProbe(probe)
	if !ok {
		return false
	}
	return facts.Architecture == "audiocpp" && facts.Name == expectedName
}

// musicGGUFProbe verifies a valid bounded GGUF metadata probe (structured JSON
// or GGUF v2/v3 header). Bare 4-byte magic is rejected.
func musicGGUFProbe(value []byte) bool {
	_, ok := inspectAudioCppGGUFProbe(value)
	return ok
}

// -----------------------------------------------------------------------------
// Dynamic Platform / Backend Package Validation (Zero Hardcoded CUDA13 Lock)
// -----------------------------------------------------------------------------

func parseSemverTriplet(raw string) ([3]int, bool) {
	trimmed := strings.TrimPrefix(strings.TrimSpace(raw), "v")
	if idx := strings.IndexAny(trimmed, "-+@"); idx >= 0 {
		trimmed = trimmed[:idx]
	}
	parts := strings.Split(trimmed, ".")
	if len(parts) < 2 || len(parts) > 3 {
		return [3]int{}, false
	}
	var out [3]int
	for i, part := range parts {
		n, err := strconv.Atoi(part)
		if err != nil || n < 0 {
			return [3]int{}, false
		}
		out[i] = n
	}
	return out, true
}

func audioCppVersionAtLeast(actual, minimum string) bool {
	if strings.TrimSpace(minimum) == "" {
		return true
	}
	got, ok1 := parseSemverTriplet(actual)
	want, ok2 := parseSemverTriplet(minimum)
	if !ok1 || !ok2 {
		return false
	}
	for i := 0; i < 3; i++ {
		if got[i] != want[i] {
			return got[i] > want[i]
		}
	}
	return true
}

// resolveAudioCppPackageBackend validates the captured audio.cpp runtime
// package composition without hardcoding Windows CUDA13, and selects the
// matching CLI `--backend` value dynamically from the captured package.
func resolveAudioCppPackageBackend(pkg AudioCppRuntimePackageInput, family string, requireFloat32Version bool) (string, error) {
	pkgID := strings.TrimSpace(pkg.AudioCppPackageID)
	if pkgID == "" || strings.TrimSpace(pkg.AudioCppSelectedSourceRecordID) == "" ||
		!filepath.IsAbs(pkg.AudioCppRoot) || !filepath.IsAbs(pkg.AudioCppExecutablePath) ||
		!musicPathWithin(pkg.AudioCppRoot, pkg.AudioCppExecutablePath) {
		return "", fmt.Errorf("audio.cpp package selected-source composition is incomplete")
	}
	if requireFloat32Version {
		minVer := loadAudioCppDescriptorTable().minFloat32PackageVersion
		if minVer == "" {
			minVer = AudioCppMusicPackageVersion
		}
		if !audioCppVersionAtLeast(pkg.AudioCppVersion, minVer) {
			return "", fmt.Errorf("audio.cpp float32 output requires version >= %s (got %q)", minVer, pkg.AudioCppVersion)
		}
	}
	lowerID := strings.ToLower(pkgID)
	exeBase := filepath.Base(pkg.AudioCppExecutablePath)
	switch {
	case strings.Contains(lowerID, "windows"):
		if !strings.EqualFold(exeBase, "audiocpp_cli.exe") {
			return "", fmt.Errorf("audio.cpp Windows package requires audiocpp_cli.exe")
		}
	case strings.Contains(lowerID, "darwin") || strings.Contains(lowerID, "linux"):
		if exeBase != "audiocpp_cli" {
			return "", fmt.Errorf("audio.cpp POSIX package requires audiocpp_cli")
		}
	default:
		if !strings.EqualFold(exeBase, "audiocpp_cli.exe") && exeBase != "audiocpp_cli" {
			return "", fmt.Errorf("audio.cpp package executable name %q is invalid", exeBase)
		}
	}

	hasAnyCUDA := strings.TrimSpace(pkg.CUDA13DependencyID) != "" ||
		strings.TrimSpace(pkg.CUDA13SelectedSourceRecordID) != "" ||
		strings.TrimSpace(pkg.CUDA13Root) != ""

	if strings.Contains(lowerID, "cuda") {
		if strings.TrimSpace(pkg.CUDA13DependencyID) == "" ||
			strings.TrimSpace(pkg.CUDA13SelectedSourceRecordID) == "" ||
			!filepath.IsAbs(pkg.CUDA13Root) {
			return "", fmt.Errorf("audio.cpp CUDA package requires captured CUDA runtime dependency")
		}
		return "cuda", nil
	}

	if hasAnyCUDA {
		return "", fmt.Errorf("non-CUDA audio.cpp package must not carry CUDA runtime dependencies")
	}
	if family == "seed_vc" && strings.Contains(lowerID, "darwin") {
		return "", fmt.Errorf("audio.cpp family %q is not supported on macOS package %q", family, pkgID)
	}
	switch {
	case family == "vevo2" && (strings.Contains(lowerID, "darwin") || strings.Contains(lowerID, "cpu")):
		return "cpu", nil
	case strings.Contains(lowerID, "metal"):
		return "metal", nil
	case strings.Contains(lowerID, "vulkan"):
		return "vulkan", nil
	case strings.Contains(lowerID, "rocm"):
		return "rocm", nil
	case strings.Contains(lowerID, "cpu"):
		return "cpu", nil
	default:
		return "", fmt.Errorf("audio.cpp package %q does not identify a supported execution backend", pkgID)
	}
}

func validateAudioCppSpeechRuntime(input AudioCppSpeechRuntimeInput, family string, requiresESpeak bool) (string, error) {
	backend, err := resolveAudioCppPackageBackend(input.Package, family, false)
	if err != nil {
		return "", err
	}
	if requiresESpeak && (strings.TrimSpace(input.ESpeakSelectedSourceRecordID) == "" || !filepath.IsAbs(input.ESpeakLibraryPath) || !filepath.IsAbs(input.ESpeakDataPath)) {
		return "", fmt.Errorf("Inflect eSpeak-ng selected-source composition is incomplete")
	}
	return backend, nil
}

// audioCppDeclaredRecipes returns the RecipeDescriptors declared in
// descriptors/audiocpp.yaml matching capabilityContract and identity.
func audioCppDeclaredRecipes(capabilityContract string, identity Identity) []RecipeDescriptor {
	table := loadAudioCppDescriptorTable()
	var out []RecipeDescriptor
	for _, d := range table.allRecipes {
		if capabilityContract != "" && d.CapabilityContract != capabilityContract {
			continue
		}
		if identity != (Identity{}) && d.Identity != identity {
			continue
		}
		out = append(out, d.Clone())
	}
	return out
}

func profileBindingsHaveVerifiedSlots(bindings []ProfileBindingFacts, requiredSlots ...string) bool {
	if len(requiredSlots) == 0 {
		return false
	}
	verified := make(map[string]bool, len(bindings))
	for _, b := range bindings {
		reqID := strings.TrimSpace(b.RequirementID)
		if reqID == "" || strings.TrimSpace(b.ModelAssetID) == "" || strings.TrimSpace(b.VerifiedContentID) == "" {
			continue
		}
		verified[reqID] = true
	}
	for _, slot := range requiredSlots {
		if !verified[slot] {
			return false
		}
	}
	return true
}

// -----------------------------------------------------------------------------
// Speech Registrations & Plan Types (100% Caller-Compatible Bridges)
// -----------------------------------------------------------------------------

// AudioCppSpeechRegistration is one exact public implementation line backed
// by the shared physical audio.cpp package. Family selection never comes from
// request or portable configuration.
type AudioCppSpeechRegistration struct {
	CapabilityContract string
	RecipeID           string
	ConsumerID         string
	Family             string
	DisplayName        string
	Identity           Identity
}

func AudioCppSpeechRegistrations() []AudioCppSpeechRegistration {
	table := loadAudioCppDescriptorTable()
	registrations := make([]AudioCppSpeechRegistration, 0, len(table.ttsSpecs)+len(table.asrSpecs))
	for _, spec := range table.ttsSpecs {
		registrations = append(registrations, audioCppTTSRegistration(spec))
	}
	for _, spec := range table.asrSpecs {
		registrations = append(registrations, audioCppASRRegistration(spec))
	}
	return registrations
}

func AudioCppSpeechConsumerID(capabilityContract string, identity Identity) (string, bool) {
	registrations := append(AudioCppSpeechRegistrations(), AudioCppReferenceVoiceRegistrations()...)
	for _, registration := range registrations {
		if registration.CapabilityContract == capabilityContract && registration.Identity == identity {
			return registration.ConsumerID, true
		}
	}
	return "", false
}

func AudioCppReferenceVoiceRegistrations() []AudioCppSpeechRegistration {
	table := loadAudioCppDescriptorTable()
	registrations := make([]AudioCppSpeechRegistration, 0, len(table.ttsSpecs))
	for _, spec := range table.ttsSpecs {
		if spec.referencePolicy == audioCppReferenceForbidden {
			continue
		}
		registrations = append(registrations, audioCppReferenceVoiceRegistration(spec))
	}
	return registrations
}

func audioCppReferenceVoiceRegistration(spec audioCppTTSSpec) AudioCppSpeechRegistration {
	name := strings.ReplaceAll(spec.family, "_", "-")
	return AudioCppSpeechRegistration{
		CapabilityContract: VoiceCreateContract,
		RecipeID:           name + ".audio-cpp.reference-voice.v1",
		ConsumerID:         "audio.cpp." + name + ".voice",
		Family:             spec.family,
		DisplayName:        spec.displayName + " reference voice",
		Identity: Identity{
			ImplementationID: "local.voice.create." + name + ".audio-cpp-reference",
			DriverID:         "nimi.runtime.driver.audio-cpp." + name + ".voice-reference",
			DriverDialect:    "audio.cpp/" + spec.family + "/voice-reference-create/v2",
		},
	}
}

func audioCppTTSRegistration(spec audioCppTTSSpec) AudioCppSpeechRegistration {
	name := strings.ReplaceAll(spec.family, "_", "-")
	implementationID := strings.TrimSpace(spec.implementationID)
	if implementationID == "" {
		implementationID = "local.audio.synthesize." + name + ".audio-cpp"
	}
	dialect := fmt.Sprintf("audio.cpp/%s/audio-synthesize/v%d", spec.family, spec.dialectVersion)
	return AudioCppSpeechRegistration{
		CapabilityContract: AudioSynthesizeContract,
		RecipeID:           name + ".audio-cpp.synthesize.v1",
		ConsumerID:         "audio.cpp." + name + ".tts",
		Family:             spec.family,
		DisplayName:        spec.displayName,
		Identity: Identity{
			ImplementationID: implementationID,
			DriverID:         "nimi.runtime.driver.audio-cpp." + name + ".tts",
			DriverDialect:    dialect,
		},
	}
}

func audioCppASRRegistration(spec audioCppASRSpec) AudioCppSpeechRegistration {
	name := strings.ReplaceAll(spec.family, "_", "-")
	return AudioCppSpeechRegistration{
		CapabilityContract: AudioTranscribeContract,
		RecipeID:           name + ".audio-cpp.transcribe.v1",
		ConsumerID:         "audio.cpp." + name + ".asr",
		Family:             spec.family,
		DisplayName:        spec.displayName,
		Identity: Identity{
			ImplementationID: "local.audio.transcribe." + name + ".audio-cpp",
			DriverID:         "nimi.runtime.driver.audio-cpp." + name + ".asr",
			DriverDialect:    "audio.cpp/" + spec.family + "/audio-transcribe/v2",
		},
	}
}

func audioCppSpeechProductionDrivers() map[RegistrationKey]Driver {
	table := loadAudioCppDescriptorTable()
	drivers := make(map[RegistrationKey]Driver, len(table.ttsSpecs)*2+len(table.asrSpecs))
	for _, spec := range table.ttsSpecs {
		registration := audioCppTTSRegistration(spec)
		drivers[RegistrationKey{CapabilityContract: registration.CapabilityContract, Identity: registration.Identity}] = AudioCppTTSDriver{spec: spec}
	}
	for _, spec := range table.asrSpecs {
		registration := audioCppASRRegistration(spec)
		drivers[RegistrationKey{CapabilityContract: registration.CapabilityContract, Identity: registration.Identity}] = AudioCppASRDriver{spec: spec}
	}
	for _, spec := range table.ttsSpecs {
		if spec.referencePolicy == audioCppReferenceForbidden {
			continue
		}
		driver := AudioCppReferenceVoiceDriver{spec: spec}
		registration := driver.AudioCppSpeechRegistration()
		drivers[RegistrationKey{CapabilityContract: registration.CapabilityContract, Identity: registration.Identity}] = driver
	}
	return drivers
}

type AudioCppSpeechRuntimeInput struct {
	Package                      AudioCppRuntimePackageInput
	ESpeakSelectedSourceRecordID string
	ESpeakLibraryPath            string
	ESpeakDataPath               string
}

type AudioCppSpeechRegisteredDriver interface {
	Driver
	AudioCppSpeechRegistration() AudioCppSpeechRegistration
}

func audioCppSpeechRequirement(id string, role LocalCapabilityRequirementRole, resourceKind, family, artifactRole, display string) *LocalCapabilityRequirement {
	return audioCppSpeechRequirementWithPolicy(id, role, resourceKind, family, artifactRole, display, LocalCapabilityRequirementPolicySubstitutable)
}

func audioCppSpeechRequirementWithPolicy(id string, role LocalCapabilityRequirementRole, resourceKind, family, artifactRole, display string, policy LocalCapabilityRequirementPolicy) *LocalCapabilityRequirement {
	constraints, _ := structpb.NewStruct(map[string]any{"engine": "audio-cpp", "model_family": family, "artifact_role": artifactRole, "format": "gguf", "gguf_family": family})
	return &LocalCapabilityRequirement{RequirementId: id, Role: role, Presence: runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED, ResourceKind: resourceKind, Policy: policy, CompatibilityConstraints: constraints, DisplayLabel: display}
}

func audioCppRequiredStructuralFilesPresent(files []ModelAssetFileFact, requiredPaths []string, requiredGGUFPrefixes []string) bool {
	for _, suffix := range requiredPaths {
		expected := strings.TrimPrefix(filepath.ToSlash(suffix), "/")
		found := false
		for _, file := range files {
			if file.SizeBytes <= 0 {
				continue
			}
			relative := strings.TrimPrefix(filepath.ToSlash(file.RelativePath), "/")
			if relative == expected || strings.HasSuffix(relative, "/"+expected) {
				if len(file.FormatProbe) > 0 {
					if ggufmeta.IsGGUFExtension(relative) && !musicGGUFProbe(file.FormatProbe) {
						return false
					}
					if strings.HasSuffix(strings.ToLower(relative), ".safetensors") {
						if _, ok := safetensorsTensorFacts(file.FormatProbe); !ok {
							return false
						}
					}
					if strings.HasSuffix(strings.ToLower(relative), ".json") && !json.Valid(file.FormatProbe) {
						return false
					}
				}
				found = true
				break
			}
		}
		if !found {
			return false
		}
	}
	for _, prefix := range requiredGGUFPrefixes {
		found := false
		for _, file := range files {
			if file.SizeBytes <= 0 || !ggufmeta.IsGGUFExtension(file.RelativePath) {
				continue
			}
			base := filepath.Base(filepath.ToSlash(file.RelativePath))
			if strings.HasPrefix(strings.ToLower(base), strings.ToLower(prefix)) {
				if len(file.FormatProbe) > 0 && !musicGGUFProbe(file.FormatProbe) {
					return false
				}
				found = true
				break
			}
		}
		if !found {
			return false
		}
	}
	return true
}

func projectAudioCppSpeechModelAsset(input ModelAssetBindingInput, expectedFamily string, kind runtimev1.LocalAssetKind, role string, validate func(*LocalCapabilityRequirement, *ModelAssetExactBinding, ModelAssetDescriptor) runtimev1.LocalCapabilityReason) (ModelAssetBindingProjection, runtimev1.LocalCapabilityReason) {
	if input.Requirement == nil || input.Binding == nil || input.Requirement.GetRequirementId() != input.Binding.GetRequirementId() || input.Entry.SizeBytes <= 0 || !ggufmeta.IsGGUFExtension(input.Entry.RelativePath) {
		return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	family, ok := audioCppEmbeddedFamily(input.Entry.FormatProbe)
	if !ok || family != expectedFamily {
		return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	descriptor := ModelAssetDescriptor{Kind: kind, Family: family, Engine: "audio-cpp", ArtifactRoles: []string{role}, FormatProbe: append([]byte(nil), input.Entry.FormatProbe...)}
	return validatedModelAssetBindingProjection(input, descriptor, 0, validate)
}

func cleanIfNonEmpty(path string) string {
	if strings.TrimSpace(path) == "" {
		return ""
	}
	return filepath.Clean(path)
}

func audioCppNativeLanguageToken(canonical string, tokens map[string]string) string {
	canonical = strings.TrimSpace(canonical)
	if native, ok := tokens[canonical]; ok {
		return native
	}
	return canonical
}

func audioCppReferenceWAVSupported(value []byte, spec audioCppTTSSpec) bool {
	seconds, ok := audioCppWAVDuration(value)
	return ok && (spec.referenceMinSeconds == 0 || seconds >= spec.referenceMinSeconds) && (spec.referenceMaxSeconds == 0 || seconds <= spec.referenceMaxSeconds)
}

func audioCppASRWAVSupported(value []byte) bool {
	_, ok := audioCppWAVDuration(value)
	return ok
}

func audioCppWAVDuration(value []byte) (float64, bool) {
	if len(value) < 44 || string(value[:4]) != "RIFF" || string(value[8:12]) != "WAVE" {
		return 0, false
	}
	if int(binary.LittleEndian.Uint32(value[4:8]))+8 != len(value) {
		return 0, false
	}
	formatSupported := false
	dataBytes := 0
	bytesPerSecond := float64(0)
	for offset := 12; offset+8 <= len(value); {
		size := int(binary.LittleEndian.Uint32(value[offset+4 : offset+8]))
		start := offset + 8
		if size < 0 || start+size > len(value) {
			return 0, false
		}
		if string(value[offset:offset+4]) == "fmt " {
			if size < 16 {
				return 0, false
			}
			format := binary.LittleEndian.Uint16(value[start : start+2])
			channels := binary.LittleEndian.Uint16(value[start+2 : start+4])
			rate := binary.LittleEndian.Uint32(value[start+4 : start+8])
			bits := binary.LittleEndian.Uint16(value[start+14 : start+16])
			bytesPerSecond = float64(channels) * float64(rate) * float64(bits) / 8
			formatSupported = channels > 0 && rate > 0 && ((format == 1 && (bits == 16 || bits == 24)) || (format == 3 && bits == 32))
		} else if string(value[offset:offset+4]) == "data" && size > 0 {
			dataBytes += size
		}
		offset = start + size + size%2
	}
	if !formatSupported || dataBytes == 0 {
		return 0, false
	}
	return float64(dataBytes) / bytesPerSecond, true
}

func audioCppInvocationBindings(values []InvocationExactBinding, mainFamily string, mainRequirementID string, requiresCodec bool) (map[string]InvocationExactBinding, error) {
	expected := 1
	if requiresCodec {
		expected = 2
	}
	if len(values) != expected {
		return nil, invocationError(InvocationFailureInvalidBinding, fmt.Errorf("audio.cpp %s requires %d exact model binding(s)", mainFamily, expected))
	}
	bindings := make(map[string]InvocationExactBinding, expected)
	for _, binding := range cloneInvocationExactBindings(values) {
		if binding.RequirementID == "" || binding.ModelAssetID == "" || binding.VerifiedContentID == "" || binding.EntrySHA256 == "" || !filepath.IsAbs(binding.AbsolutePath) || !ggufmeta.IsGGUFExtension(binding.AbsolutePath) || len(binding.DeclaredFiles) == 0 {
			return nil, invocationError(InvocationFailureInvalidBinding, fmt.Errorf("audio.cpp %s model binding is incomplete", mainFamily))
		}
		if _, duplicate := bindings[binding.RequirementID]; duplicate {
			return nil, invocationError(InvocationFailureInvalidBinding, fmt.Errorf("audio.cpp %s model binding is duplicated", mainFamily))
		}
		bindings[binding.RequirementID] = binding
	}
	if _, ok := bindings[mainRequirementID]; !ok {
		return nil, invocationError(InvocationFailureInvalidBinding, fmt.Errorf("audio.cpp %s main model binding is missing", mainFamily))
	}
	if requiresCodec {
		if _, ok := bindings[AudioCppTTSCodecRequirementID]; !ok {
			return nil, invocationError(InvocationFailureInvalidBinding, fmt.Errorf("audio.cpp MioCodec binding is missing"))
		}
	}
	return bindings, nil
}

func audioCppSpeechProcessKey(bindings []InvocationExactBinding, runtime AudioCppSpeechRuntimeInput, dialect string) string {
	hasher := sha256.New()
	for _, binding := range bindings {
		for _, value := range invocationExactBindingIdentity(binding) {
			_, _ = hasher.Write([]byte(value))
			_, _ = hasher.Write([]byte{0})
		}
	}
	for _, value := range []string{runtime.Package.AudioCppPackageID, runtime.Package.AudioCppSelectedSourceRecordID, runtime.Package.CUDA13DependencyID, runtime.Package.CUDA13SelectedSourceRecordID, runtime.ESpeakSelectedSourceRecordID, dialect} {
		_, _ = hasher.Write([]byte(value))
		_, _ = hasher.Write([]byte{0})
	}
	return hex.EncodeToString(hasher.Sum(nil))
}

func musicStructIsEmpty(value *structpb.Struct) bool {
	return value == nil || len(value.GetFields()) == 0
}

func musicPathWithin(root, path string) bool {
	relative, err := filepath.Rel(filepath.Clean(root), filepath.Clean(path))
	return err == nil && relative != "." && relative != ".." && !strings.HasPrefix(relative, ".."+string(filepath.Separator))
}
