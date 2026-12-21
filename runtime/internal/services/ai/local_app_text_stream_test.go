package ai

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"unicode/utf8"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aiconfig"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"github.com/nimiplatform/nimi/runtime/internal/textbehavior"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/protobuf/proto"
)

type mockLocalAppTextTurnStream struct {
	ctx     context.Context
	events  []*runtimev1.StreamLocalAppTextTurnEvent
	sendErr error
}

func TestLocalAppTextTurnUsagePreservesAbsenceAndReportedZero(t *testing.T) {
	for _, usage := range []*runtimev1.UsageStats{nil, {}, {InputTokens: 7, OutputTokens: 2, ComputeMs: 99, CachedInputTokens: 3}} {
		mock := &mockLocalAppTextTurnStream{ctx: context.Background()}
		bridge := &localAppTextTurnStreamBridge{ServerStreamingServer: mock}
		if err := bridge.Send(&runtimev1.StreamScenarioEvent{Payload: &runtimev1.StreamScenarioEvent_Delta{
			Delta: textOutputDelta(0, "answer", true),
		}}); err != nil {
			t.Fatal(err)
		}
		if err := bridge.Send(&runtimev1.StreamScenarioEvent{Payload: &runtimev1.StreamScenarioEvent_Completed{
			Completed: &runtimev1.ScenarioStreamCompleted{FinishReason: runtimev1.FinishReason_FINISH_REASON_STOP, Usage: usage},
		}}); err != nil {
			t.Fatal(err)
		}
		got := mock.events[1].GetCompleted().GetUsage()
		if usage == nil {
			if got != nil {
				t.Fatal("missing usage became reported zero")
			}
			continue
		}
		if got == nil || got == usage || got.InputTokens != usage.InputTokens || got.OutputTokens != usage.OutputTokens || got.ComputeMs != 0 || got.CachedInputTokens != 0 {
			t.Fatalf("aggregate usage projection = %v from %v", got, usage)
		}
	}
}

func TestProtectedLocalTextResponsesSeparateTokenCountsFromTiming(t *testing.T) {
	for _, tc := range []struct {
		name   string
		result localexecution.TextResult
	}{
		{name: "timing-only", result: localexecution.TextResult{ComputeMS: 7}},
		{name: "reported-zero", result: localexecution.TextResult{TokenUsage: &runtimev1.UsageStats{}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			svc := newTestService(nil)
			if err := overwriteAIConfigStoreForTest(context.Background(), svc.aiConfigStore, "account-1", appAIConfig("nimi.realm-persona-studio", localAppAIConfigIntent("text.generate"))); err != nil {
				t.Fatal(err)
			}
			svc.SetLocalExecutionResolver(&mutableLocalExecutionResolver{projection: selectedTextExecutionForTest(t, "config-usage", "app.gguf")})
			tc.result.Text = "answer"
			tc.result.FinishReason = runtimev1.FinishReason_FINISH_REASON_STOP
			svc.SetLocalTextExecutionHost(&localTextHostStub{result: tc.result})
			spec := validLocalAppTextTurnSpec()

			response, err := svc.ExecuteLocalAppScenario(localAppScenarioExecuteContext(), &runtimev1.ExecuteLocalAppScenarioRequest{
				Spec: &runtimev1.ExecuteLocalAppScenarioRequest_TextGenerate{TextGenerate: spec},
			})
			if err != nil || response.GetTextGenerate() == nil || !proto.Equal(response.GetTextGenerate().GetUsage(), tc.result.TokenUsage) {
				t.Fatalf("protected sync response = %v, err = %v", response, err)
			}

			stream := &mockLocalAppTextTurnStream{ctx: localAppTextTurnContext()}
			if err := svc.StreamLocalAppTextTurn(&runtimev1.StreamLocalAppTextTurnRequest{Spec: spec}, stream); err != nil {
				t.Fatal(err)
			}
			completed := stream.events[len(stream.events)-1].GetCompleted()
			if completed == nil || !proto.Equal(completed.GetUsage(), tc.result.TokenUsage) {
				t.Fatalf("protected stream completion = %v", completed)
			}

			svc.scenarioJobs.mu.RLock()
			jobCount := len(svc.scenarioJobs.jobs)
			svc.scenarioJobs.mu.RUnlock()
			if jobCount != 0 {
				t.Fatalf("immediate local text calls persisted %d scenario jobs, want 0", jobCount)
			}

			ownerCtx := localTextIntentContext(scenarioJobUserContext("nimi.realm-persona-studio", "account-1"), nil)
			ownerReq := localTextExecuteRequestForTest()
			ownerReq.Head.AppId = "nimi.realm-persona-studio"
			ownerReq.Head.SubjectUserId = "account-1"
			ownerResp, err := svc.ExecuteScenario(ownerCtx, ownerReq)
			if err != nil {
				t.Fatalf("owner ExecuteScenario: %v", err)
			}
			if ownerResp.GetUsage() == nil || ownerResp.GetUsage().GetComputeMs() != tc.result.ComputeMS {
				t.Fatalf("owner response lost observed compute timing: got=%v want ComputeMs=%d", ownerResp.GetUsage(), tc.result.ComputeMS)
			}
		})
	}
}

