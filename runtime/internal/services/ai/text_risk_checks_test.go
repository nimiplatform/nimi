package ai

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"errors"
	"log/slog"
	"slices"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/remoteexecution"
	"github.com/nimiplatform/nimi/runtime/internal/riskcontrol"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"github.com/nimiplatform/nimi/runtime/internal/textbehavior"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/structpb"
)

func syntheticRiskToken() string { return "ghp_" + strings.Repeat("aB3", 12) }
func syntheticRiskPEM(t *testing.T) string {
	t.Helper()
	_, key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	der, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	return string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}))
}

type riskRemoteHost struct {
	fn func(context.Context, func(textbehavior.OrderedDelta) error) (cloudTextResult, error)
}

func (h riskRemoteHost) ExecuteText(ctx context.Context, _ connector.ConnectorRecord, _ remoteexecution.CloudDialectTarget, _ *nimillm.TextRequest, _ mediacustody.ResolvedMedia, _ remoteexecution.TextDispatchAudit) (*nimillm.TextResponse, error) {
	res, err := h.fn(ctx, nil)
	if err != nil {
		return nil, err
	}
	var textBuf strings.Builder
	var toolCalls []nimillm.TextToolCall
	for _, item := range res.Items {
		switch item.Kind {
		case textbehavior.OrderedItemText:
			textBuf.WriteString(item.Text)
		case textbehavior.OrderedItemToolCall:
			if item.ToolCall != nil {
				toolCalls = append(toolCalls, nimillm.TextToolCall{
					ID:            item.ToolCall.GetId(),
					Name:          item.ToolCall.GetName(),
					ArgumentsJSON: item.ToolCall.GetArgumentsJson(),
				})
			}
		}
	}
	return &nimillm.TextResponse{
		Text:         textBuf.String(),
		ToolCalls:    toolCalls,
		FinishReason: res.FinishReason,
		Usage:        res.Usage,
	}, nil
}

func (h riskRemoteHost) StreamText(ctx context.Context, _ connector.ConnectorRecord, _ remoteexecution.CloudDialectTarget, _ *nimillm.TextRequest, _ mediacustody.ResolvedMedia, emit nimillm.TextStreamEmitter, _ remoteexecution.TextDispatchAudit) error {
	res, err := h.fn(ctx, func(d textbehavior.OrderedDelta) error {
		switch d.Kind {
		case textbehavior.OrderedItemText:
			if d.Text != "" || d.ItemCompleted {
				return emit.Emit(nimillm.TextStreamDelta{TextDelta: d.Text, TextCompleted: d.ItemCompleted})
			}
			return nil
		case textbehavior.OrderedItemToolCall:
			if d.ToolCall != nil {
				return emit.Emit(nimillm.TextStreamDelta{
					ToolCallIndex:          int(d.ItemIndex),
					ToolCallID:             d.ToolCall.GetId(),
					ToolCallName:           d.ToolCall.GetName(),
					ToolCallArgumentsDelta: d.ToolCall.GetArgumentsJson(),
					ToolCallCompleted:      d.ItemCompleted,
				})
			}
			return nil
		default:
			return nil
		}
	})
	if err != nil {
		return err
	}
	return emit.Emit(nimillm.TextStreamDelta{FinishReason: res.FinishReason, Usage: res.Usage})
}

func riskService(t *testing.T, cloud bool) (*Service, context.Context, *runtimev1.ExecuteScenarioRequest) {
	t.Helper()
	req := localTextExecuteRequestForTest()
	if !cloud {
		s := newTestService(nil)
		s.SetLocalExecutionResolver(&mutableLocalExecutionResolver{projection: selectedTextExecutionForTest(t, "risk-test", "risk.gguf")})
		return s, localTextIntentContext(context.Background(), nil), req
	}
	f := newManagedCloudScenarioTestFixture(t, "openai", "gpt-4o-mini", "https://api.openai.com/v1", Config{})
	req.Head = &runtimev1.ScenarioRequestHead{AppId: "app.risk", SubjectUserId: "user-001"}
	return f.service, withCloudScenarioTestIntent(scenarioJobUserContext("app.risk", "user-001"), "text.generate", f.targetRef), req
}

func riskStreamRequest(req *runtimev1.ExecuteScenarioRequest) *runtimev1.StreamScenarioRequest {
	return &runtimev1.StreamScenarioRequest{Head: req.Head, Spec: req.Spec, ScenarioType: req.ScenarioType, ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_STREAM}
}

func assertContentRefusal(t *testing.T, err error) {
	t.Helper()
	reason, ok := grpcerr.ExtractReasonCode(err)
	if !ok || reason != runtimev1.ReasonCode_AI_CONTENT_FILTER_BLOCKED || status.Code(err) != codes.FailedPrecondition {
		t.Fatalf("content refusal = %v", err)
	}
}

