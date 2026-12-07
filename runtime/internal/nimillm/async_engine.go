package nimillm

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode"

	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
)

const (
	// AsyncTaskReceiptVersion is the current schema version of AsyncTaskReceipt.
	AsyncTaskReceiptVersion = 1

	// MaxAsyncTaskReceiptBytes caps the serialized JSON control envelope of one
	// persisted AsyncTaskReceipt.
	MaxAsyncTaskReceiptBytes = 64 << 10

	maxAsyncTaskIDLen           = 256
	maxQueryPathTemplateLen     = 512
	maxBindingOwnerLen          = 256
	maxGeminiFileIDLen          = 128
	asyncTaskPlaceholderToken   = "{task_id}"
	geminiDownloadPathSuffix    = ":download"
	geminiDownloadExpectedQuery = "alt=media"
)

// Well-known AsyncTaskReceipt.Extra keys validated by ValidateReceiptBase when present.
const (
	ReceiptExtraFileURL          = "file_url"
	ReceiptExtraGeminiFileURL    = "gemini_file_url"
	ReceiptExtraFilePrefix       = "file_prefix"
	ReceiptExtraGeminiFilePrefix = "gemini_file_prefix"
	ReceiptExtraArtifactURL      = "artifact_url"
	ReceiptExtraPollingURL       = "polling_url"
	ReceiptExtraConnectorID      = "connector_id"
	ReceiptExtraInteractionID    = "interaction_id"
)

// Sentinel errors returned by AsyncTaskReceipt validation and AsyncTaskEngine.
var (
	ErrInvalidReceipt          = errors.New("nimillm: invalid async task receipt")
	ErrReceiptVersionInvalid   = errors.New("nimillm: unsupported async task receipt version")
	ErrReceiptDialectMismatch  = errors.New("nimillm: async task receipt dialect mismatch")
	ErrReceiptTaskIDInvalid    = errors.New("nimillm: invalid async task id")
	ErrReceiptPathInvalid      = errors.New("nimillm: invalid async query path template")
	ErrReceiptEndpointMismatch = errors.New("nimillm: async task receipt endpoint origin mismatch")
	ErrReceiptOwnerMissing     = errors.New("nimillm: async task receipt binding owner is required")
	ErrReceiptExpired          = errors.New("nimillm: async task receipt expired")
	ErrReceiptExternalURL      = errors.New("nimillm: async task receipt external file url mismatch")
	ErrAsyncEngineUnavailable  = errors.New("nimillm: async task engine is unavailable")
	ErrAsyncObservationInvalid = errors.New("nimillm: async task observation is invalid")
)

// AsyncTaskState is the normalized lifecycle state of a single remote async task.
type AsyncTaskState string

const (
	AsyncTaskStatePending   AsyncTaskState = "pending"
	AsyncTaskStateRunning   AsyncTaskState = "running"
	AsyncTaskStateSucceeded AsyncTaskState = "succeeded"
	AsyncTaskStateFailed    AsyncTaskState = "failed"
	AsyncTaskStateCanceled  AsyncTaskState = "canceled"
)

// IsValid reports whether s is one of the five canonical AsyncTaskState values.
func (s AsyncTaskState) IsValid() bool {
	switch s {
	case AsyncTaskStatePending,
		AsyncTaskStateRunning,
		AsyncTaskStateSucceeded,
		AsyncTaskStateFailed,
		AsyncTaskStateCanceled:
		return true
	default:
		return false
	}
}

// IsTerminal reports whether s is a terminal task state (succeeded, failed, or canceled).
func (s AsyncTaskState) IsTerminal() bool {
	return s == AsyncTaskStateSucceeded || s == AsyncTaskStateFailed || s == AsyncTaskStateCanceled
}

// AsyncTaskReceipt is the versioned, secret-free durable protocol receipt for
// one original remote async task. It carries NO model_id allowlist and NEVER
// stores raw credentials or media bytes.
type AsyncTaskReceipt struct {
	Version           int               `json:"version"`
	DialectID         string            `json:"dialect_id"`
	Capability        string            `json:"capability"`
	TaskID            string            `json:"task_id"`
	QueryPathTemplate string            `json:"query_path_template"`
	EndpointOrigin    string            `json:"endpoint_origin"`
	BindingOwner      string            `json:"binding_owner"`
	ExpectedMIME      string            `json:"expected_mime,omitempty"`
	MaxArtifactBytes  int64             `json:"max_artifact_bytes,omitempty"`
	ExpiresAt         time.Time         `json:"expires_at,omitempty"`
	Extra             map[string]string `json:"extra,omitempty"`
}

// Clone returns a deep copy of r.
func (r *AsyncTaskReceipt) Clone() *AsyncTaskReceipt {
	if r == nil {
		return nil
	}
	out := *r
	if len(r.Extra) > 0 {
		out.Extra = maps.Clone(r.Extra)
	} else {
		out.Extra = nil
	}
	return &out
}

// ResolveQueryPath validates QueryPathTemplate and TaskID and substitutes
// {task_id} safely (PathEscape in path segments, QueryEscape in query values).
func (r *AsyncTaskReceipt) ResolveQueryPath() (string, error) {
	if r == nil {
		return "", fmt.Errorf("%w: receipt is nil", ErrInvalidReceipt)
	}
	if err := ValidateAsyncTaskID(r.TaskID); err != nil {
		return "", err
	}
	if err := ValidateQueryPathTemplate(r.QueryPathTemplate); err != nil {
		return "", err
	}
	pathPart, queryPart, hasQuery := strings.Cut(r.QueryPathTemplate, "?")
	resolvedPath := strings.ReplaceAll(pathPart, asyncTaskPlaceholderToken, url.PathEscape(r.TaskID))
	if !hasQuery {
		return resolvedPath, nil
	}
	resolvedQuery := strings.ReplaceAll(queryPart, asyncTaskPlaceholderToken, url.QueryEscape(r.TaskID))
	return resolvedPath + "?" + resolvedQuery, nil
}

// AsyncTaskObservation carries the typed output of one single ObserveTask poll.
type AsyncTaskObservation struct {
	State          AsyncTaskState                    `json:"state,omitempty"`
	ProviderStatus string                            `json:"provider_status,omitempty"`
	Artifacts      []*runtimev1.ScenarioArtifact     `json:"artifacts,omitempty"`
	ArtifactURIs   map[string]string                 `json:"artifact_uris,omitempty"`
	Usage          *runtimev1.UsageStats             `json:"usage,omitempty"`
	Diagnostic     *aidiagnostic.ExecutionDiagnostic `json:"diagnostic,omitempty"`
	NextPollAfter  time.Duration                     `json:"next_poll_after,omitempty"`
	Extra          map[string]string                 `json:"extra,omitempty"`
}

// GetArtifacts returns o.Artifacts safely when o is nil.
func (o *AsyncTaskObservation) GetArtifacts() []*runtimev1.ScenarioArtifact {
	if o == nil {
		return nil
	}
	return o.Artifacts
}

