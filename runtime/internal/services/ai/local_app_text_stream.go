package ai

import (
	"context"
	"log/slog"
	"math"
	"time"
	"unicode/utf8"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"github.com/nimiplatform/nimi/runtime/internal/textbehavior"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/proto"
)

const (
	maxLocalAppTextTurnDeltaBytes      = 64 * 1024
	maxLocalAppTextTurnTotalBytes      = 256 * 1024
	maxLocalAppTextTurnActionHintBytes = 512
)

// StreamLocalAppTextTurn preserves the third-party Local App streaming text
// contract while delegating route composition, scheduling, Driver mapping,
// metering, and execution to the Scenario stream owner. The stream carries
// ordered text increments, complete function calls, opaque continuity and
// terminal state. Raw reasoning, sources and provider payloads stay private.
// @nimi-authority: rule.nimi.runtime.ai-provider.local-app-text-behaviors
func (s *Service) StreamLocalAppTextTurn(req *runtimev1.StreamLocalAppTextTurnRequest, stream grpc.ServerStreamingServer[runtimev1.StreamLocalAppTextTurnEvent]) error {
	arrived := time.Now()
	decision, err := localAppScenarioDecision(stream.Context(), accountservice.LocalAppOperationTextTurnStream, localappop.AppOperationIDTextTurnStream)
	if err != nil {
		return err
	}
	if req == nil {
		return localAppTextInputInvalid()
	}
	spec, err := localAppTextGenerateSpec(req.GetSpec())
	if err != nil {
		return err
	}
	declared := make(map[string]*runtimev1.ToolSpec, len(spec.GetTools()))
	for _, tool := range spec.GetTools() {
		declared[tool.GetName()] = tool
	}
	ctx, err := appConfigSelectionContext(stream.Context(), req.GetSelection(), req.GetRoutePolicy())
	if err != nil {
		return err
	}
	ctx, cancel, err := localAppCallDeadline(ctx, arrived, req.GetTimeoutMs(), spec)
	if err != nil {
		return err
	}
	defer cancel()
	head := localAppScenarioHead(decision)
	head.TimeoutMs = req.GetTimeoutMs()
	head.Selection = req.GetSelection()
	head.RoutePolicy = req.GetRoutePolicy()
	bridge := &localAppTextTurnStreamBridge{ctx: ctx, logger: s.logger,
		ServerStreamingServer: stream, tools: declared,
		toolChoice: spec.GetToolChoice(), toolChoiceName: spec.GetToolChoiceName(),
		allowSummary: spec.GetReasoning().GetPresentation() == runtimev1.ReasoningPresentation_REASONING_PRESENTATION_SUMMARY,
	}
	err = s.StreamScenario(&runtimev1.StreamScenarioRequest{
		Head:          head,
		ScenarioType:  runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
		ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_STREAM,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{
			TextGenerate: spec,
		}},
	}, bridge)
	// Scenario classifies failed output delivery for the execution. The App
	// transport must still see its own cancellation, lost peer or revocation.
	if bridge.sendErr != nil {
		return bridge.sendErr
	}
	return err
}

// localAppTextTurnStreamBridge adapts the owner Scenario event stream to the
// Local App text-turn event stream. A ToolCall is emitted only as a complete
// item; the external host waits for terminal success before executing a batch.
type localAppTextTurnStreamBridge struct {
	logger   *slog.Logger
	captured *runtimev1.AppTextConfigCapture
	ctx      context.Context
	grpc.ServerStreamingServer[runtimev1.StreamLocalAppTextTurnEvent]
	sendErr        error
	totalBytes     int
	sequence       uint64
	nextItemIndex  uint32
	textOpen       bool
	summaryOpen    bool
	allowSummary   bool
	hasOutput      bool
	hasTool        bool
	terminal       bool
	tools          map[string]*runtimev1.ToolSpec
	seenCalls      map[string]struct{}
	toolChoice     runtimev1.ToolChoiceMode
	toolChoiceName string
}

func (b *localAppTextTurnStreamBridge) captureConfiguration(value *runtimev1.AppTextConfigCapture) {
	b.captured = value
}

