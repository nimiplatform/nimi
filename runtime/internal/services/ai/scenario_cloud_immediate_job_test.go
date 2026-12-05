package ai

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/remoteexecution"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"github.com/nimiplatform/nimi/runtime/internal/textbehavior"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/structpb"
)

type durableCaptureTextHost struct {
	store       *scenarioJobStore
	wantMode    runtimev1.ExecutionMode
	wantRequest string
}

type deleteConnectorBeforeTextHost struct {
	store       *connector.ConnectorStore
	connectorID string
	delegate    remoteexecution.TextHost
}

func (h *deleteConnectorBeforeTextHost) deleteConnector() error {
	if h == nil || h.store == nil {
		return fmt.Errorf("test Connector store is unavailable")
	}
	return h.store.Delete(h.connectorID)
}

func (h *deleteConnectorBeforeTextHost) ExecuteText(
	ctx context.Context,
	record connector.ConnectorRecord,
	target capabilitydriver.CloudTextTarget,
	request *capabilitydriver.CloudTextMappedRequest,
	audit remoteexecution.TextDispatchAudit,
) (capabilitydriver.CloudTextTransportResponse, error) {
	if err := h.deleteConnector(); err != nil {
		return capabilitydriver.CloudTextTransportResponse{}, err
	}
	return h.delegate.ExecuteText(ctx, record, target, request, audit)
}

func (h *deleteConnectorBeforeTextHost) StreamText(
	ctx context.Context,
	record connector.ConnectorRecord,
	target capabilitydriver.CloudTextTarget,
	request *capabilitydriver.CloudTextMappedRequest,
	onDelta func(textbehavior.OrderedDelta) error,
	audit remoteexecution.TextDispatchAudit,
) (capabilitydriver.CloudTextTransportResponse, error) {
	if err := h.deleteConnector(); err != nil {
		return capabilitydriver.CloudTextTransportResponse{}, err
	}
	return h.delegate.StreamText(ctx, record, target, request, onDelta, audit)
}

func (h *durableCaptureTextHost) assertCapturedBeforeDispatch(record connector.ConnectorRecord, audit remoteexecution.TextDispatchAudit, request *capabilitydriver.CloudTextMappedRequest) error {
	if h == nil || h.store == nil || request == nil {
		return fmt.Errorf("test Host has no captured request or store")
	}
	if request.Spec().GetInput()[0].GetContent() != h.wantRequest {
		return fmt.Errorf("Host request = %+v, want captured input %q", request.Spec(), h.wantRequest)
	}
	if record.CredentialCustodyRef == "" || audit.TraceID == "" {
		return fmt.Errorf("Host started without in-memory captured custody ref or trace ID: ref=%q trace=%q", record.CredentialCustodyRef, audit.TraceID)
	}
	h.store.mu.RLock()
	jobCount := len(h.store.jobs)
	h.store.mu.RUnlock()
	if jobCount != 0 {
		return fmt.Errorf("immediate Cloud call persisted %d durable ScenarioJobs, want 0", jobCount)
	}
	if _, err := os.Stat(h.store.durablePath); !os.IsNotExist(err) {
		return fmt.Errorf("immediate Cloud call created scenario-jobs.json: err=%v", err)
	}
	return nil
}

func (h *durableCaptureTextHost) ExecuteText(
	_ context.Context,
	record connector.ConnectorRecord,
	_ capabilitydriver.CloudTextTarget,
	request *capabilitydriver.CloudTextMappedRequest,
	audit remoteexecution.TextDispatchAudit,
) (capabilitydriver.CloudTextTransportResponse, error) {
	if err := h.assertCapturedBeforeDispatch(record, audit, request); err != nil {
		return capabilitydriver.CloudTextTransportResponse{}, err
	}
	return capabilitydriver.CloudTextTransportResponse{
		Items: []textbehavior.OrderedItem{{Kind: textbehavior.OrderedItemText, Text: "sync result"}}, FinishReason: runtimev1.FinishReason_FINISH_REASON_STOP,
	}, nil
}

