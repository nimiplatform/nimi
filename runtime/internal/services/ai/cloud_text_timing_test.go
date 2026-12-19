package ai

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"github.com/nimiplatform/nimi/runtime/internal/textbehavior"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/types/known/structpb"
)

func TestProtectedGeminiRejectedOutputRetainsTerminalUsage(t *testing.T) {
	const rejected = `[{"functionCall":{"name":"lookup","args":{"query":"unexpectedly long text"}}}]`
	const partial = `,"usageMetadata":{"promptTokenCount":2837}`
	const counts = `,"usageMetadata":{"promptTokenCount":2837,"candidatesTokenCount":84,"thoughtsTokenCount":16300,"totalTokenCount":19221}`
	for _, mode := range []string{"sync", "stream"} {
		for _, tc := range []struct {
			name, parts, usage, finish string
			choice                     runtimev1.ToolChoiceMode
		}{
			{"empty", `[]`, `,"usageMetadata":{"promptTokenCount":2837,"candidatesTokenCount":0,"thoughtsTokenCount":16384,"totalTokenCount":19221}`, "MAX_TOKENS", runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_AUTO},
			{"required", `[{"thought":true,"text":"partial"}]`, `,"usageMetadata":{"promptTokenCount":2837,"totalTokenCount":19221}`, "MAX_TOKENS", runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_REQUIRED},
			{"unreported", `[]`, "", "MAX_TOKENS", runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_AUTO},
			{"bad argument", rejected, counts, "STOP", runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_REQUIRED},
			{"bad argument without usage", rejected, "", "STOP", runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_REQUIRED},
			{"bad argument with incomplete usage", rejected, partial, "STOP", runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_REQUIRED},
		} {
			t.Run(mode+"/"+tc.name, func(t *testing.T) {
				var calls atomic.Int32
				server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
					calls.Add(1)
					body := `{"candidates":[{"content":{"parts":` + tc.parts + `},"finishReason":"` + tc.finish + `"}]` + tc.usage + `}`
					if mode == "stream" {
						w.Header().Set("Content-Type", "text/event-stream")
						// Earlier progress counters cannot fill a missing final measurement.
						_, _ = fmt.Fprint(w, "data: "+`{"usageMetadata":{"promptTokenCount":11,"candidatesTokenCount":12}}`+"\n\n")
						body = "data: " + body + "\n\n"
					}
					_, _ = fmt.Fprint(w, body)
				}))
				defer server.Close()
				f := newManagedCloudScenarioTestFixture(t, "gemini", "gemini-4-neon", server.URL+"/v1beta/openai", Config{AllowLoopbackEndpoint: true})
				telemetry := openTestAIObservationStore(t)
				f.service.SetAIObservationStore(telemetry)
				target := cloudModelTargetForDescriptor(f.descriptor, "text.generate")
				target.WireDialect = "gemini.generate_content"
				config := appAIConfig("app.timing", &runtimev1.AIConfigCapabilityIntent{CapabilityContract: "text.generate", Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{ConnectorRef: f.connectorID, Target: target}}})
				ctx := context.Background()
				if err := overwriteAIConfigStoreForTest(ctx, f.service.aiConfigStore, "user-001", config); err != nil {
					t.Fatal(err)
				}
				spec := &runtimev1.LocalAppTextTurnSpec{Messages: []*runtimev1.LocalAppTextCandidateMessage{{Role: "user", Text: "measure"}}, Tools: []*runtimev1.ToolSpec{localAppLookupTool(t)}, ToolChoice: tc.choice}
				caller := accountservice.LocalAppCallerDecision{AccountID: "user-001", AppID: "app.timing", RegisteredAppSubject: "app-timing", Operation: accountservice.LocalAppOperationTextTurnStream, AuthorityClass: localappop.AuthorityClassAppAccess, OperationCapability: localappop.AppOperationIDTextTurnStream}
				want := runtimev1.ReasonCode_AI_TEXT_OUTPUT_INCOMPLETE
				field, code := "finishReason", "MAX_TOKENS"
				if tc.finish == "STOP" {
					spec.Tools[0].InputSchema.Fields["properties"].GetStructValue().Fields["query"].GetStructValue().Fields["maxLength"] = structpb.NewNumberValue(8)
					want, field, code = runtimev1.ReasonCode_AI_OUTPUT_INVALID, "tool_calls.parameters.maxLength", ""
				}
				var diagnostic *runtimev1.ExecutionDiagnostic
				if mode == "sync" {
					caller.Operation, caller.OperationCapability = accountservice.LocalAppOperationScenarioExecute, localappop.AppOperationIDScenarioExecute
					out, err := f.service.ExecuteLocalAppScenario(accountservice.ContextWithAuthorizedLocalAppDecision(ctx, caller), &runtimev1.ExecuteLocalAppScenarioRequest{Spec: &runtimev1.ExecuteLocalAppScenarioRequest_TextGenerate{TextGenerate: spec}})
					if reason, _ := grpcerr.ExtractReasonCode(err); out != nil || reason != want || executionInterruptionFromError(err) != nil {
						t.Fatalf("sync outcome: %v", err)
					}
					diagnostic = aidiagnostic.ExtractProto(err)
				} else {
					sink := &mockLocalAppTextTurnStream{ctx: accountservice.ContextWithAuthorizedLocalAppDecision(ctx, caller)}
					err := f.service.StreamLocalAppTextTurn(&runtimev1.StreamLocalAppTextTurnRequest{Spec: spec}, sink)
					if err != nil || len(sink.events) != 1 {
						t.Fatalf("stream events %d, error: %v", len(sink.events), err)
					}
					failed := sink.events[0].GetFailed()
					if failed.GetReasonCode() != want || failed.GetInterruption() != nil ||
						(tc.finish == "MAX_TOKENS" && failed.GetActionHint() != "review_text_output_budget") {
						t.Fatalf("stream failure: %v", failed)
					}
					diagnostic = failed.GetDiagnostic()
				}
				if diagnostic.GetLayer() != runtimev1.RejectionLayer_REJECTION_LAYER_WIRE_DECODE ||
					diagnostic.GetDialect() != "gemini.generate_content" || diagnostic.GetField() != field ||
					diagnostic.GetUpstreamCode() != code || diagnostic.GetRetryable() {
					t.Fatalf("diagnostic: %v", diagnostic)
				}
				if err := telemetry.Flush(ctx); err != nil {
					t.Fatal(err)
				}
				now := time.Now()
				history, err := telemetry.CloudHistory(ctx, "user-001", "", now.Add(-time.Minute), now.Add(time.Second), 10, "")
				if err != nil || len(history.GetAttempts()) != 1 || calls.Load() != 1 {
					t.Fatalf("attempts=%d dispatch=%d: %v", len(history.GetAttempts()), calls.Load(), err)
				}
				row := history.GetAttempts()[0]
				measured := tc.usage != "" && tc.usage != partial
				if row.GetOutcome() != runtimev1.DesktopAICloudAttemptOutcome_DESKTOP_AI_CLOUD_ATTEMPT_OUTCOME_FAILED || row.GetReasonCode() != want || row.GetUsageMeasured() != measured {
					t.Fatalf("outcome=%v reason=%v measured=%v", row.GetOutcome(), row.GetReasonCode(), row.GetUsageMeasured())
				}
				if measured && (row.GetUsage().GetInputTokens() != 2837 || row.GetUsage().GetOutputTokens() != 16384) {
					t.Fatalf("usage: %v", row.GetUsage())
				}
			})
		}
	}
}

