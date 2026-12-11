package capabilitydriver

import (
	"errors"
	"fmt"
	"sort"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/ggufmeta"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/structpb"
)

// VerificationState is the strictly 2-state verification status (D-14),
// orthogonal to Cloud target_source (CATALOG / DISCOVERED / DIRECT).
// Both Verified and Unverified targets execute through the same L1+L2 pipeline.
// Empty or unknown values are invalid and fail validation.
type VerificationState string

const (
	VerificationStateVerified   VerificationState = "verified"
	VerificationStateUnverified VerificationState = "unverified"
)

// IsValid reports whether s is one of the two legal VerificationState values.
func (s VerificationState) IsValid() bool {
	return s == VerificationStateVerified || s == VerificationStateUnverified
}

// ValidateVerificationState fails closed if state is unset or outside the
// 2-state Verified / Unverified domain.
func ValidateVerificationState(state VerificationState) error {
	if !state.IsValid() {
		return fmt.Errorf("capability profile: invalid verification state %q (must be verified or unverified)", state)
	}
	return nil
}

// MediaCarrierMode declares which MediaInputRef carriers are accepted for one
// projected input role (maps 1:1 to runtimev1.MediaCarrierMode).
type MediaCarrierMode string

const (
	MediaCarrierModeArtifactOnly       MediaCarrierMode = "artifact_only"
	MediaCarrierModeHTTPSURLOnly       MediaCarrierMode = "https_url_only"
	MediaCarrierModeArtifactOrHTTPSURL MediaCarrierMode = "artifact_or_https_url"
)

// IsValid reports whether m is a recognized MediaCarrierMode.
func (m MediaCarrierMode) IsValid() bool {
	switch m {
	case MediaCarrierModeArtifactOnly, MediaCarrierModeHTTPSURLOnly, MediaCarrierModeArtifactOrHTTPSURL:
		return true
	default:
		return false
	}
}

// MediaInputRole names one of the 10 canonical L1 media roles (D-13).
type MediaInputRole string

const (
	MediaInputRoleSource      MediaInputRole = "source"
	MediaInputRoleReference   MediaInputRole = "reference"
	MediaInputRoleMask        MediaInputRole = "mask"
	MediaInputRoleMarkup      MediaInputRole = "markup"
	MediaInputRoleControl     MediaInputRole = "control"
	MediaInputRoleIdentity    MediaInputRole = "identity"
	MediaInputRolePerformance MediaInputRole = "performance"
	MediaInputRoleFirstFrame  MediaInputRole = "first_frame"
	MediaInputRoleLastFrame   MediaInputRole = "last_frame"
	MediaInputRoleScore       MediaInputRole = "score"
)

// IsValid reports whether r is one of the 10 canonical MediaInputRole values.
func (r MediaInputRole) IsValid() bool {
	switch r {
	case MediaInputRoleSource,
		MediaInputRoleReference,
		MediaInputRoleMask,
		MediaInputRoleMarkup,
		MediaInputRoleControl,
		MediaInputRoleIdentity,
		MediaInputRolePerformance,
		MediaInputRoleFirstFrame,
		MediaInputRoleLastFrame,
		MediaInputRoleScore:
		return true
	default:
		return false
	}
}

// MediaKind names one of the 5 canonical media kinds (D-13).
type MediaKind string

const (
	MediaKindImage    MediaKind = "image"
	MediaKindVideo    MediaKind = "video"
	MediaKindAudio    MediaKind = "audio"
	MediaKindDocument MediaKind = "document"
	MediaKindScore    MediaKind = "score"
)

// IsValid reports whether k is one of the 5 canonical MediaKind values.
func (k MediaKind) IsValid() bool {
	switch k {
	case MediaKindImage, MediaKindVideo, MediaKindAudio, MediaKindDocument, MediaKindScore:
		return true
	default:
		return false
	}
}

// MediaRoleCapabilitySpec describes one accepted (Role, MediaKind) input slot
// in CapabilityProfileSpec, mapping 1:1 to runtimev1.MediaRoleCapability.
// MaxItems == nil means unbounded or unknown upper bound, distinct from *MaxItems == 0.
type MediaRoleCapabilitySpec struct {
	Role              MediaInputRole
	MediaKind         MediaKind
	MinItems          uint32
	MaxItems          *uint32
	MaxItemBytes      *uint64
	AcceptedMIMETypes []string
	CarrierMode       MediaCarrierMode
}

// Clone returns a deep copy of r.
func (r MediaRoleCapabilitySpec) Clone() MediaRoleCapabilitySpec {
	return MediaRoleCapabilitySpec{
		Role:              r.Role,
		MediaKind:         r.MediaKind,
		MinItems:          r.MinItems,
		MaxItems:          cloneUint32Ptr(r.MaxItems),
		MaxItemBytes:      cloneUint64Ptr(r.MaxItemBytes),
		AcceptedMIMETypes: append([]string(nil), r.AcceptedMIMETypes...),
		CarrierMode:       r.CarrierMode,
	}
}

// Validate checks r against MediaRoleCapability invariants.
func (r MediaRoleCapabilitySpec) Validate() error {
	if !r.Role.IsValid() {
		return fmt.Errorf("media role capability: invalid role %q", r.Role)
	}
	if !r.MediaKind.IsValid() {
		return fmt.Errorf("media role capability (%s): invalid media kind %q", r.Role, r.MediaKind)
	}
	if !r.CarrierMode.IsValid() {
		return fmt.Errorf("media role capability (%s/%s): invalid carrier mode %q", r.Role, r.MediaKind, r.CarrierMode)
	}
	if r.MaxItems != nil && *r.MaxItems < r.MinItems {
		return fmt.Errorf("media role capability (%s/%s): max_items (%d) < min_items (%d)", r.Role, r.MediaKind, *r.MaxItems, r.MinItems)
	}
	if r.MaxItemBytes != nil && *r.MaxItemBytes == 0 {
		return fmt.Errorf("media role capability (%s/%s): max_item_bytes must be positive when set", r.Role, r.MediaKind)
	}
	for _, mimeType := range r.AcceptedMIMETypes {
		if err := validateMIMEType(mimeType); err != nil {
			return fmt.Errorf("media role capability (%s/%s): %w", r.Role, r.MediaKind, err)
		}
	}
	return nil
}

// TextCapabilityProfileSpec maps 1:1 to runtimev1.TextCapabilityProfile.
type TextCapabilityProfileSpec struct {
	ToolUse                 *runtimev1.ToolUseCapabilityProjection
	Reasoning               *runtimev1.ReasoningInputCapabilities
	StructuredOutput        *runtimev1.StructuredOutputCapabilityProjection
	Replay                  *runtimev1.TextReplayCompatibility
	SupportsStreaming       bool
	AcceptedAttachmentMIMEs []string
}

// Clone returns a deep copy of t.
func (t *TextCapabilityProfileSpec) Clone() *TextCapabilityProfileSpec {
	if t == nil {
		return nil
	}
	cloned := &TextCapabilityProfileSpec{
		SupportsStreaming:       t.SupportsStreaming,
		AcceptedAttachmentMIMEs: append([]string(nil), t.AcceptedAttachmentMIMEs...),
	}
	if t.ToolUse != nil {
		cloned.ToolUse, _ = proto.Clone(t.ToolUse).(*runtimev1.ToolUseCapabilityProjection)
	}
	if t.Reasoning != nil {
		cloned.Reasoning, _ = proto.Clone(t.Reasoning).(*runtimev1.ReasoningInputCapabilities)
	}
	if t.StructuredOutput != nil {
		cloned.StructuredOutput, _ = proto.Clone(t.StructuredOutput).(*runtimev1.StructuredOutputCapabilityProjection)
	}
	if t.Replay != nil {
		cloned.Replay, _ = proto.Clone(t.Replay).(*runtimev1.TextReplayCompatibility)
	}
	return cloned
}

