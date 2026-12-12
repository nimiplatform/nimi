// Package externalexec defines the core domain model, narrow responsibility-scoped
// adapter interfaces, adapter registry, workflow template validation, and
// explicit-registration outbound endpoint security policy for Nimi's External
// Executor AI execution source.
package externalexec

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"strings"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"google.golang.org/protobuf/types/known/timestamppb"
)

// AdapterKind identifies the wire dialect implemented by an ExternalExecutor.
type AdapterKind string

const (
	AdapterComfyUIServer AdapterKind = "comfyui_server"
	AdapterComfyAPIV2    AdapterKind = "comfy_api_v2"
	AdapterOllama        AdapterKind = "ollama"
)

// Valid reports whether k is a supported ExternalExecutor adapter kind.
func (k AdapterKind) Valid() bool {
	switch k {
	case AdapterComfyUIServer, AdapterComfyAPIV2, AdapterOllama:
		return true
	default:
		return false
	}
}

// IsComfy reports whether k uses the ComfyUI workflow template and binding model.
func (k AdapterKind) IsComfy() bool {
	return k == AdapterComfyUIServer || k == AdapterComfyAPIV2
}

// SupportedUploadMediaKinds returns the honest set of media kinds that adapter k
// can genuinely upload/transmit on the wire:
//   - comfyui_server (/upload/image): image only
//   - comfy_api_v2 (/api/v2/assets): image, video, audio
//   - ollama (/api/chat images[]): image only
func (k AdapterKind) SupportedUploadMediaKinds() []mediacustody.MediaKind {
	switch k {
	case AdapterComfyUIServer:
		return []mediacustody.MediaKind{mediacustody.MediaKindImage}
	case AdapterComfyAPIV2:
		return []mediacustody.MediaKind{
			mediacustody.MediaKindImage,
			mediacustody.MediaKindVideo,
			mediacustody.MediaKindAudio,
		}
	case AdapterOllama:
		return []mediacustody.MediaKind{mediacustody.MediaKindImage}
	default:
		return nil
	}
}

// SupportsUploadMediaKind reports whether adapter k genuinely supports uploading
// media inputs of kind on the wire.
func (k AdapterKind) SupportsUploadMediaKind(kind mediacustody.MediaKind) bool {
	for _, supported := range k.SupportedUploadMediaKinds() {
		if supported == kind {
			return true
		}
	}
	return false
}

// AcceptedUploadMIMETypes returns the canonical accepted MIME types for kind on
// adapter k, or nil if kind is not supported by adapter k.
func (k AdapterKind) AcceptedUploadMIMETypes(kind mediacustody.MediaKind) []string {
	if !k.SupportsUploadMediaKind(kind) {
		return nil
	}
	switch kind {
	case mediacustody.MediaKindImage:
		return []string{"image/png", "image/jpeg", "image/webp", "image/gif"}
	case mediacustody.MediaKindVideo:
		return []string{"video/mp4", "video/webm"}
	case mediacustody.MediaKindAudio:
		return []string{"audio/wav", "audio/mpeg", "audio/flac", "audio/ogg"}
	default:
		return nil
	}
}

// DriverDialect returns the canonical Runtime driver dialect identifier for k.
func (k AdapterKind) DriverDialect() string {
	switch k {
	case AdapterComfyUIServer:
		return "external/comfyui_server/v1"
	case AdapterComfyAPIV2:
		return "external/comfy_api_v2/v1"
	case AdapterOllama:
		return "external/ollama/v1"
	default:
		return ""
	}
}

// Proto converts k to its protobuf enum value.
func (k AdapterKind) Proto() runtimev1.ExternalExecutorAdapterKind {
	switch k {
	case AdapterComfyUIServer:
		return runtimev1.ExternalExecutorAdapterKind_EXTERNAL_EXECUTOR_ADAPTER_KIND_COMFYUI_SERVER
	case AdapterComfyAPIV2:
		return runtimev1.ExternalExecutorAdapterKind_EXTERNAL_EXECUTOR_ADAPTER_KIND_COMFY_API_V2
	case AdapterOllama:
		return runtimev1.ExternalExecutorAdapterKind_EXTERNAL_EXECUTOR_ADAPTER_KIND_OLLAMA
	default:
		return runtimev1.ExternalExecutorAdapterKind_EXTERNAL_EXECUTOR_ADAPTER_KIND_UNSPECIFIED
	}
}

// AdapterKindFromProto converts a protobuf adapter kind enum to AdapterKind.
func AdapterKindFromProto(value runtimev1.ExternalExecutorAdapterKind) (AdapterKind, bool) {
	switch value {
	case runtimev1.ExternalExecutorAdapterKind_EXTERNAL_EXECUTOR_ADAPTER_KIND_COMFYUI_SERVER:
		return AdapterComfyUIServer, true
	case runtimev1.ExternalExecutorAdapterKind_EXTERNAL_EXECUTOR_ADAPTER_KIND_COMFY_API_V2:
		return AdapterComfyAPIV2, true
	case runtimev1.ExternalExecutorAdapterKind_EXTERNAL_EXECUTOR_ADAPTER_KIND_OLLAMA:
		return AdapterOllama, true
	default:
		return "", false
	}
}

// Locality describes network placement and outbound validation class only.
// External never inherits Local strict local privacy guarantees regardless of locality.
type Locality string

const (
	LocalitySameHost Locality = "same_host"
	LocalityLAN      Locality = "lan"
	LocalityCloud    Locality = "cloud"
)

// Valid reports whether l is a supported ExternalExecutor locality.
func (l Locality) Valid() bool {
	switch l {
	case LocalitySameHost, LocalityLAN, LocalityCloud:
		return true
	default:
		return false
	}
}

