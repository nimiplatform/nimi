package nimillm

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/binary"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
)

func TestSpaitialExplicitStopRequiresFreshRequestAndTerminalProof(t *testing.T) {
	for _, termination := range []string{"cancel", "deadline"} {
		for _, outcome := range []string{"confirmed", "unconfirmed", "failed"} {
			t.Run(termination+"/"+outcome, func(t *testing.T) {
				var posts, cancels atomic.Int32
				server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					w.Header().Set("Content-Type", "application/json")
					switch r.URL.Path {
					case "/v1/worlds":
						posts.Add(1)
						_ = json.NewEncoder(w).Encode(map[string]any{"request_id": "req_cleanup"})
					case "/v1/worlds/requests/req_cleanup/cancel":
						cancels.Add(1)
						if outcome == "failed" {
							w.WriteHeader(http.StatusServiceUnavailable)
							return
						}
						_ = json.NewEncoder(w).Encode(map[string]any{"accepted": true})
					case "/v1/worlds/requests/req_cleanup/status":
						state := "PROCESSING"
						if cancels.Load() > 0 && outcome == "confirmed" {
							state = "CANCELLED"
						}
						_ = json.NewEncoder(w).Encode(map[string]any{"request_id": "req_cleanup", "status": state})
					default:
						http.NotFound(w, r)
					}
				}))
				defer server.Close()
				ctx, cancel := context.WithTimeout(loopbackProviderTestContext(context.Background()), 60*time.Millisecond)
				defer cancel()
				cfg := MediaAdapterConfig{BaseURL: server.URL, APIKey: "test-key", AllowLoopbackEndpoint: true}
				var submitted map[string]any
				if err := spaitialJSON(nativeCreateRequest(ctx), cfg, http.MethodPost, "/v1/worlds", map[string]any{"model": "echo-2", "input": map[string]any{"type": "text", "prompt": "A room"}}, "nimi-world-cleanup", &submitted); err != nil {
					t.Fatalf("submit: %v", err)
				}
				taskID := ValueAsString(submitted["request_id"])
				if taskID != "req_cleanup" || posts.Load() != 1 || cancels.Load() != 0 {
					t.Fatalf("handoff: id=%q posts=%d cancels=%d", taskID, posts.Load(), cancels.Load())
				}
				if termination == "cancel" {
					cancel()
				}
				<-ctx.Done()
				if cancels.Load() != 0 {
					t.Fatal("observer end canceled native work")
				}
				cleanup, err := DeleteProviderAsyncTask(loopbackProviderTestContext(context.Background()), DialectSpAItialWorlds, taskID, cfg)
				if posts.Load() != 1 || cancels.Load() != 1 {
					t.Fatalf("explicit stop IO: posts=%d cancels=%d", posts.Load(), cancels.Load())
				}

				want := ProviderTaskCleanupUnconfirmed
				if outcome == "confirmed" {
					want = ProviderTaskCleanupCanceled
				} else if outcome == "failed" {
					want = ProviderTaskCleanupFailed
				}
				if cleanup != want {
					t.Fatalf("cleanup=%v want=%v err=%v", cleanup, want, err)
				}
			})
		}
	}
}

func TestSpaitialCompletedTaskResultDeadlineDoesNotCancel(t *testing.T) {
	var cancels, results atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v1/worlds/requests/req_done/status":
			_ = json.NewEncoder(w).Encode(map[string]any{"request_id": "req_done", "status": "COMPLETED"})
		case "/v1/worlds/requests/req_done":
			results.Add(1)
			<-r.Context().Done()
		case "/v1/worlds/requests/req_done/cancel":
			cancels.Add(1)
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	ctx, cancel := context.WithTimeout(loopbackProviderTestContext(context.Background()), 300*time.Millisecond)
	defer cancel()
	receipt := &AsyncTaskReceipt{
		Version:           AsyncTaskReceiptVersion,
		DialectID:         DialectSpAItialWorlds,
		Capability:        aicapabilities.WorldGenerate,
		TaskID:            "req_done",
		QueryPathTemplate: "/v1/worlds/requests/{task_id}/status",
		EndpointOrigin:    server.URL,
		BindingOwner:      "spaitial",
		ExpectedMIME:      WorldBundleMIME,
	}
	target := DialectTarget{Provider: "spaitial", ModelID: "echo-2", Endpoint: server.URL, APIKey: "test-key", AllowLoopback: true}
	state, _, err := NewSpAItialWorldsDialect().ObserveTask(ctx, target, receipt)
	if state.IsTerminal() {
		t.Fatal("result read timeout terminalized remote task")
	}

	if err == nil || results.Load() != 1 || cancels.Load() != 0 {
		t.Fatalf("err=%v result reads=%d completed-task cancel attempts=%d", err, results.Load(), cancels.Load())
	}
}

func TestSpaitialControlCredentialNeverFollowsRedirect(t *testing.T) {
	hits := 0
	destination := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		t.Error("control request followed redirect")
	}))
	defer destination.Close()
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, destination.URL, http.StatusFound)
	}))
	defer proxy.Close()
	var out map[string]any
	err := spaitialJSON(loopbackProviderTestContext(context.Background()), MediaAdapterConfig{BaseURL: proxy.URL, APIKey: "test-key"}, http.MethodGet, "/v1/models", nil, "", &out)
	if err == nil || hits != 0 {
		t.Fatalf("redirect err=%v hits=%d", err, hits)
	}
	for _, raw := range []string{
		"https://api.spaitial.ai.evil.example",
		"https://api.spaitial.ai:8443",
		"https://api.spaitial.ai/path",
		"https://key@api.spaitial.ai",
		"http://api.spaitial.ai",
	} {
		if _, err := spaitialControlOrigin(context.Background(), raw); err == nil {
			t.Errorf("uncontrolled origin accepted: %s", raw)
		}
	}
}

