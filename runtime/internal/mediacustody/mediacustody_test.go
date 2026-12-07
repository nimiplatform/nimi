package mediacustody

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"sync"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

type fakeArtifact struct {
	meta ArtifactMeta
	data []byte
}

type fakeArtifactStore struct {
	mu      sync.Mutex
	records map[string]fakeArtifact
}

func newFakeArtifactStore() *fakeArtifactStore {
	return &fakeArtifactStore{records: make(map[string]fakeArtifact)}
}

func (s *fakeArtifactStore) put(id, mimeType string, owner *Owner, data []byte) {
	s.mu.Lock()
	defer s.mu.Unlock()
	sum := sha256.Sum256(data)
	var ownerCopy *Owner
	if owner != nil {
		o := *owner
		ownerCopy = &o
	}
	s.records[id] = fakeArtifact{
		meta: ArtifactMeta{
			ArtifactID:    id,
			MIMEType:      mimeType,
			SizeBytes:     int64(len(data)),
			ContentSHA256: "sha256:" + hex.EncodeToString(sum[:]),
			Owner:         ownerCopy,
		},
		data: bytes.Clone(data),
	}
}

func (s *fakeArtifactStore) delete(id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.records, id)
}

func (s *fakeArtifactStore) OpenArtifact(ctx context.Context, artifactID string, check func(ArtifactMeta) error) (*OpenedArtifact, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	s.mu.Lock()
	rec, ok := s.records[artifactID]
	s.mu.Unlock()
	if !ok {
		return nil, ErrArtifactNotFound
	}
	if check != nil {
		if err := check(rec.meta); err != nil {
			return nil, err
		}
	}
	return &OpenedArtifact{
		Meta: rec.meta,
		Body: io.NopCloser(bytes.NewReader(bytes.Clone(rec.data))),
	}, nil
}

type fakeJobBodyStore struct {
	mu      sync.Mutex
	seq     int
	bodies  map[string][]byte // key: jobID + "/" + bodyID
	deleted []string
	tempDir string
	failOn  int // optional: fail on Nth StageBody call (1-based)
}

func newFakeJobBodyStore(tempDir string) *fakeJobBodyStore {
	return &fakeJobBodyStore{
		bodies:  make(map[string][]byte),
		tempDir: tempDir,
	}
}

func (s *fakeJobBodyStore) StageBody(ctx context.Context, req StageBodyRequest) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	payload, err := io.ReadAll(req.Body)
	if err != nil {
		return "", err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.seq++
	if s.failOn > 0 && s.seq == s.failOn {
		return "", errors.New("injected stager failure")
	}
	bodyID := fmt.Sprintf("body-%s-%d", req.Role, s.seq)
	s.bodies[req.JobID+"/"+bodyID] = payload
	return bodyID, nil
}

func (s *fakeJobBodyStore) DeleteBody(_ context.Context, jobID, custodyBodyID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.bodies, jobID+"/"+custodyBodyID)
	s.deleted = append(s.deleted, custodyBodyID)
	return nil
}

func (s *fakeJobBodyStore) OpenJobBody(_ context.Context, jobID, custodyBodyID string) (io.ReadCloser, error) {
	s.mu.Lock()
	payload, ok := s.bodies[jobID+"/"+custodyBodyID]
	s.mu.Unlock()
	if !ok {
		return nil, ErrArtifactNotFound
	}
	return io.NopCloser(bytes.NewReader(bytes.Clone(payload))), nil
}

func (s *fakeJobBodyStore) BorrowJobBodyFile(_ context.Context, jobID, custodyBodyID string) (string, func(), error) {
	s.mu.Lock()
	payload, ok := s.bodies[jobID+"/"+custodyBodyID]
	s.mu.Unlock()
	if !ok {
		return "", nil, ErrArtifactNotFound
	}
	path := filepath.Join(s.tempDir, custodyBodyID+".bin")
	if err := os.WriteFile(path, payload, 0o600); err != nil {
		return "", nil, err
	}
	return path, func() { _ = os.Remove(path) }, nil
}

func TestCapturedInputHasNoLogicalSlotFieldAndExact10Roles(t *testing.T) {
	// Verify exact 10 canonical roles.
	roles := AllRoles()
	if len(roles) != 10 {
		t.Fatalf("AllRoles len = %d, want 10", len(roles))
	}
	expectedRoles := []Role{
		RoleSource, RoleReference, RoleMask, RoleMarkup, RoleControl,
		RoleIdentity, RolePerformance, RoleFirstFrame, RoleLastFrame, RoleScore,
	}
	for i, want := range expectedRoles {
		if roles[i] != want || !want.IsValid() {
			t.Fatalf("role[%d] = %q, want %q", i, roles[i], want)
		}
	}
	if Role("custom_slot").IsValid() {
		t.Fatal("unknown role must not be valid")
	}

	// Verify exact 14 fields on CapturedInput and ZERO LogicalSlot field.
	typ := reflect.TypeOf(CapturedInput{})
	if typ.NumField() != 14 {
		t.Fatalf("CapturedInput field count = %d, want 14", typ.NumField())
	}
	for i := 0; i < typ.NumField(); i++ {
		if typ.Field(i).Name == "LogicalSlot" {
			t.Fatal("CapturedInput must NOT contain LogicalSlot field")
		}
	}
}

