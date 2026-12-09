package remoteexecution

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/tls"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/auditlog"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/ossmedia"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
)

func TestOSSInputCleanupCannotRecreateAuthorityFromHistoricalJob(t *testing.T) {
	target := CloudDialectTarget{
		ProviderID: "dashscope",
		ModelID:    "wan3.0-video",
		Dialect:    nimillm.DialectDashScopeVideo,
		Capability: "video.generate",
	}
	ref, err := connector.CredentialCustodyRefForJob("old-job")
	if err != nil {
		t.Fatal(err)
	}
	captured := connector.ConnectorRecord{Provider: "dashscope", CredentialCustodyRef: ref, MediaStorage: &ossmedia.Config{Region: "cn-beijing", Bucket: "test-bucket", KeyPrefix: "nimi-input/"}}
	// No credential store or transport is bound. Historical capture alone must
	// be rejected before attempting either credential access or storage IO.
	host := NewProviderMediaHost(nil, nil, auditlog.New(16), false)
	result := host.CleanupOwnedMedia(context.Background(), captured, target, []nimillm.CloudVideoMediaReference{{ContentIndex: 1, Reference: nimillm.CapturedMediaReference{MIMEType: "audio/wav", SHA256: strings.Repeat("a", 64)}}}, MediaDispatchAudit{AppID: "app", AccountID: "account", TraceID: "cleanup-test", Provider: "dashscope", CapabilityContract: "video.generate"})
	if result.State != "unconfirmed" || result.Unconfirmed != 1 || result.ReasonCode != runtimev1.ReasonCode_APP_SCOPE_FORBIDDEN {
		t.Fatal(result)
	}
}

type p15JobAuthority struct{ jobID string }

func (a p15JobAuthority) JobID() string { return a.jobID }
func (a p15JobAuthority) WithCurrent(_ context.Context, fn func() error) error {
	return fn()
}

type p15ResolvedMedia struct {
	inputs []mediacustody.CapturedInput
	bodies map[string][]byte
}

func (m *p15ResolvedMedia) ByRole(role mediacustody.Role) []mediacustody.CapturedInput {
	var out []mediacustody.CapturedInput
	for _, item := range m.inputs {
		if item.Role == role {
			out = append(out, item)
		}
	}
	return out
}

func (m *p15ResolvedMedia) Open(_ context.Context, input mediacustody.CapturedInput) (io.ReadCloser, error) {
	b, ok := m.bodies[input.CustodyBodyID]
	if !ok {
		return nil, io.ErrUnexpectedEOF
	}
	return io.NopCloser(bytes.NewReader(b)), nil
}

func (m *p15ResolvedMedia) Bytes(_ context.Context, input mediacustody.CapturedInput) ([]byte, error) {
	b, ok := m.bodies[input.CustodyBodyID]
	if !ok {
		return nil, io.ErrUnexpectedEOF
	}
	return append([]byte(nil), b...), nil
}

func (m *p15ResolvedMedia) BorrowFile(context.Context, mediacustody.CapturedInput) (string, func(), error) {
	return "", func() {}, errors.New("unsupported")
}

func (m *p15ResolvedMedia) Close() error { return nil }