func (h *durableCaptureTextHost) StreamText(
	_ context.Context,
	record connector.ConnectorRecord,
	_ capabilitydriver.CloudTextTarget,
	request *capabilitydriver.CloudTextMappedRequest,
	onDelta func(textbehavior.OrderedDelta) error,
	audit remoteexecution.TextDispatchAudit,
) (capabilitydriver.CloudTextTransportResponse, error) {
	if err := h.assertCapturedBeforeDispatch(record, audit, request); err != nil {
		return capabilitydriver.CloudTextTransportResponse{}, err
	}
	if err := onDelta(textbehavior.OrderedDelta{Kind: textbehavior.OrderedItemText, Text: "stream result", ItemCompleted: true}); err != nil {
		return capabilitydriver.CloudTextTransportResponse{}, err
	}
	return capabilitydriver.CloudTextTransportResponse{
		Items: []textbehavior.OrderedItem{{Kind: textbehavior.OrderedItemText, Text: "stream result"}}, FinishReason: runtimev1.FinishReason_FINISH_REASON_STOP,
	}, nil
}

func TestCloudTextImmediatePathsPersistExactAssemblyBeforeHost(t *testing.T) {
	for _, test := range []struct {
		name string
		mode runtimev1.ExecutionMode
	}{
		{name: "sync", mode: runtimev1.ExecutionMode_EXECUTION_MODE_SYNC},
		{name: "stream", mode: runtimev1.ExecutionMode_EXECUTION_MODE_STREAM},
	} {
		t.Run(test.name, func(t *testing.T) {
			fixture := newManagedCloudScenarioTestFixture(t, "openai", "gpt-4o-mini", "https://api.openai.com/v1", Config{
				CloudProviders: map[string]nimillm.ProviderCredentials{},
			})
			store, _ := newDurableScenarioJobStoreForFailureTest(t)
			fixture.service.scenarioJobs = store
			const appID = "app.cloud.capture"
			const input = "must be durable before remote Host"
			target, err := structpb.NewStruct(map[string]any{
				"provider": "openai", "providerModelId": fixture.descriptor.GetProviderModelId(),
				"remoteModelCatalogId": fixture.descriptor.GetRemoteModelCatalogId(),
			})
			if err != nil {
				t.Fatal(err)
			}
			if err := overwriteAIConfigStoreForTest(scenarioJobUserContext(appID, "user-001"), fixture.service.aiConfigStore, "user-001", appAIConfig(appID,
				&runtimev1.AIConfigCapabilityIntent{
					CapabilityContract: "text.generate",
					Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
						ConnectorRef: fixture.connectorID,
						Implementation: &runtimev1.CapabilityImplementationIdentity{
							ImplementationId: "cloud.text.openai", DriverId: "nimi.runtime.driver.openai", DriverDialect: "openai/chat-completions/v1",
						},
						ProviderModelTarget: target,
					}},
				},
			)); err != nil {
				t.Fatalf("store AIConfig: %v", err)
			}
			fixture.service.SetRemoteTextExecutionHost(&durableCaptureTextHost{store: store, wantMode: test.mode, wantRequest: input})
			ctx := scenarioJobUserContext(appID, "user-001")
			head := &runtimev1.ScenarioRequestHead{AppId: appID, SubjectUserId: "user-001"}
			spec := &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{TextGenerate: &runtimev1.TextGenerateScenarioSpec{
				Input: []*runtimev1.ChatMessage{{Role: "user", Content: input}},
			}}}
			if test.mode == runtimev1.ExecutionMode_EXECUTION_MODE_SYNC {
				response, err := fixture.service.ExecuteScenario(ctx, &runtimev1.ExecuteScenarioRequest{
					Head: head, ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE, ExecutionMode: test.mode, Spec: spec,
				})
				if err != nil || outputText(response.GetOutput()) != "sync result" {
					t.Fatalf("ExecuteScenario = %+v, %v", response, err)
				}
			} else {
				stream := &mockScenarioEventStream{ctx: ctx}
				if err := fixture.service.StreamScenario(&runtimev1.StreamScenarioRequest{
					Head: head, ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE, ExecutionMode: test.mode, Spec: spec,
				}, stream); err != nil {
					t.Fatalf("StreamScenario: %v", err)
				}
				if len(stream.events) < 3 || stream.events[len(stream.events)-1].GetCompleted() == nil {
					t.Fatalf("stream events = %+v", stream.events)
				}
			}
			store.mu.RLock()
			defer store.mu.RUnlock()
			if len(store.jobs) != 0 {
				t.Fatalf("immediate Cloud jobs = %d, want 0", len(store.jobs))
			}
		})
	}
}