func TestCaptureAll10RolesAndOrderedMultiReferenceOrdinals(t *testing.T) {
	store := newFakeArtifactStore()
	owner := &Owner{SubjectUserID: "user-1", AppID: "nimi.app"}
	caller := Caller{SubjectUserID: "user-1", AppID: "nimi.app"}

	png1 := makePNGBytes(t, 16, 12)
	png2 := makePNGBytes(t, 24, 18)
	jpg1 := makeJPEGBytes(t, 32, 20)
	mp4 := makeMP4Bytes()
	wav := makeCanonicalFloat32WAVBytes(16000, 1, 16)
	abc := makeABCScoreBytes()

	store.put("src-img", "image/png", owner, png1)
	store.put("ref-img-0", "image/png", owner, png1)
	store.put("ref-img-1", "image/jpeg", owner, jpg1)
	store.put("ref-vid-0", "video/mp4", owner, mp4)
	store.put("ref-img-2", "image/png", owner, png2)
	store.put("mask-img", "image/png", owner, png1)
	store.put("markup-img", "image/png", owner, png1)
	store.put("control-img", "image/png", owner, png1)
	store.put("id-wav", "audio/wav", owner, wav)
	store.put("perf-wav", "audio/wav", owner, wav)
	store.put("first-img", "image/png", owner, png1)
	store.put("last-img", "image/png", owner, png2)
	store.put("score-abc", "text/vnd.abc", owner, abc)

	budget := CustodyBudget{
		MaxItemsPerRole: map[Role]int{
			RoleSource:      1,
			RoleReference:   -1, // unlimited
			RoleMask:        1,
			RoleMarkup:      1,
			RoleControl:     1,
			RoleIdentity:    1,
			RolePerformance: 1,
			RoleFirstFrame:  1,
			RoleLastFrame:   1,
			RoleScore:       1,
		},
		RequireCanonicalWAV: map[Role]bool{
			RoleIdentity:    true,
			RolePerformance: true,
		},
	}

	set, err := Capture(context.Background(), CaptureDeps{Opener: store, TempDir: t.TempDir()}, CaptureRequest{
		Caller:  caller,
		Dialect: "comfyui.workflow",
		Budget:  budget,
		Inputs: []CaptureInput{
			{Role: RoleSource, ArtifactID: "src-img"},
			{Role: RoleReference, ArtifactID: "ref-img-0", Attributes: map[string]string{"tag": "portrait"}},
			{Role: RoleReference, ArtifactID: "ref-img-1", Attributes: map[string]string{"tag": "outfit"}},
			{Role: RoleReference, ArtifactID: "ref-vid-0"},
			{Role: RoleReference, ArtifactID: "ref-img-2", Attributes: map[string]string{"tag": "pose"}},
			{Role: RoleMask, ArtifactID: "mask-img"},
			{Role: RoleMarkup, ArtifactID: "markup-img"},
			{Role: RoleControl, ArtifactID: "control-img", Attributes: map[string]string{"control_type": "canny"}},
			{Role: RoleIdentity, ArtifactID: "id-wav"},
			{Role: RolePerformance, ArtifactID: "perf-wav"},
			{Role: RoleFirstFrame, ArtifactID: "first-img"},
			{Role: RoleLastFrame, ArtifactID: "last-img"},
			{Role: RoleScore, ArtifactID: "score-abc"},
		},
	})
	if err != nil {
		t.Fatalf("Capture failed: %v", err)
	}
	defer func() { _ = set.Close() }()

	if set.Len() != 13 {
		t.Fatalf("set.Len() = %d, want 13", set.Len())
	}

	refs := set.ByRole(RoleReference)
	if len(refs) != 4 {
		t.Fatalf("reference count = %d, want 4", len(refs))
	}
	// Deterministic (role, media_kind) ordinals:
	// image: 0, 1, 2 ; video: 0
	type wantRef struct {
		id      string
		kind    MediaKind
		ordinal int
		w, h    int32
	}
	wants := []wantRef{
		{"ref-img-0", MediaKindImage, 0, 16, 12},
		{"ref-img-1", MediaKindImage, 1, 32, 20},
		{"ref-vid-0", MediaKindVideo, 0, 0, 0},
		{"ref-img-2", MediaKindImage, 2, 24, 18},
	}
	for i, want := range wants {
		got := refs[i]
		if got.ArtifactID != want.id || got.MediaKind != want.kind || got.Ordinal != want.ordinal || got.Width != want.w || got.Height != want.h {
			t.Fatalf("ref[%d] = %+v, want %+v", i, got, want)
		}
		if len(got.SHA256) != 64 {
			t.Fatalf("ref[%d] invalid SHA256: %q", i, got.SHA256)
		}
	}

	// Verify canonical audio populated for Identity & Performance roles.
	idItems := set.ByRole(RoleIdentity)
	if len(idItems) != 1 || idItems[0].CanonicalAudio == nil || idItems[0].CanonicalAudio.FrameCount != 16 {
		t.Fatalf("unexpected identity audio capture: %+v", idItems)
	}
	scoreItems := set.ByRole(RoleScore)
	if len(scoreItems) != 1 || scoreItems[0].MediaKind != MediaKindScore || scoreItems[0].MIMEType != "text/vnd.abc" {
		t.Fatalf("unexpected score capture: %+v", scoreItems)
	}

	// Ensure JSON serialization has zero raw media bytes and zero LogicalSlot.
	rawJSON, err := json.Marshal(set.Inputs())
	if err != nil {
		t.Fatalf("json.Marshal inputs: %v", err)
	}
	if bytes.Contains(rawJSON, []byte("logical_slot")) || bytes.Contains(rawJSON, []byte("LogicalSlot")) {
		t.Fatalf("unexpected LogicalSlot in JSON: %s", string(rawJSON))
	}
}