type asyncTaskObservationJSON struct {
	State          AsyncTaskState                    `json:"state,omitempty"`
	ProviderStatus string                            `json:"provider_status,omitempty"`
	Artifacts      []json.RawMessage                 `json:"artifacts,omitempty"`
	ArtifactURIs   map[string]string                 `json:"artifact_uris,omitempty"`
	Usage          json.RawMessage                   `json:"usage,omitempty"`
	Diagnostic     *aidiagnostic.ExecutionDiagnostic `json:"diagnostic,omitempty"`
	NextPollAfter  time.Duration                     `json:"next_poll_after,omitempty"`
	Extra          map[string]string                 `json:"extra,omitempty"`
}

// MarshalJSON encodes AsyncTaskObservation with protojson for protobuf fields
// so ScenarioArtifact.Metadata (*structpb.Struct) and UsageStats round-trip strictly.
func (o AsyncTaskObservation) MarshalJSON() ([]byte, error) {
	wire := asyncTaskObservationJSON{
		State:          o.State,
		ProviderStatus: o.ProviderStatus,
		ArtifactURIs:   o.ArtifactURIs,
		Diagnostic:     o.Diagnostic,
		NextPollAfter:  o.NextPollAfter,
		Extra:          o.Extra,
	}
	if len(o.Artifacts) > 0 {
		wire.Artifacts = make([]json.RawMessage, len(o.Artifacts))
		for i, art := range o.Artifacts {
			if art == nil {
				wire.Artifacts[i] = json.RawMessage("null")
				continue
			}
			raw, err := protojson.Marshal(art)
			if err != nil {
				return nil, fmt.Errorf("marshal async observation artifact[%d]: %w", i, err)
			}
			wire.Artifacts[i] = raw
		}
	}
	if o.Usage != nil {
		raw, err := protojson.Marshal(o.Usage)
		if err != nil {
			return nil, fmt.Errorf("marshal async observation usage: %w", err)
		}
		wire.Usage = raw
	}
	return json.Marshal(wire)
}

// UnmarshalJSON decodes AsyncTaskObservation strictly using protojson for
// ScenarioArtifact and UsageStats fields.
func (o *AsyncTaskObservation) UnmarshalJSON(data []byte) error {
	dec := json.NewDecoder(strings.NewReader(string(data)))
	dec.DisallowUnknownFields()
	var wire asyncTaskObservationJSON
	if err := dec.Decode(&wire); err != nil {
		return err
	}
	out := AsyncTaskObservation{
		State:          wire.State,
		ProviderStatus: wire.ProviderStatus,
		ArtifactURIs:   wire.ArtifactURIs,
		Diagnostic:     wire.Diagnostic,
		NextPollAfter:  wire.NextPollAfter,
		Extra:          wire.Extra,
	}
	if len(wire.Artifacts) > 0 {
		out.Artifacts = make([]*runtimev1.ScenarioArtifact, len(wire.Artifacts))
		for i, raw := range wire.Artifacts {
			trimmed := strings.TrimSpace(string(raw))
			if trimmed == "" || trimmed == "null" {
				continue
			}
			art := &runtimev1.ScenarioArtifact{}
			if err := (protojson.UnmarshalOptions{DiscardUnknown: false}).Unmarshal(raw, art); err != nil {
				return fmt.Errorf("unmarshal async observation artifact[%d]: %w", i, err)
			}
			out.Artifacts[i] = art
		}
	}
	if trimmedUsage := strings.TrimSpace(string(wire.Usage)); trimmedUsage != "" && trimmedUsage != "null" {
		usage := &runtimev1.UsageStats{}
		if err := (protojson.UnmarshalOptions{DiscardUnknown: false}).Unmarshal(wire.Usage, usage); err != nil {
			return fmt.Errorf("unmarshal async observation usage: %w", err)
		}
		out.Usage = usage
	}
	*o = out
	return nil
}

// EqualAsyncTaskReceipt reports whether two AsyncTaskReceipts carry the exact
// same immutable task identity and protocol fields.
func EqualAsyncTaskReceipt(a, b *AsyncTaskReceipt) bool {
	if a == nil || b == nil {
		return a == b
	}
	return a.Version == b.Version &&
		a.DialectID == b.DialectID &&
		a.Capability == b.Capability &&
		a.TaskID == b.TaskID &&
		a.QueryPathTemplate == b.QueryPathTemplate &&
		a.EndpointOrigin == b.EndpointOrigin &&
		a.BindingOwner == b.BindingOwner &&
		a.ExpectedMIME == b.ExpectedMIME &&
		a.MaxArtifactBytes == b.MaxArtifactBytes &&
		a.ExpiresAt.Equal(b.ExpiresAt) &&
		maps.Equal(a.Extra, b.Extra)
}

// ErrAsyncTaskYielded signals that an async dialect submit durably handed its
// AsyncTaskReceipt to the ScenarioJob owner and should not be polled inline.
var ErrAsyncTaskYielded = errors.New("async task receipt durably handed to Job owner")

type asyncTaskPublisherKey struct{}

// WithAsyncTaskPublisher attaches a durable AsyncTaskReceipt sink to ctx.
func WithAsyncTaskPublisher(ctx context.Context, publish func(*AsyncTaskReceipt) error) context.Context {
	return context.WithValue(ctx, asyncTaskPublisherKey{}, publish)
}

// HasAsyncTaskPublisher reports whether ctx carries a durable AsyncTaskReceipt publisher.
func HasAsyncTaskPublisher(ctx context.Context) bool {
	if ctx == nil {
		return false
	}
	publish, ok := ctx.Value(asyncTaskPublisherKey{}).(func(*AsyncTaskReceipt) error)
	return ok && publish != nil
}

// PublishAsyncTaskReceipt validates receipt structure and hands it to the
// durable Job publisher on ctx, returning ErrAsyncTaskYielded on success.
func PublishAsyncTaskReceipt(ctx context.Context, receipt *AsyncTaskReceipt) (bool, error) {
	if ctx == nil {
		return false, fmt.Errorf("async execution has no durable Job receipt owner")
	}
	publish, ok := ctx.Value(asyncTaskPublisherKey{}).(func(*AsyncTaskReceipt) error)
	if !ok || publish == nil {
		return false, fmt.Errorf("async execution has no durable Job receipt owner")
	}
	if err := ValidateAsyncTaskReceiptShape(receipt); err != nil {
		return true, err
	}
	if err := publish(receipt.Clone()); err != nil {
		return true, err
	}
	return true, ErrAsyncTaskYielded
}

