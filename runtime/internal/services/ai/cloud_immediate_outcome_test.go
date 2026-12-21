package ai

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/rpcctx"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

func setupManagedCloudTextOutcomeFixture(t *testing.T, handler http.HandlerFunc) (*managedCloudScenarioTestFixture, *runtimev1.ExecuteScenarioRequest, *runtimev1.StreamScenarioRequest, *httptest.Server) {
	t.Helper()
	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)

	fixture := newManagedCloudScenarioTestFixture(t, "openai", "gpt-6-luna", server.URL, Config{
		CloudProviders:        map[string]nimillm.ProviderCredentials{},
		AllowLoopbackEndpoint: true,
	})
	target := cloudModelTargetForDescriptor(fixture.descriptor, "text.generate")
	target.WireDialect = nimillm.DialectOpenAIChatCompletions
	config := appAIConfig("app.cloud.outcome", &runtimev1.AIConfigCapabilityIntent{
		CapabilityContract: "text.generate",
		Defaults:           mustCloudDefaults(t, map[string]any{"maxTokens": 32}),
		Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
			ConnectorRef: fixture.connectorID,
			Target:       target,
		}},
	})
	if err := overwriteAIConfigStoreForTest(scenarioJobUserContext("app.cloud.outcome", "user-001"), fixture.service.aiConfigStore, "user-001", config); err != nil {
		t.Fatalf("store AIConfig: %v", err)
	}
	spec := &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{TextGenerate: &runtimev1.TextGenerateScenarioSpec{
		Input: []*runtimev1.ChatMessage{{Role: "user", Content: "check cloud outcome"}},
	}}}
	execReq := &runtimev1.ExecuteScenarioRequest{
		Head:          &runtimev1.ScenarioRequestHead{AppId: "app.cloud.outcome", SubjectUserId: "user-001", TimeoutMs: 10_000},
		ScenarioType:  runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
		ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_SYNC,
		Spec:          spec,
	}
	streamReq := &runtimev1.StreamScenarioRequest{
		Head:          &runtimev1.ScenarioRequestHead{AppId: "app.cloud.outcome", SubjectUserId: "user-001", TimeoutMs: 10_000},
		ScenarioType:  runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
		ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_STREAM,
		Spec:          spec,
	}
	return &fixture, execReq, streamReq, server
}

func assertOutcomeUncertainError(t *testing.T, err error, wantCause runtimev1.ExecutionInterruptionCause, wantReason runtimev1.ReasonCode) {
	t.Helper()
	if err == nil {
		t.Fatal("expected error, got nil")
	}
	if wantReason != runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED {
		if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != wantReason {
			t.Fatalf("reason = %v (present=%v), want %v; err=%v", reason, ok, wantReason, err)
		}
	}
	interruption := executionInterruptionFromError(err)
	if interruption == nil ||
		interruption.GetCause() != wantCause ||
		interruption.GetResubmitDisposition() != runtimev1.ExecutionResubmitDisposition_EXECUTION_RESUBMIT_DISPOSITION_OUTCOME_UNCERTAIN {
		t.Fatalf("interruption = %#v, want cause=%v disposition=OUTCOME_UNCERTAIN; err=%v", interruption, wantCause, err)
	}
	meta, ok := grpcerr.ExtractReasonMetadata(err)
	if !ok {
		t.Fatalf("expected structured ErrorInfo metadata on err=%v", err)
	}
	if meta["retryable"] != "false" {
		t.Fatalf("retryable metadata = %q, want false", meta["retryable"])
	}
	if meta["action_hint"] != outcomeUncertainActionHint {
		t.Fatalf("action_hint = %q, want %q", meta["action_hint"], outcomeUncertainActionHint)
	}
	msg := strings.ToLower(status.Convert(err).Message())
	if !strings.Contains(msg, "unknown") || !strings.Contains(msg, "charges") {
		t.Fatalf("error message must disclose unknown outcome and possible charges, got %q", msg)
	}
}

func TestCloudImmediateTrustworthySuccessAnd4xxRejectionAreNotOutcomeUncertain(t *testing.T) {
	var failAuth atomic.Bool
	var calls atomic.Int32
	fixture, execReq, _, _ := setupManagedCloudTextOutcomeFixture(t, func(w http.ResponseWriter, _ *http.Request) {
		calls.Add(1)
		if failAuth.Load() {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"error":{"message":"invalid key"}}`))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"confirmed result"},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":2}}`))
	})
	ctx := scenarioJobUserContext("app.cloud.outcome", "user-001")
	resp, err := fixture.service.ExecuteScenario(ctx, execReq)
	if err != nil || outputText(resp.GetOutput()) != "confirmed result" {
		t.Fatalf("ExecuteScenario success = %+v, %v", resp, err)
	}
	if resp.GetUsage().GetInputTokens() != 3 || resp.GetUsage().GetOutputTokens() != 2 {
		t.Fatalf("unexpected usage: %+v", resp.GetUsage())
	}

	failAuth.Store(true)
	_, err = fixture.service.ExecuteScenario(ctx, execReq)
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED {
		t.Fatalf("401 reason = %v (present=%v), err=%v", reason, ok, err)
	}
	if interruption := executionInterruptionFromError(err); interruption != nil {
		t.Fatalf("trustworthy 4xx rejection must not carry interruption: %#v", interruption)
	}
	if calls.Load() != 2 {
		t.Fatalf("provider hits = %d, want 2", calls.Load())
	}
}

