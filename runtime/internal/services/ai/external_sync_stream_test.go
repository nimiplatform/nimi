package ai

import (
	"context"
	"errors"
	"fmt"
	"google.golang.org/protobuf/proto"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/auditlog"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec/ollama"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	externalexecservice "github.com/nimiplatform/nimi/runtime/internal/services/externalexec"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/structpb"
)

type stubExternalTextEmbedAdapter struct {
	mu               sync.Mutex
	discovered       []externalexec.DiscoveredTarget
	syncFn           func(ctx context.Context, ep externalexec.ResolvedEndpoint, cap *externalexec.TextCapture) (externalexec.TextOutcome, error)
	streamFn         func(ctx context.Context, ep externalexec.ResolvedEndpoint, cap *externalexec.TextCapture, emit externalexec.TextDeltaFunc) (externalexec.TextOutcome, error)
	embedFn          func(ctx context.Context, ep externalexec.ResolvedEndpoint, cap *externalexec.EmbedCapture) (externalexec.EmbedOutcome, error)
	lastTextCapture  *externalexec.TextCapture
	lastEmbedCapture *externalexec.EmbedCapture
	lastEndpoint     externalexec.ResolvedEndpoint
	syncCalls        int
	streamCalls      int
	embedCalls       int
}

func (a *stubExternalTextEmbedAdapter) Kind() externalexec.AdapterKind {
	return externalexec.AdapterOllama
}

func (a *stubExternalTextEmbedAdapter) CheckEndpoint(_ context.Context, _ externalexec.ResolvedEndpoint) (externalexec.EndpointHealth, error) {
	return externalexec.EndpointHealth{OK: true, ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED}, nil
}

func (a *stubExternalTextEmbedAdapter) DiscoverTargets(_ context.Context, _ externalexec.ResolvedEndpoint, _ string) ([]externalexec.DiscoveredTarget, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	return append([]externalexec.DiscoveredTarget(nil), a.discovered...), nil
}

func (a *stubExternalTextEmbedAdapter) ExecuteTextSync(ctx context.Context, ep externalexec.ResolvedEndpoint, cap *externalexec.TextCapture) (externalexec.TextOutcome, error) {
	a.mu.Lock()
	a.syncCalls++
	a.lastEndpoint = ep
	a.lastTextCapture = cap
	fn := a.syncFn
	a.mu.Unlock()
	if fn != nil {
		return fn(ctx, ep, cap)
	}
	return externalexec.TextOutcome{
		Text:          "hello from external",
		FinishReason:  runtimev1.FinishReason_FINISH_REASON_STOP,
		ModelResolved: cap.ModelName,
	}, nil
}

func (a *stubExternalTextEmbedAdapter) ExecuteTextStream(ctx context.Context, ep externalexec.ResolvedEndpoint, cap *externalexec.TextCapture, emit externalexec.TextDeltaFunc) (externalexec.TextOutcome, error) {
	a.mu.Lock()
	a.streamCalls++
	a.lastEndpoint = ep
	a.lastTextCapture = cap
	fn := a.streamFn
	a.mu.Unlock()
	if fn != nil {
		return fn(ctx, ep, cap, emit)
	}
	if err := emit(externalexec.TextDelta{Text: "hello "}); err != nil {
		return externalexec.TextOutcome{}, err
	}
	if err := emit(externalexec.TextDelta{Text: "world"}); err != nil {
		return externalexec.TextOutcome{}, err
	}
	return externalexec.TextOutcome{
		Text:          "hello world",
		FinishReason:  runtimev1.FinishReason_FINISH_REASON_STOP,
		ModelResolved: cap.ModelName,
	}, nil
}

func (a *stubExternalTextEmbedAdapter) ExecuteEmbed(ctx context.Context, ep externalexec.ResolvedEndpoint, cap *externalexec.EmbedCapture) (externalexec.EmbedOutcome, error) {
	a.mu.Lock()
	a.embedCalls++
	a.lastEndpoint = ep
	a.lastEmbedCapture = cap
	fn := a.embedFn
	a.mu.Unlock()
	if fn != nil {
		return fn(ctx, ep, cap)
	}
	return externalexec.EmbedOutcome{
		Vectors:       [][]float64{{0.1, 0.2, 0.3}},
		Dimensions:    3,
		ModelResolved: cap.ModelName,
		ModelDigest:   cap.ModelDigest,
	}, nil
}

type recordingScenarioStream struct {
	grpc.ServerStream
	ctx     context.Context
	trailer metadata.MD
	events  []*runtimev1.StreamScenarioEvent
}

func (r *recordingScenarioStream) Context() context.Context  { return r.ctx }
func (r *recordingScenarioStream) SetTrailer(md metadata.MD) { r.trailer = md }
func (r *recordingScenarioStream) Send(event *runtimev1.StreamScenarioEvent) error {
	r.events = append(r.events, event)
	return nil
}

func newExternalSyncTestFixture(t *testing.T, adapter *stubExternalTextEmbedAdapter) (*Service, *externalexecservice.Service, string) {
	t.Helper()
	svc := newTestService(slog.New(slog.NewTextHandler(io.Discard, nil)))
	reg := externalexec.NewRegistry()
	if err := reg.RegisterInspector(adapter); err != nil {
		t.Fatal(err)
	}
	if err := reg.RegisterTextEmbed(adapter.Kind(), adapter); err != nil {
		t.Fatal(err)
	}
	store := externalexecservice.NewStoreWithMemorySecrets(t.TempDir())
	extSvc := externalexecservice.New(slog.New(slog.NewTextHandler(io.Discard, nil)), store, reg, nil)
	svc.SetExternalExecutorRegistry(reg)
	svc.SetExternalExecutorService(extSvc)

	rec, err := store.CreateExecutor(externalexecservice.ExecutorRecord{
		OwnerAccountID: "acct-ext-1",
		DisplayName:    "LAN Ollama",
		AdapterKind:    externalexec.AdapterOllama,
		Locality:       externalexec.LocalityLAN,
		BaseURL:        "http://192.168.1.99:11434",
		AuthKind:       externalexec.AuthBearerToken,
	}, "super-secret-bearer-token-999", 64)
	if err != nil {
		t.Fatalf("CreateExecutor: %v", err)
	}
	return svc, extSvc, rec.ExecutorID
}

