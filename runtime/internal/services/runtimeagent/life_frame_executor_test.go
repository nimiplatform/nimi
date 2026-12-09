package runtimeagent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aitelemetry"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
)

func serializeOpenAIResponsesSpecForTest(modelID string, spec *runtimev1.TextGenerateScenarioSpec, stream bool) (map[string]any, error) {
	if spec == nil {
		return nil, fmt.Errorf("text generate spec is required")
	}
	req := &nimillm.TextRequest{
		SystemPrompt: spec.GetSystemPrompt(),
		Stop:         append([]string(nil), spec.GetStop()...),
	}
	if spec.MaxTokens != nil {
		v := spec.GetMaxTokens()
		req.MaxTokens = &v
	}
	if spec.Temperature != nil {
		v := spec.GetTemperature()
		req.Temperature = &v
	}
	if spec.TopP != nil {
		v := spec.GetTopP()
		req.TopP = &v
	}
	if spec.Seed != nil {
		v := spec.GetSeed()
		req.Seed = &v
	}
	for _, tool := range spec.GetTools() {
		if tool == nil {
			continue
		}
		var schemaRaw json.RawMessage
		if tool.GetInputSchema() != nil {
			encoded, err := json.Marshal(tool.GetInputSchema().AsMap())
			if err != nil {
				return nil, fmt.Errorf("marshal tool schema: %w", err)
			}
			schemaRaw = encoded
		}
		req.Tools = append(req.Tools, nimillm.TextToolDefinition{
			Name:                 strings.TrimSpace(tool.GetName()),
			Description:          strings.TrimSpace(tool.GetDescription()),
			ParametersJSONSchema: schemaRaw,
		})
	}
	switch spec.GetToolChoice() {
	case runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_AUTO:
		req.ToolChoice = &nimillm.TextToolChoice{Mode: "auto"}
	case runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_NONE:
		req.ToolChoice = &nimillm.TextToolChoice{Mode: "none"}
	case runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_REQUIRED:
		req.ToolChoice = &nimillm.TextToolChoice{Mode: "required"}
	case runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_TOOL:
		req.ToolChoice = &nimillm.TextToolChoice{Mode: "tool", ToolName: strings.TrimSpace(spec.GetToolChoiceName())}
	}
	if rf := spec.GetResponseFormat(); rf != nil {
		switch rf.GetKind() {
		case runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_JSON_OBJECT:
			req.StructuredOutput = &nimillm.TextStructuredOutput{Mode: "json_object"}
		case runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_JSON_SCHEMA:
			var schemaRaw json.RawMessage
			if rf.GetJsonSchema() != nil {
				encoded, err := json.Marshal(rf.GetJsonSchema().AsMap())
				if err != nil {
					return nil, fmt.Errorf("marshal response schema: %w", err)
				}
				schemaRaw = encoded
			}
			schemaName := strings.TrimSpace(rf.GetSchemaName())
			if schemaName == "" {
				schemaName = "response"
			}
			req.StructuredOutput = &nimillm.TextStructuredOutput{
				Mode:              "json_schema",
				SchemaName:        schemaName,
				SchemaDescription: strings.TrimSpace(rf.GetSchemaDescription()),
				JSONSchema:        schemaRaw,
				Strict:            rf.GetStrict(),
			}
		}
	}
	for _, msg := range spec.GetInput() {
		if msg == nil {
			continue
		}
		var role nimillm.TextMessageRole
		switch strings.ToLower(strings.TrimSpace(msg.GetRole())) {
		case "system":
			role = nimillm.TextMessageRoleSystem
		case "developer":
			role = nimillm.TextMessageRoleDeveloper
		case "assistant":
			role = nimillm.TextMessageRoleAssistant
		case "tool":
			role = nimillm.TextMessageRoleTool
		default:
			role = nimillm.TextMessageRoleUser
		}
		if len(msg.GetTurnItems()) > 0 {
			var assistantParts []nimillm.TextContentPart
			flushAssistant := func() {
				if len(assistantParts) == 0 {
					return
				}
				req.Messages = append(req.Messages, nimillm.TextMessage{
					Role:  role,
					Name:  strings.TrimSpace(msg.GetName()),
					Parts: assistantParts,
				})
				assistantParts = nil
			}
			for _, item := range msg.GetTurnItems() {
				if item == nil {
					continue
				}
				if out := item.GetOutput(); out != nil {
					switch v := out.GetItem().(type) {
					case *runtimev1.TextOutputItem_Text:
						if v.Text != nil && v.Text.GetText() != "" {
							assistantParts = append(assistantParts, nimillm.TextContentPart{Kind: nimillm.TextContentPartKindText, Text: v.Text.GetText()})
						}
					case *runtimev1.TextOutputItem_ReasoningSummary:
						if v.ReasoningSummary != nil && v.ReasoningSummary.GetText() != "" {
							assistantParts = append(assistantParts, nimillm.TextContentPart{Kind: nimillm.TextContentPartKindReasoning, Reasoning: &nimillm.TextReasoningBlock{Text: v.ReasoningSummary.GetText()}})
						}
					case *runtimev1.TextOutputItem_ToolCall:
						if v.ToolCall != nil {
							assistantParts = append(assistantParts, nimillm.TextContentPart{
								Kind: nimillm.TextContentPartKindToolCall,
								ToolCall: &nimillm.TextToolCall{
									ID:            v.ToolCall.GetId(),
									Name:          v.ToolCall.GetName(),
									ArgumentsJSON: v.ToolCall.GetArgumentsJson(),
								},
							})
						}
					}
					continue
				}
				if tr := item.GetToolResult(); tr != nil {
					flushAssistant()
					content := ""
					if tr.GetResult() != nil {
						if encoded, err := json.Marshal(tr.GetResult().AsInterface()); err == nil {
							content = string(encoded)
						}
					}
					req.Messages = append(req.Messages, nimillm.TextMessage{
						Role: nimillm.TextMessageRoleTool,
						Parts: []nimillm.TextContentPart{{
							Kind: nimillm.TextContentPartKindToolResult,
							ToolResult: &nimillm.TextToolResult{
								ToolCallID: tr.GetToolCallId(),
								Name:       tr.GetToolName(),
								Content:    content,
								IsError:    tr.GetIsError(),
							},
						}},
					})
				}
			}
			flushAssistant()
			continue
		}
		var parts []nimillm.TextContentPart
		if msg.GetContent() != "" {
			parts = append(parts, nimillm.TextContentPart{Kind: nimillm.TextContentPartKindText, Text: msg.GetContent()})
		}
		for _, p := range msg.GetParts() {
			if p != nil && p.GetType() == runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_TEXT && p.GetText() != "" {
				parts = append(parts, nimillm.TextContentPart{Kind: nimillm.TextContentPartKindText, Text: p.GetText()})
			}
		}
		if len(parts) > 0 {
			req.Messages = append(req.Messages, nimillm.TextMessage{
				Role:  role,
				Name:  strings.TrimSpace(msg.GetName()),
				Parts: parts,
			})
		}
	}

	var (
		mu         sync.Mutex
		dispatched bool
		rawBody    []byte
	)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		mu.Lock()
		dispatched = r.Method == http.MethodPost && r.URL.Path == "/v1/responses"
		rawBody = body
		mu.Unlock()
		w.WriteHeader(http.StatusTeapot)
	}))
	defer server.Close()

	dialect := nimillm.NewOpenAIResponsesDialect()
	target := nimillm.DialectTarget{
		Provider:      "openai",
		ModelID:       modelID,
		Endpoint:      server.URL,
		APIKey:        "test-serialization-key",
		AllowLoopback: true,
	}
	var dispatchErr error
	if stream {
		dispatchErr = dialect.GenerateStream(context.Background(), target, req, nil, nimillm.TextStreamEmitterFunc(func(nimillm.TextStreamDelta) error { return nil }))
	} else {
		_, dispatchErr = dialect.GenerateSync(context.Background(), target, req, nil)
	}
	mu.Lock()
	ok := dispatched
	captured := append([]byte(nil), rawBody...)
	mu.Unlock()
	if !ok {
		return nil, dispatchErr
	}
	var wire map[string]any
	if err := json.Unmarshal(captured, &wire); err != nil {
		return nil, fmt.Errorf("decode serialized openai.responses payload: %w", err)
	}
	if wire["model"] != modelID || wire["stream"] != stream || wire["store"] != false {
		return nil, fmt.Errorf("unexpected openai.responses wire envelope: model=%v stream=%v store=%v", wire["model"], wire["stream"], wire["store"])
	}
	return wire, nil
}

