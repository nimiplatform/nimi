package main

import (
	"fmt"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"google.golang.org/protobuf/types/known/structpb"
	"strings"
	"time"
)

type multiStringFlag []string

func (f *multiStringFlag) String() string {
	if f == nil || len(*f) == 0 {
		return ""
	}
	return strings.Join(*f, ",")
}

func (f *multiStringFlag) Set(value string) error {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return fmt.Errorf("input value cannot be empty")
	}
	*f = append(*f, trimmed)
	return nil
}

func (f *multiStringFlag) Values() []string {
	if f == nil || len(*f) == 0 {
		return []string{}
	}
	out := make([]string, 0, len(*f))
	for _, item := range *f {
		trimmed := strings.TrimSpace(item)
		if trimmed == "" {
			continue
		}
		out = append(out, trimmed)
	}
	return out
}

func streamEventJSON(event *runtimev1.StreamScenarioEvent) map[string]any {
	payload := map[string]any{
		"event_type": event.GetEventType().String(),
		"sequence":   event.GetSequence(),
		"trace_id":   event.GetTraceId(),
		"timestamp":  "",
	}
	if ts := event.GetTimestamp(); ts != nil {
		payload["timestamp"] = ts.AsTime().UTC().Format(time.RFC3339Nano)
	}

	switch event.GetEventType() {
	case runtimev1.StreamEventType_STREAM_EVENT_STARTED:
		payload["started"] = map[string]any{
			"model_resolved": event.GetStarted().GetModelResolved(),
			"route_decision": event.GetStarted().GetRouteDecision().String(),
		}
	case runtimev1.StreamEventType_STREAM_EVENT_DELTA:
		delta := event.GetDelta()
		payloadDelta := map[string]any{}
		if item := delta.GetTextOutputItem(); item != nil {
			payloadDelta["item_index"] = item.GetItemIndex()
			payloadDelta["item_completed"] = item.GetItemCompleted()
			switch value := item.GetDelta().(type) {
			case *runtimev1.TextOutputItemDelta_Text:
				payloadDelta["text"] = value.Text.GetText()
			case *runtimev1.TextOutputItemDelta_ReasoningSummary:
				payloadDelta["reasoning_summary"] = value.ReasoningSummary.GetText()
			case *runtimev1.TextOutputItemDelta_ToolCall:
				payloadDelta["tool_call"] = map[string]any{
					"id": value.ToolCall.GetId(), "name": value.ToolCall.GetName(), "arguments_json": value.ToolCall.GetArgumentsJson(),
				}
			case *runtimev1.TextOutputItemDelta_ReasoningContinuity:
				payloadDelta["reasoning_continuity"] = map[string]any{
					"kind": value.ReasoningContinuity.GetKind(), "version": value.ReasoningContinuity.GetVersion(), "size_bytes": len(value.ReasoningContinuity.GetPayload()),
				}
			}
		}
		if value, ok := delta.GetDelta().(*runtimev1.ScenarioStreamDelta_Artifact); ok {
			payloadDelta["mime_type"] = value.Artifact.GetMimeType()
			payloadDelta["chunk_size"] = len(value.Artifact.GetChunk())
		}
		payload["delta"] = payloadDelta
	case runtimev1.StreamEventType_STREAM_EVENT_USAGE:
		payload["usage"] = map[string]any{
			"input_tokens":  event.GetUsage().GetInputTokens(),
			"output_tokens": event.GetUsage().GetOutputTokens(),
			"compute_ms":    event.GetUsage().GetComputeMs(),
		}
	case runtimev1.StreamEventType_STREAM_EVENT_COMPLETED:
		payload["completed"] = map[string]any{
			"finish_reason": event.GetCompleted().GetFinishReason().String(),
		}
	case runtimev1.StreamEventType_STREAM_EVENT_FAILED:
		failed := map[string]any{
			"reason_code": event.GetFailed().GetReasonCode().String(),
			"action_hint": event.GetFailed().GetActionHint(),
		}
		if interruption := event.GetFailed().GetInterruption(); interruption != nil {
			failed["interruption"] = map[string]any{
				"cause": interruption.GetCause().String(), "resubmit_disposition": interruption.GetResubmitDisposition().String(),
			}
		}
		payload["failed"] = failed
	}
	return payload
}

func extractScenarioStreamTextDelta(delta *runtimev1.ScenarioStreamDelta) string {
	if item := delta.GetTextOutputItem(); item != nil {
		return item.GetText().GetText()
	}
	return ""
}

func structAsMap(value *structpb.Struct) map[string]any {
	if value == nil {
		return map[string]any{}
	}
	return value.AsMap()
}
