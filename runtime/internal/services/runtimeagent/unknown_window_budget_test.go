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

type stubUnverifiedPublicChatAI struct {
	contextWindow uint64
	catalogRev    string
	modelRev      string
	providerID    string
}

func (s stubUnverifiedPublicChatAI) ResolvePublicChatTextBinding(_ context.Context, route runtimev1.RoutePolicy, modelID string) (runtimev1.RoutePolicy, string, error) {
	return route, modelID, nil
}

func (s stubUnverifiedPublicChatAI) ResolvePublicChatTextContextMetadataLease(
	_ context.Context,
	_ runtimev1.RoutePolicy,
	_ string,
	targetRef *runtimeidentity.Target,
) (uint64, string, string, string, *runtimeidentity.Target, func(), error) {
	return s.contextWindow, s.catalogRev, s.modelRev, s.providerID, targetRef.Clone(), func() {}, nil
}

func TestRuntimeAgentUnverifiedTextBindingUsesConfigurableHistoryBudget(t *testing.T) {
	t.Parallel()

	svc := newRuntimeAgentServiceForPublicChatTest(t)
	svc.SetUnknownContextWindowHistoryBudget(12000)

	aiStub := stubUnverifiedPublicChatAI{
		contextWindow: 0,
		catalogRev:    "unverified",
		modelRev:      "unverified",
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
		t.Fatalf("ResolvePublicChatBinding(unverified) failed: %v", err)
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
		t.Fatalf("resolvePublicChatTextExecutionBinding(unverified) failed: %v", err)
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

	// Verified model claiming zero context window must STILL fail closed.
	badVerified := NewAIBackedPublicChatBindingResolver(stubUnverifiedPublicChatAI{
		contextWindow: 0,
		catalogRev:    "catalog-v1",
		modelRev:      "2026-01-01",
		providerID:    "openai",
	})
	if _, err := badVerified.ResolvePublicChatBinding(context.Background(), PublicChatBindingResolutionRequest{
		Capability:   runtimeAgentAIConfigCapabilityTextGenerate,
		BindingAlias: "openai",
		ModelID:      "gpt-verified-broken",
		RouteHint:    runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD,
		ConnectorID:  "conn-day0",
		TargetRef:    cloudTarget,
	}); err == nil {
		t.Fatal("verified target with zero context window must fail closed")
	}
}

func TestRuntimeAgentUnverifiedRealtimeBindingUsesConfigurableHistoryBudgetWithoutTeardown(t *testing.T) {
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
	if binding.CatalogRevision != "unverified" || binding.ModelRevision != "unverified" {
		t.Fatalf("realtimeContextBinding revisions = (%q, %q), want unverified", binding.CatalogRevision, binding.ModelRevision)
	}
	if strings.TrimSpace(binding.RouteDigest) == "" {
		t.Fatal("realtimeContextBinding produced empty RouteDigest")
	}
}

func TestSharedLocalAgentAIConfigProjectsUnverifiedCloudSelectionWithNilContextWindow(t *testing.T) {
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
	if sel.GetVerificationState() != runtimev1.VerificationState_VERIFICATION_STATE_UNVERIFIED {
		t.Fatalf("VerificationState = %s, want UNVERIFIED", sel.GetVerificationState())
	}
	if sel.GetCapabilityProfile() == nil {
		t.Fatal("expected CapabilityProfile on UNVERIFIED effective selection")
	}
	if sel.GetCapabilityProfile().ContextWindowTokens != nil {
		t.Fatalf("UNVERIFIED CapabilityProfile.ContextWindowTokens = %v, want nil (never fabricate 32768)", sel.GetCapabilityProfile().GetContextWindowTokens())
	}
}
