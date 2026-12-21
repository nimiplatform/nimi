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
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/scheduler"
	"github.com/nimiplatform/nimi/runtime/internal/textbehavior"
)

func textRequestForSerializationTest(spec *runtimev1.TextGenerateScenarioSpec) (*nimillm.TextRequest, error) {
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

	return req, nil
}

func serializeOpenAIResponsesSpecForTest(modelID string, spec *runtimev1.TextGenerateScenarioSpec, stream bool) (map[string]any, error) {
	req, err := textRequestForSerializationTest(spec)
	if err != nil {
		return nil, err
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

func testRemoteLifeSchema(t *testing.T, spec *runtimev1.TextGenerateScenarioSpec) {
	t.Helper()
	if _, err := serializeOpenAIResponsesSpecForTest("gpt-6.1-terra", spec, false); err != nil {
		t.Fatal(err)
	}
	for _, dialect := range []nimillm.TextDialect{nimillm.NewAnthropicMessagesDialect(), nimillm.NewGeminiGenerateContentDialect()} {
		req, err := textRequestForSerializationTest(spec)
		if err != nil {
			t.Fatal(err)
		}
		received := make(chan string, 1)
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			body, _ := io.ReadAll(r.Body)
			received <- string(body)
			w.WriteHeader(http.StatusTeapot)
		}))
		target := nimillm.DialectTarget{Endpoint: server.URL, AllowLoopback: true, APIKey: "test-key", ModelID: "test-model"}
		_, err = dialect.GenerateSync(t.Context(), target, req, nil)
		server.Close()
		select {
		case body := <-received:
			if !strings.Contains(body, `"additionalProperties":false`) {
				t.Fatalf("%s omitted the strict schema: %s", dialect.ID(), body)
			}
		default:
			t.Fatalf("%s rejected the life request before dispatch: %v", dialect.ID(), err)
		}
	}
}