func TestStreamProjectionReportsBoundaryWithoutContent(t *testing.T) {
	var log bytes.Buffer
	sink := &mockLocalAppTextTurnStream{ctx: context.Background()}
	bridge := &localAppTextTurnStreamBridge{
		logger:                slog.New(slog.NewJSONHandler(&log, nil)),
		ServerStreamingServer: sink,
	}
	body := bytes.Repeat([]byte("private-signature"), textbehavior.MaxReasoningContinuityPayloadBytes/len("private-signature")+1)
	carrier := &runtimev1.ReasoningContinuityCarrier{Kind: "native", Version: 1, Payload: body}
	delta := textbehavior.OrderedDelta{Kind: textbehavior.OrderedItemReasoningContinuity, ReasoningContinuity: carrier, ItemCompleted: true}
	err := bridge.Send(&runtimev1.StreamScenarioEvent{TraceId: "public-trace", Payload: &runtimev1.StreamScenarioEvent_Delta{Delta: orderedTextOutputDelta(delta)}})
	if err == nil || len(sink.events) != 0 || strings.Contains(log.String(), "private-") {
		t.Fatal("invalid payload was accepted or leaked")
	}
	var record map[string]any
	if err := json.Unmarshal(log.Bytes(), &record); err != nil {
		t.Fatal(err)
	}
	if record["check"] != "continuity" || record["trace_id"] != "public-trace" || record["continuity_bytes"] != float64(len(body)) {
		t.Fatalf("missing measurement %v", record)
	}
}