func assertRiskJob(t *testing.T, s *Service) {
	t.Helper()
	s.scenarioJobs.mu.RLock()
	defer s.scenarioJobs.mu.RUnlock()
	if len(s.scenarioJobs.jobs) != 0 {
		t.Fatalf("immediate risk refusal persisted jobs = %d, want 0", len(s.scenarioJobs.jobs))
	}
}

func TestTextRiskInputBeforeJobDispatchAndMaterialization(t *testing.T) {
	for _, cloud := range []bool{false, true} {
		for _, streaming := range []bool{false, true} {
			t.Run(map[bool]string{false: "local", true: "cloud"}[cloud]+map[bool]string{false: "Sync", true: "Stream"}[streaming], func(t *testing.T) {
				s, ctx, req := riskService(t, cloud)
				called := false
				s.SetLocalTextExecutionHost(&localTextHostStub{
					result: localexecution.TextResult{Text: "local ok", FinishReason: runtimev1.FinishReason_FINISH_REASON_STOP},
					streamFn: func(_ context.Context, emit func(localexecution.TextDelta) error) (localexecution.TextResult, error) {
						called = true
						if emit != nil {
							_ = emit(localexecution.TextDelta{Text: "local ok"})
						}
						return localexecution.TextResult{Text: "local ok", FinishReason: runtimev1.FinishReason_FINISH_REASON_STOP}, nil
					},
				})
				s.SetRemoteTextExecutionHost(riskRemoteHost{fn: func(context.Context, func(textbehavior.OrderedDelta) error) (cloudTextResult, error) {
					called = true
					return cloudTextResult{}, errors.New("unexpected dispatch")
				}})
				spec := req.Spec.GetTextGenerate()
				spec.Input = []*runtimev1.ChatMessage{{Role: "user", Content: "analyze locally " + syntheticRiskPEM(t)}}
				var err error
				if streaming {
					out := &mockScenarioEventStream{ctx: ctx}
					err = s.StreamScenario(riskStreamRequest(req), out)
					if cloud && len(out.events) != 0 {
						t.Fatal("cloud input refusal fabricated stream")
					}
					if !cloud && (err != nil || len(out.events) == 0 || out.events[len(out.events)-1].GetCompleted() == nil) {
						t.Fatalf("pure-local offline stream should not block PEM prompt: err=%v events=%v", err, out.events)
					}
				} else {
					_, err = s.ExecuteScenario(ctx, req)
				}
				if !cloud {
					if err != nil {
						t.Fatalf("pure-local offline execution must not hard-block developer PEM prompt: %v", err)
					}
					return
				}
				assertContentRefusal(t, err)
				if called || len(s.scenarioJobs.jobs) != 0 {
					t.Fatal("input refusal created execution")
				}
				// A missing Artifact would fail differently if materialization ran first.
				spec.Input = append(spec.Input, &runtimev1.ChatMessage{Role: "user", Parts: []*runtimev1.ChatContentPart{{Type: runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_ARTIFACT_REF, Content: &runtimev1.ChatContentPart_ArtifactRef{ArtifactRef: &runtimev1.ChatContentArtifactRef{ArtifactId: "not-present", MimeType: "image/png"}}}}})
				_, err = s.captureCloudTextEffectiveInputs(ctx, req.Head, req, runtimev1.ExecutionMode_EXECUTION_MODE_SYNC)
				assertContentRefusal(t, err)
			})
		}
	}
}

func TestTextRiskBusinessValuesAndSafeDiagnostics(t *testing.T) {
	s := newTestService(nil)
	var logs bytes.Buffer
	s.logger = slog.New(slog.NewTextHandler(&logs, nil))
	token := syntheticRiskToken()
	value := structpb.NewStringValue(token)
	for _, spec := range []*runtimev1.TextGenerateScenarioSpec{
		{SystemPrompt: token},
		{Input: []*runtimev1.ChatMessage{{Role: "assistant", Content: token}}},
		{Input: []*runtimev1.ChatMessage{{Role: "tool", TurnItems: []*runtimev1.TextTurnItem{{Item: &runtimev1.TextTurnItem_ToolResult{ToolResult: &runtimev1.ToolResult{Result: value}}}}}}},
		{Tools: []*runtimev1.ToolSpec{{Description: token}}},
		{Tools: []*runtimev1.ToolSpec{{InputSchema: &structpb.Struct{Fields: map[string]*structpb.Value{"description": value}}}}},
		{ResponseFormat: &runtimev1.ResponseFormat{JsonSchema: &structpb.Struct{Fields: map[string]*structpb.Value{"description": value}}}},
	} {
		before := proto.Clone(spec)
		err := s.checkTextInputRisk(spec)
		assertContentRefusal(t, err)
		if !proto.Equal(before, spec) || strings.Contains(err.Error(), token) {
			t.Fatal("modified input or leaked match")
		}
	}
	if strings.Contains(logs.String(), token) || !strings.Contains(logs.String(), "github-classic-pat") {
		t.Fatal("unsafe or missing rule diagnostic")
	}
	// Escaped JSON is inspected after decoding, not as its raw wire spelling.
	call := &runtimev1.ToolCall{Name: "lookup", ArgumentsJson: `{"value":"\u0067hp_` + token[4:] + `"}`}
	assertContentRefusal(t, s.checkToolCallRisk(call, "output"))
	if err := s.checkToolCallRisk(&runtimev1.ToolCall{ArgumentsJson: `{"incomplete":`}, "output"); err == nil {
		t.Fatal("invalid JSON silently accepted")
	}
	allowed := &runtimev1.TextGenerateScenarioSpec{Input: []*runtimev1.ChatMessage{{Role: "system", Content: "token: string"}, {Role: "user", Content: "password: <redacted>"}}, Tools: []*runtimev1.ToolSpec{{InputSchema: &structpb.Struct{Fields: map[string]*structpb.Value{token: structpb.NewStringValue("string")}}}}}
	before := proto.Clone(allowed)
	if err := s.checkTextInputRisk(allowed); err != nil || !proto.Equal(before, allowed) {
		t.Fatalf("normal input changed: %v", err)
	}
}