func TestLocalAppSummaryEmptySealAndHiddenRefusal(t *testing.T) {
	mock := &mockLocalAppTextTurnStream{ctx: context.Background()}
	bridge := &localAppTextTurnStreamBridge{ServerStreamingServer: mock, allowSummary: true}
	delta := func(text string, complete bool) *runtimev1.StreamScenarioEvent {
		item := &runtimev1.TextOutputItemDelta{ItemIndex: 0, ItemCompleted: complete}
		if text != "" {
			item.Delta = &runtimev1.TextOutputItemDelta_ReasoningSummary{ReasoningSummary: &runtimev1.ReasoningSummaryDelta{Text: text}}
		}
		return &runtimev1.StreamScenarioEvent{Payload: &runtimev1.StreamScenarioEvent_Delta{Delta: &runtimev1.ScenarioStreamDelta{Delta: &runtimev1.ScenarioStreamDelta_TextOutputItem{TextOutputItem: item}}}}
	}
	if err := bridge.Send(delta("Authorized", false)); err != nil {
		t.Fatal(err)
	}
	if err := bridge.Send(delta("", true)); err != nil {
		t.Fatal(err)
	}
	if len(mock.events) != 2 || mock.events[1].GetReasoningSummary().GetText() != "" || !mock.events[1].GetReasoningSummary().GetItemCompleted() || bridge.nextItemIndex != 1 || bridge.hasOutput {
		t.Fatalf("summary seal=%v", mock.events)
	}
	hidden := &localAppTextTurnStreamBridge{ServerStreamingServer: &mockLocalAppTextTurnStream{ctx: context.Background()}}
	if err := hidden.Send(delta("Unrequested", false)); err == nil {
		t.Fatal("hidden summary emitted")
	}
}

func (m *mockLocalAppTextTurnStream) Send(event *runtimev1.StreamLocalAppTextTurnEvent) error {
	if m.sendErr != nil {
		return m.sendErr
	}
	m.events = append(m.events, event)
	return nil
}

func (m *mockLocalAppTextTurnStream) Context() context.Context     { return m.ctx }
func (m *mockLocalAppTextTurnStream) SendHeader(metadata.MD) error { return nil }
func (m *mockLocalAppTextTurnStream) SetHeader(metadata.MD) error  { return nil }
func (m *mockLocalAppTextTurnStream) SetTrailer(metadata.MD)       {}
func (m *mockLocalAppTextTurnStream) RecvMsg(any) error            { return nil }
func (m *mockLocalAppTextTurnStream) SendMsg(any) error            { return nil }

func localAppTextTurnContext() context.Context {
	return localAppScenarioDecisionContext(accountservice.LocalAppOperationTextTurnStream, localappop.AppOperationIDTextTurnStream)
}

func validLocalAppTextTurnSpec() *runtimev1.LocalAppTextTurnSpec {
	return &runtimev1.LocalAppTextTurnSpec{
		Messages:         []*runtimev1.LocalAppTextCandidateMessage{{Role: "user", Text: "Create a persona."}},
		Temperature:      testFloat32(0.7),
		TopP:             testFloat32(0.95),
		MaxTokens:        testInt32(512),
		TopK:             testInt32(17),
		PresencePenalty:  testFloat32(0.5),
		FrequencyPenalty: testFloat32(-0.25),
		Stop:             []string{"END"},
		Seed:             testInt64(-7),
	}
}

func validLocalAppTextTurnRequest() *runtimev1.StreamLocalAppTextTurnRequest {
	return &runtimev1.StreamLocalAppTextTurnRequest{
		Spec: validLocalAppTextTurnSpec(),
	}
}

func TestStreamLocalAppTextTurnRequiresExactDecision(t *testing.T) {
	svc := &Service{}
	stream := &mockLocalAppTextTurnStream{ctx: context.Background()}
	err := svc.StreamLocalAppTextTurn(validLocalAppTextTurnRequest(), stream)
	assertLocalAppTextCandidateError(t, err, codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE)
}