func TestCaptureAuthZDenialsReturnArtifactForbidden(t *testing.T) {
	store := newFakeArtifactStore()
	png := makePNGBytes(t, 4, 4)

	ownerProtected := &Owner{SubjectUserID: "user-1", RegisteredAppSubject: "app-sub-a", AppID: "app-a"}
	ownerOtherAccount := &Owner{SubjectUserID: "user-2", RegisteredAppSubject: "app-sub-a", AppID: "app-a"}
	ownerOtherApp := &Owner{SubjectUserID: "user-1", RegisteredAppSubject: "app-sub-b", AppID: "app-a"}
	ownerFirstParty := &Owner{SubjectUserID: "user-1", AppID: "app-first"}

	store.put("owned-protected", "image/png", ownerProtected, png)
	store.put("other-account", "image/png", ownerOtherAccount, png)
	store.put("other-app", "image/png", ownerOtherApp, png)
	store.put("ownerless", "image/png", nil, png)
	store.put("first-party", "image/png", ownerFirstParty, png)

	budget := CustodyBudget{MaxItemsPerRole: map[Role]int{RoleReference: 2}}

	deniedCases := []struct {
		name       string
		caller     Caller
		artifactID string
	}{
		{
			name:       "missing artifact fails closed without existence oracle",
			caller:     Caller{SubjectUserID: "user-1", RegisteredAppSubject: "app-sub-a", AppID: "app-a", ProtectedLocalApp: true},
			artifactID: "does-not-exist",
		},
		{
			name:       "cross-account protected caller denied",
			caller:     Caller{SubjectUserID: "user-1", RegisteredAppSubject: "app-sub-a", AppID: "app-a", ProtectedLocalApp: true},
			artifactID: "other-account",
		},
		{
			name:       "cross-app protected caller denied",
			caller:     Caller{SubjectUserID: "user-1", RegisteredAppSubject: "app-sub-a", AppID: "app-a", ProtectedLocalApp: true},
			artifactID: "other-app",
		},
		{
			name:       "ownerless artifact denied",
			caller:     Caller{SubjectUserID: "user-1", AppID: "app-first"},
			artifactID: "ownerless",
		},
		{
			name:       "cross-app first-party caller denied",
			caller:     Caller{SubjectUserID: "user-1", AppID: "different-app"},
			artifactID: "first-party",
		},
		{
			name:       "first-party caller cannot hijack protected artifact",
			caller:     Caller{SubjectUserID: "user-1", AppID: "app-a"},
			artifactID: "owned-protected",
		},
	}

	for _, tc := range deniedCases {
		t.Run(tc.name, func(t *testing.T) {
			set, err := Capture(context.Background(), CaptureDeps{Opener: store}, CaptureRequest{
				Caller:  tc.caller,
				Dialect: "openai.images",
				Budget:  budget,
				Inputs:  []CaptureInput{{Role: RoleReference, ArtifactID: tc.artifactID}},
			})
			if set != nil {
				_ = set.Close()
				t.Fatal("expected nil set on authZ denial")
			}
			assertDiagError(t, err, codes.PermissionDenied, runtimev1.ReasonCode_ARTIFACT_FORBIDDEN, aidiagnostic.CustodyOrInput)
		})
	}
}

func TestCaptureMIMESpoofingTruncationAndAllowlist(t *testing.T) {
	store := newFakeArtifactStore()
	owner := &Owner{SubjectUserID: "user-1", AppID: "app-1"}
	caller := Caller{SubjectUserID: "user-1", AppID: "app-1"}

	png := makePNGBytes(t, 8, 8)
	webp := makeWebPBytes(t)
	pcm16 := makePCM16WAVBytes()

	store.put("png-as-jpeg", "image/jpeg", owner, png)
	store.put("text-as-png", "image/png", owner, []byte("not really a png file"))
	store.put("truncated-png", "image/png", owner, png[:33])
	store.put("valid-webp", "image/webp", owner, webp)
	store.put("pcm16-wav", "audio/wav", owner, pcm16)

	budget := CustodyBudget{
		MaxItemsPerRole: map[Role]int{RoleReference: 2, RoleIdentity: 1},
		AllowedMIMEsByRole: map[Role][]string{
			RoleReference: {"image/png", "image/jpeg"},
			RoleIdentity:  {"audio/wav"},
		},
		RequireCanonicalWAV: map[Role]bool{
			RoleIdentity: true,
		},
	}

	cases := []struct {
		name  string
		input CaptureInput
	}{
		{"declared jpeg with png bytes", CaptureInput{Role: RoleReference, ArtifactID: "png-as-jpeg"}},
		{"plain text spoofed as png", CaptureInput{Role: RoleReference, ArtifactID: "text-as-png"}},
		{"truncated png", CaptureInput{Role: RoleReference, ArtifactID: "truncated-png"}},
		{"disallowed webp against allowlist", CaptureInput{Role: RoleReference, ArtifactID: "valid-webp"}},
		{"non-canonical pcm16 wav rejected when canonical required", CaptureInput{Role: RoleIdentity, ArtifactID: "pcm16-wav"}},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			set, err := Capture(context.Background(), CaptureDeps{Opener: store}, CaptureRequest{
				Caller:  caller,
				Dialect: "gemini.images",
				Budget:  budget,
				Inputs:  []CaptureInput{tc.input},
			})
			if set != nil {
				_ = set.Close()
				t.Fatal("expected nil set on MIME failure")
			}
			assertDiagError(t, err, codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_MIME_MISMATCH, aidiagnostic.CustodyOrInput)
		})
	}
}