// Exercise the protected caller, scheduler, real HTTP framing and the
// projection. No timing or provider-private information belongs in App output.
func TestTextTimingFollowsProtectedCloudTurn(t *testing.T) {
	for _, tc := range []string{"sync", "stream", "truncated", "first_packet", "idle", "undeclared", "invalid_call", "parameters.type"} {
		t.Run(tc, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("x-request-id", "private-request-id")
				body := `{"candidates":[{"content":{"parts":[{"functionCall":{"name":"lookup","args":{"query":"private-query"}},"thoughtSignature":"private-signature"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":30,"candidatesTokenCount":7,"totalTokenCount":37}}`
				// A long tool decision can return a complete signature with
				// a 78,269-byte carrier even when its public text is tiny.
				body = strings.Replace(body, "private-signature", strings.Repeat("X", 78202), 1)
				if tc == "sync" {
					w.Header().Set("Content-Type", "application/json")
					_, _ = fmt.Fprint(w, body)
					return
				}
				w.Header().Set("Content-Type", "text/event-stream")
				if tc == "first_packet" || tc == "idle" {
					if tc == "idle" {
						_, _ = fmt.Fprint(w, "data: "+`{"candidates":[{"content":{"parts":[{"text":"private-delta"}]}}]}`+"\n\n")
					} else {
						_, _ = fmt.Fprint(w, ": starting\n\n")
					}
					w.(http.Flusher).Flush()
					select {
					case <-r.Context().Done():
					case <-time.After(3 * time.Second):
					}
					return
				}
				switch tc {
				case "truncated":
					body = `{"candidates":[{"content":{"parts":[{"functionCall":{"name":"lookup","args":{"query":"private-query"}}}]}}]}`
				case "undeclared":
					body = strings.Replace(body, "lookup", "private-action", 1)
				case "invalid_call":
					body = strings.Replace(body, `{"query":"private-query"}`, `["private-query"]`, 1)
				case "parameters.type":
					// A prior text event must survive as a timing milestone
					// even when the next event fails schema validation.
					_, _ = fmt.Fprint(w, "data: "+`{"candidates":[{"content":{"parts":[{"text":"private-delta"}]}}]}`+"\n\n")
					body = strings.Replace(body, `"private-query"`, `["private-query"]`, 1)
				}
				_, _ = fmt.Fprintf(w, "data: %s\n\n", body)
			}))
			defer server.Close()
			f := newManagedCloudScenarioTestFixture(t, "gemini", "gemini-4-neon", server.URL+"/v1beta/openai", Config{AllowLoopbackEndpoint: true})
			target := cloudModelTargetForDescriptor(f.descriptor, "text.generate")
			target.WireDialect = "gemini.generate_content"
			config := appAIConfig("app.timing", &runtimev1.AIConfigCapabilityIntent{CapabilityContract: "text.generate", Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{ConnectorRef: f.connectorID, Target: target}}})
			if err := overwriteAIConfigStoreForTest(context.Background(), f.service.aiConfigStore, "user-001", config); err != nil {
				t.Fatal(err)
			}
			var logs bytes.Buffer
			f.service.logger = slog.New(slog.NewJSONHandler(&logs, nil))
			spec := &runtimev1.LocalAppTextTurnSpec{Messages: []*runtimev1.LocalAppTextCandidateMessage{{Role: "user", Text: "private-prompt"}}, Tools: []*runtimev1.ToolSpec{localAppLookupTool(t)}, ToolChoice: runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_AUTO}
			caller := accountservice.LocalAppCallerDecision{AccountID: "user-001", AppID: "app.timing", RegisteredAppSubject: "app-timing", Operation: accountservice.LocalAppOperationTextTurnStream, AuthorityClass: localappop.AuthorityClassAppAccess, OperationCapability: localappop.AppOperationIDTextTurnStream}
			var trace string
			if tc == "sync" {
				caller.Operation, caller.OperationCapability = accountservice.LocalAppOperationScenarioExecute, localappop.AppOperationIDScenarioExecute
				ctx := accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), caller)
				out, err := f.service.ExecuteLocalAppScenario(ctx, &runtimev1.ExecuteLocalAppScenarioRequest{TimeoutMs: 300000, Spec: &runtimev1.ExecuteLocalAppScenarioRequest_TextGenerate{TextGenerate: spec}})
				if err != nil || out.GetTextGenerate().GetUsage().GetInputTokens() != 30 {
					t.Fatalf("sync tool response failed: %v", err)
				}
				trace = out.GetTraceId()
			} else {
				ms := int32(300000)
				f.service.streamFirstPacketTimeout = time.Second
				if tc == "first_packet" {
					ms = 120000
					f.service.streamFirstPacketTimeout = 120 * time.Millisecond
				}
				if tc == "idle" {
					f.service.streamIdleTimeout = 90 * time.Millisecond
				}
				sink := &mockLocalAppTextTurnStream{ctx: accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), caller)}
				err := f.service.StreamLocalAppTextTurn(&runtimev1.StreamLocalAppTextTurnRequest{Spec: spec, TimeoutMs: ms}, sink)
				if err != nil || len(sink.events) == 0 {
					t.Fatalf("no terminal: %v", err)
				}
				last := sink.events[len(sink.events)-1]
				trace = last.GetTraceId()
				if tc == "stream" {
					if last.GetCompleted().GetUsage().GetInputTokens() != 30 {
						t.Fatalf("terminal: %v", last)
					}
					var tools, carriers int
					for _, e := range sink.events {
						if e.GetToolCall() != nil {
							tools++
						}
						if e.GetReasoningContinuity() != nil {
							carriers++
							if got := len(e.GetReasoningContinuity().GetCarrier().GetPayload()); got != 78269 {
								t.Fatalf("opaque replay length %d", got)
							}
						}
					}
					if tools != 1 || carriers != 1 {
						t.Fatalf("tools %d carriers %d", tools, carriers)
					}
				} else if last.GetFailed() == nil {
					t.Fatalf("%s projected success: %v", tc, last)
				} else if tc == "parameters.type" {
					failed := last.GetFailed()
					if failed.GetReasonCode() != runtimev1.ReasonCode_AI_OUTPUT_INVALID ||
						failed.GetInterruption().GetResubmitDisposition() != runtimev1.ExecutionResubmitDisposition_EXECUTION_RESUBMIT_DISPOSITION_OUTCOME_UNCERTAIN ||
						failed.GetDiagnostic().GetField() != "tool_calls.parameters.type" {
						t.Fatalf("partial delivery lost its interruption or safe diagnostic: %v", failed)
					}
				}
			}
			if trace == "" {
				t.Fatal("missing call trace")
			}
			found := 0
			for _, line := range strings.Split(logs.String(), "\n") {
				if !strings.Contains(line, "runtime.ai.text.execution_ms") {
					continue
				}
				found++
				if strings.Contains(line, "private-") || strings.Contains(line, "lookup") || strings.Contains(line, server.URL) || strings.Contains(line, "app.timing") {
					t.Fatal("request content in time observation")
				}
				var m map[string]any
				if err := json.Unmarshal([]byte(line), &m); err != nil {
					t.Fatal(err)
				}
				if m["trace_id"] != trace || m["queue_wait_ms"] == nil || m["dispatch_offset_ms"] == nil || m["provider_write_ms"] == nil || m["provider_first_byte_ms"] == nil {
					t.Fatalf("missing timing fields %v", m)
				}
				switch tc {
				case "undeclared", "invalid_call", "parameters.type":
					reason := runtimev1.ReasonCode_AI_TOOL_CALL_INVALID
					if tc == "parameters.type" {
						reason = runtimev1.ReasonCode_AI_OUTPUT_INVALID
					}
					if m["tool_rejection"] != tc || m["reason_code"] != float64(reason) || m["provider_failure_class"] != "wire_decode" ||
						(m["provider_first_event_ms"] != nil) != (tc == "parameters.type") ||
						m["provider_http_status"] != float64(http.StatusOK) || m["provider_first_tool_ms"] != nil || m["provider_complete_ms"] != nil {
						t.Fatalf("wrong tool rejection timing: %v", m)
					}
				case "sync", "stream":
					if m["tool_rejection"] != nil || m["failure_stage"] != nil || m["provider_complete_ms"] == nil {
						t.Fatalf("unexpected terminal fields: %v", m)
					}
					if tc == "stream" && (m["provider_first_tool_ms"] == nil || m["provider_first_event_ms"] == nil) {
						t.Fatalf("tool missing: %v", m)
					}
				case "truncated":
					if m["failure_stage"] == nil || m["reason_code"] == nil {
						t.Fatalf("missing truncation: %v", m)
					}
				default:
					if m["stop_source"] != tc || m["provider_complete_ms"] != nil {
						t.Fatalf("timeout timing %v", m)
					}
					if tc == "first_packet" && m["provider_first_event_ms"] != nil {
						t.Fatal("keepalive counted as model event")
					}
				}
			}
			if found != 1 {
				t.Fatalf("saw %d timings", found)
			}
		})
	}
}