func TestTextRiskOutputOwners(t *testing.T) {
	for _, cloud := range []bool{false, true} {
		for _, mode := range []string{"sync", "incremental", "empty-completion", "final-pem", "final-token", "tool", "normal"} {
			t.Run(map[bool]string{false: "local", true: "cloud"}[cloud]+"/"+mode, func(t *testing.T) {
				s, ctx, req := riskService(t, cloud)
				out := &mockScenarioEventStream{ctx: ctx}
				token := syntheticRiskToken()
				text := token
				var backendCanceled bool
				fn := func(backend context.Context, emit func(textbehavior.OrderedDelta) error) (cloudTextResult, error) {
					if mode == "final-pem" {
						text = syntheticRiskPEM(t)
					}
					if mode == "normal" {
						text = strings.Repeat("normal 中文 ", 8) + token + "long_identifier"
					}
					result := cloudTextResult{Items: []textbehavior.OrderedItem{{Kind: textbehavior.OrderedItemText, Text: text}}, FinishReason: runtimev1.FinishReason_FINISH_REASON_STOP, Usage: &runtimev1.UsageStats{InputTokens: 4, OutputTokens: 7}}
					if emit == nil {
						return result, nil
					}
					var deltas []textbehavior.OrderedDelta
					switch mode {
					case "tool":
						args, _ := json.Marshal(map[string]string{"value": token})
						deltas = []textbehavior.OrderedDelta{{Kind: textbehavior.OrderedItemToolCall, ToolCall: &runtimev1.ToolCall{Id: "c1", Name: "lookup", ArgumentsJson: string(args)}, ItemCompleted: true}}
					case "final-pem":
						deltas = []textbehavior.OrderedDelta{{Kind: textbehavior.OrderedItemText, Text: text[:len(text)-16]}, {Kind: textbehavior.OrderedItemText, Text: text[len(text)-16:]}}
					case "normal":
						deltas = []textbehavior.OrderedDelta{{Kind: textbehavior.OrderedItemText, Text: text[:len(text)-15]}, {Kind: textbehavior.OrderedItemText, Text: text[len(text)-15:], ItemCompleted: true}}
					default:
						deltas = []textbehavior.OrderedDelta{{Kind: textbehavior.OrderedItemText, Text: token[:32]}, {Kind: textbehavior.OrderedItemText, Text: token[32:]}}
						if mode == "incremental" {
							deltas = append(deltas, textbehavior.OrderedDelta{Kind: textbehavior.OrderedItemText, Text: " "})
						}
						if mode == "empty-completion" {
							deltas = append(deltas, textbehavior.OrderedDelta{Kind: textbehavior.OrderedItemText, ItemCompleted: true})
						}
					}
					for i, d := range deltas {
						if err := emit(d); err != nil {
							backendCanceled = backend.Err() != nil
							// Exercise a Host that rewrites callback errors after cancellation.
							return cloudTextResult{}, context.Canceled
						}
						if i == 0 && mode != "tool" && len(out.events) < 2 {
							t.Fatal("normal first delta waited for backend completion")
						}
					}
					if backend.Err() != nil {
						t.Fatal("backend canceled before successful return")
					}
					return result, nil
				}
				s.SetRemoteTextExecutionHost(riskRemoteHost{fn: fn})
				s.SetLocalTextExecutionHost(&localTextHostStub{
					result: localexecution.TextResult{Text: token, FinishReason: runtimev1.FinishReason_FINISH_REASON_STOP, TokenUsage: &runtimev1.UsageStats{InputTokens: 4, OutputTokens: 7}},
					streamFn: func(c context.Context, emit func(localexecution.TextDelta) error) (localexecution.TextResult, error) {
						r, e := fn(c, func(d textbehavior.OrderedDelta) error {
							if mode == "tool" || mode == "empty-completion" || mode == "normal" {
								return emit(localexecution.TextDelta{Ordered: &d})
							}
							return emit(localexecution.TextDelta{Text: d.Text})
						})
						if e != nil {
							return localexecution.TextResult{}, &localexecution.ExecutionError{Kind: localexecution.FailureInference, Err: e}
						}
						return localexecution.TextResult{Text: text, Items: r.Items, FinishReason: r.FinishReason, TokenUsage: r.Usage}, nil
					},
				})
				if mode == "sync" {
					resp, err := s.ExecuteScenario(ctx, req)
					if !cloud {
						if err != nil || resp.GetOutput().GetTextGenerate().GetText() != token {
							t.Fatalf("pure-local offline sync should not block PAT output: resp=%v err=%v", resp, err)
						}
						return
					}
					assertContentRefusal(t, err)
					assertRiskJob(t, s)
					return
				}
				if err := s.StreamScenario(riskStreamRequest(req), out); err != nil {
					t.Fatal(err)
				}
				last := out.events[len(out.events)-1]
				if mode == "normal" || !cloud {
					if last.GetCompleted() == nil {
						t.Fatalf("%s stream failed: %v", map[bool]string{false: "local", true: "normal"}[cloud], last)
					}
					if mode == "normal" {
						var delivered strings.Builder
						for _, event := range out.events {
							delivered.WriteString(event.GetDelta().GetTextOutputItem().GetText().GetText())
						}
						if delivered.String() != text {
							t.Fatal("normal chunks lost or duplicated")
						}
					}
					return
				}
				if last.GetFailed().GetReasonCode() != runtimev1.ReasonCode_AI_CONTENT_FILTER_BLOCKED {
					t.Fatalf("terminal = %v", last)
				}
				for _, event := range out.events {
					if event.GetCompleted() != nil || event.GetDelta().GetTextOutputItem().GetToolCall() != nil {
						t.Fatal("risk produced successful output or tool")
					}
				}
				assertRiskJob(t, s)
				known := mode == "final-pem" || mode == "final-token"
				var observedStreamUsage *runtimev1.UsageStats
				for _, event := range out.events {
					if event.GetUsage() != nil {
						observedStreamUsage = event.GetUsage()
					}
				}
				if known && observedStreamUsage.GetOutputTokens() != 7 || !known && observedStreamUsage != nil {
					t.Fatalf("failure usage = %v known=%v", observedStreamUsage, known)
				}
				if (mode == "incremental" || mode == "empty-completion" || mode == "tool") && !backendCanceled {
					t.Fatal("incremental rejection did not stop backend")
				}
				if mode == "final-pem" || mode == "final-token" {
					var delivered strings.Builder
					for _, event := range out.events {
						delivered.WriteString(event.GetDelta().GetTextOutputItem().GetText().GetText())
					}
					if delivered.String() == text || backendCanceled {
						t.Fatal("final rejection flushed withheld tail or canceled finished backend")
					}
				}
			})
		}
	}
}