// Proto converts l to its protobuf enum value.
func (l Locality) Proto() runtimev1.ExternalExecutorLocality {
	switch l {
	case LocalitySameHost:
		return runtimev1.ExternalExecutorLocality_EXTERNAL_EXECUTOR_LOCALITY_SAME_HOST
	case LocalityLAN:
		return runtimev1.ExternalExecutorLocality_EXTERNAL_EXECUTOR_LOCALITY_LAN
	case LocalityCloud:
		return runtimev1.ExternalExecutorLocality_EXTERNAL_EXECUTOR_LOCALITY_CLOUD
	default:
		return runtimev1.ExternalExecutorLocality_EXTERNAL_EXECUTOR_LOCALITY_UNSPECIFIED
	}
}

// LocalityFromProto converts a protobuf locality enum to Locality.
func LocalityFromProto(value runtimev1.ExternalExecutorLocality) (Locality, bool) {
	switch value {
	case runtimev1.ExternalExecutorLocality_EXTERNAL_EXECUTOR_LOCALITY_SAME_HOST:
		return LocalitySameHost, true
	case runtimev1.ExternalExecutorLocality_EXTERNAL_EXECUTOR_LOCALITY_LAN:
		return LocalityLAN, true
	case runtimev1.ExternalExecutorLocality_EXTERNAL_EXECUTOR_LOCALITY_CLOUD:
		return LocalityCloud, true
	default:
		return "", false
	}
}

// AuthKind identifies the optional credential custody mode of an ExternalExecutor.
type AuthKind string

const (
	AuthNone        AuthKind = "none"
	AuthBearerToken AuthKind = "bearer_token"
)

// Valid reports whether a is a supported ExternalExecutor auth kind.
func (a AuthKind) Valid() bool {
	switch a {
	case AuthNone, AuthBearerToken:
		return true
	default:
		return false
	}
}

// Proto converts a to its protobuf enum value.
func (a AuthKind) Proto() runtimev1.ExternalExecutorAuthKind {
	switch a {
	case AuthNone:
		return runtimev1.ExternalExecutorAuthKind_EXTERNAL_EXECUTOR_AUTH_KIND_NONE
	case AuthBearerToken:
		return runtimev1.ExternalExecutorAuthKind_EXTERNAL_EXECUTOR_AUTH_KIND_BEARER_TOKEN
	default:
		return runtimev1.ExternalExecutorAuthKind_EXTERNAL_EXECUTOR_AUTH_KIND_UNSPECIFIED
	}
}

// AuthKindFromProto converts a protobuf auth kind enum to AuthKind.
func AuthKindFromProto(value runtimev1.ExternalExecutorAuthKind) (AuthKind, bool) {
	switch value {
	case runtimev1.ExternalExecutorAuthKind_EXTERNAL_EXECUTOR_AUTH_KIND_NONE:
		return AuthNone, true
	case runtimev1.ExternalExecutorAuthKind_EXTERNAL_EXECUTOR_AUTH_KIND_BEARER_TOKEN:
		return AuthBearerToken, true
	default:
		return "", false
	}
}

// ExecutorStatus identifies the administrative lifecycle state of an ExternalExecutor.
type ExecutorStatus string

const (
	StatusActive   ExecutorStatus = "active"
	StatusDisabled ExecutorStatus = "disabled"
)

// Valid reports whether s is a supported ExternalExecutor status.
func (s ExecutorStatus) Valid() bool {
	switch s {
	case StatusActive, StatusDisabled:
		return true
	default:
		return false
	}
}

// Proto converts s to its protobuf enum value.
func (s ExecutorStatus) Proto() runtimev1.ExternalExecutorStatus {
	switch s {
	case StatusActive:
		return runtimev1.ExternalExecutorStatus_EXTERNAL_EXECUTOR_STATUS_ACTIVE
	case StatusDisabled:
		return runtimev1.ExternalExecutorStatus_EXTERNAL_EXECUTOR_STATUS_DISABLED
	default:
		return runtimev1.ExternalExecutorStatus_EXTERNAL_EXECUTOR_STATUS_UNSPECIFIED
	}
}

// ExecutorStatusFromProto converts a protobuf status enum to ExecutorStatus.
func ExecutorStatusFromProto(value runtimev1.ExternalExecutorStatus) (ExecutorStatus, bool) {
	switch value {
	case runtimev1.ExternalExecutorStatus_EXTERNAL_EXECUTOR_STATUS_ACTIVE:
		return StatusActive, true
	case runtimev1.ExternalExecutorStatus_EXTERNAL_EXECUTOR_STATUS_DISABLED:
		return StatusDisabled, true
	default:
		return "", false
	}
}

// ComfyValueType identifies the typed value expected by a ComfyUI input binding.
type ComfyValueType string

const (
	ComfyValueString   ComfyValueType = "string"
	ComfyValueInt64    ComfyValueType = "int64"
	ComfyValueFloat64  ComfyValueType = "float64"
	ComfyValueBool     ComfyValueType = "bool"
	ComfyValueImageRef ComfyValueType = "image_ref"
	ComfyValueVideoRef ComfyValueType = "video_ref"
	ComfyValueAudioRef ComfyValueType = "audio_ref"
	ComfyValueMediaRef ComfyValueType = "media_ref"
)

// Valid reports whether v is a supported ComfyUI binding value type.
func (v ComfyValueType) Valid() bool {
	switch v {
	case ComfyValueString,
		ComfyValueInt64,
		ComfyValueFloat64,
		ComfyValueBool,
		ComfyValueImageRef,
		ComfyValueVideoRef,
		ComfyValueAudioRef,
		ComfyValueMediaRef:
		return true
	default:
		return false
	}
}

// IsMediaRef reports whether v binds a canonical media asset reference slot
// (image_ref, video_ref, audio_ref, or generic media_ref).
func (v ComfyValueType) IsMediaRef() bool {
	switch v {
	case ComfyValueImageRef, ComfyValueVideoRef, ComfyValueAudioRef, ComfyValueMediaRef:
		return true
	default:
		return false
	}
}