func TestStreamLocalAppTextTurnRejectsInvalidInput(t *testing.T) {
	svc := &Service{}
	stream := &mockLocalAppTextTurnStream{ctx: localAppTextTurnContext()}
	err := svc.StreamLocalAppTextTurn(&runtimev1.StreamLocalAppTextTurnRequest{
		Spec: &runtimev1.LocalAppTextTurnSpec{
			Messages: []*runtimev1.LocalAppTextCandidateMessage{{Role: "assistant", Text: " \n "}}, MaxTokens: testInt32(1),
		},
	}, stream)
	assertLocalAppTextCandidateError(t, err, codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	if len(stream.events) != 0 {
		t.Fatalf("invalid input produced events = %+v", stream.events)
	}
}

func TestStreamLocalAppTextTurnProjectsTypedDeltasAndTerminal(t *testing.T) {
	svc := newTestService(nil)
	if err := overwriteAIConfigStoreForTest(context.Background(), svc.aiConfigStore, "account-1", &runtimev1.AIConfig{
		Owner: derivedAppAIConfigOwner("nimi.realm-persona-studio"),
		Capabilities: []*runtimev1.AIConfigCapabilityIntent{{
			CapabilityContract: "text.generate",
			Route:              &runtimev1.AIConfigCapabilityIntent_Local{Local: &runtimev1.AIConfigLocalIntent{}},
		}},
	}); err != nil {
		t.Fatalf("install App AIConfig: %v", err)
	}
	svc.SetLocalExecutionResolver(&mutableLocalExecutionResolver{projection: selectedTextExecutionForTest(t, "config-app", "app.gguf")})
	svc.SetLocalTextExecutionHost(&localTextHostStub{
		streamDeltas: []localexecution.TextDelta{{Text: "hello"}, {Text: " stream"}},
		result: localexecution.TextResult{
			Text: "hello stream", FinishReason: runtimev1.FinishReason_FINISH_REASON_STOP,
		},
	})
	stream := &mockLocalAppTextTurnStream{ctx: localAppTextTurnContext()}
	if err := svc.StreamLocalAppTextTurn(validLocalAppTextTurnRequest(), stream); err != nil {
		t.Fatalf("StreamLocalAppTextTurn: %v", err)
	}
	var text strings.Builder
	var completed *runtimev1.LocalAppTextTurnCompleted
	for _, event := range stream.events {
		if delta := event.GetDelta(); delta != nil {
			text.WriteString(delta.GetText())
		}
		if event.GetCompleted() != nil {
			completed = event.GetCompleted()
		}
		if event.GetFailed() != nil {
			t.Fatalf("unexpected failed event = %+v", event.GetFailed())
		}
	}
	if text.String() != "hello stream" || completed == nil ||
		completed.GetFinishReason() != runtimev1.FinishReason_FINISH_REASON_STOP {
		t.Fatalf("stream text=%q completed=%+v events=%+v", text.String(), completed, stream.events)
	}
}

func TestLocalAppTextTurnStreamBridgeFailsClosedOnOwnerOnlyEvents(t *testing.T) {
	bridge := &localAppTextTurnStreamBridge{ServerStreamingServer: &mockLocalAppTextTurnStream{ctx: context.Background()}}
	ownerOnly := []*runtimev1.StreamScenarioEvent{
		{Payload: &runtimev1.StreamScenarioEvent_Delta{Delta: &runtimev1.ScenarioStreamDelta{
			Delta: &runtimev1.ScenarioStreamDelta_Raw{Raw: &runtimev1.RawChunk{}},
		}}},
		{Payload: &runtimev1.StreamScenarioEvent_Delta{Delta: &runtimev1.ScenarioStreamDelta{
			Delta: &runtimev1.ScenarioStreamDelta_TextOutputItem{TextOutputItem: &runtimev1.TextOutputItemDelta{
				ItemIndex: 0,
				Delta: &runtimev1.TextOutputItemDelta_ReasoningSummary{
					ReasoningSummary: &runtimev1.ReasoningSummaryDelta{Text: "thinking"},
				},
			}},
		}}},
		{Payload: &runtimev1.StreamScenarioEvent_Completed{Completed: &runtimev1.ScenarioStreamCompleted{
			FinishReason: runtimev1.FinishReason_FINISH_REASON_UNSPECIFIED,
		}}},
		{Payload: &runtimev1.StreamScenarioEvent_Failed{Failed: &runtimev1.ScenarioStreamFailed{}}},
	}
	for index, event := range ownerOnly {
		err := bridge.Send(event)
		if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_OUTPUT_INVALID {
			t.Fatalf("owner-only event %d error = %v", index, err)
		}
	}
}

func TestLocalAppTextTurnStreamBridgeDropsStartedAndUsage(t *testing.T) {
	mock := &mockLocalAppTextTurnStream{ctx: context.Background()}
	bridge := &localAppTextTurnStreamBridge{ServerStreamingServer: mock}
	if err := bridge.Send(&runtimev1.StreamScenarioEvent{Payload: &runtimev1.StreamScenarioEvent_Started{
		Started: &runtimev1.ScenarioStreamStarted{ModelResolved: "private-model", RouteDecision: runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL},
	}}); err != nil {
		t.Fatalf("started event: %v", err)
	}
	if err := bridge.Send(&runtimev1.StreamScenarioEvent{Payload: &runtimev1.StreamScenarioEvent_Usage{
		Usage: &runtimev1.UsageStats{InputTokens: 1},
	}}); err != nil {
		t.Fatalf("usage event: %v", err)
	}
	if len(mock.events) != 0 {
		t.Fatalf("started/usage leaked into trimmed stream = %+v", mock.events)
	}
	for _, event := range []*runtimev1.StreamScenarioEvent{
		{
			Sequence: 41,
			TraceId:  "trace-local-app",
			Payload:  &runtimev1.StreamScenarioEvent_Delta{Delta: textOutputDelta(0, "hello", true)},
		},
		{
			Sequence: 42,
			TraceId:  "trace-local-app",
			Payload: &runtimev1.StreamScenarioEvent_Completed{Completed: &runtimev1.ScenarioStreamCompleted{
				FinishReason: runtimev1.FinishReason_FINISH_REASON_STOP,
			}},
		},
	} {
		if err := bridge.Send(event); err != nil {
			t.Fatalf("project event: %v", err)
		}
	}
	if len(mock.events) != 2 || mock.events[0].GetSequence() != 1 || mock.events[1].GetSequence() != 2 {
		t.Fatalf("trimmed stream sequence = %+v", mock.events)
	}
}

func TestLocalAppTextRecordGuardPrecedesModelDispatch(t *testing.T) {
	svc := newTestService(nil)
	config := appAIConfig("nimi.realm-persona-studio", localAppAIConfigIntent("text.generate"))
	if err := overwriteAIConfigStoreForTest(context.Background(), svc.aiConfigStore, "account-1", config); err != nil {
		t.Fatal(err)
	}
	_, currentRev, found, err := svc.aiConfigStore.Get(context.Background(), "account-1", config.GetOwner())
	if err != nil || !found || currentRev == "" || currentRev == aiconfig.InitialRevision {
		t.Fatalf("read initial revision: rev=%q found=%v err=%v", currentRev, found, err)
	}
	local := selectedTextExecutionForTest(t, "new-loadout", "app.gguf")
	local.LoadoutRevision = "new-revision"
	svc.SetLocalExecutionResolver(&mutableLocalExecutionResolver{projection: local})
	calls := 0
	host := &localTextHostStub{streamFn: func(_ context.Context, emit func(localexecution.TextDelta) error) (localexecution.TextResult, error) {
		calls++
		if e := emit(localexecution.TextDelta{Text: "ok"}); e != nil {
			return localexecution.TextResult{}, e
		}
		return localexecution.TextResult{Text: "ok", FinishReason: runtimev1.FinishReason_FINISH_REASON_STOP}, nil
	}}
	svc.SetLocalTextExecutionHost(host)
	for _, sel := range []*runtimev1.AppAIConfigSelection{
		{SlotId: "main", ExpectedRevision: "99"},
		{SlotId: "main", ExpectedRevision: currentRev, ExpectedLocalLoadoutRef: "old-loadout", ExpectedLocalLoadoutRevision: "old-revision"},
		{SlotId: "main", ExpectedRevision: currentRev, ExpectedLocalLoadoutRef: local.LoadoutID, ExpectedLocalLoadoutRevision: "old-revision"},
	} {
		req := validLocalAppTextTurnRequest()
		req.Selection = sel
		err := svc.StreamLocalAppTextTurn(req, &mockLocalAppTextTurnStream{ctx: localAppTextTurnContext()})
		if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_CONFIG_REVISION_CONFLICT {
			t.Fatalf("wrong admission for %v: %v", sel, err)
		}
	}
	if calls != 0 {
		t.Fatal("stale selection reached model")
	}
	req := validLocalAppTextTurnRequest()
	req.Selection = &runtimev1.AppAIConfigSelection{SlotId: "main", ExpectedRevision: currentRev, ExpectedLocalLoadoutRef: local.LoadoutID, ExpectedLocalLoadoutRevision: local.LoadoutRevision}
	stream := &mockLocalAppTextTurnStream{ctx: localAppTextTurnContext()}
	if err := svc.StreamLocalAppTextTurn(req, stream); err != nil {
		t.Fatal(err)
	}
	actual := stream.events[len(stream.events)-1].GetCompleted().GetConfiguration()
	if calls != 1 || actual.GetSlotId() != "main" || actual.GetRevision() != currentRev || actual.GetLocalLoadoutRevision() != local.LoadoutRevision {
		t.Fatalf("bad capture: %v calls=%d", actual, calls)
	}
}

func TestLocalAppTextFrameLimitDoesNotChangeWholeTurnBudget(t *testing.T) {
	for _, excess := range []int{0, 1} {
		sink := &mockLocalAppTextTurnStream{ctx: t.Context()}
		bridge := &localAppTextTurnStreamBridge{ServerStreamingServer: sink}
		carrier := &runtimev1.ReasoningContinuityCarrier{Kind: "native", Version: 1, Payload: make([]byte, 128<<10)}
		if err := bridge.Send(&runtimev1.StreamScenarioEvent{Payload: &runtimev1.StreamScenarioEvent_Delta{
			Delta: orderedTextOutputDelta(textbehavior.OrderedDelta{Kind: textbehavior.OrderedItemReasoningContinuity, ReasoningContinuity: carrier, ItemCompleted: true}),
		}}); err != nil {
			t.Fatal(err)
		}
		text := strings.Repeat("a", (256<<10)-proto.Size(carrier)+excess)
		err := bridge.Send(&runtimev1.StreamScenarioEvent{Payload: &runtimev1.StreamScenarioEvent_Delta{Delta: textOutputDelta(1, text, true)}})
		if excess == 0 {
			if err != nil || len(sink.events) != 3 || sink.events[1].GetDelta().GetText()+sink.events[2].GetDelta().GetText() != text {
				t.Fatalf("lost valid text at the exact limit: %v frames=%d", err, len(sink.events))
			}
		} else if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_OUTPUT_INVALID || len(sink.events) != 1 {
			t.Fatalf("invalid whole delta published a partial prefix: %v frames=%d", err, len(sink.events))
		}
	}
}

func TestGeminiNativeAppSummaryAndLargeSignedText(t *testing.T) {
	// Both cuts land inside four-byte code points. The thought also has a
	// replay carrier, so the entire visible turn still fits in 256 KiB.
	answer := strings.Repeat("a", 65535) + "🌧" + strings.Repeat("b", 100*1024-65539)
	summary := strings.Repeat("s", 65534) + "🌧" + strings.Repeat("t", 4096)
	for _, visible := range []bool{false, true} {
		t.Run(fmt.Sprintf("summary=%t", visible), func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var request struct {
					GenerationConfig struct {
						ThinkingConfig struct{ IncludeThoughts bool }
					}
				}
				if err := json.NewDecoder(r.Body).Decode(&request); err != nil || request.GenerationConfig.ThinkingConfig.IncludeThoughts != visible {
					t.Errorf("incorrect summary request: %+v %v", request, err)
				}
				body := fmt.Sprintf(`{"candidates":[{"content":{"parts":[{"thought":true,"text":%q,"thoughtSignature":"thought-sig"},{"text":%q,"thoughtSignature":"answer-sig"}]},"finishReason":"STOP"}]}`, summary, answer)
				if strings.HasSuffix(r.URL.Path, ":streamGenerateContent") {
					w.Header().Set("Content-Type", "text/event-stream")
					_, _ = fmt.Fprintf(w, "data: %s\n\n", body)
					return
				}
				w.Header().Set("Content-Type", "application/json")
				_, _ = fmt.Fprint(w, body)
			}))
			defer server.Close()
			f := newManagedCloudScenarioTestFixture(t, "gemini", "gemini-4-neon", server.URL+"/v1beta/openai", Config{AllowLoopbackEndpoint: true})
			target := cloudModelTargetForDescriptor(f.descriptor, "text.generate")
			target.WireDialect = nimillm.DialectGeminiGenerateContent
			cfg := appAIConfig("app.signed", &runtimev1.AIConfigCapabilityIntent{
				CapabilityContract: "text.generate",
				Route:              &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{ConnectorRef: f.connectorID, Target: target}},
			})
			if err := overwriteAIConfigStoreForTest(t.Context(), f.service.aiConfigStore, "user-001", cfg); err != nil {
				t.Fatal(err)
			}
			caller := accountservice.LocalAppCallerDecision{
				AccountID: "user-001", AppID: "app.signed", RegisteredAppSubject: "signed",
				AuthorityClass: localappop.AuthorityClassAppAccess, Operation: accountservice.LocalAppOperationScenarioExecute,
				OperationCapability: localappop.AppOperationIDScenarioExecute,
			}
			spec := &runtimev1.LocalAppTextTurnSpec{
				Messages: []*runtimev1.LocalAppTextCandidateMessage{{Role: "user", Text: "hello"}},
				Reasoning: &runtimev1.ReasoningConfig{
					Activation:   runtimev1.ReasoningActivation_REASONING_ACTIVATION_ADAPTIVE,
					Intensity:    &runtimev1.ReasoningConfig_Effort{Effort: runtimev1.ReasoningEffort_REASONING_EFFORT_LOW},
					Presentation: runtimev1.ReasoningPresentation_REASONING_PRESENTATION_HIDDEN,
				},
			}
			wantSummary, offset := "", 0
			if visible {
				spec.Reasoning.Presentation = runtimev1.ReasoningPresentation_REASONING_PRESENTATION_SUMMARY
				wantSummary, offset = summary, 1
			}
			res, err := f.service.ExecuteLocalAppScenario(accountservice.ContextWithAuthorizedLocalAppDecision(t.Context(), caller),
				&runtimev1.ExecuteLocalAppScenarioRequest{Spec: &runtimev1.ExecuteLocalAppScenarioRequest_TextGenerate{TextGenerate: spec}})
			if err != nil {
				t.Fatal(err)
			}
			items := res.GetTextGenerate().GetItems()
			if len(items) != 3+offset || items[0].GetReasoningSummary().GetText() != wantSummary ||
				items[offset+1].GetText().GetText() != answer || items[offset].GetReasoningContinuity() == nil || items[offset+2].GetReasoningContinuity() == nil {
				t.Fatalf("incorrect synchronous summary or signed part order: %d items", len(items))
			}
			caller.Operation, caller.OperationCapability = accountservice.LocalAppOperationTextTurnStream, localappop.AppOperationIDTextTurnStream
			sink := &mockLocalAppTextTurnStream{ctx: accountservice.ContextWithAuthorizedLocalAppDecision(t.Context(), caller)}
			if err := f.service.StreamLocalAppTextTurn(&runtimev1.StreamLocalAppTextTurnRequest{Spec: spec}, sink); err != nil {
				t.Fatal(err)
			}
			var text, summaries strings.Builder
			var carriers, seals int
			for i, event := range sink.events {
				if event.Sequence != uint64(i+1) {
					t.Fatalf("sequence at %d: %d", i, event.Sequence)
				}
				part := event.GetDelta().GetText() + event.GetReasoningSummary().GetText()
				if !utf8.ValidString(part) || len(part) > 64*1024 {
					t.Fatalf("invalid frame of %d bytes", len(part))
				}
				switch {
				case event.GetReasoningSummary() != nil:
					if !visible || seals != 0 || event.GetReasoningSummary().ItemIndex != 0 {
						t.Fatal("unexpected summary frame")
					}
					summaries.WriteString(part)
					if event.GetReasoningSummary().ItemCompleted {
						seals++
					}
				case event.GetDelta() != nil:
					if int(event.GetDelta().ItemIndex) != offset+1 {
						t.Fatal("text item index changed")
					}
					text.WriteString(part)
				case event.GetReasoningContinuity() != nil:
					idx := offset + 2*carriers
					c := event.GetReasoningContinuity()
					if idx >= len(items) || int(c.ItemIndex) != idx || !proto.Equal(c.Carrier, items[idx].GetReasoningContinuity()) {
						t.Fatal("signature duplicated or changed")
					}
					carriers++
				case event.GetCompleted() == nil || i != len(sink.events)-1:
					t.Fatalf("unexpected event %d: %v", i, event.GetFailed())
				}
			}
			if text.String() != answer || summaries.String() != wantSummary || seals != offset || carriers != 2 ||
				len(sink.events) == 0 || sink.events[len(sink.events)-1].GetCompleted() == nil {
				t.Fatalf("stream mismatch: text=%d summary=%d seals=%d signatures=%d", text.Len(), summaries.Len(), seals, carriers)
			}
		})
	}
}