func BenchmarkRiskJSON(b *testing.B) {
	s := newTestService(nil)
	v, _ := structpb.NewValue(map[string]any{"description": strings.Repeat("normal JSON value ", 4096), "array": []any{"password: <redacted>", 42}})
	b.SetBytes(int64(proto.Size(v)))
	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		if err := s.checkJSONValueRisk(v, "input", "tool_result"); err != nil {
			b.Fatal(err)
		}
	}
}

func BenchmarkRiskToolArguments(b *testing.B) {
	s := newTestService(nil)
	arguments, err := json.Marshal(map[string]any{"value": strings.Repeat("ordinary JSON tool data 中文 ", 2048)})
	if err != nil {
		b.Fatal(err)
	}
	call := &runtimev1.ToolCall{Name: "lookup", ArgumentsJson: string(arguments)}
	b.SetBytes(int64(len(arguments)))
	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		if err := s.checkToolCallRisk(call, "output"); err != nil {
			b.Fatal(err)
		}
	}
}

func TestTextRiskLogicalItemsRemainIndependentAndReleaseState(t *testing.T) {
	s := newTestService(nil)
	r := textRiskStream{s: s}
	token := syntheticRiskToken()
	for _, d := range []textbehavior.OrderedDelta{
		{Kind: textbehavior.OrderedItemText, ItemIndex: 0, Text: token[:20]},
		{Kind: textbehavior.OrderedItemReasoningSummary, ItemIndex: 1, Text: token[20:], ItemCompleted: true},
		{Kind: textbehavior.OrderedItemText, ItemIndex: 0, Text: " ordinary", ItemCompleted: true},
	} {
		if err := r.delta(d); err != nil {
			t.Fatal(err)
		}
	}
	for i := uint32(2); i < 10000; i++ {
		if err := r.delta(textbehavior.OrderedDelta{Kind: textbehavior.OrderedItemText, ItemIndex: i, Text: "normal", ItemCompleted: true}); err != nil {
			t.Fatal(err)
		}
	}
	if len(r.items) != 0 {
		t.Fatal("completed items retained")
	}
	if err := s.checkTextResultRisk(token, []textbehavior.OrderedItem{{Kind: textbehavior.OrderedItemText, Text: token[:20]}, {Kind: textbehavior.OrderedItemText, Text: token[20:]}}, nil); err != nil {
		t.Fatal("convenience projection joined distinct values")
	}
}