// Proto converts v to its protobuf enum value.
func (v ComfyValueType) Proto() runtimev1.ExternalComfyValueType {
	switch v {
	case ComfyValueString:
		return runtimev1.ExternalComfyValueType_EXTERNAL_COMFY_VALUE_TYPE_STRING
	case ComfyValueInt64:
		return runtimev1.ExternalComfyValueType_EXTERNAL_COMFY_VALUE_TYPE_INT64
	case ComfyValueFloat64:
		return runtimev1.ExternalComfyValueType_EXTERNAL_COMFY_VALUE_TYPE_FLOAT64
	case ComfyValueBool:
		return runtimev1.ExternalComfyValueType_EXTERNAL_COMFY_VALUE_TYPE_BOOL
	case ComfyValueImageRef, ComfyValueMediaRef:
		return runtimev1.ExternalComfyValueType_EXTERNAL_COMFY_VALUE_TYPE_IMAGE_REF
	case ComfyValueVideoRef:
		return runtimev1.ExternalComfyValueType_EXTERNAL_COMFY_VALUE_TYPE_VIDEO_REF
	case ComfyValueAudioRef:
		return runtimev1.ExternalComfyValueType_EXTERNAL_COMFY_VALUE_TYPE_AUDIO_REF
	default:
		return runtimev1.ExternalComfyValueType_EXTERNAL_COMFY_VALUE_TYPE_UNSPECIFIED
	}
}

// ComfyValueTypeFromProto converts a protobuf value type enum to ComfyValueType.
func ComfyValueTypeFromProto(value runtimev1.ExternalComfyValueType) (ComfyValueType, bool) {
	switch value {
	case runtimev1.ExternalComfyValueType_EXTERNAL_COMFY_VALUE_TYPE_STRING:
		return ComfyValueString, true
	case runtimev1.ExternalComfyValueType_EXTERNAL_COMFY_VALUE_TYPE_INT64:
		return ComfyValueInt64, true
	case runtimev1.ExternalComfyValueType_EXTERNAL_COMFY_VALUE_TYPE_FLOAT64:
		return ComfyValueFloat64, true
	case runtimev1.ExternalComfyValueType_EXTERNAL_COMFY_VALUE_TYPE_BOOL:
		return ComfyValueBool, true
	case runtimev1.ExternalComfyValueType_EXTERNAL_COMFY_VALUE_TYPE_IMAGE_REF:
		return ComfyValueImageRef, true
	case runtimev1.ExternalComfyValueType_EXTERNAL_COMFY_VALUE_TYPE_VIDEO_REF:
		return ComfyValueVideoRef, true
	case runtimev1.ExternalComfyValueType_EXTERNAL_COMFY_VALUE_TYPE_AUDIO_REF:
		return ComfyValueAudioRef, true
	default:
		return "", false
	}
}

// ResolvedEndpoint holds one Runtime-resolved external endpoint origin and
// optional ephemeral credential for a single outbound operation.
// Never log, persist, or project ResolvedEndpoint to ordinary consumer Apps.
type ResolvedEndpoint struct {
	ExecutorID    string
	AdapterKind   AdapterKind
	Locality      Locality
	BaseURL       string
	AuthKind      AuthKind
	BearerToken   string
	Generation    uint64
	CredentialRef string
}

// String returns a redacted diagnostic summary that never discloses BaseURL or BearerToken.
func (e ResolvedEndpoint) String() string {
	return fmt.Sprintf("executor=%s adapter=%s locality=%s auth=%s generation=%d",
		e.ExecutorID, e.AdapterKind, e.Locality, e.AuthKind, e.Generation)
}

// EndpointHealth captures one connectivity diagnostic probe for an ExternalExecutor.
type EndpointHealth struct {
	OK            bool                 `json:"ok"`
	ReasonCode    runtimev1.ReasonCode `json:"reason_code"`
	Detail        string               `json:"detail,omitempty"`
	ServerVersion string               `json:"server_version,omitempty"`
	LatencyMs     int64                `json:"latency_ms,omitempty"`
	CheckedAt     time.Time            `json:"checked_at,omitempty"`
}

// ToProto converts EndpointHealth to its protobuf representation.
func (h EndpointHealth) ToProto() *runtimev1.ExternalExecutorHealth {
	out := &runtimev1.ExternalExecutorHealth{
		Ok:            h.OK,
		ReasonCode:    h.ReasonCode,
		Detail:        h.Detail,
		ServerVersion: h.ServerVersion,
		LatencyMs:     h.LatencyMs,
	}
	if !h.CheckedAt.IsZero() {
		out.CheckedAt = timestamppb.New(h.CheckedAt.UTC())
	}
	return out
}

// OllamaThinkingValues preserves the difference between named levels and
// actual boolean switches reported by /api/show. Nil means no precise metadata.
type OllamaThinkingValues struct {
	On     bool     `json:"on,omitempty"`
	Off    bool     `json:"off,omitempty"`
	Levels []string `json:"levels,omitempty"`
}

func (v *OllamaThinkingValues) Clone() *OllamaThinkingValues {
	if v == nil {
		return nil
	}
	return &OllamaThinkingValues{On: v.On, Off: v.Off, Levels: append([]string(nil), v.Levels...)}
}

// OllamaTargetMetadata carries metadata discovered live from Ollama /api/tags and /api/show.
type OllamaTargetMetadata struct {
	Thinking              *OllamaThinkingValues `json:"thinking,omitempty"`
	ModelName             string                `json:"model_name"`
	Digest                string                `json:"digest,omitempty"`
	DeclaredCapabilities  []string              `json:"declared_capabilities,omitempty"`
	SupportedCapabilities []string              `json:"supported_capabilities,omitempty"`
	ContextLength         *uint64               `json:"context_length,omitempty"`
	EmbeddingDimensions   *uint32               `json:"embedding_dimensions,omitempty"`
	Family                string                `json:"family,omitempty"`
	ParameterSize         string                `json:"parameter_size,omitempty"`
	QuantizationLevel     string                `json:"quantization_level,omitempty"`
	SizeBytes             int64                 `json:"size_bytes,omitempty"`
	ModifiedAt            time.Time             `json:"modified_at,omitempty"`
}