func TestGeminiSignedTextClosesBeforeLocalAppContinuity(t *testing.T) {
	ctx := context.Background()
	sink := &mockLocalAppTextTurnStream{ctx: ctx}
	bridge := &localAppTextTurnStreamBridge{ServerStreamingServer: sink}
	var deltas []textbehavior.OrderedDelta
	acc := newCloudStreamAccumulator(ctx, &runtimev1.TextGenerateScenarioSpec{}, "gemini",
		nimillm.DialectGeminiGenerateContent, "gemini-4-neon", func(d textbehavior.OrderedDelta) error {
			deltas = append(deltas, d)
			return bridge.Send(&runtimev1.StreamScenarioEvent{Payload: &runtimev1.StreamScenarioEvent_Delta{
				Delta: orderedTextOutputDelta(d),
			}})
		})
	if err := acc.Emit(nimillm.TextStreamDelta{TextDelta: "完成", ThoughtSignature: "signed-final-part"}); err != nil {
		t.Fatal(err)
	}
	result, err := acc.finalize()
	if err != nil {
		t.Fatal(err)
	}
	if err := bridge.Send(&runtimev1.StreamScenarioEvent{Payload: &runtimev1.StreamScenarioEvent_Completed{
		Completed: &runtimev1.ScenarioStreamCompleted{FinishReason: result.FinishReason},
	}}); err != nil {
		t.Fatal(err)
	}
	// The bridge consumes the empty text completion before projecting a dense public sequence.
	if len(deltas) != 3 || deltas[0].ItemIndex != 0 || deltas[0].Text != "完成" || deltas[0].ItemCompleted ||
		deltas[1].ItemIndex != 0 || deltas[1].Kind != textbehavior.OrderedItemText || !deltas[1].ItemCompleted ||
		deltas[2].ItemIndex != 1 || deltas[2].Kind != textbehavior.OrderedItemReasoningContinuity || !deltas[2].ItemCompleted {
		t.Fatalf("out-of-order deltas: %+v", deltas)
	}
	if len(sink.events) != 3 || sink.events[0].GetDelta().GetText() != "完成" ||
		!strings.Contains(string(sink.events[1].GetReasoningContinuity().GetCarrier().GetPayload()), "signed-final-part") ||
		sink.events[2].GetCompleted().GetFinishReason() != runtimev1.FinishReason_FINISH_REASON_STOP {
		t.Fatalf("local app stream: %v", sink.events)
	}
}

