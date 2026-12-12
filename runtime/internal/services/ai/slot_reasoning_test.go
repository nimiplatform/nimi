package ai

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/structpb"
)

func slotReasoningDefaults(t *testing.T, activation, effort string) *structpb.Struct {
	t.Helper()
	pref := map[string]any{"activation": activation}
	if effort != "" {
		pref["effort"] = effort
	}
	d, err := structpb.NewStruct(map[string]any{"reasoning": pref})
	if err != nil {
		t.Fatal(err)
	}
	return d
}

func TestSlotReasoningWholeRequestPrecedence(t *testing.T) {
	for _, tc := range []struct {
		name    string
		request *runtimev1.ReasoningConfig
	}{
		{"inherit", nil},
		{"empty", &runtimev1.ReasoningConfig{}},
		{"off", &runtimev1.ReasoningConfig{Activation: runtimev1.ReasoningActivation_REASONING_ACTIVATION_DISABLED}},
		{"low", &runtimev1.ReasoningConfig{
			Activation: runtimev1.ReasoningActivation_REASONING_ACTIVATION_ADAPTIVE,
			Intensity:  &runtimev1.ReasoningConfig_Effort{Effort: runtimev1.ReasoningEffort_REASONING_EFFORT_LOW},
		}},
		{"budget", &runtimev1.ReasoningConfig{
			Activation: runtimev1.ReasoningActivation_REASONING_ACTIVATION_REQUIRED,
			Intensity:  &runtimev1.ReasoningConfig_ExactBudgetTokens{ExactBudgetTokens: 256},
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			input := &runtimev1.TextGenerateScenarioSpec{Reasoning: tc.request}
			before := proto.Clone(input)
			defaults := slotReasoningDefaults(t, "required", "high")
			local, err := normalizeLocalTextRequest(input, defaults)
			if err != nil {
				t.Fatal(err)
			}
			if !proto.Equal(input, before) {
				t.Fatal("mutated caller")
			}
			cloud := proto.Clone(input).(*runtimev1.TextGenerateScenarioSpec)
			if err := applyCloudTextDefaults(cloud, defaults); err != nil {
				t.Fatal(err)
			}
			if !proto.Equal(local.Reasoning, cloud.Reasoning) {
				t.Fatalf("local=%v cloud=%v", local.Reasoning, cloud.Reasoning)
			}
			if tc.request.GetActivation() == 0 {
				if local.Reasoning.GetEffort() != runtimev1.ReasoningEffort_REASONING_EFFORT_HIGH || local.Reasoning.GetPresentation() != runtimev1.ReasoningPresentation_REASONING_PRESENTATION_HIDDEN {
					t.Fatalf("slot not inherited: %v", local.Reasoning)
				}
			} else if local.Reasoning.Activation != tc.request.Activation ||
				local.Reasoning.GetEffort() != tc.request.GetEffort() ||
				local.Reasoning.GetExactBudgetTokens() != tc.request.GetExactBudgetTokens() {
				t.Fatalf("request was merged: %v", local.Reasoning)
			}
		})
	}
}