func TestTextTimingOmitsUntrustedToolDiagnostics(t *testing.T) {
	for _, tc := range []struct {
		layer  aidiagnostic.RejectionLayer
		field  string
		reason runtimev1.ReasonCode
	}{
		{aidiagnostic.WireDecode, "tool_calls.parameters.required.private-key", runtimev1.ReasonCode_AI_OUTPUT_INVALID},
		{aidiagnostic.WireDecode, "tool_calls.undeclared.private-action", runtimev1.ReasonCode_AI_TOOL_CALL_INVALID},
		{aidiagnostic.CustodyOrInput, "tool_calls", runtimev1.ReasonCode_AI_TOOL_CALL_INVALID},
		{aidiagnostic.WireDecode, "tool_calls.undeclared", runtimev1.ReasonCode_AI_INPUT_INVALID},
	} {
		var log bytes.Buffer
		service := &Service{logger: slog.New(slog.NewJSONHandler(&log, nil))}
		call := cloudTextTiming{start: time.Now(), phase: "provider"}
		err := aidiagnostic.New(codes.Internal, tc.reason, aidiagnostic.ExecutionDiagnostic{
			Layer: tc.layer, Field: tc.field, UpstreamMessage: "private-response",
		}, "private-error")
		call.report(service, &immediateCloudSession{ctx: context.Background()}, "sync", err)
		if !strings.Contains(log.String(), "reason_code") || strings.Contains(log.String(), "private-") || strings.Contains(log.String(), "tool_rejection") {
			t.Fatalf("unexpected diagnostic for %s/%s/%s", tc.layer, tc.field, tc.reason)
		}
	}
}