// ToProto converts OllamaTargetMetadata to its protobuf representation.
func (m *OllamaTargetMetadata) ToProto() *runtimev1.ExternalOllamaTargetMetadata {
	if m == nil {
		return nil
	}
	out := &runtimev1.ExternalOllamaTargetMetadata{
		ModelName:             m.ModelName,
		Digest:                m.Digest,
		DeclaredCapabilities:  append([]string(nil), m.DeclaredCapabilities...),
		SupportedCapabilities: append([]string(nil), m.SupportedCapabilities...),
		Family:                m.Family,
		ParameterSize:         m.ParameterSize,
		QuantizationLevel:     m.QuantizationLevel,
		SizeBytes:             m.SizeBytes,
	}
	if m.ContextLength != nil {
		v := *m.ContextLength
		out.ContextLength = &v
	}
	if m.EmbeddingDimensions != nil {
		v := *m.EmbeddingDimensions
		out.EmbeddingDimensions = &v
	}
	if !m.ModifiedAt.IsZero() {
		out.ModifiedAt = timestamppb.New(m.ModifiedAt.UTC())
	}
	return out
}

// Clone returns a deep copy of OllamaTargetMetadata.
func (m *OllamaTargetMetadata) Clone() *OllamaTargetMetadata {
	if m == nil {
		return nil
	}
	cp := *m
	cp.Thinking = m.Thinking.Clone()
	cp.DeclaredCapabilities = append([]string(nil), m.DeclaredCapabilities...)
	cp.SupportedCapabilities = append([]string(nil), m.SupportedCapabilities...)
	if m.ContextLength != nil {
		v := *m.ContextLength
		cp.ContextLength = &v
	}
	if m.EmbeddingDimensions != nil {
		v := *m.EmbeddingDimensions
		cp.EmbeddingDimensions = &v
	}
	return &cp
}

// OllamaModelSnapshotVersion is the persisted schema version for versioned
// Ollama /api/show (digest, embedding_length) snapshots (D-08).
const OllamaModelSnapshotVersion = 1

// OllamaModelSnapshot persists versioned, secret-free model metadata observed
// from Ollama /api/show (paired with the model digest) so zero-network readers
// such as Cognition Memory DescribeMemoryEmbedding can resolve deterministic
// embedding dimensions without initiating outbound calls.
// Never persists base_url, raw IP addresses, or credentials.
type OllamaModelSnapshot struct {
	Thinking            *OllamaThinkingValues `json:"thinking,omitempty"`
	SchemaVersion       int                   `json:"schema_version"`
	ExecutorID          string                `json:"executor_id"`
	ExecutorGeneration  uint64                `json:"executor_generation,omitempty"`
	ModelName           string                `json:"model_name"`
	Digest              string                `json:"digest"`
	EmbeddingLength     uint32                `json:"embedding_length,omitempty"`
	ContextLength       uint64                `json:"context_length,omitempty"`
	CapabilityContracts []string              `json:"capability_contracts,omitempty"`
	ObservedAt          time.Time             `json:"observed_at"`
}

// Clone returns a deep copy of s.
func (s OllamaModelSnapshot) Clone() OllamaModelSnapshot {
	cp := s
	cp.Thinking = s.Thinking.Clone()
	cp.CapabilityContracts = append([]string(nil), s.CapabilityContracts...)
	return cp
}

// CanonicalOllamaModelName normalizes an Ollama model name by appending the
// implicit ":latest" tag when no explicit tag or digest is present, while
// preserving registry host:port prefixes (e.g. "registry.local:5000/model:latest").
func CanonicalOllamaModelName(name string) string {
	trimmed := strings.TrimSpace(name)
	if trimmed == "" {
		return ""
	}
	if strings.Contains(trimmed, "@") {
		return trimmed
	}
	lastSlash := strings.LastIndex(trimmed, "/")
	lastColon := strings.LastIndex(trimmed, ":")
	if lastColon == -1 || lastColon < lastSlash {
		return trimmed + ":latest"
	}
	return trimmed
}

// OllamaSnapshotStore queries and cleans versioned OllamaModelSnapshot records
// strictly from local state without making outbound network calls. Writes are
// owned exclusively by account+generation-guarded methods on services/externalexec.Store.
type OllamaSnapshotStore interface {
	GetOllamaSnapshot(executorID, modelName string) (OllamaModelSnapshot, bool, error)
	DeleteOllamaSnapshotsForExecutor(executorID string) error
}

// DiscoveredTarget describes one live-discovered target returned by EndpointInspector.
type DiscoveredTarget struct {
	TargetID           string
	DisplayName        string
	CapabilityContract string
	SupportedFeatures  []string
	ContentSHA256      string
	OllamaModel        *OllamaTargetMetadata
	TextBehaviors      []*runtimev1.TextBehaviorCapabilityProjection
	CapabilityProfile  *capabilitydriver.CapabilityProfileSpec
	VerificationState  capabilitydriver.VerificationState
	Warnings           []string
}

// ComfyMediaSlotKey uniquely identifies one canonical (role, media_kind, ordinal)
// media input slot derived deterministically from ordered MediaInputItem values (D-09).
type ComfyMediaSlotKey struct {
	Role      mediacustody.Role      `json:"role"`
	MediaKind mediacustody.MediaKind `json:"media_kind"`
	Ordinal   int                    `json:"ordinal"`
}