func TestCaptureBudgetAndDialectSurfaceRejection(t *testing.T) {
	store := newFakeArtifactStore()
	owner := &Owner{SubjectUserID: "user-1", AppID: "app-1"}
	caller := Caller{SubjectUserID: "user-1", AppID: "app-1"}
	png := makePNGBytes(t, 16, 16)
	store.put("img-a", "image/png", owner, png)
	store.put("img-b", "image/png", owner, png)

	// 1. MaxItemsPerRole == 0 or missing => DialectSurface!
	t.Run("unsupported role maps to DialectSurface", func(t *testing.T) {
		budget := CustodyBudget{
			MaxItemsPerRole: map[Role]int{
				RoleReference: 2,
				RoleMask:      0, // explicitly unsupported
			},
		}
		for _, role := range []Role{RoleMask, RoleControl} {
			_, err := Capture(context.Background(), CaptureDeps{Opener: store}, CaptureRequest{
				Caller:  caller,
				Dialect: "openai.images",
				Budget:  budget,
				Inputs:  []CaptureInput{{Role: role, ArtifactID: "img-a"}},
			})
			assertDiagError(t, err, codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, aidiagnostic.DialectSurface)
		}
	})

	// 2. Positive MaxItemsPerRole exceeded => CustodyOrInput.
	t.Run("max items exceeded maps to CustodyOrInput", func(t *testing.T) {
		_, err := Capture(context.Background(), CaptureDeps{Opener: store}, CaptureRequest{
			Caller:  caller,
			Dialect: "openai.images",
			Budget:  CustodyBudget{MaxItemsPerRole: map[Role]int{RoleReference: 1}},
			Inputs: []CaptureInput{
				{Role: RoleReference, ArtifactID: "img-a"},
				{Role: RoleReference, ArtifactID: "img-b"},
			},
		})
		assertDiagError(t, err, codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, aidiagnostic.CustodyOrInput)
	})

	// 3. MaxBytesPerRole exceeded => ARTIFACT_TOO_LARGE (CustodyOrInput).
	t.Run("max bytes per role exceeded", func(t *testing.T) {
		_, err := Capture(context.Background(), CaptureDeps{Opener: store}, CaptureRequest{
			Caller:  caller,
			Dialect: "openai.images",
			Budget: CustodyBudget{
				MaxItemsPerRole: map[Role]int{RoleReference: 2},
				MaxBytesPerRole: map[Role]int64{RoleReference: int64(len(png)) - 1},
			},
			Inputs: []CaptureInput{{Role: RoleReference, ArtifactID: "img-a"}},
		})
		assertDiagError(t, err, codes.ResourceExhausted, runtimev1.ReasonCode_ARTIFACT_TOO_LARGE, aidiagnostic.CustodyOrInput)
	})

	// 4. MaxTotalBytes exceeded across multiple items => ARTIFACT_TOO_LARGE (CustodyOrInput).
	t.Run("max total bytes exceeded across items", func(t *testing.T) {
		_, err := Capture(context.Background(), CaptureDeps{Opener: store}, CaptureRequest{
			Caller:  caller,
			Dialect: "openai.images",
			Budget: CustodyBudget{
				MaxTotalBytes:   int64(len(png)) + 10,
				MaxItemsPerRole: map[Role]int{RoleReference: 4},
			},
			Inputs: []CaptureInput{
				{Role: RoleReference, ArtifactID: "img-a"},
				{Role: RoleReference, ArtifactID: "img-b"},
			},
		})
		assertDiagError(t, err, codes.ResourceExhausted, runtimev1.ReasonCode_ARTIFACT_TOO_LARGE, aidiagnostic.CustodyOrInput)
	})
}

