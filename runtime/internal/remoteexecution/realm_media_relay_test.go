package remoteexecution

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	realmv1 "github.com/nimiplatform/nimi/runtime/gen/realm/v1"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/auditlog"
	"github.com/nimiplatform/nimi/runtime/internal/endpointsec"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"google.golang.org/grpc/codes"
)

type relayTestMedia struct {
	mediacustody.ResolvedMedia
	item mediacustody.CapturedInput
	body []byte
}

func (m relayTestMedia) ByRole(role mediacustody.Role) []mediacustody.CapturedInput {
	if role == m.item.Role {
		return []mediacustody.CapturedInput{m.item}
	}
	return nil
}
func (m relayTestMedia) Open(context.Context, mediacustody.CapturedInput) (io.ReadCloser, error) {
	return io.NopCloser(bytes.NewReader(m.body)), nil
}

type relayTestAccount struct {
	url   string
	calls []string
}

func (a *relayTestAccount) PrepareAIInputStaging(_ context.Context, _ string, in realmv1.PrepareAiInputStagingDto, admit func() error) (realmv1.PreparedAiInputsDto, error) {
	if err := admit(); err != nil {
		return realmv1.PreparedAiInputsDto{}, err
	}
	a.calls = append(a.calls, "prepare")
	return realmv1.PreparedAiInputsDto{Items: []realmv1.PreparedAiInputDto{{ContentIndex: in.Items[0].ContentIndex, LeaseId: "lease", UploadUrl: a.url}}}, nil
}
func (a *relayTestAccount) FinalizeAIInputStaging(_ context.Context, _ string, _ realmv1.AiInputLeaseSetDto, admit func() error) (realmv1.ReadyAiInputsDto, error) {
	if err := admit(); err != nil {
		return realmv1.ReadyAiInputsDto{}, err
	}
	a.calls = append(a.calls, "finalize")
	return realmv1.ReadyAiInputsDto{Items: []realmv1.ReadyAiInputDto{{LeaseId: "lease", DownloadUrl: "https://relay.example/ready"}}}, nil
}
func (a *relayTestAccount) ReleaseAIInputStaging(_ context.Context, _ string, _ realmv1.AiInputLeaseSetDto, admit func() error) (realmv1.ReleasedAiInputsDto, error) {
	if err := admit(); err != nil {
		return realmv1.ReleasedAiInputsDto{}, err
	}
	a.calls = append(a.calls, "release")
	return realmv1.ReleasedAiInputsDto{Items: []realmv1.ReleasedAiInputDto{{LeaseId: "lease", State: "deleted"}}}, nil
}

func TestRelayOnlyUsesCloudAndRecordsLeaseBeforePUT(t *testing.T) {
	body := []byte("owned bytes")
	media := relayTestMedia{body: body, item: mediacustody.CapturedInput{Role: mediacustody.RoleReference, MediaKind: mediacustody.MediaKindVideo, SourceKind: mediacustody.SourceKindArtifact, SizeBytes: int64(len(body)), MIMEType: "video/mp4", SHA256: fmt.Sprintf("%x", sha256.Sum256(body))}}
	journal := make(chan nimillm.StagedInputRecord, 3)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case first := <-journal:
			if first.PutComplete || first.StagingID != "lease" {
				t.Error("unexpected initial lease receipt")
			}
		default:
			t.Error("PUT preceded receipt")
		}
		got, err := io.ReadAll(r.Body)
		if err != nil || !bytes.Equal(got, body) || r.ContentLength != int64(len(body)) || r.Header.Get("Authorization") != "" {
			t.Error("unexpected R2 transfer")
		}
		w.WriteHeader(200)
	}))
	defer server.Close()
	client := &relayTestAccount{url: server.URL}
	host := &ProviderMediaHost{relay: client, allowLoopback: true}
	audit := MediaDispatchAudit{AccountID: "account", AppID: "app", JobID: "job", Route: runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD, RoutePolicy: runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY}
	surface := nimillm.NewDashScopeVideoDialect().Surface(nil)
	record := func(r nimillm.StagedInputRecord) error { journal <- r; return nil }
	_, _, err := host.prepareRelayInputs(context.Background(), audit, surface, media, record)
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED || len(client.calls) != 0 {
		t.Fatalf("LOCAL_ONLY escaped: %v %v", err, client.calls)
	}
	audit.RoutePolicy = runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_UNSPECIFIED
	urls, records, err := host.prepareRelayInputs(context.Background(), audit, surface, media, record)
	if err != nil || urls[0] != "https://relay.example/ready" || len(records) != 1 || !records[0].PutComplete {
		t.Fatalf("prepare failed: %v", err)
	}
	if res := host.CleanupRelayInputs(context.Background(), audit, records); res.State != "deleted" || res.Scope != "realm_relay" {
		t.Fatalf("release: %+v", res)
	}
}

