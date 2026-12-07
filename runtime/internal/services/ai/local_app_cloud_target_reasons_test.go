package ai

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
)

// A protected App that runs a committed Cloud target which can no longer
// execute receives the exact typed Runtime reason for the Connector or catalog
// state, never an unclassified failure, and nothing reaches the provider.
func TestProtectedLocalAppCloudTargetFailuresKeepTypedReasons(t *testing.T) {
	var requests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		requests.Add(1)
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer server.Close()
	const provider, model = "volcengine", "doubao-seed-2-1-turbo-260628"
	fixture := newManagedCloudScenarioTestFixture(t, provider, model, server.URL, Config{
		AllowLoopbackEndpoint: true,
		CloudProviders:        map[string]nimillm.ProviderCredentials{provider: {BaseURL: server.URL, APIKey: "test-key"}},
	})
	store := fixture.service.connStore
	commit := func(t *testing.T, capability string, connectorRef string, target *runtimev1.CloudModelTarget) {
		t.Helper()
		config := appAIConfig("app.reasons", &runtimev1.AIConfigCapabilityIntent{
			CapabilityContract: capability, Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
				ConnectorRef: connectorRef, Target: target,
			}},
		})
		if err := overwriteAIConfigStoreForTest(context.Background(), fixture.service.aiConfigStore, "user-001", config); err != nil {
			t.Fatal(err)
		}
	}
	decision := func(op accountservice.LocalAppOperation, id string) context.Context {
		return accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), accountservice.LocalAppCallerDecision{
			AccountID: "user-001", AppID: "app.reasons", RegisteredAppSubject: "app-subject-reasons",
			Operation: op, AuthorityClass: localappop.AuthorityClassAppAccess, OperationCapability: id,
		})
	}
	runText := func() error {
		_, err := fixture.service.ExecuteLocalAppScenario(
			decision(accountservice.LocalAppOperationScenarioExecute, localappop.AppOperationIDScenarioExecute),
			&runtimev1.ExecuteLocalAppScenarioRequest{Spec: &runtimev1.ExecuteLocalAppScenarioRequest_TextGenerate{TextGenerate: &runtimev1.StreamLocalAppTextTurnRequest{
				Messages: []*runtimev1.LocalAppTextCandidateMessage{{Role: "user", Text: "hello"}},
			}}},
		)
		return err
	}
	runImage := func() error {
		_, err := fixture.service.SubmitLocalAppScenarioJob(
			decision(accountservice.LocalAppOperationScenarioJobSubmit, localappop.AppOperationIDScenarioJobSubmit),
			&runtimev1.SubmitLocalAppScenarioJobRequest{Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate{
				ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "A harbor at dawn."},
			}},
		)
		return err
	}
	expect := func(t *testing.T, err error, want runtimev1.ReasonCode) {
		t.Helper()
		if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != want {
			t.Fatalf("reason=%v ok=%v err=%v, want %v", reason, ok, err, want)
		}
	}
	currentTarget := cloudModelTargetForDescriptor(fixture.descriptor, "text.generate")

	t.Run("invalid wire dialect fails before dispatch", func(t *testing.T) {
		commit(t, "text.generate", fixture.connectorID, &runtimev1.CloudModelTarget{
			Provider: provider, ModelId: model, WireDialect: "forged.wire.dialect",
			TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_CATALOG,
		})
		expect(t, runText(), runtimev1.ReasonCode_AI_CONFIG_INVALID)
	})

	t.Run("connector disabled", func(t *testing.T) {
		commit(t, "text.generate", fixture.connectorID, currentTarget)
		disabled := runtimev1.ConnectorStatus_CONNECTOR_STATUS_DISABLED
		if _, err := store.Update(fixture.connectorID, connector.ConnectorMutations{Status: &disabled}); err != nil {
			t.Fatal(err)
		}
		defer func() {
			active := runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE
			if _, err := store.Update(fixture.connectorID, connector.ConnectorMutations{Status: &active}); err != nil {
				t.Fatal(err)
			}
		}()
		expect(t, runText(), runtimev1.ReasonCode_AI_CONNECTOR_DISABLED)
	})

	t.Run("connector has no credential", func(t *testing.T) {
		keyless, err := store.Create(connector.ConnectorRecord{
			ConnectorID: "connector-volcengine-keyless", Kind: runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED,
			OwnerType: runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_REALM_USER, OwnerID: "user-001",
			Provider: provider, Endpoint: server.URL, Label: "keyless", Status: runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE,
		}, "")
		if err != nil {
			t.Fatal(err)
		}
		descriptor := connectorModelDescriptorForAITest(t, fixture.connectorService, fixture.context, keyless.ConnectorID, model)
		commit(t, "text.generate", keyless.ConnectorID, cloudModelTargetForDescriptor(descriptor, "text.generate"))
		expect(t, runText(), runtimev1.ReasonCode_AI_CONNECTOR_CREDENTIAL_MISSING)
	})

	t.Run("provider retired after the target was committed", func(t *testing.T) {
		retired, err := store.Create(connector.ConnectorRecord{
			ConnectorID: "connector-hunyuan-retired", Kind: runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED,
			OwnerType: runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_REALM_USER, OwnerID: "user-001",
			Provider: "hunyuan", Endpoint: server.URL, Label: "hunyuan", Status: runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE,
		}, "legacy-key")
		if err != nil {
			t.Fatal(err)
		}
		commit(t, "image.generate", retired.ConnectorID, &runtimev1.CloudModelTarget{
			Provider: "hunyuan", ModelId: "hunyuan-dit",
			TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_CATALOG,
		})
		// The retired provider is not admitted, so admission rejects before dispatch.
		expect(t, runImage(), runtimev1.ReasonCode_AI_CONNECTOR_INVALID)
	})

	if got := requests.Load(); got != 0 {
		t.Fatalf("blocked Cloud targets dispatched %d provider requests", got)
	}
}