func TestCaptureHTTPSURLPassThroughAndRejections(t *testing.T) {
	caller := Caller{SubjectUserID: "user-1", AppID: "app-1"}

	// Allowed pass-through with unreachable domain proves zero HTTP GET/HEAD or DNS lookup!
	t.Run("pure syntax pass-through with zero network io", func(t *testing.T) {
		set, err := Capture(context.Background(), CaptureDeps{}, CaptureRequest{
			Caller:  caller,
			Dialect: "openrouter.images",
			Budget: CustodyBudget{
				MaxItemsPerRole:  map[Role]int{RoleReference: 2},
				AllowRemoteHTTPS: map[Role]bool{RoleReference: true},
				AllowedMIMEsByRole: map[Role][]string{
					RoleReference: {"image/png", "image/jpeg"},
				},
			},
			Inputs: []CaptureInput{
				{Role: RoleReference, MediaKind: MediaKindImage, RemoteURL: "https://never-resolved.example.invalid/portrait.png"},
				{Role: RoleReference, MediaKind: MediaKindImage, RemoteURL: "https://never-resolved.example.invalid/assets/998877"},
			},
		})
		if err != nil {
			t.Fatalf("Capture https_url failed: %v", err)
		}
		defer func() { _ = set.Close() }()

		refs := set.ByRole(RoleReference)
		if len(refs) != 2 {
			t.Fatalf("got %d refs, want 2", len(refs))
		}
		if refs[0].SourceKind != SourceKindHTTPSURL || refs[0].Ordinal != 0 || refs[0].MIMEType != "image/png" {
			t.Fatalf("unexpected ref[0]: %+v", refs[0])
		}
		if refs[1].SourceKind != SourceKindHTTPSURL || refs[1].Ordinal != 1 || refs[1].MIMEType != "image/*" {
			t.Fatalf("unexpected ref[1]: %+v", refs[1])
		}
		// Runtime must never fetch remote URL via Open/Bytes/BorrowFile.
		if _, err := set.Open(context.Background(), refs[0]); err == nil {
			t.Fatal("Open must fail closed on https_url input")
		}
		if _, err := set.Bytes(context.Background(), refs[0]); err == nil {
			t.Fatal("Bytes must fail closed on https_url input")
		}
		if _, _, err := set.BorrowFile(context.Background(), refs[0]); err == nil {
			t.Fatal("BorrowFile must fail closed on https_url input")
		}
	})

	// Disallowed role (AllowRemoteHTTPS[role] == false) => CustodyOrInput.
	t.Run("disallowed role rejects https_url with CustodyOrInput", func(t *testing.T) {
		_, err := Capture(context.Background(), CaptureDeps{}, CaptureRequest{
			Caller:  caller,
			Dialect: "openai.images",
			Budget: CustodyBudget{
				MaxItemsPerRole:  map[Role]int{RoleReference: 2},
				AllowRemoteHTTPS: map[Role]bool{RoleReference: false},
			},
			Inputs: []CaptureInput{
				{Role: RoleReference, MediaKind: MediaKindImage, RemoteURL: "https://cdn.example.com/a.png"},
			},
		})
		assertDiagError(t, err, codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, aidiagnostic.CustodyOrInput)
	})

	// SSRF literal & userinfo rejections => CustodyOrInput.
	t.Run("SSRF literal and userinfo rejected", func(t *testing.T) {
		budget := CustodyBudget{
			MaxItemsPerRole:  map[Role]int{RoleReference: 2},
			AllowRemoteHTTPS: map[Role]bool{RoleReference: true},
		}
		for _, badURL := range []string{
			"https://127.0.0.1/secret.png",
			"https://169.254.169.254/latest/meta-data",
			"https://metadata.google.internal/computeMetadata/v1",
			"https://user:pass@cdn.example.com/a.png", // pragma: allowlist secret
			"http://cdn.example.com/a.png",
		} {
			_, err := Capture(context.Background(), CaptureDeps{}, CaptureRequest{
				Caller:  caller,
				Dialect: "openrouter.images",
				Budget:  budget,
				Inputs:  []CaptureInput{{Role: RoleReference, MediaKind: MediaKindImage, RemoteURL: badURL}},
			})
			assertDiagError(t, err, codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, aidiagnostic.CustodyOrInput)
		}
	})
}

func TestAsyncStagingSurvivesSourceDeletionAndRollsBackOnError(t *testing.T) {
	store := newFakeArtifactStore()
	owner := &Owner{SubjectUserID: "user-1", AppID: "app-1"}
	caller := Caller{SubjectUserID: "user-1", AppID: "app-1"}

	png := makePNGBytes(t, 10, 10)
	mp4 := makeMP4Bytes()
	store.put("img-1", "image/png", owner, png)
	store.put("vid-1", "video/mp4", owner, mp4)
	store.put("bad-spoof", "image/jpeg", owner, png)

	tempDir := t.TempDir()
	jobStore := newFakeJobBodyStore(tempDir)
	budget := CustodyBudget{MaxItemsPerRole: map[Role]int{RoleReference: 4}}

	// 1. Successful async staging.
	set, err := Capture(context.Background(), CaptureDeps{
		Opener:        store,
		Stager:        jobStore,
		JobBodyReader: jobStore,
	}, CaptureRequest{
		Caller:  caller,
		Dialect: "gemini.omni_video",
		JobID:   "job-123",
		Budget:  budget,
		Inputs: []CaptureInput{
			{Role: RoleReference, ArtifactID: "img-1"},
			{Role: RoleReference, ArtifactID: "vid-1"},
		},
	})
	if err != nil {
		t.Fatalf("async Capture failed: %v", err)
	}
	frozenInputs := set.Inputs()
	if err := set.Close(); err != nil {
		t.Fatalf("set.Close: %v", err)
	}

	// Delete source artifacts; rehydrated JobBodyMedia must still read both bodies.
	store.delete("img-1")
	store.delete("vid-1")

	rehydrated := NewJobBodyMedia("job-123", "gemini.omni_video", frozenInputs, jobStore)
	defer func() { _ = rehydrated.Close() }()

	refs := rehydrated.ByRole(RoleReference)
	if len(refs) != 2 || refs[0].CustodyBodyID == "" || refs[1].CustodyBodyID == "" {
		t.Fatalf("expected non-empty CustodyBodyID on staged inputs: %+v", refs)
	}
	gotPNG, err := rehydrated.Bytes(context.Background(), refs[0])
	if err != nil || !bytes.Equal(gotPNG, png) {
		t.Fatalf("rehydrated PNG mismatch: err=%v len=%d", err, len(gotPNG))
	}
	gotMP4, err := rehydrated.Bytes(context.Background(), refs[1])
	if err != nil || !bytes.Equal(gotMP4, mp4) {
		t.Fatalf("rehydrated MP4 mismatch: err=%v len=%d", err, len(gotMP4))
	}
	path, release, err := rehydrated.BorrowFile(context.Background(), refs[0])
	if err != nil {
		t.Fatalf("rehydrated BorrowFile failed: %v", err)
	}
	if _, statErr := os.Stat(path); statErr != nil {
		t.Fatalf("borrowed file missing: %v", statErr)
	}
	release()
	if _, statErr := os.Stat(path); !errors.Is(statErr, os.ErrNotExist) {
		t.Fatalf("borrowed file not removed on release: %v", statErr)
	}

	// 2. Partial failure must roll back previously staged bodies.
	store.put("img-rollback", "image/png", owner, png)
	_, err = Capture(context.Background(), CaptureDeps{
		Opener: store,
		Stager: jobStore,
	}, CaptureRequest{
		Caller:  caller,
		Dialect: "gemini.images",
		JobID:   "job-rollback",
		Budget:  budget,
		Inputs: []CaptureInput{
			{Role: RoleReference, ArtifactID: "img-rollback"},
			{Role: RoleReference, ArtifactID: "bad-spoof"}, // fails MIME check after item 0 staged
		},
	})
	assertDiagError(t, err, codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_MIME_MISMATCH, aidiagnostic.CustodyOrInput)
	if len(jobStore.deleted) != 1 {
		t.Fatalf("expected 1 rolled-back body deletion, got %v", jobStore.deleted)
	}
}