func TestExternalOllamaThinkingDoesNotAcceptOpaqueReplay(t *testing.T) {
	message := &runtimev1.ChatMessage{
		Role: "assistant",
		TurnItems: []*runtimev1.TextTurnItem{
			{Item: &runtimev1.TextTurnItem_Output{Output: &runtimev1.TextOutputItem{
				Item: &runtimev1.TextOutputItem_ReasoningContinuity{ReasoningContinuity: &runtimev1.ReasoningContinuityCarrier{
					Kind: "foreign.adapter", Version: 1, Payload: []byte("opaque"),
				}},
			}}},
		},
	}
	messages, err := (&Service{}).buildExternalTextMessages(t.Context(), nil, []*runtimev1.ChatMessage{message}, nil, true, true)
	if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED || len(messages) != 0 {
		t.Fatalf("expected rejection before sending to Ollama, got %d messages, err=%v", len(messages), err)
	}
}

func TestExternalTextSyncAndStreamAndRevocation(t *testing.T) {
	ctxLen := uint64(8192)
	adapter := &stubExternalTextEmbedAdapter{
		discovered: []externalexec.DiscoveredTarget{
			{
				TargetID:           "qwen3:0.6b",
				DisplayName:        "qwen3:0.6b",
				CapabilityContract: aicapabilities.TextGenerate,
				SupportedFeatures:  []string{"text.generate"},
				OllamaModel: &externalexec.OllamaTargetMetadata{
					ModelName:             "qwen3:0.6b",
					Digest:                "sha256:textdigest1",
					DeclaredCapabilities:  []string{"completion"},
					SupportedCapabilities: []string{aicapabilities.TextGenerate},
					ContextLength:         &ctxLen,
				},
			},
		},
	}
	svc, extSvc, execID := newExternalSyncTestFixture(t, adapter)
	svc.audit = auditlog.New(16)
	baseCtx := scenarioJobUserContext("app.ext", "acct-ext-1")
	textIntent := executionintent.Intent{
		CapabilityContract:  aicapabilities.TextGenerate,
		Route:               runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
		ExternalExecutorRef: execID,
		ExternalTargetRef:   "qwen3:0.6b",
		Defaults:            &structpb.Struct{Fields: map[string]*structpb.Value{"temperature": structpb.NewNumberValue(0.3)}},
	}
	ctx := executionintent.WithIntent(baseCtx, textIntent)

	// 1. Happy-path sync text.generate with ROUTE_POLICY_EXTERNAL.
	adapter.syncFn = func(_ context.Context, ep externalexec.ResolvedEndpoint, cap *externalexec.TextCapture) (externalexec.TextOutcome, error) {
		if ep.BaseURL != "http://192.168.1.99:11434" || ep.BearerToken != "super-secret-bearer-token-999" {
			t.Errorf("unexpected endpoint resolved: %v", ep)
		}
		if cap.Temperature == nil || *cap.Temperature != 0.3 {
			t.Errorf("default temperature not applied: %v", cap.Temperature)
		}
		return externalexec.TextOutcome{
			Text:          "final answer",
			FinishReason:  runtimev1.FinishReason_FINISH_REASON_STOP,
			Usage:         &runtimev1.UsageStats{InputTokens: 12, OutputTokens: 6},
			ModelResolved: "qwen3:0.6b",
		}, nil
	}
	resp, err := svc.ExecuteScenario(ctx, &runtimev1.ExecuteScenarioRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.ext", SubjectUserId: "acct-ext-1"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{
			TextGenerate: &runtimev1.TextGenerateScenarioSpec{
				Input: []*runtimev1.ChatMessage{{Role: "user", Content: "ping"}},
			},
		}},
	})
	if err != nil {
		t.Fatalf("ExecuteScenario external text failed: %v", err)
	}
	if resp.GetRouteDecision() != runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL {
		t.Fatalf("RouteDecision = %v, want EXTERNAL", resp.GetRouteDecision())
	}
	if got := resp.GetOutput().GetTextGenerate().GetText(); got != "final answer" {
		t.Fatalf("output text = %q, want final answer", got)
	}
	if got := resp.GetOutput().GetTextGenerate().GetReasoningSummary(); got != "" {
		t.Fatalf("unexpected reasoning summary: %q", got)
	}

	events, err := svc.audit.ListEvents(&runtimev1.ListAuditEventsRequest{})
	if err != nil {
		t.Fatal(err)
	}
	for _, event := range events.GetEvents() {
		if event.GetOperation() == "SpendDisclosure" {
			t.Fatal("external execution recorded a disclosure that was never presented")
		}
	}

	// 2. Secret & base_url redaction in errors (NEVER leak IP/URL/Bearer token).
	adapter.syncFn = func(_ context.Context, _ externalexec.ResolvedEndpoint, _ *externalexec.TextCapture) (externalexec.TextOutcome, error) {
		return externalexec.TextOutcome{}, errors.New("dial tcp http://192.168.1.99:11434 failed with Bearer super-secret-bearer-token-999")
	}
	_, err = svc.ExecuteScenario(ctx, &runtimev1.ExecuteScenarioRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.ext", SubjectUserId: "acct-ext-1"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{
			TextGenerate: &runtimev1.TextGenerateScenarioSpec{
				Input: []*runtimev1.ChatMessage{{Role: "user", Content: "ping"}},
			},
		}},
	})
	if err == nil {
		t.Fatal("expected error when adapter fails")
	}
	if strings.Contains(err.Error(), "192.168.1.99") || strings.Contains(err.Error(), "super-secret-bearer-token-999") || strings.Contains(err.Error(), "http://") {
		t.Fatalf("error leaked base_url or Bearer token: %v", err)
	}

	// 3. V02: App-injected IMAGE_URL rejected BEFORE reaching adapter.
	beforeCalls := adapter.syncCalls
	_, err = svc.ExecuteScenario(ctx, &runtimev1.ExecuteScenarioRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.ext", SubjectUserId: "acct-ext-1"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{
			TextGenerate: &runtimev1.TextGenerateScenarioSpec{
				Input: []*runtimev1.ChatMessage{{
					Role: "user",
					Parts: []*runtimev1.ChatContentPart{{
						Type:    runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_IMAGE_URL,
						Content: &runtimev1.ChatContentPart_ImageUrl{ImageUrl: &runtimev1.ChatContentImageURL{Url: "http://169.254.169.254/latest/meta-data"}},
					}},
				}},
			},
		}},
	})
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_INPUT_INVALID {
		t.Fatalf("expected AI_INPUT_INVALID for IMAGE_URL, got err=%v", err)
	}
	if adapter.syncCalls != beforeCalls {
		t.Fatal("adapter was called despite forbidden IMAGE_URL input")
	}

	// 4. Streaming happy path + mid-stream disconnect failure (NEVER emits COMPLETED on broken stream).
	adapter.streamFn = func(_ context.Context, _ externalexec.ResolvedEndpoint, cap *externalexec.TextCapture, emit externalexec.TextDeltaFunc) (externalexec.TextOutcome, error) {
		if err := emit(externalexec.TextDelta{Text: "chunk-1 "}); err != nil {
			return externalexec.TextOutcome{}, err
		}
		token := "replacement"
		if _, err := extSvc.Store().UpdateExecutor("acct-ext-1", execID, externalexecservice.ExecutorMutations{BearerToken: &token}); err != nil {
			return externalexec.TextOutcome{}, err
		}
		if err := emit(externalexec.TextDelta{Text: "chunk-2"}); err != nil {
			return externalexec.TextOutcome{}, err
		}
		return externalexec.TextOutcome{
			FinishReason:  runtimev1.FinishReason_FINISH_REASON_STOP,
			Usage:         &runtimev1.UsageStats{InputTokens: 4, OutputTokens: 2},
			ModelResolved: cap.ModelName,
		}, nil
	}
	recStream := &recordingScenarioStream{ctx: ctx}
	if err := svc.StreamScenario(&runtimev1.StreamScenarioRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.ext", SubjectUserId: "acct-ext-1"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{
			TextGenerate: &runtimev1.TextGenerateScenarioSpec{
				Input: []*runtimev1.ChatMessage{{Role: "user", Content: "stream me"}},
			},
		}},
	}, recStream); err != nil {
		t.Fatalf("StreamScenario external failed: %v", err)
	}
	if len(recStream.events) < 4 ||
		recStream.events[0].GetStarted().GetRouteDecision() != runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL ||
		recStream.events[len(recStream.events)-1].GetEventType() != runtimev1.StreamEventType_STREAM_EVENT_COMPLETED {
		t.Fatalf("unexpected stream events: %+v", recStream.events)
	}

	// Broken stream mid-flight must emit STREAM_EVENT_FAILED (with OUTCOME_UNCERTAIN), NEVER COMPLETED.
	adapter.streamFn = func(_ context.Context, _ externalexec.ResolvedEndpoint, _ *externalexec.TextCapture, emit externalexec.TextDeltaFunc) (externalexec.TextOutcome, error) {
		_ = emit(externalexec.TextDelta{Text: "partial"})
		return externalexec.TextOutcome{}, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_STREAM_BROKEN)
	}
	brokenStream := &recordingScenarioStream{ctx: ctx}
	if err := svc.StreamScenario(&runtimev1.StreamScenarioRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.ext", SubjectUserId: "acct-ext-1"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{
			TextGenerate: &runtimev1.TextGenerateScenarioSpec{
				Input: []*runtimev1.ChatMessage{{Role: "user", Content: "break mid stream"}},
			},
		}},
	}, brokenStream); err != nil {
		t.Fatalf("StreamScenario broken returned transport error instead of FAILED event: %v", err)
	}
	last := brokenStream.events[len(brokenStream.events)-1]
	if last.GetEventType() != runtimev1.StreamEventType_STREAM_EVENT_FAILED {
		t.Fatalf("last event = %v, want STREAM_EVENT_FAILED", last.GetEventType())
	}
	if last.GetFailed().GetReasonCode() != runtimev1.ReasonCode_AI_STREAM_BROKEN {
		t.Fatalf("failed reason = %v, want AI_STREAM_BROKEN", last.GetFailed().GetReasonCode())
	}
	if last.GetFailed().GetInterruption().GetResubmitDisposition() != runtimev1.ExecutionResubmitDisposition_EXECUTION_RESUBMIT_DISPOSITION_OUTCOME_UNCERTAIN {
		t.Fatalf("expected OUTCOME_UNCERTAIN on post-dispatch broken stream, got %+v", last.GetFailed().GetInterruption())
	}

	// An interrupted model step is a terminal event on an otherwise usable
	// App session. Losing the actual App stream must retain its own status.
	appCtx := accountservice.ContextWithAuthorizedLocalAppDecision(ctx, accountservice.LocalAppCallerDecision{
		AccountID: "acct-ext-1", AppID: "app.ext", RegisteredAppSubject: "principal-ext",
		Operation: accountservice.LocalAppOperationTextTurnStream, AuthorityClass: localappop.AuthorityClassAppAccess,
		OperationCapability: localappop.AppOperationIDTextTurnStream,
	})
	turn := &runtimev1.StreamLocalAppTextTurnRequest{Spec: &runtimev1.LocalAppTextTurnSpec{
		Messages: []*runtimev1.LocalAppTextCandidateMessage{{Role: "user", Text: "stream me"}},
	}}
	appStream := &mockLocalAppTextTurnStream{ctx: appCtx}
	if err := svc.StreamLocalAppTextTurn(turn, appStream); err != nil {
		t.Fatal(err)
	}
	if len(appStream.events) != 2 || appStream.events[0].GetDelta().GetText() != "partial" ||
		appStream.events[1].GetSequence() != 2 || appStream.events[1].GetFailed().GetReasonCode() != runtimev1.ReasonCode_AI_STREAM_BROKEN ||
		appStream.events[1].GetFailed().GetInterruption().GetResubmitDisposition() != runtimev1.ExecutionResubmitDisposition_EXECUTION_RESUBMIT_DISPOSITION_OUTCOME_UNCERTAIN {
		t.Fatalf("broken App turn = %v", appStream.events)
	}
	for _, sendErr := range []error{
		grpcerr.WithReasonCode(codes.Unauthenticated, runtimev1.ReasonCode_LOCAL_APP_SESSION_REVOKED),
		status.Error(codes.Unavailable, "peer disconnected"),
		status.Error(codes.Canceled, "caller canceled"),
	} {
		sink := &mockLocalAppTextTurnStream{ctx: appCtx, sendErr: sendErr}
		err := svc.StreamLocalAppTextTurn(turn, sink)
		if !errors.Is(err, sendErr) || len(sink.events) != 0 {
			t.Errorf("lost App delivery failure %v: err=%v events=%v", sendErr, err, sink.events)
		}
	}

	// Disabling the executor cannot revoke an already admitted response.
	disabledStatus := externalexec.StatusDisabled
	adapter.syncFn = func(_ context.Context, _ externalexec.ResolvedEndpoint, _ *externalexec.TextCapture) (externalexec.TextOutcome, error) {
		if _, err := extSvc.Store().UpdateExecutor("acct-ext-1", execID, externalexecservice.ExecutorMutations{
			Status: &disabledStatus,
		}); err != nil {
			t.Fatalf("disable executor mid-flight: %v", err)
		}
		return externalexec.TextOutcome{Text: "admitted response"}, nil
	}
	resp, err = svc.ExecuteScenario(ctx, &runtimev1.ExecuteScenarioRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.ext", SubjectUserId: "acct-ext-1"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{
			TextGenerate: &runtimev1.TextGenerateScenarioSpec{
				Input: []*runtimev1.ChatMessage{{Role: "user", Content: "disable me"}},
			},
		}},
	})
	if err != nil || resp.GetOutput().GetTextGenerate().GetText() != "admitted response" {
		t.Fatalf("lost admitted response after disable: %v, %v", resp, err)
	}
}