func TestTextRiskExternalCancelAndBackendFailureDoNotBecomeContentRefusal(t *testing.T) {
	// Cloud outbound path exercises incremental risk cancellation vs external cancel / backend failure.
	for _, external := range []bool{false, true} {
		t.Run("cloud"+map[bool]string{false: "Failure", true: "Cancel"}[external], func(t *testing.T) {
			s, ctx, req := riskService(t, true)
			ctx, cancel := context.WithCancel(ctx)
			defer cancel()
			fn := func(_ context.Context, emit func(textbehavior.OrderedDelta) error) (cloudTextResult, error) {
				text := syntheticRiskToken()
				if external {
					text += " "
				}
				err := emit(textbehavior.OrderedDelta{Kind: textbehavior.OrderedItemText, Text: text})
				if external {
					if err == nil {
						t.Fatal("expected content hit before external race")
					}
					cancel()
					return cloudTextResult{}, context.Canceled
				}
				if err != nil {
					t.Fatal("open block tail incorrectly completed")
				}
				return cloudTextResult{}, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
			}
			s.SetRemoteTextExecutionHost(riskRemoteHost{fn: fn})
			out := &mockScenarioEventStream{ctx: ctx}
			err := s.StreamScenario(riskStreamRequest(req), out)
			if external && status.Code(err) != codes.Canceled {
				t.Fatalf("external cancel err = %v, want Canceled", err)
			}
			if reason, _ := grpcerr.ExtractReasonCode(err); reason == runtimev1.ReasonCode_AI_CONTENT_FILTER_BLOCKED {
				t.Fatal("external stop or failed backend became a normal content boundary")
			}
			s.scenarioJobs.mu.RLock()
			jobCount := len(s.scenarioJobs.jobs)
			s.scenarioJobs.mu.RUnlock()
			if jobCount != 0 {
				t.Fatalf("immediate stream persisted jobs = %d, want 0", jobCount)
			}
			for _, e := range out.events {
				if e.GetCompleted() != nil || e.GetFailed().GetReasonCode() == runtimev1.ReasonCode_AI_CONTENT_FILTER_BLOCKED {
					t.Fatal("false terminal")
				}
			}
		})
	}
}

