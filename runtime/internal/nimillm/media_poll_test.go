package nimillm

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/timestamppb"
)

type noopJobStateUpdater struct{}

func (noopJobStateUpdater) UpdatePollState(_ string, _ string, _ int32, _ *timestamppb.Timestamp, _ string) {
}

func loopbackProviderTestContext(ctx context.Context) context.Context {
	return mediaAdapterEndpointPolicyContext(ctx, MediaAdapterConfig{AllowLoopbackEndpoint: true})
}

type recordingJobStateUpdater struct {
	calls []recordedPollState
}

type recordedPollState struct {
	providerJobID string
	retryCount    int32
	nextPollAt    *timestamppb.Timestamp
	lastError     string
}

func (r *recordingJobStateUpdater) UpdatePollState(_ string, providerJobID string, retryCount int32, nextPollAt *timestamppb.Timestamp, lastError string) {
	r.calls = append(r.calls, recordedPollState{
		providerJobID: providerJobID,
		retryCount:    retryCount,
		nextPollAt:    nextPollAt,
		lastError:     lastError,
	})
}

func TestProviderPollRetryLimitReached(t *testing.T) {
	deadlineCtx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	if providerPollRetryLimitReached(deadlineCtx, maxProviderPollAttempts-1) {
		t.Fatalf("retry count below limit should not trip cap")
	}
	if !providerPollRetryLimitReached(deadlineCtx, maxProviderPollAttempts) {
		t.Fatalf("retry count at limit should trip cap")
	}
	if providerPollRetryLimitReached(context.Background(), maxProviderPollAttempts) {
		t.Fatalf("context without deadline should not trip fixed poll cap")
	}
}

func TestProviderPollTimeoutError(t *testing.T) {
	err := providerPollTimeoutError()
	st, ok := status.FromError(err)
	if !ok {
		t.Fatal("expected gRPC status error")
	}
	if st.Code() != codes.DeadlineExceeded {
		t.Fatalf("unexpected status code: %v", st.Code())
	}
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT {
		t.Fatalf("unexpected reason: ok=%v reason=%v err=%v", ok, reason, err)
	}
}

func TestProviderPollContextErrorPreservesContextCauseWithoutLeakingDetails(t *testing.T) {
	tests := []struct {
		name        string
		contextErr  error
		wantCode    codes.Code
		wantReason  runtimev1.ReasonCode
		wantMessage string
	}{
		{
			name:        "canceled",
			contextErr:  context.Canceled,
			wantCode:    codes.Canceled,
			wantReason:  runtimev1.ReasonCode_ACTION_EXECUTED,
			wantMessage: "provider polling was canceled",
		},
		{
			name:        "deadline",
			contextErr:  context.DeadlineExceeded,
			wantCode:    codes.DeadlineExceeded,
			wantReason:  runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT,
			wantMessage: "provider polling timed out",
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			const privateDetail = "private-provider-poll-detail"
			cause := errors.Join(tt.contextErr, errors.New(privateDetail))

			err := providerPollContextError(cause)
			if !errors.Is(err, tt.contextErr) {
				t.Fatalf("expected context cause %v to remain available in-process", tt.contextErr)
			}
			st, ok := status.FromError(err)
			if !ok {
				t.Fatal("expected gRPC status error")
			}
			if st.Code() != tt.wantCode {
				t.Fatalf("unexpected status code: got %v want %v", st.Code(), tt.wantCode)
			}
			if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != tt.wantReason {
				t.Fatalf("unexpected reason: ok=%v reason=%v err=%v", ok, reason, err)
			}
			if strings.Contains(st.Message(), privateDetail) {
				t.Fatalf("public status leaked private detail: %q", st.Message())
			}
			if message := structuredStatusMessage(t, st.Message()); message != tt.wantMessage {
				t.Fatalf("unexpected public message: got %q want %q", message, tt.wantMessage)
			}
		})
	}
}