func TestSyncCapturedSetBorrowFileAndCloseCleanup(t *testing.T) {
	store := newFakeArtifactStore()
	owner := &Owner{SubjectUserID: "user-1", AppID: "app-1"}
	caller := Caller{SubjectUserID: "user-1", AppID: "app-1"}

	png := makePNGBytes(t, 10, 10)
	pdf := append(makePDFBytes(), bytes.Repeat([]byte("A"), 2048)...)
	store.put("mem-png", "image/png", owner, png)
	store.put("spool-pdf", "application/pdf", owner, pdf)

	tempDir := t.TempDir()
	set, err := Capture(context.Background(), CaptureDeps{
		Opener:  store,
		TempDir: tempDir,
	}, CaptureRequest{
		Caller:  caller,
		Dialect: "anthropic.messages",
		Budget:  CustodyBudget{MaxItemsPerRole: map[Role]int{RoleReference: 2, RoleSource: 2}},
		Inputs: []CaptureInput{
			{Role: RoleReference, ArtifactID: "mem-png"},
			{Role: RoleSource, ArtifactID: "spool-pdf"},
		},
	})
	if err != nil {
		t.Fatalf("sync Capture failed: %v", err)
	}
	if entries, readErr := os.ReadDir(tempDir); readErr != nil || len(entries) != 0 {
		t.Fatalf("sync Capture must not auto-spool files into TempDir before BorrowFile: entries=%v err=%v", entries, readErr)
	}

	imgInput := set.ByRole(RoleReference)[0]
	pdfInput := set.ByRole(RoleSource)[0]

	// Defensive copy check on Bytes().
	gotBytes, err := set.Bytes(context.Background(), imgInput)
	if err != nil || !bytes.Equal(gotBytes, png) {
		t.Fatalf("Bytes(img) mismatch: err=%v", err)
	}
	gotBytes[0] ^= 0xff
	gotBytesAgain, err := set.Bytes(context.Background(), imgInput)
	if err != nil || !bytes.Equal(gotBytesAgain, png) {
		t.Fatal("mutating returned Bytes() slice aliased internal CapturedSet buffer")
	}

	// On-demand temp file borrow with explicit release().
	borrowed1, release1, err := set.BorrowFile(context.Background(), imgInput)
	if err != nil {
		t.Fatalf("BorrowFile(img) 1 failed: %v", err)
	}
	if filepath.Ext(borrowed1) != ".png" {
		t.Fatalf("expected .png extension on borrowed file, got %q", borrowed1)
	}
	diskData, err := os.ReadFile(borrowed1)
	if err != nil || !bytes.Equal(diskData, png) {
		t.Fatalf("borrowed file content mismatch: err=%v", err)
	}
	release1()
	if _, err := os.Stat(borrowed1); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expected borrowed file to be deleted on release(), err=%v", err)
	}

	// Borrow without calling release() — Close() must clean it up!
	borrowed2, _, err := set.BorrowFile(context.Background(), imgInput)
	if err != nil {
		t.Fatalf("BorrowFile(img) 2 failed: %v", err)
	}
	if _, err := os.Stat(borrowed2); err != nil {
		t.Fatalf("expected borrowed2 to exist before Close(): %v", err)
	}

	// Spooled entry read & borrow.
	gotPDF, err := set.Bytes(context.Background(), pdfInput)
	if err != nil || !bytes.Equal(gotPDF, pdf) {
		t.Fatalf("spooled PDF Bytes() mismatch: err=%v", err)
	}
	spoolPath, releaseSpool, err := set.BorrowFile(context.Background(), pdfInput)
	if err != nil {
		t.Fatalf("BorrowFile(spooled pdf) failed: %v", err)
	}
	releaseSpool()

	// Close() must clean up both unreleased borrowed2 and spooled backing file.
	if err := set.Close(); err != nil {
		t.Fatalf("set.Close() failed: %v", err)
	}
	if _, err := os.Stat(borrowed2); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expected borrowed2 removed by Close(), err=%v", err)
	}
	if _, err := os.Stat(spoolPath); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expected spooled backing file removed by Close(), err=%v", err)
	}

	// Post-Close operations must fail closed with ErrClosed.
	if _, err := set.Open(context.Background(), imgInput); !errors.Is(err, ErrClosed) {
		t.Fatalf("expected ErrClosed after Close() on Open, got %v", err)
	}
	if _, err := set.Bytes(context.Background(), imgInput); !errors.Is(err, ErrClosed) {
		t.Fatalf("expected ErrClosed after Close() on Bytes, got %v", err)
	}
	if _, _, err := set.BorrowFile(context.Background(), imgInput); !errors.Is(err, ErrClosed) {
		t.Fatalf("expected ErrClosed after Close() on BorrowFile, got %v", err)
	}
	// Idempotent Close().
	if err := set.Close(); err != nil {
		t.Fatalf("second Close() returned error: %v", err)
	}
}