// ValidateAsyncTaskReceiptShape validates target-independent structural and
// security invariants of receipt (used for persistence/load validation before
// target credentials are opened). Live execution still enforces ValidateReceiptBase
// against the authorized DialectTarget.
func ValidateAsyncTaskReceiptShape(receipt *AsyncTaskReceipt) error {
	if receipt == nil {
		return receiptError("", aidiagnostic.CustodyOrInput, "async task receipt is required", ErrInvalidReceipt)
	}
	dialect := receipt.DialectID
	if receipt.Version != AsyncTaskReceiptVersion {
		return receiptError(dialect, aidiagnostic.CustodyOrInput, "async task receipt version is unsupported", fmt.Errorf("%w: got %d, want %d", ErrReceiptVersionInvalid, receipt.Version, AsyncTaskReceiptVersion))
	}
	if err := ValidateDialectID(receipt.DialectID); err != nil {
		return receiptError(dialect, aidiagnostic.ConfigOrRouting, "async task receipt dialect id is invalid", fmt.Errorf("%w: %w", ErrReceiptDialectMismatch, err))
	}
	if !aicapabilities.IsCanonicalCatalogCapability(receipt.Capability) {
		return receiptError(dialect, aidiagnostic.ConfigOrRouting, "async task receipt capability is not canonical", fmt.Errorf("%w: %q", ErrInvalidDialectCapability, receipt.Capability))
	}
	if err := ValidateAsyncTaskID(receipt.TaskID); err != nil {
		return receiptError(dialect, aidiagnostic.CustodyOrInput, "async task receipt task_id is invalid", err)
	}
	if err := ValidateQueryPathTemplate(receipt.QueryPathTemplate); err != nil {
		return receiptError(dialect, aidiagnostic.CustodyOrInput, "async task receipt query_path_template is invalid", err)
	}
	if _, err := parseStrictOriginOnly(receipt.EndpointOrigin, true); err != nil {
		return receiptError(dialect, aidiagnostic.CustodyOrInput, "async task receipt endpoint_origin is invalid", fmt.Errorf("%w: %w", ErrReceiptEndpointMismatch, err))
	}
	owner := strings.TrimSpace(receipt.BindingOwner)
	if owner == "" || owner != receipt.BindingOwner || len(owner) > maxBindingOwnerLen || strings.ContainsFunc(owner, unicode.IsControl) {
		return receiptError(dialect, aidiagnostic.CustodyOrInput, "async task receipt binding_owner is missing or invalid", ErrReceiptOwnerMissing)
	}
	if receipt.ExpectedMIME != "" {
		if err := validateReceiptMIME(receipt.ExpectedMIME); err != nil {
			return receiptError(dialect, aidiagnostic.CustodyOrInput, "async task receipt expected_mime is invalid", err)
		}
	}
	if receipt.MaxArtifactBytes < 0 || receipt.MaxArtifactBytes > maxStreamedMediaArtifactBytes {
		return receiptError(dialect, aidiagnostic.CustodyOrInput, "async task receipt max_artifact_bytes is out of bounds", fmt.Errorf("%w: max_artifact_bytes=%d", ErrInvalidReceipt, receipt.MaxArtifactBytes))
	}
	for k, v := range receipt.Extra {
		if strings.TrimSpace(k) == "" || strings.TrimSpace(k) != k || strings.ContainsFunc(k, unicode.IsControl) {
			return receiptError(dialect, aidiagnostic.CustodyOrInput, "async task receipt extra key is invalid", fmt.Errorf("%w: invalid receipt extra key %q", ErrInvalidReceipt, k))
		}
		if strings.ContainsFunc(v, unicode.IsControl) {
			return receiptError(dialect, aidiagnostic.CustodyOrInput, "async task receipt extra value is invalid", fmt.Errorf("%w: invalid control character in receipt extra[%q]", ErrInvalidReceipt, k))
		}
	}
	if connID := strings.TrimSpace(receipt.Extra[ReceiptExtraConnectorID]); connID != "" && connID != owner {
		return receiptError(dialect, aidiagnostic.CustodyOrInput, "async task receipt connector_id disagrees with binding_owner", ErrReceiptOwnerMissing)
	}
	encoded, err := json.Marshal(receipt)
	if err != nil || len(encoded) > MaxAsyncTaskReceiptBytes {
		return receiptError(dialect, aidiagnostic.CustodyOrInput, "async task receipt exceeds control envelope size", ErrInvalidReceipt)
	}
	return nil
}

// wrapDialectSubmitResponseUnavailable marks transport and post-send wire decode
// failures during async task creation so ScenarioJob execution retains UNKNOWN
// submission state instead of fabricating terminal non-dispatch failure.
func wrapDialectSubmitResponseUnavailable(err error) error {
	if err == nil || IsNativeCreateResponseUnavailable(err) {
		return err
	}
	diagErr, ok := aidiagnostic.FromError(err)
	if !ok {
		return err
	}
	switch diagErr.Diagnostic.Layer {
	case aidiagnostic.WireDecode:
		return &nativeCreateResponseUnavailable{cause: err}
	case aidiagnostic.Transport:
		if diagErr.ReasonCode == runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN ||
			errors.Is(err, context.Canceled) {
			return err
		}
		return &nativeCreateResponseUnavailable{cause: err}
	default:
		return err
	}
}

// Clone returns a deep copy of o.
func (o *AsyncTaskObservation) Clone() *AsyncTaskObservation {
	if o == nil {
		return nil
	}
	out := &AsyncTaskObservation{
		State:          o.State,
		ProviderStatus: o.ProviderStatus,
		NextPollAfter:  o.NextPollAfter,
	}
	if len(o.Artifacts) > 0 {
		out.Artifacts = make([]*runtimev1.ScenarioArtifact, len(o.Artifacts))
		for i, art := range o.Artifacts {
			if art != nil {
				out.Artifacts[i], _ = proto.Clone(art).(*runtimev1.ScenarioArtifact)
			}
		}
	}
	if len(o.ArtifactURIs) > 0 {
		out.ArtifactURIs = maps.Clone(o.ArtifactURIs)
	}
	if o.Usage != nil {
		out.Usage, _ = proto.Clone(o.Usage).(*runtimev1.UsageStats)
	}
	if o.Diagnostic != nil {
		clonedDiag := o.Diagnostic.Clone()
		out.Diagnostic = &clonedDiag
	}
	if len(o.Extra) > 0 {
		out.Extra = maps.Clone(o.Extra)
	}
	return out
}

// Close releases the underlying stream on MediaArtifactBody (declared in
// cloud_media_execution.go within package nimillm) when present.
func (b *MediaArtifactBody) Close() error {
	if b == nil || b.Stream == nil {
		return nil
	}
	err := b.Stream.Close()
	b.Stream = nil
	return err
}

