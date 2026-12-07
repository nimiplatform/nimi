package nimillm

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
)

func TestAlibabaTaskCancellationRequiresTerminalConfirmation(t *testing.T) {
	for _, tc := range []struct {
		name       string
		postStatus int
		postBody   string
		getBody    string
		outcome    ProviderTaskCleanupOutcome
		wantErr    bool
	}{
		{"pending canceled", 200, `{"request_id":"request"}`, `{"output":{"task_id":"task-1","task_status":"CANCELED"}}`, ProviderTaskCleanupCanceled, false},
		{"running cannot cancel", 400, `{"code":"UnsupportedOperation","message":"Failed to cancel the task"}`, "", ProviderTaskCleanupNotCancelable, true},
		{"acknowledged still running", 200, `{"request_id":"request"}`, `{"output":{"task_id":"task-1","task_status":"RUNNING"}}`, ProviderTaskCleanupUnconfirmed, true},
		{"wrong task", 200, `{"request_id":"request"}`, `{"output":{"task_id":"other","task_status":"CANCELED"}}`, ProviderTaskCleanupUnconfirmed, true},
		{"malformed response", 200, `{`, "", ProviderTaskCleanupUnconfirmed, true},
		{"provider failure", 503, `{"code":"Unavailable"}`, "", ProviderTaskCleanupFailed, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var posts, gets int
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Header.Get("Authorization") != "Bearer scoped-secret" {
					t.Error("missing dispatch-scoped credential")
				}
				switch {
				case r.Method == http.MethodPost && r.URL.Path == "/api/v1/tasks/task-1/cancel":
					posts++
					w.WriteHeader(tc.postStatus)
					if _, err := fmt.Fprint(w, tc.postBody); err != nil {
						t.Errorf("write cancellation response: %v", err)
					}
				case r.Method == http.MethodGet && r.URL.Path == "/api/v1/tasks/task-1":
					gets++
					if _, err := fmt.Fprint(w, tc.getBody); err != nil {
						t.Errorf("write task response: %v", err)
					}
				default:
					t.Errorf("unexpected cancel transport: %s %s", r.Method, r.URL.Path)
					http.NotFound(w, r)
				}
			}))
			defer server.Close()
			outcome, err := DeleteProviderAsyncTask(context.Background(), DialectDashScopeVideo, "task-1", MediaAdapterConfig{
				BaseURL: server.URL + "/compatible-mode/v1", APIKey: "scoped-secret", AllowLoopbackEndpoint: true,
			})
			if outcome != tc.outcome || (err != nil) != tc.wantErr || posts != 1 || gets > 1 {
				t.Fatalf("outcome=%s err=%v posts=%d gets=%d", outcome, err, posts, gets)
			}
		})
	}
}

func TestAlibabaTaskCancellationTransportFailure(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	server.Close()
	outcome, err := DeleteProviderAsyncTask(context.Background(), DialectDashScopeVideo, "task-1", MediaAdapterConfig{BaseURL: server.URL, AllowLoopbackEndpoint: true})
	if outcome != ProviderTaskCleanupFailed || err == nil {
		t.Fatalf("outcome=%s err=%v", outcome, err)
	}
}

func TestAlibabaObservationDeadlineDoesNotCancelTaskAndExplicitStopRequiresProof(t *testing.T) {
	var polls, cancels atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost && r.URL.Path == "/api/v1/tasks/task-1/cancel" {
			cancels.Add(1)
			if _, err := fmt.Fprint(w, `{"request_id":"cancel-request"}`); err != nil {
				t.Errorf("write cancellation response: %v", err)
			}
			return
		}
		if r.Method == http.MethodGet && r.URL.Path == "/api/v1/tasks/task-1" {
			if polls.Add(1) == 1 {
				<-r.Context().Done()
				return
			}
			if _, err := fmt.Fprint(w, `{"output":{"task_id":"task-1","task_status":"CANCELED"}}`); err != nil {
				t.Errorf("write canceled task response: %v", err)
			}
			return
		}
		http.NotFound(w, r)
	}))
	defer server.Close()
	ctx, cancel := context.WithTimeout(loopbackProviderTestContext(context.Background()), 100*time.Millisecond)
	defer cancel()
	receipt := &AsyncTaskReceipt{
		Version:           AsyncTaskReceiptVersion,
		DialectID:         DialectDashScopeVideo,
		Capability:        aicapabilities.VideoGenerate,
		TaskID:            "task-1",
		QueryPathTemplate: "/api/v1/tasks/{task_id}",
		EndpointOrigin:    server.URL,
		BindingOwner:      "dashscope",
		ExpectedMIME:      "video/mp4",
	}
	target := DialectTarget{Provider: "dashscope", ModelID: "wan2.7-t2v", Endpoint: server.URL, APIKey: "key", AllowLoopback: true}
	state, _, err := NewDashScopeVideoDialect().ObserveTask(ctx, target, receipt)
	if err == nil || state.IsTerminal() || cancels.Load() != 0 || polls.Load() != 1 {
		t.Fatalf("observation timeout stopped remote task: err=%v state=%v cancels=%d polls=%d", err, state, cancels.Load(), polls.Load())
	}
	cfg := MediaAdapterConfig{BaseURL: server.URL, APIKey: "key", AllowLoopbackEndpoint: true}
	outcome, err := DeleteProviderAsyncTask(context.Background(), DialectDashScopeVideo, "task-1", cfg)
	if err != nil || outcome != ProviderTaskCleanupCanceled || cancels.Load() != 1 || polls.Load() != 2 {
		t.Fatalf("explicit stop proof: %v %v", outcome, err)
	}
}
