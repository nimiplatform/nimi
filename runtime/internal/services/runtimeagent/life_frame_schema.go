package runtimeagent

import (
	"encoding/json"
	"sort"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"google.golang.org/protobuf/types/known/structpb"
)

// Encode the already admitted planning window in generation constraints. The
// owner validates identities, text limits, chronology and progress on commit.
// Keep the wire schema within the shared strict subset supported by Responses.
func lifeFrameResponseFormat(view *agentTurnLifeContextInput, binding publicChatExecutionBinding) (*runtimev1.ResponseFormat, uint64, error) {
	if err := view.ensureLifeSpaceModelProjection(time.Now().UTC()); err != nil {
		return nil, 0, err
	}
	var core struct {
		PastWindow  *struct{} `json:"past_window"`
		FutureSlots *int      `json:"future_slots"`
		Activities  []struct {
			Ref      string `json:"activity_ref"`
			Reserved bool   `json:"reserved_for_future"`
		} `json:"activities"`
	}
	if err := json.Unmarshal([]byte(view.Core), &core); err != nil {
		return nil, 0, err
	}
	refs := make([]any, 0, len(core.Activities))
	pastRefs := make([]any, 0, len(core.Activities))
	for _, activity := range core.Activities {
		if activity.Ref != "" {
			refs = append(refs, activity.Ref)
			if !activity.Reserved {
				pastRefs = append(pastRefs, activity.Ref)
			}
		}
	}
	null := map[string]any{"type": "null"}
	// Local structured decoding supports numeric and array bounds. Remote
	// dialects share a smaller subset. The owner enforces both on commit.
	local := binding.RoutePolicy == runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL
	number := func(kind string, low, high int) map[string]any {
		field := map[string]any{"type": kind}
		if local {
			field["minimum"], field["maximum"] = low, high
		}
		return field
	}
	object := func(props map[string]any) map[string]any {
		keys := make([]string, 0, len(props))
		for key := range props {
			keys = append(keys, key)
		}
		sort.Strings(keys)
		required := make([]any, len(keys))
		for i, key := range keys {
			required[i] = key
		}
		return map[string]any{"type": "object", "properties": props, "required": required, "additionalProperties": false}
	}
	segment := func(past bool) map[string]any {
		available := refs
		if past {
			available = pastRefs
		}
		props := map[string]any{
			"description":        map[string]any{"anyOf": []any{map[string]any{"type": "null"}, object(map[string]any{"action": map[string]any{"type": "string", "enum": []any{"create", "practice", "explore", "reflect"}}, "object": map[string]any{"type": "string"}, "result": map[string]any{"type": "string", "enum": []any{"completed", "key_result"}}, "outcome": map[string]any{"type": "string"}})}},
			"activity_ref":       map[string]any{"anyOf": []any{null, map[string]any{"type": "string", "enum": append([]any{""}, available...)}}},
			"title":              map[string]any{"type": "string"},
			"kind":               map[string]any{"type": "string", "enum": []any{"routine", "project"}},
			"end_progress":       number("integer", 0, 100),
			"completes_activity": map[string]any{"type": "boolean"},
		}
		if past {
			props["start_fraction"] = number("number", 0, 1)
			props["end_fraction"] = number("number", 0, 1)
		} else {
			schedule := func(activity string, places []string, minM, maxM int) map[string]any {
				ids := make([]any, len(places))
				for i, place := range places {
					ids[i] = place
				}
				return object(map[string]any{
					"space_activity":   map[string]any{"type": "string", "enum": []any{activity}},
					"place":            map[string]any{"type": "string", "enum": ids},
					"duration_minutes": number("number", minM, maxM),
				})
			}
			options := []any{schedule("", []string{""}, 1, 1440)}
			for _, activity := range view.LifeSpaceAdmittedActivities {
				options = append(options, schedule(activity.ID, activity.Places, activity.MinM, activity.MaxM))
			}
			props["schedule"] = map[string]any{"anyOf": options}
		}
		return object(props)
	}
	pastSlots, futureSlots := 0, 3
	if core.PastWindow != nil {
		pastSlots = 3
	}
	if core.FutureSlots != nil {
		futureSlots = min(3, max(0, *core.FutureSlots))
	}
	selfIntention := null
	if len(refs) > 0 {
		selfIntention = map[string]any{"anyOf": []any{null, object(map[string]any{
			"action":       map[string]any{"type": "string", "enum": []any{"change", "abandon"}},
			"activity_ref": map[string]any{"type": "string", "enum": refs},
			"title":        map[string]any{"type": "string"},
			"experience": object(map[string]any{
				"action":  map[string]any{"type": "string", "enum": []any{"create", "practice", "explore", "reflect"}},
				"object":  map[string]any{"type": "string"},
				"result":  map[string]any{"type": "string", "enum": []any{"direction_changed", "abandoned"}},
				"outcome": map[string]any{"type": "string"},
			}),
		})}}
	}
	segments := func(past bool, slots int) map[string]any {
		field := map[string]any{"type": "array", "items": segment(past)}
		if local {
			field["maxItems"] = slots
		}
		return field
	}
	schema := object(map[string]any{
		"self_intention":     selfIntention,
		"past":               segments(true, pastSlots),
		"future":             segments(false, futureSlots),
		"explanation":        map[string]any{"type": "string"},
		"contact":            map[string]any{"type": []any{"string", "null"}},
		"next_check_minutes": number("integer", 15, 1440),
	})
	return lifeStructuredResponseFormat("life_frames", schema, binding)
}

func lifeStructuredResponseFormat(name string, schema map[string]any, binding publicChatExecutionBinding) (*runtimev1.ResponseFormat, uint64, error) {
	doc, err := structpb.NewStruct(schema)
	if err != nil {
		return nil, 0, err
	}
	format := &runtimev1.ResponseFormat{Kind: runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_JSON_SCHEMA, JsonSchema: doc, SchemaName: name, Strict: true}
	// The local engine compiles response_format into a decoding grammar.
	// Only the prompt occupies its input window. Retain the conservative
	// schema allowance where remote adapters may include it in the input.
	if binding.RoutePolicy == runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL {
		return format, 0, nil
	}
	raw, err := json.Marshal(schema)
	if err != nil {
		return nil, 0, err
	}
	return format, uint64(len(raw)), nil
}