// ImageCapabilityProfileSpec maps 1:1 to runtimev1.ImageCapabilityProfile.
type ImageCapabilityProfileSpec struct {
	SupportedControlTypes  []runtimev1.ImageControlType
	SupportedOutputFormats []string
	SupportedSizes         []string
	SupportedBackgrounds   []string
	SupportedAspectRatios  []string
	MaxN                   *uint32
	SupportsNegativePrompt bool
	SupportsSeed           bool
	SupportsStrength       bool
	MaxTotalInputBytes     *uint64
	SupportedScales        []uint32
}

// Clone returns a deep copy of img.
func (img *ImageCapabilityProfileSpec) Clone() *ImageCapabilityProfileSpec {
	if img == nil {
		return nil
	}
	return &ImageCapabilityProfileSpec{
		SupportedControlTypes:  append([]runtimev1.ImageControlType(nil), img.SupportedControlTypes...),
		SupportedOutputFormats: append([]string(nil), img.SupportedOutputFormats...),
		SupportedSizes:         append([]string(nil), img.SupportedSizes...),
		SupportedBackgrounds:   append([]string(nil), img.SupportedBackgrounds...),
		SupportedAspectRatios:  append([]string(nil), img.SupportedAspectRatios...),
		MaxN:                   cloneUint32Ptr(img.MaxN),
		SupportsNegativePrompt: img.SupportsNegativePrompt,
		SupportsSeed:           img.SupportsSeed,
		SupportsStrength:       img.SupportsStrength,
		MaxTotalInputBytes:     cloneUint64Ptr(img.MaxTotalInputBytes),
		SupportedScales:        append([]uint32(nil), img.SupportedScales...),
	}
}

// VideoCapabilityProfileSpec maps 1:1 to runtimev1.VideoCapabilityProfile.
type VideoCapabilityProfileSpec struct {
	SupportedModes           []string
	SupportedResolutions     []string
	SupportedAspectRatios    []string
	SupportedDurationSeconds []uint32
	SupportsGenerateAudio    bool
	SupportsReturnLastFrame  bool
	SupportsNegativePrompt   bool
	SupportsSeed             bool
	MaxTotalInputBytes       *uint64
	SupportedScales          []uint32
}

// Clone returns a deep copy of v.
func (v *VideoCapabilityProfileSpec) Clone() *VideoCapabilityProfileSpec {
	if v == nil {
		return nil
	}
	return &VideoCapabilityProfileSpec{
		SupportedModes:           append([]string(nil), v.SupportedModes...),
		SupportedResolutions:     append([]string(nil), v.SupportedResolutions...),
		SupportedAspectRatios:    append([]string(nil), v.SupportedAspectRatios...),
		SupportedDurationSeconds: append([]uint32(nil), v.SupportedDurationSeconds...),
		SupportsGenerateAudio:    v.SupportsGenerateAudio,
		SupportsReturnLastFrame:  v.SupportsReturnLastFrame,
		SupportsNegativePrompt:   v.SupportsNegativePrompt,
		SupportsSeed:             v.SupportsSeed,
		MaxTotalInputBytes:       cloneUint64Ptr(v.MaxTotalInputBytes),
		SupportedScales:          append([]uint32(nil), v.SupportedScales...),
	}
}

// EmbedCapabilityProfileSpec maps 1:1 to runtimev1.EmbedCapabilityProfile.
// OutputDimension is nil when unknown (D-08: ordinary text.embed may dispatch
// unverified with unknown dimension and strictly validate response width).
type EmbedCapabilityProfileSpec struct {
	OutputDimension          *uint32
	SupportsCustomDimensions bool
	SupportedPurposes        []string
	MaxBatchSize             *uint32
}

// Clone returns a deep copy of e.
func (e *EmbedCapabilityProfileSpec) Clone() *EmbedCapabilityProfileSpec {
	if e == nil {
		return nil
	}
	return &EmbedCapabilityProfileSpec{
		OutputDimension:          cloneUint32Ptr(e.OutputDimension),
		SupportsCustomDimensions: e.SupportsCustomDimensions,
		SupportedPurposes:        append([]string(nil), e.SupportedPurposes...),
		MaxBatchSize:             cloneUint32Ptr(e.MaxBatchSize),
	}
}

// SpeechCapabilityProfileSpec maps 1:1 to runtimev1.SpeechCapabilityProfile,
// shared by audio.synthesize, audio.transcribe, voice.create, and audio.voice.convert.
type SpeechCapabilityProfileSpec struct {
	SupportedAudioFormats       []string
	SupportedLanguages          []string
	SupportsNativeStreaming     bool
	SupportsLanguageSelection   bool
	SupportsTimestamps          bool
	SupportsDiarization         bool
	SupportsVoiceCloning        bool
	SupportedVoiceRefKinds      []runtimev1.VoiceReferenceKind
	MaxReferenceBytes           *uint64
	MaxReferenceDurationSeconds *uint32
	ReferenceTextMode           runtimev1.CapabilityFieldMode
	MinSemitoneShift            *int32
	MaxSemitoneShift            *int32
	MaxSourceDurationSeconds    *uint32
	SupportsSemitoneShift       bool
	SupportsRange               bool
}

// Clone returns a deep copy of s.
func (s *SpeechCapabilityProfileSpec) Clone() *SpeechCapabilityProfileSpec {
	if s == nil {
		return nil
	}
	return &SpeechCapabilityProfileSpec{
		SupportedAudioFormats:       append([]string(nil), s.SupportedAudioFormats...),
		SupportedLanguages:          append([]string(nil), s.SupportedLanguages...),
		SupportsNativeStreaming:     s.SupportsNativeStreaming,
		SupportsLanguageSelection:   s.SupportsLanguageSelection,
		SupportsTimestamps:          s.SupportsTimestamps,
		SupportsDiarization:         s.SupportsDiarization,
		SupportsVoiceCloning:        s.SupportsVoiceCloning,
		SupportedVoiceRefKinds:      append([]runtimev1.VoiceReferenceKind(nil), s.SupportedVoiceRefKinds...),
		MaxReferenceBytes:           cloneUint64Ptr(s.MaxReferenceBytes),
		MaxReferenceDurationSeconds: cloneUint32Ptr(s.MaxReferenceDurationSeconds),
		ReferenceTextMode:           s.ReferenceTextMode,
		MinSemitoneShift:            cloneInt32Ptr(s.MinSemitoneShift),
		MaxSemitoneShift:            cloneInt32Ptr(s.MaxSemitoneShift),
		MaxSourceDurationSeconds:    cloneUint32Ptr(s.MaxSourceDurationSeconds),
		SupportsSemitoneShift:       s.SupportsSemitoneShift,
		SupportsRange:               s.SupportsRange,
	}
}

