package runtimeagent

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/agentintent"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
)

func TestAgentRealtimeSuccessiveUtterancesFenceLateInterrupts(t *testing.T) {
	socket := &agentRealtimeFixtureSocket{events: make(chan []byte, 32), sent: make(chan []byte, 128)}
	socket.events <- []byte(`{"type":"session.updated","session":{
   "type":"realtime","model":"gpt-realtime-2.1-mini","truncation":"disabled","output_modalities":["audio"],
   "tools":[{"type":"function","name":"` + agentintent.FunctionName + `"}],
   "audio":{"input":{"format":{"type":"audio/pcm","rate":24000},"turn_detection":null},
            "output":{"format":{"type":"audio/pcm","rate":24000}}}
 }}`)
	call := newAgentRealtimeFixture(t, socket)
	opened, err := call.open(t)
	if err != nil {
		t.Fatal(err)
	}
	id, gen := opened.GetRealtimeSessionId(), opened.GetGeneration()
	ctx := call.ctx
	stop := call.client(t, accountservice.LocalAppOperationAgentRealtimeClose)
	defer func() {
		closed, err := stop.CloseLocalAppAgentRealtime(ctx, &runtimev1.CloseLocalAppAgentRealtimeRequest{AgentHandle: call.handle, RealtimeSessionId: id, Generation: gen})
		if err != nil || !closed.GetAck().GetOk() || socket.closed.Load() != 1 || call.dials.Load() != 1 {
			t.Errorf("close: %v, dials %d, closes %d", err, call.dials.Load(), socket.closed.Load())
		}
	}()
	input := call.client(t, accountservice.LocalAppOperationAgentRealtimeInputAppend)
	interrupt := call.client(t, accountservice.LocalAppOperationAgentRealtimeOutputInterrupt)
	reader := call.client(t, accountservice.LocalAppOperationAgentRealtimeEventsSubscribe)
	stream, err := reader.SubscribeLocalAppAgentRealtimeEvents(ctx, &runtimev1.SubscribeLocalAppAgentRealtimeEventsRequest{AgentHandle: call.handle, RealtimeSessionId: id, Generation: gen})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := stream.Header(); err != nil {
		t.Fatal(err)
	}
	next := func() *runtimev1.LocalAppAgentRealtimeEvent {
		t.Helper()
		e, err := stream.Recv()
		if err != nil {
			t.Fatal(err)
		}
		return e
	}
	wantWire := func(kind string) string {
		t.Helper()
		for {
			select {
			case raw := <-socket.sent:
				var event struct {
					Type       string
					ResponseID string `json:"response_id"`
				}
				if err := json.Unmarshal(raw, &event); err != nil {
					t.Fatal(err)
				}
				if event.Type == kind {
					return event.ResponseID
				}
				if event.Type != "conversation.item.create" && event.Type != "conversation.item.delete" && event.Type != "session.update" {
					t.Fatalf("wire event %q, want %q", event.Type, kind)
				}
			case <-ctx.Done():
				t.Fatalf("missing %s: %v", kind, ctx.Err())
			}
		}
	}
	var canceledTrack string
	speak := func(label, text string) {
		t.Helper()
		frame := &runtimev1.LocalAppAgentRealtimeAudioFrameInput{InputTrackId: "microphone-" + label, UtteranceId: label, Frame: make([]byte, opened.GetNegotiatedInputAudio().GetMaximumFrameBytes())}
		req := &runtimev1.AppendLocalAppAgentRealtimeInputRequest{AgentHandle: call.handle, RealtimeSessionId: id, Generation: gen, Input: &runtimev1.AppendLocalAppAgentRealtimeInputRequest_AudioFrame{AudioFrame: frame}}
		for i := uint64(1); i <= 6; i++ {
			frame.FrameSequence = i
			if _, err := input.AppendLocalAppAgentRealtimeInput(ctx, req); err != nil {
				t.Fatal(err)
			}
			wantWire("input_audio_buffer.append")
		}
		req.Input = &runtimev1.AppendLocalAppAgentRealtimeInputRequest_CaptureStopped{CaptureStopped: &runtimev1.LocalAppAgentRealtimeCaptureStopped{InputTrackId: frame.InputTrackId, UtteranceId: label}}
		if _, err := input.AppendLocalAppAgentRealtimeInput(ctx, req); err != nil {
			t.Fatal(err)
		}
		wantWire("input_audio_buffer.commit")
		socket.events <- []byte(fmt.Sprintf(`{"type":"input_audio_buffer.committed","item_id":%q}`, label))
		socket.events <- []byte(fmt.Sprintf(`{"type":"conversation.item.input_audio_transcription.completed","item_id":%q,"transcript":%q}`, label, text))
		e := next()
		if canceledTrack != "" && e.GetOutputTrack().GetOutputTrackId() == canceledTrack &&
			e.GetOutputTrack().GetLifecycle() == runtimev1.AiRealtimeOutputTrackLifecycle_AI_REALTIME_OUTPUT_TRACK_LIFECYCLE_INTERRUPTED {
			e = next()
		}
		if e.GetInputAccepted().GetUtteranceId() != label {
			t.Fatalf("acceptance: %v", e)
		}
		if e := next(); e.GetTranscript().GetText() != text || !e.GetTranscript().GetFinal() || e.GetTranscript().GetUtteranceId() != label {
			t.Fatalf("transcript: %v", e)
		}
		wantWire("response.create")
	}
	start := func(response string) *runtimev1.LocalAppAgentRealtimeOutputTrackStatus {
		t.Helper()
		socket.events <- []byte(fmt.Sprintf(`{"type":"response.created","response":{"id":%q}}`, response))
		e := next()
		tr := e.GetOutputTrack()
		if tr.GetOutputTrackId() == "" || tr.GetRequestId() == "" || tr.GetLifecycle() != runtimev1.AiRealtimeOutputTrackLifecycle_AI_REALTIME_OUTPUT_TRACK_LIFECYCLE_ACTIVE {
			t.Fatalf("track: %v", e)
		}
		return tr
	}
	finish := func(response, reply string, track *runtimev1.LocalAppAgentRealtimeOutputTrackStatus) {
		t.Helper()
		socket.events <- []byte(fmt.Sprintf(`{"type":"response.output_audio_transcript.delta","response_id":%q,"delta":%q}`, response, reply))
		pcm := base64.StdEncoding.EncodeToString(make([]byte, 2*960))
		socket.events <- []byte(fmt.Sprintf(`{"type":"response.output_audio.delta","response_id":%q,"delta":%q}`, response, pcm))
		socket.events <- []byte(fmt.Sprintf(`{"type":"response.output_audio_transcript.done","response_id":%q,"transcript":%q}`, response, reply))
		socket.events <- []byte(fmt.Sprintf(`{"type":"response.done","response":{"id":%q,"status":"completed","output":[{"type":"message"}],"usage":{"input_tokens":30,"output_tokens":12}}}`, response))
		var finalText bool
		var frames uint64
		for {
			e := next()
			switch {
			case e.GetTextOutput() != nil:
				output := e.GetTextOutput()
				if output.RequestId != track.RequestId || output.Text != reply {
					t.Fatal("stale text crossed turns")
				}
				finalText = output.Final
			case e.GetAudioFrame() != nil:
				frames++
				frame := e.GetAudioFrame()
				if frame.OutputTrackId != track.OutputTrackId || frame.FrameSequence != frames || len(frame.Frame) != 960 {
					t.Fatal("stale or malformed audio crossed tracks")
				}
			case e.GetTerminal() != nil:
				if e.GetTerminal().GetReasonCode() != runtimev1.ReasonCode_ACTION_EXECUTED || !finalText || frames != 2 {
					t.Fatalf("turn complete: %v final text=%t frames=%d", e, finalText, frames)
				}
				return
			}
		}
	}
	interruptTrack := func(track string, turn bool) error {
		_, err := interrupt.InterruptLocalAppAgentRealtimeOutput(ctx, &runtimev1.InterruptLocalAppAgentRealtimeOutputRequest{RealtimeSessionId: id, Generation: gen, AgentHandle: call.handle, OutputTrackId: track, InterruptAgentTurn: turn})
		return err
	}
	speak("one", "First question")
	first := start("answer-one")
	finish("answer-one", "First answer", first)
	if reason, _ := grpcerr.ExtractReasonCode(interruptTrack(first.OutputTrackId, true)); reason != runtimev1.ReasonCode_AGENT_TURN_NOT_ACTIVE {
		t.Fatalf("completed turn interrupt: %s", reason)
	}
	if reason, _ := grpcerr.ExtractReasonCode(interruptTrack(first.OutputTrackId, false)); reason != runtimev1.ReasonCode_AI_REALTIME_SESSION_NOT_FOUND {
		t.Fatalf("ended output interrupt: %s", reason)
	}
	speak("two", "Second question")
	second := start("answer-two")
	if first.OutputTrackId == second.OutputTrackId || first.RequestId == second.RequestId {
		t.Fatal("second turn reused previous playback identity")
	}
	if reason, _ := grpcerr.ExtractReasonCode(interruptTrack(first.OutputTrackId, true)); reason != runtimev1.ReasonCode_AGENT_TURN_NOT_ACTIVE {
		t.Fatalf("stale turn interrupt: %s", reason)
	}
	socket.events <- []byte(`{"type":"response.output_audio.delta","response_id":"answer-one","delta":"BQYHCA=="}`)
	socket.events <- []byte(`{"type":"response.output_audio_transcript.done","response_id":"answer-one","transcript":"late"}`)
	finish("answer-two", "Second answer", second)
	// The provider closes its tool track and waits for its continuation.
	// A delayed output-only interrupt from another request cannot close it.
	speak("three", "Third question")
	tool := start("tool")
	socket.events <- []byte(`{"type":"response.function_call_arguments.done","response_id":"tool","call_id":"call","name":"` + agentintent.FunctionName + `","arguments":"{\"action\":\"adopt\",\"kind\":\"project\",\"title\":\"Sketches\"}"}`)
	socket.events <- []byte(`{"type":"response.done","response":{"id":"tool","status":"completed","output":[{"type":"function_call"}]}}`)
	wantWire("response.create")
	if e := next(); e.GetOutputTrack().GetOutputTrackId() != tool.OutputTrackId {
		t.Fatalf("tool track did not finish: %v", e)
	}
	if reason, _ := grpcerr.ExtractReasonCode(interruptTrack(first.OutputTrackId, false)); reason != runtimev1.ReasonCode_AI_REALTIME_SESSION_NOT_FOUND {
		t.Fatalf("old output-only interrupt during the new turn's continuation: %s", reason)
	}
	final := start("continuation")
	if final.RequestId != tool.RequestId || final.OutputTrackId == tool.OutputTrackId {
		t.Fatal("continuation lost request affinity")
	}
	finish("continuation", "Third answer", final)

	speak("four", "Fourth question")
	fourth := start("answer-four")
	socket.events <- []byte(`{"type":"response.output_audio_transcript.delta","response_id":"answer-four","delta":"Fourth prefix"}`)
	if e := next(); e.GetTextOutput().GetText() != "Fourth prefix" {
		t.Fatalf("missing interrupted prefix: %v", e)
	}
	canceledTrack = fourth.OutputTrackId
	finished := make(chan error, 1)
	go func() { finished <- interruptTrack(fourth.OutputTrackId, true) }()
	if target := wantWire("response.cancel"); target != "answer-four" {
		t.Fatalf("cancel targeted %q", target)
	}
	socket.events <- []byte(`{"type":"response.done","response":{"id":"answer-four","status":"cancelled","usage":{"input_tokens":12,"output_tokens":2}}}`)
	if err := <-finished; err != nil {
		t.Fatal(err)
	}
	speak("five", "Fifth question")
	fifth := start("answer-five")
	if err := interruptTrack(fourth.OutputTrackId, true); err == nil {
		t.Fatal("a repeated interrupt affected the next turn")
	}
	finish("answer-five", "Fifth answer", fifth)
	snapshot, err := call.client(t, accountservice.LocalAppOperationConversationSnapshot).GetLocalAppConversationSnapshot(ctx, &runtimev1.GetLocalAppConversationSnapshotRequest{AgentHandle: call.handle, ConversationAnchorId: call.anchor})
	if err != nil {
		t.Fatal(err)
	}
	messages := snapshot.GetSnapshot().GetMessages()
	if len(messages) != 10 || len(snapshot.GetSnapshot().GetTurns()) != 5 {
		t.Fatalf("wrong history: %v", snapshot.GetSnapshot())
	}
	for index, want := range []string{"First question", "First answer", "Second question", "Second answer", "Third question", "Third answer", "Fourth question", "Fourth prefix", "Fifth question", "Fifth answer"} {
		if got := localAppConversationTestMessageText(messages[index]); got != want {
			t.Fatalf("message %d = %q", index, got)
		}
	}
	if !messages[7].GetPartial() || snapshot.GetSnapshot().GetTurns()[3].GetTerminalReason() != "user_cancel" {
		t.Fatal("interrupted output became a complete reply")
	}
}
