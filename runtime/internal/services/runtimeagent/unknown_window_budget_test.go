package runtimeagent

import (
	"context"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/agentintent"
	aicatalog "github.com/nimiplatform/nimi/runtime/internal/aicatalog"
	"github.com/nimiplatform/nimi/runtime/internal/aiconfig"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/runtimeidentity"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
)

type stubContextPublicChatAI struct {
	contextWindow uint64
	catalogRev    string
	modelRev      string
	providerID    string
}

func (s stubContextPublicChatAI) ResolvePublicChatTextBinding(_ context.Context, route runtimev1.RoutePolicy, modelID string) (runtimev1.RoutePolicy, string, error) {
	return route, modelID, nil
}

func (s stubContextPublicChatAI) ResolvePublicChatTextContextMetadataLease(
	_ context.Context,
	_ runtimev1.RoutePolicy,
	_ string,
	targetRef *runtimeidentity.Target,
) (uint64, string, string, string, *runtimeidentity.Target, func(), error) {
	return s.contextWindow, s.catalogRev, s.modelRev, s.providerID, targetRef.Clone(), func() {}, nil
}

func TestRuntimeAgentCloudTextBindingUsesConfigurableHistoryBudget(t *testing.T) {
	t.Parallel()

	svc := newRuntimeAgentServiceForPublicChatTest(t)
	svc.SetUnknownContextWindowHistoryBudget(12000)

	aiStub := stubContextPublicChatAI{
		contextWindow: 0,
		catalogRev:    "",
		modelRev:      "",
		providerID:    "openai",
	}
	resolver := NewAIBackedPublicChatBindingResolver(aiStub)
	svc.SetPublicChatBindingResolver(resolver)

	cloudTarget := &runtimeidentity.Target{Cloud: &runtimeidentity.CloudTarget{
		ConnectorID:     "conn-day0",
		Provider:        "openai",
		ProviderModelID: "gpt-day0-unlisted",
	}}
	// First check the raw resolver does not fabricate 32768 when context window is unknown.
	rawResolved, err := resolver.ResolvePublicChatBinding(context.Background(), PublicChatBindingResolutionRequest{
		Capability:   runtimeAgentAIConfigCapabilityTextGenerate,
		BindingAlias: "openai",
		ModelID:      "gpt-day0-unlisted",
		RouteHint:    runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD,
		ConnectorID:  "conn-day0",
		TargetRef:    cloudTarget,
	})
	if err != nil {
		t.Fatalf("ResolvePublicChatBinding(unknown window) failed: %v", err)
	}
	if rawResolved.ContextWindowTokens != 0 {
		t.Fatalf("ResolvePublicChatBinding fabricated ContextWindowTokens=%d, want 0", rawResolved.ContextWindowTokens)
	}

	textBinding := publicChatExecutionBinding{
		BindingAlias:       "openai",
		ModelID:            "gpt-day0-unlisted",
		RoutePolicy:        runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD,
		ConnectorID:        "conn-day0",
		TargetRef:          cloudTarget,
		CapabilityContract: runtimeAgentAIConfigCapabilityTextGenerate,
		ExecutionIntent: executionintent.Intent{
			CapabilityContract: runtimeAgentAIConfigCapabilityTextGenerate,
			Route:              runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD,
			ConnectorRef:       "conn-day0",
			CloudModelTarget: &runtimev1.CloudModelTarget{
				Provider:     "openai",
				ModelId:      "gpt-day0-unlisted",
				TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DIRECT,
			},
		},
	}

	resolved, release, err := svc.resolvePublicChatTextExecutionBinding(context.Background(), "user-1", textBinding, publicChatTurnRequestPayload{})
	if err != nil {
		t.Fatalf("resolvePublicChatTextExecutionBinding(unknown window) failed: %v", err)
	}
	if release != nil {
		defer release()
	}
	if resolved.ContextWindowTokens != 12000 {
		t.Fatalf("resolved ContextWindowTokens = %d, want configured budget 12000", resolved.ContextWindowTokens)
	}

	// Default budget when not explicitly configured.
	svc.SetUnknownContextWindowHistoryBudget(0)
	resolvedDefault, releaseDefault, err := svc.resolvePublicChatTextExecutionBinding(context.Background(), "user-1", textBinding, publicChatTurnRequestPayload{})
	if err != nil {
		t.Fatalf("resolvePublicChatTextExecutionBinding(default budget) failed: %v", err)
	}
	if releaseDefault != nil {
		defer releaseDefault()
	}
	if resolvedDefault.ContextWindowTokens != DefaultAgentUnknownContextWindowBudgetTokens {
		t.Fatalf("default ContextWindowTokens = %d, want %d", resolvedDefault.ContextWindowTokens, DefaultAgentUnknownContextWindowBudgetTokens)
	}

	// A catalog revision does not promise a model window.
	resolver = NewAIBackedPublicChatBindingResolver(stubContextPublicChatAI{
		contextWindow: 0, catalogRev: "catalog-v1", modelRev: "2026-01-01", providerID: "openai",
	})
	if _, err := resolver.ResolvePublicChatBinding(context.Background(), PublicChatBindingResolutionRequest{
		Capability: runtimeAgentAIConfigCapabilityTextGenerate, BindingAlias: "openai",
		ModelID: "gpt-99-day0-unlisted", RouteHint: runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD,
		ConnectorID: "conn-day0", TargetRef: cloudTarget,
	}); err != nil {
		t.Fatalf("known model without a window: %v", err)
	}
}

