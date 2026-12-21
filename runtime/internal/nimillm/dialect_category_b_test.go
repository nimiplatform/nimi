package nimillm

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
)

// ---------------------------------------------------------------------------
// Category B (from deleted capabilitydriver/cloud_embed_test.go:58-98):
// HTTP status -> ReasonCode normalization & malformed vector count/shape rejection
// on OpenAIEmbeddingsDialect.
// ---------------------------------------------------------------------------

func TestCloudCategoryBOpenAIEmbeddingsHTTPStatusReasonNormalization(t *testing.T) {
	d := NewOpenAIEmbeddingsDialect()
	ctx := cloudLoopbackCtx()

	cases := []struct {
		status    int
		reason    runtimev1.ReasonCode
		retryable bool
	}{
		{http.StatusUnauthorized, runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED, false},
		{http.StatusTooManyRequests, runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED, true},
		{http.StatusNotFound, runtimev1.ReasonCode_AI_MODEL_NOT_FOUND, false},
		{http.StatusBadRequest, runtimev1.ReasonCode_AI_INPUT_INVALID, false},
		{http.StatusGatewayTimeout, runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT, true},
		{http.StatusInternalServerError, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, true},
	}

	for _, tc := range cases {
		t.Run(fmt.Sprintf("HTTP_%d", tc.status), func(t *testing.T) {
			// Direct NormalizeError check.
			direct := d.NormalizeError(tc.status, []byte(`{"error":{"message":"upstream failure"}}`), http.Header{"Content-Type": []string{"application/json"}})
			if direct == nil || direct.ReasonCode != tc.reason || direct.Diagnostic.Layer != aidiagnostic.UpstreamOrEngine || direct.Diagnostic.Retryable != tc.retryable {
				t.Fatalf("NormalizeError(%d) = %+v, want reason=%v retryable=%v layer=UpstreamOrEngine", tc.status, direct, tc.reason, tc.retryable)
			}

			// End-to-end HTTP transport check through OpenAIEmbeddingsDialect.Embed.
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(tc.status)
				_, _ = w.Write([]byte(`{"error":{"message":"upstream failure"}}`))
			}))
			defer srv.Close()

			_, err := d.Embed(ctx, DialectTarget{
				Provider:      "openai",
				ModelID:       "text-embedding-3-small",
				Endpoint:      srv.URL,
				APIKey:        "sk-test",
				AllowLoopback: true,
			}, &EmbedRequest{Texts: []string{"hello"}}, nil)
			if err == nil {
				t.Fatalf("HTTP %d unexpectedly succeeded", tc.status)
			}
			diagErr, ok := aidiagnostic.FromError(err)
			if !ok || diagErr.ReasonCode != tc.reason || diagErr.Diagnostic.Layer != aidiagnostic.UpstreamOrEngine || diagErr.Diagnostic.Retryable != tc.retryable {
				t.Fatalf("Embed HTTP %d diag = %+v (ok=%v), want reason=%v retryable=%v", tc.status, diagErr, ok, tc.reason, tc.retryable)
			}
			if reason, hasReason := grpcerr.ExtractReasonCode(err); !hasReason || reason != tc.reason {
				t.Fatalf("ExtractReasonCode(HTTP %d) = (%v, %v), want %v", tc.status, reason, hasReason, tc.reason)
			}
		})
	}
}

