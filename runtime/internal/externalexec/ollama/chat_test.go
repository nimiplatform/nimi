package ollama

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
)

func TestExecuteText_MultiTurnToolsAndSynthesizedIDs(t *testing.T) {
	tools := []externalexec.TextToolDefinition{
		{
			Name:                 "get_weather",
			Description:          "Get current weather for a city",
			ParametersJSONSchema: json.RawMessage(`{"type":"object","properties":{"city":{"type":"string"}},"required":["city"]}`),
		},
		{
			Name:                 "get_time",
			Description:          "Get current local time for a timezone",
			ParametersJSONSchema: json.RawMessage(`{"type":"object","properties":{"tz":{"type":"string"}},"required":["tz"]}`),
		},
	}

	t.Run("multi-turn sync and stream synthesize non-colliding call_<turn>_<index> IDs and replay role=tool", func(t *testing.T) {
		var turn atomic.Int32
		var capturedWire []map[string]any

		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/api/chat" || r.Method != http.MethodPost {
				http.NotFound(w, r)
				return
			}
			body, _ := io.ReadAll(r.Body)
			var reqMap map[string]any
			if err := json.Unmarshal(body, &reqMap); err != nil {
				t.Errorf("decode request: %v", err)
			}
			capturedWire = append(capturedWire, reqMap)

			step := turn.Add(1)
			switch step {
			case 1:
				// Turn 0 (sync): upstream omits id on both tool calls -> call_0_0, call_0_1
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(`{
					"model": "qwen3:8b",
					"message": {
						"role": "assistant",
						"content": "",
						"tool_calls": [
							{"function": {"name": "get_weather", "arguments": {"city": "Tokyo"}}},
							{"function": {"name": "get_time", "arguments": "{\"tz\":\"Asia/Tokyo\"}"}}
						]
					},
					"done": true,
					"done_reason": "stop"
				}`))
			case 2:
				// Turn 1 (sync): upstream omits id again -> must synthesize call_1_0 (NO collision with call_0_0!)
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(`{
					"model": "qwen3:8b",
					"message": {
						"role": "assistant",
						"content": "",
						"tool_calls": [
							{"function": {"name": "get_weather", "arguments": {"city": "Osaka"}}}
						]
					},
					"done": true,
					"done_reason": "tool_calls"
				}`))
			case 3:
				// Turn 2 (stream): upstream streams tool call across NDJSON frames without id -> call_2_0
				w.Header().Set("Content-Type", "application/x-ndjson")
				flusher, _ := w.(http.Flusher)
				frames := []string{
					`{"model":"qwen3:8b","message":{"role":"assistant","content":"","tool_calls":[{"function":{"name":"get_time","arguments":{"tz":"UTC"}}}]},"done":false}`,
					`{"model":"qwen3:8b","message":{"role":"assistant","content":""},"done":true,"done_reason":"stop"}`,
				}
				for _, f := range frames {
					_, _ = fmt.Fprintln(w, f)
					if flusher != nil {
						flusher.Flush()
					}
				}
			default:
				http.Error(w, "unexpected turn", http.StatusBadRequest)
			}
		}))
		defer srv.Close()

		adapter := NewAdapter()
		ep := testEndpoint(srv.URL)

		// --- Turn 0 (sync) ---
		out0, err := adapter.ExecuteTextSync(context.Background(), ep, &externalexec.TextCapture{
			ModelName: "qwen3:8b",
			Messages:  []externalexec.TextMessage{{Role: "user", Content: "Weather and time in Tokyo?"}},
			Tools:     tools,
		})
		if err != nil {
			t.Fatalf("turn 0 ExecuteTextSync: %v", err)
		}
		if out0.FinishReason != runtimev1.FinishReason_FINISH_REASON_TOOL_CALL {
			t.Fatalf("turn 0 FinishReason = %v, want FINISH_REASON_TOOL_CALL", out0.FinishReason)
		}
		if len(out0.ToolCalls) != 2 {
			t.Fatalf("turn 0 ToolCalls len = %d, want 2: %+v", len(out0.ToolCalls), out0.ToolCalls)
		}
		if out0.ToolCalls[0].ID != "call_0_0" || out0.ToolCalls[0].Name != "get_weather" || out0.ToolCalls[0].ArgumentsJSON != `{"city":"Tokyo"}` {
			t.Fatalf("turn 0 call[0] = %+v", out0.ToolCalls[0])
		}
		if out0.ToolCalls[1].ID != "call_0_1" || out0.ToolCalls[1].Name != "get_time" || out0.ToolCalls[1].ArgumentsJSON != `{"tz":"Asia/Tokyo"}` {
			t.Fatalf("turn 0 call[1] = %+v", out0.ToolCalls[1])
		}

		// Verify wire tools encoding on Turn 0.
		wireTools, ok := capturedWire[0]["tools"].([]any)
		if !ok || len(wireTools) != 2 {
			t.Fatalf("wire tools = %#v, want 2 tools", capturedWire[0]["tools"])
		}

		// --- Turn 1 (sync): replay assistant tool_calls + role="tool" results ---
		turn1Messages := []externalexec.TextMessage{
			{Role: "user", Content: "Weather and time in Tokyo?"},
			{Role: "assistant", Content: "", ToolCalls: out0.ToolCalls},
			// Intentionally omit ToolName on first tool result to verify automatic resolution via ToolCallID.
			{Role: "tool", ToolCallID: "call_0_0", Content: `{"temp_c":22}`},
			{Role: "tool", ToolCallID: "call_0_1", ToolName: "get_time", Content: `{"time":"14:00"}`},
		}
		out1, err := adapter.ExecuteTextSync(context.Background(), ep, &externalexec.TextCapture{
			ModelName: "qwen3:8b",
			Messages:  turn1Messages,
			Tools:     tools,
		})
		if err != nil {
			t.Fatalf("turn 1 ExecuteTextSync: %v", err)
		}
		if len(out1.ToolCalls) != 1 {
			t.Fatalf("turn 1 ToolCalls len = %d, want 1", len(out1.ToolCalls))
		}
		if out1.ToolCalls[0].ID != "call_1_0" {
			t.Fatalf("turn 1 synthesized ID = %q, want call_1_0 (must not collide with call_0_0)", out1.ToolCalls[0].ID)
		}

		// Verify wire replay shape: assistant arguments encoded as JSON object and role="tool" resolved tool_name.
		wireMsgs1 := capturedWire[1]["messages"].([]any)
		assistantWire := wireMsgs1[1].(map[string]any)
		replayedCalls := assistantWire["tool_calls"].([]any)
		firstCallFn := replayedCalls[0].(map[string]any)["function"].(map[string]any)
		if argsObj, ok := firstCallFn["arguments"].(map[string]any); !ok || argsObj["city"] != "Tokyo" {
			t.Fatalf("replayed assistant tool_calls[0].function.arguments must be JSON object, got %#v", firstCallFn["arguments"])
		}
		toolWire0 := wireMsgs1[2].(map[string]any)
		if toolWire0["role"] != "tool" || toolWire0["tool_call_id"] != "call_0_0" || toolWire0["tool_name"] != "get_weather" {
			t.Fatalf("replayed tool[0] = %#v, want role=tool tool_call_id=call_0_0 tool_name=get_weather", toolWire0)
		}

		// --- Turn 2 (stream): replay Turn 1 + tool result -> must synthesize call_2_0 ---
		turn2Messages := append(append([]externalexec.TextMessage(nil), turn1Messages...),
			externalexec.TextMessage{Role: "assistant", ToolCalls: out1.ToolCalls},
			externalexec.TextMessage{Role: "tool", ToolCallID: "call_1_0", Content: `{"temp_c":24}`},
		)
		var streamedCalls []externalexec.TextToolCall
		out2, err := adapter.ExecuteTextStream(context.Background(), ep, &externalexec.TextCapture{
			ModelName: "qwen3:8b",
			Messages:  turn2Messages,
			Tools:     tools,
		}, func(d externalexec.TextDelta) error {
			streamedCalls = append(streamedCalls, d.ToolCalls...)
			return nil
		})
		if err != nil {
			t.Fatalf("turn 2 ExecuteTextStream: %v", err)
		}
		if out2.FinishReason != runtimev1.FinishReason_FINISH_REASON_TOOL_CALL {
			t.Fatalf("turn 2 FinishReason = %v, want FINISH_REASON_TOOL_CALL", out2.FinishReason)
		}
		if len(streamedCalls) != 1 || streamedCalls[0].ID != "call_2_0" || len(out2.ToolCalls) != 1 || out2.ToolCalls[0].ID != "call_2_0" {
			t.Fatalf("turn 2 streamed=%+v outcome=%+v, want call_2_0", streamedCalls, out2.ToolCalls)
		}
	})

	t.Run("rejects malformed/undeclared tool calls at REJECTION_LAYER_WIRE_DECODE and forced tool_choice at DIALECT_SURFACE", func(t *testing.T) {
		var bodyResp atomic.Value
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(bodyResp.Load().(string)))
		}))
		defer srv.Close()

		adapter := NewAdapter()
		ep := testEndpoint(srv.URL)

		// Forced tool_choice ("required" / "tool") must fail pre-dispatch at DialectSurface.
		for _, mode := range []string{"required", "tool"} {
			_, err := adapter.ExecuteTextSync(context.Background(), ep, &externalexec.TextCapture{
				ModelName:  "qwen3:8b",
				Messages:   []externalexec.TextMessage{{Role: "user", Content: "hi"}},
				Tools:      tools,
				ToolChoice: &externalexec.TextToolChoice{Mode: mode, ToolName: "get_weather"},
			})
			if err == nil {
				t.Fatalf("expected error for unsupported tool_choice=%s", mode)
			}
			diag, ok := aidiagnostic.Extract(err)
			if !ok || diag.Layer != aidiagnostic.DialectSurface || diag.Field != "tool_choice" {
				t.Fatalf("tool_choice=%s diag = %+v (ok=%v), want DialectSurface/tool_choice", mode, diag, ok)
			}
		}

		badResponses := []struct {
			name string
			body string
			cap  *externalexec.TextCapture
		}{
			{
				name: "empty function name",
				body: `{"model":"qwen3:8b","message":{"role":"assistant","content":"","tool_calls":[{"function":{"name":"   ","arguments":{"city":"Tokyo"}}}]},"done":true}`,
				cap:  &externalexec.TextCapture{ModelName: "qwen3:8b", Messages: []externalexec.TextMessage{{Role: "user", Content: "hi"}}, Tools: tools},
			},
			{
				name: "undeclared function name",
				body: `{"model":"qwen3:8b","message":{"role":"assistant","content":"","tool_calls":[{"function":{"name":"shell_exec","arguments":{"cmd":"id"}}}]},"done":true}`,
				cap:  &externalexec.TextCapture{ModelName: "qwen3:8b", Messages: []externalexec.TextMessage{{Role: "user", Content: "hi"}}, Tools: tools},
			},
			{
				name: "truncated stringified JSON arguments",
				body: `{"model":"qwen3:8b","message":{"role":"assistant","content":"","tool_calls":[{"function":{"name":"get_weather","arguments":"{\"city\":"}}]},"done":true}`,
				cap:  &externalexec.TextCapture{ModelName: "qwen3:8b", Messages: []externalexec.TextMessage{{Role: "user", Content: "hi"}}, Tools: tools},
			},
			{
				name: "non-object array arguments",
				body: `{"model":"qwen3:8b","message":{"role":"assistant","content":"","tool_calls":[{"function":{"name":"get_weather","arguments":["Tokyo"]}}]},"done":true}`,
				cap:  &externalexec.TextCapture{ModelName: "qwen3:8b", Messages: []externalexec.TextMessage{{Role: "user", Content: "hi"}}, Tools: tools},
			},
			{
				name: "unexpected tool_calls when tool_choice=none",
				body: `{"model":"qwen3:8b","message":{"role":"assistant","content":"","tool_calls":[{"function":{"name":"get_weather","arguments":{"city":"Tokyo"}}}]},"done":true}`,
				cap: &externalexec.TextCapture{
					ModelName:  "qwen3:8b",
					Messages:   []externalexec.TextMessage{{Role: "user", Content: "hi"}},
					Tools:      tools,
					ToolChoice: &externalexec.TextToolChoice{Mode: "none"},
				},
			},
		}

		for _, tc := range badResponses {
			t.Run(tc.name, func(t *testing.T) {
				bodyResp.Store(tc.body)
				_, err := adapter.ExecuteTextSync(context.Background(), ep, tc.cap)
				if err == nil {
					t.Fatalf("expected wire decode error for %s", tc.name)
				}
				diag, ok := aidiagnostic.Extract(err)
				if !ok || diag.Layer != aidiagnostic.WireDecode || diag.Dialect != "ollama.chat" {
					t.Fatalf("%s: diagnostic = %+v (ok=%v), want WireDecode/ollama.chat", tc.name, diag, ok)
				}
				if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_OUTPUT_INVALID {
					t.Fatalf("%s: reason = %v, want AI_OUTPUT_INVALID", tc.name, reason)
				}
			})
		}
	})
}