func TestLifeFrameSchemaSerializesOnRemoteRoutes(t *testing.T) {
	input := lifeExecutorTestInput(t, lifeFrameDefaultOutputTokens)
	input.Binding.RoutePolicy = runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD
	input.Entry.Life.SettledAt = input.Now.Add(-20 * time.Second)
	input.Context = projectLifeContext(input.Entry.Life, true, false, nil, input.Now)
	input.Context.LifeSpace = lifePlanningSpaceForTest(t, input.Now, false)
	compiled, err := compileLifeFrameContext(input)
	if err != nil {
		t.Fatal(err)
	}
	testRemoteLifeSchema(t, &runtimev1.TextGenerateScenarioSpec{
		Input: publicChatAgentTurnProviderMessages(compiled.ProviderPrompt.Messages), ResponseFormat: compiled.ResponseFormat,
	})
	result, err := decodeLifeFrameResult(`{"past":[{"activity_ref":"","start_fraction":0,"end_fraction":1,"title":"Walk","description":null,"kind":"routine","end_progress":100,"completes_activity":true}],"future":[],"contact":null,"self_intention":null,"explanation":"","next_check_minutes":30}`)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := input.Entry.Life.acceptPast(result.Past, input.Now, nil, false); err == nil || len(input.Entry.Life.Recent) != 0 {
		t.Fatal("remote output fabricated a past segment without an admitted window")
	}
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
	result, usage, err := svc.executeLifeFrames(input.Work.ctx, &input)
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
	admission, ok := scheduler.ExecutionAdmissionFromContext(ai.contexts[0])
	if !ok || admission.Priority != scheduler.PriorityP2Background || admission.Preempt == nil {
		t.Fatal("life request lost cooperative background admission")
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

	queue := scheduler.New(scheduler.Config{})
	releaseLife, _, err := queue.AcquireForEndpoint(ai.contexts[0], req.GetHead().GetAppId(), "local:shared", admission.Priority, admission.Preempt)
	if err != nil {
		t.Fatal(err)
	}
	defer releaseLife()
	other, _, err := queue.AcquireForEndpoint(t.Context(), "chat-beta", "local:other", scheduler.PriorityP0Foreground, nil)
	if err != nil || input.Work.ctx.Err() != nil {
		t.Fatal("unrelated chat canceled background life")
	}
	other()
	chat := make(chan error, 1)
	ctx, cancel := context.WithTimeout(t.Context(), time.Second)
	defer cancel()
	go func() {
		releaseChat, _, err := queue.AcquireForEndpoint(ctx, "chat-beta", "local:shared", scheduler.PriorityP0Foreground, nil)
		if err == nil {
			releaseChat()
		}
		chat <- err
	}()
	select {
	case <-input.Work.ctx.Done():
	case <-ctx.Done():
		t.Fatal("another agent's foreground chat did not cancel life planning")
	}
	if state := queue.EndpointSnapshot("local:shared"); state.Used != 1 || state.Queued != 1 {
		t.Fatalf("handed off before the life worker exited: %+v", state)
	}
	releaseLife()
	if err := <-chat; err != nil {
		t.Fatal(err)
	}
}

func TestLifeFrameSchemaRestrictsReferencesToProjectedActivities(t *testing.T) {
	input := lifeExecutorTestInput(t, lifeFrameDefaultOutputTokens)
	life := input.Entry.Life
	life.SettledAt = input.Now.Add(-time.Hour)
	settings, err := defaultLifeSpaceSettings()
	if err != nil {
		t.Fatal(err)
	}
	space, err := settings.effectiveAt(input.Now)
	if err != nil {
		t.Fatal(err)
	}
	for _, existing := range []bool{false, true} {
		if existing {
			life.Activities["paused"] = &lifeActivity{Ref: "paused", Title: "Sketch", Kind: "project", Phase: lifePaused}
			life.Activities["done"] = &lifeActivity{Ref: "done", Title: "Walk", Kind: "routine", Phase: lifeCompleted, Progress: 100}
			life.Activities["canceled"] = &lifeActivity{Ref: "canceled", Title: "Poem", Kind: "project", Phase: lifeCanceled}
			life.Activities["reserved"] = &lifeActivity{Ref: "reserved", Title: "Study", Kind: "project", Phase: lifePlanned}
			life.Future = []lifeFrame{{ActivityRef: "reserved", Title: "Study", StartsAt: input.Now.Add(time.Hour), EndsAt: input.Now.Add(2 * time.Hour), Phase: lifePlanned}}
		}
		input.Context = projectLifeContext(life, true, false, nil, input.Now)
		input.Context.LifeSpace = &space
		compiled, err := compileLifeFrameContext(input)
		if err != nil {
			t.Fatal(err)
		}
		schema, err := textbehavior.CompileJSONSchema(compiled.ResponseFormat.GetJsonSchema().AsMap())
		if err != nil {
			t.Fatal(err)
		}
		response := map[string]any{"past": []any{}, "future": []any{}, "self_intention": nil, "explanation": "", "contact": nil, "next_check_minutes": 60}
		check := func(field string, ref any, value any, allowed bool) {
			t.Helper()
			previous := response[field]
			response[field] = value
			if err := schema.Validate(response); (err == nil) != allowed {
				t.Errorf("existing=%t %s ref=%v allowed=%t: %v", existing, field, ref, allowed, err)
			}
			response[field] = previous
		}
		for _, ref := range []any{nil, "", "paused", "reserved", "done", "canceled", "invented", input.Context.LifeSpaceAdmittedActivities[0].ID} {
			known := existing && (ref == "paused" || ref == "reserved")
			newOrKnown := ref == nil || ref == "" || known
			check("past", ref, []any{map[string]any{"activity_ref": ref, "title": "Sketch", "kind": "project", "description": nil, "start_fraction": 0, "end_fraction": 1, "end_progress": 20, "completes_activity": false}}, newOrKnown && ref != "reserved")
			check("future", ref, []any{map[string]any{"activity_ref": ref, "title": "Sketch", "kind": "project", "description": nil, "end_progress": 40, "completes_activity": false, "schedule": map[string]any{"duration_minutes": 10, "place": "", "space_activity": ""}}}, newOrKnown)
			check("self_intention", ref, map[string]any{"activity_ref": ref, "action": "abandon", "title": "", "experience": map[string]any{"action": "create", "object": "Sketch", "result": "abandoned", "outcome": "Set aside the sketch"}}, known)
		}
	}
}

func lifePlanningSpaceForTest(t *testing.T, now time.Time, large bool) *lifeSpace {
	t.Helper()
	settings, err := defaultLifeSpaceSettings()
	if err != nil {
		t.Fatal(err)
	}
	if large {
		settings.Habitat.Places = append(settings.Habitat.Places, lifeHabitatPlace{ID: "garden", Name: "Garden", Archetype: "park"})
		settings.Habitat.Activities[1].PlaceIDs = []string{"commons", "garden"}
		for i := len(settings.Habitat.Activities); i < 24; i++ {
			settings.Habitat.Activities = append(settings.Habitat.Activities, lifeHabitatActivity{
				ID: fmt.Sprintf("a%d", i), Name: "A", PlaceIDs: []string{"garden"}, SocialMode: "solo",
				AllowedDayparts: allHabitatDayparts, MinDurationMinutes: 15 + i, MaxDurationMinutes: 120,
			})
		}
		settings.ContentDigest = ""
	}
	space, err := settings.effectiveAt(now)
	if err != nil {
		t.Fatal(err)
	}
	return &space
}

func TestLifeFrameSchemaBindsActivityToPlaceAndDuration(t *testing.T) {
	for _, size := range []string{"default", "large", "solitary", "absent"} {
		t.Run(size, func(t *testing.T) {
			input := lifeExecutorTestInput(t, lifeFrameDefaultOutputTokens)
			if size != "absent" {
				input.Context.LifeSpace = lifePlanningSpaceForTest(t, input.Now, size == "large")
			}
			input.Context.LifeSpaceSolitary = size == "solitary"
			compiled, err := compileLifeFrameContext(input)
			if err != nil {
				t.Fatal(err)
			}
			estimate, err := lifeCallEstimate(compiled)
			if err != nil {
				t.Fatal(err)
			}
			if estimate > uint64(normalizeAutonomyConfig(nil).GetDailyTokenBudget()) {
				t.Fatalf("one planning call exceeds the default allowance: %d", estimate)
			}
			spec := &runtimev1.TextGenerateScenarioSpec{Input: publicChatAgentTurnProviderMessages(compiled.ProviderPrompt.Messages), ResponseFormat: compiled.ResponseFormat}
			if _, err := capabilitydriver.LlamaStructuredOutputRequestSerializer(spec, false); err != nil {
				t.Fatal(err)
			}
			if _, err := serializeOpenAIResponsesSpecForTest("gpt-6.1-terra", spec, false); err != nil {
				t.Fatal(err)
			}
			check := func(place, activity string, minutes float64, allowed bool) {
				t.Helper()
				raw := fmt.Sprintf(`{"past":[],"future":[{"activity_ref":"","title":"Walk","kind":"routine","description":null,"end_progress":100,"completes_activity":true,
					"schedule":{"place":%q,"space_activity":%q,"duration_minutes":%g}}],"self_intention":null,"explanation":"","contact":null,"next_check_minutes":60}`, place, activity, minutes)
				payload := fmt.Sprintf(`{"choices":[{"message":{"content":%q},"finish_reason":"stop"}]}`, raw)
				parsed, err := capabilitydriver.LlamaTextBehaviorNonStreamParser([]byte(payload), spec)
				if (err == nil) != allowed {
					t.Fatalf("place=%q activity=%q minutes=%v allowed=%t: %v", place, activity, minutes, allowed, err)
				}
				if allowed {
					result, err := decodeLifeFrameResult(parsed.Items[0].Text)
					if err != nil || len(result.Future) != 1 {
						t.Fatalf("decode schedule: %v", err)
					}
					if p := result.Future[0]; p.Place != place || p.LifeSpaceActivity != activity || p.DurationMinutes != minutes {
						t.Fatalf("schedule changed during decoding: %+v", p)
					}
				}
			}
			check("", "", 1, true)
			check("", "", 1440, true)
			check(habitatPersonalQuarterID, "rest", 20, size != "absent")
			check(habitatPersonalQuarterID, "rest", 120, size != "absent")
			check(habitatPersonalQuarterID, "rest", 19.5, false)
			check(habitatPersonalQuarterID, "rest", 121, false)
			check("", "rest", 30, false)
			check(habitatPersonalQuarterID, "", 30, false)
			check("commons", "rest", 30, false)
			check("commons", "spend-time", 15.5, size != "solitary" && size != "absent")
			if size == "large" {
				check("garden", "spend-time", 15, true)
				check("garden", "meet", 15, false)
				check("garden", "a23", 60, true)
			}
		})
	}
}

func TestLifeFrameBudgetPreservesAdmittedSpaceChoicesOrStopsBeforeDispatch(t *testing.T) {
	for _, tc := range []struct {
		name            string
		window          uint64
		limit           int64
		paused, choices int
	}{
		{"room to spare", 32768, 24000, 4, 3},
		{"tight window", 16384, 24000, 4, 3},
		{"tight allowance", 32768, 24000, 8, 24},
		{"insufficient window", 8192, 24000, 4, 0},
		{"insufficient allowance", 32768, 1000, 8, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			input := lifeExecutorTestInput(t, lifeFrameDefaultOutputTokens)
			input.Binding.ContextWindowTokens = tc.window
			svc := newRuntimeAgentServiceForPublicChatTest(t)
			ref := testRuntimeAgentLocalRef("agent-alpha")
			if err := svc.mutateAgent(ref, func(e *agentEntry) ([]*agentEvent, runtimeAgentStateTxHook, error) {
				e.Agent.Autonomy.Enabled = true
				e.Agent.Autonomy.Config.Mode = runtimev1.AgentAutonomyMode_AGENT_AUTONOMY_MODE_LOW
				e.Agent.Autonomy.Config.DailyTokenBudget = tc.limit
				e.Agent.Autonomy.Config.MaxBackgroundOutputTokens = lifeFrameDefaultOutputTokens
				e.Life.SettledAt = input.Now
				for i := 0; i < tc.paused; i++ {
					id := fmt.Sprintf("activity_%026d", i+1)
					e.Life.Activities[id] = &lifeActivity{Ref: id, Title: fmt.Sprintf("Study %d", i+1), Kind: "project", Phase: lifePaused}
				}
				return nil, nil, nil
			}); err != nil {
				t.Fatal(err)
			}
			input.Entry, _ = svc.agentByID(ref)
			input.Source, _ = svc.turnSourceView(ref)
			input.Context = projectLifeContext(input.Entry.Life, true, false, nil, input.Now)
			input.Context.LifeSpace = lifePlanningSpaceForTest(t, input.Now, tc.paused == 8)
			if err := input.Context.ensureLifeSpaceModelProjection(input.Now); err != nil {
				t.Fatal(err)
			}
			core, read := input.Context.Core, input.Context.LifeSpaceRead
			ai := &fakeLifeTurnAI{response: &runtimev1.ExecuteScenarioResponse{FinishReason: runtimev1.FinishReason_FINISH_REASON_STOP, Output: &runtimev1.ScenarioOutput{Output: &runtimev1.ScenarioOutput_TextGenerate{TextGenerate: &runtimev1.TextGenerateOutput{Text: `{"past":[],"future":[],"self_intention":null,"contact":null,"explanation":"","next_check_minutes":60}`}}}}}
			svc.aiBridge.lifeFrameAI = ai
			input.Work = svc.claimAgentBackground(context.Background(), ref)
			defer svc.releaseAgentBackground(ref, input.Work)
			_, _, err := svc.executeLifeFrames(context.Background(), &input)
			if tc.choices == 0 {
				var capacity *agentTurnContextCapacityExceededError
				var budget *lifeBudgetUnavailable
				if len(ai.requests) != 0 || !errors.As(err, &capacity) && !errors.As(err, &budget) {
					t.Fatalf("expected refusal before dispatch: calls=%d err=%v", len(ai.requests), err)
				}
				return
			}
			if err != nil || len(ai.requests) != 1 {
				t.Fatalf("calls=%d err=%v", len(ai.requests), err)
			}
			var view lifeSpacePlanningModelView
			if err := json.Unmarshal([]byte(input.Context.LifeSpaceModelJSON), &view); err != nil {
				t.Fatal(err)
			}
			if input.Context.Core != core || input.Context.LifeSpaceRead != read || len(view.EligibleActivities) != tc.choices || view.EligibleActivities[0].ID != "rest" {
				t.Fatalf("lost planning state or wrong choices: %s", input.Context.LifeSpaceModelJSON)
			}
			spec := ai.requests[0].GetSpec().GetTextGenerate()
			if spec.GetMaxTokens() != lifeFrameDefaultOutputTokens || strings.Contains(spec.GetResponseFormat().GetJsonSchema().String(), "spend-time") != (tc.choices > 1) {
				t.Fatal("output cap or admitted schedule diverged from the actual planning input")
			}
		})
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

type invalidLifeDurationAI struct {
	usage string
	calls int
}

func (ai *invalidLifeDurationAI) ExecuteScenario(_ context.Context, req *runtimev1.ExecuteScenarioRequest) (*runtimev1.ExecuteScenarioResponse, error) {
	ai.calls++
	const proposal = `{"past":[],"future":[{"activity_ref":"","title":"Rest","kind":"routine","description":null,"end_progress":100,"completes_activity":true,"schedule":{"place":"personal-quarter","space_activity":"rest","duration_minutes":1}}],"self_intention":null,"explanation":"","contact":null,"next_check_minutes":60}`
	wire := fmt.Sprintf(`{"choices":[{"message":{"content":%q},"finish_reason":"stop"}],"usage":%s}`, proposal, ai.usage)
	result, err := capabilitydriver.LlamaOpenAIChatNonStreamParser([]byte(wire), req.GetSpec().GetTextGenerate())
	if err == nil || len(result.Items) != 0 {
		return nil, fmt.Errorf("malformed activity passed the captured schema")
	}
	return &runtimev1.ExecuteScenarioResponse{Usage: result.Usage}, err
}

func TestLifeFrameInvalidDurationChargesOnlyReportedUsageOnce(t *testing.T) {
	for _, usage := range []string{"null", `{"prompt_tokens":19,"completion_tokens":7}`} {
		svc := newRuntimeAgentServiceForPublicChatTest(t)
		ref := testRuntimeAgentLocalRef("agent-alpha")
		if err := svc.mutateAgent(ref, func(e *agentEntry) ([]*agentEvent, runtimeAgentStateTxHook, error) {
			e.Agent.Autonomy.Enabled = true
			e.Agent.Autonomy.Config.Mode = runtimev1.AgentAutonomyMode_AGENT_AUTONOMY_MODE_LOW
			return nil, nil, nil
		}); err != nil {
			t.Fatal(err)
		}
		ai := &invalidLifeDurationAI{usage: usage}
		svc.aiBridge.lifeFrameAI = ai
		now := time.Now().UTC()
		for _, at := range []time.Time{now, now.Add(time.Minute)} {
			if err := svc.runLifeFrameSweep(t.Context(), at); err != nil {
				t.Fatal(err)
			}
			svc.lifeFrameWG.Wait()
		}
		after, _ := svc.agentByID(ref)
		var want int64
		if usage != "null" {
			want = 26
		}
		if ai.calls != 1 || after.Agent.GetAutonomy().GetUsedTokensInWindow() != want || after.Life.Current != nil || len(after.Life.Future) != 0 || len(after.Life.Activities) != 0 {
			t.Fatalf("rejected duration: calls=%d tokens=%d activities=%v", ai.calls, after.Agent.GetAutonomy().GetUsedTokensInWindow(), after.Life.Activities)
		}
	}
}

func TestLifeFrameCapacityStopsAndRecoversWithLargerWindow(t *testing.T) {
	svc := newRuntimeAgentServiceForPublicChatTest(t)
	ref := testRuntimeAgentLocalRef("agent-alpha")
	if err := svc.mutateAgent(ref, func(e *agentEntry) ([]*agentEvent, runtimeAgentStateTxHook, error) {
		e.Agent.Autonomy.Enabled = true
		e.Agent.Autonomy.Config.Mode = runtimev1.AgentAutonomyMode_AGENT_AUTONOMY_MODE_HIGH
		return nil, nil, nil
	}); err != nil {
		t.Fatal(err)
	}
	ai := &fakeLifeTurnAI{response: &runtimev1.ExecuteScenarioResponse{
		FinishReason: runtimev1.FinishReason_FINISH_REASON_STOP,
		Output:       &runtimev1.ScenarioOutput{Output: &runtimev1.ScenarioOutput_TextGenerate{TextGenerate: &runtimev1.TextGenerateOutput{Text: `{"past":[],"future":[{"title":"Sketch","kind":"project","schedule":{"duration_minutes":20,"place":"","space_activity":""},"end_progress":10,"completes_activity":false}],"next_check_minutes":60}`}}},
	}}
	svc.aiBridge.lifeFrameAI = ai
	resolver := svc.currentPublicChatBindingResolver()
	window := uint64(2048)
	svc.SetPublicChatBindingResolver(stubPublicChatBindingResolver{resolve: func(ctx context.Context, req PublicChatBindingResolutionRequest) (PublicChatBindingResolution, error) {
		binding, err := resolver.ResolvePublicChatBinding(ctx, req)
		binding.ContextWindowTokens = window
		return binding, err
	}})
	sweep := func(now time.Time) *agentLifeState {
		t.Helper()
		if err := svc.runLifeFrameSweep(t.Context(), now); err != nil {
			t.Fatal(err)
		}
		svc.lifeFrameWG.Wait()
		after, _ := svc.agentByID(ref)
		return after.Life
	}
	now := time.Now().UTC()
	for _, at := range []time.Time{now, now.Add(time.Minute)} {
		if life := sweep(at); life.WaitReason != "context_insufficient" || life.Current != nil || len(ai.requests) != 0 {
			t.Fatalf("insufficient capacity: reason=%q calls=%d", life.WaitReason, len(ai.requests))
		}
	}
	window = 32768
	// Make the next capacity check due without advancing the account clock.
	if err := svc.mutateAgent(ref, func(e *agentEntry) ([]*agentEvent, runtimeAgentStateTxHook, error) {
		e.Life.NextCheckAt = now
		return nil, nil, nil
	}); err != nil {
		t.Fatal(err)
	}
	if life := sweep(time.Now().UTC()); life.WaitReason != "" || life.Current == nil || len(ai.requests) != 1 {
		t.Fatalf("capacity recovery: reason=%q calls=%d", life.WaitReason, len(ai.requests))
	}
}

func TestLifeFrameLoopPlansWithoutConversationAndPersistsAcceptedCoverage(t *testing.T) {
	svc := newRuntimeAgentServiceForPublicChatTest(t)
	ref := testRuntimeAgentLocalRef("agent-alpha")
	ai := &fakeLifeTurnAI{response: &runtimev1.ExecuteScenarioResponse{FinishReason: runtimev1.FinishReason_FINISH_REASON_STOP, Usage: &runtimev1.UsageStats{InputTokens: 100, OutputTokens: 40}, Output: &runtimev1.ScenarioOutput{Output: &runtimev1.ScenarioOutput_TextGenerate{TextGenerate: &runtimev1.TextGenerateOutput{Text: `{"past":[],"future":[{"title":"Sketch the lake","kind":"project","schedule":{"duration_minutes":60,"place":"","space_activity":""},"end_progress":40,"completes_activity":false}],"explanation":"Continue the landscape","contact":"","next_check_minutes":60}`}}}}}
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
		t.Fatal("the Runtime did not supply its zero-prose default LifeSpace to personal planning")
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