func TestTextRiskFormalAppLocalAllowsAndCloudBlocks(t *testing.T) {
	// Pure-local offline formal App turns must NOT hard-block developer PEM/PAT material.
	for _, input := range []bool{false, true} {
		s := newTestService(nil)
		if err := overwriteAIConfigStoreForTest(context.Background(), s.aiConfigStore, "account-1", &runtimev1.AIConfig{Owner: derivedAppAIConfigOwner("nimi.realm-persona-studio"), Capabilities: []*runtimev1.AIConfigCapabilityIntent{{CapabilityContract: "text.generate", Route: &runtimev1.AIConfigCapabilityIntent_Local{Local: &runtimev1.AIConfigLocalIntent{}}}}}); err != nil {
			t.Fatal(err)
		}
		s.SetLocalExecutionResolver(&mutableLocalExecutionResolver{projection: selectedTextExecutionForTest(t, "risk-app", "risk-app.gguf")})
		s.SetLocalTextExecutionHost(&localTextHostStub{streamDeltas: []localexecution.TextDelta{{Text: syntheticRiskToken() + " "}}})
		req := validLocalAppTextTurnRequest()
		if input {
			req.Spec.Messages[0].Text = syntheticRiskToken()
		}
		out := &mockLocalAppTextTurnStream{ctx: localAppTextTurnContext()}
		if err := s.StreamLocalAppTextTurn(req, out); err != nil {
			t.Fatalf("pure-local formal App turn unexpectedly errored (input=%v): %v", input, err)
		}
		if len(out.events) == 0 || out.events[len(out.events)-1].GetCompleted() == nil {
			t.Fatalf("pure-local formal App turn did not complete (input=%v): %v", input, out.events)
		}
	}

	// Cloud formal App turns MUST still block outbound secret/PAT material on
	// both input capture and streamed output delivery.
	for _, input := range []bool{false, true} {
		f := newManagedCloudScenarioTestFixture(t, "openai", "gpt-4o-mini", "https://api.openai.com/v1", Config{})
		// Rebind the fixture Connector to the formal App caller account ("account-1")
		// and configure the App's text.generate Cloud intent.
		rec, found, err := f.service.connStore.Get(f.connectorID)
		if err != nil || !found {
			t.Fatalf("load cloud fixture connector: found=%v err=%v", found, err)
		}
		rec.ConnectorID = "conn-formal-app-dlp"
		rec.OwnerID = "account-1"
		if _, err := f.service.connStore.Create(rec, "test-key"); err != nil {
			t.Fatalf("create account-1 connector: %v", err)
		}
		target := cloudModelTargetForDescriptor(f.descriptor, "text.generate")
		if err := overwriteAIConfigStoreForTest(context.Background(), f.service.aiConfigStore, "account-1", &runtimev1.AIConfig{
			Owner: derivedAppAIConfigOwner("nimi.realm-persona-studio"),
			Capabilities: []*runtimev1.AIConfigCapabilityIntent{{
				CapabilityContract: "text.generate",
				Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
					ConnectorRef: rec.ConnectorID,
					Target:       target,
				}},
			}},
		}); err != nil {
			t.Fatalf("overwrite Cloud formal App AIConfig: %v", err)
		}
		called := false
		f.service.SetRemoteTextExecutionHost(riskRemoteHost{fn: func(_ context.Context, emit func(textbehavior.OrderedDelta) error) (cloudTextResult, error) {
			called = true
			if emit != nil {
				if err := emit(textbehavior.OrderedDelta{Kind: textbehavior.OrderedItemText, Text: syntheticRiskToken() + " "}); err != nil {
					return cloudTextResult{}, err
				}
			}
			return cloudTextResult{Items: []textbehavior.OrderedItem{{Kind: textbehavior.OrderedItemText, Text: syntheticRiskToken()}}, FinishReason: runtimev1.FinishReason_FINISH_REASON_STOP}, nil
		}})
		req := &runtimev1.StreamLocalAppTextTurnRequest{
			Spec: &runtimev1.LocalAppTextTurnSpec{
				Messages:  []*runtimev1.LocalAppTextCandidateMessage{{Role: "user", Text: "Create a persona."}},
				MaxTokens: testInt32(512),
			},
		}
		if input {
			req.Spec.Messages[0].Text = syntheticRiskToken()
		}
		out := &mockLocalAppTextTurnStream{ctx: localAppTextTurnContext()}
		err = f.service.StreamLocalAppTextTurn(req, out)
		if input {
			assertContentRefusal(t, err)
			if called || len(out.events) != 0 {
				t.Fatalf("Cloud formal App input refusal dispatched or emitted events: called=%v events=%v", called, out.events)
			}
		} else {
			if err != nil {
				t.Fatalf("Cloud formal App output refusal returned RPC error instead of FAILED stream event: %v", err)
			}
			if len(out.events) == 0 || out.events[len(out.events)-1].GetFailed().GetReasonCode() != runtimev1.ReasonCode_AI_CONTENT_FILTER_BLOCKED {
				t.Fatalf("Cloud formal App output refusal events = %v, want terminal FAILED/AI_CONTENT_FILTER_BLOCKED", out.events)
			}
			for _, ev := range out.events {
				if ev.GetCompleted() != nil {
					t.Fatalf("Cloud formal App output refusal emitted COMPLETED: %v", out.events)
				}
			}
		}
		assertRiskJob(t, f.service)
	}

	// Same-host external executors (e.g. local Ollama) map to ScopeLocal; LAN/Cloud map to ScopeOutbound.
	if got := externalTextRiskScope(externalexec.LocalitySameHost); got != riskcontrol.ScopeLocal {
		t.Fatalf("LocalitySameHost risk scope = %v, want ScopeLocal", got)
	}
	for _, remote := range []externalexec.Locality{externalexec.LocalityLAN, externalexec.LocalityCloud} {
		if got := externalTextRiskScope(remote); got != riskcontrol.ScopeOutbound {
			t.Fatalf("locality %q risk scope = %v, want ScopeOutbound", remote, got)
		}
	}
}