func TestCapturedCloudJobExecutesAfterConnectorDeletionWithoutPersistingCredential(t *testing.T) {
	var authorization string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, request *http.Request) {
		authorization = request.Header.Get("Authorization")
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"captured custody"},"finish_reason":"stop"}]}`))
	}))
	defer server.Close()

	fixture := newManagedCloudScenarioTestFixture(t, "openai", "gpt-4o-mini", server.URL, Config{
		CloudProviders:        map[string]nimillm.ProviderCredentials{},
		AllowLoopbackEndpoint: true,
	})
	store, _ := newDurableScenarioJobStoreForFailureTest(t)
	fixture.service.scenarioJobs = store
	fixture.service.SetRemoteTextExecutionHost(&deleteConnectorBeforeTextHost{
		store: fixture.service.connStore, connectorID: fixture.connectorID, delegate: fixture.service.remoteTextHost,
	})

	const appID = "app.cloud.custody"
	ctx := withCloudScenarioTestIntent(scenarioJobUserContext(appID, "user-001"), "text.generate", fixture.targetRef)
	response, err := fixture.service.ExecuteScenario(ctx, &runtimev1.ExecuteScenarioRequest{
		Head:          &runtimev1.ScenarioRequestHead{AppId: appID, SubjectUserId: "user-001"},
		ScenarioType:  runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
		ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_SYNC,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{TextGenerate: &runtimev1.TextGenerateScenarioSpec{
			Input: []*runtimev1.ChatMessage{{Role: "user", Content: "use the captured credential"}},
		}}},
	})
	if err != nil || outputText(response.GetOutput()) != "captured custody" {
		t.Fatalf("ExecuteScenario after Connector deletion = %+v, %v", response, err)
	}
	if authorization != "Bearer test-key" {
		t.Fatalf("provider authorization after Connector deletion = %q", authorization)
	}
	if _, found, err := fixture.service.connStore.Get(fixture.connectorID); err != nil || found {
		t.Fatalf("deleted Connector lookup: found=%v err=%v", found, err)
	}

	if _, err := os.Stat(store.durablePath); !os.IsNotExist(err) {
		t.Fatalf("immediate Cloud call unexpectedly wrote scenario-jobs.json: err=%v", err)
	}
	store.mu.RLock()
	jobCount := len(store.jobs)
	store.mu.RUnlock()
	if jobCount != 0 {
		t.Fatalf("immediate Cloud call persisted %d ScenarioJobs, want 0", jobCount)
	}
}

func TestCloudTextStreamFallbackPersistsActualReturnedCause(t *testing.T) {
	fixture := newManagedCloudScenarioTestFixture(t, "openai", "gpt-4o-mini", "https://api.openai.com/v1", Config{
		CloudProviders: map[string]nimillm.ProviderCredentials{},
	})
	target, err := structpb.NewStruct(map[string]any{
		"provider":             "openai",
		"providerModelId":      fixture.descriptor.GetProviderModelId(),
		"remoteModelCatalogId": fixture.descriptor.GetRemoteModelCatalogId(),
	})
	if err != nil {
		t.Fatal(err)
	}
	const appID = "app.cloud.stream-cause"
	if err := overwriteAIConfigStoreForTest(scenarioJobUserContext(appID, "user-001"), fixture.service.aiConfigStore, "user-001", appAIConfig(appID,
		&runtimev1.AIConfigCapabilityIntent{
			CapabilityContract: "text.generate",
			Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
				ConnectorRef: fixture.connectorID,
				Implementation: &runtimev1.CapabilityImplementationIdentity{
					ImplementationId: "cloud.text.openai", DriverId: "nimi.runtime.driver.openai", DriverDialect: "openai/chat-completions/v1",
				},
				ProviderModelTarget: target,
			}},
		},
	)); err != nil {
		t.Fatalf("store AIConfig: %v", err)
	}
	stream := &mockScenarioEventStream{ctx: scenarioJobUserContext(appID, "user-001")}
	err = fixture.service.StreamScenario(&runtimev1.StreamScenarioRequest{
		Head:          &runtimev1.ScenarioRequestHead{AppId: appID, SubjectUserId: "user-001", TimeoutMs: -1},
		ScenarioType:  runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
		ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_STREAM,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{TextGenerate: &runtimev1.TextGenerateScenarioSpec{
			Input: []*runtimev1.ChatMessage{{Role: "user", Content: "preserve this validation failure"}},
		}}},
	}, stream)
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED {
		t.Fatalf("StreamScenario error reason = %s present=%v err=%v", reason, ok, err)
	}
	fixture.service.scenarioJobs.mu.RLock()
	defer fixture.service.scenarioJobs.mu.RUnlock()
	if len(fixture.service.scenarioJobs.jobs) != 0 {
		t.Fatalf("invalid timeout published %d stream Jobs, want 0", len(fixture.service.scenarioJobs.jobs))
	}
}

func TestCloudTextStartedSendFailurePersistsStreamBrokenWithoutCallingProvider(t *testing.T) {
	providerCalled := false
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/models" || r.URL.Path == "/models" {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"data":[{"id":"gpt-4o-mini"}]}`))
			return
		}
		providerCalled = true
		http.Error(w, "provider should not be called", http.StatusInternalServerError)
	}))
	defer server.Close()
	fixture := newManagedCloudScenarioTestFixture(t, "openai", "gpt-4o-mini", server.URL+"/v1", Config{
		CloudProviders: map[string]nimillm.ProviderCredentials{},
	})
	target, err := structpb.NewStruct(map[string]any{
		"provider": "openai", "providerModelId": fixture.descriptor.GetProviderModelId(),
		"remoteModelCatalogId": fixture.descriptor.GetRemoteModelCatalogId(),
	})
	if err != nil {
		t.Fatal(err)
	}
	const appID = "app.cloud.stream-delivery"
	if err := overwriteAIConfigStoreForTest(scenarioJobUserContext(appID, "user-001"), fixture.service.aiConfigStore, "user-001", appAIConfig(appID,
		&runtimev1.AIConfigCapabilityIntent{
			CapabilityContract: "text.generate",
			Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
				ConnectorRef: fixture.connectorID,
				Implementation: &runtimev1.CapabilityImplementationIdentity{
					ImplementationId: "cloud.text.openai", DriverId: "nimi.runtime.driver.openai", DriverDialect: "openai/chat-completions/v1",
				},
				ProviderModelTarget: target,
			}},
		},
	)); err != nil {
		t.Fatalf("store AIConfig: %v", err)
	}
	sendErr := status.Error(codes.Unavailable, "stream transport closed")
	stream := &mockScenarioEventStream{ctx: scenarioJobUserContext(appID, "user-001"), failSendAt: 1, sendErr: sendErr}
	err = fixture.service.StreamScenario(&runtimev1.StreamScenarioRequest{
		Head:          &runtimev1.ScenarioRequestHead{AppId: appID, SubjectUserId: "user-001"},
		ScenarioType:  runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
		ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_STREAM,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{TextGenerate: &runtimev1.TextGenerateScenarioSpec{
			Input: []*runtimev1.ChatMessage{{Role: "user", Content: "hello"}},
		}}},
	}, stream)
	if status.Code(err) != codes.Unavailable {
		t.Fatalf("stream error=%v", err)
	}
	if providerCalled {
		t.Fatal("provider was called after STARTED delivery failed")
	}
	fixture.service.scenarioJobs.mu.RLock()
	defer fixture.service.scenarioJobs.mu.RUnlock()
	if len(fixture.service.scenarioJobs.jobs) != 0 {
		t.Fatalf("stream Jobs=%d, want 0", len(fixture.service.scenarioJobs.jobs))
	}
}