func TestProviderPollDelayBackoff(t *testing.T) {
	if got := providerPollDelay(0); got != 2*time.Second {
		t.Fatalf("providerPollDelay(0)=%s want=%s", got, 2*time.Second)
	}
	if got := providerPollDelay(2); got != 5*time.Second {
		t.Fatalf("providerPollDelay(2)=%s want=%s", got, 5*time.Second)
	}
	if got := providerPollDelay(6); got != 10*time.Second {
		t.Fatalf("providerPollDelay(6)=%s want=%s", got, 10*time.Second)
	}
	if got := providerPollDelay(20); got != 30*time.Second {
		t.Fatalf("providerPollDelay(20)=%s want=%s", got, 30*time.Second)
	}
}

func TestDeleteBytedanceARKTaskTreatsConflictAsSuccess(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodDelete || r.URL.Path != "/contents/generations/tasks/task-1" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusConflict)
		_ = json.NewEncoder(w).Encode(map[string]any{
			"error": map[string]any{
				"message": "task is already running",
			},
		})
	}))
	defer func() { server.Close() }()

	if _, err := DeleteProviderAsyncTask(context.Background(), DialectVolcengineArkVideo, "task-1", MediaAdapterConfig{BaseURL: server.URL, AllowLoopbackEndpoint: true}); err != nil {
		t.Fatalf("expected conflict to be treated as success, got %v", err)
	}
}

func TestIsDetachedPollContext(t *testing.T) {
	if isDetachedPollContext(nil) {
		t.Fatal("nil context should not be detached")
	}
	if !isDetachedPollContext(context.Background()) {
		t.Fatal("background context (no deadline) should be detached")
	}
	cancelCtx, cancel := context.WithCancel(context.Background())
	defer cancel()
	if !isDetachedPollContext(cancelCtx) {
		t.Fatal("cancel-only context (no deadline) should be detached")
	}
	deadlineCtx, deadlineCancel := context.WithTimeout(context.Background(), time.Minute)
	defer deadlineCancel()
	if isDetachedPollContext(deadlineCtx) {
		t.Fatal("context with deadline should NOT be detached")
	}
}

// TestPollProviderTaskForArtifactRetriesTransientErrorsWhenDetached verifies
// that in detached polling mode (cancel-only context), a transient HTTP failure
// during a poll tick is retried rather than immediately terminating the job.
// The provider returns errors for the first 2 poll attempts, then succeeds.

func immediateProviderPollWait(ctx context.Context, _ time.Duration) error {
	select {
	case <-ctx.Done():
		return ctx.Err()
	default:
		return nil
	}
}

// TestPollProviderTaskForArtifactImmediateExitOnErrorWithDeadline verifies
// that when a deadline-based context is used (non-detached), a poll HTTP error
// still immediately terminates the poll loop — existing behavior preserved.

func TestIsTransientPollError(t *testing.T) {
	transient := []runtimev1.ReasonCode{
		runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT,
		runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE,
		runtimev1.ReasonCode_AI_PROVIDER_INTERNAL,
	}
	for _, rc := range transient {
		err := grpcerr.WithReasonCode(codes.Unavailable, rc)
		if !isTransientPollError(err) {
			t.Errorf("isTransientPollError(%s) = false, want true", rc.String())
		}
	}

	permanent := []runtimev1.ReasonCode{
		runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED,
		runtimev1.ReasonCode_AI_MODEL_NOT_FOUND,
		runtimev1.ReasonCode_AI_INPUT_INVALID,
		runtimev1.ReasonCode_AI_CONTENT_FILTER_BLOCKED,
		runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED,
		runtimev1.ReasonCode_AI_OUTPUT_INVALID,
		runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID,
		runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED,
	}
	for _, rc := range permanent {
		err := grpcerr.WithReasonCode(codes.InvalidArgument, rc)
		if isTransientPollError(err) {
			t.Errorf("isTransientPollError(%s) = true, want false", rc.String())
		}
	}

	if isTransientPollError(nil) {
		t.Error("isTransientPollError(nil) = true, want false")
	}
	if isTransientPollError(errors.New("plain error without reason code")) {
		t.Error("isTransientPollError(plain error) = true, want false")
	}
}

