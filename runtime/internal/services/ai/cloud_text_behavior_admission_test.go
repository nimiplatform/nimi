package ai

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"github.com/nimiplatform/nimi/runtime/internal/textbehavior"
)

// Cloud text requests on dialect-backed OpenAI targets admit tools and
// structured output (including unlisted DIRECT Day-0 models) without requiring
// a static per-model adapter, while invalid tool/behavior inputs fail closed
// before publishing a ScenarioJob.
func TestCloudTextBehaviorAdmitsOpenAIDialectAndRejectsInvalidSpecBeforeJob(t *testing.T) {
	var hits atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		if r.Header.Get("Accept") == "text/event-stream" || r.URL.Path == "/v1/chat/completions" {
			// Detect stream vs sync from query or body simply by checking content.
			w.Header().Set("Content-Type", "application/json")
		}
		var payload struct {
			Tools []any `json:"tools"`
		}
		_ = json.NewDecoder(r.Body).Decode(&payload)
		if len(payload.Tools) > 0 {
			_, _ = fmt.Fprint(w, `{"id":"chatcmpl-1","choices":[{"index":0,"message":{"role":"assistant","content":"{\"ok\":true}","tool_calls":[{"id":"call_1","type":"function","function":{"name":"lookup","arguments":"{}"}}]},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":3}}`)
			return
		}
		_, _ = fmt.Fprint(w, `{"id":"chatcmpl-1","choices":[{"index":0,"message":{"role":"assistant","content":"{\"ok\":true}"},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":3}}`)
	}))
	defer server.Close()

	fixture := newManagedCloudScenarioTestFixture(t, "openai", "gpt-6-luna", server.URL, Config{
		CloudProviders:        map[string]nimillm.ProviderCredentials{},
		AllowLoopbackEndpoint: true,
	})
	const appID = "app.cloud.behavior"
	head := &runtimev1.ScenarioRequestHead{AppId: appID, SubjectUserId: "user-001"}
	directCtx := executionintent.WithIntent(scenarioJobUserContext(appID, "user-001"), executionintent.Intent{
		CapabilityContract: "text.generate",
		Route:              runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD,
		ConnectorRef:       fixture.connectorID,
		CloudModelTarget: &runtimev1.CloudModelTarget{
			Provider:     "openai",
			ModelId:      "day0-unlisted-model-2026",
			WireDialect:  nimillm.DialectOpenAIChatCompletions,
			TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DIRECT,
		},
	})

	for _, test := range []struct {
		name string
		spec *runtimev1.TextGenerateScenarioSpec
	}{
		{
			name: "sync tool use on Day-0 DIRECT model",
			spec: &runtimev1.TextGenerateScenarioSpec{
				Input: []*runtimev1.ChatMessage{{Role: "user", Content: "use a tool"}},
				Tools: []*runtimev1.ToolSpec{{Kind: runtimev1.ToolSpecKind_TOOL_SPEC_KIND_FUNCTION, Name: "lookup"}},
			},
		},
		{
			name: "sync structured output on Day-0 DIRECT model",
			spec: &runtimev1.TextGenerateScenarioSpec{
				Input:          []*runtimev1.ChatMessage{{Role: "user", Content: "return json"}},
				ResponseFormat: &runtimev1.ResponseFormat{Kind: runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_JSON_OBJECT},
			},
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			resp, err := fixture.service.ExecuteScenario(directCtx, &runtimev1.ExecuteScenarioRequest{
				Head:          head,
				ScenarioType:  runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
				ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_SYNC,
				Spec:          &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{TextGenerate: test.spec}},
			})
			if err != nil {
				t.Fatalf("cloud dialect rejected valid text behavior: %v", err)
			}
			if resp.GetModelResolved() != "day0-unlisted-model-2026" {
				t.Fatalf("model_resolved = %q, want day0-unlisted-model-2026", resp.GetModelResolved())
			}
		})
	}

	t.Run("invalid tool choice fails before Job publication", func(t *testing.T) {
		beforeHits := hits.Load()
		fixture.service.scenarioJobs.mu.RLock()
		beforeJobs := len(fixture.service.scenarioJobs.jobs)
		fixture.service.scenarioJobs.mu.RUnlock()

		_, err := fixture.service.ExecuteScenario(directCtx, &runtimev1.ExecuteScenarioRequest{
			Head:          head,
			ScenarioType:  runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
			ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_SYNC,
			Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{TextGenerate: &runtimev1.TextGenerateScenarioSpec{
				Input:      []*runtimev1.ChatMessage{{Role: "user", Content: "forced missing tool"}},
				ToolChoice: runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_TOOL,
			}}},
		})
		if err == nil {
			t.Fatal("expected invalid tool choice to be rejected")
		}
		if reason, ok := grpcerr.ExtractReasonCode(err); !ok || (reason != runtimev1.ReasonCode_AI_INPUT_INVALID && reason != runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED) {
			t.Fatalf("unexpected reason=%v ok=%v err=%v", reason, ok, err)
		}
		if hits.Load() != beforeHits {
			t.Fatalf("rejected request dispatched upstream: hits %d -> %d", beforeHits, hits.Load())
		}
		fixture.service.scenarioJobs.mu.RLock()
		afterJobs := len(fixture.service.scenarioJobs.jobs)
		fixture.service.scenarioJobs.mu.RUnlock()
		if afterJobs != beforeJobs {
			t.Fatalf("rejected request published ScenarioJobs: %d -> %d", beforeJobs, afterJobs)
		}
	})
}