func TestExternalTextEmbedAndDigestSpaceID(t *testing.T) {
	dims := uint32(3)
	adapter := &stubExternalTextEmbedAdapter{
		discovered: []externalexec.DiscoveredTarget{
			{
				TargetID:           "nomic-embed-text:latest",
				DisplayName:        "nomic-embed-text:latest",
				CapabilityContract: aicapabilities.TextEmbed,
				SupportedFeatures:  []string{"text.embed"},
				OllamaModel: &externalexec.OllamaTargetMetadata{
					ModelName:             "nomic-embed-text:latest",
					Digest:                "sha256:digest-v1",
					DeclaredCapabilities:  []string{"embedding"},
					SupportedCapabilities: []string{aicapabilities.TextEmbed},
					EmbeddingDimensions:   &dims,
				},
			},
		},
	}
	svc, _, execID := newExternalSyncTestFixture(t, adapter)
	ctx := executionintent.WithIntent(scenarioJobUserContext("app.ext", "acct-ext-1"), executionintent.Intent{
		CapabilityContract:  aicapabilities.TextEmbed,
		Route:               runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
		ExternalExecutorRef: execID,
		ExternalTargetRef:   "nomic-embed-text:latest",
	})

	currentDigest := "sha256:digest-v1"
	adapter.embedFn = func(_ context.Context, _ externalexec.ResolvedEndpoint, cap *externalexec.EmbedCapture) (externalexec.EmbedOutcome, error) {
		if cap.Truncate {
			t.Error("EmbedCapture.Truncate must be explicitly false (V06)")
		}
		if cap.ExpectedDimensions != 3 {
			t.Errorf("ExpectedDimensions = %d, want 3", cap.ExpectedDimensions)
		}
		return externalexec.EmbedOutcome{
			Vectors:       [][]float64{{0.1, 0.2, 0.3}, {0.4, 0.5, 0.6}},
			Dimensions:    3,
			ModelResolved: cap.ModelName,
			ModelDigest:   currentDigest,
			Usage:         &runtimev1.UsageStats{InputTokens: 8},
		}, nil
	}

	req := &runtimev1.ExecuteScenarioRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.ext", SubjectUserId: "acct-ext-1"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_EMBED,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextEmbed{
			TextEmbed: &runtimev1.TextEmbedScenarioSpec{Inputs: []string{"alpha", "beta"}},
		}},
	}
	// Contract: Purpose stays unsupported, while explicit Dimensions is supported and propagated on EmbedCapture.
	purposeReq := proto.Clone(req).(*runtimev1.ExecuteScenarioRequest)
	purposeReq.Spec.GetTextEmbed().Purpose = runtimev1.TextEmbedPurpose_TEXT_EMBED_PURPOSE_RETRIEVAL_QUERY
	if _, err := svc.ExecuteScenario(ctx, purposeReq); err == nil {
		t.Fatal("unmapped embedding purpose accepted")
	}

	origEmbedFn := adapter.embedFn
	var seenRequestedDims int
	adapter.embedFn = func(_ context.Context, _ externalexec.ResolvedEndpoint, cap *externalexec.EmbedCapture) (externalexec.EmbedOutcome, error) {
		if cap.Dimensions != nil {
			seenRequestedDims = *cap.Dimensions
		}
		if cap.ExpectedDimensions != 2 {
			t.Errorf("explicit Dimensions ExpectedDimensions = %d, want 2", cap.ExpectedDimensions)
		}
		return externalexec.EmbedOutcome{
			Vectors:       [][]float64{{0.1, 0.2}},
			Dimensions:    2,
			ModelResolved: cap.ModelName,
			ModelDigest:   currentDigest,
			Usage:         &runtimev1.UsageStats{InputTokens: 4},
		}, nil
	}
	dimReq := proto.Clone(req).(*runtimev1.ExecuteScenarioRequest)
	dimReq.Spec.GetTextEmbed().Inputs = []string{"x"}
	dimReq.Spec.GetTextEmbed().Dimensions = proto.Uint32(2)
	if _, err := svc.ExecuteScenario(ctx, dimReq); err != nil {
		t.Fatalf("explicit Dimensions embed failed: %v", err)
	}
	if seenRequestedDims != 2 {
		t.Fatalf("requested Dimensions = %d, want 2", seenRequestedDims)
	}
	adapter.embedFn = origEmbedFn
	resp1, err := svc.ExecuteScenario(ctx, req)
	if err != nil {
		t.Fatalf("ExecuteScenario embed v1 failed: %v", err)
	}
	if resp1.GetRouteDecision() != runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL {
		t.Fatalf("RouteDecision = %v, want EXTERNAL", resp1.GetRouteDecision())
	}
	space1 := resp1.GetOutput().GetTextEmbed().GetSpaceId()
	if !strings.HasPrefix(space1, "emb-v1-") {
		t.Fatalf("unexpected space1 = %q", space1)
	}

	// V06: Same model name, same dimensions, NEW observed model_digest -> MUST produce a new space_id!
	currentDigest = "sha256:digest-v2"
	if _, err := svc.ExecuteScenario(ctx, req); err == nil {
		t.Fatal("mid-call model replacement published vectors under another identity")
	}
	adapter.discovered[0].OllamaModel.Digest = currentDigest
	resp2, err := svc.ExecuteScenario(ctx, req)
	if err != nil {
		t.Fatalf("ExecuteScenario embed v2 failed: %v", err)
	}
	space2 := resp2.GetOutput().GetTextEmbed().GetSpaceId()
	if space2 == space1 {
		t.Fatalf("expected different space_id after model_digest change, both were %q", space1)
	}

	// Deterministic stability for identical digest.
	resp3, err := svc.ExecuteScenario(ctx, req)
	if err != nil {
		t.Fatalf("ExecuteScenario embed v2 repeat failed: %v", err)
	}
	if resp3.GetOutput().GetTextEmbed().GetSpaceId() != space2 {
		t.Fatalf("expected identical space_id for same digest: %q vs %q", resp3.GetOutput().GetTextEmbed().GetSpaceId(), space2)
	}
}