// String returns the canonical slot identifier:
//   - indexed reference slots: "reference.image.0", "reference.video.0", "reference.audio.0", ...
//   - singleton slots: "mask.image", "control.image", "markup.image", "first_frame.image", "last_frame.image"
func (k ComfyMediaSlotKey) String() string {
	if k.Role == mediacustody.RoleReference {
		return fmt.Sprintf("%s.%s.%d", k.Role, k.MediaKind, k.Ordinal)
	}
	if k.Ordinal == 0 {
		return fmt.Sprintf("%s.%s", k.Role, k.MediaKind)
	}
	return fmt.Sprintf("%s.%s.%d", k.Role, k.MediaKind, k.Ordinal)
}

// ComfyMediaSlotSummary describes one consumer-safe logical media slot derived
// from validated ComfyInputBindings without exposing internal ComfyUI node IDs,
// input keys, or raw APIPromptJSON.
type ComfyMediaSlotSummary struct {
	Key          ComfyMediaSlotKey `json:"key"`
	CanonicalKey string            `json:"canonical_key"`
	Required     bool              `json:"required"`
	FanOutCount  int               `json:"fan_out_count"`
}

// ComfyInputBinding binds one logical capability field to an exact ComfyUI node input.
type ComfyInputBinding struct {
	LogicalField         string         `json:"logical_field"`
	NodeID               string         `json:"node_id"`
	InputKey             string         `json:"input_key"`
	ValueType            ComfyValueType `json:"value_type"`
	Required             bool           `json:"required"`
	MinInt               *int64         `json:"min_int,omitempty"`
	MaxInt               *int64         `json:"max_int,omitempty"`
	MinFloat             *float64       `json:"min_float,omitempty"`
	MaxFloat             *float64       `json:"max_float,omitempty"`
	RandomizeWhenOmitted bool           `json:"randomize_when_omitted,omitempty"`
}

// ToProto converts ComfyInputBinding to protobuf.
func (b ComfyInputBinding) ToProto() *runtimev1.ExternalComfyInputBinding {
	out := &runtimev1.ExternalComfyInputBinding{
		LogicalField:         b.LogicalField,
		NodeId:               b.NodeID,
		InputKey:             b.InputKey,
		ValueType:            b.ValueType.Proto(),
		Required:             b.Required,
		RandomizeWhenOmitted: b.RandomizeWhenOmitted,
	}
	if b.MinInt != nil {
		v := *b.MinInt
		out.MinInt = &v
	}
	if b.MaxInt != nil {
		v := *b.MaxInt
		out.MaxInt = &v
	}
	if b.MinFloat != nil {
		v := *b.MinFloat
		out.MinFloat = &v
	}
	if b.MaxFloat != nil {
		v := *b.MaxFloat
		out.MaxFloat = &v
	}
	return out
}

// ComfyInputBindingFromProto converts protobuf to ComfyInputBinding.
func ComfyInputBindingFromProto(in *runtimev1.ExternalComfyInputBinding) ComfyInputBinding {
	if in == nil {
		return ComfyInputBinding{}
	}
	logicalField := strings.TrimSpace(in.GetLogicalField())
	valueType, _ := ComfyValueTypeFromProto(in.GetValueType())
	out := ComfyInputBinding{
		LogicalField:         logicalField,
		NodeID:               strings.TrimSpace(in.GetNodeId()),
		InputKey:             strings.TrimSpace(in.GetInputKey()),
		ValueType:            valueType,
		Required:             in.GetRequired(),
		RandomizeWhenOmitted: in.GetRandomizeWhenOmitted(),
	}
	if in.MinInt != nil {
		v := *in.MinInt
		out.MinInt = &v
	}
	if in.MaxInt != nil {
		v := *in.MaxInt
		out.MaxInt = &v
	}
	if in.MinFloat != nil {
		v := *in.MinFloat
		out.MinFloat = &v
	}
	if in.MaxFloat != nil {
		v := *in.MaxFloat
		out.MaxFloat = &v
	}
	return out
}

// ComfyOutputBinding binds one exact ComfyUI output node bucket to a canonical Nimi output slot.
type ComfyOutputBinding struct {
	OutputSlot       string `json:"output_slot"`
	NodeID           string `json:"node_id"`
	OutputKey        string `json:"output_key"`
	ExpectedMimeType string `json:"expected_mime_type,omitempty"`
	Required         bool   `json:"required"`
}

// ToProto converts ComfyOutputBinding to protobuf.
func (b ComfyOutputBinding) ToProto() *runtimev1.ExternalComfyOutputBinding {
	return &runtimev1.ExternalComfyOutputBinding{
		OutputSlot:       b.OutputSlot,
		NodeId:           b.NodeID,
		OutputKey:        b.OutputKey,
		ExpectedMimeType: b.ExpectedMimeType,
		Required:         b.Required,
	}
}

// ComfyOutputBindingFromProto converts protobuf to ComfyOutputBinding.
func ComfyOutputBindingFromProto(in *runtimev1.ExternalComfyOutputBinding) ComfyOutputBinding {
	if in == nil {
		return ComfyOutputBinding{}
	}
	return ComfyOutputBinding{
		OutputSlot:       strings.TrimSpace(in.GetOutputSlot()),
		NodeID:           strings.TrimSpace(in.GetNodeId()),
		OutputKey:        strings.TrimSpace(in.GetOutputKey()),
		ExpectedMimeType: strings.TrimSpace(in.GetExpectedMimeType()),
		Required:         in.GetRequired(),
	}
}

// ComfyWorkflowTemplate stores a management-only ComfyUI workflow_api.json template
// and its explicit I/O binding manifest. Never projected to ordinary consumer Apps.
type ComfyWorkflowTemplate struct {
	APIPromptJSON       string               `json:"api_prompt_json"`
	InputBindings       []ComfyInputBinding  `json:"input_bindings,omitempty"`
	OutputBindings      []ComfyOutputBinding `json:"output_bindings,omitempty"`
	RequiredNodeClasses []string             `json:"required_node_classes,omitempty"`
}

