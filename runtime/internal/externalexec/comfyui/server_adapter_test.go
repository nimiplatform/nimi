package comfyui

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/jpeg"
	"image/png"
	"io"
	"math"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/endpointsec"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
)

var testPNGPayload = encodedTestImage(false)
var testJPEGPayload = encodedTestImage(true)

func encodedTestImage(asJPEG bool) []byte {
	img := image.NewRGBA(image.Rect(0, 0, 2, 2))
	var buf bytes.Buffer
	var err error
	if asJPEG {
		err = jpeg.Encode(&buf, img, nil)
	} else {
		err = png.Encode(&buf, img)
	}
	if err != nil {
		panic(err)
	}
	return buf.Bytes()
}

func defaultComfyObjectInfoJSON() string {
	return `{
		"CheckpointLoaderSimple": {},
		"EmptyLatentImage": {},
		"CLIPTextEncode": {},
		"KSampler": {},
		"VAEDecode": {},
		"VAEEncode": {},
		"SaveImage": {},
		"LoadImage": {},
		"OptionalPreprocessor": {},
		"PreviewImage": {}
	}`
}

func testSameHostServerEndpoint(baseURL string, gen uint64) externalexec.ResolvedEndpoint {
	return externalexec.ResolvedEndpoint{
		ExecutorID:  "exec-comfy-local",
		AdapterKind: externalexec.AdapterComfyUIServer,
		Locality:    externalexec.LocalitySameHost,
		BaseURL:     baseURL,
		AuthKind:    externalexec.AuthNone,
		Generation:  gen,
	}
}

func TestServerAdapter_CheckEndpointAndDiscoverTargets(t *testing.T) {
	t.Run("system_stats_ok_and_discover_empty", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/system_stats" {
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(`{"system":{"comfyui_version":"0.46.0","os":"nt"},"devices":[{"name":"RTX 4090","type":"cuda"}]}`))
				return
			}
			http.NotFound(w, r)
		}))
		defer srv.Close()

		adapter := NewServerAdapter()
		defer adapter.Close()
		if adapter.Kind() != externalexec.AdapterComfyUIServer {
			t.Fatalf("Kind() = %q, want %q", adapter.Kind(), externalexec.AdapterComfyUIServer)
		}

		ep := testSameHostServerEndpoint(srv.URL, 1)
		health, err := adapter.CheckEndpoint(context.Background(), ep)
		if err != nil {
			t.Fatalf("CheckEndpoint: %v", err)
		}
		if !health.OK || health.ServerVersion != "0.46.0" || !strings.Contains(health.Detail, "cuda") {
			t.Fatalf("unexpected health: %+v", health)
		}

		targets, err := adapter.DiscoverTargets(context.Background(), ep, "")
		if err != nil {
			t.Fatalf("DiscoverTargets: %v", err)
		}
		if len(targets) != 0 {
			t.Fatalf("DiscoverTargets len = %d, want 0", len(targets))
		}
	})

	t.Run("system_stats_404_falls_back_to_object_info", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/object_info" {
				_, _ = w.Write([]byte(defaultComfyObjectInfoJSON()))
				return
			}
			http.NotFound(w, r)
		}))
		defer srv.Close()

		adapter := NewServerAdapter()
		defer adapter.Close()
		health, err := adapter.CheckEndpoint(context.Background(), testSameHostServerEndpoint(srv.URL, 1))
		if err != nil {
			t.Fatalf("CheckEndpoint fallback: %v", err)
		}
		if !health.OK {
			t.Fatalf("expected OK=true on /object_info fallback, got %+v", health)
		}
	})

	t.Run("auth_failure_redacts_secret_and_url", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusUnauthorized)
		}))
		defer srv.Close()

		adapter := NewServerAdapter()
		defer adapter.Close()
		ep := externalexec.ResolvedEndpoint{
			ExecutorID:  "exec-auth",
			AdapterKind: externalexec.AdapterComfyUIServer,
			Locality:    externalexec.LocalitySameHost,
			BaseURL:     srv.URL,
			AuthKind:    externalexec.AuthBearerToken,
			BearerToken: "super-secret-comfy-token",
			Generation:  1,
		}
		health, err := adapter.CheckEndpoint(context.Background(), ep)
		if err != nil {
			t.Fatalf("unexpected error for HTTP 401 health probe: %v", err)
		}
		if health.OK || health.ReasonCode != runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED {
			t.Fatalf("expected AI_PROVIDER_AUTH_FAILED, got %+v", health)
		}
		if strings.Contains(health.Detail, "super-secret-comfy-token") || strings.Contains(health.Detail, "127.0.0.1") {
			t.Fatalf("health detail leaked secret or endpoint: %q", health.Detail)
		}
	})

	t.Run("rejects_non_comfyui_http_200_responses", func(t *testing.T) {
		badCases := []struct {
			name    string
			handler http.HandlerFunc
		}{
			{
				name: "system_stats_html_200",
				handler: func(w http.ResponseWriter, r *http.Request) {
					w.Header().Set("Content-Type", "text/html")
					_, _ = w.Write([]byte("<html><body>Not ComfyUI</body></html>"))
				},
			},
			{
				name: "system_stats_unrelated_json_without_system",
				handler: func(w http.ResponseWriter, r *http.Request) {
					w.Header().Set("Content-Type", "application/json")
					_, _ = w.Write([]byte(`{"status":"ok","service":"nginx"}`))
				},
			},
			{
				name: "object_info_fallback_html_200",
				handler: func(w http.ResponseWriter, r *http.Request) {
					if r.URL.Path == "/system_stats" {
						http.NotFound(w, r)
						return
					}
					w.Header().Set("Content-Type", "text/html")
					_, _ = w.Write([]byte("<html><body>login page</body></html>"))
				},
			},
			{
				name: "object_info_fallback_json_array_200",
				handler: func(w http.ResponseWriter, r *http.Request) {
					if r.URL.Path == "/system_stats" {
						http.NotFound(w, r)
						return
					}
					w.Header().Set("Content-Type", "application/json")
					_, _ = w.Write([]byte(`["not","an","object"]`))
				},
			},
		}

		for _, tc := range badCases {
			t.Run(tc.name, func(t *testing.T) {
				srv := httptest.NewServer(tc.handler)
				defer srv.Close()

				adapter := NewServerAdapter()
				defer adapter.Close()
				health, err := adapter.CheckEndpoint(context.Background(), testSameHostServerEndpoint(srv.URL, 1))
				if err != nil {
					t.Fatalf("unexpected error: %v", err)
				}
				if health.OK {
					t.Fatalf("expected OK=false for %s, got %+v", tc.name, health)
				}
				if health.ReasonCode != runtimev1.ReasonCode_AI_OUTPUT_INVALID {
					t.Fatalf("ReasonCode = %v, want AI_OUTPUT_INVALID (health=%+v)", health.ReasonCode, health)
				}
			})
		}
	})
}

