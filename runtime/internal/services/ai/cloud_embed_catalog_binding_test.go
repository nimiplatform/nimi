package ai

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	aicatalog "github.com/nimiplatform/nimi/runtime/internal/aicatalog"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"google.golang.org/protobuf/types/known/structpb"
)

// Built-in catalog resolution binds the exact cloud model target and enforces
// its declared native embedding dimension at capture and execution.
func TestCloudEmbeddingDimensionUsesExactAdmittedCatalogRow(t *testing.T) {
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		var body struct {
			Model string `json:"model"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
		}
		if body.Model != "text-embedding-3-small" {
			t.Errorf("dispatch model = %q", body.Model)
		}
		w.Header().Set("Content-Type", "application/json")
		vec := make([]float64, 1536)
		vec[0], vec[1] = 0.1, 0.2
		_ = json.NewEncoder(w).Encode(map[string]any{"data": []map[string]any{{"embedding": vec, "index": 0}}})
	}))
	defer server.Close()
	f := newManagedCloudScenarioTestFixture(t, "openai", "text-embedding-3-small", server.URL, Config{AllowLoopbackEndpoint: true})
	catalog, err := aicatalog.NewResolver(aicatalog.ResolverConfig{})
	if err != nil {
		t.Fatal(err)
	}
	f.service.speechCatalog = catalog
	f.connectorService.SetModelCatalogResolver(catalog)
	descriptor := connectorModelDescriptorForAITest(t, f.connectorService, f.context, f.connectorID, "text-embedding-3-small")
	target := cloudModelTargetForDescriptor(descriptor, capabilitydriver.TextEmbedCapabilityContract)
	config := appAIConfig("app.audit", &runtimev1.AIConfigCapabilityIntent{
		CapabilityContract: capabilitydriver.TextEmbedCapabilityContract,
		Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
			ConnectorRef: f.connectorID,
			Target:       target,
		}},
	})
	ctx := scenarioJobUserContext("app.audit", "user-001")
	if err := overwriteAIConfigStoreForTest(ctx, f.service.aiConfigStore, "user-001", config); err != nil {
		t.Fatal(err)
	}
	req := &runtimev1.ExecuteScenarioRequest{
		Head:          &runtimev1.ScenarioRequestHead{AppId: "app.audit", SubjectUserId: "user-001"},
		ScenarioType:  runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_EMBED,
		ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_SYNC,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextEmbed{
			TextEmbed: &runtimev1.TextEmbedScenarioSpec{Inputs: []string{"audit input"}},
		}},
	}
	// 1. Official default OpenAI endpoint is VERIFIED and inherits catalog EmbeddingDimension=1536.
	officialConn, err := f.service.connStore.Create(connector.ConnectorRecord{
		ConnectorID: "connector-openai-official",
		Kind:        runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED,
		OwnerType:   runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_REALM_USER,
		OwnerID:     "user-001",
		Provider:    "openai",
		Label:       "openai Official",
		Status:      runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE,
	}, "sk-official-test")
	if err != nil {
		t.Fatalf("create official connector: %v", err)
	}
	officialConnID := officialConn.ConnectorID
	officialResolution, err := connector.ResolveAccountCloudTarget(f.service.connStore, catalog, "user-001", capabilitydriver.TextEmbedCapabilityContract, officialConnID, target)
	if err != nil || officialResolution.VerificationState != runtimev1.VerificationState_VERIFICATION_STATE_VERIFIED || officialResolution.CatalogModel == nil || officialResolution.EmbeddingDimension != 1536 {
		t.Fatalf("official VERIFIED catalog binding failed: %+v %v", officialResolution, err)
	}
	officialIntentCtx := executionintent.WithIntent(ctx, executionintent.Intent{
		CapabilityContract: capabilitydriver.TextEmbedCapabilityContract,
		Route:              runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD,
		ConnectorRef:       officialConnID,
		CloudModelTarget:   target,
	})
	officialEffective, err := f.service.captureCloudEmbedEffectiveInputs(officialIntentCtx, req.Head, req)
	if err != nil || officialEffective.dimension != 1536 {
		t.Fatalf("official VERIFIED capture = %+v %v, want dimension=1536", officialEffective, err)
	}

	// 2. Custom loopback endpoint is UNVERIFIED and must not trust official catalog EmbeddingDimension;
	// explicit AIConfig defaults.dimensions binds the execution width.
	resolution, err := connector.ResolveAccountCloudTarget(f.service.connStore, catalog, "user-001", capabilitydriver.TextEmbedCapabilityContract, f.connectorID, target)
	if err != nil || resolution.VerificationState != runtimev1.VerificationState_VERIFICATION_STATE_UNVERIFIED || resolution.CatalogModel == nil || resolution.EmbeddingDimension != 0 {
		t.Fatalf("custom UNVERIFIED binding must not inherit official catalog dimension: %+v %v", resolution, err)
	}
	dimsDefault, err := structpb.NewStruct(map[string]any{"dimensions": 1536})
	if err != nil {
		t.Fatal(err)
	}
	config.Capabilities[0].Defaults = dimsDefault
	if err := overwriteAIConfigStoreForTest(ctx, f.service.aiConfigStore, "user-001", config); err != nil {
		t.Fatal(err)
	}
	intentCtx := executionintent.WithIntent(ctx, executionintent.Intent{
		CapabilityContract: capabilitydriver.TextEmbedCapabilityContract,
		Route:              runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD,
		ConnectorRef:       f.connectorID,
		CloudModelTarget:   target,
		Defaults:           dimsDefault,
	})
	effective, err := f.service.captureCloudEmbedEffectiveInputs(intentCtx, req.Head, req)
	if err != nil {
		t.Fatalf("capture rejected valid explicit dimension on custom endpoint: %v", err)
	}
	if effective.dimension != 1536 {
		t.Fatalf("captured dimension = %d, want 1536", effective.dimension)
	}
	response, err := f.service.ExecuteScenario(ctx, req)
	if err != nil || len(response.GetOutput().GetTextEmbed().GetVectors()) != 1 || len(response.GetOutput().GetTextEmbed().GetVectors()[0].GetValues()) != 1536 {
		t.Fatalf("exact admitted 1536-dimensional response rejected: calls=%d capture=%d response=%+v err=%v", calls.Load(), effective.dimension, response, err)
	}
}