// ToProto converts ComfyWorkflowTemplate to protobuf.
func (t *ComfyWorkflowTemplate) ToProto() *runtimev1.ExternalComfyWorkflowTemplate {
	if t == nil {
		return nil
	}
	inputs := make([]*runtimev1.ExternalComfyInputBinding, len(t.InputBindings))
	for i, b := range t.InputBindings {
		inputs[i] = b.ToProto()
	}
	outputs := make([]*runtimev1.ExternalComfyOutputBinding, len(t.OutputBindings))
	for i, b := range t.OutputBindings {
		outputs[i] = b.ToProto()
	}
	return &runtimev1.ExternalComfyWorkflowTemplate{
		ApiPromptJson:       t.APIPromptJSON,
		InputBindings:       inputs,
		OutputBindings:      outputs,
		RequiredNodeClasses: append([]string(nil), t.RequiredNodeClasses...),
	}
}

// ComfyWorkflowTemplateFromProto converts protobuf to ComfyWorkflowTemplate.
func ComfyWorkflowTemplateFromProto(in *runtimev1.ExternalComfyWorkflowTemplate) *ComfyWorkflowTemplate {
	if in == nil {
		return nil
	}
	inputs := make([]ComfyInputBinding, len(in.GetInputBindings()))
	for i, b := range in.GetInputBindings() {
		inputs[i] = ComfyInputBindingFromProto(b)
	}
	outputs := make([]ComfyOutputBinding, len(in.GetOutputBindings()))
	for i, b := range in.GetOutputBindings() {
		outputs[i] = ComfyOutputBindingFromProto(b)
	}
	return &ComfyWorkflowTemplate{
		APIPromptJSON:       in.GetApiPromptJson(),
		InputBindings:       inputs,
		OutputBindings:      outputs,
		RequiredNodeClasses: append([]string(nil), in.GetRequiredNodeClasses()...),
	}
}

// Clone returns a deep copy of ComfyWorkflowTemplate.
func (t *ComfyWorkflowTemplate) Clone() *ComfyWorkflowTemplate {
	if t == nil {
		return nil
	}
	cp := &ComfyWorkflowTemplate{
		APIPromptJSON:       t.APIPromptJSON,
		InputBindings:       make([]ComfyInputBinding, len(t.InputBindings)),
		OutputBindings:      append([]ComfyOutputBinding(nil), t.OutputBindings...),
		RequiredNodeClasses: append([]string(nil), t.RequiredNodeClasses...),
	}
	for i, b := range t.InputBindings {
		bCopy := b
		if b.MinInt != nil {
			v := *b.MinInt
			bCopy.MinInt = &v
		}
		if b.MaxInt != nil {
			v := *b.MaxInt
			bCopy.MaxInt = &v
		}
		if b.MinFloat != nil {
			v := *b.MinFloat
			bCopy.MinFloat = &v
		}
		if b.MaxFloat != nil {
			v := *b.MaxFloat
			bCopy.MaxFloat = &v
		}
		cp.InputBindings[i] = bCopy
	}
	return cp
}

// TextToolDefinition describes one function tool exposed to an external text dialect.
type TextToolDefinition struct {
	Name                 string          `json:"name"`
	Description          string          `json:"description,omitempty"`
	ParametersJSONSchema json.RawMessage `json:"parameters_json_schema,omitempty"`
}

// TextToolChoice controls tool selection behavior on an external text dialect.
type TextToolChoice struct {
	Mode     string `json:"mode,omitempty"` // "", "auto", "none", "required", "tool"
	ToolName string `json:"tool_name,omitempty"`
}

// TextToolCall describes one structured function tool call emitted by or
// replayed into an external text model conversation.
type TextToolCall struct {
	ID            string `json:"id"`
	Name          string `json:"name"`
	ArgumentsJSON string `json:"arguments_json"`
}

// TextReasoningOptions controls external text reasoning behavior and visibility.
type TextReasoningOptions struct {
	Mode         string `json:"mode,omitempty"`         // "", "default", "off"/"disabled", "on"/"enabled"/"required"/"adaptive"
	Effort       string `json:"effort,omitempty"`       // "", "low", "medium", "high"
	Presentation string `json:"presentation,omitempty"` // "", "hidden", "summary"/"visible"
}

// TextMessage represents one ordered chat turn captured for external text execution.
type TextMessage struct {
	Role       string         `json:"role"`
	Content    string         `json:"content"`
	Name       string         `json:"name,omitempty"`
	Images     [][]byte       `json:"images,omitempty"`
	ToolCalls  []TextToolCall `json:"tool_calls,omitempty"`
	ToolCallID string         `json:"tool_call_id,omitempty"`
	ToolName   string         `json:"tool_name,omitempty"`
	Thinking   string         `json:"thinking,omitempty"`
}

// TextCapture freezes all validated inputs for one synchronous or streaming text execution.
type TextCapture struct {
	ModelName        string                `json:"model_name"`
	ModelDigest      string                `json:"model_digest,omitempty"`
	SystemPrompt     string                `json:"system_prompt,omitempty"`
	Messages         []TextMessage         `json:"messages"`
	Temperature      *float64              `json:"temperature,omitempty"`
	TopP             *float64              `json:"top_p,omitempty"`
	TopK             *int32                `json:"top_k,omitempty"`
	MaxTokens        *int32                `json:"max_tokens,omitempty"`
	PresencePenalty  *float64              `json:"presence_penalty,omitempty"`
	FrequencyPenalty *float64              `json:"frequency_penalty,omitempty"`
	Stop             []string              `json:"stop,omitempty"`
	Seed             *int64                `json:"seed,omitempty"`
	ResponseFormat   string                `json:"response_format,omitempty"`
	JSONSchema       string                `json:"json_schema,omitempty"`
	Tools            []TextToolDefinition  `json:"tools,omitempty"`
	ToolChoice       *TextToolChoice       `json:"tool_choice,omitempty"`
	Reasoning        *TextReasoningOptions `json:"reasoning,omitempty"`
	TurnIndex        *int                  `json:"turn_index,omitempty"`
}