func TestGeminiAdjacentSignedPartsSurviveStreamAndReplay(t *testing.T) {
	ctx := context.Background()
	sink := &mockLocalAppTextTurnStream{ctx: ctx}
	bridge := &localAppTextTurnStreamBridge{
		ServerStreamingServer: sink,
		tools:                 map[string]*runtimev1.ToolSpec{"lookup": localAppLookupTool(t)},
	}
	acc := newCloudStreamAccumulator(ctx, &runtimev1.TextGenerateScenarioSpec{}, "gemini",
		nimillm.DialectGeminiGenerateContent, "gemini-4-neon", func(d textbehavior.OrderedDelta) error {
			return bridge.Send(&runtimev1.StreamScenarioEvent{Payload: &runtimev1.StreamScenarioEvent_Delta{
				Delta: orderedTextOutputDelta(d),
			}})
		})
	for _, d := range []nimillm.TextStreamDelta{
		{TextDelta: "看"},
		{TextDelta: "图", ThoughtSignature: "attached"},
		{ThoughtSignature: "trailing"},
		{ReasoningDelta: "first "},
		{ReasoningDelta: "part", ReasoningSignatureDelta: "one", ThoughtSignature: "one"},
		{ReasoningDelta: "second", ReasoningSignatureDelta: "two", ThoughtSignature: "two"},
		{ToolCallID: "call-1", ToolCallName: "lookup", ToolCallArgumentsDelta: `{"query":"Nimi"}`, ThoughtSignature: "tool", ToolCallCompleted: true},
	} {
		if err := acc.Emit(d); err != nil {
			t.Fatal(err)
		}
	}
	result, err := acc.finalize()
	if err != nil {
		t.Fatal(err)
	}
	if err := bridge.Send(&runtimev1.StreamScenarioEvent{Payload: &runtimev1.StreamScenarioEvent_Completed{
		Completed: &runtimev1.ScenarioStreamCompleted{FinishReason: result.FinishReason},
	}}); err != nil {
		t.Fatal(err)
	}
	if len(sink.events) != 9 || sink.events[0].GetDelta().GetItemIndex() != 0 || sink.events[1].GetDelta().GetItemIndex() != 0 ||
		sink.events[7].GetToolCall().GetItemIndex() != 6 || sink.events[8].GetCompleted().GetFinishReason() != runtimev1.FinishReason_FINISH_REASON_TOOL_CALL {
		t.Fatalf("unexpected closure or item count: %d events", len(sink.events))
	}
	turn := &runtimev1.ChatMessage{Role: "assistant"}
	for i, item := range canonicalTextGenerateOutputFromOrdered(result.Items).GetItems() {
		if sig := item.GetReasoningContinuity(); sig != nil {
			event := sink.events[i+1].GetReasoningContinuity()
			if event.GetItemIndex() != uint32(i) || !proto.Equal(event.GetCarrier(), sig) {
				t.Fatalf("carrier %d differs between stream and replay", i)
			}
		}
		turn.TurnItems = append(turn.TurnItems, &runtimev1.TextTurnItem{Item: &runtimev1.TextTurnItem_Output{Output: item}})
	}
	request, _ := buildCloudTextRequestWithMedia(&runtimev1.TextGenerateScenarioSpec{Input: []*runtimev1.ChatMessage{turn}}, nil, nil)
	parts := request.Messages[0].Parts
	if len(parts) != 6 || parts[0].Text != "看图" || parts[5].ToolCall == nil ||
		parts[5].ToolCall.ID != "call-1" || parts[5].ToolCall.ThoughtSignature != "tool" {
		t.Fatal("lost text or tool binding")
	}
	for i, want := range []struct{ text, signature string }{{"", "attached"}, {"", "trailing"}, {"first part", "one"}, {"second", "two"}} {
		if block := parts[i+1].Reasoning; block == nil || block.Text != want.text || block.Signature != want.signature {
			t.Fatalf("wrong replay block %d", i)
		}
	}
}