func TestCloudCategoryBOpenAIEmbeddingsRejectsMalformedVectorOutputsAndInvalidOptions(t *testing.T) {
	d := NewOpenAIEmbeddingsDialect()
	ctx := cloudLoopbackCtx()

	var hits atomic.Int32
	responseBody := ""
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, responseBody)
	}))
	defer srv.Close()

	target := DialectTarget{
		Provider:      "openai",
		ModelID:       "text-embedding-3-small",
		Endpoint:      srv.URL,
		APIKey:        "sk-test",
		AllowLoopback: true,
	}

	// Pre-send rejections must never reach the upstream server.
	zeroDim := int32(0)
	if _, err := d.Embed(ctx, target, &EmbedRequest{Texts: []string{"one"}, Dimensions: &zeroDim}, nil); err == nil {
		t.Fatal("zero dimensions accepted")
	} else {
		assertDiagnosticLayer(t, err, aidiagnostic.CustodyOrInput, "dimensions")
	}
	if _, err := d.Embed(ctx, target, &EmbedRequest{Texts: []string{"one"}, Truncate: "END"}, nil); err == nil {
		t.Fatal("unsupported truncate option accepted")
	} else {
		assertDiagnosticLayer(t, err, aidiagnostic.DialectSurface, "truncate")
	}
	if hits.Load() != 0 {
		t.Fatalf("pre-send rejected embedding options reached upstream (%d hits)", hits.Load())
	}

	// Valid multi-input out-of-order response succeeds, preserves order, and keeps absent Usage nil.
	responseBody = `{"data":[{"index":1,"embedding":[0.3,0.4]},{"index":0,"embedding":[0.1,0.2]}]}`
	res, err := d.Embed(ctx, target, &EmbedRequest{Texts: []string{"one", "two"}}, nil)
	if err != nil || len(res.Vectors) != 2 || res.Dimension != 2 || res.Vectors[0][0] != 0.1 || res.Vectors[1][1] != 0.4 || res.Usage != nil {
		t.Fatalf("valid multi-input embed failed: res=%+v err=%v", res, err)
	}

	// Malformed vector count mismatch and malformed vector payloads MUST fail closed with WireDecode.
	dim4 := int32(4)
	malformed := []struct {
		name      string
		req       *EmbedRequest
		payload   string
		wantField string
	}{
		{
			name:      "fewer vectors than inputs",
			req:       &EmbedRequest{Texts: []string{"one", "two"}},
			payload:   `{"data":[{"index":0,"embedding":[1.0]}]}`,
			wantField: "data",
		},
		{
			name:      "more vectors than inputs",
			req:       &EmbedRequest{Texts: []string{"one"}},
			payload:   `{"data":[{"index":0,"embedding":[0.1]},{"index":1,"embedding":[0.2]}]}`,
			wantField: "data",
		},
		{
			name:      "zero vectors returned",
			req:       &EmbedRequest{Texts: []string{"one", "two"}},
			payload:   `{"data":[]}`,
			wantField: "data",
		},
		{
			name:      "duplicate index",
			req:       &EmbedRequest{Texts: []string{"one", "two"}},
			payload:   `{"data":[{"index":0,"embedding":[0.1,0.2]},{"index":0,"embedding":[0.3,0.4]}]}`,
			wantField: "data",
		},
		{
			name:      "out of range index",
			req:       &EmbedRequest{Texts: []string{"one"}},
			payload:   `{"data":[{"index":3,"embedding":[0.1,0.2]}]}`,
			wantField: "data",
		},
		{
			name:      "empty vector",
			req:       &EmbedRequest{Texts: []string{"one"}},
			payload:   `{"data":[{"index":0,"embedding":[]}]}`,
			wantField: "embedding",
		},
		{
			name:      "null coordinate in vector",
			req:       &EmbedRequest{Texts: []string{"one"}},
			payload:   `{"data":[{"index":0,"embedding":[0.1,null]}]}`,
			wantField: "embedding",
		},
		{
			name:      "inconsistent batch dimensions",
			req:       &EmbedRequest{Texts: []string{"one", "two"}},
			payload:   `{"data":[{"index":0,"embedding":[0.1,0.2]},{"index":1,"embedding":[0.3]}]}`,
			wantField: "embedding",
		},
		{
			name:      "output width disagrees with requested dimensions",
			req:       &EmbedRequest{Texts: []string{"one"}, Dimensions: &dim4},
			payload:   `{"data":[{"index":0,"embedding":[0.1,0.2]}]}`,
			wantField: "dimensions",
		},
	}

	for _, tc := range malformed {
		t.Run(tc.name, func(t *testing.T) {
			responseBody = tc.payload
			out, err := d.Embed(ctx, target, tc.req, nil)
			if err == nil || out != nil {
				t.Fatalf("malformed embedding response %q admitted: out=%+v", tc.name, out)
			}
			assertDiagnosticLayer(t, err, aidiagnostic.WireDecode, tc.wantField)
			if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_OUTPUT_INVALID {
				t.Fatalf("expected AI_OUTPUT_INVALID, got ok=%v reason=%v err=%v", ok, reason, err)
			}
		})
	}
}

// ---------------------------------------------------------------------------
// Category B (from deleted capabilitydriver/bedrock_text_test.go:47-50,85-89
// and azure_responses_text_test.go:63-86):
// OpenAIResponsesDialect & BedrockConverseDialect reject foreign/empty/malformed
// reasoning continuity carriers and invalid/incomplete structured outputs.
// ---------------------------------------------------------------------------