func TestRelayPUTPreservesJobRejectionAfterPrepare(t *testing.T) {
	for _, tc := range []struct {
		name string
		deny error
		want runtimev1.ReasonCode
		puts int32
	}{
		{"slot tightened", grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED), runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED, 0},
		{"authority revoked", grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_APP_SCOPE_FORBIDDEN), runtimev1.ReasonCode_APP_SCOPE_FORBIDDEN, 0},
		{"connection lost", nil, runtimev1.ReasonCode_AI_MEDIA_STORAGE_UNAVAILABLE, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var puts atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
				puts.Add(1)
				panic(http.ErrAbortHandler)
			}))
			defer server.Close()
			account := &relayTestAccount{url: server.URL + "/upload?signature=private"}
			host := &ProviderMediaHost{relay: account, allowLoopback: true}
			body := []byte("owned bytes")
			media := relayTestMedia{body: body, item: mediacustody.CapturedInput{Role: mediacustody.RoleReference, MediaKind: mediacustody.MediaKindVideo, SourceKind: mediacustody.SourceKindArtifact, SizeBytes: int64(len(body)), MIMEType: "video/mp4"}}
			audit := MediaDispatchAudit{AccountID: "account", AppID: "app", JobID: "job", Route: runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD}
			var denied error
			ctx := nimillm.WithOutboundGate(t.Context(), func(_ context.Context, handoff func() error) error {
				if denied != nil {
					return denied
				}
				return handoff()
			})
			_, records, err := host.prepareRelayInputs(ctx, audit, nimillm.NewDashScopeVideoDialect().Surface(nil), media, func(nimillm.StagedInputRecord) error {
				denied = tc.deny
				return nil
			})
			if reason, _ := grpcerr.ExtractReasonCode(err); reason != tc.want || strings.Contains(err.Error(), "signature=private") || puts.Load() != tc.puts ||
				len(records) != 1 || records[0].PutComplete || strings.Join(account.calls, ",") != "prepare" {
				t.Fatalf("calls=%v puts=%d records=%v err=%v", account.calls, puts.Load(), records, err)
			}
		})
	}
}

func viduVisualTestHost(t *testing.T, endpoint, dialect, capability string) (*ProviderMediaHost, connector.ConnectorRecord, CloudDialectTarget, MediaDispatchAudit) {
	t.Helper()
	store := connector.NewConnectorStoreWithSecretStore(t.TempDir(), &trackingSecretStore{values: map[string]string{}})
	record, err := store.Create(connector.ConnectorRecord{
		Kind: runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED, OwnerType: runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_REALM_USER,
		OwnerID: "account", Provider: "vidu", Endpoint: endpoint, Status: runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE,
	}, "fixture-key")
	if err != nil {
		t.Fatal(err)
	}
	target := CloudDialectTarget{ProviderID: "vidu", Dialect: dialect, Capability: capability, ModelID: "selected"}
	audit := MediaDispatchAudit{AccountID: "account", AppID: "app", JobID: "job", Route: runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD, WireDialect: dialect, CapabilityContract: capability}
	return NewProviderMediaHost(store, nil, auditlog.New(32), true), record, target, audit
}

func TestViduUpscaleDeliversOwnedMP4ThroughRealmRelay(t *testing.T) {
	mp4 := []byte("\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isommp41")
	var uploaded, dispatched bool
	mux := http.NewServeMux()
	mux.HandleFunc("PUT /upload", func(w http.ResponseWriter, r *http.Request) {
		body, err := io.ReadAll(r.Body)
		uploaded = err == nil && bytes.Equal(body, mp4) && r.Header.Get("Authorization") == ""
		w.WriteHeader(http.StatusOK)
	})
	mux.HandleFunc("POST /ent/v2/upscale-new", func(w http.ResponseWriter, r *http.Request) {
		var request map[string]string
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			t.Error(err)
		}
		dispatched = request["video_url"] == "https://relay.example/ready" && request["upscale_resolution"] == "2K"
		http.Error(w, "fixture stops after submission evidence", http.StatusBadRequest)
	})
	server := httptest.NewServer(mux)
	defer server.Close()
	host, record, target, audit := viduVisualTestHost(t, server.URL, nimillm.ViduUpscaleDialectID, "video.upscale")
	account := &relayTestAccount{url: server.URL + "/upload"}
	host.SetAIInputRelay(account)
	media := relayTestMedia{body: mp4, item: mediacustody.CapturedInput{
		Role: mediacustody.RoleSource, MediaKind: mediacustody.MediaKindVideo, SourceKind: mediacustody.SourceKindArtifact,
		SizeBytes: int64(len(mp4)), MIMEType: "video/mp4", SHA256: fmt.Sprintf("%x", sha256.Sum256(mp4)),
	}}
	var staged []nimillm.StagedInputRecord
	var cleanup nimillm.InputCleanupResult
	ctx := nimillm.WithStagedInputRecorder(context.Background(), func(input nimillm.StagedInputRecord) error {
		staged = append(staged, input)
		return nil
	})
	ctx = WithInputCleanupObserver(ctx, func(result nimillm.InputCleanupResult) error {
		cleanup = result
		return nil
	})
	spec := &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_VideoUpscale{VideoUpscale: &runtimev1.MediaUpscaleScenarioSpec{TargetResolution: "2K"}}}
	_, err := host.ExecuteVisualJob(ctx, record, target, spec, media, audit)
	if err == nil || !uploaded || !dispatched || len(staged) != 3 || !staged[2].PutComplete ||
		cleanup.Scope != "realm_relay" || cleanup.State != "deleted" || strings.Join(account.calls, ",") != "prepare,finalize,release" {
		t.Fatalf("upload=%t dispatch=%t staging=%+v cleanup=%+v calls=%v err=%v", uploaded, dispatched, staged, cleanup, account.calls, err)
	}
	t.Log("owned MP4 was streamed to Realm Relay and its finalized URL reached Vidu; failed submission released the lease")
}