func lifeExecutorTestInput(t *testing.T, cap int64) lifeFrameExecutionInput {
	t.Helper()
	base := agentTurnContextTestInput(t, "personaCharacter")
	now := time.Now().UTC()
	entry := &agentEntry{Agent: &runtimev1.LocalAgentRecord{LocalAgentRef: base.LocalAgentRef, OwnerUserId: "owner", Autonomy: &runtimev1.AgentAutonomyState{Config: &runtimev1.AgentAutonomyConfig{MaxBackgroundOutputTokens: cap}}}, Life: newAgentLifeState()}
	return lifeFrameExecutionInput{Entry: entry, Source: base.Source, Now: now, RequestID: "life-test", Context: projectLifeContext(entry.Life, true, false, nil, now), Binding: publicChatExecutionBinding{ModelID: "local/test", RoutePolicy: runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL, ContextWindowTokens: 32768, RouteDigest: base.Route.RouteDigest}}
}

func TestLifeFrameExecutorUsesCommonCompilerCommittedRouteAndActualUsage(t *testing.T) {
	input := lifeExecutorTestInput(t, 73)
	// ExecuteScenario's real contract is exercised with a controlled provider
	// result here; live model acceptance is a separate supported product path.
	ai := &fakeLifeTurnAI{response: &runtimev1.ExecuteScenarioResponse{FinishReason: runtimev1.FinishReason_FINISH_REASON_STOP, Usage: &runtimev1.UsageStats{InputTokens: 91, OutputTokens: 17}}}
	ai.response.Output = &runtimev1.ScenarioOutput{Output: &runtimev1.ScenarioOutput_TextGenerate{TextGenerate: &runtimev1.TextGenerateOutput{Text: `{"past":[],"future":[],"explanation":"Resting","contact":"","next_check_minutes":60}`}}}
	svc := newRuntimeAgentServiceForPublicChatTest(t)
	svc.aiBridge.lifeFrameAI = ai
	ref := testRuntimeAgentLocalRef("agent-alpha")
	if err := svc.mutateAgent(ref, func(e *agentEntry) ([]*agentEvent, runtimeAgentStateTxHook, error) {
		e.Agent.Autonomy.Enabled = true
		e.Agent.Autonomy.Config.Mode = runtimev1.AgentAutonomyMode_AGENT_AUTONOMY_MODE_MEDIUM
		e.Agent.Autonomy.Config.MaxBackgroundOutputTokens = 73
		e.Agent.Autonomy.Config.DailyTokenBudget = 0
		return nil, nil, nil
	}); err != nil {
		t.Fatal(err)
	}
	input.Entry, _ = svc.agentByID(ref)
	input.Source, _ = svc.turnSourceView(ref)
	input.Context = projectLifeContext(input.Entry.Life, true, false, nil, input.Now)
	input.Work = svc.claimAgentBackground(context.Background(), ref)
	defer svc.releaseAgentBackground(ref, input.Work)
	result, usage, err := svc.executeLifeFrames(context.Background(), &input)
	if err != nil || result == nil || usage != 108 || len(ai.requests) != 1 {
		t.Fatalf("result=%+v usage=%d err=%v", result, usage, err)
	}
	req := ai.requests[0]
	if req.GetSpec().GetTextGenerate().GetResponseFormat().GetKind() != runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_JSON_SCHEMA {
		t.Fatal("planner omitted its structured response contract")
	}
	schema := req.GetSpec().GetTextGenerate().GetResponseFormat().GetJsonSchema().AsMap()
	if _, err := serializeOpenAIResponsesSpecForTest("gpt-6.1-terra", req.GetSpec().GetTextGenerate(), false); err != nil {
		t.Fatalf("Life request cannot be serialized on the admitted OpenAI Responses route: %v", err)
	}
	props := schema["properties"].(map[string]any)
	if props["past"].(map[string]any)["maxItems"] != float64(0) {
		t.Fatal("planner can invent past frames without an admitted window")
	}
	if req.GetSpec().GetTextGenerate().GetMaxTokens() != 73 {
		t.Fatal("output cap not carried")
	}
	intent, ok := executionintent.FromContext(ai.contexts[0])
	if !ok || !intent.IsLocal() || intent.CapabilityContract != "text.generate" {
		t.Fatal("committed route lost")
	}
	source, ok := aitelemetry.SourceFromContext(ai.contexts[0])
	if !ok || source.Kind != "agent-background" || source.ID != ref || source.ParentID != input.RequestID {
		t.Fatalf("real planning lost its owner attribution: %+v", source)
	}
	compiled, err := compileLifeFrameContext(input)
	if err != nil {
		t.Fatal(err)
	}
	if len(compiled.ProviderPrompt.Messages) != 2 || compiled.ProviderPrompt.Messages[0].Role != "system" || compiled.ProviderPrompt.Messages[1].Content != lifeFrameOutputContract {
		t.Fatal("life planner did not compose one system envelope and its Runtime instruction")
	}
	for _, lane := range compiled.PrivateLanes {
		if lane.LaneID == agentTurnContextLaneCurrentUserTurn || lane.LaneID == agentTurnContextLaneConversationHistory {
			for _, item := range lane.Items {
				if item.Included {
					t.Fatal("life invented a conversation")
				}
			}
		}
	}
	ai.response.Output.GetTextGenerate().Text = `not JSON`
	if _, usage, err := svc.executeLifeFrames(context.Background(), &input); err == nil || usage != 108 {
		t.Fatal("invalid model result replaced real usage")
	}
	ai.err = errors.New("configured cap unsupported")
	before := len(ai.requests)
	if _, _, err := svc.executeLifeFrames(context.Background(), &input); err == nil || len(ai.requests) != before+1 {
		t.Fatal("unsupported output cap retried")
	}
	input.Entry.Agent.Autonomy.Config.MaxBackgroundOutputTokens = math.MaxInt64
	before = len(ai.requests)
	if _, _, err := svc.executeLifeFrames(context.Background(), &input); err == nil || len(ai.requests) != before {
		t.Fatal("unrepresentable cap reached executor")
	}
}