// TestPollProviderTaskForArtifactPermanentErrorFailsFastWhenDetached verifies
// that permanent provider errors (e.g. 401 auth failure) immediately terminate
// the job even in detached polling mode — no retry.

func TestAsyncTaskHandoffDoesNoPollingOrCleanup(t *testing.T) {
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { calls.Add(1); w.WriteHeader(500) }))
	defer server.Close()
	var receipt *AsyncTaskReceipt
	parent, cancel := context.WithCancel(context.Background())
	ctx := WithAsyncTaskPublisher(parent, func(r *AsyncTaskReceipt) error { receipt = r.Clone(); return nil })
	sample := &AsyncTaskReceipt{
		Version:           AsyncTaskReceiptVersion,
		DialectID:         DialectDashScopeVideo,
		Capability:        aicapabilities.VideoGenerate,
		TaskID:            "task-1",
		QueryPathTemplate: "/api/v1/tasks/{task_id}",
		EndpointOrigin:    server.URL,
		BindingOwner:      "dashscope",
		ExpectedMIME:      "video/mp4",
	}
	published, err := PublishAsyncTaskReceipt(ctx, sample)
	cancel()
	if !published || !errors.Is(err, ErrAsyncTaskYielded) || receipt == nil || receipt.TaskID != "task-1" || calls.Load() != 0 {
		t.Fatalf("receipt handoff performed IO or lost identity: published=%v receipt=%v err=%v calls=%d", published, receipt, err, calls.Load())
	}
	if _, err := PublishAsyncTaskReceipt(context.Background(), sample); err == nil || calls.Load() != 0 {
		t.Fatal("missing owner fell back to polling")
	}
}

func TestAsyncTaskObservationIsOneQueryAndPreservesTerminalProvenance(t *testing.T) {
	reg := NewDialectRegistry()
	if err := RegisterCloudDialects(reg); err != nil {
		t.Fatal(err)
	}
	engine := NewAsyncTaskEngine(reg)
	for _, tc := range []struct {
		name, body string
		httpStatus int
		wantState  AsyncTaskState
		wantErr    bool
	}{
		{name: "queued", body: `{"id":"original","model":"doubao-seedance-2-5-260628","status":"queued"}`, httpStatus: 200, wantState: AsyncTaskStatePending},
		{name: "transient", body: `{"error":"temporarily unavailable"}`, httpStatus: 503, wantErr: true},
		{name: "auth", body: `{"error":"unauthorized"}`, httpStatus: 401, wantErr: true},
		{name: "canceled", body: `{"id":"original","model":"doubao-seedance-2-5-260628","status":"cancelled"}`, httpStatus: 200, wantState: AsyncTaskStateCanceled},
		{name: "expired", body: `{"id":"original","model":"doubao-seedance-2-5-260628","status":"expired"}`, httpStatus: 200, wantState: AsyncTaskStateFailed},
		{name: "failed", body: `{"id":"original","model":"doubao-seedance-2-5-260628","status":"failed","failure_reason":"temporary internal failure"}`, httpStatus: 200, wantState: AsyncTaskStateFailed},
		{name: "success", body: `{"id":"original","model":"doubao-seedance-2-5-260628","status":"succeeded","content":{"video_url":"https://media.example.test/result.mp4"}}`, httpStatus: 200, wantState: AsyncTaskStateSucceeded},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var calls atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				if r.Method != http.MethodGet || r.URL.Path != "/contents/generations/tasks/original" {
					t.Errorf("non-original query %s %s", r.Method, r.URL.Path)
				}
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(tc.httpStatus)
				_, _ = w.Write([]byte(tc.body))
			}))
			defer server.Close()
			receipt := &AsyncTaskReceipt{
				Version:           AsyncTaskReceiptVersion,
				DialectID:         DialectVolcengineArkVideo,
				Capability:        aicapabilities.VideoGenerate,
				TaskID:            "original",
				QueryPathTemplate: "/contents/generations/tasks/{task_id}",
				EndpointOrigin:    server.URL,
				BindingOwner:      "volcengine",
				ExpectedMIME:      "video/mp4",
			}
			target := DialectTarget{Provider: "volcengine", ModelID: "doubao-seedance-2-5-260628", Endpoint: server.URL, APIKey: "key", AllowLoopback: true}
			state, observation, err := engine.ObserveTask(context.Background(), target, receipt)
			if calls.Load() != 1 {
				t.Fatalf("observation retried: calls=%d", calls.Load())
			}
			if (err != nil) != tc.wantErr {
				t.Fatalf("err=%v wantErr=%v", err, tc.wantErr)
			}
			if !tc.wantErr && state != tc.wantState {
				t.Fatalf("state=%q want=%q", state, tc.wantState)
			}
			if tc.name == "success" {
				if observation == nil || len(observation.Artifacts) != 1 || observation.ArtifactURIs[observation.Artifacts[0].GetArtifactId()] != "https://media.example.test/result.mp4" {
					t.Fatalf("invalid observation: %+v", observation)
				}
			}
		})
	}
}

