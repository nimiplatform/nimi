package comfyui

import (
	"bytes"
	"context"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
)

func testV2Endpoint(baseURL, token string) externalexec.ResolvedEndpoint {
	authKind := externalexec.AuthNone
	if token != "" {
		authKind = externalexec.AuthBearerToken
	}
	return externalexec.ResolvedEndpoint{
		ExecutorID:  "exec-comfy-v2",
		AdapterKind: externalexec.AdapterComfyAPIV2,
		Locality:    externalexec.LocalitySameHost,
		BaseURL:     baseURL,
		AuthKind:    authKind,
		BearerToken: token,
		Generation:  1,
	}
}

func TestV2Adapter_CheckEndpointAndDiscoverTargets(t *testing.T) {
	var gotAuth string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
		if r.URL.Path == "/api/v2/health" {
			if gotAuth != "Bearer v2-health-token" {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"status":"ok","version":"2.1.0"}`))
			return
		}
		http.NotFound(w, r)
	}))
	defer srv.Close()

	adapter := NewV2Adapter()
	if adapter.Kind() != externalexec.AdapterComfyAPIV2 {
		t.Fatalf("Kind() = %q, want %q", adapter.Kind(), externalexec.AdapterComfyAPIV2)
	}

	epOK := testV2Endpoint(srv.URL, "v2-health-token")
	health, err := adapter.CheckEndpoint(context.Background(), epOK)
	if err != nil {
		t.Fatalf("CheckEndpoint: %v", err)
	}
	if !health.OK || health.ServerVersion != "2.1.0" {
		t.Fatalf("unexpected health: %+v", health)
	}

	targets, err := adapter.DiscoverTargets(context.Background(), epOK, "")
	if err != nil {
		t.Fatalf("DiscoverTargets: %v", err)
	}
	if len(targets) != 0 {
		t.Fatalf("DiscoverTargets len = %d, want 0", len(targets))
	}

	epBad := testV2Endpoint(srv.URL, "wrong-secret-token")
	badHealth, err := adapter.CheckEndpoint(context.Background(), epBad)
	if err != nil {
		t.Fatalf("CheckEndpoint(401) err = %v", err)
	}
	if badHealth.OK || badHealth.ReasonCode != runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED {
		t.Fatalf("expected AI_PROVIDER_AUTH_FAILED, got %+v", badHealth)
	}
	if strings.Contains(badHealth.Detail, "wrong-secret-token") || strings.Contains(badHealth.Detail, "127.0.0.1") {
		t.Fatalf("health detail leaked secret or host: %q", badHealth.Detail)
	}

	// Non-JSON HTML 200 OK must not report OK: true.
	htmlSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		_, _ = w.Write([]byte("<html><body>wrong service</body></html>"))
	}))
	defer htmlSrv.Close()
	htmlHealth, err := adapter.CheckEndpoint(context.Background(), testV2Endpoint(htmlSrv.URL, ""))
	if err != nil {
		t.Fatalf("CheckEndpoint(html) err = %v", err)
	}
	if htmlHealth.OK || htmlHealth.ReasonCode != runtimev1.ReasonCode_AI_OUTPUT_INVALID {
		t.Fatalf("expected OK=false + AI_OUTPUT_INVALID for HTML 200, got %+v", htmlHealth)
	}
}

func TestV2Adapter_V07_EndToEndAssetsJobsNoTopLevelInputs_SSEAndHTTPSRedirectStripsBearer(t *testing.T) {
	const bearerToken = "comfy-cloud-secret-bearer-token"

	var (
		mu                   sync.Mutex
		events               []string
		storageAuthHeader    string
		storageHits          atomic.Int32
		originDownloadAuth   string
		gotAssetAuth         string
		gotAssetBytes        []byte
		gotJobsAuth          string
		gotIdempotencyHeader string
		gotJobsBodyRaw       []byte
		statusCalls          atomic.Int32
	)
	record := func(ev string) {
		mu.Lock()
		events = append(events, ev)
		mu.Unlock()
	}

	signedStorage := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		storageHits.Add(1)
		mu.Lock()
		storageAuthHeader = r.Header.Get("Authorization")
		mu.Unlock()
		if r.URL.Path != "/signed/result-001.png" || r.URL.Query().Get("sig") != "signed-token-xyz" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "image/png")
		_, _ = w.Write(testPNGPayload)
	}))
	defer signedStorage.Close()

	var v2Origin *httptest.Server
	v2Origin = httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/api/v2/assets":
			mu.Lock()
			gotAssetAuth = r.Header.Get("Authorization")
			mu.Unlock()
			if err := r.ParseMultipartForm(10 << 20); err != nil {
				http.Error(w, err.Error(), http.StatusBadRequest)
				return
			}
			if r.FormValue("content_type") != "image/png" || r.FormValue("file_path") == "" {
				t.Error("missing v2 multipart asset metadata")
			}
			file, _, err := r.FormFile("file")
			if err != nil {
				http.Error(w, err.Error(), http.StatusBadRequest)
				return
			}
			data, _ := io.ReadAll(file)
			_ = file.Close()
			mu.Lock()
			gotAssetBytes = data
			mu.Unlock()
			record("upload_asset")
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusCreated)
			_, _ = w.Write([]byte(`{"id":"asset-v2-42","content_type":"image/png"}`))

		case r.Method == http.MethodPost && r.URL.Path == "/api/v2/jobs":
			body, _ := io.ReadAll(r.Body)
			mu.Lock()
			gotJobsAuth = r.Header.Get("Authorization")
			gotIdempotencyHeader = r.Header.Get("Idempotency-Key")
			gotJobsBodyRaw = body
			mu.Unlock()
			record("post_jobs")
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusCreated)
			_, _ = w.Write([]byte(`{"id":"v2-job-100","status":"pending"}`))

		case r.Method == http.MethodGet && r.URL.Path == "/api/v2/jobs/v2-job-100":
			n := statusCalls.Add(1)
			w.Header().Set("Content-Type", "application/json")
			if n == 1 {
				_, _ = w.Write([]byte(`{"id":"v2-job-100","status":"running","progress":{"value":0.5,"nodes_done":1,"nodes_total":2,"current_node":"3","step":1,"steps":2}}`))
				return
			}
			// Return relative download URL on origin that 302-redirects to signed HTTPS object storage.
			_, _ = w.Write([]byte(`{
				"id": "v2-job-100",
				"status": "succeeded",
                "outputs": [{"node_id":"9","type":"image","name":"result-001.png","url":"/api/v2/outputs/out-1"}]
            }`))

		case r.Method == http.MethodGet && r.URL.Path == "/api/v2/jobs/v2-job-100/events":
			w.Header().Set("Content-Type", "text/event-stream")
			flusher, _ := w.(http.Flusher)
			_, _ = fmt.Fprint(w, "event: progress\ndata: {\"value\":0.9,\"current_node\":\"3\",\"step\":2,\"steps\":2}\n\n")
			if flusher != nil {
				flusher.Flush()
			}
			_, _ = fmt.Fprint(w, "event: status\ndata: {\"status\":\"succeeded\"}\n\n")
			if flusher != nil {
				flusher.Flush()
			}

		case r.Method == http.MethodGet && r.URL.Path == "/api/v2/outputs/out-1":
			mu.Lock()
			originDownloadAuth = r.Header.Get("Authorization")
			mu.Unlock()
			http.Redirect(w, r, signedStorage.URL+"/signed/result-001.png?sig=signed-token-xyz", http.StatusFound)

		default:
			http.NotFound(w, r)
		}
	}))
	defer v2Origin.Close()

	pool := x509.NewCertPool()
	pool.AddCert(v2Origin.Certificate())
	pool.AddCert(signedStorage.Certificate())

	tpl := sampleImageToImageTemplate()
	frozen, err := BuildFrozenGraph(tpl, []string{aicapabilities.FeatureInputImage}, ParameterValues{
		"prompt": "cyberpunk skyline",
		"seed":   int64(9007199254740993),
	}, InjectOptions{RequireInputImage: true})
	if err != nil {
		t.Fatalf("BuildFrozenGraph: %v", err)
	}

	cap := &externalexec.MediaJobCapture{
		JobID:               "job-v07-1",
		IdempotencyKey:      "idem-v07-unique-1",
		TargetID:            "t-i2i-v2",
		CapabilityContract:  aicapabilities.ImageGenerate,
		FrozenAPIPromptJSON: frozen.FrozenAPIPromptJSON,
		RequiredNodeClasses: frozen.RequiredNodeClasses,
		InputBindings:       tpl.InputBindings,
		OutputBindings:      tpl.OutputBindings,
		ResolvedSeed:        frozen.ResolvedSeed,
		InputArtifacts: []externalexec.InputArtifactRef{
			{LogicalField: "reference.image.0", ArtifactID: "art-ref-v2", MimeType: "image/png"},
		},
		OpenInputArtifact: func(_ context.Context, artifactID string) (io.ReadCloser, string, int64, error) {
			return io.NopCloser(bytes.NewReader(testPNGPayload)), "image/png", int64(len(testPNGPayload)), nil
		},
		OnDispatchPossible: func() error {
			record("dispatch_possible")
			return nil
		},
		OnReceiptAccepted: func(r externalexec.ExternalJobReceipt) error {
			record("receipt_accepted:" + r.RemoteJobID)
			return nil
		},
	}

	adapter := NewV2AdapterWithOptions(V2Options{
		ClientOptions: externalexec.ClientOptions{RootCAs: pool},
		PollInterval:  15 * time.Millisecond,
	})
	ep := testV2Endpoint(v2Origin.URL, bearerToken)

	receipt, err := adapter.SubmitMediaJob(context.Background(), ep, cap)
	if err != nil {
		t.Fatalf("SubmitMediaJob: %v", err)
	}
	if receipt.RemoteJobID != "v2-job-100" || receipt.IdempotencyKey != "idem-v07-unique-1" || receipt.SubmissionOutcome != runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_ACCEPTED {
		t.Fatalf("unexpected receipt: %+v", receipt)
	}

	mu.Lock()
	gotEvents := append([]string(nil), events...)
	jobsBody := append([]byte(nil), gotJobsBodyRaw...)
	mu.Unlock()

	wantEvents := []string{"upload_asset", "dispatch_possible", "post_jobs", "receipt_accepted:v2-job-100"}
	if !reflect.DeepEqual(gotEvents, wantEvents) {
		t.Fatalf("event order = %v, want %v", gotEvents, wantEvents)
	}
	if gotAssetAuth != "Bearer "+bearerToken || gotJobsAuth != "Bearer "+bearerToken {
		t.Fatalf("expected Bearer auth on v2 origin requests: assets=%q jobs=%q", gotAssetAuth, gotJobsAuth)
	}
	if !bytes.Equal(gotAssetBytes, testPNGPayload) {
		t.Fatalf("uploaded asset bytes mismatch")
	}
	if gotIdempotencyHeader != "idem-v07-unique-1" {
		t.Fatalf("Idempotency-Key header = %q, want idem-v07-unique-1", gotIdempotencyHeader)
	}

	// Assert POST /api/v2/jobs JSON has ONLY "workflow" and STRICTLY NO top-level "inputs"!
	var topLevel map[string]json.RawMessage
	if err := json.Unmarshal(jobsBody, &topLevel); err != nil {
		t.Fatalf("unmarshal jobs body: %v", err)
	}
	if _, hasInputs := topLevel["inputs"]; hasInputs {
		t.Fatalf("FORBIDDEN: POST /api/v2/jobs payload must NEVER contain top-level inputs key: %s", string(jobsBody))
	}
	workflowRaw, hasWorkflow := topLevel["workflow"]
	if !hasWorkflow {
		t.Fatalf("POST /api/v2/jobs payload missing workflow key: %s", string(jobsBody))
	}
	if gotLoadImg := decodeNodeInput(t, string(workflowRaw), "10", "image"); !reflect.DeepEqual(gotLoadImg, map[string]any{"__type": "core/ASSET", "info": map[string]any{"id": "asset-v2-42"}}) {
		t.Fatalf("injected asset ref = %v, want asset-v2-42", gotLoadImg)
	}
	if !strings.Contains(string(workflowRaw), `"seed":9007199254740993`) {
		t.Fatalf("64-bit seed corrupted in v2 workflow body: %s", string(workflowRaw))
	}

	// Observe with SSE progress + authoritative GET /api/v2/jobs/{id}.
	var progressUpdates []externalexec.ExternalJobProgress
	obs, err := adapter.ObserveMediaJob(context.Background(), ep, cap, receipt, func(p externalexec.ExternalJobProgress) {
		progressUpdates = append(progressUpdates, p)
	})
	if err != nil {
		t.Fatalf("ObserveMediaJob: %v", err)
	}
	if obs.State != externalexec.ExternalJobStateCompleted || len(obs.Outputs) != 1 {
		t.Fatalf("unexpected observation: %+v", obs)
	}
	if statusCalls.Load() < 2 {
		t.Fatalf("expected authoritative GET /api/v2/jobs/{id} confirmation after SSE, got %d calls", statusCalls.Load())
	}
	if len(progressUpdates) < 2 {
		t.Fatalf("expected SSE + status progress callbacks, got %+v", progressUpdates)
	}

	// Collect artifacts across 302 HTTPS redirect and verify Bearer header is STRIPPED!
	var savedBytes []byte
	sink := externalexec.ArtifactSinkFunc(func(_ context.Context, slot, mime string, body io.Reader, _ int64) (externalexec.CollectedArtifact, error) {
		b, err := io.ReadAll(body)
		savedBytes = b
		return externalexec.CollectedArtifact{ArtifactID: "art-v2-out", OutputSlot: slot, MimeType: mime, SizeBytes: int64(len(b))}, err
	})
	collected, err := adapter.CollectMediaArtifacts(context.Background(), ep, cap, obs, sink)
	if err != nil {
		t.Fatalf("CollectMediaArtifacts across 302 HTTPS redirect: %v", err)
	}
	if len(collected) != 1 || collected[0].MimeType != "image/png" || !bytes.Equal(savedBytes, testPNGPayload) {
		t.Fatalf("unexpected collected artifacts: %+v", collected)
	}
	if storageHits.Load() != 1 {
		t.Fatalf("expected 1 hit to signed storage, got %d", storageHits.Load())
	}
	if originDownloadAuth != "Bearer "+bearerToken {
		t.Fatalf("origin download request missing Bearer token: %q", originDownloadAuth)
	}
	if storageAuthHeader != "" {
		t.Fatalf("SECURITY VIOLATION: 302 redirect leaked Authorization header to signed storage: %q", storageAuthHeader)
	}
}

func TestV2Adapter_V07_RejectsNonHTTPSRedirect(t *testing.T) {
	var insecureHits atomic.Int32
	insecureStorage := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		insecureHits.Add(1)
		_, _ = w.Write(testPNGPayload)
	}))
	defer insecureStorage.Close()

	v2Origin := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v2/outputs/insecure":
			http.Redirect(w, r, insecureStorage.URL+"/plain.png", http.StatusFound)
		case "/api/v2/outputs/metadata":
			http.Redirect(w, r, "https://169.254.169.254/latest/meta-data", http.StatusFound)
		default:
			http.NotFound(w, r)
		}
	}))
	defer v2Origin.Close()

	pool := x509.NewCertPool()
	pool.AddCert(v2Origin.Certificate())

	adapter := NewV2AdapterWithOptions(V2Options{
		ClientOptions: externalexec.ClientOptions{RootCAs: pool},
	})
	tpl := sampleTextToImageTemplate()
	cap := &externalexec.MediaJobCapture{
		JobID:               "job-v07-bad-redir",
		FrozenAPIPromptJSON: tpl.APIPromptJSON,
		OutputBindings:      tpl.OutputBindings,
	}
	ep := testV2Endpoint(v2Origin.URL, "secret-token")

	sink := externalexec.ArtifactSinkFunc(func(context.Context, string, string, io.Reader, int64) (externalexec.CollectedArtifact, error) {
		t.Fatalf("ArtifactSink must not be called on rejected redirect")
		return externalexec.CollectedArtifact{}, nil
	})

	for _, path := range []string{"/api/v2/outputs/insecure", "/api/v2/outputs/metadata"} {
		t.Run(path, func(t *testing.T) {
			obs := externalexec.ExternalJobObservation{
				State: externalexec.ExternalJobStateCompleted,
				Outputs: []externalexec.ExternalOutputLocator{
					{OutputSlot: "result_image", NodeID: "9", OutputKey: "images", DownloadURL: v2Origin.URL + path},
				},
			}
			_, err := adapter.CollectMediaArtifacts(context.Background(), ep, cap, obs, sink)
			if !errors.Is(err, externalexec.ErrRedirectPolicyRejected) {
				t.Fatalf("path %s: expected ErrRedirectPolicyRejected, got %v", path, err)
			}
			if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN {
				t.Fatalf("path %s: reason = %v (ok=%v), want AI_PROVIDER_ENDPOINT_FORBIDDEN", path, reason, ok)
			}
			// Assert raw destination URLs / IPs are stripped from err.Error() and unwrapped causes.
			for cur := err; cur != nil; cur = errors.Unwrap(cur) {
				msg := cur.Error()
				for _, forbidden := range []string{"169.254.169.254", "127.0.0.1", insecureStorage.URL, v2Origin.URL} {
					if strings.Contains(msg, forbidden) {
						t.Fatalf("path %s: redirect error leaked %q in %q", path, forbidden, msg)
					}
				}
			}
		})
	}
	if insecureHits.Load() != 0 {
		t.Fatalf("insecure HTTP redirect target must NEVER be dialed, got %d hits", insecureHits.Load())
	}
}

func TestV2Adapter_V07_LostReceiptAnd422IdempotencyKeyReuse_NeverReplaysOrMintsNewKey(t *testing.T) {
	cases := []struct {
		name             string
		handler          func(w http.ResponseWriter, r *http.Request)
		wantOutcome      runtimev1.ScenarioJobSubmissionOutcome
		wantUnknownErr   bool
		wantIdemReuseErr bool
		wantReason       runtimev1.ReasonCode
		requestTimeout   time.Duration
	}{
		{
			name: "dropped_connection_eof",
			handler: func(w http.ResponseWriter, r *http.Request) {
				conn, _, err := w.(http.Hijacker).Hijack()
				if err == nil {
					_ = conn.Close()
				}
			},
			wantOutcome:    runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_UNKNOWN,
			wantUnknownErr: true,
			wantReason:     runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE,
		},
		{
			name: "truncated_response_body",
			handler: func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				w.Header().Set("Content-Length", "100")
				_, _ = fmt.Fprint(w, `{"id":"job-trunc`)
			},
			wantOutcome:    runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_UNKNOWN,
			wantUnknownErr: true,
			wantReason:     runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE,
		},
		{
			name: "transport_timeout_after_send",
			handler: func(w http.ResponseWriter, r *http.Request) {
				time.Sleep(150 * time.Millisecond)
			},
			requestTimeout: 35 * time.Millisecond,
			wantOutcome:    runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_UNKNOWN,
			wantUnknownErr: true,
			wantReason:     runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT,
		},
		{
			name: "http_422_idempotency_key_reuse",
			handler: func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusUnprocessableEntity)
				_, _ = w.Write([]byte(`{"error":{"code":"idempotency_key_reuse","message":"Idempotency-Key was already used"}}`))
			},
			wantOutcome:      runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_UNKNOWN,
			wantUnknownErr:   true,
			wantIdemReuseErr: true,
			wantReason:       runtimev1.ReasonCode_AI_MEDIA_IDEMPOTENCY_CONFLICT,
		},
		{
			name: "http_422_non_idempotency_explicit_rejection",
			handler: func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusUnprocessableEntity)
				_, _ = w.Write([]byte(`{"error":{"code":"invalid_workflow","message":"missing node"}}`))
			},
			wantOutcome:    runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_REJECTED,
			wantUnknownErr: false,
			wantReason:     runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var postCount atomic.Int32
			var seenKeys []string
			var mu sync.Mutex

			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method == http.MethodPost && r.URL.Path == "/api/v2/jobs" {
					postCount.Add(1)
					mu.Lock()
					seenKeys = append(seenKeys, r.Header.Get("Idempotency-Key"))
					mu.Unlock()
					_, _ = io.Copy(io.Discard, r.Body)
					tc.handler(w, r)
					return
				}
				http.NotFound(w, r)
			}))
			defer srv.Close()

			tpl := sampleTextToImageTemplate()
			dispatchMarked := false
			cap := &externalexec.MediaJobCapture{
				JobID:               "job-anti-replay-" + tc.name,
				IdempotencyKey:      "fixed-idem-key-001",
				TargetID:            "t-v2",
				CapabilityContract:  aicapabilities.ImageGenerate,
				FrozenAPIPromptJSON: tpl.APIPromptJSON,
				InputBindings:       tpl.InputBindings,
				OutputBindings:      tpl.OutputBindings,
				OnDispatchPossible: func() error {
					dispatchMarked = true
					return nil
				},
			}

			adapter := NewV2AdapterWithOptions(V2Options{
				RequestTimeout: tc.requestTimeout,
			})
			receipt, err := adapter.SubmitMediaJob(context.Background(), testV2Endpoint(srv.URL, "secret-v2-tok"), cap)
			if err == nil {
				t.Fatalf("expected error for %s", tc.name)
			}
			if !dispatchMarked {
				t.Fatalf("OnDispatchPossible must be called before POST /api/v2/jobs")
			}
			if postCount.Load() != 1 {
				t.Fatalf("POST /api/v2/jobs called %d times, want strictly 1 (no replay!)", postCount.Load())
			}
			mu.Lock()
			keys := append([]string(nil), seenKeys...)
			mu.Unlock()
			if !reflect.DeepEqual(keys, []string{"fixed-idem-key-001"}) {
				t.Fatalf("Idempotency-Key sequence = %v, want [fixed-idem-key-001]", keys)
			}
			if receipt.SubmissionOutcome != tc.wantOutcome {
				t.Fatalf("SubmissionOutcome = %v, want %v", receipt.SubmissionOutcome, tc.wantOutcome)
			}
			if receipt.IdempotencyKey != "fixed-idem-key-001" {
				t.Fatalf("receipt.IdempotencyKey = %q, want fixed-idem-key-001", receipt.IdempotencyKey)
			}
			if IsSubmissionOutcomeUnknown(err) != tc.wantUnknownErr {
				t.Fatalf("IsSubmissionOutcomeUnknown = %v, want %v (err=%v)", IsSubmissionOutcomeUnknown(err), tc.wantUnknownErr, err)
			}
			if tc.wantUnknownErr && receipt.ObservationIssue == nil {
				t.Fatalf("expected non-nil receipt.ObservationIssue for UNKNOWN submission outcome")
			}
			if errors.Is(err, ErrIdempotencyKeyReuse) != tc.wantIdemReuseErr {
				t.Fatalf("errors.Is(ErrIdempotencyKeyReuse) = %v, want %v", errors.Is(err, ErrIdempotencyKeyReuse), tc.wantIdemReuseErr)
			}
			if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != tc.wantReason {
				t.Fatalf("reason = %v (ok=%v), want %v", reason, ok, tc.wantReason)
			}
			if strings.Contains(err.Error(), "secret-v2-tok") || strings.Contains(receipt.Detail, "secret-v2-tok") {
				t.Fatalf("error/detail leaked Bearer token")
			}
		})
	}
}