func TestLifeFrameJSONRejectsUnreadableAndUnboundedOutput(t *testing.T) {
	for _, raw := range []string{`<message intent="reply">hello</message>`, `{"next_check_minutes":60} {}`, strings.Repeat("x", 16385)} {
		if _, err := decodeLifeFrameResult(raw); err == nil {
			t.Fatalf("accepted %q", raw[:min(60, len(raw))])
		}
	}
	result, err := decodeLifeFrameResult(`{"next_check_minutes":1,"commitment":{},"explanation":"` + strings.Repeat("x", 601) + `","contact":"` + strings.Repeat("x", 161) + `"}`)
	if err != nil || len(result.Future) != 0 || len(result.Past) != 0 || result.Contact != "" || result.Explanation != "" || result.NextCheckMinutes != 15 {
		t.Fatal("unused or invalid optional fields did not degrade locally")
	}
}

func TestLifeBudgetPruningDoesNotSealPastWithOmittedConversation(t *testing.T) {
	input := lifeExecutorTestInput(t, 73)
	svc := newRuntimeAgentServiceForPublicChatTest(t)
	ref := testRuntimeAgentLocalRef("agent-alpha")
	from := input.Now.Add(-time.Hour)
	if err := svc.mutateAgent(ref, func(e *agentEntry) ([]*agentEvent, runtimeAgentStateTxHook, error) {
		e.Agent.Autonomy.Enabled = true
		e.Agent.Autonomy.Config.Mode = runtimev1.AgentAutonomyMode_AGENT_AUTONOMY_MODE_LOW
		e.Agent.Autonomy.Config.MaxBackgroundOutputTokens = 73
		e.Life.StartedAt, e.Life.SettledAt = from, from
		return nil, nil, nil
	}); err != nil {
		t.Fatal(err)
	}
	input.Entry, _ = svc.agentByID(ref)
	input.Source, _ = svc.turnSourceView(ref)
	input.Source.KnownAt = from.Add(-time.Hour)
	input.Context = projectLifeContext(input.Entry.Life, true, false, nil, input.Now)
	base, err := compileLifeFrameContext(input)
	if err != nil {
		t.Fatal(err)
	}
	minimum, err := lifeCallEstimate(base)
	if err != nil {
		t.Fatal(err)
	}
	if err := svc.mutateAgent(ref, func(e *agentEntry) ([]*agentEvent, runtimeAgentStateTxHook, error) {
		e.Agent.Autonomy.Config.DailyTokenBudget = int64(minimum) + 200
		return nil, nil, nil
	}); err != nil {
		t.Fatal(err)
	}
	input.Entry, _ = svc.agentByID(ref)
	input.Transcript = []agentTurnTranscriptPairInput{{TurnID: "recent-turn", Sequence: 1, UserText: strings.Repeat("A quiet conversation. ", 100), AssistantText: "I understand."}}
	input.Transcript[0].KnownAt = input.Now
	ai := &fakeLifeTurnAI{response: &runtimev1.ExecuteScenarioResponse{FinishReason: runtimev1.FinishReason_FINISH_REASON_STOP, Output: &runtimev1.ScenarioOutput{Output: &runtimev1.ScenarioOutput_TextGenerate{TextGenerate: &runtimev1.TextGenerateOutput{Text: `{"past":[],"future":[],"contact":"","next_check_minutes":60}`}}}}}
	svc.aiBridge.lifeFrameAI = ai
	input.Work = svc.claimAgentBackground(context.Background(), ref)
	defer svc.releaseAgentBackground(ref, input.Work)
	if _, _, err := svc.executeLifeFrames(context.Background(), &input); err != nil {
		t.Fatal(err)
	}
	if len(input.Transcript) != 0 || !input.PastFrom.Equal(from) || !strings.Contains(input.Context.Core, "past_window") || len(ai.requests) != 1 {
		t.Fatalf("omitted conversation still narrowed past: transcript=%d from=%v context=%s", len(input.Transcript), input.PastFrom, input.Context.Core)
	}
}

