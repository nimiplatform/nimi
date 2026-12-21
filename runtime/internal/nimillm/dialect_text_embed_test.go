package nimillm

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"image/color"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"github.com/aws/aws-sdk-go-v2/aws/protocol/eventstream"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
)

func TestSyncTextDialectsRejectInvalidStructureAndKeepUsage(t *testing.T) {
	const responses = `{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"{}"}]}],"usage":{"input_tokens":19,"output_tokens":7}}`
	for _, tc := range []struct {
		name           string
		dialect        TextDialect
		provider, body string
	}{
		{"chat", NewOpenAIChatCompletionsDialect(), "openai", `{"choices":[{"message":{"content":"{}"},"finish_reason":"stop"}],"usage":{"prompt_tokens":19,"completion_tokens":7}}`},
		{"responses", NewOpenAIResponsesDialect(), "openai", responses},
		{"responses-sse", NewOpenAIResponsesDialect(), "openai", `data: {"type":"response.completed","response":` + responses + "}\n\n"},
		{"messages", NewAnthropicMessagesDialect(), "anthropic", `{"content":[{"type":"text","text":"{}"}],"stop_reason":"end_turn","usage":{"input_tokens":19,"output_tokens":7}}`},
		{"interactions", NewGeminiInteractionsDialect(), "gemini", `{"status":"completed","steps":[{"type":"model_output","content":[{"type":"text","text":"{}"}]}],"usage":{"total_input_tokens":19,"total_tokens":26}}`},
		{"generate-content", NewGeminiGenerateContentDialect(), "gemini", `{"candidates":[{"content":{"parts":[{"text":"{}"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":19,"candidatesTokenCount":7,"totalTokenCount":26}}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				if strings.HasPrefix(tc.body, "data:") {
					w.Header().Set("Content-Type", "text/event-stream")
				}
				_, _ = io.WriteString(w, tc.body)
			}))
			defer server.Close()
			out, err := tc.dialect.GenerateSync(cloudLoopbackCtx(), DialectTarget{Provider: tc.provider, ModelID: "test", Endpoint: server.URL, APIKey: "test"}, &TextRequest{
				Messages:         []TextMessage{{Role: TextMessageRoleUser, Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "Choose"}}}},
				StructuredOutput: &TextStructuredOutput{Mode: "json_schema", Strict: true, SchemaName: "choice", JSONSchema: json.RawMessage(`{"type":"object","properties":{"choice":{"type":"integer"}},"required":["choice"],"additionalProperties":false}`)},
			}, nil)
			diag, ok := aidiagnostic.Extract(err)
			if !ok || diag.Layer != aidiagnostic.WireDecode || !strings.HasPrefix(diag.Field, "structured_output") ||
				out == nil || out.Usage.GetInputTokens() != 19 || out.Usage.GetOutputTokens() != 7 || out.Text != "" ||
				len(out.OrderedParts) != 0 || out.FinishReason != runtimev1.FinishReason_FINISH_REASON_UNSPECIFIED {
				t.Fatalf("rejected response=%+v diagnostic=%v err=%v", out, diag, err)
			}
		})
	}
}

func TestSyncResponsesSSERefusalKeepsOnlyReceivedTerminalUsage(t *testing.T) {
	const terminal = `data: {"type":"response.completed","response":{"status":"completed","output":[{"type":"message","content":[{"type":"refusal","refusal":"declined"}]}],"usage":{"input_tokens":19,"output_tokens":7}}}`
	measured := &TextResponse{Usage: &runtimev1.UsageStats{InputTokens: 19, OutputTokens: 7}}
	for _, tc := range []struct {
		name, body string
		want       *TextResponse
	}{
		{"complete event", terminal + "\n\n", measured},
		{"final event at EOF", terminal, measured},
		{"prior refusal", `data: {"type":"response.refusal.delta","delta":"declined"}` + "\n\n" + terminal, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			resp := &http.Response{Body: io.NopCloser(strings.NewReader(tc.body))}
			out, err := NewOpenAIResponsesDialect().collectResponsesSSE(t.Context(), resp, &TextRequest{}, nil, nil)
			if diag, ok := aidiagnostic.Extract(err); !ok || diag.UpstreamCode != "refusal" || !reflect.DeepEqual(out, tc.want) {
				t.Fatalf("refusal response=%+v error=%v", out, err)
			}
		})
	}
}

func encodeBedrockEventStreamFrame(t *testing.T, msgType, eventType string, payload []byte) []byte {
	t.Helper()
	var buf bytes.Buffer
	enc := eventstream.NewEncoder()
	msg := eventstream.Message{
		Headers: eventstream.Headers{
			{Name: ":message-type", Value: eventstream.StringValue(msgType)},
			{Name: ":event-type", Value: eventstream.StringValue(eventType)},
		},
		Payload: payload,
	}
	if msgType == "exception" {
		msg.Headers[1] = eventstream.Header{Name: ":exception-type", Value: eventstream.StringValue(eventType)}
	}
	if err := enc.Encode(&buf, msg); err != nil {
		t.Fatalf("encode eventstream frame: %v", err)
	}
	return buf.Bytes()
}

// buildValidTestFLAC produces a minimal RFC 9639 compliant FLAC bitstream
// (fLaC + 34-byte STREAMINFO + valid frame header with accurate CRC-8 + payload).
func buildValidTestFLAC(sampleRate int32, channels int32, totalSamples uint64) []byte {
	var buf bytes.Buffer
	buf.WriteString("fLaC")
	// Metadata block header: isLast=1 (0x80), blockType=0 (STREAMINFO), len=34.
	buf.Write([]byte{0x80, 0x00, 0x00, 0x22})
	// STREAMINFO (34 bytes).
	si := make([]byte, 34)
	binary.BigEndian.PutUint16(si[0:2], 4096) // min block size
	binary.BigEndian.PutUint16(si[2:4], 4096) // max block size
	packed := (uint64(sampleRate) << 44) | (uint64(channels-1) << 41) | (uint64(15) << 36) | (totalSamples & 0xFFFFFFFFF)
	binary.BigEndian.PutUint64(si[10:18], packed)
	buf.Write(si)
	// First audio frame header: sync=0xFFF8, blockSizeCode=0x9 (4096), sampleRateCode=0x0 (from STREAMINFO),
	// channelCode=(channels-1), sampleSizeCode=0x4 (16-bit), reserved=0, frameNumber=0x00.
	fh := []byte{
		0xFF, 0xF8,
		0x90, // blockSize=9, sampleRate=0 (STREAMINFO)
		byte(((channels - 1) << 4) | (0x4 << 1)),
		0x00, // UTF-8 coded frame 0
	}
	fh = append(fh, flacCRC8(fh))
	buf.Write(fh)
	// Subframe + CRC-16 placeholder bytes.
	buf.Write([]byte{0x00, 0x00, 0x00, 0x00})
	return buf.Bytes()
}

// buildValidTestAACADTS produces a valid multi-frame ISO/IEC 14496-3 ADTS AAC stream.
func buildValidTestAACADTS(sfIdx int, channels int, frames int) []byte {
	var buf bytes.Buffer
	payload := []byte{0x21, 0x10, 0x04, 0x60, 0x8C, 0x1C}
	frameLen := 7 + len(payload)
	for range frames {
		hdr := make([]byte, 7)
		hdr[0] = 0xFF
		hdr[1] = 0xF1 // MPEG-4, layer=0, protection_absent=1
		hdr[2] = byte((1 << 6) | ((sfIdx & 0x0F) << 2) | ((channels >> 2) & 0x01))
		hdr[3] = byte(((channels & 0x03) << 6) | ((frameLen >> 11) & 0x03))
		hdr[4] = byte((frameLen >> 3) & 0xFF)
		hdr[5] = byte(((frameLen & 0x07) << 5) | 0x1F)
		hdr[6] = 0xFC // 1 raw data block (0 -> +1)
		buf.Write(hdr)
		buf.Write(payload)
	}
	return buf.Bytes()
}

// ---------------------------------------------------------------------------
// 1. FLAC / AAC Real Audio Container Validation (native_speech_audio.go)
// ---------------------------------------------------------------------------

func TestNativeSpeechFLACAndAACContainerValidation(t *testing.T) {
	ctx := context.Background()

	// Valid FLAC passes with exact metadata extracted from STREAMINFO.
	flacBytes := buildValidTestFLAC(24000, 1, 12000)
	art, err := nativeSpeechArtifact(ctx, flacBytes, "flac", 24000, nil)
	if err != nil {
		t.Fatalf("valid FLAC rejected: %v", err)
	}
	if art.GetMimeType() != "audio/flac" || art.GetSampleRateHz() != 24000 || art.GetChannels() != 1 || art.GetDurationMs() != 500 {
		t.Fatalf("unexpected FLAC artifact metadata: mime=%s rate=%d ch=%d dur=%d", art.GetMimeType(), art.GetSampleRateHz(), art.GetChannels(), art.GetDurationMs())
	}

	// Magic-only FLAC ("fLaC" + garbage) MUST be rejected.
	if _, err := nativeSpeechArtifact(ctx, append([]byte("fLaC"), bytes.Repeat([]byte{'A'}, 64)...), "flac", 0, nil); err == nil {
		t.Fatal("magic-only FLAC was accepted")
	}
	// FLAC with corrupted CRC-8 in frame header MUST be rejected.
	badCRCFlac := append([]byte(nil), flacBytes...)
	badCRCFlac[4+4+34+5] ^= 0xFF
	if _, err := nativeSpeechArtifact(ctx, badCRCFlac, "flac", 0, nil); err == nil {
		t.Fatal("FLAC with bad frame header CRC-8 was accepted")
	}
	// FLAC missing audio frame after metadata MUST be rejected.
	if _, err := nativeSpeechArtifact(ctx, flacBytes[:4+4+34], "flac", 0, nil); err == nil {
		t.Fatal("metadata-only FLAC without audio frames was accepted")
	}

	// Valid ADTS AAC (sfIdx=6 -> 24000 Hz, mono, 3 frames -> 3*1024/24000 = 128ms).
	aacBytes := buildValidTestAACADTS(6, 1, 3)
	aacArt, err := nativeSpeechArtifact(ctx, aacBytes, "aac", 24000, nil)
	if err != nil {
		t.Fatalf("valid ADTS AAC rejected: %v", err)
	}
	if aacArt.GetMimeType() != "audio/aac" || aacArt.GetSampleRateHz() != 24000 || aacArt.GetChannels() != 1 || aacArt.GetDurationMs() != 128 {
		t.Fatalf("unexpected AAC artifact metadata: mime=%s rate=%d ch=%d dur=%d", aacArt.GetMimeType(), aacArt.GetSampleRateHz(), aacArt.GetChannels(), aacArt.GetDurationMs())
	}

	// Magic-only AAC (0xFF 0xF1 + garbage) MUST be rejected.
	if _, err := nativeSpeechArtifact(ctx, []byte{0xFF, 0xF1, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00}, "aac", 0, nil); err == nil {
		t.Fatal("magic-only AAC was accepted")
	}
	// Truncated AAC frame MUST be rejected.
	if _, err := nativeSpeechArtifact(ctx, aacBytes[:len(aacBytes)-2], "aac", 0, nil); err == nil {
		t.Fatal("truncated AAC was accepted")
	}
	// Trailing garbage bytes after valid AAC MUST be rejected.
	if _, err := nativeSpeechArtifact(ctx, append(append([]byte(nil), aacBytes...), 0xDE, 0xAD), "aac", 0, nil); err == nil {
		t.Fatal("AAC with trailing garbage was accepted")
	}
}

// ---------------------------------------------------------------------------
// 2. Remaining 4 Text Dialects (Anthropic, Gemini Native, Gemini Interactions, Bedrock Converse)
// ---------------------------------------------------------------------------

func TestCloudAnthropicMessagesSyncStreamAndBedrockBearer(t *testing.T) {
	d := NewAnthropicMessagesDialect()
	ctx := cloudLoopbackCtx()

	var lastReq map[string]any
	var lastPath, lastAuth, lastAPIKey, lastVersion string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		lastPath = r.URL.Path
		lastAuth = r.Header.Get("Authorization")
		lastAPIKey = r.Header.Get("x-api-key")
		lastVersion = r.Header.Get("anthropic-version")
		raw, _ := io.ReadAll(r.Body)
		lastReq = nil
		_ = json.Unmarshal(raw, &lastReq)

		switch {
		case strings.HasSuffix(r.URL.Path, "/invoke-with-response-stream"):
			w.Header().Set("Content-Type", "application/vnd.amazon.eventstream")
			events := []string{
				`{"type":"message_start","message":{"id":"msg-br-1","usage":{"input_tokens":11}}}`,
				`{"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}`,
				`{"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"step1"}}`,
				`{"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"sig_br_1"}}`,
				`{"type":"content_block_stop","index":0}`,
				`{"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}}`,
				`{"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"bedrock-claude-ok"}}`,
				`{"type":"content_block_stop","index":1}`,
				`{"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":7}}`,
				`{"type":"message_stop"}`,
			}
			for _, ev := range events {
				chunkPayload, _ := json.Marshal(map[string]string{"bytes": base64.StdEncoding.EncodeToString([]byte(ev))})
				_, _ = w.Write(encodeBedrockEventStreamFrame(t, "event", "chunk", chunkPayload))
			}
		case lastReq["stream"] == true:
			w.Header().Set("Content-Type", "text/event-stream")
			events := []string{
				`{"type":"message_start","message":{"id":"msg-sse-1","usage":{"input_tokens":15}}}`,
				`{"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}`,
				`{"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"let me check"}}`,
				`{"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"sig-abc"}}`,
				`{"type":"content_block_stop","index":0}`,
				`{"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_1","name":"lookup","input":{}}}`,
				`{"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\"city\":"}}`,
				`{"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"\"Paris\"}"}}`,
				`{"type":"content_block_stop","index":1}`,
				`{"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":9}}`,
				`{"type":"message_stop"}`,
			}
			for _, ev := range events {
				_, _ = fmt.Fprintf(w, "data: %s\n\n", ev)
			}
		default:
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":          "msg-sync-1",
				"stop_reason": "end_turn",
				"content": []map[string]any{
					{"type": "thinking", "thinking": "checked pdf", "signature": "sig-sync"},
					{"type": "text", "text": `{"ok":true}`},
				},
				"usage": map[string]any{"input_tokens": 20, "output_tokens": 5},
			})
		}
	}))
	defer srv.Close()

	// Sync with PDF attachment + effort + JSON schema on Day-0 arbitrary unlisted model (zero PDF/effort model lock).
	media := captureCloudTestMedia(t, d, nil, map[string]cloudTestArtifact{
		"pdf-1": {id: "pdf-1", mime: "application/pdf", data: makeCloudTestPDF()},
	}, []mediacustody.CaptureInput{{Role: mediacustody.RoleSource, ArtifactID: "pdf-1"}})

	res, err := d.GenerateSync(ctx, DialectTarget{
		Provider: "anthropic",
		ModelID:  "claude-day0-unlisted-2027",
		Endpoint: srv.URL,
		APIKey:   "sk-ant-api-test",
	}, &TextRequest{
		SystemPrompt: "Be concise.",
		Messages: []TextMessage{{
			Role: TextMessageRoleUser,
			Parts: []TextContentPart{
				{Kind: TextContentPartKindText, Text: "Summarize"},
				{Kind: TextContentPartKindMediaRef, MediaRole: mediacustody.RoleSource, MediaOrdinal: 0},
			},
		}},
		Reasoning: &TextReasoningOptions{Mode: "on", Effort: "high", IncludeSummary: true},
		StructuredOutput: &TextStructuredOutput{
			Mode:       "json_schema",
			JSONSchema: json.RawMessage(`{"type":"object","properties":{"ok":{"type":"boolean"}},"required":["ok"]}`),
		},
	}, media)
	if err != nil {
		t.Fatalf("Anthropic sync failed: %v", err)
	}
	if lastPath != "/v1/messages" || lastAPIKey != "sk-ant-api-test" || lastVersion != "2023-06-01" {
		t.Fatalf("unexpected Anthropic headers/path: path=%q key=%q ver=%q", lastPath, lastAPIKey, lastVersion)
	}
	if res.Text != `{"ok":true}` || res.ReasoningText != "checked pdf" || len(res.ReasoningBlocks) != 1 || res.ReasoningBlocks[0].Signature != "sig-sync" {
		t.Fatalf("unexpected sync response: %+v", res)
	}
	outCfg := lastReq["output_config"].(map[string]any)
	if outCfg["effort"] != "high" {
		t.Fatalf("effort not sent: %+v", outCfg)
	}

	// SSE stream with thinking_delta + signature_delta + tool_use input_json_delta.
	var gotThinking, gotSig, gotArgs strings.Builder
	var gotToolName string
	var gotFinish runtimev1.FinishReason
	err = d.GenerateStream(ctx, DialectTarget{
		Provider: "anthropic",
		ModelID:  "claude-day0-unlisted-2027",
		Endpoint: srv.URL,
		APIKey:   "sk-ant-api-test",
	}, &TextRequest{
		Messages: []TextMessage{{Role: TextMessageRoleUser, Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "weather?"}}}},
		Tools: []TextToolDefinition{{
			Name:                 "lookup",
			ParametersJSONSchema: json.RawMessage(`{"type":"object","properties":{"city":{"type":"string"}},"required":["city"]}`),
		}},
		ToolChoice: &TextToolChoice{Mode: "required"},
	}, nil, TextStreamEmitterFunc(func(delta TextStreamDelta) error {
		gotThinking.WriteString(delta.ReasoningDelta)
		gotSig.WriteString(delta.ReasoningSignatureDelta)
		if delta.ToolCallName != "" {
			gotToolName = delta.ToolCallName
		}
		gotArgs.WriteString(delta.ToolCallArgumentsDelta)
		if delta.FinishReason != runtimev1.FinishReason_FINISH_REASON_UNSPECIFIED {
			gotFinish = delta.FinishReason
		}
		return nil
	}))
	if err != nil {
		t.Fatalf("Anthropic SSE stream failed: %v", err)
	}
	if gotThinking.String() != "let me check" || gotSig.String() != "sig-abc" || gotToolName != "lookup" || gotArgs.String() != `{"city":"Paris"}` || gotFinish != runtimev1.FinishReason_FINISH_REASON_TOOL_CALL {
		t.Fatalf("unexpected SSE stream state: think=%q sig=%q tool=%q args=%q finish=%v", gotThinking.String(), gotSig.String(), gotToolName, gotArgs.String(), gotFinish)
	}

	// Bedrock Claude Bearer EventStream on Day-0 model.
	var brText strings.Builder
	err = d.GenerateStream(ctx, DialectTarget{
		Provider: "bedrock",
		ModelID:  "anthropic.claude-day0-v1:0",
		Endpoint: srv.URL,
		APIKey:   "bedrock-bearer-token",
	}, &TextRequest{
		Messages: []TextMessage{{Role: TextMessageRoleUser, Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "hi"}}}},
	}, nil, TextStreamEmitterFunc(func(delta TextStreamDelta) error {
		brText.WriteString(delta.TextDelta)
		return nil
	}))
	if err != nil {
		t.Fatalf("Bedrock Claude Bearer stream failed: %v", err)
	}
	if lastAuth != "Bearer bedrock-bearer-token" || !strings.HasSuffix(lastPath, "/invoke-with-response-stream") || brText.String() != "bedrock-claude-ok" {
		t.Fatalf("Bedrock Claude stream mismatch: auth=%q path=%q text=%q", lastAuth, lastPath, brText.String())
	}
}