func TestCloudReasoningContinuityReplayEnforces128KiBLimit(t *testing.T) {
	kind := connector.CloudReasoningContinuityKind("gemini", nimillm.DialectGeminiGenerateContent, "gemini-2.5-pro")
	if kind == "" {
		t.Fatal("expected non-empty Gemini reasoning continuity kind")
	}
	makeSpec := func(payloadSize int) *runtimev1.TextGenerateScenarioSpec {
		// Valid JSON envelope padded to exact payloadSize bytes.
		prefix := []byte(`{"type":"thought","signature":"`)
		suffix := []byte(`"}`)
		padLen := payloadSize - len(prefix) - len(suffix)
		payload := make([]byte, 0, payloadSize)
		payload = append(payload, prefix...)
		payload = append(payload, bytes.Repeat([]byte("a"), padLen)...)
		payload = append(payload, suffix...)
		return &runtimev1.TextGenerateScenarioSpec{
			Input: []*runtimev1.ChatMessage{
				{Role: "user", Content: "hi"},
				{
					Role: "assistant",
					TurnItems: []*runtimev1.TextTurnItem{
						{
							Item: &runtimev1.TextTurnItem_Output{
								Output: &runtimev1.TextOutputItem{
									Item: &runtimev1.TextOutputItem_ReasoningContinuity{
										ReasoningContinuity: &runtimev1.ReasoningContinuityCarrier{
											Kind:    kind,
											Version: 1,
											Payload: payload,
										},
									},
								},
							},
						},
						{
							Item: &runtimev1.TextTurnItem_Output{
								Output: &runtimev1.TextOutputItem{
									Item: &runtimev1.TextOutputItem_Text{Text: &runtimev1.TextOutputText{Text: "answer"}},
								},
							},
						},
					},
				},
				{Role: "user", Content: "next"},
			},
		}
	}
	if err := validateCloudReasoningContinuityReplay("gemini", nimillm.DialectGeminiGenerateContent, "gemini-2.5-pro", makeSpec(textbehavior.MaxReasoningContinuityPayloadBytes)); err != nil {
		t.Fatalf("exact 128 KiB continuity payload was rejected: %v", err)
	}
	err := validateCloudReasoningContinuityReplay("gemini", nimillm.DialectGeminiGenerateContent, "gemini-2.5-pro", makeSpec(textbehavior.MaxReasoningContinuityPayloadBytes+1))
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_REASONING_CONTINUITY_INVALID {
		t.Fatalf("128 KiB + 1 continuity payload = %v, want AI_REASONING_CONTINUITY_INVALID", err)
	}
}

