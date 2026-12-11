// Package mediacustody implements the L1 universal media custody pipeline for
// Nimi Runtime: single-point ownership authorization, streaming container
// sniffing, custody budget enforcement, pure-syntax https_url pass-through
// (D-05), async JobBodyStore staging, and sync/stream CapturedSet lifecycle.
//
// This package is intentionally cycle-free and never imports aicatalog or
// services/** so services/ai, nimillm, capabilitydriver, and externalexec can
// all import it directly.
package mediacustody

import (
	"context"
	"errors"
	"fmt"
	"io"
	"maps"
	"strings"
)

// DefaultMaxTotalBytes is the default total byte budget across all captured
// artifact inputs when CustodyBudget.MaxTotalBytes is <= 0 (256 MiB).
const DefaultMaxTotalBytes int64 = 256 << 20

// Sentinel errors returned by injected interfaces or lifecycle violations.
var (
	ErrArtifactNotFound = errors.New("mediacustody: artifact not found")
	ErrClosed           = errors.New("mediacustody: resolved media is closed")
)

// Role identifies the semantic role of a caller media input.
type Role string

const (
	RoleSource      Role = "source"
	RoleReference   Role = "reference"
	RoleMask        Role = "mask"
	RoleMarkup      Role = "markup"
	RoleControl     Role = "control"
	RoleIdentity    Role = "identity"
	RolePerformance Role = "performance"
	RoleFirstFrame  Role = "first_frame"
	RoleLastFrame   Role = "last_frame"
	RoleScore       Role = "score"
)

// AllRoles returns all 10 canonical Role values in deterministic order.
func AllRoles() []Role {
	return []Role{
		RoleSource,
		RoleReference,
		RoleMask,
		RoleMarkup,
		RoleControl,
		RoleIdentity,
		RolePerformance,
		RoleFirstFrame,
		RoleLastFrame,
		RoleScore,
	}
}

// IsValid reports whether r is one of the 10 canonical Role constants.
func (r Role) IsValid() bool {
	switch r {
	case RoleSource,
		RoleReference,
		RoleMask,
		RoleMarkup,
		RoleControl,
		RoleIdentity,
		RolePerformance,
		RoleFirstFrame,
		RoleLastFrame,
		RoleScore:
		return true
	default:
		return false
	}
}

// MediaKind identifies the coarse media kind of a captured input.
type MediaKind string

const (
	MediaKindImage    MediaKind = "image"
	MediaKindVideo    MediaKind = "video"
	MediaKindAudio    MediaKind = "audio"
	MediaKindDocument MediaKind = "document"
	MediaKindScore    MediaKind = "score"
)

// IsValid reports whether k is one of the 5 canonical MediaKind constants.
func (k MediaKind) IsValid() bool {
	switch k {
	case MediaKindImage,
		MediaKindVideo,
		MediaKindAudio,
		MediaKindDocument,
		MediaKindScore:
		return true
	default:
		return false
	}
}

// Canonical SourceKind values for CapturedInput.SourceKind.
const (
	SourceKindArtifact = "artifact"
	SourceKindHTTPSURL = "https_url"
)

// CustodyBudget is declared by the selected L2 Dialect or EnginePrimitive.
// services/ai must never hardcode provider byte ceilings or role limits.
type CustodyBudget struct {
	MaxBytesByRoleKind  map[Role]map[MediaKind]int64
	MaxTotalBytes       int64             // <= 0 uses DefaultMaxTotalBytes (256 MiB)
	MaxItemsPerRole     map[Role]int      // 0 or missing => unsupported role (DialectSurface); < 0 => unlimited
	MaxBytesPerRole     map[Role]int64    // optional per-role byte ceiling; <= 0 means bounded only by MaxTotalBytes
	AllowedMIMEsByRole  map[Role][]string // optional per-role MIME allowlist (supports exact MIME or "type/*")
	AllowRemoteHTTPS    map[Role]bool     // D-05: true only for pure pass-through Cloud dialects; false for Local/External/multipart
	RequireCanonicalWAV map[Role]bool     // when true, requires verified canonical float32 PCM WAV
}