func TestCloudGeminiGenerateContentMultimodalWithToolsAndInteractions(t *testing.T) {
	ctx := cloudLoopbackCtx()
	gc := NewGeminiGenerateContentDialect()
	gi := NewGeminiInteractionsDialect()

	var lastPath string
	var lastReq map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		lastPath = r.URL.Path
		raw, _ := io.ReadAll(r.Body)
		lastReq = nil
		_ = json.Unmarshal(raw, &lastReq)
		w.Header().Set("Content-Type", "application/json")
		switch {
		case strings.Contains(r.URL.Path, ":generateContent"):
			_ = json.NewEncoder(w).Encode(map[string]any{
				"responseId": "gem-resp-1",
				"candidates": []map[string]any{{
					"finishReason": "STOP",
					"content": map[string]any{
						"role": "model",
						"parts": []map[string]any{
							{"thought": true, "text": "inspecting audio and image", "thoughtSignature": "sig-gem-1"},
							{"functionCall": map[string]any{"id": "fc-1", "name": "tag_media", "args": map[string]any{"label": "cat"}}, "thoughtSignature": "sig-fc-1"},
						},
					},
				}},
				"usageMetadata": map[string]any{"promptTokenCount": 30, "candidatesTokenCount": 12},
			})
		case strings.HasSuffix(r.URL.Path, "/interactions"):
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":     "inter-day0-1",
				"object": "interaction",
				"model":  lastReq["model"],
				"status": "completed",
				"steps": []map[string]any{
					{"type": "thought", "signature": "sig-int-1", "summary": []map[string]any{{"type": "text", "text": "reasoning summary"}}},
					{"type": "model_output", "content": []map[string]any{{"type": "text", "text": "day0-interactions-ok"}}},
				},
				"usage": map[string]any{"total_input_tokens": 10, "total_tokens": 25},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	// Multimodal (image + wav) SIMULTANEOUSLY with tools + thinkingConfig (fixes gemini38_flash_base exclusion!).
	media := captureCloudTestMedia(t, gc, nil, map[string]cloudTestArtifact{
		"img-0": {id: "img-0", mime: "image/png", data: makeCloudTestPNG(t, 2, 2, color.NRGBA{R: 1, G: 2, B: 3, A: 255})},
		"aud-1": {id: "aud-1", mime: "audio/wav", data: makeCloudTestWAV()},
	}, []mediacustody.CaptureInput{
		{Role: mediacustody.RoleSource, ArtifactID: "img-0"},
		{Role: mediacustody.RoleReference, ArtifactID: "aud-1"},
	})

	res, err := gc.GenerateSync(ctx, DialectTarget{
		Provider: "gemini",
		ModelID:  "gemini-day0-flash-2027",
		Endpoint: srv.URL,
		APIKey:   "AIza-test",
	}, &TextRequest{
		Messages: []TextMessage{{
			Role: TextMessageRoleUser,
			Parts: []TextContentPart{
				{Kind: TextContentPartKindText, Text: "Tag this media"},
				{Kind: TextContentPartKindMediaRef, MediaRole: mediacustody.RoleSource, MediaOrdinal: 0},
				{Kind: TextContentPartKindMediaRef, MediaRole: mediacustody.RoleReference, MediaOrdinal: 0},
			},
		}},
		Tools: []TextToolDefinition{{
			Name:                 "tag_media",
			ParametersJSONSchema: json.RawMessage(`{"type":"object","properties":{"label":{"type":"string"}},"required":["label"]}`),
		}},
		ToolChoice: &TextToolChoice{Mode: "tool", ToolName: "tag_media"},
		Reasoning:  &TextReasoningOptions{Mode: "on", Effort: "medium", IncludeSummary: true},
	}, media)
	if err != nil {
		t.Fatalf("gemini.generate_content multimodal+tools failed: %v", err)
	}
	if len(res.ToolCalls) != 1 || res.ToolCalls[0].Name != "tag_media" || res.ToolCalls[0].ThoughtSignature != "sig-fc-1" {
		t.Fatalf("unexpected tool calls: %+v", res.ToolCalls)
	}
	if res.ReasoningText != "inspecting audio and image" || lastReq["tools"] == nil || lastReq["toolConfig"] == nil {
		t.Fatalf("multimodal+tools+thinking not preserved: res=%+v req=%+v", res, lastReq)
	}

	// gemini.interactions on arbitrary Day-0 model (no gemini-4-argon lock).
	intRes, err := gi.GenerateSync(ctx, DialectTarget{
		Provider: "gemini",
		ModelID:  "gemini-day0-interactions-2027",
		Endpoint: srv.URL,
		APIKey:   "AIza-test",
	}, &TextRequest{
		Messages:  []TextMessage{{Role: TextMessageRoleUser, Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "hello"}}}},
		Reasoning: &TextReasoningOptions{Mode: "on", Effort: "low", IncludeSummary: true},
	}, nil)
	if err != nil {
		t.Fatalf("gemini.interactions Day-0 failed: %v", err)
	}
	if lastPath != "/v1beta/interactions" || intRes.Text != "day0-interactions-ok" || intRes.ReasoningText != "reasoning summary" {
		t.Fatalf("unexpected interactions result: path=%q res=%+v", lastPath, intRes)
	}
}

