package nimillm

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"reflect"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
)

func geminiStreamFixture(interactions bool, events ...string) ([]TextStreamDelta, error) {
	var deltas []TextStreamDelta
	emit := TextStreamEmitterFunc(func(delta TextStreamDelta) error {
		deltas = append(deltas, delta)
		return nil
	})
	body := "data: " + strings.Join(events, "\n\ndata: ") + "\n\n"
	resp := &http.Response{Body: io.NopCloser(strings.NewReader(body))}
	tools := map[string]TextToolDefinition{"move": {Name: "move"}}
	var err error
	if interactions {
		err = NewGeminiInteractionsDialect().decodeSSEStream(context.Background(), resp, &TextRequest{}, tools, emit)
	} else {
		err = NewGeminiGenerateContentDialect().decodeSSEStream(context.Background(), resp, &TextRequest{}, tools, emit)
	}
	return deltas, err
}

func TestGeminiGenerateStreamCountsOnlyCompleteTerminalUsage(t *testing.T) {
	const progress = `{"candidates":[{"content":{"parts":[{"text":"first"}]}}],"usageMetadata":{"promptTokenCount":1,"candidatesTokenCount":2}}`
	const terminal = `{"candidates":[{"finishReason":"STOP"}]}`
	const reported = `{"usageMetadata":{"promptTokenCount":12,"candidatesTokenCount":9,"thoughtsTokenCount":3}}`
	for _, tc := range []struct {
		name   string
		events []string
		tokens int64
	}{
		{"progress only", []string{progress, terminal}, -1},
		{"late report", []string{progress, terminal, reported}, 12},
		{"missing input", []string{progress, terminal, `{"usageMetadata":{"candidatesTokenCount":9}}`}, -1},
		{"missing output", []string{progress, terminal, `{"usageMetadata":{"promptTokenCount":12}}`}, -1},
		{"explicit zero", []string{progress, terminal, `{"usageMetadata":{"promptTokenCount":12,"candidatesTokenCount":0}}`}, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			deltas, err := geminiStreamFixture(false, tc.events...)
			if err != nil || len(deltas) != 2 || deltas[0].Usage != nil || deltas[1].FinishReason != runtimev1.FinishReason_FINISH_REASON_STOP {
				t.Fatalf("unexpected delivery: %v (%d events)", err, len(deltas))
			}
			got := deltas[1].Usage
			if tc.tokens < 0 {
				if got != nil {
					t.Fatalf("incomplete report counted as final: %v", got)
				}
			} else if got.GetInputTokens() != 12 || got.GetOutputTokens() != tc.tokens {
				t.Fatalf("lost final report: %v", got)
			}
		})
	}
}

func TestGeminiGenerateSyncEarlyRejectionKeepsOnlyMeasuredUsage(t *testing.T) {
	const counts = `"promptTokenCount":19,"totalTokenCount":26`
	const blocked = `"candidates":[{"finishReason":"SAFETY","content":{"parts":[{"text":"private","thoughtSignature":"private-signature"}]}}]`
	measured := &TextResponse{Usage: &runtimev1.UsageStats{InputTokens: 19, OutputTokens: 7}}
	for _, tc := range []struct {
		name, result, usage string
		reason              runtimev1.ReasonCode
		want                *TextResponse
	}{
		{"blocked candidate", blocked, counts, runtimev1.ReasonCode_AI_CONTENT_FILTER_BLOCKED, measured},
		{"blocked prompt", `"promptFeedback":{"blockReason":"SAFETY"}`, counts, runtimev1.ReasonCode_AI_CONTENT_FILTER_BLOCKED, measured},
		{"no candidates", `"candidates":[]`, counts, runtimev1.ReasonCode_AI_OUTPUT_INVALID, measured},
		{"invalid finish", `"candidates":[{"finishReason":"OTHER"}]`, counts, runtimev1.ReasonCode_AI_OUTPUT_INVALID, measured},
		{"only total", blocked, `"totalTokenCount":26`, runtimev1.ReasonCode_AI_CONTENT_FILTER_BLOCKED, nil},
		{"negative count", blocked, `"promptTokenCount":19,"candidatesTokenCount":-1`, runtimev1.ReasonCode_AI_CONTENT_FILTER_BLOCKED, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			body := `{` + tc.result + `,"usageMetadata":{` + tc.usage + `}}`
			out, err := NewGeminiGenerateContentDialect().decodeSyncResponse([]byte(body), &TextRequest{}, nil)
			if reason, _ := grpcerr.ExtractReasonCode(err); reason != tc.reason || !reflect.DeepEqual(out, tc.want) {
				t.Fatalf("rejected response=%+v error=%v", out, err)
			}
		})
	}
}