func (b *localAppTextTurnStreamBridge) Context() context.Context {
	if b.ctx != nil {
		return b.ctx
	}
	return b.ServerStreamingServer.Context()
}
func (b *localAppTextTurnStreamBridge) Send(event *runtimev1.StreamScenarioEvent) error {
	if b.sendErr != nil {
		return b.sendErr
	}
	invalid := func(check string) error {
		// Record the projection boundary, never the offending text, tool
		// arguments, native signatures or a caller-supplied identifier.
		if b.logger != nil && check != "trace" && event != nil {
			attrs := []any{"trace_id", event.GetTraceId(), "check", check, "expected_index", b.nextItemIndex, "text_open", b.textOpen, "summary_open", b.summaryOpen, "output_bytes", b.totalBytes}
			if item := event.GetDelta().GetTextOutputItem(); item != nil {
				attrs = append(attrs, "item_index", item.GetItemIndex(), "item_completed", item.GetItemCompleted(), "item_bytes", proto.Size(item))
				if c := item.GetReasoningContinuity(); c != nil {
					attrs = append(attrs, "continuity_bytes", len(c.GetPayload()))
				}
			}
			b.logger.Warn("local app text projection rejected", attrs...)
		}
		return grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	if event == nil || b.terminal {
		return invalid("terminal")
	}
	if !localAppOptionalExactText(event.GetTraceId(), maxLocalAppTraceIDBytes) {
		return invalid("trace")
	}
	out := &runtimev1.StreamLocalAppTextTurnEvent{
		TraceId: event.GetTraceId(),
	}
	switch payload := event.GetPayload().(type) {
	case *runtimev1.StreamScenarioEvent_Started:
		// Route and model facts on the started event stay Runtime-private.
		return nil
	case *runtimev1.StreamScenarioEvent_Usage:
		return nil
	case *runtimev1.StreamScenarioEvent_Delta:
		item := payload.Delta.GetTextOutputItem()
		if item == nil || item.GetItemIndex() != b.nextItemIndex {
			return invalid("item_index")
		}
		if b.summaryOpen && item.GetDelta() == nil && item.GetItemCompleted() {
			b.summaryOpen = false
			b.nextItemIndex++
			out.Payload = &runtimev1.StreamLocalAppTextTurnEvent_ReasoningSummary{ReasoningSummary: &runtimev1.LocalAppTextTurnReasoningSummary{ItemIndex: item.GetItemIndex(), ItemCompleted: true}}
			break
		}
		if summary := item.GetReasoningSummary(); summary != nil {
			if !b.allowSummary || b.textOpen || !utf8.ValidString(summary.GetText()) || summary.GetText() == "" && !item.GetItemCompleted() {
				return invalid("summary")
			}
			b.totalBytes += len(summary.GetText())
			if b.totalBytes > maxLocalAppTextTurnTotalBytes {
				return invalid("total_bytes")
			}
			b.summaryOpen = !item.GetItemCompleted()
			if item.GetItemCompleted() {
				b.nextItemIndex++
			}
			return b.sendText(event.GetTraceId(), item, summary.GetText())
		}
		if b.summaryOpen {
			return invalid("summary_open")
		}
		if call := item.GetToolCall(); call != nil {
			if b.textOpen || !item.GetItemCompleted() {
				return invalid("tool_order")
			}
			if validateLocalAppTextToolCall(call, b.tools) != nil || !localAppTextOutputChoiceValid(b.toolChoice, b.toolChoiceName, call) {
				return localAppTextOutputToolInvalid()
			}
			if b.seenCalls == nil {
				b.seenCalls = make(map[string]struct{})
			}
			if _, duplicate := b.seenCalls[call.GetId()]; duplicate {
				return invalid("duplicate_tool")
			}
			b.totalBytes += proto.Size(call)
			if b.totalBytes > maxLocalAppTextTurnTotalBytes {
				return invalid("total_bytes")
			}
			b.seenCalls[call.GetId()] = struct{}{}
			b.hasOutput, b.hasTool = true, true
			b.nextItemIndex++
			out.Payload = &runtimev1.StreamLocalAppTextTurnEvent_ToolCall{
				ToolCall: &runtimev1.LocalAppTextTurnToolCall{
					ItemIndex: item.GetItemIndex(), ToolCall: proto.Clone(call).(*runtimev1.ToolCall),
				},
			}
			break
		}
		if carrier := item.GetReasoningContinuity(); carrier != nil {
			if b.textOpen || !item.GetItemCompleted() || !textbehavior.ValidContinuity(carrier) {
				return invalid("continuity")
			}
			b.totalBytes += proto.Size(carrier)
			if b.totalBytes > maxLocalAppTextTurnTotalBytes {
				return invalid("total_bytes")
			}
			b.nextItemIndex++
			out.Payload = &runtimev1.StreamLocalAppTextTurnEvent_ReasoningContinuity{
				ReasoningContinuity: &runtimev1.LocalAppTextTurnContinuity{
					ItemIndex: item.GetItemIndex(), Carrier: proto.Clone(carrier).(*runtimev1.ReasoningContinuityCarrier),
				},
			}
			break
		}
		text := item.GetText()
		if text == nil {
			if item.GetItemCompleted() && item.GetDelta() == nil && b.textOpen {
				b.textOpen = false
				b.nextItemIndex++
				return nil
			}
			return invalid("text_close")
		}
		deltaBytes := len(text.GetText())
		if deltaBytes == 0 || !utf8.ValidString(text.GetText()) {
			return invalid("text_delta_size")
		}
		b.totalBytes += deltaBytes
		if b.totalBytes > maxLocalAppTextTurnTotalBytes {
			return invalid("total_bytes")
		}
		b.hasOutput = true
		b.textOpen = !item.GetItemCompleted()
		if item.GetItemCompleted() {
			b.nextItemIndex++
		}
		return b.sendText(event.GetTraceId(), item, text.GetText())
	case *runtimev1.StreamScenarioEvent_Completed:
		if !b.hasOutput || b.textOpen || b.summaryOpen || !localAppTextFinishReason(payload.Completed.GetFinishReason()) ||
			(payload.Completed.GetFinishReason() == runtimev1.FinishReason_FINISH_REASON_TOOL_CALL && !b.hasTool) {
			return invalid("incomplete")
		}
		if localAppTextRequiresTool(b.toolChoice) && !b.hasTool {
			return localAppTextOutputToolInvalid()
		}
		out.Payload = &runtimev1.StreamLocalAppTextTurnEvent_Completed{
			Completed: &runtimev1.LocalAppTextTurnCompleted{Configuration: b.captured, FinishReason: payload.Completed.GetFinishReason(), Usage: localAppTextUsage(payload.Completed.GetUsage())},
		}
		b.terminal = true
	case *runtimev1.StreamScenarioEvent_Failed:
		if payload.Failed.GetReasonCode() == runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED ||
			!localAppOptionalExactText(payload.Failed.GetActionHint(), maxLocalAppTextTurnActionHintBytes) {
			return invalid("failure")
		}
		failed := &runtimev1.LocalAppTextTurnFailed{
			ReasonCode: payload.Failed.GetReasonCode(),
			ActionHint: payload.Failed.GetActionHint(),
		}
		if interruption := payload.Failed.GetInterruption(); interruption != nil {
			failed.Interruption, _ = proto.Clone(interruption).(*runtimev1.ExecutionInterruption)
		}
		if diag := payload.Failed.GetDiagnostic(); diag != nil {
			failed.Diagnostic, _ = proto.Clone(diag).(*runtimev1.ExecutionDiagnostic)
		}
		out.Payload = &runtimev1.StreamLocalAppTextTurnEvent_Failed{Failed: failed}
		b.terminal = true
	default:
		// Tool results and approval workflows are never Runtime output.
		return invalid("kind")
	}
	return b.sendEvent(out)
}

// Account for the whole input delta before sending any prefix. Only text and
// visible summaries can span frames. Calls and signed carriers stay atomic.
func (b *localAppTextTurnStreamBridge) sendText(traceID string, item *runtimev1.TextOutputItemDelta, text string) error {
	for {
		n := min(len(text), maxLocalAppTextTurnDeltaBytes)
		for n < len(text) && !utf8.RuneStart(text[n]) {
			n--
		}
		out := &runtimev1.StreamLocalAppTextTurnEvent{TraceId: traceID}
		if item.GetReasoningSummary() != nil {
			out.Payload = &runtimev1.StreamLocalAppTextTurnEvent_ReasoningSummary{
				ReasoningSummary: &runtimev1.LocalAppTextTurnReasoningSummary{
					Text: text[:n], ItemIndex: item.GetItemIndex(), ItemCompleted: item.GetItemCompleted() && n == len(text),
				},
			}
		} else {
			out.Payload = &runtimev1.StreamLocalAppTextTurnEvent_Delta{
				Delta: &runtimev1.LocalAppTextTurnDelta{Text: text[:n], ItemIndex: item.GetItemIndex()},
			}
		}
		if err := b.sendEvent(out); err != nil || n == len(text) {
			return err
		}
		text = text[n:]
	}
}

func (b *localAppTextTurnStreamBridge) sendEvent(out *runtimev1.StreamLocalAppTextTurnEvent) error {
	// Owner-only Started and Usage events are intentionally omitted, so the
	// Local App stream owns a dense sequence over only its projected events.
	b.sequence++
	out.Sequence = b.sequence
	b.sendErr = b.ServerStreamingServer.Send(out)
	return b.sendErr
}

// Aggregate counts are available only when the Driver returned usage. Runtime
// timing and unreported cache/reasoning breakdowns stay outside this projection.
func localAppTextUsage(usage *runtimev1.UsageStats) *runtimev1.UsageStats {
	if usage == nil {
		return nil
	}
	return &runtimev1.UsageStats{InputTokens: usage.GetInputTokens(), OutputTokens: usage.GetOutputTokens()}
}

func invalidLocalAppTextTurnScalar(value *float32, minValue float32, maxValue float32) bool {
	return value != nil && (math.IsNaN(float64(*value)) || math.IsInf(float64(*value), 0) || *value < minValue || *value > maxValue)
}