func TestTextRiskStructuredOutputJSONDecoding(t *testing.T) {
	token := syntheticRiskToken()
	pemKey := syntheticRiskPEM(t)
	escapedPEMBytes, err := json.Marshal(map[string]string{"value": pemKey})
	if err != nil {
		t.Fatal(err)
	}
	escapedPEMJSON := string(escapedPEMBytes)
	if strings.Contains(escapedPEMJSON, "\n") {
		t.Fatal("expected JSON-escaped newlines in PEM payload")
	}
	unicodeTokenJSON := `{"value":"\u0067hp_` + token[4:] + `"}`
	if strings.Contains(unicodeTokenJSON, "ghp_") {
		t.Fatal("expected unicode-escaped token prefix in payload")
	}
	normalJSONBytes, err := json.Marshal(map[string]any{
		"value": "code: fmt.Println(\"ok\"); cert: -----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n; id: AbCdEfGhIjKlMnOpQrStUvWxYz0123456789; sha256: " + strings.Repeat("a1b2c3d4", 8) + "; docs: password: <redacted>",
	})
	if err != nil {
		t.Fatal(err)
	}
	normalJSON := string(normalJSONBytes)
	jsonSchema, err := structpb.NewStruct(map[string]any{
		"type":                 "object",
		"additionalProperties": false,
		"required":             []any{"value"},
		"properties": map[string]any{
			"value": map[string]any{"type": "string"},
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	formats := []struct {
		name   string
		format *runtimev1.ResponseFormat
	}{
		{
			name:   "json_object",
			format: &runtimev1.ResponseFormat{Kind: runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_JSON_OBJECT},
		},
		{
			name: "json_schema",
			format: &runtimev1.ResponseFormat{
				Kind:       runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_JSON_SCHEMA,
				SchemaName: "risk_output",
				JsonSchema: jsonSchema,
				Strict:     true,
			},
		},
	}
	cases := []struct {
		name      string
		payload   string
		wantRule  string
		itemBreak int
	}{
		{name: "escaped-pem", payload: escapedPEMJSON, wantRule: "pem-private-key"},
		{name: "unicode-escaped-token", payload: unicodeTokenJSON, wantRule: "github-classic-pat"},
		{name: "normal-json", payload: normalJSON},
		{name: "escaped-pem-split", payload: escapedPEMJSON, itemBreak: len(escapedPEMJSON) / 2, wantRule: "pem-private-key"},
		{name: "unicode-escaped-token-split", payload: unicodeTokenJSON, itemBreak: len(unicodeTokenJSON) / 2, wantRule: "github-classic-pat"},
		{name: "raw-token-split", payload: `{"value":"` + token + `"}`, itemBreak: len(`{"value":"`) + len(token)/2, wantRule: "github-classic-pat"},
		{name: "normal-json-split", payload: normalJSON, itemBreak: len(normalJSON) / 2},
	}

	structuredService := func(t *testing.T, cloud bool) (*Service, context.Context, *runtimev1.ExecuteScenarioRequest) {
		t.Helper()
		req := localTextExecuteRequestForTest()
		if !cloud {
			s := newTestService(nil)
			selected := selectedTextExecutionForTest(t, "risk-structured", "risk-structured.gguf")
			selected.ExactBindings[0].TemplateIdentity = "sha256:" + strings.Repeat("a", 64)
			s.SetLocalExecutionResolver(&mutableLocalExecutionResolver{projection: selected})
			return s, localTextIntentContext(context.Background(), nil), req
		}
		f := newManagedCloudScenarioTestFixture(t, "openai", "gpt-6.1-terra", "https://api.openai.com/v1", Config{})
		req.Head = &runtimev1.ScenarioRequestHead{AppId: "app.risk", SubjectUserId: "user-001"}
		cloudCtx := executionintent.WithIntent(scenarioJobUserContext("app.risk", "user-001"), executionintent.Intent{
			CapabilityContract: "text.generate",
			Route:              runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD,
			ConnectorRef:       f.connectorID,
			CloudModelTarget:   cloudModelTargetForDescriptor(f.descriptor, "text.generate"),
		})
		return f.service, cloudCtx, req
	}

	for _, cloud := range []bool{false, true} {
		for _, fmtCase := range formats {
			for _, streaming := range []bool{false, true} {
				for _, tc := range cases {
					name := map[bool]string{false: "local", true: "cloud"}[cloud] + "/" + fmtCase.name + "/" + map[bool]string{false: "sync", true: "stream"}[streaming] + "/" + tc.name
					t.Run(name, func(t *testing.T) {
						s, ctx, req := structuredService(t, cloud)
						req.Spec.GetTextGenerate().ResponseFormat = proto.Clone(fmtCase.format).(*runtimev1.ResponseFormat)
						payload := tc.payload
						items := []textbehavior.OrderedItem{{Kind: textbehavior.OrderedItemText, Text: payload}}
						if tc.itemBreak > 0 {
							items[0].Text = payload[:tc.itemBreak]
							items = append(items, textbehavior.OrderedItem{Kind: textbehavior.OrderedItemText, Text: payload[tc.itemBreak:]})
							if err := s.checkTextResultRisk(payload, items, nil); err != nil {
								t.Fatalf("plain text joined independent items: %v", err)
							}
						}
						fn := func(_ context.Context, emit func(textbehavior.OrderedDelta) error) (cloudTextResult, error) {
							result := cloudTextResult{
								Items:        items,
								FinishReason: runtimev1.FinishReason_FINISH_REASON_STOP,
								Usage:        &runtimev1.UsageStats{InputTokens: 5, OutputTokens: 9},
							}
							if emit != nil {
								for i, item := range items {
									split := len(item.Text) / 2
									for _, delta := range []textbehavior.OrderedDelta{
										{Kind: item.Kind, ItemIndex: uint32(i), Text: item.Text[:split]},
										{Kind: item.Kind, ItemIndex: uint32(i), Text: item.Text[split:], ItemCompleted: true},
									} {
										if err := emit(delta); err != nil {
											return cloudTextResult{}, err
										}
									}
								}
							}
							return result, nil
						}
						s.SetRemoteTextExecutionHost(riskRemoteHost{fn: fn})
						s.SetLocalTextExecutionHost(&localTextHostStub{
							result: localexecution.TextResult{
								Text:         payload,
								Items:        items,
								FinishReason: runtimev1.FinishReason_FINISH_REASON_STOP,
								TokenUsage:   &runtimev1.UsageStats{InputTokens: 5, OutputTokens: 9},
							},
							streamFn: func(c context.Context, emit func(localexecution.TextDelta) error) (localexecution.TextResult, error) {
								r, e := fn(c, func(d textbehavior.OrderedDelta) error {
									return emit(localexecution.TextDelta{Ordered: &d})
								})
								if e != nil {
									return localexecution.TextResult{}, &localexecution.ExecutionError{Kind: localexecution.FailureInference, Err: e}
								}
								return localexecution.TextResult{Text: payload, Items: r.Items, FinishReason: r.FinishReason, TokenUsage: r.Usage}, nil
							},
						})

						if !streaming {
							resp, err := s.ExecuteScenario(ctx, req)
							if tc.wantRule == "" || !cloud {
								if err != nil {
									t.Fatalf("structured JSON unexpectedly refused (cloud=%v): %v", cloud, err)
								}
								if resp.GetOutput().GetTextGenerate().GetText() != payload {
									t.Fatalf("unexpected sync structured output: %q", resp.GetOutput().GetTextGenerate().GetText())
								}
								return
							}
							assertContentRefusal(t, err)
							meta, ok := grpcerr.ExtractReasonMetadata(err)
							if !ok || meta["rule_id"] != tc.wantRule || meta["failure_stage"] != "output" || meta["content_part"] != "text_item" {
								t.Fatalf("refusal metadata = %v (want rule_id=%s)", meta, tc.wantRule)
							}
							assertRiskJob(t, s)
							return
						}

						out := &mockScenarioEventStream{ctx: ctx}
						if err := s.StreamScenario(riskStreamRequest(req), out); err != nil {
							t.Fatal(err)
						}
						if len(out.events) == 0 {
							t.Fatal("expected stream events")
						}
						last := out.events[len(out.events)-1]
						if tc.wantRule == "" || !cloud {
							if last.GetCompleted() == nil {
								t.Fatalf("structured JSON stream failed (cloud=%v): %v", cloud, last)
							}
							return
						}
						if last.GetFailed().GetReasonCode() != runtimev1.ReasonCode_AI_CONTENT_FILTER_BLOCKED {
							t.Fatalf("stream terminal = %v, want AI_CONTENT_FILTER_BLOCKED", last)
						}
						for _, event := range out.events {
							if event.GetCompleted() != nil {
								t.Fatal("refused structured JSON stream emitted completed event")
							}
						}
						assertRiskJob(t, s)
					})
				}
			}
		}
	}
}

func TestInspectJSONStringsVisitsValuesInDocumentOrder(t *testing.T) {
	for _, tc := range []struct {
		document string
		want     []string
	}{
		{`{"label":"first", "large":1e999, "label" : ["sec\u006fnd", {"": "third"}]}`, []string{"first", "second", "third"}},
		{`"top level"`, []string{"top level"}},
		{`{"value": "partial"`, nil},
		{`{"value": "first"} {"value": "second"}`, nil},
	} {
		var got []string
		err := inspectJSONStrings(tc.document, func(value string) error {
			got = append(got, value)
			return nil
		})
		if err != nil || !slices.Equal(got, tc.want) {
			t.Errorf("inspectJSONStrings(%s) = %q, %v; want %q", tc.document, got, err, tc.want)
		}
	}
}

func TestTextRiskStructuredJSONMalformedFallsBackToRawTextCheck(t *testing.T) {
	s := newTestService(nil)
	token := syntheticRiskToken()
	format := &runtimev1.ResponseFormat{Kind: runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_JSON_OBJECT}
	// Malformed JSON containing a literal token still fails closed via raw check.
	assertContentRefusal(t, s.checkTextResultRisk(`{"broken": "`+token, nil, format))
	// Malformed JSON without risky material is left to the output validator (not misclassified as content filter).
	if err := s.checkTextResultRisk(`{"broken": "ordinary"`, nil, format); err != nil {
		t.Fatalf("malformed benign JSON misclassified: %v", err)
	}
	// Non-structured plain text does not JSON-unescape literals.
	unicodeTokenJSON := `{"value":"\u0067hp_` + token[4:] + `"}`
	if err := s.checkTextResultRisk(unicodeTokenJSON, nil, nil); err != nil {
		t.Fatalf("plain text unexpectedly JSON-unescaped: %v", err)
	}
}
