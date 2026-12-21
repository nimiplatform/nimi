package nimillm

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"net/http"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
)

const (
	// DialectTypeSafeSystemOne is the canonical D-02 wire dialect ID for
	// TypeSafe System One text.decide, which enforces strict error-body
	// discarding (D-03).
	DialectTypeSafeSystemOne = "typesafe.systemone"
	DialectGeminiDecisions   = "gemini.decisions"

	// DialectGeminiOmniVideo is the canonical D-02 wire dialect ID for
	// Gemini Omni async video generation.
	DialectGeminiOmniVideo = "gemini.omni_video"

	maxDialectIDLength = 128
	maxWireModelIDLen  = 256
)

// Sentinel errors returned by dialect identity validation and target checks.
var (
	ErrInvalidDialectID     = errors.New("nimillm: invalid dialect id")
	ErrInvalidDialectTarget = errors.New("nimillm: invalid dialect target")
)

// ValidateDialectID enforces the canonical D-02 "<protocol>.<wire_surface>"
// lowercase ASCII syntax ([a-z][a-z0-9_]*\.[a-z][a-z0-9_]*), rejecting empty
// strings, uppercase letters, slashes, hyphens, whitespace, extra dots,
// non-ASCII runes, and oversized identifiers.
func ValidateDialectID(id string) error {
	_, _, err := ParseDialectID(id)
	return err
}

// ParseDialectID validates id against D-02 "<protocol>.<wire_surface>" syntax
// and returns its (protocol, wireSurface) segments.
func ParseDialectID(id string) (string, string, error) {
	if id == "" {
		return "", "", fmt.Errorf("%w: dialect id is required", ErrInvalidDialectID)
	}
	if len(id) > maxDialectIDLength {
		return "", "", fmt.Errorf("%w: dialect id exceeds %d bytes", ErrInvalidDialectID, maxDialectIDLength)
	}
	if strings.TrimSpace(id) != id {
		return "", "", fmt.Errorf("%w: dialect id %q must not contain leading or trailing whitespace", ErrInvalidDialectID, id)
	}
	protocol, wireSurface, ok := strings.Cut(id, ".")
	if !ok || strings.Contains(wireSurface, ".") {
		return "", "", fmt.Errorf("%w: %q must use canonical <protocol>.<wire_surface> format", ErrInvalidDialectID, id)
	}
	if !isCanonicalDialectToken(protocol) || !isCanonicalDialectToken(wireSurface) {
		return "", "", fmt.Errorf("%w: %q contains invalid lowercase ASCII segment", ErrInvalidDialectID, id)
	}
	return protocol, wireSurface, nil
}