func TestCloudReasoningSlotWireAndNoSilentDowngrade(t *testing.T) {
	var calls atomic.Int32
	bodies := make(chan map[string]any, 10)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
		}
		bodies <- body
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"id":"test","model":"day-zero","choices":[{"index":0,"message":{"role":"assistant","content":"ok"},"finish_reason":"stop"}],"usage":{"prompt_tokens":8,"completion_tokens":2}}`)
	}))
	defer server.Close()
	f := newManagedCloudScenarioTestFixture(t, "openai", "gpt-6-luna", server.URL+"/v1", Config{AllowLoopbackEndpoint: true})
	for _, tc := range []struct {
		name, effort, want string
		off                bool
	}{
		{"omitted", "", "", false}, {"maximum", "maximum", "max", false}, {"extra high", "xhigh", "xhigh", false},
		{"explicit off", "high", "none", true}, {"no synthetic medium", "model_default", "unsupported", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			intent := executionintent.Intent{
				CapabilityContract: aicapabilities.TextGenerate, Route: runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD,
				ConnectorRef: f.connectorID,
				CloudModelTarget: &runtimev1.CloudModelTarget{
					Provider: "openai", ModelId: "day-zero", WireDialect: nimillm.DialectOpenAIChatCompletions,
					TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DIRECT,
				},
			}
			if tc.effort != "" {
				intent.Defaults = slotReasoningDefaults(t, "required", tc.effort)
				intent.Defaults.Fields["maxTokens"] = structpb.NewNumberValue(128)
				intent.Defaults.Fields["topP"] = structpb.NewNumberValue(0.75)
			}
			ctx := executionintent.WithIntent(scenarioJobUserContext("app.test", "user-001"), intent)
			spec := &runtimev1.TextGenerateScenarioSpec{Input: []*runtimev1.ChatMessage{{Role: "user", Content: "hello"}}}
			if tc.off {
				spec.Reasoning = &runtimev1.ReasoningConfig{Activation: runtimev1.ReasoningActivation_REASONING_ACTIVATION_DISABLED}
				spec.MaxTokens = proto.Int32(64)
			}
			before := calls.Load()
			_, err := f.service.ExecuteScenario(ctx, &runtimev1.ExecuteScenarioRequest{
				Head: &runtimev1.ScenarioRequestHead{AppId: "app.test", SubjectUserId: "user-001"}, ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
				Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{TextGenerate: spec}},
			})
			if tc.want == "unsupported" {
				if code, _ := grpcerr.ExtractReasonCode(err); code != runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED || calls.Load() != before {
					t.Fatalf("error=%v calls=%d", err, calls.Load())
				}
				return
			}
			if err != nil || calls.Load() != before+1 {
				t.Fatalf("execute: %v calls=%d", err, calls.Load())
			}
			body := <-bodies
			if tc.effort != "" {
				limit := float64(128)
				if tc.off {
					limit = 64
				}
				if body["max_tokens"] != limit || body["top_p"] != 0.75 {
					t.Errorf("slot sampling and output limit on wire: max_tokens=%v top_p=%v", body["max_tokens"], body["top_p"])
				}
			}
			got, exists := body["reasoning_effort"]
			if (tc.want == "" && exists) || (tc.want != "" && got != tc.want) {
				t.Fatalf("wire effort=%v want %q", got, tc.want)
			}
		})
	}
}

func TestAnthropicManualBudgetReplacesAdaptiveSlot(t *testing.T) {
	f, _ := anthropicAppFixture(t, func(w http.ResponseWriter, req *http.Request) {
		var body map[string]any
		if err := json.NewDecoder(req.Body).Decode(&body); err != nil {
			t.Error(err)
		}
		thinking, _ := body["thinking"].(map[string]any)
		if thinking["type"] != "enabled" || thinking["budget_tokens"] != float64(1024) || body["output_config"] != nil {
			t.Errorf("manual budget must replace the slot effort: %v", body)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"content":[{"type":"text","text":"ok"}],"stop_reason":"end_turn","usage":{"input_tokens":8,"output_tokens":3}}`)
	})
	ctx := executionintent.WithIntent(scenarioJobUserContext("app.anthropic", "user-001"), executionintent.Intent{
		CapabilityContract: aicapabilities.TextGenerate, Route: runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD,
		ConnectorRef: f.connectorID, CloudModelTarget: cloudModelTargetForDescriptor(f.descriptor, "text.generate"),
		Defaults: slotReasoningDefaults(t, "adaptive", "high"),
	})
	spec := &runtimev1.TextGenerateScenarioSpec{
		Input: []*runtimev1.ChatMessage{{Role: "user", Content: "hello"}},
		Reasoning: &runtimev1.ReasoningConfig{
			Activation: runtimev1.ReasoningActivation_REASONING_ACTIVATION_REQUIRED,
			Intensity:  &runtimev1.ReasoningConfig_ExactBudgetTokens{ExactBudgetTokens: 1024},
		},
	}
	_, err := f.service.ExecuteScenario(ctx, &runtimev1.ExecuteScenarioRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: "app.anthropic", SubjectUserId: "user-001"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
		Spec:         &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{TextGenerate: spec}},
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestExternalReasoningSlotCapturedBeforeAdmission(t *testing.T) {
	adapter := &stubExternalTextEmbedAdapter{discovered: []externalexec.DiscoveredTarget{{
		TargetID: "test:latest", CapabilityContract: aicapabilities.TextGenerate,
		OllamaModel: &externalexec.OllamaTargetMetadata{
			ModelName: "test:latest", Digest: "sha256:test", DeclaredCapabilities: []string{"completion", "thinking"},
			Thinking: &externalexec.OllamaThinkingValues{Levels: []string{"low", "high"}, Off: true},
		},
		TextBehaviors: []*runtimev1.TextBehaviorCapabilityProjection{{
			Kind: runtimev1.TextBehaviorKind_TEXT_BEHAVIOR_KIND_REASONING, ImplementationSupported: true,
			ConfigurationState: runtimev1.TextBehaviorConfigurationState_TEXT_BEHAVIOR_CONFIGURATION_STATE_CONFIGURED,
		}},
	}}}
	svc, _, id := newExternalSyncTestFixture(t, adapter)
	for _, tc := range []struct {
		name, level string
		override    bool
		want        string
	}{
		{"inherit", "high", false, "high"},
		{"unavailable level", "medium", false, "unsupported"},
		{"override", "medium", true, "low"},
		{"no boolean on", "model_default", false, "unsupported"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			defaults := slotReasoningDefaults(t, "required", tc.level)
			defaults.Fields["maxTokens"] = structpb.NewNumberValue(128)
			defaults.Fields["topP"] = structpb.NewNumberValue(0.75)
			defaults.Fields["topK"] = structpb.NewNumberValue(20)
			defaults.Fields["presencePenalty"] = structpb.NewNumberValue(0)
			defaults.Fields["frequencyPenalty"] = structpb.NewNumberValue(0.5)
			ctx := executionintent.WithIntent(scenarioJobUserContext("app.ext", "acct-ext-1"), executionintent.Intent{
				CapabilityContract: aicapabilities.TextGenerate, Route: runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
				ExternalExecutorRef: id, ExternalTargetRef: "test:latest", Defaults: defaults,
			})
			spec := &runtimev1.TextGenerateScenarioSpec{Input: []*runtimev1.ChatMessage{{Role: "user", Content: "hello"}}}
			if tc.override {
				spec.Reasoning = &runtimev1.ReasoningConfig{
					Activation: runtimev1.ReasoningActivation_REASONING_ACTIVATION_REQUIRED,
					Intensity:  &runtimev1.ReasoningConfig_Effort{Effort: runtimev1.ReasoningEffort_REASONING_EFFORT_LOW},
				}
			}
			before := adapter.syncCalls
			_, err := svc.ExecuteScenario(ctx, &runtimev1.ExecuteScenarioRequest{
				Head:         &runtimev1.ScenarioRequestHead{AppId: "app.ext", SubjectUserId: "acct-ext-1"},
				ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
				Spec:         &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{TextGenerate: spec}},
			})
			if tc.want == "unsupported" {
				if code, _ := grpcerr.ExtractReasonCode(err); code != runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED || adapter.syncCalls != before {
					t.Fatalf("error=%v dispatches=%d", err, adapter.syncCalls)
				}
			} else if err != nil || adapter.lastTextCapture.Reasoning.Effort != tc.want {
				t.Fatalf("capture=%v error=%v", adapter.lastTextCapture, err)
			} else if c := adapter.lastTextCapture; c.MaxTokens == nil || *c.MaxTokens != 128 ||
				c.TopP == nil || *c.TopP != 0.75 || c.TopK == nil || *c.TopK != 20 ||
				c.PresencePenalty == nil || *c.PresencePenalty != 0 || c.FrequencyPenalty == nil || *c.FrequencyPenalty != 0.5 {
				t.Errorf("slot sampling and output limit missing from external request: %+v", c)
			}
		})
	}
}