func TestServerAdapter_V03_EndToEndTextToImage_WSBeforePost_AndSeedPrecision(t *testing.T) {
	upgrader := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}

	seeds := []struct {
		name string
		seed int64
		lit  string
	}{
		{name: "explicit_zero", seed: 0, lit: "0"},
		{name: "above_2_53", seed: 9007199254740993, lit: "9007199254740993"},
		{name: "max_int64", seed: math.MaxInt64, lit: "9223372036854775807"},
	}

	for _, tc := range seeds {
		t.Run(tc.name, func(t *testing.T) {
			var (
				mu             sync.Mutex
				events         []string
				wsClientID     string
				promptClientID string
				rawPromptWire  string
				historyQueries atomic.Int32
				wsConnReady    = make(chan *websocket.Conn, 1)
				wsDone         = make(chan struct{})
			)

			record := func(ev string) {
				mu.Lock()
				events = append(events, ev)
				mu.Unlock()
			}

			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch {
				case r.Method == http.MethodGet && r.URL.Path == "/object_info":
					_, _ = w.Write([]byte(defaultComfyObjectInfoJSON()))

				case r.Method == http.MethodGet && r.URL.Path == "/ws":
					// The client can dispatch as soon as Upgrade writes the handshake.
					mu.Lock()
					wsClientID = r.URL.Query().Get("clientId")
					conn, err := upgrader.Upgrade(w, r, nil)
					if err == nil {
						events = append(events, "ws_connect")
					}
					mu.Unlock()
					if err != nil {
						t.Errorf("upgrade test WebSocket: %v", err)
						return
					}
					wsConnReady <- conn
					<-wsDone
					_ = conn.Close()

				case r.Method == http.MethodPost && r.URL.Path == "/prompt":
					bodyBytes, _ := io.ReadAll(r.Body)
					var req struct {
						Prompt   json.RawMessage `json:"prompt"`
						ClientID string          `json:"client_id"`
					}
					_ = json.Unmarshal(bodyBytes, &req)
					mu.Lock()
					promptClientID = req.ClientID
					rawPromptWire = string(req.Prompt)
					mu.Unlock()
					record("post_prompt")

					w.Header().Set("Content-Type", "application/json")
					_, _ = w.Write([]byte(`{"prompt_id":"prompt-v03-1","number":1,"node_errors":{}}`))

					// Push live WS events (including a binary preview frame to prove safe skip).
					go func() {
						conn := <-wsConnReady
						_ = conn.WriteMessage(websocket.BinaryMessage, []byte{0x00, 0x00, 0x00, 0x01, 0xFF})
						_ = conn.WriteJSON(map[string]any{
							"type": "executing",
							"data": map[string]any{"node": "3", "prompt_id": "prompt-v03-1"},
						})
						_ = conn.WriteJSON(map[string]any{
							"type": "progress",
							"data": map[string]any{"node": "3", "value": 1, "max": 2, "prompt_id": "prompt-v03-1"},
						})
						_ = conn.WriteJSON(map[string]any{
							"type": "progress",
							"data": map[string]any{"node": "3", "value": 2, "max": 2, "prompt_id": "prompt-v03-1"},
						})
						_ = conn.WriteJSON(map[string]any{
							"type": "executed",
							"data": map[string]any{"node": "9", "prompt_id": "prompt-v03-1"},
						})
						_ = conn.WriteJSON(map[string]any{
							"type": "execution_success",
							"data": map[string]any{"prompt_id": "prompt-v03-1"},
						})
					}()

				case r.Method == http.MethodGet && r.URL.Path == "/history/prompt-v03-1":
					historyQueries.Add(1)
					w.Header().Set("Content-Type", "application/json")
					_, _ = w.Write([]byte(`{
						"prompt-v03-1": {
							"outputs": {
								"9": {
									"images": [
										{"filename": "ComfyUI_00001_.png", "subfolder": "out_sub", "type": "output"}
									]
								}
							},
							"status": {
								"status_str": "success",
								"completed": true,
								"messages": [["execution_success", {"prompt_id": "prompt-v03-1"}]]
							}
						}
					}`))

				case r.Method == http.MethodGet && r.URL.Path == "/view":
					if r.URL.Query().Get("filename") != "ComfyUI_00001_.png" ||
						r.URL.Query().Get("subfolder") != "out_sub" ||
						r.URL.Query().Get("type") != "output" {
						http.Error(w, "bad query", http.StatusBadRequest)
						return
					}
					w.Header().Set("Content-Type", "image/png")
					_, _ = w.Write(testPNGPayload)

				default:
					http.NotFound(w, r)
				}
			}))
			defer func() {
				close(wsDone)
				srv.Close()
			}()

			tpl := sampleTextToImageTemplate()
			frozen, err := BuildFrozenGraph(tpl, nil, ParameterValues{
				"prompt": "a scenic alpine lake",
				"seed":   tc.seed,
			}, InjectOptions{})
			if err != nil {
				t.Fatalf("BuildFrozenGraph: %v", err)
			}

			cap := &externalexec.MediaJobCapture{
				JobID:               "job-v03-" + tc.name,
				TargetID:            "target-sdxl",
				CapabilityContract:  aicapabilities.ImageGenerate,
				FrozenAPIPromptJSON: frozen.FrozenAPIPromptJSON,
				RequiredNodeClasses: frozen.RequiredNodeClasses,
				InputBindings:       tpl.InputBindings,
				OutputBindings:      tpl.OutputBindings,
				ResolvedSeed:        frozen.ResolvedSeed,
				OnDispatchPossible: func() error {
					record("dispatch_possible")
					return nil
				},
				OnReceiptAccepted: func(r externalexec.ExternalJobReceipt) error {
					record("receipt_accepted:" + r.RemoteJobID)
					return nil
				},
			}

			adapter := NewServerAdapterWithOptions(ServerOptions{
				HistoryPollInterval: 20 * time.Millisecond,
				WSFallbackPoll:      200 * time.Millisecond,
			})
			defer adapter.Close()

			ep := testSameHostServerEndpoint(srv.URL, 1)
			receipt, err := adapter.SubmitMediaJob(context.Background(), ep, cap)
			if err != nil {
				t.Fatalf("SubmitMediaJob: %v", err)
			}
			if receipt.RemoteJobID != "prompt-v03-1" || receipt.SubmissionOutcome != runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_ACCEPTED {
				t.Fatalf("unexpected receipt: %+v", receipt)
			}

			mu.Lock()
			gotEvents := append([]string(nil), events...)
			gotWSClientID := wsClientID
			gotPromptClientID := promptClientID
			gotWire := rawPromptWire
			mu.Unlock()

			wantOrder := []string{"ws_connect", "dispatch_possible", "post_prompt", "receipt_accepted:prompt-v03-1"}
			if !reflect.DeepEqual(gotEvents, wantOrder) {
				t.Fatalf("event order = %v, want %v", gotEvents, wantOrder)
			}
			if gotWSClientID == "" || gotWSClientID != gotPromptClientID || receipt.ClientID != gotWSClientID {
				t.Fatalf("clientId mismatch: ws=%q prompt=%q receipt=%q", gotWSClientID, gotPromptClientID, receipt.ClientID)
			}
			if !strings.Contains(gotWire, `"seed":`+tc.lit) {
				t.Fatalf("wire /prompt JSON lost 64-bit seed literal %s: %s", tc.lit, gotWire)
			}

			var progressEvents []externalexec.ExternalJobProgress
			obs, err := adapter.ObserveMediaJob(context.Background(), ep, cap, receipt, func(p externalexec.ExternalJobProgress) {
				progressEvents = append(progressEvents, p)
			})
			if err != nil {
				t.Fatalf("ObserveMediaJob: %v", err)
			}
			if obs.State != externalexec.ExternalJobStateCompleted {
				t.Fatalf("observation state = %q, want completed (detail=%q)", obs.State, obs.Detail)
			}
			if historyQueries.Load() < 1 {
				t.Fatalf("expected GET /history/{prompt_id} to be queried as terminal authority")
			}
			if len(progressEvents) == 0 {
				t.Fatalf("expected live WS progress events")
			}

			var savedBytes []byte
			sink := externalexec.ArtifactSinkFunc(func(_ context.Context, slot, mime string, body io.Reader, _ int64) (externalexec.CollectedArtifact, error) {
				b, err := io.ReadAll(body)
				if err != nil {
					return externalexec.CollectedArtifact{}, err
				}
				savedBytes = b
				return externalexec.CollectedArtifact{
					ArtifactID: "art-final",
					OutputSlot: slot,
					MimeType:   mime,
					SizeBytes:  int64(len(b)),
				}, nil
			})
			collected, err := adapter.CollectMediaArtifacts(context.Background(), ep, cap, obs, sink)
			if err != nil {
				t.Fatalf("CollectMediaArtifacts: %v", err)
			}
			if len(collected) != 1 || collected[0].MimeType != "image/png" || !bytes.Equal(savedBytes, testPNGPayload) {
				t.Fatalf("unexpected collected artifacts: %+v", collected)
			}
		})
	}
}