func TestGeminiGenerateRejectedContentReturnsOnlyUsage(t *testing.T) {
	const body = `{"candidates":[{"finishReason":"STOP","content":{"parts":[{"text":"[]","thoughtSignature":"private-signature"}]}}],"usageMetadata":{"promptTokenCount":20,"candidatesTokenCount":4}}`
	for _, tc := range []struct {
		field string
		req   TextRequest
	}{
		{"tool_calls", TextRequest{ToolChoice: &TextToolChoice{Mode: "required"}}},
		{"structured_output", TextRequest{StructuredOutput: &TextStructuredOutput{Mode: "json_object"}}},
	} {
		t.Run(tc.field, func(t *testing.T) {
			d := NewGeminiGenerateContentDialect()
			usage := &runtimev1.UsageStats{InputTokens: 20, OutputTokens: 4}
			reply, err := d.decodeSyncResponse([]byte(body), &tc.req, nil)
			if diag, ok := aidiagnostic.Extract(err); !ok || diag.Field != tc.field || !reflect.DeepEqual(reply, &TextResponse{Usage: usage}) {
				t.Fatalf("expected rejection with usage only: %v", err)
			}
			resp := &http.Response{Body: io.NopCloser(strings.NewReader("data: " + body + "\n\n"))}
			var deltas []TextStreamDelta
			err = d.decodeSSEStream(context.Background(), resp, &tc.req, nil, TextStreamEmitterFunc(func(delta TextStreamDelta) error {
				deltas = append(deltas, delta)
				return nil
			}))
			if diag, ok := aidiagnostic.Extract(err); !ok || diag.Field != tc.field || len(deltas) != 2 ||
				deltas[0].Usage != nil || deltas[0].FinishReason != 0 || !reflect.DeepEqual(deltas[1], TextStreamDelta{Usage: usage}) {
				t.Fatalf("expected a partial delivery, then usage only: %v (%d events)", err, len(deltas))
			}
		})
	}
}

func TestGeminiGenerateStreamSealsSignedCallInOrder(t *testing.T) {
	deltas, err := geminiStreamFixture(false,
		`{"candidates":[{"content":{"parts":[{"functionCall":{"name":"move","args":{"x":4}},"thoughtSignature":"first"},{"text":"after"}]}}]}`,
		`{"candidates":[{"content":{"parts":[{"functionCall":{"id":"second","name":"move","args":{}},"thoughtSignature":"last"}]},"finishReason":"STOP"}]}`,
	)
	if err != nil {
		t.Fatal(err)
	}
	if len(deltas) != 4 || deltas[1].TextDelta != "after" || deltas[3].FinishReason != runtimev1.FinishReason_FINISH_REASON_TOOL_CALL {
		t.Fatalf("out-of-order events: %+v", deltas)
	}
	for i, index := range []int{0, 2} {
		d := deltas[index]
		if !d.ToolCallCompleted || d.ToolCallIndex != i || d.ToolCallID != []string{"call_0", "second"}[i] ||
			d.ThoughtSignature != []string{"first", "last"}[i] || d.ToolCallArgumentsDelta != []string{`{"x":4}`, `{}`}[i] {
			t.Errorf("call %d: %+v", i, d)
		}
	}
}