func TestCloudReasoningContinuityOutputEnforces128KiBLimit(t *testing.T) {
	// For Gemini GenerateContent, {"type":"thought","signature":"<sig>"} adds 33 bytes of JSON framing.
	const overhead = len(`{"type":"thought","signature":""}`)
	exactSig := strings.Repeat("a", textbehavior.MaxReasoningContinuityPayloadBytes-overhead)
	overSig := strings.Repeat("a", textbehavior.MaxReasoningContinuityPayloadBytes-overhead+1)

	spec := &runtimev1.TextGenerateScenarioSpec{}
	// 1. Exact 128 KiB carrier succeeds in sync & stream and passes Turn 2 replay admission.
	syncOK, err := cloudTextResultFromResponse(spec, "gemini", nimillm.DialectGeminiGenerateContent, "gemini-2.5-pro", &nimillm.TextResponse{
		Text: "ok",
		OrderedParts: []nimillm.TextContentPart{
			{Kind: nimillm.TextContentPartKindText, Text: "ok"},
			{Kind: nimillm.TextContentPartKindReasoning, Reasoning: &nimillm.TextReasoningBlock{Signature: exactSig}},
		},
		FinishReason: runtimev1.FinishReason_FINISH_REASON_STOP,
	})
	if err != nil {
		t.Fatalf("exact 128 KiB sync output rejected: %v", err)
	}
	if len(syncOK.Items) != 2 || len(syncOK.Items[1].ReasoningContinuity.GetPayload()) != textbehavior.MaxReasoningContinuityPayloadBytes {
		t.Fatalf("unexpected exact sync carrier length: items=%d", len(syncOK.Items))
	}
	replaySpec := &runtimev1.TextGenerateScenarioSpec{
		Input: []*runtimev1.ChatMessage{
			{Role: "user", Content: "hi"},
			{
				Role: "assistant",
				TurnItems: []*runtimev1.TextTurnItem{
					{Item: &runtimev1.TextTurnItem_Output{Output: &runtimev1.TextOutputItem{Item: &runtimev1.TextOutputItem_Text{Text: &runtimev1.TextOutputText{Text: "ok"}}}}},
					{Item: &runtimev1.TextTurnItem_Output{Output: &runtimev1.TextOutputItem{Item: &runtimev1.TextOutputItem_ReasoningContinuity{ReasoningContinuity: syncOK.Items[1].ReasoningContinuity}}}},
				},
			},
			{Role: "user", Content: "next"},
		},
	}
	if err := validateCloudReasoningContinuityReplay("gemini", nimillm.DialectGeminiGenerateContent, "gemini-2.5-pro", replaySpec); err != nil {
		t.Fatalf("exact 128 KiB emitted carrier failed Turn 2 replay: %v", err)
	}

	// 2. 128 KiB + 1 carrier fails closed in BOTH sync and stream (never emitted or truncated).
	if _, err := cloudTextResultFromResponse(spec, "gemini", nimillm.DialectGeminiGenerateContent, "gemini-2.5-pro", &nimillm.TextResponse{
		Text: "ok",
		OrderedParts: []nimillm.TextContentPart{
			{Kind: nimillm.TextContentPartKindText, Text: "ok"},
			{Kind: nimillm.TextContentPartKindReasoning, Reasoning: &nimillm.TextReasoningBlock{Signature: overSig}},
		},
		FinishReason: runtimev1.FinishReason_FINISH_REASON_STOP,
	}); err == nil {
		t.Fatal("128 KiB + 1 sync output was unexpectedly accepted")
	} else if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_OUTPUT_INVALID {
		t.Fatalf("128 KiB + 1 sync error = %v, want AI_OUTPUT_INVALID", err)
	}

	acc := newCloudStreamAccumulator(context.Background(), spec, "gemini", nimillm.DialectGeminiGenerateContent, "gemini-2.5-pro", func(textbehavior.OrderedDelta) error { return nil })
	err = acc.Emit(nimillm.TextStreamDelta{ThoughtSignature: overSig})
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_OUTPUT_INVALID {
		t.Fatalf("128 KiB + 1 stream error = %v, want AI_OUTPUT_INVALID", err)
	}
}