func TestCloudSyncRejectedStructureReturnsOnlyMeasuredUsage(t *testing.T) {
	for _, tc := range []struct {
		name  string
		usage string
	}{
		{"known", `,"usage":{"prompt_tokens":19,"completion_tokens":7}`},
		{"absent", ""},
		{"invalid", `,"usage":{"prompt_tokens":19,"completion_tokens":-1}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var calls atomic.Int32
			f, req, _, _ := setupManagedCloudTextOutcomeFixture(t, func(w http.ResponseWriter, _ *http.Request) {
				calls.Add(1)
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"private rejected text"},"finish_reason":"stop"}]` + tc.usage + `}`))
			})
			req.GetSpec().GetTextGenerate().ResponseFormat = &runtimev1.ResponseFormat{Kind: runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_JSON_OBJECT}
			out, err := f.service.ExecuteScenario(scenarioJobUserContext("app.cloud.outcome", "user-001"), req)
			if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_OUTPUT_INVALID || calls.Load() != 1 || out.GetOutput() != nil || out.GetFinishReason() != runtimev1.FinishReason_FINISH_REASON_UNSPECIFIED {
				t.Fatalf("response=%v calls=%d err=%v", out, calls.Load(), err)
			}
			if tc.name == "known" {
				if out.GetUsage().GetInputTokens() != 19 || out.GetUsage().GetOutputTokens() != 7 {
					t.Fatalf("measurement lost: %v", out.GetUsage())
				}
			} else if out != nil {
				t.Fatalf("unmeasured response: %v", out)
			}
		})
	}
}

func TestCloudImmediateDialFailureHasNoBillingUncertainty(t *testing.T) {
	fixture, execReq, streamReq, provider := setupManagedCloudTextOutcomeFixture(t, http.NotFound)
	provider.Close()
	ctx := scenarioJobUserContext("app.cloud.outcome", "user-001")
	_, err := fixture.service.ExecuteScenario(ctx, execReq)
	reason, _ := grpcerr.ExtractReasonCode(err)
	metadata, _ := grpcerr.ExtractReasonMetadata(err)
	if status.Code(err) != codes.Unavailable || reason != runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE ||
		metadata["action_hint"] != callerMayResubmitActionHint || executionInterruptionFromError(err) != nil {
		t.Fatalf("ExecuteScenario refused provider connection = %v, want typed unavailable with safe resubmit hint", err)
	}

	stream := &mockScenarioEventStream{ctx: ctx}
	if err := fixture.service.StreamScenario(streamReq, stream); err != nil {
		t.Fatalf("StreamScenario refused provider connection returned %v instead of a terminal failure event", err)
	}
	if len(stream.events) == 0 {
		t.Fatal("StreamScenario emitted no events")
	}
	failed := stream.events[len(stream.events)-1].GetFailed()
	if failed.GetReasonCode() != runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE ||
		failed.GetActionHint() != callerMayResubmitActionHint || failed.GetInterruption() != nil {
		t.Fatalf("StreamScenario refused provider connection = %v, want unavailable with safe resubmit hint", failed)
	}
}

