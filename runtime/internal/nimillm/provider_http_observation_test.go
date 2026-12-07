package nimillm

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
)

func captureProviderLogs(t *testing.T) *bytes.Buffer {
	t.Helper()
	var buffer bytes.Buffer
	previous := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&buffer, &slog.HandlerOptions{Level: slog.LevelDebug})))
	t.Cleanup(func() { slog.SetDefault(previous) })
	return &buffer
}

func TestWorldLabsJSONObservationIdentifiesTransportStageWithoutSensitiveData(t *testing.T) {
	logs := captureProviderLogs(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/drop" {
			conn, _, err := w.(http.Hijacker).Hijack()
			if err != nil {
				t.Error(err)
				return
			}
			_ = conn.Close()
			return
		}
		w.WriteHeader(http.StatusPaymentRequired)
		_, _ = w.Write([]byte(`{"detail":"private provider body"}`))
	}))
	defer server.Close()
	ctx := WithMediaAdapterEndpointPolicy(context.Background(), MediaAdapterConfig{AllowLoopbackEndpoint: true})
	for _, path := range []string{"/drop", "/credits"} {
		var result map[string]any
		err := doJSONRequestWithHeadersAndObservation(ctx, http.MethodPost, server.URL+path+"?token=private-query", "", map[string]any{"world_prompt": "private prompt"}, &result, map[string]string{"WLT-Api-Key": "private-credential"}, time.Second, DialectWorldLabsWorlds)
		if err == nil {
			t.Fatal("failed provider request succeeded")
		}
		if path == "/credits" {
			reason, ok := grpcerr.ExtractReasonCode(err)
			if !ok || reason != runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED {
				t.Fatalf("HTTP 402 must retain its payment refusal even with an unfamiliar body: %v", err)
			}
			metadata := extractErrorInfoMetadata(err)
			if metadata["action_hint"] != "replenish_provider_balance_or_adjust_quota" {
				t.Fatalf("payment refusal lost its account recovery action: %v", metadata)
			}
			assertProviderMessageAbsent(t, metadata)
		}
	}
	text := logs.String()
	for _, want := range []string{"backend=worldlabs.worlds", "phase=awaiting_response", "failure_class=", "status=402"} {
		if !strings.Contains(text, want) {
			t.Fatalf("missing %q: %s", want, text)
		}
	}
	for _, secret := range []string{"private-query", "private prompt", "private-credential", "private provider body"} {
		if strings.Contains(text, secret) {
			t.Fatalf("sensitive provider diagnostic leaked %q", secret)
		}
	}
}

func TestDashScopeVideoObservationsSeparateSubmitPollAndArtifactFailures(t *testing.T) {
	for _, failure := range []string{"", "submit", "poll", "artifact"} {
		t.Run("failure_"+failure, func(t *testing.T) {
			logs := captureProviderLogs(t)
			polls := 0
			var server *httptest.Server
			server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				w.Header().Set("x-request-id", "request-header-1")
				stage := ""
				switch r.URL.Path {
				case "/api/v1/services/aigc/video-generation/video-synthesis":
					stage = "submit"
				case "/api/v1/tasks/task-video-1":
					stage = "poll"
				case "/private-signed-path.mp4":
					stage = "artifact"
				default:
					http.NotFound(w, r)
					return
				}
				if stage == failure {
					w.WriteHeader(http.StatusServiceUnavailable)
					_, _ = w.Write([]byte(`{"message":"private raw response body"}`))
					return
				}
				if stage == "artifact" {
					w.Header().Set("Content-Type", "video/mp4")
					_, _ = w.Write([]byte{0x00, 0x00, 0x00, 0x18, 'f', 't', 'y', 'p', 'm', 'p', '4', '2', 0x00, 0x00, 0x00, 0x00, 'm', 'p', '4', '2', 'i', 's', 'o', 'm'})
					return
				}
				status := "PENDING"
				if stage == "poll" {
					polls++
					if polls == 3 {
						status = "RUNNING"
					} else if polls > 3 {
						status = "SUCCEEDED"
					}
				}
				_ = json.NewEncoder(w).Encode(map[string]any{
					"request_id": "request-body-1",
					"output": map[string]any{"task_id": "task-video-1", "task_status": status,
						"video_url": server.URL + "/private-signed-path.mp4?access_token=private-query"},
				})
			}))
			defer server.Close()

			dialect := NewDashScopeVideoDialect()
			target := DialectTarget{Provider: "dashscope", ModelID: "wan2.7-t2v", Endpoint: server.URL, APIKey: "private-credential", AllowLoopback: true}
			receipt, err := dialect.SubmitVideo(context.Background(), target, &VideoRequest{Prompt: "private prompt"}, nil)
			var result MediaExecutionResult
			if failure != "submit" {
				if err != nil || polls != 0 || receipt == nil {
					t.Fatalf("submit failed unexpectedly: err=%v polls=%d receipt=%v", err, polls, receipt)
				}
				var observation *AsyncTaskObservation
				var state AsyncTaskState
				for freshGet := 0; freshGet < 4; freshGet++ {
					state, observation, err = dialect.ObserveTask(context.Background(), target, receipt)
					if err != nil || state.IsTerminal() {
						break
					}
				}
				if err == nil && state == AsyncTaskStateSucceeded {
					result.Artifacts = observation.Artifacts
					result.ArtifactBodies, err = dialect.OpenArtifacts(context.Background(), target, receipt, observation)
				}
			}

			if (err != nil) != (failure != "") {
				t.Fatalf("failure=%q error=%v", failure, err)
			}
			for _, body := range result.ArtifactBodies {
				if body.Stream != nil {
					_ = body.Stream.Close()
				}
			}
			text := logs.String()
			for _, secret := range []string{"private-credential", "private prompt", "private raw response body", "private-signed-path", "private-query", "access_token"} {
				if strings.Contains(text, secret) {
					t.Fatalf("provider diagnostic leaked %q", secret)
				}
			}
		})
	}
}