func TestGeminiSignedFunctionCallReplayPreservesArguments(t *testing.T) {
	const args = `{"z":9007199254740993,"a":" 北京 "}`
	deltas, err := geminiStreamFixture(false,
		`{"candidates":[{"content":{"parts":[{"functionCall":{"name":"move","id":"signed","args":`+args+`},"thoughtSignature":"opaque"}]},"finishReason":"STOP"}]}`,
	)
	if err != nil || len(deltas) != 2 {
		t.Fatalf("decode: %v (%d events)", err, len(deltas))
	}
	d := deltas[0]
	req := &TextRequest{Messages: []TextMessage{
		{Role: TextMessageRoleUser, Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "move"}}},
		{Role: TextMessageRoleAssistant, Parts: []TextContentPart{{Kind: TextContentPartKindToolCall, ToolCall: &TextToolCall{
			Name: d.ToolCallName, ID: d.ToolCallID, ArgumentsJSON: d.ToolCallArgumentsDelta, ThoughtSignature: d.ThoughtSignature,
		}}}},
		{Role: TextMessageRoleTool, Parts: []TextContentPart{{Kind: TextContentPartKindToolResult,
			ToolResult: &TextToolResult{ToolCallID: d.ToolCallID, Name: d.ToolCallName, Content: `{"done":true}`}}}},
	}}
	target := DialectTarget{Provider: "gemini", ModelID: "gemini-4-neon", Endpoint: "https://private.invalid"}
	payload, _, err := NewGeminiGenerateContentDialect().buildPayload(context.Background(), target, req, nil)
	if err != nil {
		t.Fatal(err)
	}
	var wire struct {
		Contents []struct {
			Parts []geminiGenerateWirePart `json:"parts"`
		} `json:"contents"`
	}
	if err := json.Unmarshal(payload, &wire); err != nil {
		t.Fatal(err)
	}
	if len(wire.Contents) != 3 || len(wire.Contents[1].Parts) != 1 {
		t.Fatal("lost signed replay part")
	}
	p := wire.Contents[1].Parts[0]
	if p.ThoughtSignature != "opaque" || p.FunctionCall == nil || p.FunctionCall.ID != "signed" || p.FunctionCall.Name != "move" || string(p.FunctionCall.Args) != args {
		t.Fatalf("signed call changed during replay: %s", payload)
	}
}

func TestGeminiSyncDecodeAndReplayPreservesMultipleSignedTextParts(t *testing.T) {
	raw := []byte(`{"candidates":[{"content":{"parts":[{"text":"A","thoughtSignature":"sig-a"},{"text":"B","thoughtSignature":"sig-b"}]},"finishReason":"STOP"}]}`)
	d := NewGeminiGenerateContentDialect()
	resp, err := d.decodeSyncResponse(raw, &TextRequest{}, nil)
	if err != nil {
		t.Fatalf("decodeSyncResponse: %v", err)
	}
	if len(resp.OrderedParts) != 2 {
		t.Fatalf("expected 2 distinct signed text parts, got %d: %+v", len(resp.OrderedParts), resp.OrderedParts)
	}
	if resp.OrderedParts[0].Text != "A" || resp.OrderedParts[0].ThoughtSignature != "sig-a" ||
		resp.OrderedParts[1].Text != "B" || resp.OrderedParts[1].ThoughtSignature != "sig-b" {
		t.Fatalf("unexpected ordered parts: %+v", resp.OrderedParts)
	}
	req := &TextRequest{Messages: []TextMessage{
		{Role: TextMessageRoleUser, Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "start"}}},
		{Role: TextMessageRoleAssistant, Parts: resp.OrderedParts},
		{Role: TextMessageRoleUser, Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "follow up"}}},
	}}
	target := DialectTarget{Provider: "gemini", ModelID: "gemini-4-neon", Endpoint: "https://private.invalid"}
	payload, _, err := d.buildPayload(context.Background(), target, req, nil)
	if err != nil {
		t.Fatalf("buildPayload: %v", err)
	}
	var wire struct {
		Contents []struct {
			Parts []geminiGenerateWirePart `json:"parts"`
		} `json:"contents"`
	}
	if err := json.Unmarshal(payload, &wire); err != nil {
		t.Fatalf("unmarshal replay payload: %v", err)
	}
	if len(wire.Contents) != 3 || len(wire.Contents[1].Parts) != 2 {
		t.Fatalf("expected 2 replayed signed text parts, got payload: %s", payload)
	}
	p0, p1 := wire.Contents[1].Parts[0], wire.Contents[1].Parts[1]
	if p0.Thought || p0.Text != "A" || p0.ThoughtSignature != "sig-a" ||
		p1.Thought || p1.Text != "B" || p1.ThoughtSignature != "sig-b" {
		t.Fatalf("signed text parts altered on replay: %s", payload)
	}
}