// CanonicalAudio records verified canonical float32 PCM WAV timeline metadata.
type CanonicalAudio struct {
	SampleRateHz uint32 `json:"sample_rate_hz"`
	Channels     uint16 `json:"channels"`
	FrameCount   uint64 `json:"frame_count"`
	DataOffset   int64  `json:"data_offset"`
}

// CapturedInput is the zero-raw-bytes immutable record persisted in
// ResolvedAssembly (Cloud v3 / Local v5 / External v2).
type CapturedInput struct {
	Role           Role              `json:"role"`
	MediaKind      MediaKind         `json:"media_kind"`
	Ordinal        int               `json:"ordinal"`
	SourceKind     string            `json:"source_kind"`
	ArtifactID     string            `json:"artifact_id,omitempty"`
	CustodyBodyID  string            `json:"custody_body_id,omitempty"`
	RemoteURL      string            `json:"remote_url,omitempty"`
	MIMEType       string            `json:"mime_type"`
	SHA256         string            `json:"sha256,omitempty"`
	SizeBytes      int64             `json:"size_bytes,omitempty"`
	Width          int32             `json:"width,omitempty"`
	Height         int32             `json:"height,omitempty"`
	CanonicalAudio *CanonicalAudio   `json:"canonical_audio,omitempty"`
	Attributes     map[string]string `json:"attributes,omitempty"`
}

// Clone returns a deep copy of c without aliasing CanonicalAudio or Attributes.
func (c CapturedInput) Clone() CapturedInput {
	out := c
	if c.CanonicalAudio != nil {
		audioCopy := *c.CanonicalAudio
		out.CanonicalAudio = &audioCopy
	}
	if len(c.Attributes) > 0 {
		out.Attributes = maps.Clone(c.Attributes)
	} else {
		out.Attributes = nil
	}
	return out
}

// ResolvedMedia is passed explicitly into L2 dialects and engine primitives
// (replacing legacy context.WithValue media keys).
type ResolvedMedia interface {
	ByRole(role Role) []CapturedInput
	Open(ctx context.Context, input CapturedInput) (io.ReadCloser, error)
	Bytes(ctx context.Context, input CapturedInput) ([]byte, error)
	BorrowFile(ctx context.Context, input CapturedInput) (path string, release func(), err error)
	Close() error
}

// Owner describes the Runtime-owned uploader identity attached to a stored artifact.
type Owner struct {
	SubjectUserID        string
	RegisteredAppSubject string
	AppID                string
}

// Caller describes the invoking principal for single-point ownership authorization.
type Caller struct {
	SubjectUserID        string
	RegisteredAppSubject string
	AppID                string
	ProtectedLocalApp    bool
}

// ArtifactMeta describes stored metadata for an artifact before/during opening.
type ArtifactMeta struct {
	ArtifactID     string
	MIMEType       string
	SizeBytes      int64
	ContentSHA256  string
	Owner          *Owner
	CanonicalAudio *CanonicalAudio
}

// OpenedArtifact is one immutable open artifact stream returned by ArtifactOpener.
type OpenedArtifact struct {
	Meta             ArtifactMeta
	Body             io.ReadCloser
	BorrowedFilePath string
}

// StageBodyRequest describes one frozen input body streamed into BodyStager for
// durable async job execution.
type StageBodyRequest struct {
	JobID            string
	SourceArtifactID string
	Role             Role
	MediaKind        MediaKind
	Ordinal          int
	MIMEType         string
	SizeBytes        int64
	SHA256           string
	CanonicalAudio   *CanonicalAudio
	Body             io.Reader
}

// ArtifactOpener opens a caller-supplied Runtime artifact by ID.
// Implementations should invoke check(meta) prior to opening body bytes
// (matching runtimeartifact.Store.OpenChecked).
type ArtifactOpener interface {
	OpenArtifact(ctx context.Context, artifactID string, check func(ArtifactMeta) error) (*OpenedArtifact, error)
}

// BodyStager persists frozen artifact bytes into durable JobBodyStore storage
// for async jobs and deletes staged bodies on capture rollback.
type BodyStager interface {
	StageBody(ctx context.Context, req StageBodyRequest) (custodyBodyID string, err error)
	DeleteBody(ctx context.Context, jobID, custodyBodyID string) error
}