func TestCloudCategoryBOpenAIResponsesRejectsInvalidAndIncompleteStructuredOutputs(t *testing.T) {
	d := NewOpenAIResponsesDialect()
	ctx := cloudLoopbackCtx()

	strictSchema := json.RawMessage(`{"type":"object","properties":{"answer":{"type":"integer"}},"required":["answer"],"additionalProperties":false}`)
	structuredReq := &TextRequest{
		Messages: []TextMessage{{
			Role:  TextMessageRoleUser,
			Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "Return answer 42."}},
		}},
		StructuredOutput: &TextStructuredOutput{
			Mode:       "json_schema",
			SchemaName: "answer_payload",
			JSONSchema: strictSchema,
			Strict:     true,
		},
	}

	// Sync JSON rejection cases (mirroring bedrock_text_test.go:85-89).
	syncCases := []struct {
		name       string
		body       string
		wantLayer  aidiagnostic.RejectionLayer
		wantField  string
		wantReason runtimev1.ReasonCode
	}{
		{
			name:       "incomplete without reason and empty output",
			body:       `{"status":"incomplete","output":[]}`,
			wantLayer:  aidiagnostic.WireDecode,
			wantField:  "incomplete_details",
			wantReason: runtimev1.ReasonCode_AI_OUTPUT_INVALID,
		},
		{
			name:       "incomplete truncated at max_output_tokens for structured output",
			body:       `{"status":"incomplete","incomplete_details":{"reason":"max_output_tokens"},"output":[{"type":"message","id":"m","content":[{"type":"output_text","text":"{\"answer\":42}"}]}]}`,
			wantLayer:  aidiagnostic.WireDecode,
			wantField:  "structured_output",
			wantReason: runtimev1.ReasonCode_AI_OUTPUT_INVALID,
		},
		{
			name:       "incomplete due to content_filter",
			body:       `{"status":"incomplete","incomplete_details":{"reason":"content_filter"},"output":[]}`,
			wantLayer:  aidiagnostic.UpstreamOrEngine,
			wantField:  "",
			wantReason: runtimev1.ReasonCode_AI_CONTENT_FILTER_BLOCKED,
		},
		{
			name:       "schema type violation in structured output",
			body:       `{"status":"completed","output":[{"type":"message","id":"m","content":[{"type":"output_text","text":"{\"answer\":\"wrong\"}"}]}]}`,
			wantLayer:  aidiagnostic.WireDecode,
			wantField:  "structured_output",
			wantReason: runtimev1.ReasonCode_AI_OUTPUT_INVALID,
		},
		{
			name:       "malformed non-JSON structured output",
			body:       `{"status":"completed","output":[{"type":"message","id":"m","content":[{"type":"output_text","text":"not valid json"}]}]}`,
			wantLayer:  aidiagnostic.WireDecode,
			wantField:  "structured_output",
			wantReason: runtimev1.ReasonCode_AI_OUTPUT_INVALID,
		},
		{
			name:       "empty reasoning continuity item without encrypted_content or summary",
			body:       `{"status":"completed","output":[{"type":"reasoning","id":"r","encrypted_content":"","summary":[]}]}`,
			wantLayer:  aidiagnostic.WireDecode,
			wantField:  "output",
			wantReason: runtimev1.ReasonCode_AI_OUTPUT_INVALID,
		},
	}

	for _, tc := range syncCases {
		t.Run("sync/"+tc.name, func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				_, _ = io.WriteString(w, tc.body)
			}))
			defer srv.Close()

			out, err := d.GenerateSync(ctx, DialectTarget{
				Provider:      "openai",
				ModelID:       "gpt-6.1-sol",
				Endpoint:      srv.URL,
				APIKey:        "sk-test",
				AllowLoopback: true,
			}, structuredReq, nil)
			if err == nil || out != nil {
				t.Fatalf("invalid structured/continuity output passed: out=%+v", out)
			}
			assertDiagnosticLayer(t, err, tc.wantLayer, tc.wantField)
			if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != tc.wantReason {
				t.Fatalf("reason = (%v, %v), want %v (err=%v)", reason, ok, tc.wantReason, err)
			}
		})
	}

	// Streaming SSE rejection cases (including Azure ForceStreamOnWire).
	sseCases := []struct {
		name      string
		frames    []string
		wantField string
	}{
		{
			name: "sse incomplete max_output_tokens truncates structured output",
			frames: []string{
				`{"type":"response.created","response":{"id":"resp-1"}}`,
				`{"type":"response.output_text.delta","delta":"{\"answer\":42}"}`,
				`{"type":"response.incomplete","response":{"id":"resp-1","status":"incomplete","incomplete_details":{"reason":"max_output_tokens"}}}`,
			},
			wantField: "structured_output",
		},
		{
			name: "sse incomplete without reason",
			frames: []string{
				`{"type":"response.created","response":{"id":"resp-2"}}`,
				`{"type":"response.incomplete","response":{"id":"resp-2","status":"incomplete"}}`,
			},
			wantField: "response.incomplete",
		},
		{
			name: "sse completed schema violation",
			frames: []string{
				`{"type":"response.created","response":{"id":"resp-3"}}`,
				`{"type":"response.output_text.delta","delta":"{\"answer\":\"wrong\"}"}`,
				`{"type":"response.completed","response":{"id":"resp-3","status":"completed"}}`,
			},
			wantField: "structured_output",
		},
		{
			name: "sse stream ended without response.completed",
			frames: []string{
				`{"type":"response.created","response":{"id":"resp-4"}}`,
				`{"type":"response.output_text.delta","delta":"{\"answer\":42}"}`,
			},
			wantField: "sse",
		},
	}

	for _, tc := range sseCases {
		t.Run("sse/"+tc.name, func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "text/event-stream")
				for _, f := range tc.frames {
					_, _ = fmt.Fprintf(w, "data: %s\n\n", f)
				}
			}))
			defer srv.Close()

			// Exercise Azure ForceStreamOnWire + api-key + ProviderBindingID.
			out, err := d.GenerateSync(ctx, DialectTarget{
				Provider:          "azure",
				ModelID:           "gpt-6.1-sol",
				ProviderBindingID: "my-azure-deployment",
				Endpoint:          srv.URL,
				APIKey:            "az-key",
				AllowLoopback:     true,
				Quirks: &DialectQuirks{
					APIKeyHeader: "api-key",
					Flags:        map[string]bool{QuirkFlagForceStreamOnWire: true},
				},
			}, structuredReq, nil)
			if err == nil || out != nil {
				t.Fatalf("invalid SSE structured output passed: out=%+v", out)
			}
			assertDiagnosticLayer(t, err, aidiagnostic.WireDecode, tc.wantField)
		})
	}
}