// Unlisted Cloud embedding models without a static catalog fixed dimension
// project READY/UNVERIFIED and execute via dynamic vector-width validation
// (Memory embeddings keep fixed-dimension enforcement in memory_embedding_execution_test.go).
func TestProtectedLocalAppCommittedCloudEmbeddingWithoutFixedDimensionUsesDynamicWidth(t *testing.T) {
	var requests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		requests.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"embedding":{"values":[0.25,0.5,0.75]}}`))
	}))
	defer server.Close()
	fixture := newManagedCloudScenarioTestFixture(t, "gemini", "gemini-embedding-2-preview", server.URL, Config{AllowLoopbackEndpoint: true})
	const appID = "app.embed-width"
	config := appAIConfig(appID, &runtimev1.AIConfigCapabilityIntent{
		CapabilityContract: "text.embed",
		Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
			ConnectorRef: fixture.connectorID,
			Target:       cloudModelTargetForDescriptor(fixture.descriptor, "text.embed"),
		}},
	})
	if err := overwriteAIConfigStoreForTest(context.Background(), fixture.service.aiConfigStore, "user-001", config); err != nil {
		t.Fatal(err)
	}
	read, err := fixture.service.GetAppAIConfig(
		localAppAIConfigContext("user-001", appID, accountservice.LocalAppOperationAppAIConfigRead),
		&runtimev1.GetAppAIConfigRequest{},
	)
	if err != nil || len(read.GetEffectiveSelections()) != 1 {
		t.Fatalf("committed Cloud embedding selection = %+v, %v", read, err)
	}
	selection := read.GetEffectiveSelections()[0]
	if selection.GetState() != runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_READY ||
		selection.GetVerificationState() != runtimev1.VerificationState_VERIFICATION_STATE_UNVERIFIED {
		t.Fatalf("unverified-width committed selection = %+v, want READY/UNVERIFIED", selection)
	}
	ctx := accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), accountservice.LocalAppCallerDecision{
		AccountID: "user-001", AppID: appID, RegisteredAppSubject: "app-subject-embed-width",
		Operation:      accountservice.LocalAppOperationScenarioExecute,
		AuthorityClass: localappop.AuthorityClassAppAccess, OperationCapability: localappop.AppOperationIDScenarioExecute,
	})
	resp, err := fixture.service.ExecuteLocalAppScenario(ctx, &runtimev1.ExecuteLocalAppScenarioRequest{
		Spec: &runtimev1.ExecuteLocalAppScenarioRequest_TextEmbed{TextEmbed: &runtimev1.TextEmbedScenarioSpec{Inputs: []string{"hello"}}},
	})
	if err != nil {
		t.Fatalf("unverified-width Cloud embedding failed: %v", err)
	}
	if got := len(resp.GetTextEmbed().GetVectors()); got != 1 || len(resp.GetTextEmbed().GetVectors()[0].GetValues()) != 3 {
		t.Fatalf("unexpected dynamic-width embedding output: %+v", resp.GetTextEmbed())
	}
	if requests.Load() != 1 {
		t.Fatalf("unverified-width Cloud embedding dispatched %d provider requests, want 1", requests.Load())
	}
}