// JobBodyReader provides read-only access to durable staged job bodies for
// rehydrated ResolvedMedia instances.
type JobBodyReader interface {
	OpenJobBody(ctx context.Context, jobID, custodyBodyID string) (io.ReadCloser, error)
	BorrowJobBodyFile(ctx context.Context, jobID, custodyBodyID string) (path string, release func(), err error)
}

// AuthzChecker validates single-point artifact ownership authorization.
type AuthzChecker interface {
	CheckArtifactAccess(ctx context.Context, caller Caller, meta ArtifactMeta) error
}

// DefaultAuthzChecker enforces Nimi's standard artifact ownership rules:
//   - Protected Local App callers must match (SubjectUserID, RegisteredAppSubject)
//     (and AppID when non-empty on both).
//   - First-party callers must match (SubjectUserID, AppID), and cannot read
//     artifacts bound to a different RegisteredAppSubject.
//   - Ownerless artifacts (meta.Owner == nil) are always rejected.
type DefaultAuthzChecker struct{}

// CheckArtifactAccess validates ownership of meta against caller.
func (DefaultAuthzChecker) CheckArtifactAccess(_ context.Context, caller Caller, meta ArtifactMeta) error {
	if meta.Owner == nil {
		return fmt.Errorf("artifact has no owner")
	}
	callerUser := strings.TrimSpace(caller.SubjectUserID)
	ownerUser := strings.TrimSpace(meta.Owner.SubjectUserID)
	if callerUser == "" || ownerUser == "" || callerUser != ownerUser {
		return fmt.Errorf("artifact account mismatch")
	}
	if caller.ProtectedLocalApp {
		callerReg := strings.TrimSpace(caller.RegisteredAppSubject)
		ownerReg := strings.TrimSpace(meta.Owner.RegisteredAppSubject)
		if callerReg == "" || ownerReg == "" || callerReg != ownerReg {
			return fmt.Errorf("protected local app subject mismatch")
		}
		callerApp := strings.TrimSpace(caller.AppID)
		ownerApp := strings.TrimSpace(meta.Owner.AppID)
		if callerApp != "" && ownerApp != "" && callerApp != ownerApp {
			return fmt.Errorf("protected local app id mismatch")
		}
		return nil
	}
	callerApp := strings.TrimSpace(caller.AppID)
	ownerApp := strings.TrimSpace(meta.Owner.AppID)
	if callerApp == "" || ownerApp == "" || callerApp != ownerApp {
		return fmt.Errorf("first-party app mismatch")
	}
	ownerReg := strings.TrimSpace(meta.Owner.RegisteredAppSubject)
	callerReg := strings.TrimSpace(caller.RegisteredAppSubject)
	if ownerReg != "" && ownerReg != callerReg {
		return fmt.Errorf("protected artifact subject mismatch")
	}
	return nil
}

// CaptureInput represents one caller media input item prior to L1 capture.
// Exactly one of ArtifactID or RemoteURL must be set.
type CaptureInput struct {
	Role       Role
	MediaKind  MediaKind         // Required for RemoteURL; optional for ArtifactID (verified against sniffed MIME when set)
	ArtifactID string            // Managed Runtime artifact ID
	RemoteURL  string            // D-05 pure pass-through HTTPS URL
	Attributes map[string]string // Optional structured metadata copied onto CapturedInput
}

// CaptureRequest encapsulates all caller inputs and L2 budget rules for one
// Capture invocation.
type CaptureRequest struct {
	Caller  Caller
	Dialect string
	JobID   string // Required when CaptureDeps.Stager is non-nil (async jobs)
	Budget  CustodyBudget
	Inputs  []CaptureInput
}

// CaptureDeps holds narrow injected collaborators for Capture.
type CaptureDeps struct {
	Opener        ArtifactOpener
	Stager        BodyStager    // Optional: non-nil enables async durable staging
	JobBodyReader JobBodyReader // Optional: allows ResolvedMedia reads on async staged sets
	Authz         AuthzChecker  // Optional: nil defaults to DefaultAuthzChecker{}
	TempDir       string        // Optional: custom temp dir for explicit BorrowFile calls
}