func TestAsyncObservationKeepsCompleteOutputSetWithoutAcquiringBodies(t *testing.T) {
	reg := NewDialectRegistry()
	if err := RegisterCloudDialects(reg); err != nil {
		t.Fatal(err)
	}
	engine := NewAsyncTaskEngine(reg)
	for _, tc := range []struct {
		dialect, cap, path, payload string
		count                       int
	}{
		{DialectDashScopeImages, aicapabilities.ImageGenerate, "/api/v1/tasks/{task_id}", `{"output":{"task_id":"original","task_status":"SUCCEEDED","results":[{"url":"%s/one"},{"url":"%s/two"}]}}`, 2},
		{DialectVolcengineArkVideo, aicapabilities.VideoGenerate, "/contents/generations/tasks/{task_id}", `{"id":"original","model":"doubao-seedance-2-5-260628","status":"succeeded","content":{"video_url":"%s/one","last_frame_url":"%s/two"}}`, 2},
	} {
		t.Run(tc.dialect, func(t *testing.T) {
			var queries, bodies atomic.Int32
			var endpoint string
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != ResolveTaskQueryPath(tc.path, "original") {
					bodies.Add(1)
					_, _ = w.Write([]byte("body"))
					return
				}
				queries.Add(1)
				w.Header().Set("Content-Type", "application/json")
				_, _ = fmt.Fprintf(w, tc.payload, endpoint, endpoint)
			}))
			defer server.Close()
			endpoint = server.URL
			receipt := &AsyncTaskReceipt{
				Version:           AsyncTaskReceiptVersion,
				DialectID:         tc.dialect,
				Capability:        tc.cap,
				TaskID:            "original",
				QueryPathTemplate: tc.path,
				EndpointOrigin:    endpoint,
				BindingOwner:      "test-conn",
				ExpectedMIME:      "video/mp4",
				Extra:             map[string]string{ReceiptExtraConnectorID: "test-conn"},
			}
			target := DialectTarget{ConnectorID: "test-conn", ModelID: "doubao-seedance-2-5-260628", Endpoint: endpoint, APIKey: "key", AllowLoopback: true}
			state, observation, err := engine.ObserveTask(context.Background(), target, receipt)
			if err != nil || state != AsyncTaskStateSucceeded || len(observation.GetArtifacts()) != tc.count || queries.Load() != 1 || bodies.Load() != 0 {
				t.Fatalf("query fetched or lost a body: state=%q result=%v err=%v query=%d bodies=%d", state, observation, err, queries.Load(), bodies.Load())
			}
			ids := map[string]bool{}
			for _, artifact := range observation.Artifacts {
				if observation.ArtifactURIs[artifact.GetArtifactId()] == "" || ids[artifact.GetArtifactId()] {
					t.Fatalf("unstable/missing required slot: %v", artifact)
				}
				ids[artifact.GetArtifactId()] = true
			}
		})
	}
}