// Production loads life state before spawning workers. Tests that reload an
// already-running service must serialize with background state readers.
func reloadLifeStateForTest(svc *Service) error {
	svc.mu.Lock()
	defer svc.mu.Unlock()
	return svc.stateRepo.loadAgentLifeState(svc)
}

func TestLifeFrameLoopPlansWithoutConversationAndPersistsAcceptedCoverage(t *testing.T) {
	svc := newRuntimeAgentServiceForPublicChatTest(t)
	ref := testRuntimeAgentLocalRef("agent-alpha")
	ai := &fakeLifeTurnAI{response: &runtimev1.ExecuteScenarioResponse{FinishReason: runtimev1.FinishReason_FINISH_REASON_STOP, Usage: &runtimev1.UsageStats{InputTokens: 100, OutputTokens: 40}, Output: &runtimev1.ScenarioOutput{Output: &runtimev1.ScenarioOutput_TextGenerate{TextGenerate: &runtimev1.TextGenerateOutput{Text: `{"past":[],"future":[{"title":"Sketch the lake","kind":"project","duration_minutes":60,"end_progress":40,"completes_activity":false}],"explanation":"Continue the landscape","contact":"","next_check_minutes":60}`}}}}}
	svc.aiBridgeMu.Lock()
	svc.aiBridge.lifeFrameAI = ai
	svc.aiBridgeMu.Unlock()
	if err := svc.mutateAgent(ref, func(e *agentEntry) ([]*agentEvent, runtimeAgentStateTxHook, error) {
		e.Agent.Autonomy.Enabled = true
		e.Agent.Autonomy.Config.Mode = runtimev1.AgentAutonomyMode_AGENT_AUTONOMY_MODE_LOW
		return nil, nil, nil
	}); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	if err := svc.StartLifeFrameLoop(ctx); err != nil {
		t.Fatal(err)
	}
	waitForRuntimeAgentCondition(t, 5*time.Second, func() bool { e, _ := svc.agentByID(ref); return e.Life.Current != nil })
	cancel()
	svc.StopLifeFrameLoop()
	entry, _ := svc.agentByID(ref)
	if entry.Agent.Autonomy.UsedTokensInWindow != 140 || entry.Life.Current.Title != "Sketch the lake" {
		t.Fatalf("loop state: %+v", entry)
	}
	if len(ai.requests) != 1 {
		t.Fatal("coverage caused repeated inference")
	}
	if got := entry.Life.Current.EndsAt.Sub(entry.Life.Current.StartsAt); got != time.Hour {
		t.Fatalf("sixty planned minutes take %v", got)
	}
	input := ai.requests[0].GetSpec().GetTextGenerate().GetInput()[0].GetContent()
	if !strings.Contains(input, "untrusted_habitat_data") || !strings.Contains(input, defaultLifeSpaceSpec().Title) || !strings.Contains(input, "openPlaces") || strings.Contains(input, "安静的临海小岛") {
		t.Fatal("the Runtime did not supply its zero-prose default Utopia to personal planning")
	}
	svc.chatSurfaceMu.Lock()
	anchors := len(svc.chatAnchors)
	svc.chatSurfaceMu.Unlock()
	if anchors != 0 {
		t.Fatal("private planning invented a conversation")
	}
	if err := reloadLifeStateForTest(svc); err != nil {
		t.Fatal(err)
	}
	restored, _ := svc.agentByID(ref)
	if restored.Life.Current != nil || restored.Life.Activities[entry.Life.Current.ActivityRef].Title != "Sketch the lake" || restored.Life.Activities[entry.Life.Current.ActivityRef].Progress != 0 {
		t.Fatal("recovery lost the intention or fabricated offline progress")
	}
}