func TestCloudGeminiGenerateContentJSONSchemaFields(t *testing.T) {
	ctx := cloudLoopbackCtx()
	gc := NewGeminiGenerateContentDialect()

	var capturedBody map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, err := io.ReadAll(r.Body)
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		capturedBody = nil
		if err := json.Unmarshal(raw, &capturedBody); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"responseId": "gem-json-schema-1",
			"candidates": []map[string]any{{
				"finishReason": "STOP",
				"content": map[string]any{
					"role": "model",
					"parts": []map[string]any{
						{"text": `{"status":"ok","meta":{"count":7}}`},
					},
				},
			}},
			"usageMetadata": map[string]any{"promptTokenCount": 12, "candidatesTokenCount": 8},
		})
	}))
	defer srv.Close()

	nestedSchema := json.RawMessage(`{
		"type": "object",
		"properties": {
			"status": {"type": "string"},
			"meta": {
				"type": "object",
				"properties": {"count": {"type": "integer"}},
				"required": ["count"],
				"additionalProperties": false
			}
		},
		"required": ["status", "meta"],
		"additionalProperties": false
	}`)

	res, err := gc.GenerateSync(ctx, DialectTarget{
		Provider:      "gemini",
		ModelID:       "gemini-3.5-flash-lite",
		Endpoint:      srv.URL,
		APIKey:        "AIza-test",
		AllowLoopback: true,
	}, &TextRequest{
		Messages: []TextMessage{{
			Role:  TextMessageRoleUser,
			Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "Return status and meta"}},
		}},
		StructuredOutput: &TextStructuredOutput{
			Mode:       "json_schema",
			JSONSchema: nestedSchema,
		},
		Tools: []TextToolDefinition{{
			Name:                 "lookup_status",
			Description:          "Lookup nested status payload",
			ParametersJSONSchema: nestedSchema,
		}},
	}, nil)
	if err != nil {
		t.Fatalf("gemini.generate_content json_schema+tools failed: %v", err)
	}
	if res.Text != `{"status":"ok","meta":{"count":7}}` {
		t.Fatalf("unexpected text output: %q", res.Text)
	}

	genCfg, ok := capturedBody["generationConfig"].(map[string]any)
	if !ok {
		t.Fatalf("missing generationConfig in request: %#v", capturedBody)
	}
	if _, hasLegacy := genCfg["responseSchema"]; hasLegacy {
		t.Fatalf("must not emit restricted OpenAPI responseSchema field: %#v", genCfg)
	}
	respSchema, ok := genCfg["responseJsonSchema"].(map[string]any)
	if !ok {
		t.Fatalf("missing generationConfig.responseJsonSchema: %#v", genCfg)
	}
	if got, ok := respSchema["additionalProperties"].(bool); !ok || got {
		t.Fatalf("responseJsonSchema root additionalProperties=%#v, want false", respSchema["additionalProperties"])
	}
	respProps, _ := respSchema["properties"].(map[string]any)
	respMeta, _ := respProps["meta"].(map[string]any)
	if got, ok := respMeta["additionalProperties"].(bool); !ok || got {
		t.Fatalf("responseJsonSchema nested meta.additionalProperties=%#v, want false", respMeta["additionalProperties"])
	}

	toolsList, ok := capturedBody["tools"].([]any)
	if !ok || len(toolsList) != 1 {
		t.Fatalf("unexpected tools payload: %#v", capturedBody["tools"])
	}
	toolGroup, _ := toolsList[0].(map[string]any)
	decls, ok := toolGroup["functionDeclarations"].([]any)
	if !ok || len(decls) != 1 {
		t.Fatalf("unexpected functionDeclarations: %#v", toolGroup)
	}
	decl, _ := decls[0].(map[string]any)
	if _, hasLegacy := decl["parameters"]; hasLegacy {
		t.Fatalf("must not emit restricted OpenAPI parameters field: %#v", decl)
	}
	paramSchema, ok := decl["parametersJsonSchema"].(map[string]any)
	if !ok {
		t.Fatalf("missing functionDeclarations[0].parametersJsonSchema: %#v", decl)
	}
	if got, ok := paramSchema["additionalProperties"].(bool); !ok || got {
		t.Fatalf("parametersJsonSchema root additionalProperties=%#v, want false", paramSchema["additionalProperties"])
	}
	paramProps, _ := paramSchema["properties"].(map[string]any)
	paramMeta, _ := paramProps["meta"].(map[string]any)
	if got, ok := paramMeta["additionalProperties"].(bool); !ok || got {
		t.Fatalf("parametersJsonSchema nested meta.additionalProperties=%#v, want false", paramMeta["additionalProperties"])
	}
}

