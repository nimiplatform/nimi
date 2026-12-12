package ai

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
)

func TestConfiguredCloudRerankScenario(t *testing.T) {
	const appID, userID = "app.rerank", "user-001"
	called := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		called++
		if r.URL.Path != "/v2/rerank" || r.Header.Get("Authorization") != "Bearer test-key" {
			t.Error("expected a v2 request using the credential captured at admission")
		}
		_, _ = io.WriteString(w, `{"results":[{"index":1,"relevance_score":0.9},{"index":0,"relevance_score":0.1}]}`)
	}))
	defer server.Close()
	f := newManagedCloudScenarioTestFixture(t, "cohere", "rerank-v5.0-pro", server.URL, Config{CloudProviders: map[string]nimillm.ProviderCredentials{}, AllowLoopbackEndpoint: true})
	options, _, err := connector.ListAIConfigCloudTargetOptions(context.Background(), f.service.connStore, f.service.speechCatalog, userID, &runtimev1.AIConfigCloudTargetOptionsQuery{CapabilityContract: "text.rerank", ConnectorRef: f.connectorID, Search: "rerank-v5.0-pro"}, 100)
	if err != nil || len(options) != 1 {
		t.Fatalf("rerank route options=%v error=%v", options, err)
	}
	selected := options[0]
	ctx := scenarioJobUserContext(appID, userID)
	cfg := appAIConfig(appID, &runtimev1.AIConfigCapabilityIntent{CapabilityContract: "text.rerank", Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{ConnectorRef: f.connectorID, Target: selected.Target}}})
	if err = overwriteAIConfigStoreForTest(ctx, f.service.aiConfigStore, userID, cfg); err != nil {
		t.Fatal(err)
	}
	// Rotate the connector after the Job captures its inputs and before dispatch.
	jobs, _ := newDurableScenarioJobStoreForFailureTest(t)
	var rotate sync.Once
	jobs.durable.contentWritten = func(int) {
		rotate.Do(func() {
			replacement := "rotated-test-credential"
			if _, err := f.service.connStore.Update(f.connectorID, connector.ConnectorMutations{SecretPayload: &replacement}); err != nil {
				t.Errorf("rotate credential: %v", err)
			}
		})
	}
	f.service.scenarioJobs = jobs
	req := &runtimev1.ExecuteScenarioRequest{Head: &runtimev1.ScenarioRequestHead{AppId: appID, SubjectUserId: userID}, ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_RERANK, ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextRerank{TextRerank: &runtimev1.TextRerankScenarioSpec{Query: "北京", Documents: []string{"杭州", "北京"}}}}}
	result, err := f.service.ExecuteScenario(ctx, req)
	if err != nil {
		t.Fatal(err)
	}
	ranked := result.GetOutput().GetTextRerank().GetResults()
	if called != 1 || len(ranked) != 2 || ranked[0].GetIndex() != 1 || result.TraceId == "" {
		t.Fatalf("calls=%d result=%v", called, result)
	}
}