func TestIncompatibleSavedEffortFailsAtCaptureAndExplicitOverrideWins(t *testing.T) {
	for _, tc := range []struct {
		provider, model, dialect string
		accepted                 runtimev1.ReasoningEffort
	}{
		{"gemini", "gemini-4-carbon", nimillm.DialectGeminiGenerateContent, runtimev1.ReasoningEffort_REASONING_EFFORT_HIGH},
		{"deepseek", "deepseek-flash", nimillm.DialectOpenAIChatCompletions, runtimev1.ReasoningEffort_REASONING_EFFORT_MAXIMUM},
	} {
		t.Run(tc.provider, func(t *testing.T) {
			f := newManagedCloudScenarioTestFixture(t, tc.provider, tc.model, "", Config{})
			const appID = "app.reasoning-test"
			pref := slotReasoningDefaults(t, "required", "xhigh")
			target := &runtimev1.CloudModelTarget{
				Provider: tc.provider, ModelId: tc.model, WireDialect: tc.dialect,
				TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_CATALOG,
			}
			capability := &runtimev1.AIConfigCapabilityIntent{
				CapabilityContract: aicapabilities.TextGenerate, Defaults: pref,
				Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
					ConnectorRef: f.connectorID, Target: target,
				}},
			}
			receipt, err := f.service.OverwriteAppAIConfig(protectedAppAIConfigPrincipalContext("user-001", appID),
				&runtimev1.OverwriteAppAIConfigRequest{Config: appAIConfig(appID, capability), ExpectedRevision: "0"})
			if err != nil || !receipt.GetCommitted() || !proto.Equal(receipt.GetConfig().GetCapabilities()[0].Defaults, pref) {
				t.Fatalf("incompatible preference should save without edits: %v, %v", receipt, err)
			}
			ctx := executionintent.WithIntent(scenarioJobUserContext(appID, "user-001"), executionintent.Intent{
				CapabilityContract: aicapabilities.TextGenerate, Route: runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD,
				ConnectorRef: f.connectorID, CloudModelTarget: target, Defaults: pref,
			})
			head := &runtimev1.ScenarioRequestHead{AppId: appID, SubjectUserId: "user-001"}
			spec := &runtimev1.TextGenerateScenarioSpec{Input: []*runtimev1.ChatMessage{{Role: "user", Content: "hello"}}}
			request := &runtimev1.ExecuteScenarioRequest{Head: head, ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
				Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{TextGenerate: spec}}}
			_, err = f.service.captureCloudTextEffectiveInputs(ctx, head, request, runtimev1.ExecutionMode_EXECUTION_MODE_SYNC)
			if code, _ := grpcerr.ExtractReasonCode(err); code != runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED {
				t.Fatalf("capture = %v", err)
			}
			if diag, ok := aidiagnostic.Extract(err); !ok || diag.Layer != aidiagnostic.DialectSurface || diag.Field != "reasoning" {
				t.Fatalf("missing diagnostic: %+v", diag)
			}
			spec.Reasoning = &runtimev1.ReasoningConfig{
				Activation: runtimev1.ReasoningActivation_REASONING_ACTIVATION_REQUIRED,
				Intensity:  &runtimev1.ReasoningConfig_Effort{Effort: tc.accepted},
			}
			result, err := f.service.captureCloudTextEffectiveInputs(ctx, head, request, runtimev1.ExecutionMode_EXECUTION_MODE_SYNC)
			if err != nil {
				t.Fatalf("explicit compatible override rejected: %v", err)
			}
			result.release()
		})
	}
}