func TestExternalTextAndEmbedPhysicalEndpointBucketing(t *testing.T) {
	adapter := &stubExternalTextEmbedAdapter{
		discovered: []externalexec.DiscoveredTarget{
			{
				TargetID:           "qwen3:0.6b",
				DisplayName:        "qwen3:0.6b",
				CapabilityContract: aicapabilities.TextGenerate,
				SupportedFeatures:  []string{"text.generate"},
				OllamaModel: &externalexec.OllamaTargetMetadata{
					ModelName:             "qwen3:0.6b",
					Digest:                "sha256:bucket-text",
					DeclaredCapabilities:  []string{"completion"},
					SupportedCapabilities: []string{aicapabilities.TextGenerate},
				},
			},
			{
				TargetID:           "nomic-embed-text:latest",
				DisplayName:        "nomic-embed-text:latest",
				CapabilityContract: aicapabilities.TextEmbed,
				SupportedFeatures:  []string{"text.embed"},
				OllamaModel: &externalexec.OllamaTargetMetadata{
					ModelName:             "nomic-embed-text:latest",
					Digest:                "sha256:bucket-embed",
					DeclaredCapabilities:  []string{"embedding"},
					SupportedCapabilities: []string{aicapabilities.TextEmbed},
				},
			},
		},
	}
	svc, extSvc, lanExecID := newExternalSyncTestFixture(t, adapter)
	sameHostRec, err := extSvc.Store().CreateExecutor(externalexecservice.ExecutorRecord{
		OwnerAccountID: "acct-ext-1",
		DisplayName:    "Local Ollama",
		AdapterKind:    externalexec.AdapterOllama,
		Locality:       externalexec.LocalitySameHost,
		BaseURL:        "http://127.0.0.1:11434",
		AuthKind:       externalexec.AuthNone,
	}, "", 64)
	if err != nil {
		t.Fatalf("CreateExecutor same_host: %v", err)
	}

	entered := make(chan struct{})
	release := make(chan struct{})
	adapter.syncFn = func(ctx context.Context, ep externalexec.ResolvedEndpoint, cap *externalexec.TextCapture) (externalexec.TextOutcome, error) {
		if ep.Locality == externalexec.LocalitySameHost {
			select {
			case <-entered:
			default:
				close(entered)
			}
			select {
			case <-release:
			case <-ctx.Done():
				return externalexec.TextOutcome{}, ctx.Err()
			}
		}
		return externalexec.TextOutcome{
			Text:          "ok-" + string(ep.Locality),
			FinishReason:  runtimev1.FinishReason_FINISH_REASON_STOP,
			ModelResolved: cap.ModelName,
		}, nil
	}

	baseCtx := scenarioJobUserContext("app.ext", "acct-ext-1")
	sameHostTextCtx := executionintent.WithIntent(baseCtx, executionintent.Intent{
		CapabilityContract:  aicapabilities.TextGenerate,
		Route:               runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
		ExternalExecutorRef: sameHostRec.ExecutorID,
		ExternalTargetRef:   "qwen3:0.6b",
	})
	sameHostEmbedCtx := executionintent.WithIntent(baseCtx, executionintent.Intent{
		CapabilityContract:  aicapabilities.TextEmbed,
		Route:               runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
		ExternalExecutorRef: sameHostRec.ExecutorID,
		ExternalTargetRef:   "nomic-embed-text:latest",
	})
	lanTextCtx := executionintent.WithIntent(baseCtx, executionintent.Intent{
		CapabilityContract:  aicapabilities.TextGenerate,
		Route:               runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
		ExternalExecutorRef: lanExecID,
		ExternalTargetRef:   "qwen3:0.6b",
	})

	textReq := &runtimev1.ExecuteScenarioRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.ext", SubjectUserId: "acct-ext-1"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{
			TextGenerate: &runtimev1.TextGenerateScenarioSpec{
				Input: []*runtimev1.ChatMessage{{Role: "user", Content: "hold slot"}},
			},
		}},
	}
	embedReq := &runtimev1.ExecuteScenarioRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.ext", SubjectUserId: "acct-ext-1"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_EMBED,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextEmbed{
			TextEmbed: &runtimev1.TextEmbedScenarioSpec{Inputs: []string{"hello"}},
		}},
	}

	firstDone := make(chan error, 1)
	go func() {
		_, err := svc.ExecuteScenario(sameHostTextCtx, textReq)
		firstDone <- err
	}()
	select {
	case <-entered:
	case <-time.After(2 * time.Second):
		t.Fatal("first same_host text call did not start")
	}

	// Same-host embed shares external:same_host (cap=1) and must wait until timeout while text holds the slot.
	shortEmbedCtx, cancelShort := context.WithTimeout(sameHostEmbedCtx, 80*time.Millisecond)
	defer cancelShort()
	if _, err := svc.ExecuteScenario(shortEmbedCtx, embedReq); err == nil {
		t.Fatal("expected same_host text.embed to block behind same_host text.generate on external:same_host")
	}

	// LAN executor uses external:lan:<id> and proceeds concurrently while same_host is busy.
	lanCtx, cancelLan := context.WithTimeout(lanTextCtx, time.Second)
	defer cancelLan()
	resp, err := svc.ExecuteScenario(lanCtx, textReq)
	if err != nil {
		t.Fatalf("expected LAN executor to proceed concurrently while same_host is busy: %v", err)
	}
	if resp.GetOutput().GetTextGenerate().GetText() != "ok-lan" {
		t.Fatalf("unexpected LAN output: %q", resp.GetOutput().GetTextGenerate().GetText())
	}

	close(release)
	if err := <-firstDone; err != nil {
		t.Fatalf("first same_host text call failed: %v", err)
	}
}