func TestViduFileUploadStreamsAndKeepsExpiryAfterSubmitFailure(t *testing.T) {
	const expiry = "2027-01-02T03:04:05Z"
	payload := bytes.Repeat([]byte("media"), 300_000)
	var uploaded, submitted bool
	mux := http.NewServeMux()
	mux.HandleFunc("POST /tools/v2/files/uploads", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]string{"id": "video-upload", "put_url": "https://" + r.Host + "/put"})
	})
	mux.HandleFunc("PUT /put", func(w http.ResponseWriter, r *http.Request) {
		digest := sha256.New()
		size, err := io.Copy(digest, r.Body)
		expected := sha256.Sum256(payload)
		uploaded = err == nil && size == int64(len(payload)) && r.ContentLength == size &&
			r.Header.Get("Authorization") == "" && bytes.Equal(digest.Sum(nil), expected[:])
		w.Header().Set("ETag", "`proof`")
	})
	mux.HandleFunc("PUT /tools/v2/files/uploads/video-upload/finish", func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"uri":"ssupload:?id=video-upload","expires_at":"` + expiry + `"}`))
	})
	mux.HandleFunc("POST /ent/s_editing/offline", func(w http.ResponseWriter, r *http.Request) {
		var body struct{ Video string }
		_ = json.NewDecoder(r.Body).Decode(&body)
		submitted = body.Video == "ssupload:?id=video-upload"
		http.Error(w, "fixture stops after submission evidence", http.StatusBadRequest)
	})
	server := httptest.NewTLSServer(mux)
	defer server.Close()
	roots := server.Client().Transport.(*http.Transport).TLSClientConfig.RootCAs
	transport := endpointsec.NewOutboundTransport(endpointsec.OutboundTransportOptions{AllowLoopback: true, TLSClientConfig: &tls.Config{RootCAs: roots}})
	host, record, target, audit := viduVisualTestHost(t, server.URL, nimillm.ViduTransformDialectID, "video.transform")
	media := relayTestMedia{body: payload, item: mediacustody.CapturedInput{
		Role: mediacustody.RoleSource, MediaKind: mediacustody.MediaKindVideo, SourceKind: mediacustody.SourceKindArtifact,
		SizeBytes: int64(len(payload)), MIMEType: "video/mp4", SHA256: fmt.Sprintf("%x", sha256.Sum256(payload)),
		Attributes: map[string]string{"content_index": "0"},
	}}
	var journal []nimillm.StagedInputRecord
	var cleanup nimillm.InputCleanupResult
	ctx := nimillm.WithStagedInputRecorder(nimillm.WithOutboundTransport(context.Background(), transport), func(input nimillm.StagedInputRecord) error {
		journal = append(journal, input)
		return nil
	})
	ctx = WithInputCleanupObserver(ctx, func(result nimillm.InputCleanupResult) error {
		cleanup = result
		return nil
	})
	spec := &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_VideoTransform{VideoTransform: &runtimev1.VideoTransformScenarioSpec{
		TransformKind: runtimev1.VideoTransformOperation_VIDEO_TRANSFORM_OPERATION_STYLE_TRANSFER, Instruction: "Painted",
	}}}
	_, err := host.ExecuteVisualJob(ctx, record, target, spec, media, audit)
	if err == nil || !uploaded || !submitted || len(journal) != 2 || journal[0].PutComplete || !journal[1].PutComplete ||
		!journal[1].ProviderManagedExpiry || journal[1].ExpiresAt != expiry || cleanup.State != "unconfirmed" {
		t.Fatalf("streamed=%t submitted=%t journal=%+v cleanup=%+v err=%v", uploaded, submitted, journal, cleanup, err)
	}
	t.Log("provider staging completion and reported expiry survived a failed generation submission")
}

func TestViduVoiceCloneRecordsStagingReceiptAndExpiry(t *testing.T) {
	const expiry = "2027-02-03T04:05:06Z"
	wav := []byte("RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00\x80\x3e\x00\x00\x00\x7d\x00\x00\x02\x00\x10\x00data\x00\x00\x00\x00")
	var uploaded, recordedBeforePut bool
	var journal []nimillm.StagedInputRecord
	mux := http.NewServeMux()
	mux.HandleFunc("POST /tools/v2/files/uploads", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]string{"id": "voice-upload", "put_url": "https://" + r.Host + "/put"})
	})
	mux.HandleFunc("PUT /put", func(w http.ResponseWriter, r *http.Request) {
		recordedBeforePut = len(journal) == 1 && !journal[0].PutComplete && journal[0].StagingID == "voice-upload"
		body, err := io.ReadAll(r.Body)
		uploaded = err == nil && bytes.Equal(body, wav) && r.Header.Get("Authorization") == ""
		w.Header().Set("ETag", `"voice-etag"`)
	})
	mux.HandleFunc("PUT /tools/v2/files/uploads/voice-upload/finish", func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"uri":"ssupload:?id=voice-upload","expires_at":"` + expiry + `"}`))
	})
	mux.HandleFunc("POST /ent/v2/audio-clone", func(w http.ResponseWriter, r *http.Request) {
		var request struct {
			VoiceID string `json:"voice_id"`
			Text    string `json:"text"`
		}
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil || request.Text == "" {
			http.Error(w, "fixture stops after voice clone upload", http.StatusBadRequest)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]string{"voice_id": request.VoiceID, "state": "success"})
	})
	server := httptest.NewTLSServer(mux)
	defer server.Close()
	roots := server.Client().Transport.(*http.Transport).TLSClientConfig.RootCAs
	transport := endpointsec.NewOutboundTransport(endpointsec.OutboundTransportOptions{AllowLoopback: true, TLSClientConfig: &tls.Config{RootCAs: roots}})
	host, record, target, audit := viduVisualTestHost(t, server.URL, "vidu.voice", "voice.create")
	media := relayTestMedia{body: wav, item: mediacustody.CapturedInput{
		Role: mediacustody.RoleReference, MediaKind: mediacustody.MediaKindAudio, SourceKind: mediacustody.SourceKindArtifact,
		SizeBytes: int64(len(wav)), MIMEType: "audio/wav", SHA256: fmt.Sprintf("%x", sha256.Sum256(wav)),
		Attributes: map[string]string{"content_index": "0"},
	}}
	var cleanup nimillm.InputCleanupResult
	ctx := nimillm.WithStagedInputRecorder(nimillm.WithOutboundTransport(context.Background(), transport), func(input nimillm.StagedInputRecord) error {
		journal = append(journal, input)
		return nil
	})
	ctx = WithInputCleanupObserver(ctx, func(result nimillm.InputCleanupResult) error {
		cleanup = result
		return nil
	})
	_, err := host.ExecuteVoiceWorkflow(ctx, record, target, &nimillm.VoiceCreateRequest{WorkflowKind: nimillm.VoiceWorkflowReferenceAudio}, media, audit)
	if err == nil || !recordedBeforePut || !uploaded || len(journal) != 2 || !journal[1].PutComplete ||
		!journal[1].ProviderManagedExpiry || journal[1].ExpiresAt != expiry || cleanup.Scope != "provider_upload" || cleanup.State != "unconfirmed" {
		t.Fatalf("beforePut=%t uploaded=%t journal=%+v cleanup=%+v err=%v", recordedBeforePut, uploaded, journal, cleanup, err)
	}

	journal = nil
	persistErr := errors.New("could not persist input cleanup")
	ctx = WithInputCleanupObserver(ctx, func(nimillm.InputCleanupResult) error { return persistErr })
	result, err := host.ExecuteVoiceWorkflow(ctx, record, target, &nimillm.VoiceCreateRequest{
		WorkflowKind: nimillm.VoiceWorkflowReferenceAudio,
		PreviewText:  "confirm creation",
	}, media, audit)
	if !errors.Is(err, persistErr) || !strings.HasPrefix(result.ProviderVoiceRef, "vidu-offline:") {
		t.Fatalf("created handle must remain available for cleanup: result=%+v err=%v", result, err)
	}
}
