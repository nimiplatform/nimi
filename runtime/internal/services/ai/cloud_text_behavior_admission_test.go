package ai

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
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
		_, _ = fmt.Fprint(w, `{"id":"chatcmpl-1","choices":[{"index":0,"message":{"role":"assistant","content":"{\"ok\":true}","tool_calls":[{"id":"call_1","type":"function","function":{"name":"lookup","arguments":"{}"}}]},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":3}}`)
	}))
	defer server.Close()

	fixture := newManagedCloudScenarioTestFixture(t, "openai", "gpt-4o-mini", server.URL, Config{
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