func TestCaptureStreamingOverflowWithoutDeclaredSize(t *testing.T) {
	store := newFakeArtifactStore()
	owner := &Owner{SubjectUserID: "user-1", AppID: "app-1"}
	caller := Caller{SubjectUserID: "user-1", AppID: "app-1"}

	png := makePNGBytes(t, 8, 8)
	store.put("ok-img", "image/png", owner, png)

	// Construct an MP4 whose stored metadata omits SizeBytes (0), streaming past the budget.
	oversizedMP4 := append(makeMP4Bytes(), bytes.Repeat([]byte{0x42}, 2048)...)
	store.mu.Lock()
	store.records["stream-mp4"] = fakeArtifact{
		meta: ArtifactMeta{
			ArtifactID: "stream-mp4",
			MIMEType:   "video/mp4",
			SizeBytes:  0, // unknown ahead of time
			Owner:      owner,
		},
		data: oversizedMP4,
	}
	store.mu.Unlock()

	jobStore := newFakeJobBodyStore(t.TempDir())
	_, err := Capture(context.Background(), CaptureDeps{
		Opener: store,
		Stager: jobStore,
	}, CaptureRequest{
		Caller:  caller,
		Dialect: "gemini.omni_video",
		JobID:   "job-overflow",
		Budget: CustodyBudget{
			MaxTotalBytes:   int64(len(png)) + 512,
			MaxItemsPerRole: map[Role]int{RoleReference: 4},
		},
		Inputs: []CaptureInput{
			{Role: RoleReference, ArtifactID: "ok-img"},
			{Role: RoleReference, ArtifactID: "stream-mp4"},
		},
	})
	assertDiagError(t, err, codes.ResourceExhausted, runtimev1.ReasonCode_ARTIFACT_TOO_LARGE, aidiagnostic.CustodyOrInput)
	if len(jobStore.deleted) != 1 {
		t.Fatalf("expected rolled back ok-img staged body, deleted=%v", jobStore.deleted)
	}
}

func TestCapturedSetConcurrentReadsAndBorrowCleanup(t *testing.T) {
	store := newFakeArtifactStore()
	owner := &Owner{SubjectUserID: "user-1", AppID: "app-1"}
	caller := Caller{SubjectUserID: "user-1", AppID: "app-1"}
	png := makePNGBytes(t, 12, 12)
	store.put("img", "image/png", owner, png)

	tempDir := t.TempDir()
	set, err := Capture(context.Background(), CaptureDeps{Opener: store, TempDir: tempDir}, CaptureRequest{
		Caller:  caller,
		Dialect: "openai.images",
		Budget:  CustodyBudget{MaxItemsPerRole: map[Role]int{RoleReference: 1}},
		Inputs:  []CaptureInput{{Role: RoleReference, ArtifactID: "img"}},
	})
	if err != nil {
		t.Fatalf("Capture failed: %v", err)
	}

	item := set.ByRole(RoleReference)[0]
	var wg sync.WaitGroup
	errCh := make(chan error, 32)
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			b, err := set.Bytes(context.Background(), item)
			if err != nil || !bytes.Equal(b, png) {
				errCh <- fmt.Errorf("Bytes mismatch: %v", err)
				return
			}
			rc, err := set.Open(context.Background(), item)
			if err != nil {
				errCh <- fmt.Errorf("Open failed: %v", err)
				return
			}
			data, err := io.ReadAll(rc)
			_ = rc.Close()
			if err != nil || !bytes.Equal(data, png) {
				errCh <- fmt.Errorf("Open read mismatch: %v", err)
				return
			}
			path, release, err := set.BorrowFile(context.Background(), item)
			if err != nil {
				errCh <- fmt.Errorf("BorrowFile failed: %v", err)
				return
			}
			disk, err := os.ReadFile(path)
			release()
			if err != nil || !bytes.Equal(disk, png) {
				errCh <- fmt.Errorf("BorrowFile read mismatch: %v", err)
			}
		}()
	}
	wg.Wait()
	close(errCh)
	for err := range errCh {
		t.Fatal(err)
	}
	if err := set.Close(); err != nil {
		t.Fatalf("Close failed: %v", err)
	}
	entries, err := os.ReadDir(tempDir)
	if err != nil {
		t.Fatalf("ReadDir(tempDir): %v", err)
	}
	if len(entries) != 0 {
		t.Fatalf("expected zero leftover temp files after Close, found %d", len(entries))
	}
}

func assertDiagError(t *testing.T, err error, wantCode codes.Code, wantReason runtimev1.ReasonCode, wantLayer aidiagnostic.RejectionLayer) {
	t.Helper()
	if err == nil {
		t.Fatalf("expected error (code=%v reason=%v layer=%v), got nil", wantCode, wantReason, wantLayer)
	}
	if gotCode := status.Code(err); gotCode != wantCode {
		t.Fatalf("gRPC code = %v, want %v (err=%v)", gotCode, wantCode, err)
	}
	if gotReason, ok := grpcerr.ExtractReasonCode(err); !ok || gotReason != wantReason {
		t.Fatalf("ReasonCode = (%v, %v), want (%v, true) (err=%v)", gotReason, ok, wantReason, err)
	}
	diag, ok := aidiagnostic.Extract(err)
	if !ok {
		t.Fatalf("missing ExecutionDiagnostic on err=%v", err)
	}
	if diag.Layer != wantLayer {
		t.Fatalf("RejectionLayer = %q, want %q (diag=%+v)", diag.Layer, wantLayer, diag)
	}
}