// MusicCapabilityProfileSpec maps 1:1 to runtimev1.MusicCapabilityProfile,
// shared by music.generate and music.transcribe.
type MusicCapabilityProfileSpec struct {
	LyricsMode                 runtimev1.CapabilityFieldMode
	MaxDurationSeconds         *uint32
	DefaultDurationSeconds     *uint32
	SupportsSeed               bool
	SupportsInstrumental       bool
	SupportsGeneratedScore     bool
	ScoreMode                  runtimev1.CapabilityFieldMode
	ScoreFormats               []runtimev1.MusicScoreFormat
	ScoreConditioning          []runtimev1.MusicScoreConditioning
	MaxScoreBytes              *uint64
	TranscriptionParts         []runtimev1.MusicTranscriptionPart
	TranscriptionOutputFormats []runtimev1.MusicTranscriptionFormat
	SupportsRange              bool
	SupportedOutputFormats     []string
}

// Clone returns a deep copy of m.
func (m *MusicCapabilityProfileSpec) Clone() *MusicCapabilityProfileSpec {
	if m == nil {
		return nil
	}
	return &MusicCapabilityProfileSpec{
		LyricsMode:                 m.LyricsMode,
		MaxDurationSeconds:         cloneUint32Ptr(m.MaxDurationSeconds),
		DefaultDurationSeconds:     cloneUint32Ptr(m.DefaultDurationSeconds),
		SupportsSeed:               m.SupportsSeed,
		SupportsInstrumental:       m.SupportsInstrumental,
		SupportsGeneratedScore:     m.SupportsGeneratedScore,
		ScoreMode:                  m.ScoreMode,
		ScoreFormats:               append([]runtimev1.MusicScoreFormat(nil), m.ScoreFormats...),
		ScoreConditioning:          append([]runtimev1.MusicScoreConditioning(nil), m.ScoreConditioning...),
		MaxScoreBytes:              cloneUint64Ptr(m.MaxScoreBytes),
		TranscriptionParts:         append([]runtimev1.MusicTranscriptionPart(nil), m.TranscriptionParts...),
		TranscriptionOutputFormats: append([]runtimev1.MusicTranscriptionFormat(nil), m.TranscriptionOutputFormats...),
		SupportsRange:              m.SupportsRange,
		SupportedOutputFormats:     append([]string(nil), m.SupportedOutputFormats...),
	}
}

// RealtimeCapabilityProfileSpec maps 1:1 to runtimev1.RealtimeCapabilityProfile.
type RealtimeCapabilityProfileSpec struct {
	SupportedInputCodecs      []string
	SupportedOutputCodecs     []string
	SupportedTurnDetections   []string
	SupportedInteractionModes []string
	SupportsAudioOutput       bool
	SupportsTextInput         bool
	SupportsOwnerContextInput bool
}

// Clone returns a deep copy of rt.
func (rt *RealtimeCapabilityProfileSpec) Clone() *RealtimeCapabilityProfileSpec {
	if rt == nil {
		return nil
	}
	return &RealtimeCapabilityProfileSpec{
		SupportedInputCodecs:      append([]string(nil), rt.SupportedInputCodecs...),
		SupportedOutputCodecs:     append([]string(nil), rt.SupportedOutputCodecs...),
		SupportedTurnDetections:   append([]string(nil), rt.SupportedTurnDetections...),
		SupportedInteractionModes: append([]string(nil), rt.SupportedInteractionModes...),
		SupportsAudioOutput:       rt.SupportsAudioOutput,
		SupportsTextInput:         rt.SupportsTextInput,
		SupportsOwnerContextInput: rt.SupportsOwnerContextInput,
	}
}

// CapabilityProfileSpec is the pure Go model for runtimev1.CapabilityProfile.
//
// Invariants (D-13, D-14):
//   - ContextWindowTokens is the single context-window field; nil means unknown.
//     Runtime MUST NEVER fabricate a fallback default such as 32768.
//   - SilentIgnoreFields is 100% pure UI notice and MUST NEVER block or alter
//     request execution in L1 or L2.
//   - At most one typed detail pointer (Text, Image, Video, Embed, Speech,
//     Realtime, Music) may be populated on a given profile.
type CapabilityProfileSpec struct {
	// ContextWindowTokens is the sole context window projection; nil when unknown.
	ContextWindowTokens *uint64
	// WireDialect is the canonical "<protocol>.<wire_surface>" dialect ID (D-02).
	WireDialect string
	// InputRoles declares accepted media input roles and per-role constraints.
	InputRoles []MediaRoleCapabilitySpec
	// SilentIgnoreFields lists request fields known to be silently ignored by a
	// model/provider. Per D-14 this is 100% pure UI notice — never an execution
	// gate or pre-send rejection rule.
	SilentIgnoreFields []string

	// Typed detail projection (maps 1:1 to CapabilityProfile.detail oneof).
	// At most one pointer may be non-nil.
	Text     *TextCapabilityProfileSpec
	Image    *ImageCapabilityProfileSpec
	Video    *VideoCapabilityProfileSpec
	Embed    *EmbedCapabilityProfileSpec
	Speech   *SpeechCapabilityProfileSpec
	Realtime *RealtimeCapabilityProfileSpec
	Music    *MusicCapabilityProfileSpec
}

// Clone returns a deep copy of p.
func (p *CapabilityProfileSpec) Clone() *CapabilityProfileSpec {
	if p == nil {
		return nil
	}
	cloned := &CapabilityProfileSpec{
		ContextWindowTokens: cloneUint64Ptr(p.ContextWindowTokens),
		WireDialect:         p.WireDialect,
		SilentIgnoreFields:  append([]string(nil), p.SilentIgnoreFields...),
		Text:                p.Text.Clone(),
		Image:               p.Image.Clone(),
		Video:               p.Video.Clone(),
		Embed:               p.Embed.Clone(),
		Speech:              p.Speech.Clone(),
		Realtime:            p.Realtime.Clone(),
		Music:               p.Music.Clone(),
	}
	if p.InputRoles != nil {
		cloned.InputRoles = make([]MediaRoleCapabilitySpec, len(p.InputRoles))
		for i, role := range p.InputRoles {
			cloned.InputRoles[i] = role.Clone()
		}
	}
	return cloned
}

// Validate checks p against CapabilityProfileSpec invariants.
func (p *CapabilityProfileSpec) Validate() error {
	return ValidateCapabilityProfileSpec(p)
}

// ProfileBindingFacts carries the finite, verified per-slot asset facts
// available to a CapabilityProfileProjector without exposing host paths,
// mutable catalog records, or execution-host state.
type ProfileBindingFacts struct {
	RequirementID            string
	ModelAssetID             string
	VerifiedContentID        string
	EntrySHA256              string
	ModelContextWindowTokens *uint64 // nil when unknown (never fabricated)
	EmbeddingDimension       *uint32 // nil when unknown
	EmbeddingInputProtocol   string
	EmbeddingPooling         string
	TemplateIdentity         string
	Architecture             string
	TokenizerFacts           LlamaTokenizerFacts
}

// LlamaTokenizerFactsFromGGUF constructs LlamaTokenizerFacts from bounded
// ggufmeta.TokenizerFacts plus template capability detections.
func LlamaTokenizerFactsFromGGUF(facts ggufmeta.TokenizerFacts, templateToolUse, templateReasoning bool) LlamaTokenizerFacts {
	return LlamaTokenizerFacts{
		BOSToken:          facts.BOSToken,
		EOSToken:          facts.EOSToken,
		SpecialTokens:     append([]string(nil), facts.SpecialTokens...),
		TemplateToolUse:   templateToolUse,
		TemplateReasoning: templateReasoning,
	}
}