func TestLocalAppTrailingSignatureAndToolRequireTerminalSuccess(t *testing.T) {
	for _, broken := range []bool{false, true} {
		ctx := context.Background()
		sink := &mockLocalAppTextTurnStream{ctx: ctx}
		bridge := &localAppTextTurnStreamBridge{ServerStreamingServer: sink, tools: map[string]*runtimev1.ToolSpec{"lookup": localAppLookupTool(t)}}
		acc := newCloudStreamAccumulator(ctx, &runtimev1.TextGenerateScenarioSpec{}, "gemini",
			nimillm.DialectGeminiGenerateContent, "gemini-4-neon", func(d textbehavior.OrderedDelta) error {
				return bridge.Send(&runtimev1.StreamScenarioEvent{Payload: &runtimev1.StreamScenarioEvent_Delta{
					Delta: orderedTextOutputDelta(d),
				}})
			})
		for _, delta := range []nimillm.TextStreamDelta{
			{TextDelta: "Searching"},
			{ThoughtSignature: "signed-after-text"},
			{ToolCallID: "call-1", ToolCallName: "lookup", ToolCallArgumentsDelta: `{"query":"Nimi"}`, ToolCallCompleted: true},
		} {
			if err := acc.Emit(delta); err != nil {
				t.Fatal(err)
			}
		}
		if len(sink.events) != 3 || sink.events[0].GetDelta().GetText() != "Searching" ||
			!strings.Contains(string(sink.events[1].GetReasoningContinuity().GetCarrier().GetPayload()), "signed-after-text") ||
			sink.events[2].GetToolCall().GetToolCall().GetId() != "call-1" {
			t.Fatalf("partial stream = %v", sink.events)
		}
		if broken {
			err := bridge.Send(&runtimev1.StreamScenarioEvent{Payload: &runtimev1.StreamScenarioEvent_Failed{
				Failed: &runtimev1.ScenarioStreamFailed{ReasonCode: runtimev1.ReasonCode_AI_STREAM_BROKEN},
			}})
			if err != nil || sink.events[3].GetFailed().GetReasonCode() != runtimev1.ReasonCode_AI_STREAM_BROKEN {
				t.Fatalf("failed turn = %v, %v", sink.events, err)
			}
		}
		result, err := acc.finalize()
		if err != nil {
			t.Fatal(err)
		}
		err = bridge.Send(&runtimev1.StreamScenarioEvent{Payload: &runtimev1.StreamScenarioEvent_Completed{
			Completed: &runtimev1.ScenarioStreamCompleted{FinishReason: result.FinishReason},
		}})
		if broken {
			assertLocalAppTextCandidateError(t, err, codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
		} else if err != nil || sink.events[3].GetCompleted().GetFinishReason() != runtimev1.FinishReason_FINISH_REASON_TOOL_CALL {
			t.Fatalf("tool completion = %v, %v", sink.events, err)
		}
		if len(sink.events) != 4 || sink.events[3].GetSequence() != 4 {
			t.Fatalf("expected one terminal event, got %v", sink.events)
		}
	}
}