func TestGeminiInteractionStreamAssemblesEachCompleteCall(t *testing.T) {
	deltas, err := geminiStreamFixture(true,
		`{"event_type":"step.start","index":0,"step":{"type":"thought","signature":"opaque-"}}`,
		`{"event_type":"step.delta","index":0,"delta":{"type":"thought_signature","signature":"suffix"}}`,
		`{"event_type":"step.stop","index":0}`,
		`{"event_type":"step.start","index":1,"step":{"type":"function_call","id":"one","name":"move","arguments":{"x":4}}}`,
		`{"event_type":"step.stop","index":1}`,
		`{"event_type":"step.start","index":2,"step":{"type":"function_call","id":"two","name":"move","arguments":{ }}}`,
		`{"event_type":"step.delta","index":2,"delta":{"type":"arguments_delta","arguments":"{\"city\":\"北"}}`,
		`{"event_type":"step.delta","index":2,"delta":{"type":"arguments_delta","arguments":"京\"}"}}`,
		`{"event_type":"step.stop","index":2}`,
		`{"event_type":"step.start","index":3,"step":{"type":"function_call","id":"three","name":"move","arguments":{}}}`,
		`{"event_type":"step.stop","index":3}`,
		`{"event_type":"interaction.completed","interaction":{"status":"requires_action"}}`,
	)
	if err != nil {
		t.Fatal(err)
	}
	var args [3]string
	var completed int
	var signature string
	for _, d := range deltas {
		if d.ReasoningBlock != nil {
			signature = d.ReasoningBlock.Signature
		}
		args[d.ToolCallIndex] += d.ToolCallArgumentsDelta
		if d.ToolCallCompleted {
			if signature != "opaque-suffix" || d.ToolCallIndex != completed {
				t.Fatalf("bad sequence: %+v", deltas)
			}
			completed++
		}
	}
	if completed != 3 || args != [3]string{`{"x":4}`, `{"city":"北京"}`, `{}`} {
		t.Fatalf("completed=%d arguments=%q", completed, args)
	}
}

func TestGeminiStreamNeverConfirmsIncompleteCalls(t *testing.T) {
	const start = `{"event_type":"step.start","index":1,"step":{"type":"function_call","id":"f","name":"move"}}`
	const stop = `{"event_type":"step.stop","index":1}`
	const end = `{"event_type":"interaction.completed","interaction":{"status":"completed"}}`
	for _, tc := range []struct {
		name         string
		interactions bool
		events       []string
	}{
		{"native EOF", false, []string{`{"candidates":[{"content":{"parts":[{"functionCall":{"name":"move","args":{}}}]}}]}`}},
		{"malformed native call", false, []string{`{"candidates":[{"finishReason":"MALFORMED_FUNCTION_CALL"}]}`}},
		{"native fragment", false, []string{`{"candidates":[{"content":{"parts":[{"functionCall":{"name":"move","willContinue":true}}]},"finishReason":"STOP"}]}`}},
		{"native partial without arguments", false, []string{`{"candidates":[{"content":{"parts":[{"functionCall":{"name":"move","partialArgs":[{}]}}]},"finishReason":"STOP"}]}`}},
		{"missing step stop", true, []string{start, end}},
		{"missing interaction terminal", true, []string{start, stop}},
		{"unknown fragment", true, []string{start, `{"event_type":"step.delta","delta":{"type":"unrecognized"}}`, stop, end}},
		{"whitespace fragment", true, []string{start, `{"event_type":"step.delta","delta":{"type":"arguments_delta","arguments":" "}}`, stop, end}},
		{"misdirected arguments", true, []string{start, `{"event_type":"step.delta","index":2,"delta":{"type":"arguments_delta","arguments":"{}"}}`, stop, end}},
		{"orphan arguments", true, []string{`{"event_type":"step.delta","delta":{"type":"arguments_delta","arguments":"{}"}}`, end}},
		{"truncated arguments", true, []string{start, `{"event_type":"step.delta","index":1,"delta":{"type":"arguments_delta","arguments":"{"}}`, stop, end}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			deltas, err := geminiStreamFixture(tc.interactions, tc.events...)
			if diag, ok := aidiagnostic.Extract(err); !ok || diag.Layer != aidiagnostic.WireDecode {
				t.Fatalf("missing decode failure: %v", err)
			}
			for _, d := range deltas {
				if d.FinishReason != runtimev1.FinishReason_FINISH_REASON_UNSPECIFIED {
					t.Fatalf("false terminal: %+v", d)
				}
			}
		})
	}
}

func TestGeminiInteractionsNonObjectToolArgumentsReturnToolCallInvalid(t *testing.T) {
	_, err := geminiStreamFixture(true,
		`{"event_type":"step.start","index":1,"step":{"type":"function_call","id":"f1","name":"move","arguments":["secret"]}}`,
		`{"event_type":"step.stop","index":1}`,
		`{"event_type":"interaction.completed","interaction":{"status":"completed"}}`,
	)
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_TOOL_CALL_INVALID {
		t.Fatalf("interactions non-object tool arguments reason = %v, want AI_TOOL_CALL_INVALID", err)
	}
	if strings.Contains(err.Error(), "secret") {
		t.Fatalf("error leaked tool argument content: %v", err)
	}
}