func TestRuntimeAgentCloudRealtimeBindingUsesConfigurableHistoryBudgetWithoutTeardown(t *testing.T) {
	t.Parallel()

	captured := agentintent.RealtimeContext{
		ModelID:             "gpt-realtime-day0",
		ProviderID:          "openai",
		ConnectorID:         "conn-realtime",
		ContextWindowTokens: 0,
	}
	binding := realtimeContextBinding(captured, 20000)
	if binding.ContextWindowTokens != 20000 {
		t.Fatalf("realtimeContextBinding ContextWindowTokens = %d, want 20000", binding.ContextWindowTokens)
	}
	if binding.CatalogRevision != "" || binding.ModelRevision != "" {
		t.Fatalf("realtimeContextBinding revisions = (%q, %q), want unknown window", binding.CatalogRevision, binding.ModelRevision)
	}
	if strings.TrimSpace(binding.RouteDigest) == "" {
		t.Fatal("realtimeContextBinding produced empty RouteDigest")
	}
}

func TestSharedLocalAgentAIConfigProjectsUnlistedCloudSelectionWithNilContextWindow(t *testing.T) {
	t.Parallel()

	const accountID = "account-day0"
	svc := newSharedAIConfigTestService(t)
	connStore := connector.NewConnectorStoreWithMemorySecrets(t.TempDir())
	record, err := connStore.Create(connector.ConnectorRecord{
		Kind:      runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED,
		OwnerType: runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_REALM_USER,
		OwnerID:   accountID,
		Provider:  "openai",
		Status:    runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE,
	}, "sk-test-day0")
	if err != nil {
		t.Fatalf("create connector: %v", err)
	}
	catalog, err := aicatalog.NewResolver(aicatalog.ResolverConfig{})
	if err != nil {
		t.Fatalf("new catalog resolver: %v", err)
	}
	svc.SetConnectorStore(connStore)
	svc.SetModelCatalog(catalog)

	ctx, reqCtx := sharedAIConfigTestContext(accountID, "nimi.desktop")
	resp, err := svc.OverwriteSharedLocalAgentAIConfig(ctx, &runtimev1.OverwriteSharedLocalAgentAIConfigRequest{
		Context:          reqCtx,
		ExpectedRevision: aiconfig.InitialRevision,
		Capabilities: []*runtimev1.AIConfigCapabilityIntent{{
			CapabilityContract: "text.generate",
			Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
				ConnectorRef: record.ConnectorID,
				Target: &runtimev1.CloudModelTarget{
					Provider:     "openai",
					ModelId:      "gpt-99-day0-unlisted",
					TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DIRECT,
				},
			}},
		}},
	})
	if err != nil {
		t.Fatalf("OverwriteSharedLocalAgentAIConfig(DIRECT unlisted): %v", err)
	}
	if !resp.GetCommitted() {
		t.Fatal("expected DIRECT unlisted Cloud selection to commit")
	}
	if len(resp.GetEffectiveSelections()) != 1 {
		t.Fatalf("effective selections len = %d, want 1", len(resp.GetEffectiveSelections()))
	}
	sel := resp.GetEffectiveSelections()[0]
	if sel.GetState() != runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_READY {
		t.Fatalf("effective selection state = %s, want READY (reasons=%v)", sel.GetState(), sel.GetReasons())
	}
	if sel.GetVerificationState() != runtimev1.VerificationState_VERIFICATION_STATE_UNSPECIFIED {
		t.Fatalf("VerificationState = %s, want unset", sel.GetVerificationState())
	}
	if sel.GetCapabilityProfile() == nil {
		t.Fatal("expected CapabilityProfile on unlisted effective selection")
	}
	if sel.GetCapabilityProfile().ContextWindowTokens != nil {
		t.Fatalf("unlisted CapabilityProfile.ContextWindowTokens = %v, want nil (never fabricate 32768)", sel.GetCapabilityProfile().GetContextWindowTokens())
	}
}

func TestSharedCloudWriteFreezesModelProtocolAndKeepsSelectionSource(t *testing.T) {
	const account = "account-protocol"
	svc := newSharedAIConfigTestService(t)
	store := connector.NewConnectorStoreWithMemorySecrets(t.TempDir())
	record, err := store.Create(connector.ConnectorRecord{
		Kind: runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED, OwnerType: runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_REALM_USER,
		OwnerID: account, Provider: "dashscope", Status: runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE,
	}, "test-key")
	if err != nil {
		t.Fatal(err)
	}
	resolver, err := aicatalog.NewResolver(aicatalog.ResolverConfig{})
	if err != nil {
		t.Fatal(err)
	}
	svc.SetConnectorStore(store)
	svc.SetModelCatalog(resolver)
	ctx, requestContext := sharedAIConfigTestContext(account, "nimi.desktop")
	intent := &runtimev1.AIConfigCapabilityIntent{
		CapabilityContract: "audio.synthesize",
		Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
			ConnectorRef: record.ConnectorID, Target: &runtimev1.CloudModelTarget{
				Provider: "dashscope", ModelId: "cosyvoice-v3-plus", TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DIRECT,
			},
		}},
	}
	receipt, err := svc.OverwriteSharedLocalAgentAIConfig(ctx, &runtimev1.OverwriteSharedLocalAgentAIConfigRequest{
		Context: requestContext, ExpectedRevision: aiconfig.InitialRevision, Capabilities: []*runtimev1.AIConfigCapabilityIntent{intent},
	})
	if err != nil || !receipt.GetCommitted() {
		t.Fatalf("write: %v, %v", receipt, err)
	}
	saved, _, found, err := svc.readSharedLocalAgentAIConfig(ctx, account)
	if err != nil || !found {
		t.Fatalf("read: %v", err)
	}
	target := saved.GetCapabilities()[0].GetCloud().GetTarget()
	if target.GetWireDialect() != "dashscope.tts_ws" || target.GetTargetSource() != runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DIRECT {
		t.Fatalf("saved target = %v", target)
	}
}