func TestExecuteText_ThinkingControlHiddenAndVisible(t *testing.T) {
	var lastReqRaw atomic.Value
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		lastReqRaw.Store(string(raw))
		var req ollamaChatRequest
		_ = json.Unmarshal(raw, &req)
		if req.Stream {
			w.Header().Set("Content-Type", "application/x-ndjson")
			_, _ = fmt.Fprintln(w, `{"model":"qwen3:8b","message":{"role":"assistant","content":"","thinking":"Step 1: "},"done":false}`)
			_, _ = fmt.Fprintln(w, `{"model":"qwen3:8b","message":{"role":"assistant","content":"","thinking":"secret chain."},"done":false}`)
			_, _ = fmt.Fprintln(w, `{"model":"qwen3:8b","message":{"role":"assistant","content":"42"},"done":true,"done_reason":"stop"}`)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"model":"qwen3:8b","message":{"role":"assistant","content":"42","thinking":"secret sync chain."},"done":true,"done_reason":"stop"}`))
	}))
	defer srv.Close()

	adapter := NewAdapter()
	ep := testEndpoint(srv.URL)

	t.Run("hidden mode sends think=true but NEVER leaks raw thinking in sync or stream", func(t *testing.T) {
		cap := &externalexec.TextCapture{
			ModelName: "qwen3:8b",
			Messages:  []externalexec.TextMessage{{Role: "user", Content: "Answer?"}},
			Reasoning: &externalexec.TextReasoningOptions{Mode: "on", Presentation: "hidden"},
		}
		syncOut, err := adapter.ExecuteTextSync(context.Background(), ep, cap)
		if err != nil {
			t.Fatalf("ExecuteTextSync(hidden): %v", err)
		}
		if !strings.Contains(lastReqRaw.Load().(string), `"think":true`) {
			t.Fatalf("wire request must carry \"think\":true, got %s", lastReqRaw.Load().(string))
		}
		if syncOut.ReasoningText != "" {
			t.Fatalf("hidden sync leaked ReasoningText = %q", syncOut.ReasoningText)
		}
		if encoded, _ := json.Marshal(syncOut); strings.Contains(string(encoded), "secret sync chain.") {
			t.Fatalf("hidden sync outcome leaked raw thinking: %s", encoded)
		}

		var privateHits int
		var deltas []externalexec.TextDelta
		streamOut, err := adapter.ExecuteTextStream(context.Background(), ep, cap, func(d externalexec.TextDelta) error {
			deltas = append(deltas, d)
			if d.PrivateActivity {
				privateHits++
			}
			if d.ReasoningText != "" {
				t.Errorf("hidden stream leaked delta ReasoningText = %q", d.ReasoningText)
			}
			return nil
		})
		if err != nil {
			t.Fatalf("ExecuteTextStream(hidden): %v", err)
		}
		if privateHits != 2 {
			t.Fatalf("expected 2 PrivateActivity deltas for hidden thinking, got %d (%+v)", privateHits, deltas)
		}
		if streamOut.ReasoningText != "" || streamOut.Text != "42" {
			t.Fatalf("unexpected hidden stream outcome: %+v", streamOut)
		}
	})

	t.Run("visible mode exposes thinking in sync and stream and supports effort levels", func(t *testing.T) {
		cap := &externalexec.TextCapture{
			ModelName: "qwen3:8b",
			Messages:  []externalexec.TextMessage{{Role: "user", Content: "Answer?"}},
			Reasoning: &externalexec.TextReasoningOptions{Mode: "on", Effort: "high", Presentation: "summary"},
		}
		syncOut, err := adapter.ExecuteTextSync(context.Background(), ep, cap)
		if err != nil {
			t.Fatalf("ExecuteTextSync(visible): %v", err)
		}
		if !strings.Contains(lastReqRaw.Load().(string), `"think":"high"`) {
			t.Fatalf("wire request must carry \"think\":\"high\", got %s", lastReqRaw.Load().(string))
		}
		if syncOut.ReasoningText != "secret sync chain." || syncOut.Text != "42" {
			t.Fatalf("visible sync outcome = %+v", syncOut)
		}

		var reasoningChunks []string
		streamOut, err := adapter.ExecuteTextStream(context.Background(), ep, cap, func(d externalexec.TextDelta) error {
			if d.PrivateActivity {
				t.Errorf("visible stream should not mark PrivateActivity=true")
			}
			if d.ReasoningText != "" {
				reasoningChunks = append(reasoningChunks, d.ReasoningText)
			}
			return nil
		})
		if err != nil {
			t.Fatalf("ExecuteTextStream(visible): %v", err)
		}
		if !slices.Equal(reasoningChunks, []string{"Step 1: ", "secret chain."}) {
			t.Fatalf("visible reasoning deltas = %v", reasoningChunks)
		}
		if streamOut.ReasoningText != "Step 1: secret chain." || streamOut.Text != "42" {
			t.Fatalf("visible stream outcome = %+v", streamOut)
		}
	})

	t.Run("disabled mode explicitly encodes think=false on wire", func(t *testing.T) {
		_, err := adapter.ExecuteTextSync(context.Background(), ep, &externalexec.TextCapture{
			ModelName: "qwen3:8b",
			Messages:  []externalexec.TextMessage{{Role: "user", Content: "Fast answer"}},
			Reasoning: &externalexec.TextReasoningOptions{Mode: "off"},
		})
		if err != nil {
			t.Fatalf("ExecuteTextSync(off): %v", err)
		}
		if !strings.Contains(lastReqRaw.Load().(string), `"think":false`) {
			t.Fatalf("disabled mode must explicitly send \"think\":false, got %s", lastReqRaw.Load().(string))
		}
	})
}

func TestExecuteText_VisionBase64Images(t *testing.T) {
	imgA := []byte{0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x01, 0x02}
	imgB := []byte{0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10}

	var capturedReq ollamaChatRequest
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewDecoder(r.Body).Decode(&capturedReq)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"model":"qwen3-vl:8b","message":{"role":"assistant","content":"Two images observed."},"done":true,"done_reason":"stop"}`))
	}))
	defer srv.Close()

	adapter := NewAdapter()
	ep := testEndpoint(srv.URL)

	out, err := adapter.ExecuteTextSync(context.Background(), ep, &externalexec.TextCapture{
		ModelName: "qwen3-vl:8b",
		Messages: []externalexec.TextMessage{
			{
				Role:    "user",
				Content: "Compare both images",
				Images:  [][]byte{imgA, imgB},
			},
		},
	})
	if err != nil {
		t.Fatalf("ExecuteTextSync(vision): %v", err)
	}
	if out.Text != "Two images observed." {
		t.Fatalf("Text = %q", out.Text)
	}
	wantImages := []string{
		base64.StdEncoding.EncodeToString(imgA),
		base64.StdEncoding.EncodeToString(imgB),
	}
	if len(capturedReq.Messages) != 1 || !slices.Equal(capturedReq.Messages[0].Images, wantImages) {
		t.Fatalf("wire images = %v, want %v", capturedReq.Messages[0].Images, wantImages)
	}
	for _, encoded := range capturedReq.Messages[0].Images {
		if strings.HasPrefix(encoded, "data:") {
			t.Fatalf("Ollama wire images must be raw base64 without data URI prefix, got %q", encoded)
		}
	}

	// System/assistant messages cannot carry images.
	if _, err := adapter.ExecuteTextSync(context.Background(), ep, &externalexec.TextCapture{
		ModelName: "qwen3-vl:8b",
		Messages:  []externalexec.TextMessage{{Role: "assistant", Content: "hi", Images: [][]byte{imgA}}},
	}); err == nil {
		t.Fatalf("expected error for images on assistant role")
	}
}