func TestExternalTextEmbed_SimultaneousDigestAndDimensionChangeSucceedsFirstRequest(t *testing.T) {
	var (
		mu         sync.Mutex
		liveDigest = "sha256:digest-v1"
		liveDims   = 4
		showCalls  atomic.Int32
	)

	ollamaSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		mu.Lock()
		d := liveDigest
		dims := liveDims
		mu.Unlock()

		switch r.URL.Path {
		case "/api/tags":
			_, _ = fmt.Fprintf(w, `{"models":[{"name":"nomic-embed-text:latest","model":"nomic-embed-text:latest","digest":%q,"size":500000}]}`, d)
		case "/api/show":
			showCalls.Add(1)
			_, _ = fmt.Fprintf(w, `{"capabilities":["embedding"],"model_info":{"nomic-bert.embedding_length":%d}}`, dims)
		case "/api/embed":
			if dims == 4 {
				_, _ = w.Write([]byte(`{"model":"nomic-embed-text:latest","embeddings":[[0.1,0.2,0.3,0.4]],"prompt_eval_count":4}`))
				return
			}
			_, _ = w.Write([]byte(`{"model":"nomic-embed-text:latest","embeddings":[[0.7,0.8,0.9]],"prompt_eval_count":4}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer ollamaSrv.Close()

	svc := newTestService(slog.New(slog.NewTextHandler(io.Discard, nil)))
	adapter := ollama.NewAdapter()
	defer adapter.Close()

	reg := externalexec.NewRegistry()
	if err := reg.RegisterInspector(adapter); err != nil {
		t.Fatal(err)
	}
	if err := reg.RegisterTextEmbed(adapter.Kind(), adapter); err != nil {
		t.Fatal(err)
	}
	store := externalexecservice.NewStoreWithMemorySecrets(t.TempDir())
	extSvc := externalexecservice.New(slog.New(slog.NewTextHandler(io.Discard, nil)), store, reg, nil)
	svc.SetExternalExecutorRegistry(reg)
	svc.SetExternalExecutorService(extSvc)

	rec, err := store.CreateExecutor(externalexecservice.ExecutorRecord{
		OwnerAccountID: "acct-ext-drift",
		DisplayName:    "Local Ollama",
		AdapterKind:    externalexec.AdapterOllama,
		Locality:       externalexec.LocalitySameHost,
		BaseURL:        ollamaSrv.URL,
		AuthKind:       externalexec.AuthNone,
	}, "", 64)
	if err != nil {
		t.Fatalf("CreateExecutor: %v", err)
	}

	ctx := executionintent.WithIntent(scenarioJobUserContext("app.ext", "acct-ext-drift"), executionintent.Intent{
		CapabilityContract:  aicapabilities.TextEmbed,
		Route:               runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
		ExternalExecutorRef: rec.ExecutorID,
		ExternalTargetRef:   "nomic-embed-text:latest",
	})
	req := &runtimev1.ExecuteScenarioRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.ext", SubjectUserId: "acct-ext-drift"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_EMBED,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextEmbed{
			TextEmbed: &runtimev1.TextEmbedScenarioSpec{Inputs: []string{"hello"}},
		}},
	}

	// 1. Warm discovery cache with (digest-v1, dim=4).
	resp1, err := svc.ExecuteScenario(ctx, req)
	if err != nil {
		t.Fatalf("warm ExecuteScenario embed v1 failed: %v", err)
	}
	vecs1 := resp1.GetOutput().GetTextEmbed().GetVectors()
	space1 := resp1.GetOutput().GetTextEmbed().GetSpaceId()
	if len(vecs1) != 1 || len(vecs1[0].GetValues()) != 4 || !strings.HasPrefix(space1, "emb-v1-") {
		t.Fatalf("unexpected v1 output: vectors=%+v space_id=%q", vecs1, space1)
	}
	if showCalls.Load() != 1 {
		t.Fatalf("expected 1 /api/show call to warm cache, got %d", showCalls.Load())
	}

	// 2. Mutate mock Ollama server simultaneously to (digest-v2, dim=3) while cache holds (digest-v1, dim=4).
	mu.Lock()
	liveDigest = "sha256:digest-v2"
	liveDims = 3
	mu.Unlock()

	// 3. VERY FIRST ExecuteScenario request after simultaneous digest+dimension change MUST succeed immediately!
	resp2, err := svc.ExecuteScenario(ctx, req)
	if err != nil {
		t.Fatalf("first ExecuteScenario after simultaneous digest+dim change failed: %v", err)
	}
	vecs2 := resp2.GetOutput().GetTextEmbed().GetVectors()
	space2 := resp2.GetOutput().GetTextEmbed().GetSpaceId()
	if len(vecs2) != 1 || len(vecs2[0].GetValues()) != 3 {
		t.Fatalf("expected 1 vector of dim=3, got %+v", vecs2)
	}
	if !strings.HasPrefix(space2, "emb-v1-") || space2 == space1 {
		t.Fatalf("expected new space_id after simultaneous digest+dim change: v1=%q v2=%q", space1, space2)
	}
	if showCalls.Load() != 2 {
		t.Fatalf("expected live re-discovery (/api/show count=2), got %d", showCalls.Load())
	}
}

func TestExternalSyncStreamAssistantTurnItemToolResultFlushAndJSONObjectAndReasoningGuard(t *testing.T) {
	ctxLen := uint64(8192)
	adapter := &stubExternalTextEmbedAdapter{
		discovered: []externalexec.DiscoveredTarget{
			{
				TargetID:           "tools-model:latest",
				DisplayName:        "tools-model:latest",
				CapabilityContract: aicapabilities.TextGenerate,
				SupportedFeatures:  []string{"text.generate"},
				OllamaModel: &externalexec.OllamaTargetMetadata{
					ModelName:             "tools-model:latest",
					Digest:                "sha256:toolsdigest1",
					DeclaredCapabilities:  []string{"completion", "tools"},
					SupportedCapabilities: []string{aicapabilities.TextGenerate},
					ContextLength:         &ctxLen,
				},
				TextBehaviors: []*runtimev1.TextBehaviorCapabilityProjection{
					{
						Kind:                    runtimev1.TextBehaviorKind_TEXT_BEHAVIOR_KIND_TOOL_USE,
						ImplementationSupported: true,
						ConfigurationState:      runtimev1.TextBehaviorConfigurationState_TEXT_BEHAVIOR_CONFIGURATION_STATE_CONFIGURED,
					},
				},
			},
			{
				TargetID:           "bare-model:latest",
				DisplayName:        "bare-model:latest",
				CapabilityContract: aicapabilities.TextGenerate,
				SupportedFeatures:  []string{"text.generate"},
				OllamaModel: &externalexec.OllamaTargetMetadata{
					ModelName:             "bare-model:latest",
					Digest:                "sha256:baredigest1",
					DeclaredCapabilities:  nil, // Empty DeclaredCapabilities!
					SupportedCapabilities: []string{aicapabilities.TextGenerate},
					ContextLength:         &ctxLen,
				},
			},
		},
	}
	svc, _, execID := newExternalSyncTestFixture(t, adapter)
	baseCtx := scenarioJobUserContext("app.ext", "acct-ext-1")

	// 1. P1-G05 + P1-G06: assistant TurnItems ToolCall + ToolResult flushes assistant + Role:"tool",
	//    and RESPONSE_FORMAT_KIND_JSON_OBJECT maps to "json_object".
	toolsCtx := executionintent.WithIntent(baseCtx, executionintent.Intent{
		CapabilityContract:  aicapabilities.TextGenerate,
		Route:               runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
		ExternalExecutorRef: execID,
		ExternalTargetRef:   "tools-model:latest",
	})
	schema, _ := structpb.NewStruct(map[string]any{"type": "object"})
	var captured *externalexec.TextCapture
	adapter.syncFn = func(_ context.Context, _ externalexec.ResolvedEndpoint, cap *externalexec.TextCapture) (externalexec.TextOutcome, error) {
		captured = cap
		return externalexec.TextOutcome{Text: `{"ok":true}`, FinishReason: runtimev1.FinishReason_FINISH_REASON_STOP, ModelResolved: cap.ModelName}, nil
	}
	_, err := svc.ExecuteScenario(toolsCtx, &runtimev1.ExecuteScenarioRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.ext", SubjectUserId: "acct-ext-1"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{
			TextGenerate: &runtimev1.TextGenerateScenarioSpec{
				Tools: []*runtimev1.ToolSpec{{Kind: runtimev1.ToolSpecKind_TOOL_SPEC_KIND_FUNCTION, Name: "lookup", InputSchema: schema}},
				Input: []*runtimev1.ChatMessage{
					{Role: "user", Content: "check weather"},
					{
						Role: "assistant",
						TurnItems: []*runtimev1.TextTurnItem{
							{Item: &runtimev1.TextTurnItem_Output{Output: &runtimev1.TextOutputItem{
								Item: &runtimev1.TextOutputItem_ToolCall{ToolCall: &runtimev1.ToolCall{Id: "call-1", Name: "lookup", ArgumentsJson: `{"city":"Paris"}`}},
							}}},
							{Item: &runtimev1.TextTurnItem_ToolResult{ToolResult: &runtimev1.ToolResult{
								ToolCallId: "call-1",
								ToolName:   "lookup",
								Result:     structpb.NewStringValue("sunny"),
							}}},
						},
					},
				},
				ResponseFormat: &runtimev1.ResponseFormat{Kind: runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_JSON_OBJECT},
			},
		}},
	})
	if err != nil {
		t.Fatalf("ExecuteScenario external tool result + json_object: %v", err)
	}
	if captured == nil {
		t.Fatal("adapter did not receive TextCapture")
	}
	if captured.ResponseFormat != "json_object" {
		t.Fatalf("ResponseFormat = %q, want %q", captured.ResponseFormat, "json_object")
	}
	if len(captured.Messages) != 3 ||
		captured.Messages[1].Role != "assistant" || len(captured.Messages[1].ToolCalls) != 1 ||
		captured.Messages[2].Role != "tool" || captured.Messages[2].ToolCallID != "call-1" {
		t.Fatalf("assistant TurnItems ToolResult did not flush cleanly to Role:\"tool\": %+v", captured.Messages)
	}

	// 2. P1-G07 + P1-3: REASONING_ACTIVATION_REQUIRED rejected with AI_TEXT_BEHAVIOR_UNSUPPORTED +
	//    ExecutionDiagnostic(DIALECT_SURFACE) EVEN WHEN DeclaredCapabilities is empty!
	bareCtx := executionintent.WithIntent(baseCtx, executionintent.Intent{
		CapabilityContract:  aicapabilities.TextGenerate,
		Route:               runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
		ExternalExecutorRef: execID,
		ExternalTargetRef:   "bare-model:latest",
	})
	_, err = svc.ExecuteScenario(bareCtx, &runtimev1.ExecuteScenarioRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.ext", SubjectUserId: "acct-ext-1"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{
			TextGenerate: &runtimev1.TextGenerateScenarioSpec{
				Input: []*runtimev1.ChatMessage{{Role: "user", Content: "think hard"}},
				Reasoning: &runtimev1.ReasoningConfig{
					Activation:   runtimev1.ReasoningActivation_REASONING_ACTIVATION_REQUIRED,
					Presentation: runtimev1.ReasoningPresentation_REASONING_PRESENTATION_HIDDEN,
				},
			},
		}},
	})
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED {
		t.Fatalf("REASONING_ACTIVATION_REQUIRED on bare model: err=%v reason=%v, want AI_TEXT_BEHAVIOR_UNSUPPORTED", err, reason)
	}
	if diag, ok := aidiagnostic.Extract(err); !ok || diag.Layer != aidiagnostic.DialectSurface {
		t.Fatalf("REASONING_ACTIVATION_REQUIRED diagnostic = %+v (ok=%v), want DialectSurface", diag, ok)
	}

	// 2b. REASONING_ACTIVATION_ADAPTIVE on non-reasoning model rejected with DIALECT_SURFACE.
	_, err = svc.ExecuteScenario(bareCtx, &runtimev1.ExecuteScenarioRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.ext", SubjectUserId: "acct-ext-1"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{
			TextGenerate: &runtimev1.TextGenerateScenarioSpec{
				Input: []*runtimev1.ChatMessage{{Role: "user", Content: "think adaptively"}},
				Reasoning: &runtimev1.ReasoningConfig{
					Activation:   runtimev1.ReasoningActivation_REASONING_ACTIVATION_ADAPTIVE,
					Presentation: runtimev1.ReasoningPresentation_REASONING_PRESENTATION_HIDDEN,
				},
			},
		}},
	})
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED {
		t.Fatalf("REASONING_ACTIVATION_ADAPTIVE on bare model: err=%v reason=%v, want AI_TEXT_BEHAVIOR_UNSUPPORTED", err, reason)
	}
	if diag, ok := aidiagnostic.Extract(err); !ok || diag.Layer != aidiagnostic.DialectSurface {
		t.Fatalf("REASONING_ACTIVATION_ADAPTIVE diagnostic = %+v (ok=%v), want DialectSurface", diag, ok)
	}

	// 2c. Exact reasoning token budget rejected with DIALECT_SURFACE (field="reasoning.budget").
	_, err = svc.ExecuteScenario(toolsCtx, &runtimev1.ExecuteScenarioRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.ext", SubjectUserId: "acct-ext-1"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{
			TextGenerate: &runtimev1.TextGenerateScenarioSpec{
				Input: []*runtimev1.ChatMessage{{Role: "user", Content: "exact budget"}},
				Reasoning: &runtimev1.ReasoningConfig{
					Activation:   runtimev1.ReasoningActivation_REASONING_ACTIVATION_REQUIRED,
					Intensity:    &runtimev1.ReasoningConfig_ExactBudgetTokens{ExactBudgetTokens: 1024},
					Presentation: runtimev1.ReasoningPresentation_REASONING_PRESENTATION_SUMMARY,
				},
			},
		}},
	})
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED {
		t.Fatalf("ExactBudgetTokens on external model: err=%v reason=%v, want AI_TEXT_BEHAVIOR_UNSUPPORTED", err, reason)
	}
	if diag, ok := aidiagnostic.Extract(err); !ok || diag.Layer != aidiagnostic.DialectSurface || diag.Field != "reasoning.budget" {
		t.Fatalf("ExactBudgetTokens diagnostic = %+v (ok=%v), want DialectSurface field=reasoning.budget", diag, ok)
	}

	// 3. P1-E06: ResolvePublicChatTextBinding + ResolvePublicChatTextContextMetadata support ROUTE_POLICY_EXTERNAL.
	route, model, err := svc.ResolvePublicChatTextBinding(toolsCtx, runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL, "tools-model:latest")
	if err != nil || route != runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL || model != "tools-model:latest" {
		t.Fatalf("ResolvePublicChatTextBinding(external) = (%v, %q, %v)", route, model, err)
	}
	cw, catVer, modRev, prov, _, err := svc.ResolvePublicChatTextContextMetadata(toolsCtx, runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL, "tools-model:latest", nil)
	if err != nil || cw != ctxLen || catVer == "" || modRev == "" || prov == "" {
		t.Fatalf("ResolvePublicChatTextContextMetadata(external) = (cw=%d cat=%q rev=%q prov=%q err=%v)", cw, catVer, modRev, prov, err)
	}

	// 3b. R2-P1-14: ResolvePublicChatTextContextMetadata honors RuntimeAccountSubjectFromContext
	// even on background contexts without authn.Identity.
	bgCtx := executionintent.WithRuntimeAccountSubject(context.Background(), "acct-ext-1")
	bgCtx = executionintent.WithIntent(bgCtx, executionintent.Intent{
		CapabilityContract:  aicapabilities.TextGenerate,
		Route:               runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
		ExternalExecutorRef: execID,
		ExternalTargetRef:   "tools-model:latest",
	})
	bgCW, bgCatVer, _, bgProv, _, err := svc.ResolvePublicChatTextContextMetadata(bgCtx, runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL, "tools-model:latest", nil)
	if err != nil || bgCW != ctxLen || bgCatVer != "external" || bgProv != "ollama" {
		t.Fatalf("ResolvePublicChatTextContextMetadata(background runtime account subject) = (cw=%d cat=%q prov=%q err=%v)", bgCW, bgCatVer, bgProv, err)
	}
}