func TestCloudTextGeminiSyncAndReplayPreservesMultipleSignedTextParts(t *testing.T) {
	var seenBodies [][]byte
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var buf bytes.Buffer
		_, _ = buf.ReadFrom(r.Body)
		seenBodies = append(seenBodies, buf.Bytes())
		w.Header().Set("Content-Type", "application/json")
		if len(seenBodies) == 1 {
			_, _ = fmt.Fprint(w, `{"candidates":[{"content":{"parts":[{"text":"A","thoughtSignature":"sig-a"},{"text":"B","thoughtSignature":"sig-b"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":10,"candidatesTokenCount":4,"totalTokenCount":14}}`)
			return
		}
		_, _ = fmt.Fprint(w, `{"candidates":[{"content":{"parts":[{"text":"done"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":20,"candidatesTokenCount":2,"totalTokenCount":22}}`)
	}))
	defer server.Close()
	f := newManagedCloudScenarioTestFixture(t, "gemini", "gemini-4-neon", server.URL+"/v1beta/openai", Config{AllowLoopbackEndpoint: true})
	target := cloudModelTargetForDescriptor(f.descriptor, "text.generate")
	target.WireDialect = "gemini.generate_content"
	config := appAIConfig("app.signedtext", &runtimev1.AIConfigCapabilityIntent{
		CapabilityContract: "text.generate",
		Route:              &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{ConnectorRef: f.connectorID, Target: target}},
	})
	if err := overwriteAIConfigStoreForTest(context.Background(), f.service.aiConfigStore, "user-001", config); err != nil {
		t.Fatal(err)
	}
	caller := accountservice.LocalAppCallerDecision{
		AccountID: "user-001", AppID: "app.signedtext", RegisteredAppSubject: "app-signedtext",
		Operation: accountservice.LocalAppOperationScenarioExecute, AuthorityClass: localappop.AuthorityClassAppAccess,
		OperationCapability: localappop.AppOperationIDScenarioExecute,
	}
	ctx := accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), caller)

	// Turn 1: decode two separately signed text parts into distinct ordered items.
	turn1, err := f.service.ExecuteLocalAppScenario(ctx, &runtimev1.ExecuteLocalAppScenarioRequest{
		Spec: &runtimev1.ExecuteLocalAppScenarioRequest_TextGenerate{
			TextGenerate: &runtimev1.LocalAppTextTurnSpec{
				Messages: []*runtimev1.LocalAppTextCandidateMessage{{Role: "user", Text: "first"}},
			},
		},
	})
	if err != nil {
		t.Fatalf("turn 1 failed: %v", err)
	}
	items := turn1.GetTextGenerate().GetItems()
	if len(items) != 4 ||
		items[0].GetText().GetText() != "A" || items[1].GetReasoningContinuity() == nil ||
		items[2].GetText().GetText() != "B" || items[3].GetReasoningContinuity() == nil {
		t.Fatalf("turn 1 lost distinct signed text items: %+v", items)
	}
	replayItems := make([]*runtimev1.TextTurnItem, 0, len(items))
	for _, item := range items {
		replayItems = append(replayItems, &runtimev1.TextTurnItem{
			Item: &runtimev1.TextTurnItem_Output{Output: item},
		})
	}

	// Turn 2: replay assistant items verbatim -> wire payload must attach sig-a to A and sig-b to B without thought:true.
	turn2, err := f.service.ExecuteLocalAppScenario(ctx, &runtimev1.ExecuteLocalAppScenarioRequest{
		Spec: &runtimev1.ExecuteLocalAppScenarioRequest_TextGenerate{
			TextGenerate: &runtimev1.LocalAppTextTurnSpec{
				Messages: []*runtimev1.LocalAppTextCandidateMessage{
					{Role: "user", Text: "first"},
					{Role: "assistant", TurnItems: replayItems},
					{Role: "user", Text: "second"},
				},
			},
		},
	})
	if err != nil || len(turn2.GetTextGenerate().GetItems()) != 1 || turn2.GetTextGenerate().GetItems()[0].GetText().GetText() != "done" {
		t.Fatalf("turn 2 replay failed: resp=%+v err=%v", turn2, err)
	}
	if len(seenBodies) != 2 {
		t.Fatalf("expected 2 provider calls, got %d", len(seenBodies))
	}
	var wire struct {
		Contents []struct {
			Role  string `json:"role"`
			Parts []struct {
				Text             string `json:"text"`
				Thought          bool   `json:"thought"`
				ThoughtSignature string `json:"thoughtSignature"`
			} `json:"parts"`
		} `json:"contents"`
	}
	if err := json.Unmarshal(seenBodies[1], &wire); err != nil {
		t.Fatalf("unmarshal turn 2 wire body: %v", err)
	}
	if len(wire.Contents) != 3 || len(wire.Contents[1].Parts) != 2 {
		t.Fatalf("expected 2 signed text parts on replay, got: %s", string(seenBodies[1]))
	}
	p0, p1 := wire.Contents[1].Parts[0], wire.Contents[1].Parts[1]
	if p0.Thought || p0.Text != "A" || p0.ThoughtSignature != "sig-a" ||
		p1.Thought || p1.Text != "B" || p1.ThoughtSignature != "sig-b" {
		t.Fatalf("turn 2 replayed signed text parts mismatch: %s", string(seenBodies[1]))
	}
}