func TestSpaitialCancelAcknowledgmentIsNotConfirmedStop(t *testing.T) {
	for _, state := range []string{"PROCESSING", "CANCELLED"} {
		t.Run(state, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if strings.HasSuffix(r.URL.Path, "/cancel") {
					_ = json.NewEncoder(w).Encode(map[string]any{"request_id": "req_owned", "accepted": true})
					return
				}
				_ = json.NewEncoder(w).Encode(map[string]any{"request_id": "req_owned", "status": state})
			}))
			defer server.Close()
			outcome, err := DeleteProviderAsyncTask(loopbackProviderTestContext(context.Background()), DialectSpAItialWorlds, "req_owned", MediaAdapterConfig{BaseURL: server.URL, APIKey: "test-key", AllowLoopbackEndpoint: true})
			want := ProviderTaskCleanupUnconfirmed
			if state == "CANCELLED" {
				want = ProviderTaskCleanupCanceled
			}
			if err != nil || outcome != want {
				t.Fatalf("outcome=%v err=%v", outcome, err)
			}
		})
	}
}

func TestSpaitialLostReceiptNeverReplaysCapturedCreate(t *testing.T) {
	var mu sync.Mutex
	var firstBody []byte
	posts, creations, waits := 0, 0, 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/worlds" || r.Method != http.MethodPost || r.Header.Get("Idempotency-Key") != "nimi-world-captured" {
			t.Error("changed operation identity or attempted another endpoint")
		}
		body, _ := io.ReadAll(r.Body)
		mu.Lock()
		posts++
		first := posts == 1
		if first {
			firstBody = bytes.Clone(body)
			creations++
		} else if !bytes.Equal(firstBody, body) {
			t.Error("receipt replay changed captured body")
		}
		mu.Unlock()
		if first {
			conn, _, err := w.(http.Hijacker).Hijack()
			if err != nil {
				t.Error(err)
				return
			}
			_ = conn.Close()
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"request_id": "req_original"})
	}))
	defer server.Close()
	ctx := WithProviderPollWait(loopbackProviderTestContext(context.Background()), func(context.Context, time.Duration) error { waits++; return nil })
	payload := map[string]any{"model": "echo-2", "input": map[string]any{"type": "file_id", "file_id": "file_captured", "is_pano": true}}
	var result map[string]any
	err := spaitialJSON(nativeCreateRequest(ctx), MediaAdapterConfig{BaseURL: server.URL, APIKey: "test-key"}, http.MethodPost, "/v1/worlds", payload, "nimi-world-captured", &result)
	mu.Lock()
	defer mu.Unlock()
	if err == nil || result["request_id"] != nil || posts != 1 || creations != 1 || waits != 0 {
		t.Fatalf("receipt result=%v err=%v posts=%d creations=%d waits=%d", result, err, posts, creations, waits)
	}
}

func TestSpaitialCreateNeverRetriesTransportOrAdmissionErrors(t *testing.T) {
	for _, code := range []int{http.StatusUnauthorized, http.StatusBadRequest, http.StatusConflict, http.StatusServiceUnavailable} {
		t.Run(http.StatusText(code), func(t *testing.T) {
			posts := 0
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				posts++
				w.WriteHeader(code)
				_, _ = w.Write([]byte(`{"error":{"code":"rejected","message":"rejected"}}`))
			}))
			defer server.Close()
			ctx := WithProviderPollWait(loopbackProviderTestContext(context.Background()), func(context.Context, time.Duration) error { return nil })
			var result map[string]any
			err := spaitialJSON(nativeCreateRequest(ctx), MediaAdapterConfig{BaseURL: server.URL, APIKey: "test-key"}, http.MethodPost, "/v1/worlds", map[string]any{"input": map[string]any{"type": "text", "prompt": "captured"}}, "nimi-world-captured", &result)
			if err == nil || posts != 1 {
				t.Fatalf("err=%v attempts=%d want=1", err, posts)
			}
		})
	}
}

func spaitialSPZFixture(t *testing.T) []byte {
	t.Helper()
	raw := make([]byte, 36)
	binary.LittleEndian.PutUint32(raw, 0x5053474e)
	binary.LittleEndian.PutUint32(raw[4:], 3)
	binary.LittleEndian.PutUint32(raw[8:], 1)
	raw[13] = 12
	var buffer bytes.Buffer
	writer := gzip.NewWriter(&buffer)
	if _, err := writer.Write(raw); err != nil {
		t.Fatal(err)
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	return buffer.Bytes()
}

func TestSpaitialSceneStreamRejectsTruncationAndCRCFailure(t *testing.T) {
	valid := spaitialSPZFixture(t)
	corrupted := bytes.Clone(valid)
	corrupted[len(corrupted)-8] ^= 1
	for _, data := range [][]byte{valid[:len(valid)-5], corrupted, []byte("not-spz")} {
		body := verifiedSpaitialSPZStream(io.NopCloser(bytes.NewReader(data)))
		_, err := io.ReadAll(body)
		_ = body.Close()
		if err == nil {
			t.Fatal("incomplete or invalid scene accepted")
		}
	}
}