func TestV2Adapter_V07_CancelInputImageRejectionAndOutputShapes(t *testing.T) {
	t.Run("cancel_confirmed_and_409_unconfirmed_and_missing_id", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch r.URL.Path {
			case "/api/v2/jobs/job-ok/cancel":
				_, _ = w.Write([]byte(`{"id":"job-ok","status":"canceled"}`))
			case "/api/v2/jobs/job-cancelled/cancel":
				_, _ = w.Write([]byte(`{"id":"job-cancelled","status":"cancelled"}`))
			case "/api/v2/jobs/job-unknown/cancel":
				w.WriteHeader(http.StatusNoContent)
			case "/api/v2/jobs/job-stopping/cancel":
				_, _ = w.Write([]byte(`{"id":"job-stopping","status":"canceling"}`))
			case "/api/v2/jobs/job-done/cancel":
				w.WriteHeader(http.StatusConflict)
			default:
				http.NotFound(w, r)
			}
		}))
		defer srv.Close()

		adapter := NewV2Adapter()
		ep := testV2Endpoint(srv.URL, "tok")

		outOK, err := adapter.CancelMediaJob(context.Background(), ep, nil, externalexec.ExternalJobReceipt{RemoteJobID: "job-ok"})
		if err != nil || outOK.StopOutcome != runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_CONFIRMED {
			t.Fatalf("cancel confirmed: out=%+v err=%v", outOK, err)
		}

		alternate, err := adapter.CancelMediaJob(t.Context(), ep, nil, externalexec.ExternalJobReceipt{RemoteJobID: "job-cancelled"})
		if err != nil || alternate.StopOutcome != runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_CONFIRMED {
			t.Fatalf("alternate cancel spelling: %+v, %v", alternate, err)
		}
		empty, err := adapter.CancelMediaJob(t.Context(), ep, nil, externalexec.ExternalJobReceipt{RemoteJobID: "job-unknown"})
		if err != nil || empty.StopOutcome != runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_UNCONFIRMED {
			t.Fatalf("no status is not evidence of cancellation: %+v, %v", empty, err)
		}
		stopping, err := adapter.CancelMediaJob(context.Background(), ep, nil, externalexec.ExternalJobReceipt{RemoteJobID: "job-stopping"})
		if err != nil || stopping.StopOutcome != runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_UNCONFIRMED {
			t.Fatalf("canceling is not stopped: %+v, %v", stopping, err)
		}
		outConflict, err := adapter.CancelMediaJob(context.Background(), ep, nil, externalexec.ExternalJobReceipt{RemoteJobID: "job-done"})
		if err != nil || outConflict.StopOutcome != runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_UNCONFIRMED {
			t.Fatalf("cancel conflict: out=%+v err=%v", outConflict, err)
		}

		outNoID, err := adapter.CancelMediaJob(context.Background(), ep, nil, externalexec.ExternalJobReceipt{
			SubmissionOutcome: runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_UNKNOWN,
		})
		if err != nil || outNoID.StopOutcome != runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_UNCONFIRMED {
			t.Fatalf("cancel without remote id: out=%+v err=%v", outNoID, err)
		}
	})

	t.Run("rejects_input_image_before_dispatch_when_target_lacks_binding", func(t *testing.T) {
		var anyHTTP atomic.Int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			anyHTTP.Add(1)
			http.NotFound(w, r)
		}))
		defer srv.Close()

		tpl := sampleTextToImageTemplate()
		cap := &externalexec.MediaJobCapture{
			JobID:               "job-v2-reject-img",
			IdempotencyKey:      "idem-no-dispatch",
			FrozenAPIPromptJSON: tpl.APIPromptJSON,
			InputBindings:       tpl.InputBindings,
			OutputBindings:      tpl.OutputBindings,
			InputArtifacts: []externalexec.InputArtifactRef{
				{LogicalField: "reference.image.0", ArtifactID: "art-1"},
			},
			OpenInputArtifact: func(context.Context, string) (io.ReadCloser, string, int64, error) {
				t.Fatalf("OpenInputArtifact must not be called")
				return nil, "", 0, nil
			},
		}

		adapter := NewV2Adapter()
		receipt, err := adapter.SubmitMediaJob(context.Background(), testV2Endpoint(srv.URL, "tok"), cap)
		if err == nil || receipt.SubmissionOutcome != runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_NOT_DISPATCHED {
			t.Fatalf("expected NOT_DISPATCHED error, got receipt=%+v err=%v", receipt, err)
		}
		if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED {
			t.Fatalf("reason = %v (ok=%v), want AI_MEDIA_OPTION_UNSUPPORTED", reason, ok)
		}
		if anyHTTP.Load() != 0 {
			t.Fatalf("expected 0 HTTP calls before rejection, got %d", anyHTTP.Load())
		}
	})

	t.Run("bound_image_outputs_and_empty_output_failure", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch r.URL.Path {
			case "/api/v2/jobs/job-arr":
				_, _ = w.Write([]byte(`{"id":"job-arr","status":"succeeded","outputs":[{"node_id":"other","type":"image","url":"/unrelated"},{"node_id":"9","type":"image","name":"img.png","url":"/api/v2/assets/ast-99/content"}]}`))
			case "/api/v2/jobs/job-expired":
				_, _ = fmt.Fprint(w, `{"id":"job-expired","status":"expired"}`)
			case "/api/v2/jobs/job-empty":
				_, _ = w.Write([]byte(`{"id":"job-empty","status":"succeeded","outputs":[]}`))
			default:
				http.NotFound(w, r)
			}
		}))
		defer srv.Close()

		tpl := sampleTextToImageTemplate()
		cap := &externalexec.MediaJobCapture{
			JobID:               "job-shapes",
			FrozenAPIPromptJSON: tpl.APIPromptJSON,
			OutputBindings:      tpl.OutputBindings,
		}
		adapter := NewV2AdapterWithOptions(V2Options{DisableSSE: true})
		ep := testV2Endpoint(srv.URL, "tok")

		obsArr, err := adapter.ObserveMediaJob(context.Background(), ep, cap, externalexec.ExternalJobReceipt{RemoteJobID: "job-arr"}, nil)
		if err != nil || obsArr.State != externalexec.ExternalJobStateCompleted || len(obsArr.Outputs) != 1 {
			t.Fatalf("node-array shape failed: obs=%+v err=%v", obsArr, err)
		}
		if !strings.HasSuffix(obsArr.Outputs[0].DownloadURL, "/api/v2/assets/ast-99/content") {
			t.Fatalf("unexpected asset fallback URL: %q", obsArr.Outputs[0].DownloadURL)
		}

		expired, err := adapter.ObserveMediaJob(context.Background(), ep, cap, externalexec.ExternalJobReceipt{RemoteJobID: "job-expired"}, nil)
		if err != nil || expired.State != externalexec.ExternalJobStateExpired || expired.ReasonCode != runtimev1.ReasonCode_AI_PROVIDER_TASK_EXPIRED {
			t.Fatalf("expired job: %+v, %v", expired, err)
		}
		obsEmpty, err := adapter.ObserveMediaJob(context.Background(), ep, cap, externalexec.ExternalJobReceipt{RemoteJobID: "job-empty"}, nil)
		if err != nil {
			t.Fatalf("ObserveMediaJob(empty): %v", err)
		}
		if obsEmpty.State != externalexec.ExternalJobStateFailed || obsEmpty.ReasonCode != runtimev1.ReasonCode_AI_OUTPUT_INVALID {
			t.Fatalf("expected Failed + AI_OUTPUT_INVALID for empty v2 output, got %+v", obsEmpty)
		}
	})
}