func TestCloudCategoryBOpenAIResponsesReasoningContinuityBoundaries(t *testing.T) {
	d := NewOpenAIResponsesDialect()
	ctx := cloudLoopbackCtx()

	var hits atomic.Int32
	var lastBody map[string]any
	var lastAPIKeyHeader, lastAuthHeader string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		lastAPIKeyHeader = r.Header.Get("api-key")
		lastAuthHeader = r.Header.Get("Authorization")
		raw, _ := io.ReadAll(r.Body)
		lastBody = nil
		_ = json.Unmarshal(raw, &lastBody)
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"id":     "resp-ok",
			"status": "completed",
			"output": []any{
				map[string]any{
					"type":    "message",
					"id":      "msg-1",
					"content": []any{map[string]any{"type": "output_text", "text": "continued"}},
				},
			},
		})
	}))
	defer srv.Close()

	azureTarget := DialectTarget{
		Provider:          "azure",
		ModelID:           "gpt-6.1-sol",
		ProviderBindingID: "azure-sol-deploy",
		Endpoint:          srv.URL,
		APIKey:            "azure-secret-key",
		AllowLoopback:     true,
		Quirks:            &DialectQuirks{APIKeyHeader: "api-key"},
	}

	// 1. Reasoning parts on non-assistant roles MUST be rejected pre-send (zero network IO).
	for _, role := range []TextMessageRole{TextMessageRoleUser, TextMessageRoleSystem, TextMessageRoleDeveloper, TextMessageRoleTool} {
		t.Run("non_assistant_role/"+string(role), func(t *testing.T) {
			req := &TextRequest{
				Messages: []TextMessage{{
					Role: role,
					Parts: []TextContentPart{{
						Kind:      TextContentPartKindReasoning,
						Reasoning: &TextReasoningBlock{Text: "foreign", Signature: "sig", RedactedData: "opaque"},
					}},
				}},
			}
			_, err := d.GenerateSync(ctx, azureTarget, req, nil)
			if err == nil {
				t.Fatalf("reasoning part on role %q admitted", role)
			}
			if role == TextMessageRoleTool {
				assertDiagnosticLayer(t, err, aidiagnostic.CustodyOrInput, "messages[0]")
			} else {
				assertDiagnosticLayer(t, err, aidiagnostic.DialectSurface, "messages[0].parts")
			}
		})
	}

	// 2. Standalone empty/nil/foreign signature-only reasoning carrier produces zero valid items -> rejected pre-send.
	for name, block := range map[string]*TextReasoningBlock{
		"nil_reasoning":              nil,
		"empty_reasoning":            {},
		"foreign_anthropic_sig_only": {Signature: "anthropic.messages.thinking"},
		"foreign_summary_no_opaque":  {Text: "foreign summary without encrypted_content"},
	} {
		t.Run("empty_or_foreign_only/"+name, func(t *testing.T) {
			_, err := d.GenerateSync(ctx, azureTarget, &TextRequest{
				Messages: []TextMessage{{
					Role:  TextMessageRoleAssistant,
					Parts: []TextContentPart{{Kind: TextContentPartKindReasoning, Reasoning: block}},
				}},
			}, nil)
			if err == nil {
				t.Fatalf("empty/foreign reasoning carrier %q admitted", name)
			}
			assertDiagnosticLayer(t, err, aidiagnostic.CustodyOrInput, "messages")
		})
	}

	// 3. Unsupported reasoning.budget_tokens and DisallowGenControls MUST be rejected pre-send.
	budget := int32(1024)
	if _, err := d.GenerateSync(ctx, azureTarget, &TextRequest{
		Messages:  []TextMessage{{Role: TextMessageRoleUser, Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "hi"}}}},
		Reasoning: &TextReasoningOptions{Mode: "on", BudgetTokens: &budget},
	}, nil); err == nil {
		t.Fatal("reasoning.budget_tokens admitted on openai.responses")
	} else {
		assertDiagnosticLayer(t, err, aidiagnostic.DialectSurface, "reasoning.budget_tokens")
	}

	temp := float32(0.4)
	disallowTarget := azureTarget
	disallowTarget.Quirks = &DialectQuirks{
		APIKeyHeader: "api-key",
		Flags:        map[string]bool{QuirkFlagDisallowGenControls: true},
	}
	if _, err := d.GenerateSync(ctx, disallowTarget, &TextRequest{
		Messages:    []TextMessage{{Role: TextMessageRoleUser, Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "hi"}}}},
		Temperature: &temp,
	}, nil); err == nil {
		t.Fatal("temperature admitted on DisallowGenControls route")
	} else {
		assertDiagnosticLayer(t, err, aidiagnostic.DialectSurface, "temperature")
	}

	if hits.Load() != 0 {
		t.Fatalf("pre-send rejected requests hit upstream %d times", hits.Load())
	}

	// 4. Foreign signature-only carrier alongside a user turn MUST NOT fabricate a malformed reasoning item on the wire.
	_, err := d.GenerateSync(ctx, azureTarget, &TextRequest{
		Messages: []TextMessage{
			{Role: TextMessageRoleUser, Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "Continue."}}},
			{Role: TextMessageRoleAssistant, Parts: []TextContentPart{
				{Kind: TextContentPartKindReasoning, Reasoning: &TextReasoningBlock{Signature: "anthropic.messages.thinking"}},
			}},
		},
	}, nil)
	if err != nil {
		t.Fatalf("user+ignored-foreign request failed: %v", err)
	}
	if lastAPIKeyHeader != "azure-secret-key" || lastAuthHeader != "" || lastBody["model"] != "azure-sol-deploy" {
		t.Fatalf("Azure target auth/deployment mismatch: api-key=%q auth=%q model=%v", lastAPIKeyHeader, lastAuthHeader, lastBody["model"])
	}
	wireInput, _ := lastBody["input"].([]any)
	if len(wireInput) != 1 {
		t.Fatalf("foreign signature-only carrier leaked onto openai.responses wire: %+v", wireInput)
	}

	// 5. Valid opaque encrypted_content carrier IS replayed verbatim on the wire.
	_, err = d.GenerateSync(ctx, azureTarget, &TextRequest{
		Messages: []TextMessage{
			{Role: TextMessageRoleUser, Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "Continue."}}},
			{Role: TextMessageRoleAssistant, Parts: []TextContentPart{
				{Kind: TextContentPartKindReasoning, Reasoning: &TextReasoningBlock{RedactedData: "native-opaque", Text: "summary step"}},
			}},
		},
	}, nil)
	if err != nil {
		t.Fatalf("valid opaque continuity replay failed: %v", err)
	}
	wireInput, _ = lastBody["input"].([]any)
	if len(wireInput) != 2 {
		t.Fatalf("expected user + reasoning items on wire, got %+v", wireInput)
	}
	reasoningWire, _ := wireInput[1].(map[string]any)
	if reasoningWire["type"] != "reasoning" || reasoningWire["encrypted_content"] != "native-opaque" {
		t.Fatalf("opaque reasoning replay mutated: %+v", reasoningWire)
	}
}