// A provider failure names how far the request got, the status and the
// provider's request ID, and never the credential, query or body.
func TestProviderHTTPObservationRecordsPhasesWithoutSecrets(t *testing.T) {
	const apiKey = "sk-test-credential-value" // pragma: allowlist secret
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/overloaded":
			w.Header().Set("x-request-id", "req_abc123")
			w.WriteHeader(529)
			_, _ = w.Write([]byte(`{"error":{"type":"overloaded_error","message":"secret body text"}}`))
		case "/v1/drop":
			connection, _, err := w.(http.Hijacker).Hijack()
			if err == nil {
				_ = connection.Close()
			}
		default:
			w.Header().Set("request-id", "req_ok_1")
			_, _ = w.Write([]byte(`{}`))
		}
	}))
	t.Cleanup(server.Close)
	logs := captureProviderLogs(t)
	backend := newBackend("cloud-test", server.URL, apiKey, nil, 5*time.Second, server.Client().Transport, false, true)

	send := func(ctx context.Context, path string) {
		t.Helper()
		request, err := backend.newRequest(ctx, http.MethodPost, server.URL+path+"?key="+apiKey, strings.NewReader(`{"prompt":"secret prompt"}`))
		if err != nil {
			t.Fatal(err)
		}
		if response, err := backend.do(request); err == nil {
			_ = response.Body.Close()
		}
	}
	send(context.Background(), "/v1/overloaded")
	send(context.Background(), "/v1/drop")
	send(context.Background(), "/v1/ok")
	canceled, cancel := context.WithCancel(context.Background())
	cancel()
	send(canceled, "/v1/ok")

	text := logs.String()
	for _, want := range []string{
		`msg="provider http error status" backend=cloud-test method=POST path=/v1/overloaded phase=response`,
		"status=529 request_id=req_abc123",
		`msg="provider http request failed" backend=cloud-test method=POST path=/v1/drop phase=awaiting_response`,
		`msg="provider http observation" backend=cloud-test method=POST path=/v1/ok phase=response`,
		"status=200 request_id=req_ok_1",
		`msg="provider http request canceled"`,
	} {
		if !strings.Contains(text, want) {
			t.Errorf("logs lack %q:\n%s", want, text)
		}
	}
	for _, secret := range []string{apiKey, "secret prompt", "secret body text", "key="} {
		if strings.Contains(text, secret) {
			t.Fatalf("logs contain %q:\n%s", secret, text)
		}
	}
	if strings.Count(text, "provider http request failed") != 1 {
		t.Fatalf("a caller cancellation was logged as a provider failure:\n%s", text)
	}
}

func TestEndpointResolutionFailureClassSeparatesDNSFromPolicy(t *testing.T) {
	for _, test := range []struct {
		err  error
		want string
	}{
		{&net.DNSError{Err: "timeout", Name: "api.example.com", IsTimeout: true}, "dns-timeout"},
		{&net.DNSError{Err: "no such host", Name: "api.example.com", IsNotFound: true}, "dns-not-found"},
		{&net.DNSError{Err: "server misbehaving", Name: "api.example.com"}, "dns"},
		{errors.New("endpointsec: no safe IP found"), "endpoint-policy"},
	} {
		if got := endpointResolutionFailureClass(test.err); got != test.want {
			t.Errorf("class(%v) = %q, want %q", test.err, got, test.want)
		}
	}
}