func TestV2Adapter_VideoGenerateOutputsAndRedirectValidation(t *testing.T) {
	mp4Bytes := validMP4VideoBytes()
	animWebpBytes := buildTestAnimatedWebP(t, 2, false)

	var storageAuth string
	signedStorage := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		storageAuth = r.Header.Get("Authorization")
		switch r.URL.Path {
		case "/signed/clip.mp4":
			w.Header().Set("Content-Type", "video/mp4")
			_, _ = w.Write(mp4Bytes)
		case "/signed/anim.webp":
			w.Header().Set("Content-Type", "image/webp")
			_, _ = w.Write(animWebpBytes)
		case "/signed/fake.mp4":
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(testPNGPayload)
		default:
			http.NotFound(w, r)
		}
	}))
	defer signedStorage.Close()

	v2Origin := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v2/jobs/job-vid-mp4":
			_, _ = w.Write([]byte(`{"id":"job-vid-mp4","status":"succeeded","outputs":[{"node_id":"9","type":"video","name":"clip.mp4","url":"/api/v2/outputs/mp4"}]}`))
		case "/api/v2/jobs/job-vid-gif-bucket":
			_, _ = w.Write([]byte(`{"id":"job-vid-gif-bucket","status":"succeeded","outputs":[{"node_id":"9","type":"image","name":"anim.webp","url":"/api/v2/outputs/anim"}]}`))
		case "/api/v2/jobs/job-vid-audio-mismatch":
			_, _ = w.Write([]byte(`{"id":"job-vid-audio-mismatch","status":"succeeded","outputs":[{"node_id":"9","type":"audio","name":"sound.wav","url":"/api/v2/outputs/mp4"}]}`))
		case "/api/v2/jobs/job-img-gets-video":
			_, _ = w.Write([]byte(`{"id":"job-img-gets-video","status":"succeeded","outputs":[{"node_id":"9","type":"video","name":"clip.mp4","url":"/api/v2/outputs/mp4"}]}`))
		case "/api/v2/jobs/job-vid-bad-payload":
			_, _ = w.Write([]byte(`{"id":"job-vid-bad-payload","status":"succeeded","outputs":[{"node_id":"9","type":"video","name":"fake.mp4","url":"/api/v2/outputs/fake"}]}`))
		case "/api/v2/outputs/mp4":
			http.Redirect(w, r, signedStorage.URL+"/signed/clip.mp4", http.StatusFound)
		case "/api/v2/outputs/anim":
			http.Redirect(w, r, signedStorage.URL+"/signed/anim.webp", http.StatusFound)
		case "/api/v2/outputs/fake":
			http.Redirect(w, r, signedStorage.URL+"/signed/fake.mp4", http.StatusFound)
		default:
			http.NotFound(w, r)
		}
	}))
	defer v2Origin.Close()

	pool := x509.NewCertPool()
	pool.AddCert(v2Origin.Certificate())
	pool.AddCert(signedStorage.Certificate())

	adapter := NewV2AdapterWithOptions(V2Options{
		ClientOptions: externalexec.ClientOptions{RootCAs: pool},
		DisableSSE:    true,
	})
	ep := testV2Endpoint(v2Origin.URL, "secret-v2-video-token")

	// 1. Valid MP4 across 302 HTTPS redirect (with Bearer stripped).
	mp4Cap := &externalexec.MediaJobCapture{
		JobID:               "job-v2-mp4",
		CapabilityContract:  aicapabilities.VideoGenerate,
		FrozenAPIPromptJSON: `{"9":{"class_type":"SaveVideo","inputs":{}}}`,
		OutputBindings: []externalexec.ComfyOutputBinding{
			{OutputSlot: "result_video", NodeID: "9", OutputKey: "videos", ExpectedMimeType: "video/mp4", Required: true},
		},
	}
	obsMP4, err := adapter.ObserveMediaJob(context.Background(), ep, mp4Cap, externalexec.ExternalJobReceipt{RemoteJobID: "job-vid-mp4"}, nil)
	if err != nil || obsMP4.State != externalexec.ExternalJobStateCompleted || len(obsMP4.Outputs) != 1 {
		t.Fatalf("ObserveMediaJob(video mp4): obs=%+v err=%v", obsMP4, err)
	}
	var savedMP4 []byte
	sink := externalexec.ArtifactSinkFunc(func(_ context.Context, slot, mime string, body io.Reader, _ int64) (externalexec.CollectedArtifact, error) {
		b, err := io.ReadAll(body)
		savedMP4 = b
		return externalexec.CollectedArtifact{ArtifactID: "v2-vid", OutputSlot: slot, MimeType: mime, SizeBytes: int64(len(b))}, err
	})
	collected, err := adapter.CollectMediaArtifacts(context.Background(), ep, mp4Cap, obsMP4, sink)
	if err != nil {
		t.Fatalf("CollectMediaArtifacts(video mp4): %v", err)
	}
	if len(collected) != 1 || collected[0].MimeType != "video/mp4" || !bytes.Equal(savedMP4, mp4Bytes) {
		t.Fatalf("unexpected collected video: %+v", collected)
	}
	if storageAuth != "" {
		t.Fatalf("302 redirect leaked Authorization header on video download: %q", storageAuth)
	}

	// 2. gifs/images bucket with animated WebP on video.generate succeeds.
	gifCap := &externalexec.MediaJobCapture{
		JobID:               "job-v2-anim-webp",
		CapabilityContract:  aicapabilities.VideoGenerate,
		FrozenAPIPromptJSON: `{"9":{"class_type":"SaveAnimatedWEBP","inputs":{}}}`,
		OutputBindings: []externalexec.ComfyOutputBinding{
			{OutputSlot: "result_video", NodeID: "9", OutputKey: "gifs", ExpectedMimeType: "image/webp", Required: true},
		},
	}
	obsAnim, err := adapter.ObserveMediaJob(context.Background(), ep, gifCap, externalexec.ExternalJobReceipt{RemoteJobID: "job-vid-gif-bucket"}, nil)
	if err != nil || obsAnim.State != externalexec.ExternalJobStateCompleted || len(obsAnim.Outputs) != 1 {
		t.Fatalf("ObserveMediaJob(anim webp): obs=%+v err=%v", obsAnim, err)
	}
	collectedAnim, err := adapter.CollectMediaArtifacts(context.Background(), ep, gifCap, obsAnim, sink)
	if err != nil || len(collectedAnim) != 1 || collectedAnim[0].MimeType != "image/webp" {
		t.Fatalf("CollectMediaArtifacts(anim webp): collected=%+v err=%v", collectedAnim, err)
	}

	// 3. Audio output on video.generate videos binding fails closed as empty/mismatched output.
	obsAudio, err := adapter.ObserveMediaJob(context.Background(), ep, mp4Cap, externalexec.ExternalJobReceipt{RemoteJobID: "job-vid-audio-mismatch"}, nil)
	if err != nil || obsAudio.State != externalexec.ExternalJobStateFailed || obsAudio.ReasonCode != runtimev1.ReasonCode_AI_OUTPUT_INVALID {
		t.Fatalf("expected Failed + AI_OUTPUT_INVALID for audio output on videos binding, got obs=%+v err=%v", obsAudio, err)
	}

	// 4. Video output on image.generate images binding still fails closed.
	imgCap := &externalexec.MediaJobCapture{
		JobID:               "job-v2-img-mismatch",
		CapabilityContract:  aicapabilities.ImageGenerate,
		FrozenAPIPromptJSON: `{"9":{"class_type":"SaveImage","inputs":{}}}`,
		OutputBindings: []externalexec.ComfyOutputBinding{
			{OutputSlot: "result_image", NodeID: "9", OutputKey: "images", ExpectedMimeType: "image/png", Required: true},
		},
	}
	obsImgMismatch, err := adapter.ObserveMediaJob(context.Background(), ep, imgCap, externalexec.ExternalJobReceipt{RemoteJobID: "job-img-gets-video"}, nil)
	if err != nil || obsImgMismatch.State != externalexec.ExternalJobStateFailed || obsImgMismatch.ReasonCode != runtimev1.ReasonCode_AI_OUTPUT_INVALID {
		t.Fatalf("expected Failed + AI_OUTPUT_INVALID for video output on image.generate, got obs=%+v err=%v", obsImgMismatch, err)
	}

	// 5. Still PNG returned for video.generate fails magic validation without writing to sink.
	obsBadPayload, err := adapter.ObserveMediaJob(context.Background(), ep, mp4Cap, externalexec.ExternalJobReceipt{RemoteJobID: "job-vid-bad-payload"}, nil)
	if err != nil || obsBadPayload.State != externalexec.ExternalJobStateCompleted {
		t.Fatalf("ObserveMediaJob(bad payload): obs=%+v err=%v", obsBadPayload, err)
	}
	_, err = adapter.CollectMediaArtifacts(context.Background(), ep, mp4Cap, obsBadPayload, externalexec.ArtifactSinkFunc(func(context.Context, string, string, io.Reader, int64) (externalexec.CollectedArtifact, error) {
		t.Fatal("sink must not be called for invalid video payload")
		return externalexec.CollectedArtifact{}, nil
	}))
	if err == nil {
		t.Fatal("expected CollectMediaArtifacts to reject still PNG on video.generate")
	}
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_OUTPUT_INVALID {
		t.Fatalf("reason = %v (ok=%v), want AI_OUTPUT_INVALID", reason, ok)
	}
}