func TestCaptureInputsFromProtoPreservesLeadingTrailingControlCharsForRejection(t *testing.T) {
	items := []*runtimev1.MediaInputItem{
		{
			Role:      runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE,
			MediaKind: runtimev1.MediaKind_MEDIA_KIND_IMAGE,
			Ref: &runtimev1.MediaInputRef{
				Source: &runtimev1.MediaInputRef_HttpsUrl{
					HttpsUrl: "\nhttps://cdn.example.com/img.png\r",
				},
			},
		},
	}
	captureInputs, err := CaptureInputsFromProto(items)
	if err != nil {
		t.Fatalf("CaptureInputsFromProto failed: %v", err)
	}
	if len(captureInputs) != 1 || captureInputs[0].RemoteURL != "\nhttps://cdn.example.com/img.png\r" {
		t.Fatalf("expected raw RemoteURL without TrimSpace, got %+v", captureInputs)
	}
	_, err = Capture(context.Background(), CaptureDeps{}, CaptureRequest{
		Dialect: "openai.images",
		Budget: CustodyBudget{
			MaxItemsPerRole:  map[Role]int{RoleReference: 2},
			AllowRemoteHTTPS: map[Role]bool{RoleReference: true},
		},
		Inputs: captureInputs,
	})
	assertDiagError(t, err, codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, aidiagnostic.CustodyOrInput)
}

func TestSniffAudioBytes(t *testing.T) {
	wav := append([]byte("RIFF\x24\x00\x00\x00WAVEfmt "), make([]byte, 32)...)
	mime, err := SniffAudioBytes(wav, "audio/wav")
	if err != nil || mime != "audio/wav" {
		t.Fatalf("SniffAudioBytes(wav) = (%q, %v)", mime, err)
	}
	if _, err := SniffAudioBytes([]byte("%PDF-1.7\n"), "audio/wav"); err == nil {
		t.Fatal("expected PDF bytes to be rejected by SniffAudioBytes")
	}
	if _, err := SniffAudioBytes([]byte("not-audio"), "audio/wav"); err == nil {
		t.Fatal("expected arbitrary text bytes to be rejected by SniffAudioBytes")
	}
}

func TestCaptureInputsFromProtoRequiresExplicitMediaKindForHTTPSURL(t *testing.T) {
	items := []*runtimev1.MediaInputItem{
		{
			Role: runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE,
			Ref: &runtimev1.MediaInputRef{
				Source: &runtimev1.MediaInputRef_HttpsUrl{
					HttpsUrl: "https://cdn.example.com/clip.mp3",
				},
			},
		},
	}
	if _, err := CaptureInputsFromProto(items); err == nil {
		t.Fatal("expected https_url without explicit media_kind to fail closed")
	} else {
		assertDiagError(t, err, codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, aidiagnostic.CustodyOrInput)
	}

	// Owned artifact may omit media_kind and leaves MediaKind empty for L1 MIME sniffing.
	owned := []*runtimev1.MediaInputItem{
		{
			Role: runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE,
			Ref: &runtimev1.MediaInputRef{
				Source: &runtimev1.MediaInputRef_ArtifactId{
					ArtifactId: "art-1",
				},
			},
		},
	}
	got, err := CaptureInputsFromProto(owned)
	if err != nil {
		t.Fatalf("owned artifact without explicit media_kind failed: %v", err)
	}
	if len(got) != 1 || got[0].MediaKind != "" || got[0].ArtifactID != "art-1" {
		t.Fatalf("unexpected owned capture input: %+v", got)
	}
}

func TestSyncCaptureOver4MiBWritesZeroFilesToTempDir(t *testing.T) {
	store := newFakeArtifactStore()
	owner := &Owner{SubjectUserID: "user-1", AppID: "app-1"}
	caller := Caller{SubjectUserID: "user-1", AppID: "app-1"}

	largePDF := append(makePDFBytes(), bytes.Repeat([]byte("X"), (4<<20)+64*1024)...)
	store.put("large-pdf", "application/pdf", owner, largePDF)

	tempDir := t.TempDir()
	set, err := Capture(context.Background(), CaptureDeps{
		Opener:  store,
		TempDir: tempDir,
	}, CaptureRequest{
		Caller:  caller,
		Dialect: "anthropic.messages",
		Budget: CustodyBudget{
			MaxItemsPerRole: map[Role]int{RoleSource: 1},
			MaxBytesPerRole: map[Role]int64{RoleSource: 16 << 20},
			MaxTotalBytes:   16 << 20,
		},
		Inputs: []CaptureInput{{Role: RoleSource, ArtifactID: "large-pdf"}},
	})
	if err != nil {
		t.Fatalf("Capture(4+ MiB PDF) failed: %v", err)
	}
	defer func() { _ = set.Close() }()

	entries, err := os.ReadDir(tempDir)
	if err != nil {
		t.Fatalf("ReadDir(tempDir): %v", err)
	}
	if len(entries) != 0 {
		t.Fatalf("4+ MiB sync Capture wrote %d files into TempDir, want 0", len(entries))
	}

	in := set.ByRole(RoleSource)[0]
	gotBytes, err := set.Bytes(context.Background(), in)
	if err != nil || !bytes.Equal(gotBytes, largePDF) {
		t.Fatalf("Bytes() mismatch on 4+ MiB in-memory capture: err=%v len=%d", err, len(gotBytes))
	}

	// Only explicit BorrowFile materializes a temporary file, and release deletes it.
	borrowedPath, release, err := set.BorrowFile(context.Background(), in)
	if err != nil {
		t.Fatalf("BorrowFile(4+ MiB) failed: %v", err)
	}
	if _, err := os.Stat(borrowedPath); err != nil {
		t.Fatalf("expected borrowed file on explicit BorrowFile: %v", err)
	}
	release()
	if _, err := os.Stat(borrowedPath); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expected borrowed file removed on release, err=%v", err)
	}
}