func TestCloudImmediateSpeechStreamDistinguishesConnectionFailureFromLostOutcome(t *testing.T) {
	for _, dispatched := range []bool{false, true} {
		name := "no provider connection"
		if dispatched {
			name = "connection lost after provider received request"
		}
		t.Run(name, func(t *testing.T) {
			var calls atomic.Int32
			provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/v1/audio/speech" {
					http.NotFound(w, r)
					return
				}
				calls.Add(1)
				conn, _, err := w.(http.Hijacker).Hijack()
				if err != nil {
					t.Error(err)
					return
				}
				_ = conn.Close()
			}))
			t.Cleanup(provider.Close)
			fixture := newManagedCloudScenarioTestFixture(t, "mistral", "voxtral-mini-tts-3-0", provider.URL+"/v1", Config{
				AllowLoopbackEndpoint: true,
			})
			if !dispatched {
				provider.Close()
			}
			ctx := withCloudScenarioTestIntent(scenarioJobUserContext("app-1", "user-001"), "audio.synthesize", fixture.targetRef)
			stream := &mockScenarioEventStream{ctx: ctx}
			err := fixture.service.StreamScenario(&runtimev1.StreamScenarioRequest{
				Head:          &runtimev1.ScenarioRequestHead{AppId: "app-1", SubjectUserId: "user-001", TimeoutMs: 10_000},
				ScenarioType:  runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_SYNTHESIZE,
				ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_STREAM,
				Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_SpeechSynthesize{SpeechSynthesize: &runtimev1.SpeechSynthesizeScenarioSpec{
					Text:        "Check the speech outcome.",
					AudioFormat: "mp3",
					VoiceRef: &runtimev1.VoiceReference{
						Kind:      runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_PRESET,
						Reference: &runtimev1.VoiceReference_PresetVoiceId{PresetVoiceId: "voice_3142"},
					},
				}}},
			}, stream)
			if err != nil || len(stream.events) != 2 {
				t.Fatalf("expected start and terminal failure, got %v, err=%v", stream.events, err)
			}
			if started := stream.events[0].GetStarted(); started.GetVoiceOutputMode() != runtimev1.VoiceOutputMode_VOICE_OUTPUT_MODE_NATIVE_STREAM {
				t.Fatalf("expected native speech stream, got %v", started)
			}
			failed := stream.events[1].GetFailed()
			if failed.GetReasonCode() != runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE {
				t.Fatalf("expected provider unavailable, got %v", failed)
			}
			if dispatched {
				if failed.GetInterruption().GetResubmitDisposition() != runtimev1.ExecutionResubmitDisposition_EXECUTION_RESUBMIT_DISPOSITION_OUTCOME_UNCERTAIN ||
					failed.GetActionHint() != outcomeUncertainActionHint || calls.Load() != 1 {
					t.Fatalf("expected one attempted provider request and unknown outcome, got %v after %d requests", failed, calls.Load())
				}
			} else if failed.GetInterruption() != nil || failed.GetActionHint() != callerMayResubmitActionHint || calls.Load() != 0 {
				t.Fatalf("expected confirmed pre-dispatch failure, got %v after %d requests", failed, calls.Load())
			}
		})
	}
}

func TestCloudImmediateRuntimeRestartAfterDispatchReportsOutcomeUncertainWithoutReplay(t *testing.T) {
	dispatched := make(chan struct{})
	release := make(chan struct{})
	var calls atomic.Int32

	fixture, execReq, _, _ := setupManagedCloudTextOutcomeFixture(t, func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		select {
		case <-dispatched:
		default:
			close(dispatched)
		}
		select {
		case <-release:
		case <-r.Context().Done():
		}
	})
	t.Cleanup(func() { close(release) })

	shutdownCtx, shutdownSignal := rpcctx.WithShutdownSignal(scenarioJobUserContext("app.cloud.outcome", "user-001"))
	requestCtx, cancel := context.WithCancel(shutdownCtx)
	result := make(chan error, 1)
	go func() {
		_, err := fixture.service.ExecuteScenario(requestCtx, execReq)
		result <- err
	}()
	waitForRestartTestSignal(t, dispatched, "cloud request did not reach provider")
	fixture.service.BeginRuntimeRestart()
	shutdownSignal.MarkServerShutdown()
	cancel()

	select {
	case err := <-result:
		assertOutcomeUncertainError(t, err, runtimev1.ExecutionInterruptionCause_EXECUTION_INTERRUPTION_CAUSE_RUNTIME_RESTART, runtimev1.ReasonCode_AI_EXECUTION_INTERRUPTED)
	case <-time.After(3 * time.Second):
		t.Fatal("cloud restart execution did not stop")
	}
	if calls.Load() != 1 {
		t.Fatalf("provider hits = %d, want 1 (no auto-replay)", calls.Load())
	}
	fixture.service.scenarioJobs.mu.RLock()
	jobCount := len(fixture.service.scenarioJobs.jobs)
	fixture.service.scenarioJobs.mu.RUnlock()
	if jobCount != 0 {
		t.Fatalf("immediate cloud restart persisted jobs = %d, want 0", jobCount)
	}
}

func TestCloudImmediateRuntimeRunningTimeoutReportsActualCauseAndOutcomeUncertain(t *testing.T) {
	dispatched := make(chan struct{})
	release := make(chan struct{})
	var calls atomic.Int32

	fixture, execReq, _, _ := setupManagedCloudTextOutcomeFixture(t, func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		select {
		case <-dispatched:
		default:
			close(dispatched)
		}
		select {
		case <-release:
		case <-r.Context().Done():
		}
	})
	t.Cleanup(func() { close(release) })
	execReq.Head.TimeoutMs = 150

	_, err := fixture.service.ExecuteScenario(scenarioJobUserContext("app.cloud.outcome", "user-001"), execReq)
	waitForRestartTestSignal(t, dispatched, "cloud request did not reach provider")
	assertOutcomeUncertainError(t, err, runtimev1.ExecutionInterruptionCause_EXECUTION_INTERRUPTION_CAUSE_UNSPECIFIED, runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT)
	if status.Code(err) != codes.DeadlineExceeded {
		t.Fatalf("grpc code = %v, want DeadlineExceeded", status.Code(err))
	}
	if calls.Load() != 1 {
		t.Fatalf("provider hits = %d, want 1 (no auto-replay)", calls.Load())
	}
}

