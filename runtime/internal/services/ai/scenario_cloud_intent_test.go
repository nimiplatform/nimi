package ai

import (
	"context"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/auditlog"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
)

func TestExecuteScenarioTextGenerateRejectsIncompletePrivateCloudIntent(t *testing.T) {
	svc := newTestService(slog.New(slog.NewTextHandler(io.Discard, nil)))
	// Missing ModelId must be rejected as an incomplete private cloud intent.
	target := cloudScenarioTargetRef("connector-openai-managed", "", "", "openai")
	ctx := withCloudScenarioTestIntent(context.Background(), "text.generate", target)
	_, err := svc.ExecuteScenario(ctx, &runtimev1.ExecuteScenarioRequest{
		Head: &runtimev1.ScenarioRequestHead{
			AppId:         "nimi.desktop",
			SubjectUserId: "user-001",
			TimeoutMs:     30_000,
		},
		ScenarioType:  runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
		ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_SYNC,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{
			TextGenerate: &runtimev1.TextGenerateScenarioSpec{
				Input: []*runtimev1.ChatMessage{{Role: "user", Content: "normal execution"}},
			},
		}},
	})
	if err == nil {
		t.Fatal("expected incomplete private cloud intent error")
	}
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_CONFIG_INVALID {
		t.Fatalf("reason mismatch: got=%v ok=%v want=%v", reason, ok, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
}

// Cloud targets do not carry remote_model_catalog_id, so changing a Connector's
// endpoint routes subsequent requests to the new endpoint without
// AI_REMOTE_MODEL_CATALOG_STALE; unadmitted wire dialects still fail closed.
func TestExecuteScenarioTextGenerateCloudTargetRefFollowsEndpointChangeAndRejectsInvalidDialect(t *testing.T) {
	var firstHits, secondHits atomic.Int32
	firstServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		firstHits.Add(1)
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer firstServer.Close()
	secondServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		secondHits.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"routed to updated endpoint"},"finish_reason":"stop"}]}`))
	}))
	defer secondServer.Close()

	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	store := connector.NewConnectorStoreWithMemorySecrets(t.TempDir())
	connectorSvc := connector.New(logger, store, auditlog.New(128, 128))
	ctx := scenarioJobUserContext("nimi.desktop", "user-001")
	created, err := connectorSvc.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{
		Provider: "openai",
		Endpoint: firstServer.URL + "/v1",
		ApiKey:   "managed-key",
	})
	if err != nil {
		t.Fatalf("CreateConnector: %v", err)
	}
	connectorID := created.GetConnector().GetConnectorId()
	secondEndpoint := secondServer.URL + "/v1"
	if _, err := connectorSvc.UpdateConnector(ctx, &runtimev1.UpdateConnectorRequest{
		ConnectorId: connectorID,
		Endpoint:    &secondEndpoint,
	}); err != nil {
		t.Fatalf("UpdateConnector endpoint: %v", err)
	}

	svc, err := newFromProviderConfig(logger, nil, store, Config{AllowLoopbackEndpoint: true}, 8, 2)
	if err != nil {
		t.Fatalf("new service: %v", err)
	}
	execCtx := executionintent.WithIntent(ctx, executionintent.Intent{
		CapabilityContract: "text.generate",
		Route:              runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD,
		ConnectorRef:       connectorID,
		CloudModelTarget: &runtimev1.CloudModelTarget{
			Provider:     "openai",
			ModelId:      "gpt-4o-mini",
			WireDialect:  nimillm.DialectOpenAIChatCompletions,
			TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_CATALOG,
		},
	})
	resp, err := svc.ExecuteScenario(execCtx, &runtimev1.ExecuteScenarioRequest{
		Head: &runtimev1.ScenarioRequestHead{
			AppId:         "nimi.desktop",
			SubjectUserId: "user-001",
			TimeoutMs:     30_000,
		},
		ScenarioType:  runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
		ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_SYNC,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{
			TextGenerate: &runtimev1.TextGenerateScenarioSpec{
				Input: []*runtimev1.ChatMessage{{Role: "user", Content: "normal execution"}},
			},
		}},
	})
	if err != nil || outputText(resp.GetOutput()) != "routed to updated endpoint" {
		t.Fatalf("ExecuteScenario after endpoint update = %+v, err=%v", resp, err)
	}
	if firstHits.Load() != 0 || secondHits.Load() != 1 {
		t.Fatalf("endpoint hits = first:%d second:%d, want 0/1", firstHits.Load(), secondHits.Load())
	}

	// An unadmitted wire dialect must fail closed before dispatch.
	badDialectCtx := executionintent.WithIntent(ctx, executionintent.Intent{
		CapabilityContract: "text.generate",
		Route:              runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD,
		ConnectorRef:       connectorID,
		CloudModelTarget: &runtimev1.CloudModelTarget{
			Provider:     "openai",
			ModelId:      "gpt-4o-mini",
			WireDialect:  "anthropic.messages",
			TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DIRECT,
		},
	})
	_, err = svc.ExecuteScenario(badDialectCtx, &runtimev1.ExecuteScenarioRequest{
		Head: &runtimev1.ScenarioRequestHead{
			AppId:         "nimi.desktop",
			SubjectUserId: "user-001",
			TimeoutMs:     30_000,
		},
		ScenarioType:  runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
		ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_SYNC,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{
			TextGenerate: &runtimev1.TextGenerateScenarioSpec{
				Input: []*runtimev1.ChatMessage{{Role: "user", Content: "bad dialect"}},
			},
		}},
	})
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_CONFIG_INVALID {
		t.Fatalf("invalid wire dialect reason mismatch: got=%v ok=%v err=%v", reason, ok, err)
	}
	if secondHits.Load() != 1 {
		t.Fatalf("invalid wire dialect dispatched upstream: hits=%d", secondHits.Load())
	}
}