func isCanonicalDialectToken(segment string) bool {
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

// AuthKind identifies how credentials are attached for a DialectTarget.
type AuthKind string

const (
	AuthKindUnspecified  AuthKind = ""
	AuthKindBearer       AuthKind = "bearer"
	AuthKindToken        AuthKind = "token"
	AuthKindRawKey       AuthKind = "raw_key"
	AuthKindAPIKeyHeader AuthKind = "api_key_header"
	AuthKindOAuthBearer  AuthKind = "oauth_bearer"
	AuthKindSigV4        AuthKind = "sigv4"
	AuthKindNone         AuthKind = "none"
)

// IsValid reports whether k is a recognized AuthKind (including empty/unspecified).
func (k AuthKind) IsValid() bool {
	switch k {
	case AuthKindUnspecified,
		AuthKindBearer,
		AuthKindToken,
		AuthKindRawKey,
		AuthKindAPIKeyHeader,
		AuthKindOAuthBearer,
		AuthKindSigV4,
		AuthKindNone:
		return true
	default:
		return false
	}
}

// ReasoningWireMode names the wire field encoding used to pass reasoning
// controls on a text dialect (v2.1 §5.3).
type ReasoningWireMode string

const (
	ReasoningWireModeNone            ReasoningWireMode = ""
	ReasoningWireModeReasoningEffort ReasoningWireMode = "reasoning_effort"
	ReasoningWireModeReasoningObject ReasoningWireMode = "reasoning_object"
	ReasoningWireModeThinkingObject  ReasoningWireMode = "thinking_object"
	ReasoningWireModeEnableThinking  ReasoningWireMode = "enable_thinking"
	ReasoningWireModeReasoningSplit  ReasoningWireMode = "reasoning_split"
	ReasoningWireModeThinkingConfig  ReasoningWireMode = "thinking_config"
)

// ContinuityCarrier names how a text dialect replays prior assistant reasoning
// blocks across turns (v2.1 §5.3).
type ContinuityCarrier string

const (
	ContinuityCarrierNone             ContinuityCarrier = ""
	ContinuityCarrierReasoningContent ContinuityCarrier = "reasoning_content"
	ContinuityCarrierReasoning        ContinuityCarrier = "reasoning"
	ContinuityCarrierThinkingBlocks   ContinuityCarrier = "thinking_blocks"
	ContinuityCarrierThoughtSignature ContinuityCarrier = "thought_signature"
	ContinuityCarrierContentThinking  ContinuityCarrier = "content_thinking"
)

// DialectQuirks folds provider-level wire compatibility differences onto a
// shared canonical protocol dialect (D-02) without minting per-vendor dialect
// IDs or per-model allowlists.
// EmbedPurposeMode declares how an EmbedDialect handles canonical retrieval
// purpose ("retrieval_document" / "retrieval_query") on the wire.
type EmbedPurposeMode string

const (
	// EmbedPurposeModeNeutral satisfies canonical retrieval_document and
	// retrieval_query intent through the unchanged legal native operation
	// without injecting a prefix or provider-specific task field.
	EmbedPurposeModeNeutral EmbedPurposeMode = "neutral"
	// EmbedPurposeModeInputType maps retrieval purpose onto a wire "input_type"
	// field (e.g. OpenRouter, Cohere embed_v2).
	EmbedPurposeModeInputType EmbedPurposeMode = "input_type"
	// EmbedPurposeModeTaskType maps retrieval purpose onto a wire "taskType"
	// field (e.g. Gemini embed when DisableTaskType is false).
	EmbedPurposeModeTaskType EmbedPurposeMode = "task_type"
	// EmbedPurposeModeUnsupported rejects any non-empty explicit purpose
	// pre-send at RejectionLayer=DialectSurface.
	EmbedPurposeModeUnsupported EmbedPurposeMode = "unsupported"
)

// ValidateEmbedPurpose validates purpose against mode pre-send, returning a
// DialectSurface ExecutionDiagnostic error for unsupported or unreviewed values.
func ValidateEmbedPurpose(dialectID string, mode EmbedPurposeMode, purpose string) error {
	trimmed := strings.TrimSpace(purpose)
	if trimmed == "" {
		return nil
	}
	if mode == "" || mode == EmbedPurposeModeUnsupported {
		return dialectSurfaceError(
			dialectID,
			"purpose",
			runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
			fmt.Sprintf("%s does not support embedding purpose %q", dialectID, trimmed),
		)
	}
	lower := strings.ToLower(trimmed)
	switch mode {
	case EmbedPurposeModeNeutral:
		switch lower {
		case "retrieval_document", "retrieval_query", "document", "query", "search_document", "search_query":
			return nil
		default:
			return dialectSurfaceError(
				dialectID,
				"purpose",
				runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
				fmt.Sprintf("%s does not support unreviewed embedding purpose %q", dialectID, trimmed),
			)
		}
	case EmbedPurposeModeInputType:
		switch lower {
		case "retrieval_document", "retrieval_query", "document", "query", "search_document", "search_query", "classification", "clustering":
			return nil
		default:
			return dialectSurfaceError(
				dialectID,
				"purpose",
				runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
				fmt.Sprintf("%s does not support unreviewed embedding purpose %q", dialectID, trimmed),
			)
		}
	case EmbedPurposeModeTaskType:
		switch lower {
		case "retrieval_document", "retrieval_query", "document", "query", "search_document", "search_query", "semantic_similarity", "classification", "clustering":
			return nil
		default:
			return dialectSurfaceError(
				dialectID,
				"purpose",
				runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
				fmt.Sprintf("%s does not support unreviewed embedding purpose %q", dialectID, trimmed),
			)
		}
	default:
		return dialectSurfaceError(
			dialectID,
			"purpose",
			runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
			fmt.Sprintf("%s has unsupported embed purpose mode %q", dialectID, mode),
		)
	}
}

type DialectQuirks struct {
	PathOverride                string            `json:"path_override,omitempty"`
	APIKeyHeader                string            `json:"api_key_header,omitempty"`
	APIVersionQuery             string            `json:"api_version_query,omitempty"`
	ReasoningWireMode           ReasoningWireMode `json:"reasoning_wire_mode,omitempty"`
	ContinuityCarrier           ContinuityCarrier `json:"continuity_carrier,omitempty"`
	EmbedPurposeMode            EmbedPurposeMode  `json:"embed_purpose_mode,omitempty"`
	OpenRouterRequireParameters bool              `json:"openrouter_require_parameters,omitempty"`
	DisableTaskType             bool              `json:"disable_task_type,omitempty"`
	UseBatchEndpoint            bool              `json:"use_batch_endpoint,omitempty"`
	UseJSONEnvelope             bool              `json:"use_json_envelope,omitempty"`
	MaxSteps                    int               `json:"max_steps,omitempty"`
	MaxBatchSize                int               `json:"max_batch_size,omitempty"`
	StripBasePathSuffixes       []string          `json:"strip_base_path_suffixes,omitempty"`
	DefaultOutputFormat         string            `json:"default_output_format,omitempty"`
	ExtraHeaders                map[string]string `json:"extra_headers,omitempty"`
	Flags                       map[string]bool   `json:"flags,omitempty"`
	Values                      map[string]string `json:"values,omitempty"`
}

// Clone returns a deep copy of q.
func (q *DialectQuirks) Clone() *DialectQuirks {
	if q == nil {
		return nil
	}
	out := *q
	if len(q.StripBasePathSuffixes) > 0 {
		out.StripBasePathSuffixes = append([]string(nil), q.StripBasePathSuffixes...)
	} else {
		out.StripBasePathSuffixes = nil
	}
	if len(q.ExtraHeaders) > 0 {
		out.ExtraHeaders = maps.Clone(q.ExtraHeaders)
	} else {
		out.ExtraHeaders = nil
	}
	if len(q.Flags) > 0 {
		out.Flags = maps.Clone(q.Flags)
	} else {
		out.Flags = nil
	}
	if len(q.Values) > 0 {
		out.Values = maps.Clone(q.Values)
	} else {
		out.Values = nil
	}
	return &out
}

// DialectTarget carries the frozen Cloud execution destination passed into an
// L2 wire dialect. ModelID is forwarded verbatim on the wire and is NEVER
// checked against a static allowlist in L2.
type DialectTarget struct {
	Provider               string
	ModelID                string
	ProviderBindingID      string
	Endpoint               string
	AuthKind               AuthKind
	APIKey                 string
	Headers                map[string]string
	AllowLoopback          bool
	ConnectorID            string
	TargetSynthesisModelID string
	SVGAuthorModelID       string
	Quirks                 *DialectQuirks
}

// Validate checks structural syntax on DialectTarget without inspecting or
// allowlisting ModelID against any catalog.
func (t DialectTarget) Validate() error {
	if strings.TrimSpace(t.Endpoint) == "" {
		return fmt.Errorf("%w: endpoint is required", ErrInvalidDialectTarget)
	}
	if !t.AuthKind.IsValid() {
		return fmt.Errorf("%w: unsupported auth kind %q", ErrInvalidDialectTarget, t.AuthKind)
	}
	modelID := strings.TrimSpace(t.ModelID)
	if modelID == "" || modelID != t.ModelID || !utf8.ValidString(modelID) || utf8.RuneCountInString(modelID) > maxWireModelIDLen {
		return fmt.Errorf("%w: model_id must be non-empty, trimmed, valid UTF-8, and <= %d runes", ErrInvalidDialectTarget, maxWireModelIDLen)
	}
	if strings.ContainsFunc(modelID, unicode.IsControl) {
		return fmt.Errorf("%w: model_id must not contain control characters", ErrInvalidDialectTarget)
	}
	return nil
}

// MediaRoleSurface declares one media input role supported on a dialect's wire
// surface and its D-05 remote HTTPS URL pass-through parity.
type MediaInputTransportMode string

const (
	InputTransportInline           MediaInputTransportMode = "inline"
	InputTransportFirstPartyUpload MediaInputTransportMode = "provider_upload"
	InputTransportRelayRequired    MediaInputTransportMode = "realm_relay"
)

type MediaRoleSurface struct {
	InputTransportByKind map[mediacustody.MediaKind]MediaInputTransportMode
	MaxBytesByKind       map[mediacustody.MediaKind]int64
	Role                 mediacustody.Role
	MediaKinds           []mediacustody.MediaKind
	MinItems             int
	MaxItems             int // < 0 means unbounded; 0 means unsupported
	MaxBytes             int64
	AcceptedMIMEs        []string
	AllowRemoteHTTPS     bool
	RequireCanonicalWAV  bool
}

// Clone returns a deep copy of m.
func (m MediaRoleSurface) Clone() MediaRoleSurface {
	out := m
	out.InputTransportByKind = maps.Clone(m.InputTransportByKind)
	out.MaxBytesByKind = maps.Clone(m.MaxBytesByKind)
	if len(m.MediaKinds) > 0 {
		out.MediaKinds = append([]mediacustody.MediaKind(nil), m.MediaKinds...)
	} else {
		out.MediaKinds = nil
	}
	if len(m.AcceptedMIMEs) > 0 {
		out.AcceptedMIMEs = append([]string(nil), m.AcceptedMIMEs...)
	} else {
		out.AcceptedMIMEs = nil
	}
	return out
}

// MusicDurationPolicy is the single source of truth for a music.generate
// dialect's duration semantics across CapabilityProfile projection,
// submit-time admission and default freezing, L2 wire serialization, and
// decoded canonical audio measured-duration budget verification.
type MusicDurationPolicy struct {
	SendsDurationWire      bool
	MinSeconds             int32
	DefaultSeconds         int32
	MaxSeconds             int32
	MeasuredCeilingSeconds int32
}

// Clone returns a copy of p, or nil when p is nil.
func (p *MusicDurationPolicy) Clone() *MusicDurationPolicy {
	if p == nil {
		return nil
	}
	copied := *p
	return &copied
}

// ResolveSubmitDuration validates and freezes a caller's requested whole-second
// duration (0 means omitted) into the canonical captured budget for the job.
func (p *MusicDurationPolicy) ResolveSubmitDuration(requested int32) (int32, bool) {
	if p == nil {
		return requested, true
	}
	if requested < 0 {
		return 0, false
	}
	if requested == 0 {
		if p.SendsDurationWire && p.DefaultSeconds > 0 {
			return p.DefaultSeconds, true
		}
		if p.MeasuredCeilingSeconds > 0 {
			return p.MeasuredCeilingSeconds, true
		}
		return 0, true
	}
	if !p.SendsDurationWire {
		return 0, false
	}
	if p.MinSeconds > 0 && requested < p.MinSeconds {
		return 0, false
	}
	if p.MaxSeconds > 0 && requested > p.MaxSeconds {
		return 0, false
	}
	return requested, true
}

// WireDurationSeconds resolves the duration to transmit on the wire for a
// dialect that encodes duration, defaulting to DefaultSeconds when omitted.
func (p *MusicDurationPolicy) WireDurationSeconds(requested *int32) (int32, bool) {
	if p == nil || !p.SendsDurationWire {
		return 0, false
	}
	if requested != nil {
		return *requested, true
	}
	if p.DefaultSeconds > 0 {
		return p.DefaultSeconds, true
	}
	return 0, false
}

// ValidateMeasuredDurationMS verifies that the captured budget and decoded
// canonical audio duration (in milliseconds) satisfy the dialect's policy.
func (p *MusicDurationPolicy) ValidateMeasuredDurationMS(budgetSeconds int32, durationMS int64) bool {
	if p == nil {
		return true
	}
	if budgetSeconds <= 0 {
		return false
	}
	if p.MinSeconds > 0 && budgetSeconds < p.MinSeconds {
		return false
	}
	if p.MeasuredCeilingSeconds > 0 && budgetSeconds > p.MeasuredCeilingSeconds {
		return false
	}
	return durationMS > 0 && durationMS <= int64(budgetSeconds)*1000
}

// WireSurface is the declarative L2 wire-honesty contract for a Cloud dialect.
// Any caller role or option that the protocol wire surface cannot encode is
// rejected pre-send at RejectionLayer=DialectSurface rather than silently
// dropped. WireSurface is strictly protocol-level and never per-model.
func (surface WireSurface) UsesInputTransport(mode MediaInputTransportMode) bool {
	for _, role := range surface.SupportedInputRoles {
		for _, transport := range role.InputTransportByKind {
			if transport == mode {
				return true
			}
		}
	}
	return false
}

type ArtifactOutput struct {
	Role     runtimev1.ArtifactRole
	MIMEType string
}

type WireSurface struct {
	ArtifactOutputsByFormat   map[string][]ArtifactOutput
	SupportedInputRoles       map[mediacustody.Role]MediaRoleSurface
	SupportedFields           map[string]bool
	SupportsStreaming         bool
	SupportsNativeAudioStream bool
	SupportsTools             bool
	SupportsToolChoice        bool
	SupportsParallelToolCalls bool
	SupportsStructuredOutput  bool
	SupportsJSONSchema        bool
	Reasoning                 *runtimev1.ReasoningInputCapabilities
	SupportsThoughtSignature  bool
	AllowRemoteHTTPS          map[mediacustody.Role]bool
	SupportedOutputFormats    []string
	SupportedBackgrounds      []string
	SupportedInputCodecs      []string
	SupportedTurnDetections   []string
	SupportedInteractionModes []string
	MaxBatchSize              int
	MaxOutputs                int
	MusicDuration             *MusicDurationPolicy
	EmbedPurposeMode          EmbedPurposeMode
}

// SupportsRole reports whether the dialect's wire surface accepts role.
func (s WireSurface) SupportsRole(role mediacustody.Role) bool {
	if !role.IsValid() || len(s.SupportedInputRoles) == 0 {
		return false
	}
	entry, ok := s.SupportedInputRoles[role]
	return ok && entry.MaxItems != 0
}

// SupportsField reports whether canonical wire field/option name is honored on
// this dialect's wire surface.
func (s WireSurface) SupportsField(field string) bool {
	if len(s.SupportedFields) == 0 {
		return false
	}
	return s.SupportedFields[strings.TrimSpace(field)]
}

// AllowsRemoteHTTPS reports whether D-05 pure https_url pass-through is
// declared for role on this wire surface.
func (s WireSurface) AllowsRemoteHTTPS(role mediacustody.Role) bool {
	if !role.IsValid() {
		return false
	}
	if s.AllowRemoteHTTPS != nil {
		return s.AllowRemoteHTTPS[role]
	}
	if entry, ok := s.SupportedInputRoles[role]; ok {
		return entry.AllowRemoteHTTPS
	}
	return false
}

// ValidateAllowRemoteHTTPSParity verifies D-05 parity between WireSurface
// (both top-level AllowRemoteHTTPS and SupportedInputRoles entries) and the
// corresponding mediacustody.CustodyBudget.
func (s WireSurface) ValidateAllowRemoteHTTPSParity(budget mediacustody.CustodyBudget) error {
	for _, role := range mediacustody.AllRoles() {
		surfaceAllowed := s.AllowRemoteHTTPS[role]
		budgetAllowed := budget.AllowRemoteHTTPS[role]
		if surfaceAllowed != budgetAllowed {
			return fmt.Errorf("wire surface allow_remote_https mismatch for role %q: surface=%v budget=%v", role, surfaceAllowed, budgetAllowed)
		}
		if entry, ok := s.SupportedInputRoles[role]; ok && entry.AllowRemoteHTTPS != surfaceAllowed {
			return fmt.Errorf("wire surface role entry %q allow_remote_https=%v disagrees with surface map=%v", role, entry.AllowRemoteHTTPS, surfaceAllowed)
		}
		if surfaceAllowed && !s.SupportsRole(role) {
			return fmt.Errorf("wire surface declares allow_remote_https for unsupported role %q", role)
		}
	}
	return nil
}

// Clone returns a deep copy of s.
func (s WireSurface) Clone() WireSurface {
	out := s
	if len(s.SupportedInputRoles) > 0 {
		out.SupportedInputRoles = make(map[mediacustody.Role]MediaRoleSurface, len(s.SupportedInputRoles))
		for k, v := range s.SupportedInputRoles {
			out.SupportedInputRoles[k] = v.Clone()
		}
	} else {
		out.SupportedInputRoles = nil
	}
	if len(s.SupportedFields) > 0 {
		out.SupportedFields = maps.Clone(s.SupportedFields)
	} else {
		out.SupportedFields = nil
	}
	if len(s.AllowRemoteHTTPS) > 0 {
		out.AllowRemoteHTTPS = maps.Clone(s.AllowRemoteHTTPS)
	} else {
		out.AllowRemoteHTTPS = nil
	}
	out.SupportedBackgrounds = append([]string(nil), s.SupportedBackgrounds...)
	if len(s.SupportedOutputFormats) > 0 {
		out.SupportedOutputFormats = append([]string(nil), s.SupportedOutputFormats...)
	} else {
		out.SupportedOutputFormats = nil
	}
	if len(s.SupportedInputCodecs) > 0 {
		out.SupportedInputCodecs = append([]string(nil), s.SupportedInputCodecs...)
	} else {
		out.SupportedInputCodecs = nil
	}
	if len(s.SupportedTurnDetections) > 0 {
		out.SupportedTurnDetections = append([]string(nil), s.SupportedTurnDetections...)
	} else {
		out.SupportedTurnDetections = nil
	}
	if len(s.SupportedInteractionModes) > 0 {
		out.SupportedInteractionModes = append([]string(nil), s.SupportedInteractionModes...)
	} else {
		out.SupportedInteractionModes = nil
	}
	out.MusicDuration = s.MusicDuration.Clone()
	return out
}

// VoiceHandleLifetime describes the retention behavior of a provider voice handle.
type VoiceHandleLifetime string

const (
	VoiceHandleLifetimePersistent VoiceHandleLifetime = "persistent"
	VoiceHandleLifetimeEphemeral  VoiceHandleLifetime = "ephemeral"
	VoiceHandleLifetimeStateless  VoiceHandleLifetime = "stateless"
)

// VoiceHandlePolicy declares the lifecycle contract for provider voice handles
// managed by a VoiceDialect.
type VoiceHandlePolicy struct {
	Lifetime                     VoiceHandleLifetime
	SupportsInspect              bool
	SupportsDelete               bool
	DeleteIdempotentNotFound     bool
	RequiresTargetSynthesisModel bool
	SupportsReferenceAudio       bool
	SupportsTextDescription      bool
	DefaultTTL                   time.Duration
}

// BaseDialect is the common contract implemented by every L2 Cloud wire dialect
// registered in DialectRegistry (D-02, D-10, D-15).
type BaseDialect interface {
	ID() string
	Capability() string
	Surface(quirks *DialectQuirks) WireSurface
	CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget
	NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error
}

// AsyncTaskDialect is the shared contract for asynchronous Cloud wire dialects
// whose remote tasks are persisted via AsyncTaskReceipt and observed across
// restarts without model_id allowlists.
type AsyncTaskDialect interface {
	BaseDialect
	ValidateReceipt(target DialectTarget, receipt *AsyncTaskReceipt) error
	ObserveTask(ctx context.Context, target DialectTarget, receipt *AsyncTaskReceipt) (AsyncTaskState, *AsyncTaskObservation, error)
	OpenArtifacts(ctx context.Context, target DialectTarget, receipt *AsyncTaskReceipt, obs *AsyncTaskObservation) (map[string]*MediaArtifactBody, error)
}

// AsyncTaskCancelableDialect is implemented by AsyncTaskDialect implementations
// that expose explicit provider-side cancellation or cleanup semantics.
type AsyncTaskCancelableDialect interface {
	AsyncTaskDialect
	CancelTask(ctx context.Context, target DialectTarget, receipt *AsyncTaskReceipt) (ProviderTaskCleanupOutcome, error)
}

// ---------------------------------------------------------------------------
// Concrete typed Go family interfaces (D-15: zero generics, zero any casts,
// explicit mediacustody.ResolvedMedia parameter).
// ---------------------------------------------------------------------------

// TextDialect handles synchronous and streaming text.generate wire exchanges.
type TextDialect interface {
	BaseDialect
	GenerateSync(ctx context.Context, target DialectTarget, req *TextRequest, media mediacustody.ResolvedMedia) (*TextResponse, error)
	GenerateStream(ctx context.Context, target DialectTarget, req *TextRequest, media mediacustody.ResolvedMedia, emit TextStreamEmitter) error
}

// DecideDialect handles text.decide wire exchanges (e.g. typesafe.systemone).
type DecideDialect interface {
	BaseDialect
	ValidateSpec(*runtimev1.TextDecideScenarioSpec) error
	Decide(ctx context.Context, target DialectTarget, req *DecideRequest) (*DecideResponse, error)
}

// EmbedDialect handles text.embed wire exchanges (including multimodal embed).
type EmbedDialect interface {
	BaseDialect
	Embed(ctx context.Context, target DialectTarget, req *EmbedRequest, media mediacustody.ResolvedMedia) (*EmbedResponse, error)
}

// RerankDialect handles text.rerank wire exchanges.
type RerankDialect interface {
	BaseDialect
	Rerank(ctx context.Context, target DialectTarget, req *RerankRequest, media mediacustody.ResolvedMedia) (*RerankResponse, error)
}

// ImageDialect handles synchronous image.generate wire exchanges.
type ImageDialect interface {
	BaseDialect
	GenerateImage(ctx context.Context, target DialectTarget, req *ImageRequest, media mediacustody.ResolvedMedia) (*MediaResult, error)
}

// AsyncImageDialect handles asynchronous image.generate wire exchanges.
type AsyncImageDialect interface {
	AsyncTaskDialect
	SubmitImage(ctx context.Context, target DialectTarget, req *ImageRequest, media mediacustody.ResolvedMedia) (*AsyncTaskReceipt, error)
}

// SpeechDialect handles audio.synthesize synchronous and streaming exchanges.
type SpeechDialect interface {
	BaseDialect
	Synthesize(ctx context.Context, target DialectTarget, req *SpeechRequest, media mediacustody.ResolvedMedia) (*SpeechArtifact, error)
	SynthesizeStream(ctx context.Context, target DialectTarget, req *SpeechRequest, media mediacustody.ResolvedMedia, emit AudioChunkEmitter) error
	SupportsNativeStream() bool
}

// TranscribeDialect handles audio.transcribe wire exchanges.
type TranscribeDialect interface {
	BaseDialect
	Transcribe(ctx context.Context, target DialectTarget, req *TranscribeRequest, media mediacustody.ResolvedMedia) (*TranscribeResponse, error)
}

// VoiceDialect handles voice.create, voice inspection, and remote handle deletion.
type VoiceDialect interface {
	BaseDialect
	HandlePolicy() VoiceHandlePolicy
	CreateVoice(ctx context.Context, target DialectTarget, req *VoiceCreateRequest, media mediacustody.ResolvedMedia) (*VoiceCreateResult, error)
	InspectVoice(ctx context.Context, target DialectTarget, providerVoiceRef string) (*VoiceInspectResult, error)
	DeleteVoice(ctx context.Context, target DialectTarget, providerVoiceRef string) error
}

// MusicDialect handles synchronous music.generate wire exchanges.
type MusicDialect interface {
	BaseDialect
	GenerateMusic(ctx context.Context, target DialectTarget, req *MusicRequest, media mediacustody.ResolvedMedia) (*MediaResult, error)
}

// AsyncMusicDialect handles asynchronous music.generate wire exchanges.
type AsyncMusicDialect interface {
	AsyncTaskDialect
	SubmitMusic(ctx context.Context, target DialectTarget, req *MusicRequest, media mediacustody.ResolvedMedia) (*AsyncTaskReceipt, error)
}

// SoundEffectDialect handles synchronous audio.sound_effect.generate exchanges.
type SoundEffectDialect interface {
	BaseDialect
	GenerateSoundEffect(ctx context.Context, target DialectTarget, req *SoundEffectRequest) (*MediaResult, error)
}

type AsyncSoundEffectDialect interface {
	AsyncTaskDialect
	SubmitSoundEffect(context.Context, DialectTarget, *SoundEffectRequest) (*AsyncTaskReceipt, error)
}

// Finite transformed video, portrait animation and upscaling share Job observation and artifact custody.
type VisualJobDialect interface {
	AsyncTaskDialect
	SubmitVisualJob(context.Context, DialectTarget, *runtimev1.ScenarioSpec, mediacustody.ResolvedMedia) (*AsyncTaskReceipt, error)
}

// VideoDialect handles asynchronous video.generate wire exchanges.
type VideoDialect interface {
	AsyncTaskDialect
	SubmitVideo(ctx context.Context, target DialectTarget, req *VideoRequest, media mediacustody.ResolvedMedia) (*AsyncTaskReceipt, error)
}

// WorldDialect handles asynchronous world.generate wire exchanges.
type WorldDialect interface {
	AsyncTaskDialect
	SubmitWorld(ctx context.Context, target DialectTarget, req *WorldRequest, media mediacustody.ResolvedMedia) (*AsyncTaskReceipt, error)
}

// RealtimeDialect handles realtime.interact WebSocket connection planning and
// session frame codec construction.
type RealtimeDialect interface {
	BaseDialect
	BuildConnectPlan(ctx context.Context, target DialectTarget, req *RealtimeSessionRequest) (*WSConnectPlan, error)
	NewSessionCodec(target DialectTarget, req *RealtimeSessionRequest) (RealtimeCodec, error)
}

// ---------------------------------------------------------------------------
// Typed request, response, emitter, and codec contracts (D-15).
// ---------------------------------------------------------------------------

// TextMessageRole identifies the speaker role of a chat turn.
type TextMessageRole string

const (
	TextMessageRoleSystem    TextMessageRole = "system"
	TextMessageRoleDeveloper TextMessageRole = "developer"
	TextMessageRoleUser      TextMessageRole = "user"
	TextMessageRoleAssistant TextMessageRole = "assistant"
	TextMessageRoleTool      TextMessageRole = "tool"
)

// TextContentPartKind identifies the typed variant carried by TextContentPart.
type TextContentPartKind string

const (
	TextContentPartKindText       TextContentPartKind = "text"
	TextContentPartKindMediaRef   TextContentPartKind = "media_ref"
	TextContentPartKindToolCall   TextContentPartKind = "tool_call"
	TextContentPartKindToolResult TextContentPartKind = "tool_result"
	TextContentPartKindReasoning  TextContentPartKind = "reasoning"
)

// TextToolCall describes one structured tool invocation emitted or replayed.
type TextToolCall struct {
	ID               string
	Name             string
	ArgumentsJSON    string
	ThoughtSignature string
}

// TextToolResult describes one tool execution result replayed back to a model.
type TextToolResult struct {
	ToolCallID string
	Name       string
	Content    string
	IsError    bool
}

// TextReasoningBlock carries structured reasoning text and optional provider
// continuity signature/redacted block data.
type TextReasoningBlock struct {
	ID             string
	Text           string
	SummaryParts   []string
	Signature      string
	RedactedData   string
	RawJSON        json.RawMessage
	AttachedToText bool
}

// TextContentPart is one typed part inside a TextMessage.
type TextContentPart struct {
	Kind             TextContentPartKind
	Text             string
	ThoughtSignature string
	MediaRole        mediacustody.Role
	MediaOrdinal     int
	ToolCall         *TextToolCall
	ToolResult       *TextToolResult
	Reasoning        *TextReasoningBlock
}

// TextMessage represents one conversation turn passed to TextDialect.
type TextMessage struct {
	Role  TextMessageRole
	Name  string
	Parts []TextContentPart
}

// TextToolDefinition describes a callable tool schema exposed on the wire.
type TextToolDefinition struct {
	Name                 string
	Description          string
	ParametersJSONSchema json.RawMessage
	Strict               bool
}

// TextToolChoice controls tool selection behavior on the wire.
type TextToolChoice struct {
	Mode     string // "auto" | "none" | "required" | "tool"
	ToolName string // populated when Mode == "tool"
}

// TextStructuredOutput configures JSON object or JSON Schema output constraints.
type TextStructuredOutput struct {
	Mode              string // "text" | "json_object" | "json_schema"
	SchemaName        string
	SchemaDescription string
	JSONSchema        json.RawMessage
	Strict            bool
}

// TextReasoningOptions carries typed reasoning controls mapped onto each text
// dialect's ReasoningWireMode.
type TextReasoningOptions struct {
	Mode           string // "default" | "off" | "on" | "hidden"
	Effort         string // e.g. "low" | "medium" | "high"
	BudgetTokens   *int32
	IncludeSummary bool
}

// TextRequest is the typed input for TextDialect.GenerateSync/GenerateStream.
type TextRequest struct {
	SystemPrompt       string
	Messages           []TextMessage
	MaxTokens          *int32
	Temperature        *float32
	TopP               *float32
	Stop               []string
	Seed               *int64
	Tools              []TextToolDefinition
	ToolChoice         *TextToolChoice
	ParallelToolCalls  *bool
	StructuredOutput   *TextStructuredOutput
	Reasoning          *TextReasoningOptions
	PreviousResponseID string
	ExtraOptions       map[string]string
}

// TextResponse is the typed output of TextDialect.GenerateSync.
type TextResponse struct {
	Text               string
	ReasoningText      string
	ReasoningBlocks    []TextReasoningBlock
	ToolCalls          []TextToolCall
	OrderedParts       []TextContentPart
	FinishReason       runtimev1.FinishReason
	Usage              *runtimev1.UsageStats
	ProviderResponseID string
	TraceID            string
}

// TextStreamDelta represents one typed incremental event emitted during
// TextDialect.GenerateStream.
type TextStreamDelta struct {
	TextDelta               string
	TextPartStart           bool
	TextCompleted           bool
	ReasoningDelta          string
	ReasoningSummaryPart    string
	ReasoningSignatureDelta string
	ReasoningBlock          *TextReasoningBlock
	ToolCallIndex           int
	ToolCallID              string
	ToolCallName            string
	ToolCallArgumentsDelta  string
	ToolCallCompleted       bool
	ThoughtSignature        string
	FinishReason            runtimev1.FinishReason
	Usage                   *runtimev1.UsageStats
	ProviderResponseID      string
}

// TextStreamEmitter receives typed streaming deltas from TextDialect.
type TextStreamEmitter interface {
	Emit(delta TextStreamDelta) error
}

// TextStreamEmitterFunc adapts a function to TextStreamEmitter.
type TextStreamEmitterFunc func(delta TextStreamDelta) error

// Emit invokes f(delta).
func (f TextStreamEmitterFunc) Emit(delta TextStreamDelta) error {
	return f(delta)
}

// DecideRequest is the typed input for DecideDialect.Decide.
type DecideRequest struct {
	Media mediacustody.ResolvedMedia
	Spec  *runtimev1.TextDecideScenarioSpec
}

// DecideResponse is the typed output of DecideDialect.Decide.
type DecideResponse struct {
	Decision *runtimev1.TextDecisionResult
	RawBody  []byte
	MIMEType string
	Usage    *runtimev1.UsageStats
	TraceID  string
}

// EmbedRequest is the typed input for EmbedDialect.Embed.
type EmbedRequest struct {
	Texts      []string
	Dimensions *int32
	Purpose    string
	Truncate   string
	Options    map[string]string
}

// EmbedResponse is the typed output of EmbedDialect.Embed.
type EmbedResponse struct {
	Vectors   [][]float64
	Dimension int
	Usage     *runtimev1.UsageStats
	TraceID   string
}

// RerankDocument represents one candidate item scored by RerankDialect.
type RerankDocument struct {
	ID           string
	Text         string
	MediaOrdinal *int
}

// RerankRequest is the typed input for RerankDialect.Rerank.
type RerankRequest struct {
	Query           string
	Documents       []RerankDocument
	TopN            *int32
	ReturnDocuments bool
	Options         map[string]string
}

// RerankItem represents one ranked document score returned by RerankDialect.
type RerankItem struct {
	Index      int
	Score      float64
	DocumentID string
}

// RerankResponse is the typed output of RerankDialect.Rerank.
type RerankResponse struct {
	Results []RerankItem
	Usage   *runtimev1.UsageStats
	TraceID string
}

// ImageRequest is the typed input for ImageDialect and AsyncImageDialect.
type ImageRequest struct {
	Prompt         string
	NegativePrompt string
	N              int32
	Size           string
	AspectRatio    string
	Quality        string
	Style          string
	OutputFormat   string
	Background     string
	Seed           *int64
	Strength       *float32
	GuidanceScale  *float32
	Steps          *int32
	RenderOptions  map[string]string
}

// MediaResult is the typed output of synchronous media-producing dialects
// (ImageDialect, MusicDialect, SoundEffectDialect).
type MediaResult struct {
	Artifacts      []*runtimev1.ScenarioArtifact
	ArtifactBodies map[string]*MediaArtifactBody
	Usage          *runtimev1.UsageStats
	ProviderJobID  string
	TraceID        string
}

// SpeechRequest is the typed input for SpeechDialect.Synthesize/SynthesizeStream.
type SpeechRequest struct {
	Text         string
	VoiceRef     string
	VoiceRefKind runtimev1.VoiceReferenceKind
	Language     string
	AudioFormat  string
	SampleRateHz int32
	Speed        *float32
	Pitch        *float32
	Volume       *float32
	Emotion      string
	Instructions string
	TimingMode   string
	Options      map[string]string
}

// SpeechArtifact is the typed output of SpeechDialect.Synthesize.
// Callers own Close() when Body is non-nil.
type SpeechArtifact struct {
	Body            io.ReadCloser
	Bytes           []byte
	MIMEType        string
	SizeBytes       int64
	SampleRateHz    int32
	Channels        int32
	DurationMs      int64
	SpeechAlignment *runtimev1.SpeechAlignment
	Usage           *runtimev1.UsageStats
	TraceID         string
}

// Close releases the underlying audio stream when present.
func (a *SpeechArtifact) Close() error {
	if a == nil || a.Body == nil {
		return nil
	}
	err := a.Body.Close()
	a.Body = nil
	return err
}

// AudioChunkEmitter receives typed audio frames from SpeechDialect.SynthesizeStream.
type AudioChunkEmitter interface {
	Emit(chunk SpeechStreamChunk) error
}

// AudioChunkEmitterFunc adapts a function to AudioChunkEmitter.
type AudioChunkEmitterFunc func(chunk SpeechStreamChunk) error

// Emit invokes f(chunk).
func (f AudioChunkEmitterFunc) Emit(chunk SpeechStreamChunk) error {
	return f(chunk)
}

// TranscribeRequest is the typed input for TranscribeDialect.Transcribe.
type TranscribeRequest struct {
	Language               string
	Prompt                 string
	ResponseFormat         string
	TimestampGranularities []string
	Diarize                bool
	LocalOnly              bool
	Options                map[string]string
}

// TranscribeWord holds word-level timing and optional speaker attribution.
type TranscribeWord struct {
	Word    string
	StartMs int64
	EndMs   int64
	Speaker string
}

// TranscribeSegment holds one timed transcription segment.
type TranscribeSegment struct {
	ID      int32
	StartMs int64
	EndMs   int64
	Text    string
	Speaker string
	Words   []TranscribeWord
}

// TranscribeResponse is the typed output of TranscribeDialect.Transcribe.
type TranscribeResponse struct {
	Text       string
	Language   string
	DurationMs int64
	Segments   []TranscribeSegment
	Usage      *runtimev1.UsageStats
	TraceID    string
}

// VoiceWorkflowKind selects between reference-audio voice cloning and
// text-description voice design.
type VoiceWorkflowKind string

const (
	VoiceWorkflowReferenceAudio  VoiceWorkflowKind = "reference_audio"
	VoiceWorkflowTextDescription VoiceWorkflowKind = "text_description"
)

// VoiceCreateRequest is the typed input for VoiceDialect.CreateVoice.
type VoiceCreateRequest struct {
	RecordRelayInput       func(StagedInputRecord) error
	PreparedRelayURL       string
	WorkflowKind           VoiceWorkflowKind
	DisplayName            string
	Description            string
	PreviewText            string
	Language               string
	TargetSynthesisModelID string
	Options                map[string]string
}

// VoiceCreateResult is the typed output of VoiceDialect.CreateVoice.
type VoiceCreateResult struct {
	ProviderVoiceRef string
	ProviderJobID    string
	PreviewAudio     []byte
	PreviewMIME      string
	ExpiresAt        time.Time
	Metadata         map[string]string
	Usage            *runtimev1.UsageStats
}

// VoiceInspectResult is the typed output of VoiceDialect.InspectVoice.
type VoiceInspectResult struct {
	ProviderVoiceRef string
	State            string
	DisplayName      string
	ExpiresAt        time.Time
	Metadata         map[string]string
}

// MusicRequest is the typed input for MusicDialect and AsyncMusicDialect.
type MusicRequest struct {
	Prompt         string
	NegativePrompt string
	Lyrics         string
	Style          string
	Title          string
	Instrumental   bool
	DurationSec    *int32
	OutputFormat   string
	Seed           *int64
	Options        map[string]string
}

// SoundEffectRequest is the typed input for SoundEffectDialect.
type SoundEffectRequest struct {
	TimingCues      []*runtimev1.SoundEffectTimingCue
	Prompt          string
	DurationSec     *float32
	PromptInfluence *float32
	Loop            bool
	OutputFormat    string
	Options         map[string]string
}

// VideoRequest is the typed input for VideoDialect.SubmitVideo.
type VideoRequest struct {
	RecordRelayInput   func(StagedInputRecord) error
	Prompt             string
	NegativePrompt     string
	Mode               string
	AspectRatio        string
	Resolution         string
	DurationSec        *int32
	FPS                *int32
	Seed               *int64
	GenerateAudio      *bool
	ReturnLastFrame    bool
	CameraFixed        *bool
	Options            map[string]string
	PreparedRelayURLs  map[int]string
	PreparedPikaInputs []PikaInputUpload
	PikaUploadRecorder func(PikaInputUpload) error
}

// WorldRequest is the typed input for WorldDialect.SubmitWorld.
type WorldRequest struct {
	Prompt       string
	DisplayName  string
	Seed         *int64
	Tags         []string
	OutputFormat string
	Options      map[string]string
}

// RealtimeTransport carries the dialect-derived WebSocket handshake routing
// metadata without embedding raw credentials or host origins.
type RealtimeTransport struct {
	BasePaths    []string
	Path         string
	ModelQuery   bool
	APIKeyHeader string
	Headers      http.Header
	Subprotocols []string
}

// RealtimeInputFormatError carries only an admitted public PCM requirement,
// never the selected provider or target identity.
type RealtimeInputFormatError struct {
	ExpectedSampleRateHz uint32
}

func (e *RealtimeInputFormatError) Error() string {
	return fmt.Sprintf("Realtime audio input requires %d Hz mono PCM S16LE", e.ExpectedSampleRateHz)
}

// RealtimeResponseStatus identifies the provider-reported terminal status of
// one realtime response turn.
type RealtimeResponseStatus uint8

const (
	RealtimeResponseStatusCompleted RealtimeResponseStatus = iota + 1
	RealtimeResponseStatusCancelled
	RealtimeResponseStatusFailed
)

// RealtimeStopResult reports the observed native terminal for an interrupted
// realtime response.
type RealtimeStopResult struct {
	Status      RealtimeResponseStatus
	Usage       *runtimev1.UsageStats
	Observation string
}

// RealtimeSessionRequest is the typed input for RealtimeDialect.
type RealtimeSessionRequest struct {
	SessionID          string
	SystemInstructions string
	VoiceRef           string
	InputCodec         string
	OutputCodec        string
	InputAudio         *runtimev1.AiRealtimeAudioFormat
	AudioOutput        *bool
	SelfIntention      bool
	TurnDetection      runtimev1.AiRealtimeTurnDetectionMode
	InteractionMode    runtimev1.AiRealtimeInteractionMode
	Temperature        *float32
	Tools              []TextToolDefinition
	Options            map[string]string
}

// AudioOutputEnabled reports whether audio output is enabled for this request
// (defaults to true when AudioOutput is nil).
func (r RealtimeSessionRequest) AudioOutputEnabled() bool {
	if r.AudioOutput == nil {
		return true
	}
	return *r.AudioOutput
}

// WSConnectPlan carries the sanitized WebSocket handshake plan derived by a
// RealtimeDialect from the authorized DialectTarget endpoint.
type WSConnectPlan struct {
	EndpointURL  string
	BasePaths    []string
	Path         string
	ModelQuery   bool
	Headers      http.Header
	Subprotocols []string
}

// RealtimeEventKind identifies a normalized realtime codec event.
type RealtimeEventKind string

const (
	RealtimeEventSessionOpened            RealtimeEventKind = "session_opened"
	RealtimeEventSpeechStarted            RealtimeEventKind = "speech_started"
	RealtimeEventSpeechStopped            RealtimeEventKind = "speech_stopped"
	RealtimeEventInputCommitted           RealtimeEventKind = "input_committed"
	RealtimeEventAudioDelta               RealtimeEventKind = "audio_delta"
	RealtimeEventAudioDone                RealtimeEventKind = "audio_done"
	RealtimeEventOutputStarted            RealtimeEventKind = "output_started"
	RealtimeEventTextDelta                RealtimeEventKind = "text_delta"
	RealtimeEventTextFinal                RealtimeEventKind = "text_final"
	RealtimeEventTranscriptDelta          RealtimeEventKind = "transcript_delta"
	RealtimeEventTranscriptFinal          RealtimeEventKind = "transcript_final"
	RealtimeEventInputTranscriptionFailed RealtimeEventKind = "input_transcription_failed"
	RealtimeEventToolCall                 RealtimeEventKind = "tool_call"
	RealtimeEventSelfIntention            RealtimeEventKind = "self_intention"
	RealtimeEventTurnCompleted            RealtimeEventKind = "turn_completed"
	RealtimeEventInterrupted              RealtimeEventKind = "interrupted"
	RealtimeEventContextRequest           RealtimeEventKind = "context_request"
	RealtimeEventSessionUsage             RealtimeEventKind = "session_usage"
	RealtimeEventSessionClosed            RealtimeEventKind = "session_closed"
	RealtimeEventError                    RealtimeEventKind = "error"
)

// RealtimeCodecEvent is one normalized event decoded from a provider WebSocket frame.
type RealtimeCodecEvent struct {
	Kind                    RealtimeEventKind
	ResponseKey             string
	ProviderItemID          string
	ProviderContextID       string
	TextDelta               string
	TranscriptDirection     runtimev1.AiRealtimeTranscriptDirection
	TranscriptTextDelta     bool
	StartMS                 *int64
	EndMS                   *int64
	OffsetMS                int64
	AudioBytes              []byte
	AudioMIME               string
	ToolCall                *TextToolCall
	Usage                   *runtimev1.UsageStats
	SessionAudioSeconds     *float64
	SessionCloseReason      string
	SessionClosureConfirmed bool
	ResponseStatus          RealtimeResponseStatus
	OutputTypes             []string
	NoOutput                bool
	FailureReason           runtimev1.ReasonCode
	FailureActionHint       string
	Diagnostic              *aidiagnostic.ExecutionDiagnostic
	RawType                 string
}

// RealtimeCodecEffect describes outbound wire frames and local normalized
// events produced by encoding one realtime client action.
type RealtimeCodecEffect struct {
	OutboundFrames  [][]byte
	BindInputKey    string
	Events          []RealtimeCodecEvent
	AwaitNativeStop bool
	ResponseKey     string
}

// RealtimeCodec encapsulates stateful frame encoding/decoding for one live
// realtime WebSocket session.
type RealtimeCodec interface {
	OpenFrames(sessionID string) ([][]byte, error)
	EncodeTextInput(sessionID string, text string) (RealtimeCodecEffect, error)
	EncodeAudioInput(sessionID string, pcm []byte, commit bool) (RealtimeCodecEffect, error)
	EncodeInterrupt(sessionID string, responseKey string) (RealtimeCodecEffect, error)
	DecodeFrame(frame []byte) ([]RealtimeCodecEvent, error)
	CloseFrame(sessionID string) ([]byte, bool, error)
	Close()
}

// RealtimeSessionInputEncoder is implemented by RealtimeCodecs that encode
// full runtime AppendRealtimeInputRequest variants (audio frame, text, owner context).
type RealtimeSessionInputEncoder interface {
	EncodeRealtimeInput(eventID string, req *runtimev1.AppendRealtimeInputRequest) (RealtimeCodecEffect, error)
}

// RealtimeOwnerControlEncoder is implemented by RealtimeCodecs that encode
// runtime SubmitRealtimeOwnerControlRequest actions.
type RealtimeOwnerControlEncoder interface {
	EncodeOwnerControl(eventID string, req *runtimev1.SubmitRealtimeOwnerControlRequest) (RealtimeCodecEffect, error)
}

// RealtimeStopWaiter is implemented by RealtimeCodecs that track an in-flight
// response and await native stop confirmation on interrupt/cancel.
type RealtimeStopWaiter interface {
	CurrentResponseKey() string
	WaitNativeStop(ctx context.Context, key string) (RealtimeStopResult, error)
}

// RealtimeSelfIntentionCodec is implemented by owner-controlled RealtimeCodecs
// that support the Runtime-private Agent self-intention tool continuation.
type RealtimeSelfIntentionCodec interface {
	EncodeSelfIntentionResult(eventID, callID, result string) (RealtimeCodecEffect, error)
}

// RealtimeAgentContextResetter resets server-side conversation items between
// Agent turns while preserving any pending audio item.
type RealtimeAgentContextResetter interface {
	ResetAgentContext(eventID string) (RealtimeCodecEffect, error)
}