func TestCloudImmediateRuntimeRunningCancelAfterDispatchPreservesCancelAndOutcomeUncertain(t *testing.T) {
	dispatched := make(chan struct{})
	release := make(chan struct{})
	var calls atomic.Int32

	fixture, execReq, _, _ := setupManagedCloudTextOutcomeFixture(t, func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		select {
		case <-dispatched:
		default:
			close(dispatched)
		}
		select {
		case <-release:
		case <-r.Context().Done():
		}
	})
	t.Cleanup(func() { close(release) })

	requestCtx, cancel := context.WithCancel(scenarioJobUserContext("app.cloud.outcome", "user-001"))
	result := make(chan error, 1)
	go func() {
		_, err := fixture.service.ExecuteScenario(requestCtx, execReq)
		result <- err
	}()
	waitForRestartTestSignal(t, dispatched, "cloud request did not reach provider")
	cancel()

	select {
	case err := <-result:
		assertOutcomeUncertainError(t, err, runtimev1.ExecutionInterruptionCause_EXECUTION_INTERRUPTION_CAUSE_UNSPECIFIED, runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED)
		if status.Code(err) != codes.Canceled {
			t.Fatalf("grpc code = %v, want Canceled", status.Code(err))
		}
		if reason, _ := grpcerr.ExtractReasonCode(err); reason == runtimev1.ReasonCode_AI_EXECUTION_INTERRUPTED {
			t.Fatalf("client cancel must not fabricate AI_EXECUTION_INTERRUPTED: %v", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("canceled cloud execution did not stop")
	}
	if calls.Load() != 1 {
		t.Fatalf("provider hits = %d, want 1 (no auto-replay)", calls.Load())
	}
}

func TestCloudStreamPartialDropAndRestartReportOutcomeUncertainWithoutFabricatedCompletion(t *testing.T) {
	var calls atomic.Int32
	fixture, _, streamReq, _ := setupManagedCloudTextOutcomeFixture(t, func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		w.Header().Set("Content-Type", "text/event-stream")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("data: {\"choices\":[{\"delta\":{\"content\":\"partial token \"}}]}\n\n"))
		if flusher, ok := w.(http.Flusher); ok {
			flusher.Flush()
		}
		// Abruptly close connection without [DONE] or finish_reason!
		if hj, ok := w.(http.Hijacker); ok {
			if conn, _, err := hj.Hijack(); err == nil {
				_ = conn.Close()
			}
		}
	})

	stream := &mockScenarioEventStream{ctx: scenarioJobUserContext("app.cloud.outcome", "user-001")}
	err := fixture.service.StreamScenario(streamReq, stream)
	if err != nil {
		t.Fatalf("partial stream failure on open client channel should emit terminal FAILED event, got err=%v", err)
	}
	if calls.Load() != 1 {
		t.Fatalf("provider hits = %d, want 1", calls.Load())
	}
	var failed *runtimev1.ScenarioStreamFailed
	for i, ev := range stream.events {
		if ev.GetEventType() == runtimev1.StreamEventType_STREAM_EVENT_COMPLETED {
			t.Fatalf("partial broken cloud stream fabricated COMPLETED at %d", i)
		}
		if ev.GetEventType() == runtimev1.StreamEventType_STREAM_EVENT_FAILED {
			failed = ev.GetFailed()
			if i != len(stream.events)-1 {
				t.Fatalf("emitted events after terminal FAILED")
			}
		}
	}
	if failed == nil {
		t.Fatalf("expected terminal FAILED event, got events=%v", stream.events)
	}
	if failed.GetActionHint() != outcomeUncertainActionHint {
		t.Fatalf("failed action_hint = %q, want %q", failed.GetActionHint(), outcomeUncertainActionHint)
	}
	if failed.GetInterruption() == nil ||
		failed.GetInterruption().GetCause() != runtimev1.ExecutionInterruptionCause_EXECUTION_INTERRUPTION_CAUSE_UNSPECIFIED ||
		failed.GetInterruption().GetResubmitDisposition() != runtimev1.ExecutionResubmitDisposition_EXECUTION_RESUBMIT_DISPOSITION_OUTCOME_UNCERTAIN {
		t.Fatalf("partial stream interruption = %#v, want UNSPECIFIED+OUTCOME_UNCERTAIN", failed.GetInterruption())
	}
}
