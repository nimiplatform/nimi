package runtimeagent

import (
	"context"
	"errors"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"github.com/nimiplatform/nimi/runtime/internal/textbehavior"
	"google.golang.org/protobuf/types/known/structpb"
)

func TestLocalAppConversationBudgetsCapturedReasoningInBothRounds(t *testing.T) {
	t.Parallel()
	svc := newRuntimeAgentServiceForPublicChatTest(t)
	events := newPublicChatEmitCapture()
	svc.SetPublicChatAppEmitter(events.emit)
	decision := localAppConversationDecision(accountservice.LocalAppOperationOpenConversation, 1, "user-1")
	handle := mintLocalAppAgentHandle(decision, testRuntimeAgentLocalRef("agent-alpha"))
	opened, err := svc.OpenLocalAppConversation(accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), decision),
		&runtimev1.OpenLocalAppConversationRequest{AgentHandle: handle})
	if err != nil {
		t.Fatal(err)
	}
	decision.Operation = accountservice.LocalAppOperationSendConversationTurn
	defaults := publicChatStructPayload(t, map[string]any{"reasoning": map[string]any{"activation": "required", "effort": "high"}})
	const text = runtimeAgentAIConfigCapabilityTextGenerate
	const local = runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL
	binding := publicChatExecutionBinding{
		ModelID: "local/default", CapabilityContract: text, RoutePolicy: local, LocalAIConfigIntent: true,
		ExecutionIntent: executionintent.Intent{CapabilityContract: text, Route: local, Defaults: defaults},
	}
	next := svc.machineExecutionBindingResolver
	upsertPublicChatTestAgentAIConfig(t, svc, binding)
	calls := 0
	svc.SetPublicChatTurnExecutor(stubPublicChatTurnExecutor{
		stream: func(ctx context.Context, req *PublicChatTurnExecutionRequest, emit func(*runtimev1.StreamScenarioEvent) error) error {
			calls++
			streamer := &targetRefCapturePublicChatScenarioStreamer{}
			if err := NewAIBackedPublicChatTurnExecutor(streamer).StreamChatTurn(ctx, req, nil); err != nil {
				return err
			}
			spec := streamer.request.GetSpec().GetTextGenerate()
			if spec.MaxTokens != nil || spec.Reasoning != nil {
				t.Error("turn reservation or slot default became explicit request controls")
			}
			want := int32(4096)
			if calls == 3 {
				want = 1024
			}
			if got := textbehavior.ApplyInternalOutputBudget(streamer.ctx, spec, nil, true).GetMaxTokens(); got != want {
				t.Errorf("provider step %d got %d output tokens, want %d", calls, got, want)
			}
			if calls == 1 {
				// The next turn can change, but this turn's private recall
				// must stay on the same snapshot and allowance.
				svc.setMachineExecutionBindingResolver(next)
				return emitWorkText(emit, `<message intent="recall" id="message-0"><query>harbor</query></message>`, runtimev1.FinishReason_FINISH_REASON_STOP)
			}
			return emitWorkText(emit, publicChatStructuredEnvelopeAPML("message-final", "arrived"), runtimev1.FinishReason_FINISH_REASON_STOP)
		},
	})
	for _, id := range []string{"high", "ordinary"} {
		sent, err := svc.SendLocalAppConversationTurn(accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), decision),
			&runtimev1.SendLocalAppConversationTurnRequest{
				AgentHandle: handle, ConversationAnchorId: opened.ConversationAnchorId, RequestId: id,
				Parts: []*runtimev1.LocalAppConversationInputPart{{Part: &runtimev1.LocalAppConversationInputPart_Text{Text: &runtimev1.LocalAppConversationTextPart{Text: "arrived?"}}}},
			})
		if err != nil {
			t.Fatal(err)
		}
		// Text admission may be free before the terminal projection is stored.
		event := events.waitForMessageType(t, publicChatTurnCompletedType)
		if event.GetPayload().GetFields()["turn_id"].GetStringValue() != sent.GetTurnId() {
			t.Fatal("unexpected completed turn")
		}
		svc.chatSurfaceMu.Lock()
		last := clonePublicChatTurnProjectionState(svc.chatAnchors[opened.ConversationAnchorId].CompletedTurnSnapshots[sent.GetTurnId()])
		svc.chatSurfaceMu.Unlock()
		if last == nil || last.Status != publicChatTurnStatusCompleted {
			t.Fatalf("%s turn failed: %+v", id, last)
		}
		budget := last.ContextSummary.GetBudget()
		if id == "high" && (calls != 2 || budget.GetReservedReasoningTokens() != 4096 || budget.GetReservedOutputTokens() != 4096) {
			t.Fatalf("private recall steps=%d budget=%v", calls, budget)
		}
		if id == "ordinary" && (calls != 3 || budget.GetReservedReasoningTokens() != 0 || budget.GetReservedOutputTokens() != 1024) {
			t.Fatalf("new slot steps=%d budget=%v", calls, budget)
		}
	}
}

