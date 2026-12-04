package nimillm_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/textbehavior"
)

func TestAnthropicMessagesTransportEnforcesMaxRequestBytesForAllModels(t *testing.T) {
	adapter, err := textbehavior.NewAdapter(
		textbehavior.AdapterCapture{
			AdapterID:             "anthropic.messages",
			Version:               "1",
			RequestSerializerID:   "anthropic/messages-adaptive/request/v1",
			NonStreamParserID:     "anthropic/messages-adaptive/nonstream/v1",
			StreamAssemblerID:     "anthropic/messages-adaptive/stream/v1",
			ProcessIdentityImpact: textbehavior.ProcessIdentityUnaffected,
		},
		capabilitydriver.AnthropicAdaptiveTextBehaviorRequestSerializer,
		capabilitydriver.AnthropicAdaptiveTextBehaviorNonStreamParser,
		capabilitydriver.AnthropicAdaptiveTextBehaviorStreamAssembler,
	)
	if err != nil {
		t.Fatal(err)
	}
	spec := &runtimev1.TextGenerateScenarioSpec{
		Input: []*runtimev1.ChatMessage{{Role: "user", Content: "hello"}},
	}
	invocation, err := adapter.Bind(spec)
	if err != nil {
		t.Fatal(err)
	}
	normalWire, err := invocation.Serialize(false)
	if err != nil {
		t.Fatal(err)
	}

	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
			return
		}
		if r.URL.Path != "/v1/messages" || body["model"] == "" {
			t.Errorf("unexpected Anthropic request: %s %+v", r.URL.Path, body)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = fmt.Fprintf(w, `{"id":"msg1","type":"message","role":"assistant","model":%q,"content":[{"type":"text","text":"ok"}],"stop_reason":"end_turn","usage":{"input_tokens":4,"output_tokens":2}}`, body["model"])
	}))
	defer server.Close()

	provider := nimillm.NewCloudProvider(nimillm.CloudConfig{})
	// Non-Sonnet-5.5 Anthropic models must dispatch normally when within the envelope limit.
	for _, modelID := range []string{"claude-opus-5-5", "claude-sonnet-4-6"} {
		target := &nimillm.RemoteTarget{
			ProviderType:    "anthropic",
			Endpoint:        server.URL,
			APIKey:          "sk-ant-api-test",
			ProviderModelID: modelID,
			AllowLoopback:   true,
		}
		result, err := provider.ExecuteTextBehaviorWithTarget(context.Background(), modelID, target, invocation, normalWire, nil)
		if err != nil || len(result.Items) != 1 || result.Items[0].Text != "ok" {
			t.Fatalf("%s normal request failed: result=%+v err=%v", modelID, result, err)
		}
	}
	if calls.Load() != 2 {
		t.Fatalf("expected 2 normal dispatches, got %d", calls.Load())
	}

	// An oversized serialized payload (> AnthropicMessagesMaxRequestBytes) must be
	// rejected before dispatch for ANY Anthropic model, not only claude-sonnet-5-5.
	oversizedPayload := []byte(`{"max_tokens":16,"messages":[{"role":"user","content":"` + strings.Repeat("a", capabilitydriver.AnthropicMessagesMaxRequestBytes) + `"}]}`)
	oversizedWire := textbehavior.SerializedRequest{
		ContentType: "application/json",
		Payload:     oversizedPayload,
	}
	target := &nimillm.RemoteTarget{
		ProviderType:    "anthropic",
		Endpoint:        server.URL,
		APIKey:          "sk-ant-api-test",
		ProviderModelID: "claude-opus-5-5",
		AllowLoopback:   true,
	}
	_, err = provider.ExecuteTextBehaviorWithTarget(context.Background(), "claude-opus-5-5", target, invocation, oversizedWire, nil)
	if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_INPUT_INVALID {
		t.Fatalf("oversized claude-opus-5-5 request: got err=%v, want AI_INPUT_INVALID", err)
	}
	if calls.Load() != 2 {
		t.Fatalf("oversized Anthropic request reached provider: calls=%d", calls.Load())
	}
}