// TextDelta carries one incremental text or tool-call chunk emitted by ExecuteTextStream.
type TextDelta struct {
	Text            string
	ReasoningText   string
	ToolCalls       []TextToolCall
	PrivateActivity bool
}

// TextDeltaFunc receives incremental chunks during streaming text execution.
type TextDeltaFunc func(delta TextDelta) error

// TextOutcome carries the validated terminal output of synchronous or streaming text execution.
type TextOutcome struct {
	Text          string
	ReasoningText string
	ToolCalls     []TextToolCall
	FinishReason  runtimev1.FinishReason
	RawDoneReason string
	Usage         *runtimev1.UsageStats
	ModelResolved string
	ModelDigest   string
}

// EmbedCapture freezes all validated inputs for one synchronous embedding execution.
type EmbedCapture struct {
	ModelName          string   `json:"model_name"`
	ModelDigest        string   `json:"model_digest,omitempty"`
	Inputs             []string `json:"inputs"`
	Truncate           bool     `json:"truncate"`
	ExpectedDimensions int      `json:"expected_dimensions,omitempty"`
	Dimensions         *int     `json:"dimensions,omitempty"`
}

// EmbedOutcome carries validated batch embedding vectors and observed model identity.
type EmbedOutcome struct {
	Vectors       [][]float64
	Dimensions    int
	ModelResolved string
	ModelDigest   string
	Usage         *runtimev1.UsageStats
}

// InputArtifactRef freezes one owned RuntimeArtifact input reference for a media job.
type InputArtifactRef struct {
	LogicalField  string                 `json:"logical_field"`
	ArtifactID    string                 `json:"artifact_id"`
	CustodyBodyID string                 `json:"custody_body_id,omitempty"`
	Role          mediacustody.Role      `json:"role,omitempty"`
	MediaKind     mediacustody.MediaKind `json:"media_kind,omitempty"`
	Ordinal       int                    `json:"ordinal,omitempty"`
	OwnerAccount  string                 `json:"owner_account,omitempty"`
	OwnerAppID    string                 `json:"owner_app_id,omitempty"`
	MimeType      string                 `json:"mime_type,omitempty"`
	ContentSHA256 string                 `json:"content_sha256,omitempty"`
	SizeBytes     int64                  `json:"size_bytes,omitempty"`
}

// MediaJobCapture freezes the complete parameter- and seed-injected payload for an
// asynchronous external media ScenarioJob.
type MediaJobCapture struct {
	JobID               string               `json:"job_id"`
	IdempotencyKey      string               `json:"idempotency_key,omitempty"`
	TargetID            string               `json:"target_id"`
	CapabilityContract  string               `json:"capability_contract"`
	ContentSHA256       string               `json:"content_sha256,omitempty"`
	FrozenAPIPromptJSON string               `json:"frozen_api_prompt_json"`
	RequiredNodeClasses []string             `json:"required_node_classes,omitempty"`
	InputBindings       []ComfyInputBinding  `json:"input_bindings,omitempty"`
	OutputBindings      []ComfyOutputBinding `json:"output_bindings,omitempty"`
	InputArtifacts      []InputArtifactRef   `json:"input_artifacts,omitempty"`
	RequestedImageCount int32                `json:"requested_image_count,omitempty"`
	ResolvedSeed        *int64               `json:"resolved_seed,omitempty"`

	// Runtime-wired ephemeral hooks (never persisted):
	// OpenInputArtifact opens an authorized input RuntimeArtifact stream for upload.
	OpenInputArtifact func(ctx context.Context, artifactID string) (body io.ReadCloser, mimeType string, sizeBytes int64, err error) `json:"-"`
	// OnDispatchPossible durably marks possible-dispatch intent immediately before
	// transmitting a non-idempotent or idempotency-keyed remote submit request.
	OnDispatchPossible func() error `json:"-"`
	// OnReceiptAccepted durably persists an accepted remote job ID (such as ComfyUI
	// prompt_id) BEFORE evaluating non-fatal vs required-output node_errors.
	OnReceiptAccepted func(receipt ExternalJobReceipt) error `json:"-"`
}

// ExternalJobReceipt binds one Nimi ScenarioJob to its accepted remote external job.
type ExternalJobReceipt struct {
	RemoteJobID       string                                 `json:"remote_job_id,omitempty"`
	ClientID          string                                 `json:"client_id,omitempty"`
	IdempotencyKey    string                                 `json:"idempotency_key,omitempty"`
	SubmissionOutcome runtimev1.ScenarioJobSubmissionOutcome `json:"submission_outcome"`
	SubmittedAt       time.Time                              `json:"submitted_at,omitempty"`
	NodeErrors        map[string]any                         `json:"node_errors,omitempty"`
	ObservationIssue  *runtimev1.ReasonCode                  `json:"observation_issue,omitempty"`
	Detail            string                                 `json:"detail,omitempty"`
}

// ExternalJobProgress carries best-effort progress updates during external media observation.
type ExternalJobProgress struct {
	Stage       string
	NodeID      string
	CurrentStep int32
	TotalSteps  int32
	Percent     int32
	Message     string
}

// ProgressFunc receives progress updates during ObserveMediaJob.
type ProgressFunc func(progress ExternalJobProgress)

// ExternalJobState identifies the normalized lifecycle state returned by ObserveMediaJob.
type ExternalJobState string