func TestServerAdapter_V03_ObjectInfoPreflightMissingNodesAndCache(t *testing.T) {
	var objectInfoHits atomic.Int32
	var promptHits atomic.Int32
	var wsHits atomic.Int32
	upgrader := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/object_info":
			objectInfoHits.Add(1)
			// Deliberately omit "CustomIPAdapter" and "MissingControlNet".
			_, _ = w.Write([]byte(`{"CheckpointLoaderSimple":{},"CLIPTextEncode":{},"KSampler":{},"SaveImage":{}}`))
		case "/ws":
			wsHits.Add(1)
			conn, err := upgrader.Upgrade(w, r, nil)
			if err == nil {
				_ = conn.Close()
			}
		case "/prompt":
			promptHits.Add(1)
			_, _ = w.Write([]byte(`{"prompt_id":"should-not-run"}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	now := time.Date(2026, 11, 29, 12, 0, 0, 0, time.UTC)
	adapter := NewServerAdapterWithOptions(ServerOptions{
		ObjectInfoCacheTTL: 30 * time.Second,
		Now:                func() time.Time { return now },
	})
	defer adapter.Close()

	missingTpl := externalexec.ComfyWorkflowTemplate{
		APIPromptJSON: `{
			"1": {"class_type": "CustomIPAdapter", "inputs": {"weight": 0.8}},
			"2": {"class_type": "MissingControlNet", "inputs": {"strength": 1.0}},
			"9": {"class_type": "SaveImage", "inputs": {"images": ["2", 0]}}
		}`,
		OutputBindings: []externalexec.ComfyOutputBinding{
			{OutputSlot: "result_image", NodeID: "9", OutputKey: "images", Required: true},
		},
	}

	dispatchCalled := false
	cap := &externalexec.MediaJobCapture{
		JobID:               "job-missing-nodes",
		TargetID:            "t-missing",
		CapabilityContract:  aicapabilities.ImageGenerate,
		FrozenAPIPromptJSON: missingTpl.APIPromptJSON,
		OutputBindings:      missingTpl.OutputBindings,
		OnDispatchPossible: func() error {
			dispatchCalled = true
			return nil
		},
	}

	ep := testSameHostServerEndpoint(srv.URL, 1)
	receipt, err := adapter.SubmitMediaJob(context.Background(), ep, cap)
	if err == nil {
		t.Fatalf("expected missing custom node preflight failure")
	}
	if receipt.SubmissionOutcome != runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_NOT_DISPATCHED {
		t.Fatalf("outcome = %v, want NOT_DISPATCHED", receipt.SubmissionOutcome)
	}
	if dispatchCalled || wsHits.Load() != 0 || promptHits.Load() != 0 {
		t.Fatalf("preflight failure must abort before WS/dispatch/prompt: dispatch=%v ws=%d prompt=%d", dispatchCalled, wsHits.Load(), promptHits.Load())
	}
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_MODEL_NOT_READY {
		t.Fatalf("reason = %v (ok=%v), want AI_MODEL_NOT_READY", reason, ok)
	}
	var missingErr *MissingNodeClassesError
	if !errors.As(err, &missingErr) {
		t.Fatalf("expected MissingNodeClassesError, got %v", err)
	}
	if !reflect.DeepEqual(missingErr.Missing, []string{"CustomIPAdapter", "MissingControlNet"}) {
		t.Fatalf("missing nodes = %v, want [CustomIPAdapter MissingControlNet]", missingErr.Missing)
	}
	if objectInfoHits.Load() != 1 {
		t.Fatalf("objectInfoHits = %d, want 1", objectInfoHits.Load())
	}

	// Second call within TTL with same generation MUST hit cache (still 1 HTTP call).
	_, _ = adapter.SubmitMediaJob(context.Background(), ep, cap)
	if objectInfoHits.Load() != 1 {
		t.Fatalf("expected /object_info cache hit, got %d HTTP calls", objectInfoHits.Load())
	}

	// Bumping executor generation MUST invalidate cache (2nd HTTP call).
	epGen2 := testSameHostServerEndpoint(srv.URL, 2)
	_, _ = adapter.SubmitMediaJob(context.Background(), epGen2, cap)
	if objectInfoHits.Load() != 2 {
		t.Fatalf("expected generation bump to miss cache, got %d HTTP calls", objectInfoHits.Load())
	}

	// Advancing clock past TTL MUST expire cache (3rd HTTP call).
	now = now.Add(31 * time.Second)
	_, _ = adapter.SubmitMediaJob(context.Background(), epGen2, cap)
	if objectInfoHits.Load() != 3 {
		t.Fatalf("expected TTL expiry to refresh cache, got %d HTTP calls", objectInfoHits.Load())
	}
}

func TestServerAdapter_V03_PromptNodeErrors_PersistsReceiptFirst(t *testing.T) {
	upgrader := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}

	t.Run("non_required_branch_node_errors_succeeds_without_cancel", func(t *testing.T) {
		var (
			mu         sync.Mutex
			events     []string
			cancelHits atomic.Int32
			wsDone     = make(chan struct{})
		)
		record := func(ev string) {
			mu.Lock()
			events = append(events, ev)
			mu.Unlock()
		}

		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch {
			case r.URL.Path == "/object_info":
				_, _ = w.Write([]byte(defaultComfyObjectInfoJSON()))
			case r.URL.Path == "/ws":
				conn, err := upgrader.Upgrade(w, r, nil)
				if err != nil {
					return
				}
				<-wsDone
				_ = conn.Close()
			case r.Method == http.MethodPost && r.URL.Path == "/prompt":
				// Node 51 is on an unbound side PreviewImage branch (NOT an ancestor of SaveImage node 9).
				_, _ = w.Write([]byte(`{"prompt_id":"pid-side-err","number":1,"node_errors":{"51":{"errors":[{"type":"bad_preview"}]}}}`))
			case r.Method == http.MethodPost && strings.HasPrefix(r.URL.Path, "/api/jobs/"):
				cancelHits.Add(1)
				_, _ = w.Write([]byte(`{"cancelled":true}`))
			case r.Method == http.MethodGet && r.URL.Path == "/history/pid-side-err":
				_, _ = w.Write([]byte(`{"pid-side-err":{"outputs":{"9":{"images":[{"filename":"ok.png","subfolder":"","type":"output"}]}},"status":{"status_str":"success","completed":true}}}`))
			default:
				http.NotFound(w, r)
			}
		}))
		defer func() {
			close(wsDone)
			srv.Close()
		}()

		tpl := sampleTextToImageTemplate()
		frozen, err := BuildFrozenGraph(tpl, nil, ParameterValues{"prompt": "ok", "seed": int64(7)}, InjectOptions{})
		if err != nil {
			t.Fatalf("BuildFrozenGraph: %v", err)
		}

		cap := &externalexec.MediaJobCapture{
			JobID:               "job-side-err",
			TargetID:            "t-1",
			CapabilityContract:  aicapabilities.ImageGenerate,
			FrozenAPIPromptJSON: frozen.FrozenAPIPromptJSON,
			RequiredNodeClasses: frozen.RequiredNodeClasses,
			InputBindings:       tpl.InputBindings,
			OutputBindings:      tpl.OutputBindings,
			OnReceiptAccepted: func(r externalexec.ExternalJobReceipt) error {
				record("receipt_persisted:" + r.RemoteJobID)
				return nil
			},
		}

		adapter := NewServerAdapterWithOptions(ServerOptions{
			HistoryPollInterval: 15 * time.Millisecond,
			WSFallbackPoll:      20 * time.Millisecond,
		})
		defer adapter.Close()

		ep := testSameHostServerEndpoint(srv.URL, 1)
		receipt, err := adapter.SubmitMediaJob(context.Background(), ep, cap)
		if err != nil {
			t.Fatalf("non-required node_errors must NOT fail SubmitMediaJob, got: %v", err)
		}
		if receipt.RemoteJobID != "pid-side-err" {
			t.Fatalf("RemoteJobID = %q, want pid-side-err", receipt.RemoteJobID)
		}
		if cancelHits.Load() != 0 {
			t.Fatalf("non-required node_errors must not trigger cancel, got %d cancel calls", cancelHits.Load())
		}
		mu.Lock()
		gotEvents := append([]string(nil), events...)
		mu.Unlock()
		if !reflect.DeepEqual(gotEvents, []string{"receipt_persisted:pid-side-err"}) {
			t.Fatalf("events = %v", gotEvents)
		}

		obs, err := adapter.ObserveMediaJob(context.Background(), ep, cap, receipt, nil)
		if err != nil || obs.State != externalexec.ExternalJobStateCompleted {
			t.Fatalf("expected job with non-required node_errors to complete cleanly: obs=%+v err=%v", obs, err)
		}
	})

	t.Run("required_branch_node_errors_persists_prompt_id_then_cancels_and_fails", func(t *testing.T) {
		var (
			mu     sync.Mutex
			events []string
			wsDone = make(chan struct{})
		)
		record := func(ev string) {
			mu.Lock()
			events = append(events, ev)
			mu.Unlock()
		}

		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch {
			case r.URL.Path == "/object_info":
				_, _ = w.Write([]byte(defaultComfyObjectInfoJSON()))
			case r.URL.Path == "/ws":
				conn, err := upgrader.Upgrade(w, r, nil)
				if err != nil {
					return
				}
				<-wsDone
				_ = conn.Close()
			case r.Method == http.MethodPost && r.URL.Path == "/prompt":
				// Node 6 (CLIPTextEncode) is an upstream ancestor of required SaveImage node 9!
				_, _ = w.Write([]byte(`{"prompt_id":"pid-req-err","number":2,"node_errors":{"6":{"errors":[{"type":"invalid_clip"}]}}}`))
			case r.Method == http.MethodPost && r.URL.Path == "/api/jobs/pid-req-err/cancel":
				record("cancel:pid-req-err")
				_, _ = w.Write([]byte(`{"cancelled":true}`))
			default:
				http.NotFound(w, r)
			}
		}))
		defer func() {
			close(wsDone)
			srv.Close()
		}()

		tpl := sampleTextToImageTemplate()
		frozen, err := BuildFrozenGraph(tpl, nil, ParameterValues{"prompt": "broken", "seed": int64(8)}, InjectOptions{})
		if err != nil {
			t.Fatalf("BuildFrozenGraph: %v", err)
		}

		cap := &externalexec.MediaJobCapture{
			JobID:               "job-req-err",
			TargetID:            "t-1",
			CapabilityContract:  aicapabilities.ImageGenerate,
			FrozenAPIPromptJSON: frozen.FrozenAPIPromptJSON,
			RequiredNodeClasses: frozen.RequiredNodeClasses,
			InputBindings:       tpl.InputBindings,
			OutputBindings:      tpl.OutputBindings,
			OnReceiptAccepted: func(r externalexec.ExternalJobReceipt) error {
				record("receipt_persisted:" + r.RemoteJobID)
				return nil
			},
		}

		adapter := NewServerAdapter()
		defer adapter.Close()

		receipt, err := adapter.SubmitMediaJob(context.Background(), testSameHostServerEndpoint(srv.URL, 1), cap)
		if err == nil {
			t.Fatalf("expected required-branch node_errors to fail SubmitMediaJob")
		}
		if receipt.RemoteJobID != "pid-req-err" {
			t.Fatalf("accepted prompt_id must be preserved on receipt, got %+v", receipt)
		}
		if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID {
			t.Fatalf("reason = %v (ok=%v), want AI_MEDIA_SPEC_INVALID", reason, ok)
		}

		mu.Lock()
		gotEvents := append([]string(nil), events...)
		mu.Unlock()
		wantEvents := []string{"receipt_persisted:pid-req-err", "cancel:pid-req-err"}
		if !reflect.DeepEqual(gotEvents, wantEvents) {
			t.Fatalf("CRITICAL order violation: events = %v, want %v", gotEvents, wantEvents)
		}

		var withdrawn atomic.Bool
		cap.OnReceiptAccepted = func(r externalexec.ExternalJobReceipt) error {
			record("receipt_persisted:" + r.RemoteJobID)
			withdrawn.Store(true)
			return nil
		}
		ctx := externalexec.WithOutboundGate(t.Context(), func(_ context.Context, begin func() error) error {
			if withdrawn.Load() {
				return errors.New("execution permission withdrawn")
			}
			return begin()
		})
		receipt, err = adapter.SubmitMediaJob(ctx, testSameHostServerEndpoint(srv.URL, 1), cap)
		if err == nil || receipt.RemoteJobID != "pid-req-err" {
			t.Fatalf("lost accepted receipt after withdrawal: %+v %v", receipt, err)
		}
		mu.Lock()
		defer mu.Unlock()
		if !reflect.DeepEqual(events, append(wantEvents, "receipt_persisted:pid-req-err")) {
			t.Fatalf("automatic cancel escaped the original authorization: %v", events)
		}
	})
}

func TestServerAdapter_V03_AtomicCancelAnd404UnconfirmedNeverCallsInterrupt(t *testing.T) {
	cases := []struct {
		name        string
		cancelResp  func(w http.ResponseWriter)
		wantOutcome runtimev1.ScenarioJobStopOutcome
	}{
		{
			name: "v0_46_cancelled_true",
			cancelResp: func(w http.ResponseWriter) {
				w.WriteHeader(http.StatusOK)
				_, _ = w.Write([]byte(`{"cancelled":true}`))
			},
			wantOutcome: runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_CONFIRMED,
		},
		{
			name: "v0_46_cancelled_false",
			cancelResp: func(w http.ResponseWriter) {
				w.WriteHeader(http.StatusOK)
				_, _ = w.Write([]byte(`{"cancelled":false}`))
			},
			wantOutcome: runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_UNCONFIRMED,
		},
		{name: "accepted_interrupt_still_running", cancelResp: func(w http.ResponseWriter) { _, _ = fmt.Fprint(w, `{"cancelled":true}`) }, wantOutcome: runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_UNCONFIRMED},
		{
			name: "older_comfyui_404_unconfirmed",
			cancelResp: func(w http.ResponseWriter) {
				w.WriteHeader(http.StatusNotFound)
			},
			wantOutcome: runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_UNCONFIRMED,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var cancelHits atomic.Int32
			var forbiddenInterruptOrQueueHits atomic.Int32

			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case "/api/jobs/pid-cancel-1/cancel":
					cancelHits.Add(1)
					tc.cancelResp(w)
				case "/api/jobs/pid-cancel-1":
					if tc.name == "v0_46_cancelled_true" {
						_, _ = fmt.Fprint(w, `{"id":"pid-cancel-1","status":"cancelled"}`)
					} else {
						_, _ = fmt.Fprint(w, `{"id":"pid-cancel-1","status":"in_progress"}`)
					}
				case "/interrupt", "/queue":
					forbiddenInterruptOrQueueHits.Add(1)
					w.WriteHeader(http.StatusOK)
				default:
					http.NotFound(w, r)
				}
			}))
			defer srv.Close()

			adapter := NewServerAdapter()
			defer adapter.Close()

			outcome, err := adapter.CancelMediaJob(
				context.Background(),
				testSameHostServerEndpoint(srv.URL, 1),
				nil,
				externalexec.ExternalJobReceipt{
					RemoteJobID:       "pid-cancel-1",
					SubmissionOutcome: runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_ACCEPTED,
				},
			)
			if err != nil {
				t.Fatalf("CancelMediaJob: %v", err)
			}
			if outcome.StopOutcome != tc.wantOutcome {
				t.Fatalf("StopOutcome = %v, want %v (detail=%q)", outcome.StopOutcome, tc.wantOutcome, outcome.Detail)
			}
			if cancelHits.Load() != 1 {
				t.Fatalf("expected exactly 1 call to POST /api/jobs/{id}/cancel, got %d", cancelHits.Load())
			}
			if forbiddenInterruptOrQueueHits.Load() != 0 {
				t.Fatalf("FORBIDDEN: global /interrupt or /queue called %d times!", forbiddenInterruptOrQueueHits.Load())
			}
		})
	}
}

func TestServerAdapter_V04_InputImageUploadAndRejectionWhenUndeclared(t *testing.T) {
	upgrader := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}

	t.Run("uploads_with_isolated_subfolder_and_injects_server_returned_ref", func(t *testing.T) {
		for _, subCase := range []struct {
			name            string
			serverSubfolder string
			serverName      string
			wantInjected    string
		}{
			{name: "with_subfolder", serverSubfolder: "nimi/job-v04-1", serverName: "ref_0001.png", wantInjected: "nimi/job-v04-1/ref_0001.png"},
			{name: "windows_backslash_subfolder", serverSubfolder: `nimi\job-v04-1`, serverName: "ref_win.png", wantInjected: "nimi/job-v04-1/ref_win.png"},
			{name: "empty_subfolder", serverSubfolder: "", serverName: "flat_name.png", wantInjected: "flat_name.png"},
		} {
			t.Run(subCase.name, func(t *testing.T) {
				var (
					gotSubfolderField string
					gotImageBytes     []byte
					gotPromptJSON     string
					wsDone            = make(chan struct{})
				)

				srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					switch {
					case r.URL.Path == "/object_info":
						_, _ = w.Write([]byte(defaultComfyObjectInfoJSON()))
					case r.Method == http.MethodPost && r.URL.Path == "/upload/image":
						if err := r.ParseMultipartForm(10 << 20); err != nil {
							http.Error(w, err.Error(), http.StatusBadRequest)
							return
						}
						gotSubfolderField = r.FormValue("subfolder")
						file, _, err := r.FormFile("image")
						if err != nil {
							http.Error(w, err.Error(), http.StatusBadRequest)
							return
						}
						gotImageBytes, _ = io.ReadAll(file)
						_ = file.Close()
						w.Header().Set("Content-Type", "application/json")
						_ = json.NewEncoder(w).Encode(map[string]string{
							"name":      subCase.serverName,
							"subfolder": subCase.serverSubfolder,
							"type":      "input",
						})
					case r.URL.Path == "/ws":
						conn, err := upgrader.Upgrade(w, r, nil)
						if err != nil {
							return
						}
						<-wsDone
						_ = conn.Close()
					case r.Method == http.MethodPost && r.URL.Path == "/prompt":
						var req struct {
							Prompt json.RawMessage `json:"prompt"`
						}
						_ = json.NewDecoder(r.Body).Decode(&req)
						gotPromptJSON = string(req.Prompt)
						_, _ = w.Write([]byte(`{"prompt_id":"pid-img-1","number":1,"node_errors":{}}`))
					default:
						http.NotFound(w, r)
					}
				}))
				defer func() {
					close(wsDone)
					srv.Close()
				}()

				tpl := sampleImageToImageTemplate()
				frozen, err := BuildFrozenGraph(tpl, []string{aicapabilities.FeatureInputImage}, ParameterValues{
					"prompt": "stylized portrait",
					"seed":   int64(9007199254740993),
				}, InjectOptions{RequireInputImage: true})
				if err != nil {
					t.Fatalf("BuildFrozenGraph: %v", err)
				}

				cap := &externalexec.MediaJobCapture{
					JobID:               "job-v04-1",
					TargetID:            "t-i2i",
					CapabilityContract:  aicapabilities.ImageGenerate,
					FrozenAPIPromptJSON: frozen.FrozenAPIPromptJSON,
					RequiredNodeClasses: frozen.RequiredNodeClasses,
					InputBindings:       tpl.InputBindings,
					OutputBindings:      tpl.OutputBindings,
					InputArtifacts: []externalexec.InputArtifactRef{
						{LogicalField: "reference.image.0", ArtifactID: "art-in-1", MimeType: "image/png"},
					},
					OpenInputArtifact: func(_ context.Context, artifactID string) (io.ReadCloser, string, int64, error) {
						if artifactID != "art-in-1" {
							return nil, "", 0, fmt.Errorf("unexpected artifact %q", artifactID)
						}
						return io.NopCloser(bytes.NewReader(testPNGPayload)), "image/png", int64(len(testPNGPayload)), nil
					},
				}

				adapter := NewServerAdapter()
				defer adapter.Close()

				receipt, err := adapter.SubmitMediaJob(context.Background(), testSameHostServerEndpoint(srv.URL, 1), cap)
				if err != nil {
					t.Fatalf("SubmitMediaJob: %v", err)
				}
				if receipt.RemoteJobID != "pid-img-1" {
					t.Fatalf("RemoteJobID = %q", receipt.RemoteJobID)
				}
				if gotSubfolderField != "nimi/job-v04-1" {
					t.Fatalf("uploaded subfolder = %q, want nimi/job-v04-1", gotSubfolderField)
				}
				if !bytes.Equal(gotImageBytes, testPNGPayload) {
					t.Fatalf("uploaded image bytes mismatch")
				}
				if gotLoadImg := decodeNodeInput(t, gotPromptJSON, "10", "image"); gotLoadImg != subCase.wantInjected {
					t.Fatalf("LoadImage.image = %v, want %q", gotLoadImg, subCase.wantInjected)
				}
				if !strings.Contains(gotPromptJSON, `"seed":9007199254740993`) {
					t.Fatalf("64-bit seed corrupted after image upload injection: %s", gotPromptJSON)
				}
			})
		}
	})

	t.Run("rejects_input_image_before_dispatch_when_target_lacks_binding", func(t *testing.T) {
		var anyHTTP atomic.Int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			anyHTTP.Add(1)
			http.NotFound(w, r)
		}))
		defer srv.Close()

		tpl := sampleTextToImageTemplate() // No image_ref binding!
		cap := &externalexec.MediaJobCapture{
			JobID:               "job-reject-img",
			TargetID:            "t-t2i",
			CapabilityContract:  aicapabilities.ImageGenerate,
			FrozenAPIPromptJSON: tpl.APIPromptJSON,
			InputBindings:       tpl.InputBindings,
			OutputBindings:      tpl.OutputBindings,
			InputArtifacts: []externalexec.InputArtifactRef{
				{LogicalField: "reference.image.0", ArtifactID: "art-in-1"},
			},
			OpenInputArtifact: func(context.Context, string) (io.ReadCloser, string, int64, error) {
				t.Fatalf("OpenInputArtifact must not be called when target lacks image_ref binding")
				return nil, "", 0, nil
			},
		}

		adapter := NewServerAdapter()
		defer adapter.Close()

		receipt, err := adapter.SubmitMediaJob(context.Background(), testSameHostServerEndpoint(srv.URL, 1), cap)
		if err == nil {
			t.Fatalf("expected input.image rejection before dispatch")
		}
		if receipt.SubmissionOutcome != runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_NOT_DISPATCHED {
			t.Fatalf("outcome = %v, want NOT_DISPATCHED", receipt.SubmissionOutcome)
		}
		if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED {
			t.Fatalf("reason = %v (ok=%v), want AI_MEDIA_OPTION_UNSUPPORTED", reason, ok)
		}
		if anyHTTP.Load() != 0 {
			t.Fatalf("expected 0 HTTP requests before rejection, got %d", anyHTTP.Load())
		}
	})
}

func TestServerAdapter_V04_WSDisconnectFallbackEmptyOutputAndErrorOutput(t *testing.T) {
	upgrader := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}

	t.Run("ws_disconnect_mid_run_recovers_via_history_polling", func(t *testing.T) {
		var historyCalls atomic.Int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch {
			case r.URL.Path == "/object_info":
				_, _ = w.Write([]byte(defaultComfyObjectInfoJSON()))
			case r.URL.Path == "/ws":
				conn, err := upgrader.Upgrade(w, r, nil)
				if err != nil {
					return
				}
				// Send one progress frame then abruptly drop the WS connection!
				_ = conn.WriteJSON(map[string]any{"type": "progress", "data": map[string]any{"value": 1, "max": 4, "prompt_id": "pid-drop"}})
				_ = conn.Close()
			case r.Method == http.MethodPost && r.URL.Path == "/prompt":
				_, _ = w.Write([]byte(`{"prompt_id":"pid-drop","number":1,"node_errors":{}}`))
			case r.Method == http.MethodGet && r.URL.Path == "/history/pid-drop":
				n := historyCalls.Add(1)
				if n < 3 {
					// Not completed yet -> empty history object.
					_, _ = w.Write([]byte(`{}`))
					return
				}
				_, _ = w.Write([]byte(`{"pid-drop":{"outputs":{"9":{"images":[{"filename":"recovered.jpg","subfolder":"","type":"output"}]}},"status":{"status_str":"success","completed":true}}}`))
			case r.Method == http.MethodGet && r.URL.Path == "/view":
				_, _ = w.Write(testJPEGPayload)
			default:
				http.NotFound(w, r)
			}
		}))
		defer srv.Close()

		tpl := sampleTextToImageTemplate()
		tpl.OutputBindings[0].ExpectedMimeType = "image/jpeg"
		cap := &externalexec.MediaJobCapture{
			JobID:               "job-ws-drop",
			TargetID:            "t-1",
			CapabilityContract:  aicapabilities.ImageGenerate,
			FrozenAPIPromptJSON: tpl.APIPromptJSON,
			InputBindings:       tpl.InputBindings,
			OutputBindings:      tpl.OutputBindings,
		}

		adapter := NewServerAdapterWithOptions(ServerOptions{
			HistoryPollInterval: 10 * time.Millisecond,
			WSFallbackPoll:      200 * time.Millisecond,
		})
		defer adapter.Close()

		ep := testSameHostServerEndpoint(srv.URL, 1)
		receipt, err := adapter.SubmitMediaJob(context.Background(), ep, cap)
		if err != nil {
			t.Fatalf("SubmitMediaJob: %v", err)
		}
		obs, err := adapter.ObserveMediaJob(context.Background(), ep, cap, receipt, nil)
		if err != nil {
			t.Fatalf("ObserveMediaJob after WS drop: %v", err)
		}
		if obs.State != externalexec.ExternalJobStateCompleted || len(obs.Outputs) != 1 || obs.Outputs[0].Filename != "recovered.jpg" {
			t.Fatalf("unexpected observation after WS fallback: %+v", obs)
		}
		if historyCalls.Load() < 3 {
			t.Fatalf("expected >= 3 /history polls after WS drop, got %d", historyCalls.Load())
		}

		sink := externalexec.ArtifactSinkFunc(func(_ context.Context, slot, mime string, body io.Reader, _ int64) (externalexec.CollectedArtifact, error) {
			b, err := io.ReadAll(body)
			return externalexec.CollectedArtifact{ArtifactID: "art-jpeg", OutputSlot: slot, MimeType: mime, SizeBytes: int64(len(b))}, err
		})
		collected, err := adapter.CollectMediaArtifacts(context.Background(), ep, cap, obs, sink)
		if err != nil || len(collected) != 1 || collected[0].MimeType != "image/jpeg" {
			t.Fatalf("CollectMediaArtifacts failed: collected=%+v err=%v", collected, err)
		}
	})

	t.Run("empty_required_output_fails_cleanly", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/history/pid-empty" {
				_, _ = w.Write([]byte(`{"pid-empty":{"outputs":{"9":{"images":[]}},"status":{"status_str":"success","completed":true}}}`))
				return
			}
			http.NotFound(w, r)
		}))
		defer srv.Close()

		tpl := sampleTextToImageTemplate()
		cap := &externalexec.MediaJobCapture{
			JobID:               "job-empty",
			FrozenAPIPromptJSON: tpl.APIPromptJSON,
			OutputBindings:      tpl.OutputBindings,
		}
		adapter := NewServerAdapterWithOptions(ServerOptions{HistoryPollInterval: 10 * time.Millisecond})
		defer adapter.Close()

		obs, err := adapter.ObserveMediaJob(context.Background(), testSameHostServerEndpoint(srv.URL, 1), cap, externalexec.ExternalJobReceipt{RemoteJobID: "pid-empty"}, nil)
		if err != nil {
			t.Fatalf("ObserveMediaJob returned unexpected error: %v", err)
		}
		if obs.State != externalexec.ExternalJobStateFailed || obs.ReasonCode != runtimev1.ReasonCode_AI_OUTPUT_INVALID {
			t.Fatalf("expected Failed + AI_OUTPUT_INVALID for empty output, got %+v", obs)
		}
	})

	t.Run("history_execution_error_is_authoritative", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/history/pid-exec-err" {
				_, _ = w.Write([]byte(`{
					"pid-exec-err": {
						"outputs": {},
						"status": {
							"status_str": "error",
							"completed": false,
							"messages": [
								["execution_error", {"node_id": "8", "node_type": "VAEDecode", "exception_type": "OutOfMemoryError"}]
							]
						}
					}
				}`))
				return
			}
			http.NotFound(w, r)
		}))
		defer srv.Close()

		tpl := sampleTextToImageTemplate()
		cap := &externalexec.MediaJobCapture{
			JobID:               "job-exec-err",
			FrozenAPIPromptJSON: tpl.APIPromptJSON,
			OutputBindings:      tpl.OutputBindings,
		}
		adapter := NewServerAdapterWithOptions(ServerOptions{HistoryPollInterval: 10 * time.Millisecond})
		defer adapter.Close()

		obs, err := adapter.ObserveMediaJob(context.Background(), testSameHostServerEndpoint(srv.URL, 1), cap, externalexec.ExternalJobReceipt{RemoteJobID: "pid-exec-err"}, nil)
		if err != nil {
			t.Fatalf("ObserveMediaJob: %v", err)
		}
		if obs.State != externalexec.ExternalJobStateFailed || obs.ReasonCode != runtimev1.ReasonCode_AI_PROVIDER_INTERNAL || !strings.Contains(obs.Detail, "VAEDecode") {
			t.Fatalf("expected Failed with VAEDecode detail, got %+v", obs)
		}
	})

	t.Run("corrupt_view_payload_rejected_before_sink", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/view" {
				_, _ = w.Write([]byte("<html>not an image</html>"))
				return
			}
			http.NotFound(w, r)
		}))
		defer srv.Close()

		tpl := sampleTextToImageTemplate()
		cap := &externalexec.MediaJobCapture{
			JobID:               "job-corrupt",
			FrozenAPIPromptJSON: tpl.APIPromptJSON,
			OutputBindings:      tpl.OutputBindings,
		}
		adapter := NewServerAdapter()
		defer adapter.Close()

		sinkCalled := false
		sink := externalexec.ArtifactSinkFunc(func(context.Context, string, string, io.Reader, int64) (externalexec.CollectedArtifact, error) {
			sinkCalled = true
			return externalexec.CollectedArtifact{}, nil
		})
		obs := externalexec.ExternalJobObservation{
			State: externalexec.ExternalJobStateCompleted,
			Outputs: []externalexec.ExternalOutputLocator{
				{OutputSlot: "result_image", NodeID: "9", OutputKey: "images", Filename: "bad.png", FileType: "output"},
			},
		}
		_, err := adapter.CollectMediaArtifacts(context.Background(), testSameHostServerEndpoint(srv.URL, 1), cap, obs, sink)
		if !errors.Is(err, ErrInvalidImageArtifact) {
			t.Fatalf("expected ErrInvalidImageArtifact, got %v", err)
		}
		if sinkCalled {
			t.Fatalf("ArtifactSink must not be called for corrupt /view bytes")
		}
	})
}

type stubLANResolver struct {
	ips []string
}

type wsAdmissionResolver struct{ resolved bool }

func (r *wsAdmissionResolver) LookupHost(context.Context, string) ([]string, error) {
	r.resolved = true
	return []string{"127.0.0.1"}, nil
}

func TestServerWebSocketAdmissionAfterResolution(t *testing.T) {
	var dials atomic.Int32
	resolver := new(wsAdmissionResolver)
	adapter := NewServerAdapterWithOptions(ServerOptions{ClientOptions: externalexec.ClientOptions{
		Resolver: resolver,
		DialFn: func(context.Context, string, string) (net.Conn, error) {
			dials.Add(1)
			return nil, errors.New("unexpected dial")
		},
	}})
	defer adapter.Close()
	denied := errors.New("executor changed while resolving")
	ctx := externalexec.WithOutboundGate(t.Context(), func(_ context.Context, handoff func() error) error {
		if resolver.resolved {
			return denied
		}
		return handoff()
	})
	_, err := adapter.dialWebSocket(ctx, testSameHostServerEndpoint("http://localhost:8188", 1), "client")
	if !errors.Is(err, denied) || dials.Load() != 0 {
		t.Fatalf("stale WebSocket admission: err=%v dials=%d", err, dials.Load())
	}
}

func (r stubLANResolver) LookupHost(context.Context, string) ([]string, error) {
	return append([]string(nil), r.ips...), nil
}

func TestAdapters_TransportErrorsNeverLeakResolvedLANIPOrSecret(t *testing.T) {
	const (
		lanHost    = "comfy-gpu.lan"
		resolvedIP = "192.168.1.42"
		secretTok  = "ultra-secret-comfy-bearer-token"
	)

	clientOpts := externalexec.ClientOptions{
		Resolver: stubLANResolver{ips: []string{resolvedIP}},
		DialFn: func(_ context.Context, network, addr string) (net.Conn, error) {
			return nil, &net.OpError{
				Op:   "dial",
				Net:  network,
				Addr: &net.TCPAddr{IP: net.ParseIP(resolvedIP), Port: 8188},
				Err:  errors.New("connection refused"),
			}
		},
	}

	assertNoLeak := func(t *testing.T, label string, detail string, err error) {
		t.Helper()
		checkStr := func(s string) {
			for _, forbidden := range []string{resolvedIP, lanHost, secretTok} {
				if strings.Contains(s, forbidden) {
					t.Fatalf("%s leaked %q in %q", label, forbidden, s)
				}
			}
		}
		checkStr(detail)
		for cur := err; cur != nil; cur = errors.Unwrap(cur) {
			checkStr(cur.Error())
		}
	}

	srvAdapter := NewServerAdapterWithOptions(ServerOptions{ClientOptions: clientOpts})
	defer srvAdapter.Close()
	epSrv := externalexec.ResolvedEndpoint{
		ExecutorID:  "exec-lan-srv",
		AdapterKind: externalexec.AdapterComfyUIServer,
		Locality:    externalexec.LocalityLAN,
		BaseURL:     "http://" + lanHost + ":8188",
		AuthKind:    externalexec.AuthBearerToken,
		BearerToken: secretTok,
		Generation:  1,
	}
	healthSrv, errSrv := srvAdapter.CheckEndpoint(context.Background(), epSrv)
	if errSrv == nil || healthSrv.OK {
		t.Fatalf("expected server LAN dial failure, got health=%+v err=%v", healthSrv, errSrv)
	}
	assertNoLeak(t, "ServerAdapter.CheckEndpoint", healthSrv.Detail, errSrv)

	v2Adapter := NewV2AdapterWithOptions(V2Options{ClientOptions: clientOpts})
	epV2 := externalexec.ResolvedEndpoint{
		ExecutorID:  "exec-lan-v2",
		AdapterKind: externalexec.AdapterComfyAPIV2,
		Locality:    externalexec.LocalityLAN,
		BaseURL:     "http://" + lanHost + ":8188",
		AuthKind:    externalexec.AuthBearerToken,
		BearerToken: secretTok,
		Generation:  1,
	}
	healthV2, errV2 := v2Adapter.CheckEndpoint(context.Background(), epV2)
	if errV2 == nil || healthV2.OK {
		t.Fatalf("expected v2 LAN dial failure, got health=%+v err=%v", healthV2, errV2)
	}
	assertNoLeak(t, "V2Adapter.CheckEndpoint", healthV2.Detail, errV2)

	tpl := sampleTextToImageTemplate()
	capV2 := &externalexec.MediaJobCapture{
		JobID:               "job-lan-dial-fail",
		IdempotencyKey:      "idem-lan-fail",
		FrozenAPIPromptJSON: tpl.APIPromptJSON,
		InputBindings:       tpl.InputBindings,
		OutputBindings:      tpl.OutputBindings,
	}
	receiptV2, subErrV2 := v2Adapter.SubmitMediaJob(context.Background(), epV2, capV2)
	if subErrV2 == nil {
		t.Fatalf("expected v2 SubmitMediaJob dial failure")
	}
	assertNoLeak(t, "V2Adapter.SubmitMediaJob", receiptV2.Detail, subErrV2)
}

type countingFailResolver struct {
	calls atomic.Int32
}

func (r *countingFailResolver) LookupHost(_ context.Context, host string) ([]string, error) {
	r.calls.Add(1)
	return nil, fmt.Errorf("no local DNS allowed for %s", host)
}

func generateComfyTestTLSLeaf(t *testing.T, dnsName string) (*x509.CertPool, tls.Certificate) {
	t.Helper()
	caKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	caTmpl := &x509.Certificate{
		SerialNumber:          big.NewInt(1),
		Subject:               pkix.Name{CommonName: "nimi-comfyui-test-ca"},
		NotBefore:             time.Now().Add(-time.Hour),
		NotAfter:              time.Now().Add(time.Hour),
		KeyUsage:              x509.KeyUsageCertSign | x509.KeyUsageCRLSign,
		BasicConstraintsValid: true,
		IsCA:                  true,
	}
	caDER, err := x509.CreateCertificate(rand.Reader, caTmpl, caTmpl, &caKey.PublicKey, caKey)
	if err != nil {
		t.Fatal(err)
	}
	caCert, err := x509.ParseCertificate(caDER)
	if err != nil {
		t.Fatal(err)
	}
	leafKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	leafTmpl := &x509.Certificate{
		SerialNumber: big.NewInt(2),
		Subject:      pkix.Name{CommonName: dnsName},
		DNSNames:     []string{dnsName},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	leafDER, err := x509.CreateCertificate(rand.Reader, leafTmpl, caCert, &leafKey.PublicKey, caKey)
	if err != nil {
		t.Fatal(err)
	}
	pool := x509.NewCertPool()
	pool.AddCert(caCert)
	return pool, tls.Certificate{
		Certificate: [][]byte{leafDER, caDER},
		PrivateKey:  leafKey,
	}
}

func TestServerAdapter_ProxyOnlyCloudWSSAndLANWS_ZeroLocalDNS(t *testing.T) {
	const (
		cloudHost = "proxy-only-cloud.comfy.example"
		lanHost   = "proxy-only-lan.comfy.example"
	)

	makeComfyHandler := func(wsSeen, promptSeen *atomic.Int32) http.Handler {
		upgrader := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch r.URL.Path {
			case "/object_info":
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(defaultComfyObjectInfoJSON()))
			case "/ws":
				// Upgrade writes the handshake before it returns. The client can
				// already submit /prompt while this handler is still in Upgrade.
				wsSeen.Add(1)
				conn, err := upgrader.Upgrade(w, r, nil)
				if err != nil {
					t.Errorf("upgrade proxied WebSocket: %v", err)
					return
				}
				go func() {
					defer func() { _ = conn.Close() }()
					for {
						if _, _, err := conn.ReadMessage(); err != nil {
							return
						}
					}
				}()
			case "/prompt":
				if wsSeen.Load() != 1 {
					t.Error("expected one WebSocket request before /prompt")
				}
				promptSeen.Add(1)
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(`{"prompt_id":"prompt-proxied-1","number":1,"node_errors":{}}`))
			default:
				http.NotFound(w, r)
			}
		})
	}

	// 1. Proxy-only Cloud HTTPS + WSS target.
	var cloudWS, cloudPrompt, cloudConnects atomic.Int32
	pool, cert := generateComfyTestTLSLeaf(t, cloudHost)
	cloudSrv := httptest.NewUnstartedServer(makeComfyHandler(&cloudWS, &cloudPrompt))
	cloudSrv.TLS = &tls.Config{Certificates: []tls.Certificate{cert}}
	cloudSrv.StartTLS()
	defer cloudSrv.Close()

	// 2. Proxy-only LAN HTTP + WS target.
	var lanWS, lanPrompt, lanConnects, lanHTTPProxyHits atomic.Int32
	lanSrv := httptest.NewServer(makeComfyHandler(&lanWS, &lanPrompt))
	defer lanSrv.Close()

	// Forward HTTP + CONNECT proxy routing cloudHost -> cloudSrv and lanHost -> lanSrv.
	proxySrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodConnect {
			var dest string
			switch {
			case strings.HasPrefix(r.Host, cloudHost+":"):
				cloudConnects.Add(1)
				dest = cloudSrv.Listener.Addr().String()
			case strings.HasPrefix(r.Host, lanHost+":"):
				lanConnects.Add(1)
				dest = lanSrv.Listener.Addr().String()
			default:
				http.Error(w, "unknown target", http.StatusBadGateway)
				return
			}
			upstream, err := (&net.Dialer{Timeout: 5 * time.Second}).DialContext(r.Context(), "tcp", dest)
			if err != nil {
				http.Error(w, err.Error(), http.StatusBadGateway)
				return
			}
			clientConn, _, err := w.(http.Hijacker).Hijack()
			if err != nil {
				_ = upstream.Close()
				return
			}
			_, _ = io.WriteString(clientConn, "HTTP/1.1 200 Connection Established\r\n\r\n")
			go func() {
				defer func() { _ = upstream.Close(); _ = clientConn.Close() }()
				_, _ = io.Copy(upstream, clientConn)
			}()
			go func() {
				defer func() { _ = upstream.Close(); _ = clientConn.Close() }()
				_, _ = io.Copy(clientConn, upstream)
			}()
			return
		}

		// Plain HTTP forward proxy for LAN /prompt requests.
		lanHTTPProxyHits.Add(1)
		fwdURL := lanSrv.URL + r.URL.RequestURI()
		if strings.HasPrefix(r.URL.RequestURI(), "http://") {
			fwdURL = lanSrv.URL + r.URL.Path
			if r.URL.RawQuery != "" {
				fwdURL += "?" + r.URL.RawQuery
			}
		}
		fwdReq, err := http.NewRequestWithContext(r.Context(), r.Method, fwdURL, r.Body)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadGateway)
			return
		}
		fwdReq.Header = r.Header.Clone()
		resp, err := http.DefaultClient.Do(fwdReq)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadGateway)
			return
		}
		defer func() { _ = resp.Body.Close() }()
		for k, vs := range resp.Header {
			for _, v := range vs {
				w.Header().Add(k, v)
			}
		}
		w.WriteHeader(resp.StatusCode)
		_, _ = io.Copy(w, resp.Body)
	}))
	defer proxySrv.Close()

	noDNS := &countingFailResolver{}
	pr := endpointsec.NewProxyResolverWithOptions(endpointsec.ProxyResolverOptions{
		Config: endpointsec.ProxyConfig{
			HTTPProxy:  proxySrv.URL,
			HTTPSProxy: proxySrv.URL,
		},
		DisableOSProxy: true,
	})
	adapter := NewServerAdapterWithOptions(ServerOptions{
		ClientOptions: externalexec.ClientOptions{
			Resolver:      noDNS,
			RootCAs:       pool,
			ProxyResolver: pr,
		},
	})
	defer adapter.Close()

	tpl := sampleTextToImageTemplate()

	// Cloud WSS + HTTPS /prompt
	epCloud := externalexec.ResolvedEndpoint{
		ExecutorID:  "exec-cloud-proxy-only",
		AdapterKind: externalexec.AdapterComfyUIServer,
		Locality:    externalexec.LocalityCloud,
		BaseURL:     "https://" + cloudHost,
		AuthKind:    externalexec.AuthNone,
		Generation:  1,
	}
	capCloud := &externalexec.MediaJobCapture{
		JobID:               "job-cloud-proxy-ws",
		IdempotencyKey:      "idem-cloud-proxy-ws",
		FrozenAPIPromptJSON: tpl.APIPromptJSON,
		InputBindings:       tpl.InputBindings,
		OutputBindings:      tpl.OutputBindings,
	}
	receiptCloud, err := adapter.SubmitMediaJob(context.Background(), epCloud, capCloud)
	if err != nil {
		t.Fatalf("SubmitMediaJob(cloud proxy-only wss): %v", err)
	}
	if receiptCloud.RemoteJobID != "prompt-proxied-1" {
		t.Fatalf("cloud RemoteJobID = %q, want prompt-proxied-1", receiptCloud.RemoteJobID)
	}
	if cloudWS.Load() != 1 || cloudPrompt.Load() != 1 {
		t.Fatalf("expected cloud WS=1 and /prompt=1, got ws=%d prompt=%d", cloudWS.Load(), cloudPrompt.Load())
	}
	if cloudConnects.Load() < 2 {
		t.Fatalf("expected CONNECT tunnels for both wss and https /prompt, got %d", cloudConnects.Load())
	}

	// LAN WS + HTTP /prompt
	epLAN := externalexec.ResolvedEndpoint{
		ExecutorID:  "exec-lan-proxy-only",
		AdapterKind: externalexec.AdapterComfyUIServer,
		Locality:    externalexec.LocalityLAN,
		BaseURL:     "http://" + lanHost + ":8188",
		AuthKind:    externalexec.AuthNone,
		Generation:  1,
	}
	capLAN := &externalexec.MediaJobCapture{
		JobID:               "job-lan-proxy-ws",
		IdempotencyKey:      "idem-lan-proxy-ws",
		FrozenAPIPromptJSON: tpl.APIPromptJSON,
		InputBindings:       tpl.InputBindings,
		OutputBindings:      tpl.OutputBindings,
	}
	receiptLAN, err := adapter.SubmitMediaJob(context.Background(), epLAN, capLAN)
	if err != nil {
		t.Fatalf("SubmitMediaJob(lan proxy-only ws): %v", err)
	}
	if receiptLAN.RemoteJobID != "prompt-proxied-1" {
		t.Fatalf("lan RemoteJobID = %q, want prompt-proxied-1", receiptLAN.RemoteJobID)
	}
	if lanWS.Load() != 1 || lanPrompt.Load() != 1 || lanConnects.Load() != 1 || lanHTTPProxyHits.Load() < 1 {
		t.Fatalf("unexpected LAN proxy counts: ws=%d prompt=%d connects=%d httpProxy=%d",
			lanWS.Load(), lanPrompt.Load(), lanConnects.Load(), lanHTTPProxyHits.Load())
	}
	if noDNS.calls.Load() != 0 {
		t.Fatalf("expected 0 local DNS lookups for proxy-only ComfyUI targets, got %d", noDNS.calls.Load())
	}
}

func TestServerAdapter_VideoGenerateOutputRetrievalAndValidation(t *testing.T) {
	mp4Bytes := validMP4VideoBytes()
	webmBytes := validWebMVideoBytes()

	cases := []struct {
		name         string
		outputKey    string
		filename     string
		expectedMime string
		payload      []byte
		wantMime     string
		wantErr      bool
	}{
		{
			name:         "save_video_mp4",
			outputKey:    "videos",
			filename:     "ComfyUI_00001_.mp4",
			expectedMime: "video/mp4",
			payload:      mp4Bytes,
			wantMime:     "video/mp4",
		},
		{
			name:         "vhs_video_combine_gifs_bucket_webm",
			outputKey:    "gifs",
			filename:     "AnimateDiff_00001_.webm",
			expectedMime: "video/webm",
			payload:      webmBytes,
			wantMime:     "video/webm",
		},
		{
			name:         "reject_still_png_on_video_generate",
			outputKey:    "videos",
			filename:     "fake.mp4",
			expectedMime: "video/mp4",
			payload:      testPNGPayload,
			wantErr:      true,
		},
		{
			name:         "reject_html_error_on_video_generate",
			outputKey:    "videos",
			filename:     "broken.mp4",
			expectedMime: "video/mp4",
			payload:      []byte("<html>not a video</html>"),
			wantErr:      true,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch {
				case r.Method == http.MethodGet && r.URL.Path == "/history/prompt-vid-1":
					w.Header().Set("Content-Type", "application/json")
					_, _ = fmt.Fprintf(w, `{
						"prompt-vid-1": {
							"outputs": {
								"9": {
									%q: [
										{"filename": %q, "subfolder": "video_out", "type": "output"}
									]
								}
							},
							"status": {"status_str": "success", "completed": true}
						}
					}`, tc.outputKey, tc.filename)
				case r.Method == http.MethodGet && r.URL.Path == "/view":
					if r.URL.Query().Get("filename") != tc.filename || r.URL.Query().Get("subfolder") != "video_out" {
						http.Error(w, "bad view query", http.StatusBadRequest)
						return
					}
					w.Header().Set("Content-Type", "application/octet-stream")
					_, _ = w.Write(tc.payload)
				default:
					http.NotFound(w, r)
				}
			}))
			defer srv.Close()

			cap := &externalexec.MediaJobCapture{
				JobID:              "job-vid-" + tc.name,
				TargetID:           "t-vid",
				CapabilityContract: aicapabilities.VideoGenerate,
				FrozenAPIPromptJSON: `{
					"6": {"class_type": "CLIPTextEncode", "inputs": {"text": "waves"}},
					"9": {"class_type": "SaveVideo", "inputs": {"video": ["6", 0]}}
				}`,
				OutputBindings: []externalexec.ComfyOutputBinding{
					{OutputSlot: "result_video", NodeID: "9", OutputKey: tc.outputKey, ExpectedMimeType: tc.expectedMime, Required: true},
				},
			}

			adapter := NewServerAdapterWithOptions(ServerOptions{
				HistoryPollInterval: 10 * time.Millisecond,
				WSFallbackPoll:      10 * time.Millisecond,
			})
			defer adapter.Close()

			ep := testSameHostServerEndpoint(srv.URL, 1)
			obs, err := adapter.ObserveMediaJob(context.Background(), ep, cap, externalexec.ExternalJobReceipt{RemoteJobID: "prompt-vid-1"}, nil)
			if err != nil {
				t.Fatalf("ObserveMediaJob: %v", err)
			}
			if obs.State != externalexec.ExternalJobStateCompleted || len(obs.Outputs) != 1 {
				t.Fatalf("unexpected observation: %+v", obs)
			}

			var saved []byte
			sinkCalled := false
			sink := externalexec.ArtifactSinkFunc(func(_ context.Context, slot, mime string, body io.Reader, _ int64) (externalexec.CollectedArtifact, error) {
				sinkCalled = true
				b, err := io.ReadAll(body)
				saved = b
				return externalexec.CollectedArtifact{ArtifactID: "art-vid", OutputSlot: slot, MimeType: mime, SizeBytes: int64(len(b))}, err
			})
			collected, err := adapter.CollectMediaArtifacts(context.Background(), ep, cap, obs, sink)
			if tc.wantErr {
				if err == nil {
					t.Fatalf("expected validation error for %s, got collected=%+v", tc.name, collected)
				}
				if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_OUTPUT_INVALID {
					t.Fatalf("reason = %v (ok=%v), want AI_OUTPUT_INVALID", reason, ok)
				}
				if sinkCalled {
					t.Fatalf("ArtifactSink must not be called for invalid video payload")
				}
				return
			}
			if err != nil {
				t.Fatalf("CollectMediaArtifacts(%s): %v", tc.name, err)
			}
			if len(collected) != 1 || collected[0].OutputSlot != "result_video" || collected[0].MimeType != tc.wantMime || !bytes.Equal(saved, tc.payload) {
				t.Fatalf("unexpected collected video: %+v (saved=%d bytes)", collected, len(saved))
			}
		})
	}
}

func TestServerAdapter_VideoGenerateOfficialSaveVideoAndVHSUpstreamHistoryFormat(t *testing.T) {
	mp4Bytes := validMP4VideoBytes()
	webmBytes := validWebMVideoBytes()

	t.Run("official_save_video_default_images_bucket_mp4", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch {
			case r.Method == http.MethodGet && r.URL.Path == "/history/prompt-save-video-upstream":
				// Fixed upstream ComfyUI SaveVideo / PreviewVideo /history format:
				// files are emitted under outputs[node_id].images alongside animated:[true].
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(`{
					"prompt-save-video-upstream": {
						"outputs": {
							"9": {
								"images": [
									{"filename": "out.mp4", "subfolder": "video", "type": "output"}
								],
								"animated": [true]
							}
						},
						"status": {"status_str": "success", "completed": true}
					}
				}`))
			case r.Method == http.MethodGet && r.URL.Path == "/view":
				if r.URL.Query().Get("filename") != "out.mp4" ||
					r.URL.Query().Get("subfolder") != "video" ||
					r.URL.Query().Get("type") != "output" {
					http.Error(w, "bad view query", http.StatusBadRequest)
					return
				}
				w.Header().Set("Content-Type", "video/mp4")
				_, _ = w.Write(mp4Bytes)
			default:
				http.NotFound(w, r)
			}
		}))
		defer srv.Close()

		cap := &externalexec.MediaJobCapture{
			JobID:              "job-upstream-save-video",
			TargetID:           "t-save-video",
			CapabilityContract: aicapabilities.VideoGenerate,
			FrozenAPIPromptJSON: `{
				"6": {"class_type": "CLIPTextEncode", "inputs": {"text": "alpine train"}},
				"9": {"class_type": "SaveVideo", "inputs": {"video": ["6", 0]}}
			}`,
			OutputBindings: []externalexec.ComfyOutputBinding{
				{OutputSlot: "result_video", NodeID: "9", OutputKey: "images", ExpectedMimeType: "video/mp4", Required: true},
			},
		}

		adapter := NewServerAdapterWithOptions(ServerOptions{
			HistoryPollInterval: 10 * time.Millisecond,
			WSFallbackPoll:      10 * time.Millisecond,
		})
		defer adapter.Close()

		ep := testSameHostServerEndpoint(srv.URL, 1)
		obs, err := adapter.ObserveMediaJob(context.Background(), ep, cap, externalexec.ExternalJobReceipt{RemoteJobID: "prompt-save-video-upstream"}, nil)
		if err != nil {
			t.Fatalf("ObserveMediaJob(SaveVideo): %v", err)
		}
		if obs.State != externalexec.ExternalJobStateCompleted || len(obs.Outputs) != 1 {
			t.Fatalf("unexpected observation: %+v", obs)
		}

		var saved []byte
		sink := externalexec.ArtifactSinkFunc(func(_ context.Context, slot, mime string, body io.Reader, _ int64) (externalexec.CollectedArtifact, error) {
			b, err := io.ReadAll(body)
			saved = b
			return externalexec.CollectedArtifact{ArtifactID: "art-save-video", OutputSlot: slot, MimeType: mime, SizeBytes: int64(len(b))}, err
		})
		collected, err := adapter.CollectMediaArtifacts(context.Background(), ep, cap, obs, sink)
		if err != nil {
			t.Fatalf("CollectMediaArtifacts(SaveVideo): %v", err)
		}
		if len(collected) != 1 || collected[0].OutputSlot != "result_video" || collected[0].MimeType != "video/mp4" || !bytes.Equal(saved, mp4Bytes) {
			t.Fatalf("unexpected collected SaveVideo artifact: %+v (saved=%d bytes)", collected, len(saved))
		}
	})

	t.Run("vhs_video_combine_gifs_bucket_webm", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch {
			case r.Method == http.MethodGet && r.URL.Path == "/history/prompt-vhs-upstream":
				// Fixed upstream VHS_VideoCombine /history format emits under outputs[node_id].gifs.
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(`{
					"prompt-vhs-upstream": {
						"outputs": {
							"12": {
								"gifs": [
									{"filename": "vhs_out.webm", "subfolder": "video", "type": "output"}
								],
								"animated": [true]
							}
						},
						"status": {"status_str": "success", "completed": true}
					}
				}`))
			case r.Method == http.MethodGet && r.URL.Path == "/view":
				if r.URL.Query().Get("filename") != "vhs_out.webm" ||
					r.URL.Query().Get("subfolder") != "video" ||
					r.URL.Query().Get("type") != "output" {
					http.Error(w, "bad view query", http.StatusBadRequest)
					return
				}
				w.Header().Set("Content-Type", "video/webm")
				_, _ = w.Write(webmBytes)
			default:
				http.NotFound(w, r)
			}
		}))
		defer srv.Close()

		cap := &externalexec.MediaJobCapture{
			JobID:              "job-upstream-vhs",
			TargetID:           "t-vhs",
			CapabilityContract: aicapabilities.VideoGenerate,
			FrozenAPIPromptJSON: `{
				"6": {"class_type": "CLIPTextEncode", "inputs": {"text": "ocean waves"}},
				"12": {"class_type": "VHS_VideoCombine", "inputs": {"images": ["6", 0]}}
			}`,
			OutputBindings: []externalexec.ComfyOutputBinding{
				{OutputSlot: "result_video", NodeID: "12", OutputKey: "gifs", ExpectedMimeType: "video/webm", Required: true},
			},
		}

		adapter := NewServerAdapterWithOptions(ServerOptions{
			HistoryPollInterval: 10 * time.Millisecond,
			WSFallbackPoll:      10 * time.Millisecond,
		})
		defer adapter.Close()

		ep := testSameHostServerEndpoint(srv.URL, 1)
		obs, err := adapter.ObserveMediaJob(context.Background(), ep, cap, externalexec.ExternalJobReceipt{RemoteJobID: "prompt-vhs-upstream"}, nil)
		if err != nil {
			t.Fatalf("ObserveMediaJob(VHS): %v", err)
		}
		if obs.State != externalexec.ExternalJobStateCompleted || len(obs.Outputs) != 1 {
			t.Fatalf("unexpected observation: %+v", obs)
		}

		var saved []byte
		sink := externalexec.ArtifactSinkFunc(func(_ context.Context, slot, mime string, body io.Reader, _ int64) (externalexec.CollectedArtifact, error) {
			b, err := io.ReadAll(body)
			saved = b
			return externalexec.CollectedArtifact{ArtifactID: "art-vhs", OutputSlot: slot, MimeType: mime, SizeBytes: int64(len(b))}, err
		})
		collected, err := adapter.CollectMediaArtifacts(context.Background(), ep, cap, obs, sink)
		if err != nil {
			t.Fatalf("CollectMediaArtifacts(VHS): %v", err)
		}
		if len(collected) != 1 || collected[0].OutputSlot != "result_video" || collected[0].MimeType != "video/webm" || !bytes.Equal(saved, webmBytes) {
			t.Fatalf("unexpected collected VHS artifact: %+v (saved=%d bytes)", collected, len(saved))
		}
	})
}