// ProfileBindingFactsFromProjection builds ProfileBindingFacts from a verified
// ModelAssetBindingProjection. Zero context window or embedding dimension stays
// nil so unknown facts are never fabricated as defaults.
func ProfileBindingFactsFromProjection(requirementID string, projection ModelAssetBindingProjection) ProfileBindingFacts {
	var embedDim *uint32
	if projection.EmbeddingDimension > 0 {
		v := uint32(projection.EmbeddingDimension)
		embedDim = &v
	}
	return ProfileBindingFacts{
		RequirementID:            strings.TrimSpace(requirementID),
		ModelAssetID:             projection.Descriptor.ModelAssetID,
		VerifiedContentID:        projection.Descriptor.VerifiedContentID,
		EntrySHA256:              projection.Descriptor.EntrySHA256,
		ModelContextWindowTokens: OptionalContextWindowTokens(projection.ModelContextWindowTokens),
		EmbeddingDimension:       embedDim,
		EmbeddingInputProtocol:   projection.EmbeddingInputProtocol,
		EmbeddingPooling:         projection.EmbeddingPooling,
		TemplateIdentity:         projection.TemplateIdentity,
		Architecture:             projection.Architecture,
		TokenizerFacts:           CloneLlamaTokenizerFacts(projection.TokenizerFacts),
	}
}

// ProfileContext is the complete pure input supplied to a
// CapabilityProfileProjector. It carries no host paths, credentials, endpoints,
// mutable catalog records, or execution-host state.
type ProfileContext struct {
	CapabilityContract string
	RecipeID           string
	PortableConfig     *structpb.Struct
	ConfiguredFeatures []string
	PlatformTuple      string
	Bindings           []ProfileBindingFacts
}

// CapabilityProfileProjector is the sole L3 Driver projection seam producing
// canonical CapabilityProfileSpec and VerificationState for Local targets.
type CapabilityProfileProjector interface {
	ProjectCapabilityProfile(ctx ProfileContext) (*CapabilityProfileSpec, VerificationState, runtimev1.LocalCapabilityReason)
}