func TestExecuteText_StrictFormatAndJSONSchemaValidation(t *testing.T) {
	const personSchema = `{
		"type": "object",
		"properties": {
			"name": {"type": "string", "minLength": 1},
			"age": {"type": "integer", "minimum": 0}
		},
		"required": ["name", "age"],
		"additionalProperties": false
	}`

	var syncPayload atomic.Value
	var streamFrames atomic.Value

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req ollamaChatRequest
		_ = json.NewDecoder(r.Body).Decode(&req)
		if req.Stream {
			w.Header().Set("Content-Type", "application/x-ndjson")
			for _, line := range streamFrames.Load().([]string) {
				_, _ = fmt.Fprintln(w, line)
			}
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(syncPayload.Load().(string)))
	}))
	defer srv.Close()

	adapter := NewAdapter()
	ep := testEndpoint(srv.URL)

	schemaCap := &externalexec.TextCapture{
		ModelName:      "qwen3:8b",
		Messages:       []externalexec.TextMessage{{Role: "user", Content: "Return Ada, 36"}},
		ResponseFormat: "json_schema",
		JSONSchema:     personSchema,
	}

	t.Run("valid JSON matching schema passes sync and stream", func(t *testing.T) {
		syncPayload.Store(`{"model":"qwen3:8b","message":{"role":"assistant","content":"{\"name\":\"Ada\",\"age\":36}"},"done":true,"done_reason":"stop"}`)
		out, err := adapter.ExecuteTextSync(context.Background(), ep, schemaCap)
		if err != nil {
			t.Fatalf("sync valid json_schema: %v", err)
		}
		if out.Text != `{"name":"Ada","age":36}` {
			t.Fatalf("unexpected text: %q", out.Text)
		}

		streamFrames.Store([]string{
			`{"model":"qwen3:8b","message":{"role":"assistant","content":"{\"name\":\"Ada\","},"done":false}`,
			`{"model":"qwen3:8b","message":{"role":"assistant","content":"\"age\":36}"},"done":true,"done_reason":"stop"}`,
		})
		streamOut, err := adapter.ExecuteTextStream(context.Background(), ep, schemaCap, nil)
		if err != nil {
			t.Fatalf("stream valid json_schema: %v", err)
		}
		if streamOut.Text != `{"name":"Ada","age":36}` {
			t.Fatalf("unexpected stream text: %q", streamOut.Text)
		}
	})

	t.Run("schema violation fails with REJECTION_LAYER_WIRE_DECODE in sync and stream", func(t *testing.T) {
		violationCases := []struct {
			name    string
			content string
		}{
			{name: "missing required property", content: `{"name":"Ada"}`},
			{name: "wrong type string for integer age", content: `{"name":"Ada","age":"thirty-six"}`},
			{name: "additionalProperties violation", content: `{"name":"Ada","age":36,"extra":true}`},
			{name: "plain non-JSON prose", content: `Here is the JSON: {"name":"Ada","age":36}`},
			{name: "trailing garbage after JSON", content: `{"name":"Ada","age":36} trailing`},
		}

		for _, tc := range violationCases {
			t.Run("sync_"+tc.name, func(t *testing.T) {
				encodedContent, _ := json.Marshal(tc.content)
				syncPayload.Store(`{"model":"qwen3:8b","message":{"role":"assistant","content":` + string(encodedContent) + `},"done":true,"done_reason":"stop"}`)
				_, err := adapter.ExecuteTextSync(context.Background(), ep, schemaCap)
				if err == nil {
					t.Fatalf("expected schema validation failure for %s", tc.name)
				}
				if !errors.Is(err, ErrInvalidResponse) {
					t.Fatalf("expected ErrInvalidResponse, got %v", err)
				}
				diag, ok := aidiagnostic.Extract(err)
				if !ok || diag.Layer != aidiagnostic.WireDecode || diag.Dialect != "ollama.chat" || diag.Field != "format" {
					t.Fatalf("diagnostic = %+v (ok=%v), want WireDecode/ollama.chat/format", diag, ok)
				}
				if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_OUTPUT_INVALID {
					t.Fatalf("reason = %v, want AI_OUTPUT_INVALID", reason)
				}
			})

			t.Run("stream_"+tc.name, func(t *testing.T) {
				encodedContent, _ := json.Marshal(tc.content)
				streamFrames.Store([]string{
					`{"model":"qwen3:8b","message":{"role":"assistant","content":` + string(encodedContent) + `},"done":true,"done_reason":"stop"}`,
				})
				_, err := adapter.ExecuteTextStream(context.Background(), ep, schemaCap, nil)
				if err == nil {
					t.Fatalf("expected streaming schema validation failure for %s", tc.name)
				}
				diag, ok := aidiagnostic.Extract(err)
				if !ok || diag.Layer != aidiagnostic.WireDecode || diag.Dialect != "ollama.chat" || diag.Field != "format" {
					t.Fatalf("stream diagnostic = %+v (ok=%v), want WireDecode/ollama.chat/format", diag, ok)
				}
				if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_OUTPUT_INVALID {
					t.Fatalf("reason = %v, want AI_OUTPUT_INVALID", reason)
				}
			})
		}
	})

	t.Run("json_object rejects JSON array and invalid remote $ref schema fails pre-dispatch", func(t *testing.T) {
		syncPayload.Store(`{"model":"qwen3:8b","message":{"role":"assistant","content":"[1, 2, 3]"},"done":true,"done_reason":"stop"}`)
		_, err := adapter.ExecuteTextSync(context.Background(), ep, &externalexec.TextCapture{
			ModelName:      "qwen3:8b",
			Messages:       []externalexec.TextMessage{{Role: "user", Content: "return obj"}},
			ResponseFormat: "json_object",
		})
		if err == nil {
			t.Fatalf("expected json_object to reject array payload")
		}
		diag, ok := aidiagnostic.Extract(err)
		if !ok || diag.Layer != aidiagnostic.WireDecode || diag.Field != "format" {
			t.Fatalf("json_object array diagnostic = %+v (ok=%v), want WireDecode/format", diag, ok)
		}

		// Remote $ref schema must fail pre-dispatch without network fetch.
		_, err = adapter.ExecuteTextSync(context.Background(), ep, &externalexec.TextCapture{
			ModelName:      "qwen3:8b",
			Messages:       []externalexec.TextMessage{{Role: "user", Content: "hi"}},
			ResponseFormat: "json_schema",
			JSONSchema:     `{"$ref":"https://evil.example.com/schema.json"}`,
		})
		if err == nil {
			t.Fatalf("expected remote $ref schema to fail compilation pre-dispatch")
		}
		if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_INPUT_INVALID {
			t.Fatalf("reason = %v, want AI_INPUT_INVALID", reason)
		}
	})
}