func TestP15DashScopeVideoRealProviderMediaHostOSSUploadParamsAndCleanup(t *testing.T) {
	const (
		jobID        = "job-p15-dashscope-oss-001"
		accountID    = "user-p15"
		ossBucket    = "nimi-p15-bucket"
		ossRegion    = "cn-beijing"
		ossKeyPrefix = "nimi-input/"
	)
	audioBytes := []byte("RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00\x80\x3e\x00\x00\x00\x7d\x00\x00\x02\x00\x10\x00data\x00\x00\x00\x00owned-audio")
	audioSum := sha256.Sum256(audioBytes)
	audioSHA := hex.EncodeToString(audioSum[:])
	wantObjectKey := ossKeyPrefix + "job-" + jobID + "/input-1"

	// 1. Real local TLS server impersonating Alibaba OSS (verifies official SDK V4 signing, unversioned check, PUT, HEAD, DELETE).
	var ossMu sync.Mutex
	ossObjects := map[string][]byte{}
	ossMeta := map[string]http.Header{}
	var ossMethods []string
	var deletedKeys []string
	ossServer := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ossMu.Lock()
		ossMethods = append(ossMethods, r.Method+" "+r.URL.Path)
		ossMu.Unlock()
		if !strings.HasPrefix(r.Header.Get("Authorization"), "OSS4-HMAC-SHA256 ") {
			t.Errorf("OSS request missing OSS4-HMAC-SHA256 auth: %q", r.Header.Get("Authorization"))
			w.WriteHeader(http.StatusForbidden)
			return
		}
		if strings.Contains(r.Header.Get("Authorization"), "sk-dashscope-secret") {
			t.Errorf("DashScope API key leaked into OSS request")
		}
		if r.URL.RawQuery == "versioning" && r.Method == http.MethodGet {
			w.Header().Set("Content-Type", "application/xml")
			_, _ = w.Write([]byte(`<VersioningConfiguration/>`))
			return
		}
		key := strings.TrimPrefix(r.URL.Path, "/")
		switch r.Method {
		case http.MethodPut:
			body, _ := io.ReadAll(r.Body)
			if r.Header.Get("X-Oss-Object-Acl") != "private" || r.Header.Get("X-Oss-Forbid-Overwrite") != "true" {
				t.Errorf("unsafe OSS upload policy headers: acl=%q forbid=%q", r.Header.Get("X-Oss-Object-Acl"), r.Header.Get("X-Oss-Forbid-Overwrite"))
			}
			hdr := http.Header{}
			hdr.Set("X-Oss-Meta-Nimi-Input-Job", r.Header.Get("X-Oss-Meta-Nimi-Input-Job"))
			hdr.Set("X-Oss-Meta-Nimi-Input-Sha256", r.Header.Get("X-Oss-Meta-Nimi-Input-Sha256"))
			ossMu.Lock()
			ossObjects[key] = body
			ossMeta[key] = hdr
			ossMu.Unlock()
			w.WriteHeader(http.StatusOK)
		case http.MethodHead:
			ossMu.Lock()
			hdr, ok := ossMeta[key]
			ossMu.Unlock()
			if !ok {
				w.WriteHeader(http.StatusNotFound)
				return
			}
			for k, vals := range hdr {
				for _, v := range vals {
					w.Header().Add(k, v)
				}
			}
			w.WriteHeader(http.StatusOK)
		case http.MethodDelete:
			ossMu.Lock()
			delete(ossObjects, key)
			delete(ossMeta, key)
			deletedKeys = append(deletedKeys, key)
			ossMu.Unlock()
			w.WriteHeader(http.StatusNoContent)
		default:
			w.WriteHeader(http.StatusMethodNotAllowed)
		}
	}))
	defer ossServer.Close()

	// 2. Real local HTTP server impersonating DashScope Video API.
	var dsCalls atomic.Int32
	var capturedPayload map[string]any
	var dsMu sync.Mutex
	dashScopeServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		dsCalls.Add(1)
		if r.Header.Get("Authorization") != "Bearer sk-dashscope-secret" {
			t.Errorf("DashScope request missing bearer secret: %q", r.Header.Get("Authorization"))
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		if r.Method != http.MethodPost || r.URL.Path != "/api/v1/services/aigc/video-generation/video-synthesis" {
			http.NotFound(w, r)
			return
		}
		var payload map[string]any
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			t.Errorf("decode DashScope payload: %v", err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		dsMu.Lock()
		capturedPayload = payload
		dsMu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"output": map[string]any{"task_id": "ds-task-p15-001"}})
	}))
	defer dashScopeServer.Close()

	// 3. Configure real ConnectorStore with DashScope + OSS credentials + job custody.
	connStore := connector.NewConnectorStoreWithMemorySecrets(t.TempDir())
	ossCfg := &ossmedia.Config{Region: ossRegion, Bucket: ossBucket, KeyPrefix: ossKeyPrefix}
	created, err := connStore.Create(connector.ConnectorRecord{
		ConnectorID: "conn-dashscope-p15",
		Kind:        runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED,
		OwnerType:   runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_REALM_USER,
		OwnerID:     accountID,
		Provider:    "dashscope",
		Endpoint:    dashScopeServer.URL + "/compatible-mode/v1",
		Label:       "DashScope P15",
		Status:      runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE,
	}, "sk-dashscope-secret")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := connStore.Update(created.ConnectorID, connector.ConnectorMutations{
		ReplaceMediaStorage: true,
		MediaStorage: &ossmedia.Credentials{
			Config:          *ossCfg,
			AccessKeyID:     "oss-ak-p15",
			AccessKeySecret: "oss-sk-p15-never-leaked",
		},
	}); err != nil {
		t.Fatal(err)
	}
	capturedRecord, custodyRef, err := connStore.CaptureCredentialCustody(created.ConnectorID, jobID)
	if err != nil {
		t.Fatal(err)
	}
	capturedRecord.CredentialCustodyRef = custodyRef
	defer func() { _ = connStore.ReleaseCredentialCustody(custodyRef) }()

	// Route real https://<bucket>.oss-<region>.aliyuncs.com TLS connections to our local httptest.NewTLSServer.
	ossAddr := ossServer.Listener.Addr().String()
	ossTransport := &http.Transport{
		TLSClientConfig: &tls.Config{InsecureSkipVerify: true}, //nolint:gosec // local httptest.NewTLSServer only
		DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, network, ossAddr)
		},
	}
	defer ossTransport.CloseIdleConnections()

	host := NewProviderMediaHost(connStore, nil, auditlog.New(64), true).
		WithOSSInputClientFactory(func(_ context.Context, creds *ossmedia.Credentials) (*nimillm.OSSInputClient, error) {
			return nimillm.NewOSSInputClientWithHTTPClient(creds, &http.Client{Transport: ossTransport})
		})

	target := CloudDialectTarget{
		ProviderID: "dashscope",
		ModelID:    "wan2.7-t2v",
		Dialect:    nimillm.DialectDashScopeVideo,
		Capability: "video.generate",
	}
	audit := MediaDispatchAudit{
		AppID:              "nimi.lab",
		AccountID:          accountID,
		TraceID:            "trace-p15",
		CapabilityContract: "video.generate",
		ConnectorID:        created.ConnectorID,
		Provider:           "dashscope",
		ProviderModelID:    "wan2.7-t2v",
		WireDialect:        nimillm.DialectDashScopeVideo,
	}
	media := &p15ResolvedMedia{
		inputs: []mediacustody.CapturedInput{{
			Role:          mediacustody.RoleReference,
			MediaKind:     mediacustody.MediaKindAudio,
			Ordinal:       1,
			SourceKind:    mediacustody.SourceKindArtifact,
			ArtifactID:    "art-owned-audio-p15",
			CustodyBodyID: "body-audio-1",
			MIMEType:      "audio/wav",
			SHA256:        audioSHA,
			Attributes:    map[string]string{"content_index": "1"},
		}},
		bodies: map[string][]byte{"body-audio-1": audioBytes},
	}

	// (b1) Unsupported explicit options MUST fail pre-send with AI_MEDIA_OPTION_UNSUPPORTED (REJECTION_LAYER_DIALECT_SURFACE) and 0 HTTP calls!
	cameraFixed := true
	baseCtx := WithJobAuthority(context.Background(), p15JobAuthority{jobID: jobID})
	_, err = host.ExecuteVideo(baseCtx, capturedRecord, target, &nimillm.VideoRequest{
		Prompt:      "ocean waves",
		CameraFixed: &cameraFixed,
	}, media, audit)
	if err == nil {
		t.Fatal("expected unsupported camera_fixed to fail pre-send")
	}
	if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED {
		t.Fatalf("camera_fixed reason = %v, want AI_MEDIA_OPTION_UNSUPPORTED", reason)
	}
	var diagErr *aidiagnostic.Error
	if !errors.As(err, &diagErr) || diagErr.Diagnostic.Layer != aidiagnostic.DialectSurface {
		t.Fatalf("expected DialectSurface diagnostic for camera_fixed, got %T (%v)", err, err)
	}
	_, err = host.ExecuteVideo(baseCtx, capturedRecord, target, &nimillm.VideoRequest{
		Prompt:  "ocean waves",
		Options: map[string]string{"draft": "true"},
	}, media, audit)
	if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED {
		t.Fatalf("unsupported option reason = %v, want AI_MEDIA_OPTION_UNSUPPORTED", reason)
	}
	if dsCalls.Load() != 0 {
		t.Fatalf("unsupported options dispatched %d DashScope calls, want 0", dsCalls.Load())
	}
	ossMu.Lock()
	if len(ossMethods) != 0 {
		t.Fatalf("unsupported options triggered OSS calls: %v", ossMethods)
	}
	ossMu.Unlock()

	// (a) & (b2) Real ExecuteVideo yields async task: uploads owned audio to OSS, passes signed HTTPS URL (NOT data: URI),
	// and faithfully encodes fps=24, return_last_frame=true, watermark=false.
	fps := int32(24)
	var yieldedReceipt *nimillm.AsyncTaskReceipt
	execCtx := nimillm.WithAsyncTaskPublisher(baseCtx, func(receipt *nimillm.AsyncTaskReceipt) error {
		if receipt != nil {
			yieldedReceipt = receipt.Clone()
		}
		return nil
	})
	_, err = host.ExecuteVideo(execCtx, capturedRecord, target, &nimillm.VideoRequest{
		Prompt:          "lighthouse at dusk",
		FPS:             &fps,
		ReturnLastFrame: true,
		Options:         map[string]string{"watermark": "false"},
	}, media, audit)
	if !errors.Is(err, nimillm.ErrAsyncTaskYielded) {
		t.Fatalf("ExecuteVideo err = %v, want ErrAsyncTaskYielded", err)
	}
	if yieldedReceipt == nil || yieldedReceipt.TaskID != "ds-task-p15-001" {
		t.Fatalf("unexpected yielded receipt: %+v", yieldedReceipt)
	}

	dsMu.Lock()
	payload := capturedPayload
	dsMu.Unlock()
	if payload == nil {
		t.Fatal("DashScope did not receive video submit payload")
	}
	inputMap, _ := payload["input"].(map[string]any)
	audioURL, _ := inputMap["audio_url"].(string)
	if strings.HasPrefix(audioURL, "data:") {
		t.Fatalf("DashScope received inline base64 data URI instead of OSS signed URL: %q", audioURL)
	}
	parsedURL, parseErr := url.Parse(audioURL)
	if parseErr != nil || parsedURL.Scheme != "https" || parsedURL.Host != ossBucket+".oss-"+ossRegion+".aliyuncs.com" || parsedURL.Path != "/"+wantObjectKey {
		t.Fatalf("DashScope audio_url = %q, want signed HTTPS URL for key %q", audioURL, wantObjectKey)
	}
	if strings.Contains(audioURL, "oss-sk-p15-never-leaked") {
		t.Fatalf("OSS secret leaked in signed URL")
	}
	paramsMap, _ := payload["parameters"].(map[string]any)
	if paramsMap["fps"] != float64(24) {
		t.Fatalf("parameters.fps = %v, want 24", paramsMap["fps"])
	}
	if paramsMap["return_last_frame"] != true {
		t.Fatalf("parameters.return_last_frame = %v, want true", paramsMap["return_last_frame"])
	}
	if paramsMap["watermark"] != false {
		t.Fatalf("parameters.watermark = %v, want false", paramsMap["watermark"])
	}

	// Verify object was uploaded and NOT prematurely deleted on ErrNativeTaskYielded.
	ossMu.Lock()
	uploadedBytes, stillPresent := ossObjects[wantObjectKey]
	ossMu.Unlock()
	if !stillPresent || !bytes.Equal(uploadedBytes, audioBytes) {
		t.Fatalf("uploaded OSS object %q missing or mismatched (present=%v len=%d)", wantObjectKey, stillPresent, len(uploadedBytes))
	}

	// (c) CleanupOwnedMedia MUST HEAD and DELETE the exact uploaded OSS object key.
	cleanupRes := host.CleanupOwnedMedia(baseCtx, capturedRecord, target, []nimillm.CloudVideoMediaReference{{
		ContentIndex: 1,
		Reference: nimillm.CapturedMediaReference{
			ArtifactID: "art-owned-audio-p15",
			MIMEType:   "audio/wav",
			SHA256:     audioSHA,
		},
	}}, audit)
	if cleanupRes.State != "deleted" || cleanupRes.Deleted != 1 || cleanupRes.Failed != 0 {
		t.Fatalf("CleanupOwnedMedia = %+v, want State=deleted Deleted=1", cleanupRes)
	}
	ossMu.Lock()
	_, stillThere := ossObjects[wantObjectKey]
	gotDeleted := append([]string(nil), deletedKeys...)
	ossMu.Unlock()
	if stillThere || len(gotDeleted) != 1 || gotDeleted[0] != wantObjectKey {
		t.Fatalf("CleanupOwnedMedia deleted keys = %v (stillPresent=%v), want [%q]", gotDeleted, stillThere, wantObjectKey)
	}
}