// TextBehaviorProjectionsFromCapabilityProfile derives Loadout-level
// TextBehaviorCapabilityProjection entries from a CapabilityProfileSpec.Text
// projection. When hasBindings is false, all behaviors remain UNAVAILABLE
// while preserving recipe-level ImplementationSupported metadata.
func TextBehaviorProjectionsFromCapabilityProfile(spec *CapabilityProfileSpec, hasBindings bool) []*runtimev1.TextBehaviorCapabilityProjection {
	if spec == nil || spec.Text == nil {
		return nil
	}
	toolImpl := LlamaFunctionToolUseCapabilityProjection()
	if !hasBindings {
		return llamaFullTextBehaviorProjections(runtimev1.TextBehaviorConfigurationState_TEXT_BEHAVIOR_CONFIGURATION_STATE_UNAVAILABLE)
	}
	t := spec.Text
	result := make([]*runtimev1.TextBehaviorCapabilityProjection, 0, 3)
	for _, kind := range []runtimev1.TextBehaviorKind{
		runtimev1.TextBehaviorKind_TEXT_BEHAVIOR_KIND_TOOL_USE,
		runtimev1.TextBehaviorKind_TEXT_BEHAVIOR_KIND_REASONING,
		runtimev1.TextBehaviorKind_TEXT_BEHAVIOR_KIND_STRUCTURED_OUTPUT,
	} {
		projection := &runtimev1.TextBehaviorCapabilityProjection{Kind: kind, ImplementationSupported: true}
		switch kind {
		case runtimev1.TextBehaviorKind_TEXT_BEHAVIOR_KIND_TOOL_USE:
			projection.ImplementationToolUse = toolImpl
			if t.ToolUse != nil {
				projection.ConfigurationState = runtimev1.TextBehaviorConfigurationState_TEXT_BEHAVIOR_CONFIGURATION_STATE_CONFIGURED
				projection.ConfiguredToolUse, _ = proto.Clone(t.ToolUse).(*runtimev1.ToolUseCapabilityProjection)
			} else {
				projection.ConfigurationState = runtimev1.TextBehaviorConfigurationState_TEXT_BEHAVIOR_CONFIGURATION_STATE_UNAVAILABLE
				projection.Reasons = []runtimev1.LocalCapabilityReason{runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_TEXT_BEHAVIOR_UNAVAILABLE}
			}
		case runtimev1.TextBehaviorKind_TEXT_BEHAVIOR_KIND_REASONING:
			if t.Reasoning != nil && (t.Reasoning.GetSupportsAdaptive() || t.Reasoning.GetSupportsRequired()) {
				projection.ConfigurationState = runtimev1.TextBehaviorConfigurationState_TEXT_BEHAVIOR_CONFIGURATION_STATE_CONFIGURED
			} else {
				projection.ConfigurationState = runtimev1.TextBehaviorConfigurationState_TEXT_BEHAVIOR_CONFIGURATION_STATE_UNAVAILABLE
				projection.Reasons = []runtimev1.LocalCapabilityReason{runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_TEXT_BEHAVIOR_UNAVAILABLE}
			}
		case runtimev1.TextBehaviorKind_TEXT_BEHAVIOR_KIND_STRUCTURED_OUTPUT:
			if t.StructuredOutput != nil && (t.StructuredOutput.GetJsonObjectSync() || t.StructuredOutput.GetJsonObjectStream() ||
				t.StructuredOutput.GetStrictJsonSchemaSync() || t.StructuredOutput.GetStrictJsonSchemaStream()) {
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

// OptionalContextWindowTokens converts an observed token window to *uint64.
// When tokens is 0 (unknown), it returns nil and NEVER fabricates a fallback
// default such as 32768.
func OptionalContextWindowTokens(tokens uint64) *uint64 {
	if tokens == 0 {
		return nil
	}
	v := tokens
	return &v
}

// ValidateWireDialect enforces canonical D-02 syntax "<protocol>.<wire_surface>",
// rejecting empty strings, unqualified names (e.g. "unknown"), legacy slash
// dialect strings, whitespace, or non-canonical characters.
func ValidateWireDialect(dialect string) error {
	if dialect == "" {
		return errors.New("wire_dialect is required")
	}
	if strings.TrimSpace(dialect) != dialect {
		return fmt.Errorf("wire_dialect %q must not contain leading or trailing whitespace", dialect)
	}
	protocol, surface, ok := strings.Cut(dialect, ".")
	if !ok || strings.Contains(surface, ".") {
		return fmt.Errorf("wire_dialect %q must use canonical <protocol>.<wire_surface> format", dialect)
	}
	if !isCanonicalDialectSegment(protocol) || !isCanonicalDialectSegment(surface) {
		return fmt.Errorf("wire_dialect %q contains invalid <protocol>.<wire_surface> segment", dialect)
	}
	return nil
}

// ValidateCapabilityProfileSpec validates structural and domain invariants on spec.
func ValidateCapabilityProfileSpec(spec *CapabilityProfileSpec) error {
	return ValidateCapabilityProfileSpecWithDialects(spec, nil)
}

// ValidateCapabilityProfileSpecWithDialects validates spec and, when
// isKnownDialect is non-nil, rejects any WireDialect not recognized by it.
func ValidateCapabilityProfileSpecWithDialects(spec *CapabilityProfileSpec, isKnownDialect func(string) bool) error {
	if spec == nil {
		return errors.New("capability profile is required")
	}
	if err := ValidateWireDialect(spec.WireDialect); err != nil {
		return fmt.Errorf("capability profile: %w", err)
	}
	if isKnownDialect != nil && !isKnownDialect(spec.WireDialect) {
		return fmt.Errorf("capability profile: unknown wire_dialect %q", spec.WireDialect)
	}
	if spec.ContextWindowTokens != nil && *spec.ContextWindowTokens == 0 {
		return errors.New("capability profile: context_window_tokens must be positive when set; leave nil when unknown")
	}
	if err := validateInputRoles(spec.InputRoles); err != nil {
		return fmt.Errorf("capability profile: %w", err)
	}
	for _, field := range spec.SilentIgnoreFields {
		if strings.TrimSpace(field) == "" {
			return errors.New("capability profile: silent_ignore_fields must not contain empty entries")
		}
	}
	if err := validateDetailOneof(spec); err != nil {
		return fmt.Errorf("capability profile: %w", err)
	}
	return nil
}

// NormalizeCapabilityProfileSpec returns a deep-cloned, canonically normalized
// copy of spec and validates it fail-closed. Unknown ContextWindowTokens (nil)
// remains nil and is never replaced by a fabricated default.
func NormalizeCapabilityProfileSpec(spec *CapabilityProfileSpec) (*CapabilityProfileSpec, error) {
	return NormalizeCapabilityProfileSpecWithDialects(spec, nil)
}

// NormalizeCapabilityProfileSpecWithDialects normalizes and validates spec,
// checking WireDialect against isKnownDialect when non-nil.
func NormalizeCapabilityProfileSpecWithDialects(spec *CapabilityProfileSpec, isKnownDialect func(string) bool) (*CapabilityProfileSpec, error) {
	if spec == nil {
		return nil, errors.New("capability profile is required")
	}
	normalized := spec.Clone()
	normalized.WireDialect = strings.TrimSpace(normalized.WireDialect)
	for i := range normalized.InputRoles {
		normalized.InputRoles[i].AcceptedMIMETypes = normalizeLowerStringSet(normalized.InputRoles[i].AcceptedMIMETypes)
	}
	normalized.SilentIgnoreFields = normalizeSortedStringSet(normalized.SilentIgnoreFields)
	if normalized.Text != nil {
		normalized.Text.AcceptedAttachmentMIMEs = normalizeLowerStringSet(normalized.Text.AcceptedAttachmentMIMEs)
	}
	if normalized.Image != nil {
		normalized.Image.SupportedOutputFormats = normalizeLowerStringSet(normalized.Image.SupportedOutputFormats)
		normalized.Image.SupportedBackgrounds = normalizeLowerStringSet(normalized.Image.SupportedBackgrounds)
		normalized.Image.SupportedSizes = normalizeUniqueStringList(normalized.Image.SupportedSizes)
		normalized.Image.SupportedAspectRatios = normalizeUniqueStringList(normalized.Image.SupportedAspectRatios)
		normalized.Image.SupportedScales = normalizeUniqueUint32List(normalized.Image.SupportedScales)
	}
	if normalized.Video != nil {
		normalized.Video.SupportedModes = normalizeLowerStringSet(normalized.Video.SupportedModes)
		normalized.Video.SupportedResolutions = normalizeUniqueStringList(normalized.Video.SupportedResolutions)
		normalized.Video.SupportedAspectRatios = normalizeUniqueStringList(normalized.Video.SupportedAspectRatios)
		normalized.Video.SupportedDurationSeconds = normalizeUniqueUint32List(normalized.Video.SupportedDurationSeconds)
		normalized.Video.SupportedScales = normalizeUniqueUint32List(normalized.Video.SupportedScales)
	}
	if normalized.Embed != nil {
		normalized.Embed.SupportedPurposes = normalizeLowerStringSet(normalized.Embed.SupportedPurposes)
	}
	if normalized.Speech != nil {
		normalized.Speech.SupportedAudioFormats = normalizeLowerStringSet(normalized.Speech.SupportedAudioFormats)
		normalized.Speech.SupportedLanguages = normalizeUniqueStringList(normalized.Speech.SupportedLanguages)
		normalized.Speech.SupportedVoiceRefKinds = normalizeUniqueEnumList(normalized.Speech.SupportedVoiceRefKinds)
	}
	if normalized.Realtime != nil {
		normalized.Realtime.SupportedInputCodecs = normalizeLowerStringSet(normalized.Realtime.SupportedInputCodecs)
		normalized.Realtime.SupportedOutputCodecs = normalizeLowerStringSet(normalized.Realtime.SupportedOutputCodecs)
		normalized.Realtime.SupportedTurnDetections = normalizeLowerStringSet(normalized.Realtime.SupportedTurnDetections)
		normalized.Realtime.SupportedInteractionModes = normalizeLowerStringSet(normalized.Realtime.SupportedInteractionModes)
	}
	if normalized.Music != nil {
		normalized.Music.ScoreFormats = normalizeUniqueEnumList(normalized.Music.ScoreFormats)
		normalized.Music.ScoreConditioning = normalizeUniqueEnumList(normalized.Music.ScoreConditioning)
		normalized.Music.TranscriptionParts = normalizeUniqueEnumList(normalized.Music.TranscriptionParts)
		normalized.Music.TranscriptionOutputFormats = normalizeUniqueEnumList(normalized.Music.TranscriptionOutputFormats)
		normalized.Music.SupportedOutputFormats = normalizeLowerStringSet(normalized.Music.SupportedOutputFormats)
	}
	if err := ValidateCapabilityProfileSpecWithDialects(normalized, isKnownDialect); err != nil {
		return nil, err
	}
	return normalized, nil
}

func validateInputRoles(roles []MediaRoleCapabilitySpec) error {
	type roleKindKey struct {
		role MediaInputRole
		kind MediaKind
	}
	seen := make(map[roleKindKey]struct{}, len(roles))
	for _, role := range roles {
		if err := role.Validate(); err != nil {
			return err
		}
		key := roleKindKey{role: role.Role, kind: role.MediaKind}
		if _, dup := seen[key]; dup {
			return fmt.Errorf("duplicate input_roles entry for (%s, %s)", role.Role, role.MediaKind)
		}
		seen[key] = struct{}{}
	}
	return nil
}

func validateDetailOneof(spec *CapabilityProfileSpec) error {
	detailCount := 0
	if spec.Text != nil {
		detailCount++
		for _, mimeType := range spec.Text.AcceptedAttachmentMIMEs {
			if err := validateMIMEType(mimeType); err != nil {
				return fmt.Errorf("text detail: %w", err)
			}
		}
	}
	if spec.Image != nil {
		detailCount++
		if spec.Image.MaxN != nil && *spec.Image.MaxN == 0 {
			return errors.New("image detail: max_n must be positive when set")
		}
		if spec.Image.MaxTotalInputBytes != nil && *spec.Image.MaxTotalInputBytes == 0 {
			return errors.New("image detail: max_total_input_bytes must be positive when set")
		}
		for _, ct := range spec.Image.SupportedControlTypes {
			if ct == runtimev1.ImageControlType_IMAGE_CONTROL_TYPE_UNSPECIFIED {
				return errors.New("image detail: supported_control_types must not contain unspecified")
			}
		}
		for _, scale := range spec.Image.SupportedScales {
			if scale == 0 {
				return errors.New("image detail: supported_scales must be positive")
			}
		}
	}
	if spec.Video != nil {
		detailCount++
		if spec.Video.MaxTotalInputBytes != nil && *spec.Video.MaxTotalInputBytes == 0 {
			return errors.New("video detail: max_total_input_bytes must be positive when set")
		}
		for _, sec := range spec.Video.SupportedDurationSeconds {
			if sec == 0 {
				return errors.New("video detail: supported_duration_seconds must be positive")
			}
		}
		for _, scale := range spec.Video.SupportedScales {
			if scale == 0 {
				return errors.New("video detail: supported_scales must be positive")
			}
		}
	}
	if spec.Embed != nil {
		detailCount++
		if spec.Embed.OutputDimension != nil && *spec.Embed.OutputDimension == 0 {
			return errors.New("embed detail: output_dimension must be positive when set; leave nil when unknown")
		}
		if spec.Embed.MaxBatchSize != nil && *spec.Embed.MaxBatchSize == 0 {
			return errors.New("embed detail: max_batch_size must be positive when set")
		}
	}
	if spec.Speech != nil {
		detailCount++
		if spec.Speech.MaxReferenceBytes != nil && *spec.Speech.MaxReferenceBytes == 0 {
			return errors.New("speech detail: max_reference_bytes must be positive when set")
		}
		if spec.Speech.MaxReferenceDurationSeconds != nil && *spec.Speech.MaxReferenceDurationSeconds == 0 {
			return errors.New("speech detail: max_reference_duration_seconds must be positive when set")
		}
		for _, kind := range spec.Speech.SupportedVoiceRefKinds {
			if err := validateVoiceReferenceKind(kind); err != nil {
				return fmt.Errorf("speech detail: %w", err)
			}
		}
		if err := validateCapabilityFieldMode("speech detail: reference_text_mode", spec.Speech.ReferenceTextMode); err != nil {
			return err
		}
		if spec.Speech.MaxSourceDurationSeconds != nil && *spec.Speech.MaxSourceDurationSeconds == 0 {
			return errors.New("speech detail: max_source_duration_seconds must be positive when set")
		}
		if spec.Speech.MinSemitoneShift != nil && spec.Speech.MaxSemitoneShift != nil && *spec.Speech.MinSemitoneShift > *spec.Speech.MaxSemitoneShift {
			return errors.New("speech detail: min_semitone_shift must not exceed max_semitone_shift")
		}
	}
	if spec.Realtime != nil {
		detailCount++
	}
	if spec.Music != nil {
		detailCount++
		if err := validateCapabilityFieldMode("music detail: lyrics_mode", spec.Music.LyricsMode); err != nil {
			return err
		}
		if err := validateCapabilityFieldMode("music detail: score_mode", spec.Music.ScoreMode); err != nil {
			return err
		}
		for _, format := range spec.Music.ScoreFormats {
			if err := validateMusicScoreFormat(format); err != nil {
				return fmt.Errorf("music detail: %w", err)
			}
		}
		for _, cond := range spec.Music.ScoreConditioning {
			if err := validateMusicScoreConditioning(cond); err != nil {
				return fmt.Errorf("music detail: %w", err)
			}
		}
		for _, part := range spec.Music.TranscriptionParts {
			if err := validateMusicTranscriptionPart(part); err != nil {
				return fmt.Errorf("music detail: %w", err)
			}
		}
		for _, format := range spec.Music.TranscriptionOutputFormats {
			if err := validateMusicTranscriptionFormat(format); err != nil {
				return fmt.Errorf("music detail: %w", err)
			}
		}
		if spec.Music.MaxDurationSeconds != nil && *spec.Music.MaxDurationSeconds == 0 {
			return errors.New("music detail: max_duration_seconds must be positive when set")
		}
		if spec.Music.DefaultDurationSeconds != nil && *spec.Music.DefaultDurationSeconds == 0 {
			return errors.New("music detail: default_duration_seconds must be positive when set")
		}
		if spec.Music.MaxScoreBytes != nil && *spec.Music.MaxScoreBytes == 0 {
			return errors.New("music detail: max_score_bytes must be positive when set")
		}
	}
	if detailCount > 1 {
		return fmt.Errorf("at most one typed detail may be set (got %d)", detailCount)
	}
	return nil
}

func isCanonicalDialectSegment(segment string) bool {
	if segment == "" {
		return false
	}
	for i := 0; i < len(segment); i++ {
		ch := segment[i]
		if i == 0 {
			if ch < 'a' || ch > 'z' {
				return false
			}
			continue
		}
		isLower := ch >= 'a' && ch <= 'z'
		isDigit := ch >= '0' && ch <= '9'
		if !isLower && !isDigit && ch != '_' {
			return false
		}
	}
	return true
}

func validateMIMEType(raw string) error {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || trimmed != raw {
		return fmt.Errorf("invalid mime type %q", raw)
	}
	major, minor, ok := strings.Cut(trimmed, "/")
	if !ok || major == "" || minor == "" || strings.Contains(minor, "/") || strings.ContainsAny(trimmed, " \t\r\n") {
		return fmt.Errorf("invalid mime type %q", raw)
	}
	return nil
}

func normalizeLowerStringSet(values []string) []string {
	if len(values) == 0 {
		return nil
	}
	seen := make(map[string]struct{}, len(values))
	result := make([]string, 0, len(values))
	for _, value := range values {
		normalized := strings.ToLower(strings.TrimSpace(value))
		if normalized == "" {
			continue
		}
		if _, exists := seen[normalized]; exists {
			continue
		}
		seen[normalized] = struct{}{}
		result = append(result, normalized)
	}
	return result
}

func normalizeUniqueStringList(values []string) []string {
	if len(values) == 0 {
		return nil
	}
	seen := make(map[string]struct{}, len(values))
	result := make([]string, 0, len(values))
	for _, value := range values {
		normalized := strings.TrimSpace(value)
		if normalized == "" {
			continue
		}
		if _, exists := seen[normalized]; exists {
			continue
		}
		seen[normalized] = struct{}{}
		result = append(result, normalized)
	}
	return result
}

func normalizeSortedStringSet(values []string) []string {
	result := normalizeUniqueStringList(values)
	sort.Strings(result)
	return result
}

func cloneUint32Ptr(v *uint32) *uint32 {
	if v == nil {
		return nil
	}
	c := *v
	return &c
}

func cloneUint64Ptr(v *uint64) *uint64 {
	if v == nil {
		return nil
	}
	c := *v
	return &c
}

func normalizeUniqueUint32List(values []uint32) []uint32 {
	if len(values) == 0 {
		return nil
	}
	seen := make(map[uint32]struct{}, len(values))
	result := make([]uint32, 0, len(values))
	for _, value := range values {
		if _, exists := seen[value]; exists {
			continue
		}
		seen[value] = struct{}{}
		result = append(result, value)
	}
	return result
}

func normalizeUniqueEnumList[T ~int32](values []T) []T {
	if len(values) == 0 {
		return nil
	}
	seen := make(map[T]struct{}, len(values))
	result := make([]T, 0, len(values))
	for _, value := range values {
		if _, exists := seen[value]; exists {
			continue
		}
		seen[value] = struct{}{}
		result = append(result, value)
	}
	return result
}

func cloneInt32Ptr(v *int32) *int32 {
	if v == nil {
		return nil
	}
	c := *v
	return &c
}

func validateCapabilityFieldMode(field string, value runtimev1.CapabilityFieldMode) error {
	switch value {
	case runtimev1.CapabilityFieldMode_CAPABILITY_FIELD_MODE_UNSPECIFIED,
		runtimev1.CapabilityFieldMode_CAPABILITY_FIELD_MODE_UNSUPPORTED,
		runtimev1.CapabilityFieldMode_CAPABILITY_FIELD_MODE_OPTIONAL,
		runtimev1.CapabilityFieldMode_CAPABILITY_FIELD_MODE_REQUIRED:
		return nil
	default:
		return fmt.Errorf("%s has invalid value %v", field, value)
	}
}

func validateVoiceReferenceKind(value runtimev1.VoiceReferenceKind) error {
	switch value {
	case runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_PRESET,
		runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_VOICE_ASSET,
		runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_PROVIDER_VOICE_REF:
		return nil
	default:
		return fmt.Errorf("supported_voice_ref_kinds has invalid value %v", value)
	}
}

func validateMusicScoreFormat(value runtimev1.MusicScoreFormat) error {
	switch value {
	case runtimev1.MusicScoreFormat_MUSIC_SCORE_FORMAT_ABC,
		runtimev1.MusicScoreFormat_MUSIC_SCORE_FORMAT_MIDI:
		return nil
	default:
		return fmt.Errorf("score_formats has invalid value %v", value)
	}
}

func validateMusicScoreConditioning(value runtimev1.MusicScoreConditioning) error {
	switch value {
	case runtimev1.MusicScoreConditioning_MUSIC_SCORE_CONDITIONING_MELODY_ONLY,
		runtimev1.MusicScoreConditioning_MUSIC_SCORE_CONDITIONING_MELODY_AND_HARMONY:
		return nil
	default:
		return fmt.Errorf("score_conditioning has invalid value %v", value)
	}
}

func validateMusicTranscriptionPart(value runtimev1.MusicTranscriptionPart) error {
	switch value {
	case runtimev1.MusicTranscriptionPart_MUSIC_TRANSCRIPTION_PART_VOCAL_MELODY,
		runtimev1.MusicTranscriptionPart_MUSIC_TRANSCRIPTION_PART_LEAD_SHEET,
		runtimev1.MusicTranscriptionPart_MUSIC_TRANSCRIPTION_PART_FULL_ARRANGEMENT,
		runtimev1.MusicTranscriptionPart_MUSIC_TRANSCRIPTION_PART_NOTE_EVENTS:
		return nil
	default:
		return fmt.Errorf("transcription_parts has invalid value %v", value)
	}
}

func validateMusicTranscriptionFormat(value runtimev1.MusicTranscriptionFormat) error {
	switch value {
	case runtimev1.MusicTranscriptionFormat_MUSIC_TRANSCRIPTION_FORMAT_ABC,
		runtimev1.MusicTranscriptionFormat_MUSIC_TRANSCRIPTION_FORMAT_MIDI,
		runtimev1.MusicTranscriptionFormat_MUSIC_TRANSCRIPTION_FORMAT_TIMELINE:
		return nil
	default:
		return fmt.Errorf("transcription_output_formats has invalid value %v", value)
	}
}

// ToProto converts VerificationState to its canonical protobuf enum.
func (s VerificationState) ToProto() runtimev1.VerificationState {
	switch s {
	case VerificationStateVerified:
		return runtimev1.VerificationState_VERIFICATION_STATE_VERIFIED
	case VerificationStateUnverified:
		return runtimev1.VerificationState_VERIFICATION_STATE_UNVERIFIED
	default:
		return runtimev1.VerificationState_VERIFICATION_STATE_UNSPECIFIED
	}
}

// VerificationStateFromProto converts a protobuf VerificationState into its Go enum.
func VerificationStateFromProto(state runtimev1.VerificationState) VerificationState {
	switch state {
	case runtimev1.VerificationState_VERIFICATION_STATE_VERIFIED:
		return VerificationStateVerified
	case runtimev1.VerificationState_VERIFICATION_STATE_UNVERIFIED:
		return VerificationStateUnverified
	default:
		return ""
	}
}

// ToProto converts CapabilityProfileSpec into runtimev1.CapabilityProfile.
// ContextWindowTokens remains nil when unknown (never fabricated).
func (p *CapabilityProfileSpec) ToProto() *runtimev1.CapabilityProfile {
	if p == nil {
		return nil
	}
	out := &runtimev1.CapabilityProfile{
		ContextWindowTokens: cloneUint64Ptr(p.ContextWindowTokens),
		WireDialect:         strings.TrimSpace(p.WireDialect),
		SilentIgnoreFields:  append([]string(nil), p.SilentIgnoreFields...),
	}
	if len(p.InputRoles) > 0 {
		out.InputRoles = make([]*runtimev1.MediaRoleCapability, 0, len(p.InputRoles))
		for _, role := range p.InputRoles {
			out.InputRoles = append(out.InputRoles, &runtimev1.MediaRoleCapability{
				Role:              mediaInputRoleToProto(role.Role),
				MediaKind:         mediaKindToProto(role.MediaKind),
				MinItems:          role.MinItems,
				MaxItems:          cloneUint32Ptr(role.MaxItems),
				MaxItemBytes:      cloneUint64Ptr(role.MaxItemBytes),
				AcceptedMimeTypes: append([]string(nil), role.AcceptedMIMETypes...),
				CarrierMode:       mediaCarrierModeToProto(role.CarrierMode),
			})
		}
	}
	switch {
	case p.Text != nil:
		t := p.Text.Clone()
		out.Detail = &runtimev1.CapabilityProfile_Text{
			Text: &runtimev1.TextCapabilityProfile{
				ToolUse:                 t.ToolUse,
				Reasoning:               t.Reasoning,
				StructuredOutput:        t.StructuredOutput,
				Replay:                  t.Replay,
				SupportsStreaming:       t.SupportsStreaming,
				AcceptedAttachmentMimes: append([]string(nil), t.AcceptedAttachmentMIMEs...),
			},
		}
	case p.Image != nil:
		img := p.Image.Clone()
		out.Detail = &runtimev1.CapabilityProfile_Image{
			Image: &runtimev1.ImageCapabilityProfile{
				SupportedControlTypes:  append([]runtimev1.ImageControlType(nil), img.SupportedControlTypes...),
				SupportedOutputFormats: append([]string(nil), img.SupportedOutputFormats...),
				SupportedSizes:         append([]string(nil), img.SupportedSizes...),
				SupportedBackgrounds:   append([]string(nil), img.SupportedBackgrounds...),
				SupportedAspectRatios:  append([]string(nil), img.SupportedAspectRatios...),
				MaxN:                   cloneUint32Ptr(img.MaxN),
				SupportsNegativePrompt: img.SupportsNegativePrompt,
				SupportsSeed:           img.SupportsSeed,
				SupportsStrength:       img.SupportsStrength,
				MaxTotalInputBytes:     cloneUint64Ptr(img.MaxTotalInputBytes),
				SupportedScales:        append([]uint32(nil), img.SupportedScales...),
			},
		}
	case p.Video != nil:
		vid := p.Video.Clone()
		out.Detail = &runtimev1.CapabilityProfile_Video{
			Video: &runtimev1.VideoCapabilityProfile{
				SupportedModes:           append([]string(nil), vid.SupportedModes...),
				SupportedResolutions:     append([]string(nil), vid.SupportedResolutions...),
				SupportedAspectRatios:    append([]string(nil), vid.SupportedAspectRatios...),
				SupportedDurationSeconds: append([]uint32(nil), vid.SupportedDurationSeconds...),
				SupportsGenerateAudio:    vid.SupportsGenerateAudio,
				SupportsReturnLastFrame:  vid.SupportsReturnLastFrame,
				SupportsNegativePrompt:   vid.SupportsNegativePrompt,
				SupportsSeed:             vid.SupportsSeed,
				MaxTotalInputBytes:       cloneUint64Ptr(vid.MaxTotalInputBytes),
				SupportedScales:          append([]uint32(nil), vid.SupportedScales...),
			},
		}
	case p.Embed != nil:
		emb := p.Embed.Clone()
		out.Detail = &runtimev1.CapabilityProfile_Embed{
			Embed: &runtimev1.EmbedCapabilityProfile{
				OutputDimension:          cloneUint32Ptr(emb.OutputDimension),
				SupportsCustomDimensions: emb.SupportsCustomDimensions,
				SupportedPurposes:        append([]string(nil), emb.SupportedPurposes...),
				MaxBatchSize:             cloneUint32Ptr(emb.MaxBatchSize),
			},
		}
	case p.Speech != nil:
		sp := p.Speech.Clone()
		out.Detail = &runtimev1.CapabilityProfile_Speech{
			Speech: &runtimev1.SpeechCapabilityProfile{
				SupportedAudioFormats:       append([]string(nil), sp.SupportedAudioFormats...),
				SupportedLanguages:          append([]string(nil), sp.SupportedLanguages...),
				SupportsNativeStreaming:     sp.SupportsNativeStreaming,
				SupportsLanguageSelection:   sp.SupportsLanguageSelection,
				SupportsTimestamps:          sp.SupportsTimestamps,
				SupportsDiarization:         sp.SupportsDiarization,
				SupportsVoiceCloning:        sp.SupportsVoiceCloning,
				SupportedVoiceRefKinds:      append([]runtimev1.VoiceReferenceKind(nil), sp.SupportedVoiceRefKinds...),
				MaxReferenceBytes:           cloneUint64Ptr(sp.MaxReferenceBytes),
				MaxReferenceDurationSeconds: cloneUint32Ptr(sp.MaxReferenceDurationSeconds),
				ReferenceTextMode:           sp.ReferenceTextMode,
				MinSemitoneShift:            cloneInt32Ptr(sp.MinSemitoneShift),
				MaxSemitoneShift:            cloneInt32Ptr(sp.MaxSemitoneShift),
				MaxSourceDurationSeconds:    cloneUint32Ptr(sp.MaxSourceDurationSeconds),
				SupportsSemitoneShift:       sp.SupportsSemitoneShift,
				SupportsRange:               sp.SupportsRange,
			},
		}
	case p.Realtime != nil:
		rt := p.Realtime.Clone()
		out.Detail = &runtimev1.CapabilityProfile_Realtime{
			Realtime: &runtimev1.RealtimeCapabilityProfile{
				SupportedInputCodecs:      append([]string(nil), rt.SupportedInputCodecs...),
				SupportedOutputCodecs:     append([]string(nil), rt.SupportedOutputCodecs...),
				SupportedTurnDetections:   append([]string(nil), rt.SupportedTurnDetections...),
				SupportedInteractionModes: append([]string(nil), rt.SupportedInteractionModes...),
				SupportsAudioOutput:       rt.SupportsAudioOutput,
				SupportsTextInput:         rt.SupportsTextInput,
				SupportsOwnerContextInput: rt.SupportsOwnerContextInput,
			},
		}
	case p.Music != nil:
		mus := p.Music.Clone()
		out.Detail = &runtimev1.CapabilityProfile_Music{
			Music: &runtimev1.MusicCapabilityProfile{
				LyricsMode:                 mus.LyricsMode,
				MaxDurationSeconds:         cloneUint32Ptr(mus.MaxDurationSeconds),
				DefaultDurationSeconds:     cloneUint32Ptr(mus.DefaultDurationSeconds),
				SupportsSeed:               mus.SupportsSeed,
				SupportsInstrumental:       mus.SupportsInstrumental,
				SupportsGeneratedScore:     mus.SupportsGeneratedScore,
				ScoreMode:                  mus.ScoreMode,
				ScoreFormats:               append([]runtimev1.MusicScoreFormat(nil), mus.ScoreFormats...),
				ScoreConditioning:          append([]runtimev1.MusicScoreConditioning(nil), mus.ScoreConditioning...),
				MaxScoreBytes:              cloneUint64Ptr(mus.MaxScoreBytes),
				TranscriptionParts:         append([]runtimev1.MusicTranscriptionPart(nil), mus.TranscriptionParts...),
				TranscriptionOutputFormats: append([]runtimev1.MusicTranscriptionFormat(nil), mus.TranscriptionOutputFormats...),
				SupportsRange:              mus.SupportsRange,
				SupportedOutputFormats:     append([]string(nil), mus.SupportedOutputFormats...),
			},
		}
	}
	return out
}

func mediaInputRoleToProto(role MediaInputRole) runtimev1.MediaInputRole {
	switch role {
	case MediaInputRoleSource:
		return runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE
	case MediaInputRoleReference:
		return runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE
	case MediaInputRoleMask:
		return runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_MASK
	case MediaInputRoleMarkup:
		return runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_MARKUP
	case MediaInputRoleControl:
		return runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_CONTROL
	case MediaInputRoleIdentity:
		return runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_IDENTITY
	case MediaInputRolePerformance:
		return runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_PERFORMANCE
	case MediaInputRoleFirstFrame:
		return runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_FIRST_FRAME
	case MediaInputRoleLastFrame:
		return runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_LAST_FRAME
	case MediaInputRoleScore:
		return runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SCORE
	default:
		return runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_UNSPECIFIED
	}
}

func mediaKindToProto(kind MediaKind) runtimev1.MediaKind {
	switch kind {
	case MediaKindImage:
		return runtimev1.MediaKind_MEDIA_KIND_IMAGE
	case MediaKindVideo:
		return runtimev1.MediaKind_MEDIA_KIND_VIDEO
	case MediaKindAudio:
		return runtimev1.MediaKind_MEDIA_KIND_AUDIO
	case MediaKindDocument:
		return runtimev1.MediaKind_MEDIA_KIND_DOCUMENT
	case MediaKindScore:
		return runtimev1.MediaKind_MEDIA_KIND_SCORE
	default:
		return runtimev1.MediaKind_MEDIA_KIND_UNSPECIFIED
	}
}

func mediaCarrierModeToProto(mode MediaCarrierMode) runtimev1.MediaCarrierMode {
	switch mode {
	case MediaCarrierModeArtifactOnly:
		return runtimev1.MediaCarrierMode_MEDIA_CARRIER_MODE_ARTIFACT_ONLY
	case MediaCarrierModeHTTPSURLOnly:
		return runtimev1.MediaCarrierMode_MEDIA_CARRIER_MODE_HTTPS_URL_ONLY
	case MediaCarrierModeArtifactOrHTTPSURL:
		return runtimev1.MediaCarrierMode_MEDIA_CARRIER_MODE_ARTIFACT_OR_HTTPS_URL
	default:
		return runtimev1.MediaCarrierMode_MEDIA_CARRIER_MODE_UNSPECIFIED
	}
}