// CloseMediaArtifactBodies closes every open stream in bodies, returning the
// first close error encountered.
func CloseMediaArtifactBodies(bodies map[string]*MediaArtifactBody) error {
	var firstErr error
	for _, body := range bodies {
		if err := body.Close(); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	return firstErr
}

// ValidateReceiptBase validates the universal protocol- and security-level
// invariants of an AsyncTaskReceipt against target at time.Now().
//
// Invariants (v2.1 §5.4 #4, D-02, D-10):
//   - Validates receipt version, D-02 dialect ID, canonical capability token,
//     TaskID syntax, fixed QueryPathTemplate syntax (blocking "..", scheme/host
//     injection, percent-smuggling, and missing/foreign placeholders),
//     canonical EndpointOrigin equality against target.Endpoint, dynamic Gemini
//     file-prefix derivation from authorized target.Endpoint, BindingOwner
//     presence, MIME/size bounds, and expiry.
//   - NEVER inspects or allowlists target.ModelID so arbitrary Day-0 models
//     work immediately on any registered async dialect.
func ValidateReceiptBase(target DialectTarget, receipt *AsyncTaskReceipt) error {
	return ValidateReceiptBaseAt(target, receipt, time.Now().UTC())
}

// ValidateReceiptBaseAt validates receipt against target using an explicit
// reference timestamp now (for deterministic expiry verification).
func ValidateReceiptBaseAt(target DialectTarget, receipt *AsyncTaskReceipt, now time.Time) error {
	if receipt == nil {
		return receiptError("", aidiagnostic.CustodyOrInput, "async task receipt is required", ErrInvalidReceipt)
	}
	dialect := receipt.DialectID
	if receipt.Version != AsyncTaskReceiptVersion {
		return receiptError(dialect, aidiagnostic.CustodyOrInput, "async task receipt version is unsupported", fmt.Errorf("%w: got %d, want %d", ErrReceiptVersionInvalid, receipt.Version, AsyncTaskReceiptVersion))
	}
	if err := ValidateDialectID(receipt.DialectID); err != nil {
		return receiptError(dialect, aidiagnostic.ConfigOrRouting, "async task receipt dialect id is invalid", fmt.Errorf("%w: %w", ErrReceiptDialectMismatch, err))
	}
	if !aicapabilities.IsCanonicalCatalogCapability(receipt.Capability) {
		return receiptError(dialect, aidiagnostic.ConfigOrRouting, "async task receipt capability is not canonical", fmt.Errorf("%w: %q", ErrInvalidDialectCapability, receipt.Capability))
	}
	if err := ValidateAsyncTaskID(receipt.TaskID); err != nil {
		return receiptError(dialect, aidiagnostic.CustodyOrInput, "async task receipt task_id is invalid", err)
	}
	if err := ValidateQueryPathTemplate(receipt.QueryPathTemplate); err != nil {
		return receiptError(dialect, aidiagnostic.CustodyOrInput, "async task receipt query_path_template is invalid", err)
	}

	targetOrigin, err := CanonicalEndpointOrigin(target.Endpoint, target.AllowLoopback)
	if err != nil {
		return receiptError(dialect, aidiagnostic.ConfigOrRouting, "target endpoint origin is invalid", fmt.Errorf("%w: %w", ErrReceiptEndpointMismatch, err))
	}
	receiptOrigin, err := parseStrictOriginOnly(receipt.EndpointOrigin, target.AllowLoopback)
	if err != nil {
		return receiptError(dialect, aidiagnostic.CustodyOrInput, "async task receipt endpoint_origin is invalid", fmt.Errorf("%w: %w", ErrReceiptEndpointMismatch, err))
	}
	if receiptOrigin != targetOrigin {
		return receiptError(dialect, aidiagnostic.CustodyOrInput, "async task receipt endpoint origin does not match authorized target", fmt.Errorf("%w: receipt=%q target=%q", ErrReceiptEndpointMismatch, receiptOrigin, targetOrigin))
	}

	owner := strings.TrimSpace(receipt.BindingOwner)
	if owner == "" || owner != receipt.BindingOwner || len(owner) > maxBindingOwnerLen || strings.ContainsFunc(owner, unicode.IsControl) {
		return receiptError(dialect, aidiagnostic.CustodyOrInput, "async task receipt binding_owner is missing or invalid", ErrReceiptOwnerMissing)
	}
	if targetConn := strings.TrimSpace(target.ConnectorID); targetConn != "" && owner != targetConn {
		return receiptError(dialect, aidiagnostic.CustodyOrInput, "async task receipt binding_owner does not match target connector", fmt.Errorf("%w: receipt=%q target=%q", ErrReceiptOwnerMissing, owner, targetConn))
	}

	if receipt.ExpectedMIME != "" {
		if err := validateReceiptMIME(receipt.ExpectedMIME); err != nil {
			return receiptError(dialect, aidiagnostic.CustodyOrInput, "async task receipt expected_mime is invalid", err)
		}
	}
	if receipt.MaxArtifactBytes < 0 || receipt.MaxArtifactBytes > maxStreamedMediaArtifactBytes {
		return receiptError(dialect, aidiagnostic.CustodyOrInput, "async task receipt max_artifact_bytes is out of bounds", fmt.Errorf("%w: max_artifact_bytes=%d", ErrInvalidReceipt, receipt.MaxArtifactBytes))
	}
	if !receipt.ExpiresAt.IsZero() && !now.Before(receipt.ExpiresAt) {
		return receiptError(dialect, aidiagnostic.CustodyOrInput, "async task receipt has expired", fmt.Errorf("%w: expired at %s", ErrReceiptExpired, receipt.ExpiresAt.UTC().Format(time.RFC3339)))
	}

	if err := validateReceiptExtra(target, targetOrigin, receipt); err != nil {
		return receiptError(dialect, aidiagnostic.CustodyOrInput, "async task receipt metadata failed origin or integrity check", err)
	}

	encoded, err := json.Marshal(receipt)
	if err != nil || len(encoded) > MaxAsyncTaskReceiptBytes {
		return receiptError(dialect, aidiagnostic.CustodyOrInput, "async task receipt exceeds control envelope size", ErrInvalidReceipt)
	}
	return nil
}

// ValidateReceiptForDialect runs ValidateReceiptBase and also enforces that
// receipt matches dialect.ID() and dialect.Capability().
func ValidateReceiptForDialect(dialect BaseDialect, target DialectTarget, receipt *AsyncTaskReceipt) error {
	if dialect == nil {
		return receiptError("", aidiagnostic.ConfigOrRouting, "async task dialect is required", ErrNilDialect)
	}
	if err := ValidateReceiptBase(target, receipt); err != nil {
		return err
	}
	if receipt.DialectID != dialect.ID() || receipt.Capability != dialect.Capability() {
		return receiptError(receipt.DialectID, aidiagnostic.ConfigOrRouting, "async task receipt does not belong to target dialect", fmt.Errorf("%w: receipt=(%q, %q) dialect=(%q, %q)", ErrReceiptDialectMismatch, receipt.DialectID, receipt.Capability, dialect.ID(), dialect.Capability()))
	}
	return nil
}

// ValidateAsyncTaskID checks that taskID is a non-empty, injection-free remote
// task token safe for fixed path or query substitution.
func ValidateAsyncTaskID(taskID string) error {
	if taskID == "" || len(taskID) > maxAsyncTaskIDLen || strings.TrimSpace(taskID) != taskID {
		return fmt.Errorf("%w: task_id must be non-empty, trimmed, and <= %d bytes", ErrReceiptTaskIDInvalid, maxAsyncTaskIDLen)
	}
	if taskID == "." || strings.Contains(taskID, "..") {
		return fmt.Errorf("%w: task_id must not contain path traversal segments", ErrReceiptTaskIDInvalid)
	}
	for i := 0; i < len(taskID); i++ {
		ch := taskID[i]
		isAlphaNum := (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9')
		if !isAlphaNum && ch != '-' && ch != '_' && ch != '.' && ch != ':' {
			return fmt.Errorf("%w: task_id contains disallowed character %q", ErrReceiptTaskIDInvalid, ch)
		}
	}
	return nil
}

// ValidateQueryPathTemplate enforces that tmpl is a fixed, relative protocol
// path template containing {task_id} with no traversal, scheme/host injection,
// fragment, percent-encoding smuggling, or foreign placeholders.
func ValidateQueryPathTemplate(tmpl string) error {
	if tmpl == "" || len(tmpl) > maxQueryPathTemplateLen || strings.TrimSpace(tmpl) != tmpl {
		return fmt.Errorf("%w: query_path_template must be non-empty, trimmed, and <= %d bytes", ErrReceiptPathInvalid, maxQueryPathTemplateLen)
	}
	if strings.ContainsFunc(tmpl, func(r rune) bool { return unicode.IsControl(r) || unicode.IsSpace(r) }) {
		return fmt.Errorf("%w: query_path_template must not contain control or whitespace characters", ErrReceiptPathInvalid)
	}
	if !strings.HasPrefix(tmpl, "/") || strings.HasPrefix(tmpl, "//") {
		return fmt.Errorf("%w: query_path_template must be a relative single-slash path", ErrReceiptPathInvalid)
	}
	if strings.Contains(tmpl, "://") || strings.ContainsAny(tmpl, `\#@%`) {
		return fmt.Errorf("%w: query_path_template contains disallowed scheme, authority, fragment, backslash, or percent character", ErrReceiptPathInvalid)
	}
	if !strings.Contains(tmpl, asyncTaskPlaceholderToken) {
		return fmt.Errorf("%w: query_path_template must include %s placeholder", ErrReceiptPathInvalid, asyncTaskPlaceholderToken)
	}
	stripped := strings.ReplaceAll(tmpl, asyncTaskPlaceholderToken, "")
	if strings.ContainsAny(stripped, "{}") {
		return fmt.Errorf("%w: query_path_template contains unsupported placeholder", ErrReceiptPathInvalid)
	}

	pathPart, queryPart, hasQuery := strings.Cut(tmpl, "?")
	if strings.Contains(queryPart, "?") {
		return fmt.Errorf("%w: query_path_template contains multiple query delimiters", ErrReceiptPathInvalid)
	}

	if err := validateTemplatePathPart(pathPart); err != nil {
		return err
	}
	if hasQuery {
		if err := validateTemplateQueryPart(queryPart); err != nil {
			return err
		}
	}

	sample := strings.ReplaceAll(tmpl, asyncTaskPlaceholderToken, "task_placeholder")
	parsed, err := url.ParseRequestURI(sample)
	if err != nil || parsed.Scheme != "" || parsed.Host != "" || parsed.User != nil || parsed.Fragment != "" || !strings.HasPrefix(parsed.Path, "/") {
		return fmt.Errorf("%w: query_path_template did not parse as a relative request URI", ErrReceiptPathInvalid)
	}
	return nil
}

func validateTemplatePathPart(pathPart string) error {
	if pathPart == "" || !strings.HasPrefix(pathPart, "/") || strings.Contains(pathPart, "//") {
		return fmt.Errorf("%w: invalid path structure in query_path_template", ErrReceiptPathInvalid)
	}
	segments := strings.Split(pathPart[1:], "/")
	for _, seg := range segments {
		if seg == "" || seg == "." || seg == ".." || strings.Contains(seg, "..") {
			return fmt.Errorf("%w: path traversal or empty segment in query_path_template", ErrReceiptPathInvalid)
		}
		literal := strings.ReplaceAll(seg, asyncTaskPlaceholderToken, "")
		for i := 0; i < len(literal); i++ {
			ch := literal[i]
			isSafe := (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') ||
				ch == '-' || ch == '_' || ch == '.' || ch == ':' || ch == '~'
			if !isSafe {
				return fmt.Errorf("%w: disallowed path character %q in query_path_template", ErrReceiptPathInvalid, ch)
			}
		}
	}
	return nil
}

func validateTemplateQueryPart(queryPart string) error {
	if queryPart == "" || strings.Contains(queryPart, "..") {
		return fmt.Errorf("%w: invalid query string in query_path_template", ErrReceiptPathInvalid)
	}
	for _, pair := range strings.Split(queryPart, "&") {
		key, val, ok := strings.Cut(pair, "=")
		if !ok || key == "" || val == "" {
			return fmt.Errorf("%w: malformed query pair in query_path_template", ErrReceiptPathInvalid)
		}
		if strings.Contains(key, asyncTaskPlaceholderToken) {
			return fmt.Errorf("%w: query key must not contain %s", ErrReceiptPathInvalid, asyncTaskPlaceholderToken)
		}
		for i := 0; i < len(key); i++ {
			ch := key[i]
			isSafeKey := (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch == '_' || ch == '-' || ch == '.'
			if !isSafeKey {
				return fmt.Errorf("%w: disallowed query key character %q", ErrReceiptPathInvalid, ch)
			}
		}
		if strings.Contains(val, asyncTaskPlaceholderToken) {
			if val != asyncTaskPlaceholderToken {
				return fmt.Errorf("%w: query placeholder value must be exactly %s", ErrReceiptPathInvalid, asyncTaskPlaceholderToken)
			}
			continue
		}
		for i := 0; i < len(val); i++ {
			ch := val[i]
			isSafeVal := (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch == '_' || ch == '-' || ch == '.' || ch == ':'
			if !isSafeVal {
				return fmt.Errorf("%w: disallowed query value character %q", ErrReceiptPathInvalid, ch)
			}
		}
	}
	return nil
}

// CanonicalEndpointOrigin extracts and normalizes the scheme+host+port origin
// of rawEndpoint. Only https is permitted unless allowLoopback is true and the
// host is loopback (localhost or a loopback IP).
func CanonicalEndpointOrigin(rawEndpoint string, allowLoopback bool) (string, error) {
	trimmed := strings.TrimSpace(rawEndpoint)
	if trimmed == "" || trimmed != rawEndpoint || strings.ContainsFunc(trimmed, func(r rune) bool { return unicode.IsControl(r) || unicode.IsSpace(r) }) {
		return "", fmt.Errorf("endpoint URL is empty or contains invalid whitespace/control characters")
	}
	parsed, err := url.Parse(trimmed)
	if err != nil {
		return "", fmt.Errorf("parse endpoint URL: %w", err)
	}
	if parsed.User != nil {
		return "", fmt.Errorf("endpoint URL must not contain userinfo")
	}
	if parsed.Fragment != "" || parsed.RawFragment != "" {
		return "", fmt.Errorf("endpoint URL must not contain fragment")
	}
	scheme := strings.ToLower(parsed.Scheme)
	host := strings.ToLower(parsed.Hostname())
	if host == "" {
		return "", fmt.Errorf("endpoint URL host is required")
	}
	if strings.Contains(host, "%") {
		return "", fmt.Errorf("endpoint URL host must not contain IPv6 zone")
	}
	switch scheme {
	case "https":
	case "http":
		if !allowLoopback || !isLoopbackHostName(host) {
			return "", fmt.Errorf("http endpoint %q requires allow_loopback on a loopback host", host)
		}
	default:
		return "", fmt.Errorf("unsupported endpoint scheme %q", parsed.Scheme)
	}

	port := parsed.Port()
	if port != "" {
		p, err := strconv.Atoi(port)
		if err != nil || p < 1 || p > 65535 {
			return "", fmt.Errorf("invalid endpoint port %q", port)
		}
		if (scheme == "https" && p == 443) || (scheme == "http" && p == 80) {
			port = ""
		}
	}

	if port != "" {
		return scheme + "://" + net.JoinHostPort(host, port), nil
	}
	if strings.Contains(host, ":") {
		return scheme + "://[" + host + "]", nil
	}
	return scheme + "://" + host, nil
}

func parseStrictOriginOnly(rawOrigin string, allowLoopback bool) (string, error) {
	origin, err := CanonicalEndpointOrigin(rawOrigin, allowLoopback)
	if err != nil {
		return "", err
	}
	parsed, err := url.Parse(rawOrigin)
	if err != nil {
		return "", err
	}
	if parsed.Path != "" || parsed.RawPath != "" || parsed.RawQuery != "" || strings.Contains(rawOrigin, "?") {
		return "", fmt.Errorf("endpoint_origin must not include path or query")
	}
	return origin, nil
}

func isLoopbackHostName(host string) bool {
	if strings.EqualFold(host, "localhost") {
		return true
	}
	addr, err := netip.ParseAddr(host)
	if err != nil || addr.Zone() != "" {
		return false
	}
	return addr.Unmap().IsLoopback()
}

// DeriveGeminiFilePrefix dynamically derives the authorized Gemini Files API
// download prefix ("<origin><basePath>/files/") from target.Endpoint instead
// of hardcoding generativelanguage.googleapis.com (v2.1 §5.4 #4).
//
// Examples:
//   - "https://generativelanguage.googleapis.com/v1beta/openai" -> "https://generativelanguage.googleapis.com/v1beta/files/"
//   - "https://generativelanguage.googleapis.com"               -> "https://generativelanguage.googleapis.com/v1beta/files/"
//   - "https://gemini-gw.corp.example:8443/proxy/v1beta/openai" -> "https://gemini-gw.corp.example:8443/proxy/v1beta/files/"
func DeriveGeminiFilePrefix(target DialectTarget) (string, error) {
	origin, err := CanonicalEndpointOrigin(target.Endpoint, target.AllowLoopback)
	if err != nil {
		return "", fmt.Errorf("%w: derive gemini file prefix: %w", ErrReceiptEndpointMismatch, err)
	}
	parsed, err := url.Parse(target.Endpoint)
	if err != nil {
		return "", fmt.Errorf("%w: parse gemini endpoint: %w", ErrReceiptEndpointMismatch, err)
	}
	if parsed.RawQuery != "" || strings.Contains(target.Endpoint, "?") {
		return "", fmt.Errorf("%w: gemini endpoint must not contain query parameters", ErrReceiptEndpointMismatch)
	}
	if parsed.RawPath != "" && parsed.EscapedPath() != parsed.Path {
		return "", fmt.Errorf("%w: gemini endpoint contains non-canonical escaped path", ErrReceiptEndpointMismatch)
	}
	rawPath := parsed.Path
	if strings.ContainsAny(rawPath, `\%`) || strings.Contains(rawPath, "//") {
		return "", fmt.Errorf("%w: gemini endpoint path contains disallowed characters", ErrReceiptEndpointMismatch)
	}
	trimmedPath := strings.TrimRight(rawPath, "/")
	if trimmedPath != "" {
		for _, seg := range strings.Split(strings.TrimPrefix(trimmedPath, "/"), "/") {
			if seg == "" || seg == "." || seg == ".." || strings.Contains(seg, "..") {
				return "", fmt.Errorf("%w: gemini endpoint path contains traversal segment", ErrReceiptEndpointMismatch)
			}
		}
	}
	if strings.HasSuffix(strings.ToLower(trimmedPath), "/openai") {
		trimmedPath = trimmedPath[:len(trimmedPath)-len("/openai")]
	}
	if trimmedPath == "" {
		trimmedPath = "/v1beta"
	}
	return origin + trimmedPath + "/files/", nil
}

// ValidateGeminiArtifactDownloadURL validates rawURL against the dynamically
// derived Gemini Files API prefix for target.Endpoint and returns the verified
// Gemini file ID. Hardcoded external URLs (including generativelanguage.googleapis.com
// when target.Endpoint is a different authorized gateway) are rejected.
func ValidateGeminiArtifactDownloadURL(target DialectTarget, rawURL string) (string, error) {
	prefix, err := DeriveGeminiFilePrefix(target)
	if err != nil {
		return "", err
	}
	if rawURL == "" || strings.TrimSpace(rawURL) != rawURL || strings.ContainsFunc(rawURL, func(r rune) bool { return unicode.IsControl(r) || unicode.IsSpace(r) }) {
		return "", fmt.Errorf("%w: gemini artifact download url is empty or malformed", ErrReceiptExternalURL)
	}
	urlOrigin, err := CanonicalEndpointOrigin(rawURL, target.AllowLoopback)
	if err != nil {
		return "", fmt.Errorf("%w: %w", ErrReceiptExternalURL, err)
	}
	parsed, err := url.Parse(rawURL)
	if err != nil {
		return "", fmt.Errorf("%w: parse gemini download url: %w", ErrReceiptExternalURL, err)
	}
	if parsed.RawQuery != geminiDownloadExpectedQuery || parsed.RawPath != "" || parsed.EscapedPath() != parsed.Path {
		return "", fmt.Errorf("%w: gemini download url must carry canonical path and ?alt=media", ErrReceiptExternalURL)
	}
	canonicalURLPath := urlOrigin + parsed.Path
	if !strings.HasPrefix(canonicalURLPath, prefix) || !strings.HasSuffix(canonicalURLPath, geminiDownloadPathSuffix) {
		return "", fmt.Errorf("%w: gemini download url does not match derived endpoint prefix %q", ErrReceiptExternalURL, prefix)
	}
	fileID := strings.TrimSuffix(strings.TrimPrefix(canonicalURLPath, prefix), geminiDownloadPathSuffix)
	if !isValidGeminiFileID(fileID) {
		return "", fmt.Errorf("%w: invalid gemini file id %q", ErrReceiptExternalURL, fileID)
	}
	return fileID, nil
}

func isValidGeminiFileID(id string) bool {
	if len(id) == 0 || len(id) > maxGeminiFileIDLen {
		return false
	}
	for i := 0; i < len(id); i++ {
		ch := id[i]
		isValid := (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch == '-' || ch == '_'
		if !isValid {
			return false
		}
	}
	return true
}

func validateReceiptExtra(target DialectTarget, targetOrigin string, receipt *AsyncTaskReceipt) error {
	for k, v := range receipt.Extra {
		if strings.TrimSpace(k) == "" || strings.TrimSpace(k) != k || strings.ContainsFunc(k, unicode.IsControl) {
			return fmt.Errorf("%w: invalid receipt extra key %q", ErrInvalidReceipt, k)
		}
		if strings.ContainsFunc(v, unicode.IsControl) {
			return fmt.Errorf("%w: invalid control character in receipt extra[%q]", ErrInvalidReceipt, k)
		}
	}

	if connID := strings.TrimSpace(receipt.Extra[ReceiptExtraConnectorID]); connID != "" && strings.TrimSpace(target.ConnectorID) != "" && connID != strings.TrimSpace(target.ConnectorID) {
		return fmt.Errorf("%w: receipt connector_id %q does not match target connector %q", ErrReceiptOwnerMissing, connID, target.ConnectorID)
	}

	isGeminiOmni := receipt.DialectID == DialectGeminiOmniVideo
	if isGeminiOmni {
		if !isValidGeminiFileID(receipt.TaskID) {
			return fmt.Errorf("%w: gemini.omni_video task_id must be a valid Gemini file id", ErrReceiptTaskIDInvalid)
		}
		expectedPrefix, err := DeriveGeminiFilePrefix(target)
		if err != nil {
			return err
		}
		for _, key := range []string{ReceiptExtraFilePrefix, ReceiptExtraGeminiFilePrefix} {
			if rawPrefix := receipt.Extra[key]; rawPrefix != "" && rawPrefix != expectedPrefix {
				return fmt.Errorf("%w: %s %q does not match derived Gemini prefix %q", ErrReceiptExternalURL, key, rawPrefix, expectedPrefix)
			}
		}
		for _, key := range []string{ReceiptExtraFileURL, ReceiptExtraGeminiFileURL, ReceiptExtraArtifactURL} {
			if rawURL := receipt.Extra[key]; rawURL != "" {
				fileID, err := ValidateGeminiArtifactDownloadURL(target, rawURL)
				if err != nil {
					return err
				}
				if fileID != receipt.TaskID {
					return fmt.Errorf("%w: %s file id %q does not match receipt task_id %q", ErrReceiptExternalURL, key, fileID, receipt.TaskID)
				}
			}
		}
	} else {
		if rawPrefix := receipt.Extra[ReceiptExtraGeminiFilePrefix]; rawPrefix != "" {
			expectedPrefix, err := DeriveGeminiFilePrefix(target)
			if err != nil {
				return err
			}
			if rawPrefix != expectedPrefix {
				return fmt.Errorf("%w: %s %q does not match derived prefix %q", ErrReceiptExternalURL, ReceiptExtraGeminiFilePrefix, rawPrefix, expectedPrefix)
			}
		}
		if rawURL := receipt.Extra[ReceiptExtraGeminiFileURL]; rawURL != "" {
			if _, err := ValidateGeminiArtifactDownloadURL(target, rawURL); err != nil {
				return err
			}
		}
		if rawPrefix := receipt.Extra[ReceiptExtraFilePrefix]; rawPrefix != "" {
			if err := validateSameOriginURL(targetOrigin, target.AllowLoopback, rawPrefix); err != nil {
				return fmt.Errorf("%w: %s: %w", ErrReceiptExternalURL, ReceiptExtraFilePrefix, err)
			}
		}
		for _, key := range []string{ReceiptExtraFileURL, ReceiptExtraArtifactURL} {
			if rawURL := receipt.Extra[key]; rawURL != "" {
				if err := validateSameOriginURL(targetOrigin, target.AllowLoopback, rawURL); err != nil {
					return fmt.Errorf("%w: %s: %w", ErrReceiptExternalURL, key, err)
				}
			}
		}
	}

	if pollingURL := receipt.Extra[ReceiptExtraPollingURL]; pollingURL != "" {
		if err := validateSameOriginURL(targetOrigin, target.AllowLoopback, pollingURL); err != nil {
			return fmt.Errorf("%w: %s: %w", ErrReceiptExternalURL, ReceiptExtraPollingURL, err)
		}
	}
	return nil
}

func validateSameOriginURL(targetOrigin string, allowLoopback bool, rawURL string) error {
	if rawURL == "" || strings.TrimSpace(rawURL) != rawURL || strings.ContainsFunc(rawURL, func(r rune) bool { return unicode.IsControl(r) || unicode.IsSpace(r) }) {
		return fmt.Errorf("url is empty or malformed")
	}
	urlOrigin, err := CanonicalEndpointOrigin(rawURL, allowLoopback)
	if err != nil {
		return err
	}
	if urlOrigin != targetOrigin {
		return fmt.Errorf("origin %q does not match authorized target origin %q", urlOrigin, targetOrigin)
	}
	parsed, err := url.Parse(rawURL)
	if err != nil {
		return err
	}
	if strings.ContainsAny(parsed.Path, `\`) || strings.Contains(parsed.Path, "..") || strings.Contains(parsed.RawPath, "..") {
		return fmt.Errorf("url path contains traversal or backslash")
	}
	return nil
}

func validateReceiptMIME(raw string) error {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || trimmed != raw || strings.ContainsFunc(trimmed, func(r rune) bool { return unicode.IsControl(r) || unicode.IsSpace(r) }) {
		return fmt.Errorf("%w: invalid expected_mime %q", ErrInvalidReceipt, raw)
	}
	major, minor, ok := strings.Cut(trimmed, "/")
	if !ok || major == "" || minor == "" || strings.Contains(minor, "/") {
		return fmt.Errorf("%w: invalid expected_mime %q", ErrInvalidReceipt, raw)
	}
	return nil
}

// AsyncTaskEngine coordinates receipt verification, single-step remote task
// observation, and artifact body opening across registered AsyncTaskDialect
// implementations. It never inspects or allowlists target.ModelID and never
// performs credentialed I/O before receipt validation passes.
type AsyncTaskEngine struct {
	registry *DialectRegistry
	now      func() time.Time
}

// NewAsyncTaskEngine creates an AsyncTaskEngine backed by registry.
func NewAsyncTaskEngine(registry *DialectRegistry) *AsyncTaskEngine {
	return NewAsyncTaskEngineWithClock(registry, nil)
}

// NewAsyncTaskEngineWithClock creates an AsyncTaskEngine with an injectable
// UTC clock for deterministic receipt expiry verification in tests.
func NewAsyncTaskEngineWithClock(registry *DialectRegistry, now func() time.Time) *AsyncTaskEngine {
	clock := now
	if clock == nil {
		clock = func() time.Time { return time.Now().UTC() }
	}
	return &AsyncTaskEngine{
		registry: registry,
		now:      clock,
	}
}

// ResolveDialect looks up the registered AsyncTaskDialect named by receipt.
func (e *AsyncTaskEngine) ResolveDialect(receipt *AsyncTaskReceipt) (AsyncTaskDialect, error) {
	if e == nil || e.registry == nil {
		return nil, receiptError("", aidiagnostic.ConfigOrRouting, "async task engine is unavailable", ErrAsyncEngineUnavailable)
	}
	if receipt == nil {
		return nil, receiptError("", aidiagnostic.CustodyOrInput, "async task receipt is required", ErrInvalidReceipt)
	}
	return e.registry.ResolveAsyncTask(receipt.DialectID, receipt.Capability)
}

// ValidateReceipt enforces ValidateReceiptBaseAt and then delegates
// dialect-specific checks to the registered AsyncTaskDialect.
func (e *AsyncTaskEngine) ValidateReceipt(target DialectTarget, receipt *AsyncTaskReceipt) error {
	if e == nil || e.registry == nil {
		return receiptError("", aidiagnostic.ConfigOrRouting, "async task engine is unavailable", ErrAsyncEngineUnavailable)
	}
	if err := ValidateReceiptBaseAt(target, receipt, e.now()); err != nil {
		return err
	}
	dialect, err := e.registry.ResolveAsyncTask(receipt.DialectID, receipt.Capability)
	if err != nil {
		return err
	}
	if receipt.DialectID != dialect.ID() || receipt.Capability != dialect.Capability() {
		return receiptError(receipt.DialectID, aidiagnostic.ConfigOrRouting, "async task receipt does not match registered dialect", ErrReceiptDialectMismatch)
	}
	return dialect.ValidateReceipt(target, receipt)
}

// ObserveTask validates receipt strictly BEFORE delegating a single poll step
// to the registered AsyncTaskDialect.
func (e *AsyncTaskEngine) ObserveTask(ctx context.Context, target DialectTarget, receipt *AsyncTaskReceipt) (AsyncTaskState, *AsyncTaskObservation, error) {
	if ctx != nil {
		if err := ctx.Err(); err != nil {
			return "", nil, err
		}
	}
	if err := e.ValidateReceipt(target, receipt); err != nil {
		return "", nil, err
	}
	dialect, err := e.registry.ResolveAsyncTask(receipt.DialectID, receipt.Capability)
	if err != nil {
		return "", nil, err
	}
	state, obs, err := dialect.ObserveTask(ctx, target, receipt)
	if err != nil {
		return state, obs, err
	}
	if !state.IsValid() {
		return "", nil, aidiagnostic.Wrap(
			codes.Internal,
			runtimev1.ReasonCode_AI_OUTPUT_INVALID,
			aidiagnostic.ExecutionDiagnostic{
				Layer:     aidiagnostic.WireDecode,
				Dialect:   receipt.DialectID,
				Retryable: false,
			},
			fmt.Sprintf("async dialect %q returned invalid task state %q", receipt.DialectID, state),
			fmt.Errorf("%w: invalid task state %q", ErrAsyncObservationInvalid, state),
		)
	}
	if obs != nil {
		if obs.State == "" {
			obs.State = state
		} else if obs.State != state {
			return "", nil, aidiagnostic.Wrap(
				codes.Internal,
				runtimev1.ReasonCode_AI_OUTPUT_INVALID,
				aidiagnostic.ExecutionDiagnostic{
					Layer:     aidiagnostic.WireDecode,
					Dialect:   receipt.DialectID,
					Retryable: false,
				},
				fmt.Sprintf("async dialect %q observation state %q disagreed with returned state %q", receipt.DialectID, obs.State, state),
				ErrAsyncObservationInvalid,
			)
		}
	}
	return state, obs, nil
}

// OpenArtifacts validates receipt and observation state strictly BEFORE
// delegating artifact opening to the registered AsyncTaskDialect.
func (e *AsyncTaskEngine) OpenArtifacts(
	ctx context.Context,
	target DialectTarget,
	receipt *AsyncTaskReceipt,
	obs *AsyncTaskObservation,
) (map[string]*MediaArtifactBody, error) {
	if ctx != nil {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
	}
	if obs == nil || obs.State != AsyncTaskStateSucceeded {
		dialectID := ""
		if receipt != nil {
			dialectID = receipt.DialectID
		}
		return nil, receiptError(dialectID, aidiagnostic.CustodyOrInput, "async artifacts can only be opened for a succeeded observation", ErrAsyncObservationInvalid)
	}
	if err := e.ValidateReceipt(target, receipt); err != nil {
		return nil, err
	}
	dialect, err := e.registry.ResolveAsyncTask(receipt.DialectID, receipt.Capability)
	if err != nil {
		return nil, err
	}
	bodies, err := dialect.OpenArtifacts(ctx, target, receipt, obs)
	if err != nil {
		return nil, err
	}
	if receipt.MaxArtifactBytes > 0 {
		for artifactID, body := range bodies {
			if body != nil && int64(len(body.Bytes)) > receipt.MaxArtifactBytes {
				_ = CloseMediaArtifactBodies(bodies)
				return nil, aidiagnostic.Wrap(
					codes.ResourceExhausted,
					runtimev1.ReasonCode_ARTIFACT_TOO_LARGE,
					aidiagnostic.ExecutionDiagnostic{
						Layer:     aidiagnostic.CustodyOrInput,
						Dialect:   receipt.DialectID,
						Field:     artifactID,
						Retryable: false,
					},
					fmt.Sprintf("artifact %q exceeds receipt max_artifact_bytes (%d)", artifactID, receipt.MaxArtifactBytes),
					ErrInvalidReceipt,
				)
			}
		}
	}
	return bodies, nil
}

// CancelTask validates receipt strictly BEFORE invoking explicit provider-side
// cancellation/cleanup on the registered AsyncTaskCancelableDialect.
func (e *AsyncTaskEngine) CancelTask(
	ctx context.Context,
	target DialectTarget,
	receipt *AsyncTaskReceipt,
) (ProviderTaskCleanupOutcome, error) {
	if ctx != nil {
		if err := ctx.Err(); err != nil {
			return ProviderTaskCleanupFailed, err
		}
	}
	if err := e.ValidateReceipt(target, receipt); err != nil {
		return ProviderTaskCleanupFailed, err
	}
	dialect, err := e.registry.ResolveAsyncTask(receipt.DialectID, receipt.Capability)
	if err != nil {
		return ProviderTaskCleanupFailed, err
	}
	cancelable, ok := dialect.(AsyncTaskCancelableDialect)
	if !ok {
		return ProviderTaskCleanupUnsupported, nil
	}
	ctx = mediaAdapterEndpointPolicyContext(ctx, mediaAdapterConfigFromDialectTarget(target))
	return cancelable.CancelTask(ctx, target, receipt)
}

func receiptError(dialectID string, layer aidiagnostic.RejectionLayer, message string, cause error) *aidiagnostic.Error {
	reason := runtimev1.ReasonCode_AI_INPUT_INVALID
	code := codes.InvalidArgument
	switch {
	case errors.Is(cause, ErrReceiptExpired):
		reason = runtimev1.ReasonCode_AI_PROVIDER_TASK_EXPIRED
		code = codes.DeadlineExceeded
	case errors.Is(cause, ErrReceiptEndpointMismatch), errors.Is(cause, ErrReceiptExternalURL):
		reason = runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN
		code = codes.FailedPrecondition
	case errors.Is(cause, ErrReceiptDialectMismatch), errors.Is(cause, ErrAsyncEngineUnavailable):
		reason = runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED
		code = codes.FailedPrecondition
	}
	return aidiagnostic.Wrap(
		code,
		reason,
		aidiagnostic.ExecutionDiagnostic{
			Layer:     layer,
			Dialect:   dialectID,
			Retryable: false,
		},
		message,
		cause,
	)
}
