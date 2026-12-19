package ai

import (
	"bytes"
	"context"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/textbehavior"
)

func TestLocalAppContinuitySurvivesToolTurnsWithinSharedLimits(t *testing.T) {
	for _, size := range []int{65536, 78269, 131072, 131073} {
		raw := bytes.Repeat([]byte{0xd8, 0x03, 0x77, 0x00}, (size+3)/4)[:size]
		carrier := &runtimev1.ReasoningContinuityCarrier{Kind: "native", Version: 1, Payload: raw}
		api := &runtimev1.TextOutputItem{Item: &runtimev1.TextOutputItem_ReasoningContinuity{ReasoningContinuity: carrier}}
		previous := &runtimev1.TextTurnItem{Item: &runtimev1.TextTurnItem_Output{Output: api}}
		spec := validLocalAppTextTurnSpec()
		spec.Messages = append(spec.Messages, &runtimev1.LocalAppTextCandidateMessage{Role: "assistant", TurnItems: []*runtimev1.TextTurnItem{previous}})
		decoded, replayErr := localAppTextGenerateSpec(spec)
		sink := &mockLocalAppTextTurnStream{ctx: context.Background()}
		bridge := &localAppTextTurnStreamBridge{ServerStreamingServer: sink}
		add := func(i uint32) error {
			return bridge.Send(&runtimev1.StreamScenarioEvent{Payload: &runtimev1.StreamScenarioEvent_Delta{Delta: orderedTextOutputDelta(textbehavior.OrderedDelta{ItemIndex: i, Kind: textbehavior.OrderedItemReasoningContinuity, ReasoningContinuity: carrier, ItemCompleted: true})}})
		}
		streamErr := add(0)
		if size > 131072 {
			if streamErr == nil || replayErr == nil || len(sink.events) != 0 {
				t.Fatal("oversize carrier crossed an App boundary")
			}
			continue
		}
		if streamErr != nil || replayErr != nil || len(sink.events) != 1 {
			t.Fatalf("%d: stream=%v replay=%v", size, streamErr, replayErr)
		}
		if !bytes.Equal(sink.events[0].GetReasoningContinuity().GetCarrier().GetPayload(), raw) || !bytes.Equal(decoded.GetInput()[1].GetTurnItems()[0].GetOutput().GetReasoningContinuity().GetPayload(), raw) {
			t.Fatalf("changed %d-byte carrier", size)
		}
		if size == 131072 {
			if err := add(1); err == nil || len(sink.events) != 1 {
				t.Fatal("aggregate output including envelope exceeded 256 KiB")
			}
			for len(spec.Messages) < 10 {
				spec.Messages = append(spec.Messages, spec.Messages[1])
			}
			if _, err := localAppTextGenerateSpec(spec); err == nil {
				t.Fatal("input crossed 1 MiB limit")
			}
		}
	}
}