const (
	ExternalJobStatePending   ExternalJobState = "pending"
	ExternalJobStateRunning   ExternalJobState = "running"
	ExternalJobStateCompleted ExternalJobState = "completed"
	ExternalJobStateFailed    ExternalJobState = "failed"
	ExternalJobStateCanceled  ExternalJobState = "canceled"
	ExternalJobStateExpired   ExternalJobState = "expired"
)

// ExternalOutputLocator describes one remote media output ready for ArtifactSink collection.
type ExternalOutputLocator struct {
	OutputSlot       string `json:"output_slot"`
	NodeID           string `json:"node_id,omitempty"`
	OutputKey        string `json:"output_key,omitempty"`
	Filename         string `json:"filename,omitempty"`
	Subfolder        string `json:"subfolder,omitempty"`
	FileType         string `json:"file_type,omitempty"`
	DownloadURL      string `json:"download_url,omitempty"`
	ExpectedMimeType string `json:"expected_mime_type,omitempty"`
}

// ExternalJobObservation captures one authoritative remote status observation.
type ExternalJobObservation struct {
	State            ExternalJobState
	Outputs          []ExternalOutputLocator
	ReasonCode       runtimev1.ReasonCode
	Detail           string
	ObservationIssue *runtimev1.ReasonCode
	ObservedAt       time.Time
}

// ExternalCancelOutcome captures the honest remote stop outcome of CancelMediaJob.
type ExternalCancelOutcome struct {
	StopOutcome runtimev1.ScenarioJobStopOutcome
	ReasonCode  runtimev1.ReasonCode
	Detail      string
}

// ArtifactSink writes validated streamed output bytes into RuntimeArtifact custody.
type ArtifactSink interface {
	PutStream(ctx context.Context, outputSlot string, mimeType string, body io.Reader, sizeHint int64) (CollectedArtifact, error)
}

// ArtifactSinkFunc adapts a function to ArtifactSink.
type ArtifactSinkFunc func(ctx context.Context, outputSlot string, mimeType string, body io.Reader, sizeHint int64) (CollectedArtifact, error)

// PutStream invokes f.
func (f ArtifactSinkFunc) PutStream(ctx context.Context, outputSlot string, mimeType string, body io.Reader, sizeHint int64) (CollectedArtifact, error) {
	return f(ctx, outputSlot, mimeType, body, sizeHint)
}

// CollectedArtifact describes one validated output stored in RuntimeArtifact custody.
type CollectedArtifact struct {
	ArtifactID    string
	OutputSlot    string
	MimeType      string
	SizeBytes     int64
	ContentSHA256 string
}

// @nimi-authority: rule.nimi.runtime.ai-provider.external-execution-capture
// ExternalExecutionCapture is the immutable admission-time snapshot frozen before
// executing a synchronous, streaming, or asynchronous external AI call.
// It freezes ResolvedOrigin and ExecutorGeneration so subsequent ExternalExecutor
// base_url or AIConfig edits never alter an in-flight execution, and never stores
// raw Bearer tokens (only optional opaque CredentialRef).
type ExternalExecutionCapture struct {
	ExecutorID         string           `json:"executor_id"`
	ExecutorGeneration uint64           `json:"executor_generation"`
	ResolvedOrigin     string           `json:"resolved_origin"`
	AdapterKind        AdapterKind      `json:"adapter_kind"`
	Locality           Locality         `json:"locality"`
	AuthKind           AuthKind         `json:"auth_kind"`
	CredentialRef      string           `json:"credential_ref,omitempty"`
	TargetID           string           `json:"target_id"`
	CapabilityContract string           `json:"capability_contract"`
	DriverDialect      string           `json:"driver_dialect"`
	TargetContentSHA   string           `json:"target_content_sha256,omitempty"`
	CapturedAt         time.Time        `json:"captured_at"`
	Text               *TextCapture     `json:"text,omitempty"`
	Embed              *EmbedCapture    `json:"embed,omitempty"`
	Media              *MediaJobCapture `json:"media,omitempty"`
}

// @nimi-authority: definition.nimi.runtime.ai-provider.external-execution-plane
// EndpointInspector is the common health-probe and target-discovery interface
// implemented by every ExternalExecutor dialect.
type EndpointInspector interface {
	Kind() AdapterKind
	CheckEndpoint(ctx context.Context, ep ResolvedEndpoint) (EndpointHealth, error)
	DiscoverTargets(ctx context.Context, ep ResolvedEndpoint, targetID string) ([]DiscoveredTarget, error)
}

// TextEmbedExecutor is the narrow synchronous/streaming text and synchronous
// embedding interface (implemented by dialects such as ollama).
type TextEmbedExecutor interface {
	ExecuteTextSync(ctx context.Context, ep ResolvedEndpoint, cap *TextCapture) (TextOutcome, error)
	ExecuteTextStream(ctx context.Context, ep ResolvedEndpoint, cap *TextCapture, emit TextDeltaFunc) (TextOutcome, error)
	ExecuteEmbed(ctx context.Context, ep ResolvedEndpoint, cap *EmbedCapture) (EmbedOutcome, error)
}

// MediaJobExecutor is the narrow asynchronous media ScenarioJob route adapter
// interface (implemented by dialects such as comfyui_server and comfy_api_v2).
type MediaJobExecutor interface {
	SubmitMediaJob(ctx context.Context, ep ResolvedEndpoint, cap *MediaJobCapture) (ExternalJobReceipt, error)
	ObserveMediaJob(ctx context.Context, ep ResolvedEndpoint, cap *MediaJobCapture, receipt ExternalJobReceipt, onProgress ProgressFunc) (ExternalJobObservation, error)
	CancelMediaJob(ctx context.Context, ep ResolvedEndpoint, cap *MediaJobCapture, receipt ExternalJobReceipt) (ExternalCancelOutcome, error)
	CollectMediaArtifacts(ctx context.Context, ep ResolvedEndpoint, cap *MediaJobCapture, obs ExternalJobObservation, sink ArtifactSink) ([]CollectedArtifact, error)
}