func TestGeminiMixedAndEmptyTextThoughtSignaturesPreservePartAttributionAcrossSyncAndStream(t *testing.T) {
	type wirePart struct {
		Text             string `json:"text,omitempty"`
		Thought          bool   `json:"thought,omitempty"`
		ThoughtSignature string `json:"thoughtSignature,omitempty"`
	}
	replayAssistantParts := func(t *testing.T, items []textbehavior.OrderedItem) []wirePart {
		t.Helper()
		turn := &runtimev1.ChatMessage{Role: "assistant"}
		for _, item := range canonicalTextGenerateOutputFromOrdered(items).GetItems() {
			turn.TurnItems = append(turn.TurnItems, &runtimev1.TextTurnItem{Item: &runtimev1.TextTurnItem_Output{Output: item}})
		}
		replaySpec := &runtimev1.TextGenerateScenarioSpec{
			Input: []*runtimev1.ChatMessage{
				{Role: "user", Content: "turn 1"},
				turn,
				{Role: "user", Content: "turn 2"},
			},
		}
		if err := validateCloudReasoningContinuityReplay("gemini", nimillm.DialectGeminiGenerateContent, "gemini-2.5-pro", replaySpec); err != nil {
			t.Fatalf("replay admission failed: %v", err)
		}
		req, _ := buildCloudTextRequestWithMedia(replaySpec, nil, nil)
		// Invoke GenerateSync against a local httptest server capturing the exact Turn 2 wire JSON.
		var captured []byte
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			captured, _ = io.ReadAll(r.Body)
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"candidates":[{"content":{"parts":[{"text":"ack"}]},"finishReason":"STOP"}]}`))
		}))
		defer server.Close()
		target := nimillm.DialectTarget{Provider: "gemini", ModelID: "gemini-2.5-pro", Endpoint: server.URL, AuthKind: nimillm.AuthKindAPIKeyHeader, APIKey: "k", AllowLoopback: true}
		if _, err := nimillm.NewGeminiGenerateContentDialect().GenerateSync(context.Background(), target, req, nil); err != nil {
			t.Fatalf("GenerateSync replay failed: %v", err)
		}
		var wire struct {
			Contents []struct {
				Parts []wirePart `json:"parts"`
			} `json:"contents"`
		}
		if err := json.Unmarshal(captured, &wire); err != nil {
			t.Fatalf("unmarshal replay wire body: %v (raw=%s)", err, string(captured))
		}
		if len(wire.Contents) != 3 {
			t.Fatalf("expected 3 contents, got %d (%s)", len(wire.Contents), string(captured))
		}
		return wire.Contents[1].Parts
	}

	runSync := func(t *testing.T, body string) []wirePart {
		t.Helper()
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(body))
		}))
		defer server.Close()
		target := nimillm.DialectTarget{Provider: "gemini", ModelID: "gemini-2.5-pro", Endpoint: server.URL, AuthKind: nimillm.AuthKindAPIKeyHeader, APIKey: "k", AllowLoopback: true}
		resp, err := nimillm.NewGeminiGenerateContentDialect().GenerateSync(context.Background(), target, &nimillm.TextRequest{
			Messages: []nimillm.TextMessage{{Role: nimillm.TextMessageRoleUser, Parts: []nimillm.TextContentPart{{Kind: nimillm.TextContentPartKindText, Text: "hi"}}}},
		}, nil)
		if err != nil {
			t.Fatalf("Turn 1 sync failed: %v", err)
		}
		res, err := cloudTextResultFromResponse(&runtimev1.TextGenerateScenarioSpec{}, "gemini", nimillm.DialectGeminiGenerateContent, "gemini-2.5-pro", resp)
		if err != nil {
			t.Fatalf("cloudTextResultFromResponse failed: %v", err)
		}
		return replayAssistantParts(t, res.Items)
	}

	runStream := func(t *testing.T, chunks ...string) []wirePart {
		t.Helper()
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			for _, chunk := range chunks {
				_, _ = w.Write([]byte("data: " + chunk + "\n\n"))
			}
		}))
		defer server.Close()
		target := nimillm.DialectTarget{Provider: "gemini", ModelID: "gemini-2.5-pro", Endpoint: server.URL, AuthKind: nimillm.AuthKindAPIKeyHeader, APIKey: "k", AllowLoopback: true}
		acc := newCloudStreamAccumulator(context.Background(), &runtimev1.TextGenerateScenarioSpec{}, "gemini", nimillm.DialectGeminiGenerateContent, "gemini-2.5-pro", func(textbehavior.OrderedDelta) error { return nil })
		if err := nimillm.NewGeminiGenerateContentDialect().GenerateStream(context.Background(), target, &nimillm.TextRequest{
			Messages: []nimillm.TextMessage{{Role: nimillm.TextMessageRoleUser, Parts: []nimillm.TextContentPart{{Kind: nimillm.TextContentPartKindText, Text: "hi"}}}},
		}, nil, acc); err != nil {
			t.Fatalf("Turn 1 stream failed: %v", err)
		}
		res, err := acc.finalize()
		if err != nil {
			t.Fatalf("finalize failed: %v", err)
		}
		return replayAssistantParts(t, res.Items)
	}

	// 1. Sync A(unsigned) + empty-text(signed) MUST keep signature standalone, NEVER moved onto A.
	parts := runSync(t, `{"candidates":[{"content":{"parts":[{"text":"A"},{"text":"","thoughtSignature":"sig-empty"}]},"finishReason":"STOP"}]}`)
	if len(parts) != 2 || parts[0] != (wirePart{Text: "A"}) || parts[1] != (wirePart{ThoughtSignature: "sig-empty"}) {
		t.Fatalf("sync A + empty-text(sig) mutated part attribution: %+v", parts)
	}

	// 2. Stream (2 chunks) A(unsigned) + empty-text(signed) MUST keep signature standalone, NEVER moved onto A.
	parts = runStream(t,
		`{"candidates":[{"content":{"parts":[{"text":"A"}]}}]}`,
		`{"candidates":[{"content":{"parts":[{"text":"","thoughtSignature":"sig-empty"}]},"finishReason":"STOP"}]}`,
	)
	if len(parts) != 2 || parts[0] != (wirePart{Text: "A"}) || parts[1] != (wirePart{ThoughtSignature: "sig-empty"}) {
		t.Fatalf("stream A + empty-text(sig) mutated part attribution: %+v", parts)
	}

	// 3. Stream (1 chunk) A(unsigned) + B(signed) MUST NOT merge into AB with signature on AB.
	parts = runStream(t,
		`{"candidates":[{"content":{"parts":[{"text":"A"},{"text":"B","thoughtSignature":"sig-b"}]},"finishReason":"STOP"}]}`,
	)
	if len(parts) != 2 || parts[0] != (wirePart{Text: "A"}) || parts[1] != (wirePart{Text: "B", ThoughtSignature: "sig-b"}) {
		t.Fatalf("stream single-chunk A + B(sig) merged parts: %+v", parts)
	}

	// 4. Stream (2 chunks) A(unsigned) + B(signed) MUST NOT merge into AB with signature on AB.
	parts = runStream(t,
		`{"candidates":[{"content":{"parts":[{"text":"A"}]}}]}`,
		`{"candidates":[{"content":{"parts":[{"text":"B","thoughtSignature":"sig-b"}]},"finishReason":"STOP"}]}`,
	)
	if len(parts) != 2 || parts[0] != (wirePart{Text: "A"}) || parts[1] != (wirePart{Text: "B", ThoughtSignature: "sig-b"}) {
		t.Fatalf("stream multi-chunk A + B(sig) merged parts: %+v", parts)
	}

	// 5. Sync & Stream A(sig-a) + B(sig-b) both preserve distinct signed parts.
	for _, tc := range []struct {
		name  string
		parts []wirePart
	}{
		{"sync", runSync(t, `{"candidates":[{"content":{"parts":[{"text":"A","thoughtSignature":"sig-a"},{"text":"B","thoughtSignature":"sig-b"}]},"finishReason":"STOP"}]}`)},
		{"stream", runStream(t, `{"candidates":[{"content":{"parts":[{"text":"A","thoughtSignature":"sig-a"},{"text":"B","thoughtSignature":"sig-b"}]},"finishReason":"STOP"}]}`)},
	} {
		if len(tc.parts) != 2 || tc.parts[0] != (wirePart{Text: "A", ThoughtSignature: "sig-a"}) || tc.parts[1] != (wirePart{Text: "B", ThoughtSignature: "sig-b"}) {
			t.Fatalf("%s A(sig-a) + B(sig-b) altered parts: %+v", tc.name, tc.parts)
		}
	}

	// A signed thought must keep its own text even when the preceding
	// unsigned thought has not yet been emitted.
	const together = `{"candidates":[{"content":{"parts":[{"thought":true,"text":"A"},{"thought":true,"text":"B","thoughtSignature":"sig-b"}]},"finishReason":"STOP"}]}`
	for name, got := range map[string][]wirePart{
		"sync":      runSync(t, together),
		"one chunk": runStream(t, together),
		"two chunks": runStream(t,
			`{"candidates":[{"content":{"parts":[{"thought":true,"text":"A"}]}}]}`,
			`{"candidates":[{"content":{"parts":[{"thought":true,"text":"B","thoughtSignature":"sig-b"}]},"finishReason":"STOP"}]}`,
		),
	} {
		if len(got) != 2 || got[0] != (wirePart{Text: "A", Thought: true}) || got[1] != (wirePart{Text: "B", Thought: true, ThoughtSignature: "sig-b"}) {
			t.Errorf("%s changed the boundaries of signed thought parts", name)
		}
	}
}