func TestCloudCategoryBBedrockConverseReasoningContinuityAndStructuredOutputBoundaries(t *testing.T) {
	d := NewBedrockConverseDialect()
	ctx := cloudLoopbackCtx()

	var hits atomic.Int32
	var lastBody map[string]any
	responseBody := `{"output":{"message":{"role":"assistant","content":[{"text":"ok"}]}},"stopReason":"end_turn"}`
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		raw, _ := io.ReadAll(r.Body)
		lastBody = nil
		_ = json.Unmarshal(raw, &lastBody)
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, responseBody)
	}))
	defer srv.Close()

	target := DialectTarget{
		Provider:          "bedrock",
		ModelID:           "anthropic.claude-sonnet-5-5",
		ProviderBindingID: "us.anthropic.claude-sonnet-5-5",
		Endpoint:          srv.URL,
		APIKey:            "bedrock-bearer-key",
		AllowLoopback:     true,
	}

	// 1. StructuredOutput (json_object / json_schema) MUST be rejected pre-send on bedrock.converse.
	for _, so := range []*TextStructuredOutput{
		{Mode: "json_object"},
		{Mode: "json_schema", JSONSchema: json.RawMessage(`{"type":"object","properties":{"answer":{"type":"integer"}}}`), Strict: true},
	} {
		t.Run("structured_output/"+so.Mode, func(t *testing.T) {
			_, err := d.GenerateSync(ctx, target, &TextRequest{
				Messages:         []TextMessage{{Role: TextMessageRoleUser, Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "Return JSON."}}}},
				StructuredOutput: so,
			}, nil)
			if err == nil {
				t.Fatalf("bedrock.converse admitted unsupported structured_output mode %q", so.Mode)
			}
			assertDiagnosticLayer(t, err, aidiagnostic.DialectSurface, "structured_output")
			if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED {
				t.Fatalf("expected AI_TEXT_BEHAVIOR_UNSUPPORTED, got ok=%v reason=%v err=%v", ok, reason, err)
			}
		})
	}

	// 2. Reasoning parts on non-assistant roles MUST be rejected pre-send.
	for _, role := range []TextMessageRole{TextMessageRoleUser, TextMessageRoleSystem, TextMessageRoleDeveloper, TextMessageRoleTool} {
		t.Run("non_assistant_role/"+string(role), func(t *testing.T) {
			_, err := d.GenerateSync(ctx, target, &TextRequest{
				Messages: []TextMessage{{
					Role:  role,
					Parts: []TextContentPart{{Kind: TextContentPartKindReasoning, Reasoning: &TextReasoningBlock{Text: "thought", Signature: "sig"}}},
				}},
			}, nil)
			if err == nil {
				t.Fatalf("bedrock.converse admitted reasoning on role %q", role)
			}
			if role == TextMessageRoleTool {
				assertDiagnosticLayer(t, err, aidiagnostic.CustodyOrInput, "messages[0]")
			} else {
				assertDiagnosticLayer(t, err, aidiagnostic.DialectSurface, "messages[0].parts")
			}
		})
	}

	// 3. Standalone empty/foreign encrypted-only reasoning carrier MUST be rejected pre-send.
	for name, block := range map[string]*TextReasoningBlock{
		"nil_reasoning":             nil,
		"empty_reasoning":           {},
		"foreign_openai_redacted":   {RedactedData: "enc-openai-responses-opaque"},
		"foreign_signature_no_text": {Signature: "sig-only-without-text"},
	} {
		t.Run("empty_or_foreign_only/"+name, func(t *testing.T) {
			_, err := d.GenerateSync(ctx, target, &TextRequest{
				Messages: []TextMessage{{
					Role:  TextMessageRoleAssistant,
					Parts: []TextContentPart{{Kind: TextContentPartKindReasoning, Reasoning: block}},
				}},
			}, nil)
			if err == nil {
				t.Fatalf("bedrock.converse admitted empty/foreign reasoning carrier %q", name)
			}
			assertDiagnosticLayer(t, err, aidiagnostic.CustodyOrInput, "messages")
		})
	}

	// 4. Non-positive reasoning budget_tokens MUST be rejected pre-send.
	badBudget := int32(0)
	if _, err := d.GenerateSync(ctx, target, &TextRequest{
		Messages:  []TextMessage{{Role: TextMessageRoleUser, Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "hi"}}}},
		Reasoning: &TextReasoningOptions{Mode: "on", BudgetTokens: &badBudget},
	}, nil); err == nil {
		t.Fatal("bedrock.converse admitted budget_tokens=0")
	} else {
		assertDiagnosticLayer(t, err, aidiagnostic.CustodyOrInput, "reasoning.budget_tokens")
	}

	if hits.Load() != 0 {
		t.Fatalf("pre-send rejected bedrock.converse requests reached upstream (%d hits)", hits.Load())
	}

	// 5. Foreign OpenAI RedactedData alongside a user turn MUST NOT leak onto bedrock.converse wire.
	_, err := d.GenerateSync(ctx, target, &TextRequest{
		Messages: []TextMessage{
			{Role: TextMessageRoleUser, Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "Continue."}}},
			{Role: TextMessageRoleAssistant, Parts: []TextContentPart{
				{Kind: TextContentPartKindReasoning, Reasoning: &TextReasoningBlock{RedactedData: "enc-openai-only"}},
			}},
		},
	}, nil)
	if err != nil {
		t.Fatalf("bedrock.converse call failed: %v", err)
	}
	wireMsgs, _ := lastBody["messages"].([]any)
	if len(wireMsgs) != 1 {
		t.Fatalf("foreign encrypted reasoning carrier leaked onto bedrock.converse wire: %+v", wireMsgs)
	}

	// 6. Valid Bedrock reasoningText + signature replay IS preserved verbatim, and reasoning off maps to disabled.
	_, err = d.GenerateSync(ctx, target, &TextRequest{
		Messages: []TextMessage{
			{Role: TextMessageRoleUser, Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "Continue."}}},
			{Role: TextMessageRoleAssistant, Parts: []TextContentPart{
				{Kind: TextContentPartKindReasoning, Reasoning: &TextReasoningBlock{Text: "step 1", Signature: "exact-original-signature"}},
				{Kind: TextContentPartKindText, Text: "partial"},
			}},
		},
		Reasoning: &TextReasoningOptions{Mode: "off"},
	}, nil)
	if err != nil {
		t.Fatalf("bedrock.converse valid replay failed: %v", err)
	}
	wireMsgs, _ = lastBody["messages"].([]any)
	if len(wireMsgs) != 2 {
		t.Fatalf("expected 2 messages on wire, got %+v", wireMsgs)
	}
	assistantContent := wireMsgs[1].(map[string]any)["content"].([]any)
	rc := assistantContent[0].(map[string]any)["reasoningContent"].(map[string]any)["reasoningText"].(map[string]any)
	if rc["text"] != "step 1" || rc["signature"] != "exact-original-signature" {
		t.Fatalf("Bedrock native reasoning signature lost: %+v", rc)
	}
	addl := lastBody["additionalModelRequestFields"].(map[string]any)["reasoningConfig"].(map[string]any)
	if addl["type"] != "disabled" {
		t.Fatalf("explicit reasoning off did not map to disabled: %+v", addl)
	}

	// 6b. Pure base64 Bedrock redactedContent replay IS preserved verbatim.
	redactedB64 := base64.StdEncoding.EncodeToString([]byte("bedrock-redacted-reasoning-blob"))
	_, err = d.GenerateSync(ctx, target, &TextRequest{
		Messages: []TextMessage{
			{Role: TextMessageRoleUser, Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "Continue."}}},
			{Role: TextMessageRoleAssistant, Parts: []TextContentPart{
				{Kind: TextContentPartKindReasoning, Reasoning: &TextReasoningBlock{RedactedData: redactedB64}},
				{Kind: TextContentPartKindText, Text: "partial"},
			}},
		},
	}, nil)
	if err != nil {
		t.Fatalf("bedrock.converse redactedContent replay failed: %v", err)
	}
	wireMsgs, _ = lastBody["messages"].([]any)
	assistantContent = wireMsgs[1].(map[string]any)["content"].([]any)
	if gotRedacted := assistantContent[0].(map[string]any)["reasoningContent"].(map[string]any)["redactedContent"]; gotRedacted != redactedB64 {
		t.Fatalf("Bedrock redactedContent lost: got %v, want %q", gotRedacted, redactedB64)
	}

	// 7. Malformed / blocked Bedrock Converse responses MUST fail closed.
	badResponses := []struct {
		name       string
		body       string
		req        *TextRequest
		wantLayer  aidiagnostic.RejectionLayer
		wantReason runtimev1.ReasonCode
	}{
		{
			name:       "malformed json",
			body:       `{not json`,
			req:        &TextRequest{Messages: []TextMessage{{Role: TextMessageRoleUser, Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "hi"}}}}},
			wantLayer:  aidiagnostic.WireDecode,
			wantReason: runtimev1.ReasonCode_AI_OUTPUT_INVALID,
		},
		{
			name:       "negative input tokens",
			body:       `{"output":{"message":{"role":"assistant","content":[{"text":"ok"}]}},"stopReason":"end_turn","usage":{"inputTokens":-5,"outputTokens":2}}`,
			req:        &TextRequest{Messages: []TextMessage{{Role: TextMessageRoleUser, Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "hi"}}}}},
			wantLayer:  aidiagnostic.WireDecode,
			wantReason: runtimev1.ReasonCode_AI_OUTPUT_INVALID,
		},
		{
			name:       "content_filtered blocked",
			body:       `{"output":{"message":{"role":"assistant","content":[]}},"stopReason":"content_filtered"}`,
			req:        &TextRequest{Messages: []TextMessage{{Role: TextMessageRoleUser, Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "hi"}}}}},
			wantLayer:  aidiagnostic.UpstreamOrEngine,
			wantReason: runtimev1.ReasonCode_AI_CONTENT_FILTER_BLOCKED,
		},
		{
			name:       "missing required tool call",
			body:       `{"output":{"message":{"role":"assistant","content":[{"text":"no tool"}]}},"stopReason":"end_turn"}`,
			req:        &TextRequest{Messages: []TextMessage{{Role: TextMessageRoleUser, Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "lookup"}}}}, Tools: []TextToolDefinition{{Name: "lookup"}}, ToolChoice: &TextToolChoice{Mode: "required"}},
			wantLayer:  aidiagnostic.WireDecode,
			wantReason: runtimev1.ReasonCode_AI_OUTPUT_INVALID,
		},
	}

	for _, tc := range badResponses {
		t.Run("decode/"+tc.name, func(t *testing.T) {
			responseBody = tc.body
			out, err := d.GenerateSync(ctx, target, tc.req, nil)
			if err == nil || out != nil {
				t.Fatalf("bad Bedrock response %q admitted: out=%+v", tc.name, out)
			}
			diagErr, ok := aidiagnostic.FromError(err)
			if !ok || diagErr.Diagnostic.Layer != tc.wantLayer || diagErr.ReasonCode != tc.wantReason {
				t.Fatalf("bad Bedrock response %q diag=%+v (ok=%v), want layer=%v reason=%v", tc.name, diagErr, ok, tc.wantLayer, tc.wantReason)
			}
		})
	}
}