func TestPublicChatContextBudgetControls(t *testing.T) {
	t.Parallel()
	required := runtimev1.ReasoningActivation_REASONING_ACTIVATION_REQUIRED
	disabled := &publicChatReasoningConfig{Activation: runtimev1.ReasoningActivation_REASONING_ACTIVATION_DISABLED}
	intense := &publicChatReasoningConfig{Activation: required, Effort: runtimev1.ReasoningEffort_REASONING_EFFORT_MAXIMUM}
	exact := &publicChatReasoningConfig{Activation: required, ExactBudgetTokens: 333}
	high := map[string]any{"activation": "required", "effort": "high"}
	for _, tc := range []struct {
		name              string
		slot              map[string]any
		turn              *publicChatReasoningConfig
		max               int32
		origin            string
		output, reasoning uint64
	}{
		{"absent", nil, nil, 0, "user", 1024, 0},
		{"disabled", map[string]any{"reasoning": map[string]any{"activation": "disabled"}}, nil, 0, "user", 1024, 0},
		{"model default", map[string]any{"reasoning": map[string]any{"activation": "adaptive"}}, nil, 0, "app", 1024, 1024},
		{"adaptive xhigh", map[string]any{"reasoning": map[string]any{"activation": "adaptive", "effort": "xhigh"}}, nil, 0, "app", 4096, 4096},
		{"off replaces high", map[string]any{"reasoning": high}, disabled, 0, "user", 1024, 0},
		{"maximum replaces off", map[string]any{"reasoning": map[string]any{"activation": "disabled"}}, intense, 0, "user", 4096, 4096},
		{"exact replaces high", map[string]any{"reasoning": high}, exact, 0, "user", 1024, 333},
		{"slot limit", map[string]any{"reasoning": high, "maxTokens": 128}, nil, 0, "user", 128, 128},
		{"wire limit", map[string]any{"reasoning": high, "max_tokens": 6023}, nil, 0, "app", 6023, 6023},
		{"caller priority", map[string]any{"reasoning": high, "maxTokens": 8192}, nil, 777, "app", 777, 777},
		{"background cap", map[string]any{"reasoning": high, "maxTokens": 8192}, nil, 280, "contact", 280, 280},
		{"background default", map[string]any{"reasoning": high}, nil, 0, publicChatTurnOriginFollowUp, 1024, 1024},
	} {
		t.Run(tc.name, func(t *testing.T) {
			binding := publicChatExecutionBinding{CapabilityContract: runtimeAgentAIConfigCapabilityTextGenerate, ContextWindowTokens: 1 << 20}
			binding.ExecutionIntent.Defaults = publicChatStructPayload(t, tc.slot)
			budget, err := publicChatContextBudget(binding, publicChatTurnState{Reasoning: tc.turn, Origin: tc.origin}, tc.max)
			if err != nil {
				t.Fatal(err)
			}
			result, err := applyAgentTurnContextBudget(nil, budget)
			if err != nil || result.Manifest.ReservedOutputTokens != tc.output || result.Manifest.ReservedReasoningTokens != tc.reasoning {
				t.Fatalf("planned %+v error %v, want output %d reasoning %d", result.Manifest, err, tc.output, tc.reasoning)
			}
		})
	}
}

func TestHighEffortGrowsWithinSpareContextOnly(t *testing.T) {
	t.Parallel()
	binding := publicChatExecutionBinding{CapabilityContract: runtimeAgentAIConfigCapabilityTextGenerate}
	binding.ExecutionIntent.Defaults = publicChatStructPayload(t, map[string]any{"reasoning": map[string]any{"activation": "required", "effort": "high"}})
	turn := publicChatTurnState{Origin: publicChatTurnOriginUser}
	lanes := []agentTurnContextLane{{Items: []agentTurnContextItem{
		{Mandatory: true, TokenEstimate: 4096},
		{TruncationClass: agentTurnContextTruncationHistory, TokenEstimate: 1024},
	}}}
	binding.ContextWindowTokens = 4096 + 1024 + publicChatContextSafetyTokens + publicChatContextAdapterTokens + 2*1500 + 1
	plan := func() (agentTurnContextBudgetManifestV1, error) {
		budget, err := publicChatContextBudget(binding, turn, 0)
		if err != nil {
			return agentTurnContextBudgetManifestV1{}, err
		}
		result, err := applyAgentTurnContextBudget(lanes, budget)
		return result.Manifest, err
	}
	if got, err := plan(); err != nil || got.ReservedOutputTokens != 1500 || got.ReservedReasoningTokens != 1500 || got.UsedTokens != 5120 || got.InputBudgetTokens != 5121 {
		t.Fatalf("small context must preserve history and use only spare capacity: %+v %v", got, err)
	}
	binding.ExecutionIntent.Defaults.Fields["maxTokens"] = structpb.NewNumberValue(4096)
	var capacity *agentTurnContextCapacityExceededError
	if got, err := plan(); !errors.As(err, &capacity) || got.ReservedOutputTokens != 4096 {
		t.Fatalf("configured limit cannot shrink to force admission: %+v %v", got, err)
	}
	binding.ExecutionIntent.Defaults.Fields["maxTokens"] = structpb.NewNumberValue(1.2)
	if _, err := plan(); err == nil {
		t.Fatal("invalid configured limit cannot become an automatic allowance")
	} else if code, _ := grpcerr.ExtractReasonCode(err); code != runtimev1.ReasonCode_AI_CONFIG_INVALID {
		t.Fatalf("invalid default failed with %s", code)
	}
}
