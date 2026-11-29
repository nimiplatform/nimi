package runtimeagent

import (
	"context"
	"io"
	"log/slog"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	externalexecservice "github.com/nimiplatform/nimi/runtime/internal/services/externalexec"
)

type stubRuntimeAgentExternalInspector struct {
	targets []externalexec.DiscoveredTarget
}

func (s *stubRuntimeAgentExternalInspector) Kind() externalexec.AdapterKind {
	return externalexec.AdapterOllama
}

func (s *stubRuntimeAgentExternalInspector) CheckEndpoint(_ context.Context, _ externalexec.ResolvedEndpoint) (externalexec.EndpointHealth, error) {
	return externalexec.EndpointHealth{OK: true, ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED}, nil
}

func (s *stubRuntimeAgentExternalInspector) DiscoverTargets(_ context.Context, _ externalexec.ResolvedEndpoint, _ string) ([]externalexec.DiscoveredTarget, error) {
	return append([]externalexec.DiscoveredTarget(nil), s.targets...), nil
}

func TestSharedLocalAgentExternalAIConfigOptionsValidationAndProjections(t *testing.T) {
	svc := newSharedAIConfigTestService(t)
	ctxLen := uint64(4096)
	inspector := &stubRuntimeAgentExternalInspector{
		targets: []externalexec.DiscoveredTarget{
			{
				TargetID:           "llama3.2:latest",
				DisplayName:        "llama3.2:latest",
				CapabilityContract: aicapabilities.TextGenerate,
				SupportedFeatures:  []string{"text.generate"},
				OllamaModel: &externalexec.OllamaTargetMetadata{
					ModelName:             "llama3.2:latest",
					Digest:                "sha256:agentdigest1",
					DeclaredCapabilities:  []string{"completion"},
					SupportedCapabilities: []string{aicapabilities.TextGenerate},
					ContextLength:         &ctxLen,
				},
			},
		},
	}
	reg := externalexec.NewRegistry()
	if err := reg.RegisterInspector(inspector); err != nil {
		t.Fatal(err)
	}
	extStore := externalexecservice.NewStoreWithMemorySecrets(t.TempDir())
	extSvc := externalexecservice.New(slog.New(slog.NewTextHandler(io.Discard, nil)), extStore, reg, nil)
	svc.SetExternalExecutorService(extSvc)

	rec, err := extStore.CreateExecutor(externalexecservice.ExecutorRecord{
		OwnerAccountID: "acct-agent-1",
		DisplayName:    "Local Ollama",
		AdapterKind:    externalexec.AdapterOllama,
		Locality:       externalexec.LocalitySameHost,
		BaseURL:        "http://127.0.0.1:11434",
		AuthKind:       externalexec.AuthNone,
	}, "", 64)
	if err != nil {
		t.Fatalf("CreateExecutor: %v", err)
	}

	ctx, reqCtx := sharedAIConfigTestContext("acct-agent-1", "nimi.desktop")

	// 1. ListSharedLocalAgentAIConfigOptions for ExternalExecutors and ExternalTargets.
	execResp, err := svc.ListSharedLocalAgentAIConfigOptions(ctx, &runtimev1.ListSharedLocalAgentAIConfigOptionsRequest{
		Context: reqCtx,
		Query: &runtimev1.ListSharedLocalAgentAIConfigOptionsRequest_ExternalExecutors{
			ExternalExecutors: &runtimev1.AIConfigExternalExecutorOptionsQuery{
				CapabilityContract: aicapabilities.TextGenerate,
			},
		},
	})
	if err != nil {
		t.Fatalf("ListSharedLocalAgentAIConfigOptions(ExternalExecutors): %v", err)
	}
	if len(execResp.GetExternalExecutors().GetOptions()) != 1 {
		t.Fatalf("expected 1 external executor option, got %d", len(execResp.GetExternalExecutors().GetOptions()))
	}

	targetResp, err := svc.ListSharedLocalAgentAIConfigOptions(ctx, &runtimev1.ListSharedLocalAgentAIConfigOptionsRequest{
		Context: reqCtx,
		Query: &runtimev1.ListSharedLocalAgentAIConfigOptionsRequest_ExternalTargets{
			ExternalTargets: &runtimev1.AIConfigExternalTargetOptionsQuery{
				CapabilityContract: aicapabilities.TextGenerate,
				ExecutorRef:        rec.ExecutorID,
			},
		},
	})
	if err != nil {
		t.Fatalf("ListSharedLocalAgentAIConfigOptions(ExternalTargets): %v", err)
	}
	if len(targetResp.GetExternalTargets().GetOptions()) != 1 ||
		targetResp.GetExternalTargets().GetOptions()[0].GetTargetRef() != "llama3.2:latest" {
		t.Fatalf("unexpected external target options: %+v", targetResp.GetExternalTargets().GetOptions())
	}

	// 2. LocalApp options mirror (ListLocalAppSharedLocalAgentAIConfigOptions).
	_, localAppCtx := localAppConfigureContext(accountservice.LocalAppOperationSharedAIConfigOptions, 0x26, "acct-agent-1")
	laExecResp, err := svc.ListLocalAppSharedLocalAgentAIConfigOptions(localAppCtx, &runtimev1.ListLocalAppSharedLocalAgentAIConfigOptionsRequest{
		Query: &runtimev1.ListLocalAppSharedLocalAgentAIConfigOptionsRequest_ExternalExecutors{
			ExternalExecutors: &runtimev1.AIConfigExternalExecutorOptionsQuery{CapabilityContract: aicapabilities.TextGenerate},
		},
	})
	if err != nil || len(laExecResp.GetExternalExecutors().GetOptions()) != 1 {
		t.Fatalf("ListLocalAppSharedLocalAgentAIConfigOptions(ExternalExecutors) = %+v, err=%v", laExecResp, err)
	}
	laTargetResp, err := svc.ListLocalAppSharedLocalAgentAIConfigOptions(localAppCtx, &runtimev1.ListLocalAppSharedLocalAgentAIConfigOptionsRequest{
		Query: &runtimev1.ListLocalAppSharedLocalAgentAIConfigOptionsRequest_ExternalTargets{
			ExternalTargets: &runtimev1.AIConfigExternalTargetOptionsQuery{
				CapabilityContract: aicapabilities.TextGenerate,
				ExecutorRef:        rec.ExecutorID,
			},
		},
	})
	if err != nil || len(laTargetResp.GetExternalTargets().GetOptions()) != 1 {
		t.Fatalf("ListLocalAppSharedLocalAgentAIConfigOptions(ExternalTargets) = %+v, err=%v", laTargetResp, err)
	}

	// 3. OverwriteSharedLocalAgentAIConfig with External text.generate -> READY -> disable -> BLOCKED.
	owResp, err := svc.OverwriteSharedLocalAgentAIConfig(ctx, &runtimev1.OverwriteSharedLocalAgentAIConfigRequest{
		Context:          reqCtx,
		ExpectedRevision: "0",
		Capabilities: []*runtimev1.AIConfigCapabilityIntent{
			{
				CapabilityContract: aicapabilities.TextGenerate,
				Route: &runtimev1.AIConfigCapabilityIntent_External{
					External: &runtimev1.AIConfigExternalIntent{
						ExecutorRef: rec.ExecutorID,
						TargetRef:   "llama3.2:latest",
					},
				},
			},
		},
	})
	if err != nil || !owResp.GetCommitted() {
		t.Fatalf("OverwriteSharedLocalAgentAIConfig(external): committed=%v err=%v", owResp.GetCommitted(), err)
	}
	if len(owResp.GetEffectiveSelections()) != 1 ||
		owResp.GetEffectiveSelections()[0].GetState() != runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_READY ||
		owResp.GetEffectiveSelections()[0].GetExternal() == nil {
		t.Fatalf("expected READY external effective selection, got %+v", owResp.GetEffectiveSelections())
	}
	sel := owResp.GetEffectiveSelections()[0]
	if sel.ContextWindowTokens != nil || sel.RequestCapacityFloorTokens != nil {
		t.Fatalf("external text.generate selection must not set local/cloud capacity fields: contextWindowTokens=%v requestCapacityFloorTokens=%v",
			sel.ContextWindowTokens, sel.RequestCapacityFloorTokens)
	}
	if gotCtx := sel.GetExternal().GetTarget().GetContextLength(); gotCtx != ctxLen {
		t.Fatalf("external target context_length = %d, want %d", gotCtx, ctxLen)
	}

	disabled := externalexec.StatusDisabled
	if _, err := extStore.UpdateExecutor("acct-agent-1", rec.ExecutorID, externalexecservice.ExecutorMutations{
		Status: &disabled,
	}); err != nil {
		t.Fatalf("disable executor: %v", err)
	}
	getResp, err := svc.GetSharedLocalAgentAIConfig(ctx, &runtimev1.GetSharedLocalAgentAIConfigRequest{Context: reqCtx})
	if err != nil {
		t.Fatalf("GetSharedLocalAgentAIConfig: %v", err)
	}
	if len(getResp.GetEffectiveSelections()) != 1 ||
		getResp.GetEffectiveSelections()[0].GetState() != runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_BLOCKED {
		t.Fatalf("expected BLOCKED after disabling executor, got %+v", getResp.GetEffectiveSelections())
	}

	// 4. Route policy helpers recognize ROUTE_POLICY_EXTERNAL.
	if got := voiceArtifactRoutePolicy(runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL); got != "external" {
		t.Fatalf("voiceArtifactRoutePolicy(EXTERNAL) = %q, want external", got)
	}
	parsed, err := parsePublicChatRoutePolicy("external")
	if err != nil || parsed != runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL {
		t.Fatalf("parsePublicChatRoutePolicy(external) = %v, %v", parsed, err)
	}
	if label := publicChatRouteLabel(runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL); label != "external" {
		t.Fatalf("publicChatRouteLabel(EXTERNAL) = %q, want external", label)
	}
}