func TestExecuteTextStreamRejectsDuplicateToolCallIDAcrossFrames(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/x-ndjson")
		_, _ = fmt.Fprintln(w, `{"model":"qwen3:8b","message":{"role":"assistant","content":"","tool_calls":[{"id":"dup-call-1","function":{"name":"lookup","arguments":{"q":"a"}}}]},"done":false}`)
		_, _ = fmt.Fprintln(w, `{"model":"qwen3:8b","message":{"role":"assistant","content":"","tool_calls":[{"id":"dup-call-1","function":{"name":"lookup","arguments":{"q":"b"}}}]},"done":true,"done_reason":"stop"}`)
	}))
	defer srv.Close()

	adapter := NewAdapter()
	ep := testEndpoint(srv.URL)
	_, err := adapter.ExecuteTextStream(context.Background(), ep, &externalexec.TextCapture{
		ModelName: "qwen3:8b",
		Messages:  []externalexec.TextMessage{{Role: "user", Content: "lookup both"}},
		Tools: []externalexec.TextToolDefinition{{
			Name:                 "lookup",
			ParametersJSONSchema: json.RawMessage(`{"type":"object","properties":{"q":{"type":"string"}}}`),
		}},
	}, func(externalexec.TextDelta) error { return nil })
	if err == nil {
		t.Fatal("expected duplicate tool call ID across separate NDJSON frames to be rejected")
	}
	diag, ok := aidiagnostic.Extract(err)
	if !ok || diag.Layer != aidiagnostic.WireDecode || diag.Dialect != "ollama.chat" {
		t.Fatalf("cross-frame duplicate tool call diagnostic = %+v (ok=%v), want WireDecode/ollama.chat", diag, ok)
	}
	if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_OUTPUT_INVALID {
		t.Fatalf("cross-frame duplicate tool call reason = %v, want AI_OUTPUT_INVALID", reason)
	}
}