func TestCloudBedrockConverseSyncAndEventStream(t *testing.T) {
	d := NewBedrockConverseDialect()
	ctx := cloudLoopbackCtx()

	var lastPath, lastAuth string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		lastPath = r.URL.Path
		lastAuth = r.Header.Get("Authorization")
		if strings.HasSuffix(r.URL.Path, "/converse-stream") {
			w.Header().Set("Content-Type", "application/vnd.amazon.eventstream")
			_, _ = w.Write(encodeBedrockEventStreamFrame(t, "event", "messageStart", []byte(`{"role":"assistant"}`)))
			_, _ = w.Write(encodeBedrockEventStreamFrame(t, "event", "contentBlockDelta", []byte(`{"contentBlockIndex":0,"delta":{"text":"nova-stream-ok"}}`)))
			_, _ = w.Write(encodeBedrockEventStreamFrame(t, "event", "contentBlockStop", []byte(`{"contentBlockIndex":0}`)))
			_, _ = w.Write(encodeBedrockEventStreamFrame(t, "event", "messageStop", []byte(`{"stopReason":"end_turn"}`)))
			_, _ = w.Write(encodeBedrockEventStreamFrame(t, "event", "metadata", []byte(`{"usage":{"inputTokens":9,"outputTokens":4}}`)))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"output": map[string]any{
				"message": map[string]any{
					"role":    "assistant",
					"content": []map[string]any{{"text": "bedrock-converse-ok"}},
				},
			},
			"stopReason": "end_turn",
			"usage":      map[string]any{"inputTokens": 12, "outputTokens": 6},
		})
	}))
	defer srv.Close()

	target := DialectTarget{
		Provider:          "bedrock",
		ModelID:           "amazon.nova-day0-unlisted:0",
		ProviderBindingID: "us.amazon.nova-day0-unlisted:0",
		Endpoint:          srv.URL,
		APIKey:            "bedrock-key-123",
		AllowLoopback:     true,
	}
	res, err := d.GenerateSync(ctx, target, &TextRequest{
		Messages: []TextMessage{{Role: TextMessageRoleUser, Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "hi"}}}},
	}, nil)
	if err != nil {
		t.Fatalf("bedrock.converse sync failed: %v", err)
	}
	if lastAuth != "Bearer bedrock-key-123" || !strings.Contains(lastPath, "/converse") || res.Text != "bedrock-converse-ok" {
		t.Fatalf("unexpected bedrock sync: auth=%q path=%q res=%+v", lastAuth, lastPath, res)
	}

	var streamed strings.Builder
	err = d.GenerateStream(ctx, target, &TextRequest{
		Messages: []TextMessage{{Role: TextMessageRoleUser, Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "hi"}}}},
	}, nil, TextStreamEmitterFunc(func(delta TextStreamDelta) error {
		streamed.WriteString(delta.TextDelta)
		return nil
	}))
	if err != nil || streamed.String() != "nova-stream-ok" {
		t.Fatalf("bedrock.converse stream failed: text=%q err=%v", streamed.String(), err)
	}
}