func TestCloudCategoryBBedrockAnthropicThinkingReplayAndStructuredOutputValidation(t *testing.T) {
	d := NewAnthropicMessagesDialect()
	ctx := cloudLoopbackCtx()

	var hits atomic.Int32
	var lastBody map[string]any
	responseBody := `{"id":"msg-1","stop_reason":"end_turn","content":[{"type":"text","text":"{\"answer\":42}"}],"usage":{"input_tokens":10,"output_tokens":12}}`
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		raw, _ := io.ReadAll(r.Body)
		lastBody = nil
		_ = json.Unmarshal(raw, &lastBody)
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, responseBody)
	}))
	defer srv.Close()

	target := DialectTarget{
		Provider: "bedrock",
		ModelID:  "anthropic.claude-sonnet-5-5",
		Endpoint: srv.URL,
		APIKey:   "bedrock-bearer-token",
	}

	// Empty assistant reasoning block (no text, no signature, no redacted data) MUST fail closed pre-send.
	_, err := d.GenerateSync(ctx, target, &TextRequest{
		Messages: []TextMessage{
			{Role: TextMessageRoleUser, Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "hi"}}},
			{Role: TextMessageRoleAssistant, Parts: []TextContentPart{{Kind: TextContentPartKindReasoning, Reasoning: &TextReasoningBlock{}}}},
		},
	}, nil)
	if err == nil || hits.Load() != 0 {
		t.Fatalf("empty reasoning carrier admitted on Bedrock Anthropic: err=%v hits=%d", err, hits.Load())
	}
	assertDiagnosticLayer(t, err, aidiagnostic.CustodyOrInput, "messages[1]")

	// Native thinking signature replay on Bedrock Claude Invoke preserves exact signature and anthropic_version.
	schema := json.RawMessage(`{"type":"object","properties":{"answer":{"type":"integer"}},"required":["answer"],"additionalProperties":false}`)
	res, err := d.GenerateSync(ctx, target, &TextRequest{
		Messages: []TextMessage{
			{Role: TextMessageRoleUser, Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "Return 42."}}},
			{Role: TextMessageRoleAssistant, Parts: []TextContentPart{
				{Kind: TextContentPartKindReasoning, Reasoning: &TextReasoningBlock{Text: "", Signature: "exact-original-signature"}},
				{Kind: TextContentPartKindText, Text: "working"},
			}},
			{Role: TextMessageRoleUser, Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "Now output JSON."}}},
		},
		StructuredOutput: &TextStructuredOutput{Mode: "json_schema", JSONSchema: schema, Strict: true},
	}, nil)
	if err != nil || res.Text != `{"answer":42}` {
		t.Fatalf("Bedrock Anthropic valid replay + structured output failed: res=%+v err=%v", res, err)
	}
	if lastBody["anthropic_version"] != "bedrock-2023-05-31" {
		t.Fatalf("unexpected bedrock anthropic_version: %v", lastBody["anthropic_version"])
	}
	wireMsgs := lastBody["messages"].([]any)
	assistantBlocks := wireMsgs[1].(map[string]any)["content"].([]any)
	thinkingBlock := assistantBlocks[0].(map[string]any)
	if thinkingBlock["type"] != "thinking" || thinkingBlock["signature"] != "exact-original-signature" {
		t.Fatalf("native thinking signature lost on Bedrock Anthropic replay: %+v", thinkingBlock)
	}

	// Schema-violating structured output MUST be rejected with WireDecode.
	responseBody = `{"id":"msg-2","stop_reason":"end_turn","content":[{"type":"text","text":"{\"answer\":\"wrong\"}"}],"usage":{"input_tokens":10,"output_tokens":12}}`
	out, err := d.GenerateSync(ctx, target, &TextRequest{
		Messages:         []TextMessage{{Role: TextMessageRoleUser, Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "Return 42."}}}},
		StructuredOutput: &TextStructuredOutput{Mode: "json_schema", JSONSchema: schema, Strict: true},
	}, nil)
	want := &TextResponse{Usage: &runtimev1.UsageStats{InputTokens: 10, OutputTokens: 12}}
	if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_OUTPUT_INVALID || !reflect.DeepEqual(out, want) {
		t.Fatalf("Bedrock Anthropic schema rejection must return only measured usage: out=%+v err=%v", out, err)
	}
	assertDiagnosticLayer(t, err, aidiagnostic.WireDecode, "structured_output")
	if !strings.Contains(err.Error(), "JSON Schema") {
		t.Fatalf("expected JSON Schema violation diagnostic, got %v", err)
	}
}