// ---------------------------------------------------------------------------
// 3. TypeSafe System One (Decide + DiscardBody Privacy Boundary + Strict Bounds)
// ---------------------------------------------------------------------------

func TestCloudTypeSafeSystemOneBoundsAndDiscardBodyPrivacy(t *testing.T) {
	d := NewTypeSafeSystemOneDialect()
	ctx := cloudLoopbackCtx()

	secretLeak := "SUPER_SECRET_USER_PII_DO_NOT_LEAK_12345"
	mode := "ok"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch mode {
		case "error":
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusBadRequest)
			_, _ = fmt.Fprintf(w, `{"error":{"code":"bad_input","message":%q}}`, secretLeak)
		case "bad_prob":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"answers":{"q1":{"type":"choice","choice":"a","probabilities":{"a":1.5,"b":0.2}}}}`))
		case "unknown_choice":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"answers":{"q1":{"type":"choice","choice":"z","probabilities":{"a":0.8,"b":0.2}}}}`))
		default:
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"answers":{"q1":{"type":"choice","choice":"a","probabilities":{"a":0.8,"b":0.2}}},"usage":{"input_tokens":5,"output_tokens":2}}`))
		}
	}))
	defer srv.Close()

	req := &DecideRequest{
		Spec: &runtimev1.TextDecideScenarioSpec{
			State: &runtimev1.TextDecisionContent{Value: &runtimev1.TextDecisionContent_Text{Text: "pick one"}},
			Questions: []*runtimev1.TextDecisionQuestion{{
				Id: "q1", Instructions: &runtimev1.TextDecisionContent{Value: &runtimev1.TextDecisionContent_Text{Text: "which?"}},
				Kind: &runtimev1.TextDecisionQuestion_Choice{Choice: &runtimev1.TextDecisionChoice{Candidates: []*runtimev1.TextDecisionCandidate{
					{Id: "a", Description: &runtimev1.TextDecisionContent{Value: &runtimev1.TextDecisionContent_Text{Text: "opt A"}}},
					{Id: "b", Description: &runtimev1.TextDecisionContent{Value: &runtimev1.TextDecisionContent_Text{Text: "opt B"}}},
				}}},
			}},
		},
	}
	target := DialectTarget{Provider: "typesafe", ModelID: "systemone-day0-v9", Endpoint: srv.URL, APIKey: "ts-key", AllowLoopback: true}

	res, err := d.Decide(ctx, target, req)
	if err != nil || res.Usage == nil || res.Usage.GetInputTokens() != 5 {
		t.Fatalf("typesafe.systemone valid call failed: res=%+v err=%v", res, err)
	}

	// Error body MUST be discarded completely (never leak secretLeak!).
	mode = "error"
	_, err = d.Decide(ctx, target, req)
	diagErr, ok := aidiagnostic.FromError(err)
	if !ok || diagErr.Diagnostic.Layer != aidiagnostic.UpstreamOrEngine {
		t.Fatalf("expected UpstreamOrEngine diagnostic, got %v", err)
	}
	if strings.Contains(diagErr.Diagnostic.UpstreamMessage, secretLeak) || strings.Contains(diagErr.Error(), secretLeak) {
		t.Fatalf("TypeSafe DiscardBody privacy boundary violated: %+v", diagErr)
	}

	// Out-of-bounds probability > 1 MUST fail with REJECTION_LAYER_WIRE_DECODE.
	mode = "bad_prob"
	_, err = d.Decide(ctx, target, req)
	assertDiagnosticLayer(t, err, aidiagnostic.WireDecode, "answers.q1.probabilities")

	// Unknown selected choice MUST fail with REJECTION_LAYER_WIRE_DECODE.
	mode = "unknown_choice"
	_, err = d.Decide(ctx, target, req)
	assertDiagnosticLayer(t, err, aidiagnostic.WireDecode, "answers.q1.choice")
}

// ---------------------------------------------------------------------------
// 4. All 5 Embed Dialects + Both Rerank Dialects
// ---------------------------------------------------------------------------

func TestCloudEmbedAndRerankDialectsDay0AndMultimodal(t *testing.T) {
	ctx := cloudLoopbackCtx()

	var seenPaths []string
	var lastBody map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenPaths = append(seenPaths, r.URL.Path)
		raw, _ := io.ReadAll(r.Body)
		lastBody = nil
		_ = json.Unmarshal(raw, &lastBody)
		w.Header().Set("Content-Type", "application/json")
		switch {
		case strings.HasSuffix(r.URL.Path, "/v1/embeddings"):
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data":  []map[string]any{{"index": 0, "embedding": []float64{0.1, 0.2, 0.3}}},
				"usage": map[string]any{"prompt_tokens": 4},
			})
		case strings.Contains(r.URL.Path, ":batchEmbedContents"):
			_ = json.NewEncoder(w).Encode(map[string]any{
				"embeddings": []map[string]any{
					{"values": []float64{0.5, 0.6}},
					{"values": []float64{0.7, 0.8}},
				},
			})
		case strings.HasSuffix(r.URL.Path, "/v2/embed"):
			_ = json.NewEncoder(w).Encode(map[string]any{
				"embeddings": map[string]any{"float": [][]float64{{0.25, 0.75}}},
			})
		case strings.HasSuffix(r.URL.Path, "/embeddings/multimodal"):
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data":  map[string]any{"embedding": []float64{0.1, 0.2, 0.3, 0.4}},
				"usage": map[string]any{"prompt_tokens": 8},
			})
		case strings.HasSuffix(r.URL.Path, "/v2/embeddings"):
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": []map[string]any{{"index": 0, "embedding": []float64{0.9, 0.8, 0.7, 0.6, 0.5}}},
			})
		case strings.HasSuffix(r.URL.Path, "/v1/rerank") || strings.HasSuffix(r.URL.Path, "/v2/rerank"):
			_ = json.NewEncoder(w).Encode(map[string]any{
				"results": []map[string]any{
					{"index": 1, "relevance_score": 0.92},
					{"index": 0, "relevance_score": 0.35},
				},
			})
		case strings.HasSuffix(r.URL.Path, "/api/v1/services/rerank/text-rerank/text-rerank"):
			_ = json.NewEncoder(w).Encode(map[string]any{
				"output": map[string]any{
					"results": []map[string]any{
						{"index": 0, "relevance_score": 0.99},
						{"index": 1, "relevance_score": 0.40},
					},
				},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	// 1. openai.embeddings: zero-dim UNVERIFIED direct + encoding_format:"float".
	oe := NewOpenAIEmbeddingsDialect()
	oeRes, err := oe.Embed(ctx, DialectTarget{
		Provider: "openrouter", ModelID: "day0-embed-2027", Endpoint: srv.URL, APIKey: "sk-test", AllowLoopback: true,
		Quirks: &DialectQuirks{OpenRouterRequireParameters: true},
	}, &EmbedRequest{Texts: []string{"hello"}, Purpose: "retrieval_query"}, nil)
	if err != nil || oeRes.Dimension != 3 || lastBody["encoding_format"] != "float" {
		t.Fatalf("openai.embeddings failed: res=%+v body=%+v err=%v", oeRes, lastBody, err)
	}

	// 2. gemini.embed: batchEmbedContents + DisableTaskType quirk.
	ge := NewGeminiEmbedDialect()
	geRes, err := ge.Embed(ctx, DialectTarget{
		Provider: "gemini", ModelID: "gemini-embed-day0", Endpoint: srv.URL, APIKey: "AIza-test", AllowLoopback: true,
		Quirks: &DialectQuirks{UseBatchEndpoint: true, DisableTaskType: true},
	}, &EmbedRequest{Texts: []string{"a", "b"}, Purpose: "retrieval_document"}, nil)
	if err != nil || len(geRes.Vectors) != 2 || geRes.Dimension != 2 {
		t.Fatalf("gemini.embed failed: res=%+v err=%v", geRes, err)
	}
	reqs := lastBody["requests"].([]any)
	if _, hasTask := reqs[0].(map[string]any)["taskType"]; hasTask {
		t.Fatalf("DisableTaskType quirk did not suppress taskType: %+v", reqs[0])
	}

	// 3. cohere.embed_v2: truncate:"NONE".
	ce := NewCohereEmbedV2Dialect()
	ceRes, err := ce.Embed(ctx, DialectTarget{
		Provider: "cohere", ModelID: "embed-day0-v9", Endpoint: srv.URL, APIKey: "co-key", AllowLoopback: true,
	}, &EmbedRequest{Texts: []string{"doc"}}, nil)
	if err != nil || ceRes.Dimension != 2 || lastBody["truncate"] != "NONE" {
		t.Fatalf("cohere.embed_v2 failed: res=%+v body=%+v err=%v", ceRes, lastBody, err)
	}

	// 4. volcengine.multimodal_embed: consumes L1 REFERENCE image!
	ve := NewVolcengineMultimodalEmbedDialect()
	imgBytes := makeCloudTestPNG(t, 2, 2, color.NRGBA{R: 5, G: 6, B: 7, A: 255})
	veMedia := captureCloudTestMedia(t, ve, nil, map[string]cloudTestArtifact{
		"ref-img": {id: "ref-img", mime: "image/png", data: imgBytes},
	}, []mediacustody.CaptureInput{{Role: mediacustody.RoleReference, ArtifactID: "ref-img"}})
	veRes, err := ve.Embed(ctx, DialectTarget{
		Provider: "volcengine", ModelID: "doubao-embed-day0", Endpoint: srv.URL, APIKey: "ark-key", AllowLoopback: true,
	}, &EmbedRequest{Texts: []string{"caption"}}, veMedia)
	if err != nil || veRes.Dimension != 4 {
		t.Fatalf("volcengine.multimodal_embed failed: res=%+v err=%v", veRes, err)
	}
	parts := lastBody["input"].([]any)
	if len(parts) != 2 || parts[1].(map[string]any)["type"] != "image_url" {
		t.Fatalf("volcengine did not encode L1 REFERENCE image: %+v", parts)
	}

	// 5. qianfan.embed_v2: arbitrary Day-0 dimension (5, not locked to 384!).
	qe := NewQianfanEmbedV2Dialect()
	qeRes, err := qe.Embed(ctx, DialectTarget{
		Provider: "qianfan", ModelID: "bge-day0-unlisted", Endpoint: srv.URL, APIKey: "qf-key", AllowLoopback: true,
	}, &EmbedRequest{Texts: []string{"hello"}}, nil)
	if err != nil || qeRes.Dimension != 5 {
		t.Fatalf("qianfan.embed_v2 failed: res=%+v err=%v", qeRes, err)
	}

	// 6. cohere.rerank: /v2/rerank default AND /v1/rerank quirk.
	cr := NewCohereRerankDialect()
	crRes, err := cr.Rerank(ctx, DialectTarget{
		Provider: "cohere", ModelID: "rerank-day0", Endpoint: srv.URL, APIKey: "co-key", AllowLoopback: true,
		Quirks: &DialectQuirks{Flags: map[string]bool{QuirkFlagCohereRerankV1: true}},
	}, &RerankRequest{Query: "q", Documents: []RerankDocument{{ID: "d0", Text: "a"}, {ID: "d1", Text: "b"}}}, nil)
	if err != nil || len(crRes.Results) != 2 || crRes.Results[0].Index != 1 || seenPaths[len(seenPaths)-1] != "/v1/rerank" {
		t.Fatalf("cohere.rerank /v1 quirk failed: res=%+v paths=%v err=%v", crRes, seenPaths, err)
	}

	// 7. dashscope.rerank: multimodal image+text candidates consuming L1 REFERENCE!
	dr := NewDashScopeRerankDialect()
	drMedia := captureCloudTestMedia(t, dr, nil, map[string]cloudTestArtifact{
		"cand-0": {id: "cand-0", mime: "image/png", data: imgBytes},
	}, []mediacustody.CaptureInput{{Role: mediacustody.RoleReference, ArtifactID: "cand-0"}})
	ord0 := 0
	drRes, err := dr.Rerank(ctx, DialectTarget{
		Provider: "dashscope", ModelID: "qwen-rerank-day0", Endpoint: srv.URL, APIKey: "ds-key", AllowLoopback: true,
	}, &RerankRequest{
		Query: "find cat",
		Documents: []RerankDocument{
			{ID: "mm-0", Text: "cat photo", MediaOrdinal: &ord0},
			{ID: "txt-1", Text: "dog text"},
		},
	}, drMedia)
	if err != nil || len(drRes.Results) != 2 || drRes.Results[0].DocumentID != "mm-0" {
		t.Fatalf("dashscope.rerank multimodal failed: res=%+v err=%v", drRes, err)
	}
}

func TestReasoningWireLevelsRemainDistinctAndNoMediumIsInvented(t *testing.T) {
	for _, effort := range []string{"xhigh", "max"} {
		opt := &TextReasoningOptions{Mode: "on", Effort: effort}
		responses, chat, anthropic := map[string]any{}, map[string]any{}, map[string]any{}
		if err := encodeOpenAIResponsesReasoning(DialectOpenAIResponses, responses, opt, nil); err != nil {
			t.Fatal(err)
		}
		if err := encodeOpenAIChatReasoning(DialectOpenAIChatCompletions, chat, opt, nil); err != nil {
			t.Fatal(err)
		}
		if err := encodeAnthropicDialectReasoning(DialectAnthropicMessages, anthropic, opt, nil, false); err != nil {
			t.Fatal(err)
		}
		if responses["reasoning"].(map[string]any)["effort"] != effort || chat["reasoning_effort"] != effort || anthropic["output_config"].(map[string]any)["effort"] != effort {
			t.Fatalf("lost effort %s: %v %v %v", effort, responses, chat, anthropic)
		}
	}
	for _, encode := range []func(string, map[string]any, *TextReasoningOptions, *DialectQuirks) error{encodeOpenAIResponsesReasoning, encodeOpenAIChatReasoning} {
		body := map[string]any{}
		if err := encode("test", body, nil, nil); err != nil || len(body) != 0 {
			t.Fatalf("omission: %v %v", body, err)
		}
		if err := encode("test", body, &TextReasoningOptions{Mode: "on"}, nil); err == nil || len(body) != 0 {
			t.Fatalf("invented effort: %v %v", body, err)
		}
	}
	target := DialectTarget{Provider: "gemini", ModelID: "sample", Endpoint: "http://127.0.0.1:9", APIKey: "synthetic"}
	req := &TextRequest{Messages: []TextMessage{{Role: TextMessageRoleUser, Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "hello"}}}}, Reasoning: &TextReasoningOptions{Mode: "off"}}
	if _, _, err := NewGeminiInteractionsDialect().buildPayload(cloudLoopbackCtx(), target, req, nil, false); err == nil {
		t.Fatal("explicit off was silently discarded")
	}
	req.Reasoning = &TextReasoningOptions{Mode: "on", Effort: "xhigh"}
	b, _, err := NewGeminiInteractionsDialect().buildPayload(cloudLoopbackCtx(), target, req, nil, false)
	if err != nil || !bytes.Contains(b, []byte(`"thinking_level":"xhigh"`)) {
		t.Fatalf("xhigh: %s %v", b, err)
	}
}
