package ai

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/agentintent"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/authn"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/realtimecore"
	"github.com/nimiplatform/nimi/runtime/internal/remoteexecution"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/reflect/protoreflect"
)

func TestAiRealtimePublicWireIsNeutralAndClosed(t *testing.T) {
	open := (&runtimev1.OpenRealtimeSessionResponse{}).ProtoReflect().Descriptor()
	for _, forbidden := range []string{"route_decision", "model_resolved", "provider", "connector", "driver", "engine", "trace_id", "agent_id", "participant_id", "conversation_id", "turn_id"} {
		if open.Fields().ByName(protoreflect.Name(forbidden)) != nil {
			t.Fatalf("Open response exposes forbidden field %q", forbidden)
		}
	}
	event := (&runtimev1.AiRealtimeEvent{}).ProtoReflect().Descriptor()
	if event.Oneofs().Len() != 1 || event.Oneofs().Get(0).Fields().Len() != 14 {
		t.Fatalf("Realtime event union = oneofs:%d variants:%d", event.Oneofs().Len(), event.Oneofs().Get(0).Fields().Len())
	}
	for _, forbidden := range []string{"kind", "payload", "unknown", "agent_id", "conversation_id", "turn_id"} {
		if event.Fields().ByName(protoreflect.Name(forbidden)) != nil {
			t.Fatalf("Realtime event exposes generic/owner field %q", forbidden)
		}
	}
}

func TestAgentRealtimeHistoryDoesNotFillItsOwnEventQueue(t *testing.T) {
	for _, route := range []string{"openai", "dashscope"} {
		t.Run(route, func(t *testing.T) {
			driver, target := realtimeTestDashScopeDriver(t)
			if route == "openai" {
				driver, target = realtimeTestOpenAIDriver(t)
			}
			stream, err := realtimecore.NewStream[*runtimev1.AiRealtimeEvent](realtimecore.Config{
				RealtimeSessionID: "session", ChannelID: "channel", AdapterKind: "ai", Generation: 1,
				Capacity: aiRealtimeEventCapacity,
			})
			if err != nil {
				t.Fatal(err)
			}
			provider := newRealtimeTestProvider()
			record := &realtimeSessionRecord{
				sessionID: "session", channelID: "channel", generation: 1,
				appID: runtimeAgentRealtimePrivateAppID, subjectUserID: "account",
				ctx: context.Background(), stream: stream, provider: provider,
				driver: realtimeTestProtocol(t, driver, target, nimillm.RealtimeSessionRequest{}),
			}
			svc := &Service{realtimeSessions: newRealtimeSessionStore()}
			svc.realtimeSessions.create(record)
			// Final-transcript handling is the stream reader. While it composes
			// history, there is intentionally no concurrent reader to drain echoes.
			input := &runtimev1.AppendRealtimeInputRequest{
				RealtimeSessionId: "session", Generation: 1,
				Input: &runtimev1.AppendRealtimeInputRequest_OwnerContext{OwnerContext: &runtimev1.AiRealtimeOwnerContextInput{
					Kind: runtimev1.AiRealtimeOwnerContextKind_AI_REALTIME_OWNER_CONTEXT_KIND_CONTEXT,
					Text: "A canonical history entry.",
				}},
			}
			count := aiRealtimeEventCapacity + 16
			for index := 0; index < count; index++ {
				input.GetOwnerContext().RequestId = fmt.Sprintf("context-%d", index)
				result, err := svc.AppendRuntimeAgentRealtimeInput(context.Background(), "account", input)
				if err != nil || !result.GetAck().GetOk() {
					t.Fatalf("history entry %d: result=%v err=%v", index, result, err)
				}
			}
			if record.closed || stream.Snapshot().BufferedItems != 0 || len(provider.sent) != count {
				t.Fatalf("private history was dropped or echoed: closed=%v queued=%d sent=%d",
					record.closed, stream.Snapshot().BufferedItems, len(provider.sent))
			}
			// The neutral public operation still publishes its acceptance.
			input.GetOwnerContext().RequestId = "public-context"
			if _, err := svc.AppendRealtimeInput(runtimeAgentRealtimeOwnerContext(context.Background(), "account"), input); err != nil {
				t.Fatal(err)
			}
			events, release, err := stream.ClaimReader()
			if err != nil {
				t.Fatal(err)
			}
			defer release()
			select {
			case event := <-events:
				if event.GetInputAccepted().GetRequestId() != "public-context" {
					t.Fatalf("public acceptance changed: %+v", event)
				}
			default:
				t.Fatal("public acceptance missing")
			}
		})
	}
}

func TestValidateRealtimeOpenNegotiatesExactPCMFormats(t *testing.T) {
	input, output, turn, err := validateRealtimeOpen(&runtimev1.OpenRealtimeSessionRequest{
		InputAudio: &runtimev1.AiRealtimeAudioFormat{
			Codec:        runtimev1.AiRealtimeAudioCodec_AI_REALTIME_AUDIO_CODEC_PCM_S16LE,
			SampleRateHz: 16000, ChannelCount: 1, FrameDurationMs: 20, MaximumFrameBytes: 640,
		},
		AudioOutputEnabled: true,
	})
	if err != nil || input.GetSampleRateHz() != 16000 || output.GetSampleRateHz() != 24000 ||
		turn != runtimev1.AiRealtimeTurnDetectionMode_AI_REALTIME_TURN_DETECTION_MODE_SERVER_VAD {
		t.Fatalf("negotiation input=%+v output=%+v turn=%v err=%v", input, output, turn, err)
	}
	bad := protoCloneRealtimeOpen(input)
	bad.InputAudio.MaximumFrameBytes = 641
	if _, _, _, err := validateRealtimeOpen(bad); err == nil {
		t.Fatal("unsupported frame tuple was admitted")
	}
	input100, _, _, err := validateRealtimeOpen(&runtimev1.OpenRealtimeSessionRequest{
		InputAudio: &runtimev1.AiRealtimeAudioFormat{
			Codec:        runtimev1.AiRealtimeAudioCodec_AI_REALTIME_AUDIO_CODEC_PCM_S16LE,
			SampleRateHz: 16000, ChannelCount: 1, FrameDurationMs: 100, MaximumFrameBytes: 3200,
		},
	})
	if err != nil || input100.GetFrameDurationMs() != 100 || input100.GetMaximumFrameBytes() != 3200 {
		t.Fatalf("100ms input negotiation = %+v err=%v", input100, err)
	}
	_, disabledOutput, _, err := validateRealtimeOpen(&runtimev1.OpenRealtimeSessionRequest{
		InputAudio:         input,
		AudioOutputEnabled: false,
	})
	if err != nil || disabledOutput != nil {
		t.Fatalf("disabled output negotiation = %+v err=%v", disabledOutput, err)
	}
}

func TestRealtime24KHzInputTuplePreservesRateAndExactFrameBounds(t *testing.T) {
	for _, duration := range []uint32{20, 100} {
		req := &runtimev1.OpenRealtimeSessionRequest{InputAudio: &runtimev1.AiRealtimeAudioFormat{Codec: runtimev1.AiRealtimeAudioCodec_AI_REALTIME_AUDIO_CODEC_PCM_S16LE, SampleRateHz: 24000, ChannelCount: 1, FrameDurationMs: duration, MaximumFrameBytes: 24000 * 2 * duration / 1000}}
		input, _, _, err := validateRealtimeOpen(req)
		if err != nil || input.GetSampleRateHz() != 24000 || input.GetMaximumFrameBytes() != req.InputAudio.MaximumFrameBytes {
			t.Fatalf("24 kHz: %+v %v", input, err)
		}
		req.InputAudio.MaximumFrameBytes = 640
		if _, _, _, err := validateRealtimeOpen(req); err == nil {
			t.Fatal("16 kHz byte geometry accepted at 24 kHz")
		}
	}
}

func TestRealtimeInputAllowsOnlyCommittedSequentialTracksAndPreservesProviderIdentity(t *testing.T) {
	record := &realtimeSessionRecord{
		inputAudio:       &runtimev1.AiRealtimeAudioFormat{MaximumFrameBytes: 640},
		inputsByProvider: make(map[string]realtimeInputIdentity),
	}
	frame := func(track, utterance string, sequence uint64) *runtimev1.AppendRealtimeInputRequest {
		return &runtimev1.AppendRealtimeInputRequest{Input: &runtimev1.AppendRealtimeInputRequest_AudioFrame{AudioFrame: &runtimev1.AiRealtimeAudioFrameInput{
			InputTrackId: track, UtteranceId: utterance, FrameSequence: sequence, Frame: make([]byte, 640),
		}}}
	}
	if err := validateAndCaptureRealtimeInput(record, frame("track-a", "utterance-a", 1)); err != nil {
		t.Fatal(err)
	}
	if err := validateAndCaptureRealtimeInput(record, frame("track-b", "utterance-b", 1)); err == nil {
		t.Fatal("second input track was admitted before the first commit")
	}
	if err := beginRealtimeInputCommit(record); err != nil {
		t.Fatal(err)
	}
	if err := validateAndCaptureRealtimeInput(record, frame("track-b", "utterance-b", 1)); err != nil {
		t.Fatal(err)
	}
	if !bindRealtimeInputIdentity(record, "provider-item-a") {
		t.Fatal("provider input item was not bound to the committed Runtime identity")
	}
	first, ok := resolveRealtimeTranscriptIdentity(record, "provider-item-a", true)
	if !ok || first.inputTrackID != "track-a" || first.utteranceID != "utterance-a" {
		t.Fatalf("provider item mapped to %+v", first)
	}
}

func TestRealtimePartialTranscriptBindsBeforeManualCommitAndConfirmsSameProviderItem(t *testing.T) {
	record := &realtimeSessionRecord{
		inputTrackID: "track-live", utteranceID: "utterance-live", inputFrameSeq: 7,
		inputAudio:       &runtimev1.AiRealtimeAudioFormat{MaximumFrameBytes: 640},
		inputsByProvider: make(map[string]realtimeInputIdentity),
		terminalInputs:   make(map[string]struct{}),
	}
	partial, ok := resolveRealtimeTranscriptIdentity(record, "provider-live", false)
	if !ok || partial.inputTrackID != "track-live" || partial.utteranceID != "utterance-live" {
		t.Fatalf("partial transcript identity=%+v found=%v", partial, ok)
	}
	if record.inputCommitted || len(record.pendingInputs) != 0 {
		t.Fatalf("partial transcript committed input early: committed=%v pending=%+v", record.inputCommitted, record.pendingInputs)
	}
	if _, duplicate := resolveRealtimeTranscriptIdentity(record, "provider-other", false); duplicate {
		t.Fatal("a second provider item claimed the active Runtime input")
	}
	if _, earlyFinal := resolveRealtimeTranscriptIdentity(record, "provider-live", true); earlyFinal {
		t.Fatal("final transcript was accepted before matching input commit confirmation")
	}
	if err := beginRealtimeInputCommit(record); err != nil {
		t.Fatalf("manual commit after partial transcript: %v", err)
	}
	if len(record.pendingInputs) != 1 || record.pendingInputs[0].providerItemID != "provider-live" {
		t.Fatalf("manual commit lost provisional provider identity: %+v", record.pendingInputs)
	}
	if !bindRealtimeInputIdentity(record, "provider-live") {
		t.Fatal("provider committed event did not confirm the provisional identity")
	}
	final, ok := resolveRealtimeTranscriptIdentity(record, "provider-live", true)
	if !ok || !sameRealtimeInputIdentity(final, partial) || len(record.pendingInputs) != 0 {
		t.Fatalf("final transcript identity=%+v found=%v pending=%+v", final, ok, record.pendingInputs)
	}
	if !isTerminalRealtimeInput(record, "provider-live") {
		t.Fatal("final transcript did not fence its provider item identity")
	}
	next := &runtimev1.AppendRealtimeInputRequest{Input: &runtimev1.AppendRealtimeInputRequest_AudioFrame{AudioFrame: &runtimev1.AiRealtimeAudioFrameInput{
		InputTrackId: "track-next", UtteranceId: "utterance-next", FrameSequence: 1, Frame: make([]byte, 640),
	}}}
	if err := validateAndCaptureRealtimeInput(record, next); err != nil {
		t.Fatalf("next input after final transcript: %v", err)
	}
	if _, late := resolveRealtimeTranscriptIdentity(record, "provider-live", false); late {
		t.Fatal("late partial transcript rebound a terminal provider item to the next input")
	}
	if record.inputTrackID != "track-next" || record.utteranceID != "utterance-next" {
		t.Fatalf("late provider item mutated next input identity: track=%q utterance=%q", record.inputTrackID, record.utteranceID)
	}
}

func TestRealtimeInputIdentityCapacityRejectsNextTrackBeforeMutation(t *testing.T) {
	terminal := make(map[string]struct{}, aiRealtimeMaxInputIdentities)
	for index := 0; index < aiRealtimeMaxInputIdentities-1; index++ {
		terminal[fmt.Sprintf("provider-terminal-%02d", index)] = struct{}{}
	}
	current := realtimeInputIdentity{inputTrackID: "track-64", utteranceID: "utterance-64", providerItemID: "provider-64"}
	record := &realtimeSessionRecord{
		inputAudio:         &runtimev1.AiRealtimeAudioFormat{MaximumFrameBytes: 640},
		inputTrackID:       current.inputTrackID,
		utteranceID:        current.utteranceID,
		inputFrameSeq:      1,
		inputIdentityCount: aiRealtimeMaxInputIdentities,
		inputCommitted:     true,
		pendingInputs:      []realtimeInputIdentity{current},
		inputsByProvider:   map[string]realtimeInputIdentity{current.providerItemID: current},
		terminalInputs:     terminal,
	}
	if _, ok := resolveRealtimeTranscriptIdentity(record, current.providerItemID, true); !ok {
		t.Fatal("the final admitted input identity was rejected at the tombstone bound")
	}
	if len(record.terminalInputs) != aiRealtimeMaxInputIdentities {
		t.Fatalf("terminal input count=%d", len(record.terminalInputs))
	}
	next := &runtimev1.AppendRealtimeInputRequest{Input: &runtimev1.AppendRealtimeInputRequest_AudioFrame{AudioFrame: &runtimev1.AiRealtimeAudioFrameInput{
		InputTrackId: "track-65", UtteranceId: "utterance-65", FrameSequence: 1, Frame: make([]byte, 640),
	}}}
	err := validateAndCaptureRealtimeInput(record, next)
	if status.Code(err) != codes.ResourceExhausted {
		t.Fatalf("next input capacity code=%s err=%v", status.Code(err), err)
	}
	if record.inputTrackID != current.inputTrackID || record.utteranceID != current.utteranceID {
		t.Fatalf("capacity rejection mutated active identity: track=%q utterance=%q", record.inputTrackID, record.utteranceID)
	}
}

func TestRealtimeLateTerminalInputEventsAreIgnoredWithoutSessionFailure(t *testing.T) {
	record := &realtimeSessionRecord{
		inputTrackID: "track-next", utteranceID: "utterance-next", inputFrameSeq: 1,
		inputsByProvider: map[string]realtimeInputIdentity{},
		terminalInputs:   map[string]struct{}{"provider-terminal": {}},
	}
	service := &Service{}
	for _, event := range []nimillm.RealtimeCodecEvent{
		{Kind: nimillm.RealtimeEventSpeechStarted, ProviderItemID: "provider-terminal"},
		{Kind: nimillm.RealtimeEventTranscriptDelta, ProviderItemID: "provider-terminal", TextDelta: "late"},
		{Kind: nimillm.RealtimeEventTranscriptFinal, ProviderItemID: "provider-terminal", TextDelta: "late"},
	} {
		if terminal := service.projectRealtimeProviderEvent(record, event); terminal {
			t.Fatalf("late terminal input event ended the session: %+v", event)
		}
		if record.closed || record.nextSequence != 0 || len(record.inputsByProvider) != 0 {
			t.Fatalf("late event mutated session state: closed=%v sequence=%d active=%+v", record.closed, record.nextSequence, record.inputsByProvider)
		}
	}
}

func TestRealtimePendingInputIdentityIsBoundedAndProviderBound(t *testing.T) {
	record := &realtimeSessionRecord{
		inputAudio:       &runtimev1.AiRealtimeAudioFormat{MaximumFrameBytes: 640},
		inputsByProvider: make(map[string]realtimeInputIdentity),
		pendingInputs:    make([]realtimeInputIdentity, aiRealtimeMaxPendingInputs),
		inputTrackID:     "track-current", utteranceID: "utterance-current", inputFrameSeq: 1, inputCommitted: true,
	}
	for index := range record.pendingInputs {
		record.pendingInputs[index] = realtimeInputIdentity{inputTrackID: "track-pending", utteranceID: "utterance-pending"}
	}
	next := &runtimev1.AppendRealtimeInputRequest{Input: &runtimev1.AppendRealtimeInputRequest_AudioFrame{AudioFrame: &runtimev1.AiRealtimeAudioFrameInput{
		InputTrackId: "track-next", UtteranceId: "utterance-next", FrameSequence: 1, Frame: make([]byte, 640),
	}}}
	if err := validateAndCaptureRealtimeInput(record, next); err == nil {
		t.Fatal("unbounded pending input identity was admitted")
	}
	if _, ok := resolveRealtimeTranscriptIdentity(record, "provider-unknown", true); ok {
		t.Fatal("transcript guessed an unbound provider item from FIFO state")
	}
}

func TestRealtimeServerVADCommitBindsTheActiveInputIdentity(t *testing.T) {
	record := &realtimeSessionRecord{
		inputTrackID: "track-vad", utteranceID: "utterance-vad", inputFrameSeq: 9,
		inputsByProvider: make(map[string]realtimeInputIdentity),
	}
	if !bindRealtimeInputIdentity(record, "provider-vad-item") {
		t.Fatal("server-VAD provider commit did not bind the active Runtime input")
	}
	identity, ok := resolveRealtimeTranscriptIdentity(record, "provider-vad-item", true)
	if !ok || identity.inputTrackID != "track-vad" || identity.utteranceID != "utterance-vad" {
		t.Fatalf("server-VAD transcript identity=%+v found=%v", identity, ok)
	}
}

func TestRealtimeServerVADFinalizesTheExactStoppedSpeechWithoutSeparateCommitEvent(t *testing.T) {
	identity := realtimeInputIdentity{
		inputTrackID: "track-vad", utteranceID: "utterance-vad", providerItemID: "provider-vad",
	}
	record := &realtimeSessionRecord{
		turnDetection: runtimev1.AiRealtimeTurnDetectionMode_AI_REALTIME_TURN_DETECTION_MODE_SERVER_VAD,
		inputTrackID:  identity.inputTrackID, utteranceID: identity.utteranceID, inputFrameSeq: 40,
		inputsByProvider: map[string]realtimeInputIdentity{identity.providerItemID: identity},
	}
	if _, ok := resolveRealtimeTranscriptIdentity(record, identity.providerItemID, true); ok {
		t.Fatal("VAD transcript finalized before speech stopped")
	}
	if _, ok := resolveRealtimeSpeechIdentity(record, identity.providerItemID, true); !ok {
		t.Fatal("the exact active speech item was not marked stopped")
	}
	if _, ok := resolveRealtimeTranscriptIdentity(record, "other-provider-item", true); ok {
		t.Fatal("unknown final transcript claimed the stopped speech")
	}
	final, ok := resolveRealtimeTranscriptIdentity(record, identity.providerItemID, true)
	if !ok || !sameRealtimeInputIdentity(final, identity) || !record.inputCommitted {
		t.Fatalf("stopped VAD speech was not finalized: identity=%+v ok=%v committed=%v", final, ok, record.inputCommitted)
	}
	if !isTerminalRealtimeInput(record, identity.providerItemID) {
		t.Fatal("finalized VAD item is not fenced against late events")
	}
}

func protoCloneRealtimeOpen(input *runtimev1.AiRealtimeAudioFormat) *runtimev1.OpenRealtimeSessionRequest {
	return &runtimev1.OpenRealtimeSessionRequest{InputAudio: cloneRealtimeAudioFormat(input)}
}

func TestValidateAndCaptureRealtimeInputFencesSequenceAndBounds(t *testing.T) {
	record := &realtimeSessionRecord{inputAudio: &runtimev1.AiRealtimeAudioFormat{MaximumFrameBytes: 640}}
	frame := func(sequence uint64, size int) *runtimev1.AppendRealtimeInputRequest {
		return &runtimev1.AppendRealtimeInputRequest{Input: &runtimev1.AppendRealtimeInputRequest_AudioFrame{AudioFrame: &runtimev1.AiRealtimeAudioFrameInput{
			InputTrackId: "input-1", UtteranceId: "utterance-1", FrameSequence: sequence, Frame: make([]byte, size),
		}}}
	}
	if err := validateAndCaptureRealtimeInput(record, frame(1, 640)); err != nil {
		t.Fatal(err)
	}
	if err := validateAndCaptureRealtimeInput(record, frame(3, 640)); err == nil {
		t.Fatal("sequence gap was admitted")
	}
	if err := validateAndCaptureRealtimeInput(record, frame(2, 642)); err == nil {
		t.Fatal("oversized frame was admitted")
	}
}

func TestRealtimeSessionAuthorizationUsesExactAccountAppAndGeneration(t *testing.T) {
	stream, err := realtimecore.NewStream[*runtimev1.AiRealtimeEvent](realtimecore.Config{
		RealtimeSessionID: "session", ChannelID: "channel", AdapterKind: "ai", Generation: 4, Capacity: 4,
	})
	if err != nil {
		t.Fatal(err)
	}
	svc := &Service{realtimeSessions: newRealtimeSessionStore()}
	svc.realtimeSessions.create(&realtimeSessionRecord{
		sessionID: "session", channelID: "channel", generation: 4, appID: "app.a", subjectUserID: "account-a", stream: stream,
	})
	ctx := metadata.NewIncomingContext(authn.WithIdentity(context.Background(), &authn.Identity{SubjectUserID: "account-a"}), metadata.Pairs(metadataAppIDKey, "app.a"))
	if _, err := svc.authorizedRealtimeRecord(ctx, "session", 4); err != nil {
		t.Fatalf("authorizedRealtimeRecord: %v", err)
	}
	wrongApp := metadata.NewIncomingContext(authn.WithIdentity(context.Background(), &authn.Identity{SubjectUserID: "account-a"}), metadata.Pairs(metadataAppIDKey, "app.b"))
	if _, err := svc.authorizedRealtimeRecord(wrongApp, "session", 4); err == nil {
		t.Fatal("wrong App was authorized")
	}
	if _, err := svc.authorizedRealtimeRecord(ctx, "session", 3); err == nil {
		t.Fatal("stale generation was authorized")
	}
}

func TestProviderProjectionRejectsLateAudioAfterTrackInterrupt(t *testing.T) {
	driver, target := realtimeTestDashScopeDriver(t)
	_ = target
	provider := newRealtimeTestProvider()
	stream, err := realtimecore.NewStream[*runtimev1.AiRealtimeEvent](realtimecore.Config{
		RealtimeSessionID: "session", ChannelID: "channel", AdapterKind: "ai", Generation: 1, Capacity: 8,
	})
	if err != nil {
		t.Fatal(err)
	}
	record := &realtimeSessionRecord{
		sessionID: "session", channelID: "channel", generation: 1, appID: "app", subjectUserID: "account",
		outputAudio: &runtimev1.AiRealtimeAudioFormat{MaximumFrameBytes: 4}, stream: stream, driver: realtimeTestProtocol(t, driver, target, nimillm.RealtimeSessionRequest{}), provider: provider,
		tracksByProvider: make(map[string]*realtimeOutputTrack), tracksByRuntime: make(map[string]*realtimeOutputTrack),
	}
	svc := &Service{realtimeSessions: newRealtimeSessionStore()}
	svc.realtimeSessions.create(record)
	track := ensureRealtimeOutputTrack(record, "provider-response")
	track.terminal, track.interrupted = true, true
	if stopped := svc.projectRealtimeProviderEvent(record, nimillm.RealtimeCodecEvent{
		Kind: nimillm.RealtimeEventAudioDelta, ResponseKey: "provider-response", AudioBytes: []byte{1, 2, 3, 4},
	}); stopped {
		t.Fatal("late audio closed the session instead of being fenced")
	}
	if snapshot := stream.Snapshot(); snapshot.BufferedItems != 0 {
		t.Fatalf("late audio entered public stream: %+v", snapshot)
	}
}

func TestInterruptedProviderResponseDoesNotPublishSuccessTerminal(t *testing.T) {
	stream, err := realtimecore.NewStream[*runtimev1.AiRealtimeEvent](realtimecore.Config{
		RealtimeSessionID: "session", ChannelID: "channel", AdapterKind: "ai", Generation: 1, Capacity: 8,
	})
	if err != nil {
		t.Fatal(err)
	}
	record := &realtimeSessionRecord{
		sessionID: "session", channelID: "channel", generation: 1, stream: stream,
		tracksByProvider: make(map[string]*realtimeOutputTrack), tracksByRuntime: make(map[string]*realtimeOutputTrack),
	}
	track := ensureRealtimeOutputTrack(record, "provider-response")
	track.terminal, track.interrupted = true, true
	svc := &Service{}
	if stopped := svc.projectRealtimeProviderEvent(record, nimillm.RealtimeCodecEvent{
		Kind: nimillm.RealtimeEventTurnCompleted, ResponseKey: "provider-response",
	}); stopped {
		t.Fatal("interrupted response closed the session")
	}
	if snapshot := stream.Snapshot(); snapshot.BufferedItems != 0 {
		t.Fatalf("interrupted response published success: %+v", snapshot)
	}
}

func TestRealtimeInterruptWaitsForNativeTerminalAndReportsCompletionRace(t *testing.T) {
	for _, nativeStatus := range []string{"cancelled", "completed"} {
		t.Run(nativeStatus, func(t *testing.T) {
			driver, target := realtimeTestDashScopeDriver(t)
			provider := &blockingRealtimeTestProvider{realtimeTestProvider: newRealtimeTestProvider(), sendStarted: make(chan struct{}), releaseSend: make(chan struct{})}
			stream, err := realtimecore.NewStream[*runtimev1.AiRealtimeEvent](realtimecore.Config{RealtimeSessionID: "session", ChannelID: "channel", AdapterKind: "ai", Generation: 1, Capacity: 8})
			if err != nil {
				t.Fatal(err)
			}
			record := &realtimeSessionRecord{sessionID: "session", channelID: "channel", generation: 1, appID: "app", subjectUserID: "account", stream: stream, outputAudio: &runtimev1.AiRealtimeAudioFormat{MaximumFrameBytes: 4}, driver: realtimeTestProtocol(t, driver, target, nimillm.RealtimeSessionRequest{}), provider: provider, ctx: context.Background(), pendingRequestID: "request", tracksByProvider: make(map[string]*realtimeOutputTrack), tracksByRuntime: make(map[string]*realtimeOutputTrack)}
			if _, err := record.driver.DecodeFrame([]byte(`{"type":"response.created","response":{"id":"provider-response"}}`)); err != nil {
				t.Fatal(err)
			}
			track := ensureRealtimeOutputTrack(record, "provider-response")
			svc := &Service{realtimeSessions: newRealtimeSessionStore()}
			svc.realtimeSessions.create(record)
			ctx := metadata.NewIncomingContext(authn.WithIdentity(context.Background(), &authn.Identity{SubjectUserID: "account"}), metadata.Pairs(metadataAppIDKey, "app"))
			done := make(chan error, 1)
			go func() {
				_, err := svc.InterruptRealtimeOutput(ctx, &runtimev1.InterruptRealtimeOutputRequest{RealtimeSessionId: "session", Generation: 1, OutputTrackId: track.outputTrackID})
				done <- err
			}()
			select {
			case <-provider.sendStarted:
			case <-time.After(time.Second):
				t.Fatal("interrupt did not reach provider")
			}
			close(provider.releaseSend)
			select {
			case err := <-done:
				t.Fatalf("dispatch confirmed an unobserved native stop: %v", err)
			case <-time.After(20 * time.Millisecond):
			}
			raw := fmt.Sprintf(`{"type":"response.done","response":{"id":"provider-response","status":"%s"}}`, nativeStatus)
			if events, err := record.driver.DecodeFrame([]byte(raw)); err != nil || len(events) != 0 {
				t.Fatalf("native terminal bypassed waiting owner: %+v %v", events, err)
			}
			select {
			case err := <-done:
				if nativeStatus == "cancelled" && err != nil {
					t.Fatal(err)
				}
				if nativeStatus == "completed" && status.Code(err) != codes.NotFound {
					t.Fatalf("completion race fabricated cancel: %v", err)
				}
			case <-time.After(time.Second):
				t.Fatal("native terminal did not release waiter")
			}
			reader, release, err := stream.ClaimReader()
			if err != nil {
				t.Fatal(err)
			}
			defer release()
			want := runtimev1.AiRealtimeOutputTrackLifecycle_AI_REALTIME_OUTPUT_TRACK_LIFECYCLE_INTERRUPTED
			if nativeStatus == "completed" {
				want = runtimev1.AiRealtimeOutputTrackLifecycle_AI_REALTIME_OUTPUT_TRACK_LIFECYCLE_COMPLETED
			}
			select {
			case event := <-reader:
				if event.GetOutputTrack().GetLifecycle() != want || event.GetRequestTerminal() != nil {
					t.Fatalf("wrong terminal: %+v", event)
				}
			case <-time.After(time.Second):
				t.Fatal("track terminal missing")
			}
			if nativeStatus == "completed" {
				select {
				case event := <-reader:
					if event.GetRequestTerminal() == nil || event.GetRequestTerminal().GetRequestId() != "request" {
						t.Fatalf("completion terminal=%+v", event)
					}
				case <-time.After(time.Second):
					t.Fatal("request completion missing")
				}
			}
			svc.projectRealtimeProviderEvent(record, nimillm.RealtimeCodecEvent{Kind: nimillm.RealtimeEventAudioDelta, ResponseKey: "provider-response", AudioBytes: []byte{1, 2, 3, 4}})
			if snapshot := stream.Snapshot(); snapshot.BufferedItems != 0 {
				t.Fatalf("duplicate or late data escaped: %+v", snapshot)
			}
		})
	}
}

func TestCancelledProviderResponsePublishesInterruptedTrackWithoutSuccessTerminal(t *testing.T) {
	stream, err := realtimecore.NewStream[*runtimev1.AiRealtimeEvent](realtimecore.Config{
		RealtimeSessionID: "session", ChannelID: "channel", AdapterKind: "ai", Generation: 1, Capacity: 8,
	})
	if err != nil {
		t.Fatal(err)
	}
	record := &realtimeSessionRecord{
		sessionID: "session", channelID: "channel", generation: 1, stream: stream,
		tracksByProvider: make(map[string]*realtimeOutputTrack), tracksByRuntime: make(map[string]*realtimeOutputTrack),
	}
	track := ensureRealtimeOutputTrack(record, "provider-response")
	svc := &Service{}
	svc.completeRealtimeResponse(record, track, nimillm.RealtimeResponseStatusCancelled, nil)
	reader, release, err := stream.ClaimReader()
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	for index := 0; index < 2; index++ {
		select {
		case event := <-reader:
			if event.GetRequestTerminal() != nil || (event.GetOutputTrack() != nil && event.GetOutputTrack().GetLifecycle() != runtimev1.AiRealtimeOutputTrackLifecycle_AI_REALTIME_OUTPUT_TRACK_LIFECYCLE_INTERRUPTED) {
				t.Fatalf("cancelled response published invalid terminal: %+v", event)
			}
		case <-time.After(time.Second):
			t.Fatal("cancelled response did not publish its bounded terminal state")
		}
	}
}

func TestRealtimeStaleGenerationTerminalIsProjectedAsClosed(t *testing.T) {
	stream, err := realtimecore.NewStream[*runtimev1.AiRealtimeEvent](realtimecore.Config{
		RealtimeSessionID: "session", ChannelID: "channel", AdapterKind: "ai", Generation: 1, Capacity: 4,
	})
	if err != nil {
		t.Fatal(err)
	}
	reader, release, err := stream.ClaimReader()
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	record := &realtimeSessionRecord{sessionID: "session", channelID: "channel", generation: 1, stream: stream}
	svc := &Service{realtimeSessions: newRealtimeSessionStore()}
	svc.realtimeSessions.create(record)
	svc.terminalizeRealtimeSession(record, runtimev1.ReasonCode_AI_REALTIME_SESSION_CLOSED, realtimecore.TerminalStaleGeneration)
	select {
	case event := <-reader:
		if event.GetControl().GetLifecycle() != runtimev1.RealtimeLifecycle_REALTIME_LIFECYCLE_CLOSED ||
			event.GetControl().GetTerminalReason() != runtimev1.RealtimeTerminalReason_REALTIME_TERMINAL_REASON_STALE_GENERATION {
			t.Fatalf("stale-generation terminal control=%+v", event.GetControl())
		}
	case <-time.After(time.Second):
		t.Fatal("stale-generation terminal was not projected")
	}
}

func TestDashScopeResponseDonePreservesProviderTerminalStatus(t *testing.T) {
	driver, target := realtimeTestDashScopeDriver(t)
	events, err := realtimeTestProtocol(t, driver, target, nimillm.RealtimeSessionRequest{}).DecodeFrame([]byte(`{"type":"response.done","response":{"id":"response-1","status":"cancelled","usage":{"input_tokens":1,"output_tokens":2}}}`))
	if err != nil || len(events) != 1 || events[0].ResponseStatus != nimillm.RealtimeResponseStatusCancelled {
		t.Fatalf("cancelled response normalization events=%+v err=%v", events, err)
	}
	if _, err := realtimeTestProtocol(t, driver, target, nimillm.RealtimeSessionRequest{}).DecodeFrame([]byte(`{"type":"response.done","response":{"id":"response-1","status":""}}`)); err == nil {
		t.Fatal("response.done without a typed provider terminal status was admitted")
	}
}

func realtimeTestDashScopeDriver(t *testing.T) (nimillm.RealtimeDialect, nimillm.DialectTarget) {
	t.Helper()
	dialect, err := connector.CloudDialectRegistry().ResolveRealtime(nimillm.DialectOpenAIRealtimeWS)
	if err != nil {
		t.Fatal(err)
	}
	return dialect, nimillm.DialectTarget{Provider: "dashscope", ModelID: "qwen3.5-omni-flash-realtime"}
}

type realtimeTestProvider struct {
	mu     sync.Mutex
	sent   [][]byte
	events chan []byte
	errors chan error
}

type blockingRealtimeTestProvider struct {
	*realtimeTestProvider
	sendStarted chan struct{}
	releaseSend chan struct{}
}

func (p *blockingRealtimeTestProvider) Send(ctx context.Context, payload []byte) error {
	select {
	case <-p.sendStarted:
	default:
		close(p.sendStarted)
	}
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-p.releaseSend:
		return p.realtimeTestProvider.Send(ctx, payload)
	}
}

func newRealtimeTestProvider() *realtimeTestProvider {
	return &realtimeTestProvider{events: make(chan []byte), errors: make(chan error)}
}

func (p *realtimeTestProvider) Send(_ context.Context, payload []byte) error {
	p.mu.Lock()
	p.sent = append(p.sent, append([]byte(nil), payload...))
	p.mu.Unlock()
	return nil
}
func (p *realtimeTestProvider) Events() <-chan []byte { return p.events }
func (p *realtimeTestProvider) Errors() <-chan error  { return p.errors }
func (p *realtimeTestProvider) Close() error          { return nil }

func TestRealtimePublicTypeNamesContainNoProviderProvenance(t *testing.T) {
	types := []reflect.Type{
		reflect.TypeOf(runtimev1.OpenRealtimeSessionResponse{}), reflect.TypeOf(runtimev1.AiRealtimeEvent{}),
	}
	for _, typ := range types {
		if strings.Contains(strings.ToLower(typ.Name()), "provider") || strings.Contains(strings.ToLower(typ.Name()), "model") {
			t.Fatalf("public type contains provider provenance: %s", typ.Name())
		}
	}
}

func TestRealtimeInputFormatFailureExplainsOnlyTheRequiredPublicTuple(t *testing.T) {
	err := realtimeDriverError(&nimillm.RealtimeInputFormatError{ExpectedSampleRateHz: 24000})
	if status.Code(err) != codes.InvalidArgument || !strings.Contains(status.Convert(err).Message(), "24000 Hz mono PCM S16LE") || strings.Contains(status.Convert(err).Message(), "openai") {
		t.Fatalf("unsafe or unhelpful format failure: %v", err)
	}
}

func TestRealtimeTranscriptDeltasBecomeBoundedSnapshotsForTheirOwnInput(t *testing.T) {
	record := &realtimeSessionRecord{inputsByProvider: map[string]realtimeInputIdentity{"item-a": {inputTrackID: "track-a", utteranceID: "utterance-a"}, "item-b": {inputTrackID: "track-b", utteranceID: "utterance-b"}}}
	text, ok := realtimeTranscriptText(record, nimillm.RealtimeCodecEvent{ProviderItemID: "item-a", TextDelta: "你好，", TranscriptTextDelta: true}, false)
	if !ok || text != "你好，" {
		t.Fatalf("first partial: %q %v", text, ok)
	}
	text, ok = realtimeTranscriptText(record, nimillm.RealtimeCodecEvent{ProviderItemID: "item-a", TextDelta: "Nimi", TranscriptTextDelta: true}, false)
	if !ok || text != "你好，Nimi" {
		t.Fatalf("second partial: %q %v", text, ok)
	}
	text, ok = realtimeTranscriptText(record, nimillm.RealtimeCodecEvent{ProviderItemID: "item-b", TextDelta: "separate", TranscriptTextDelta: true}, false)
	if !ok || text != "separate" {
		t.Fatal("partial crossed input identities")
	}
	text, ok = realtimeTranscriptText(record, nimillm.RealtimeCodecEvent{ProviderItemID: "item-a", TextDelta: "你好，Nimi。"}, true)
	if !ok || text != "你好，Nimi。" {
		t.Fatal("final transcript was duplicated")
	}
	if _, ok := realtimeTranscriptText(record, nimillm.RealtimeCodecEvent{ProviderItemID: "item-a", TextDelta: strings.Repeat("x", aiRealtimeMaxTextBytes), TranscriptTextDelta: true}, false); ok {
		t.Fatal("unbounded transcript admitted")
	}
}

// This is a private owner regression, not a provider or App acceptance substitute.
type realtimeReadyProbe struct {
	events chan []byte
	errors chan error
	closes atomic.Int32
}

func (p *realtimeReadyProbe) Events() <-chan []byte { return p.events }
func (p *realtimeReadyProbe) Errors() <-chan error  { return p.errors }
func (p *realtimeReadyProbe) Close() error          { p.closes.Add(1); return nil }
func readyProbe(raw []byte) *realtimeReadyProbe {
	p := &realtimeReadyProbe{events: make(chan []byte, 1), errors: make(chan error)}
	p.events <- raw
	return p
}
func realtimeTestOpenAIDriver(t *testing.T) (nimillm.RealtimeDialect, nimillm.DialectTarget) {
	t.Helper()
	dialect, err := connector.CloudDialectRegistry().ResolveRealtime(nimillm.DialectOpenAIRealtimeWS)
	if err != nil {
		t.Fatal(err)
	}
	return dialect, nimillm.DialectTarget{Provider: "openai", ModelID: "gpt-realtime-2.1"}
}
func realtimeTestOpenExpectation(audio bool, turn runtimev1.AiRealtimeTurnDetectionMode) nimillm.RealtimeSessionRequest {
	audioOut := audio
	return nimillm.RealtimeSessionRequest{InputAudio: &runtimev1.AiRealtimeAudioFormat{Codec: runtimev1.AiRealtimeAudioCodec_AI_REALTIME_AUDIO_CODEC_PCM_S16LE, SampleRateHz: 24000, ChannelCount: 1, FrameDurationMs: 20, MaximumFrameBytes: 960}, AudioOutput: &audioOut, TurnDetection: turn}
}
func realtimeReadyEcho(t *testing.T, driver nimillm.RealtimeDialect, target nimillm.DialectTarget, expected nimillm.RealtimeSessionRequest) map[string]any {
	t.Helper()
	frames, err := realtimeTestProtocol(t, driver, target, expected).OpenFrames("open-test")
	if err != nil || len(frames) == 0 {
		t.Fatalf("OpenFrames: %v", err)
	}
	var update map[string]any
	if err := json.Unmarshal(frames[0], &update); err != nil {
		t.Fatal(err)
	}
	return map[string]any{"type": "session.updated", "session": update["session"]}
}
func TestRealtimeReadyMatchesCapturedOpenAndClosesMismatchWithoutRetry(t *testing.T) {
	driver, target := realtimeTestOpenAIDriver(t)
	manual := runtimev1.AiRealtimeTurnDetectionMode_AI_REALTIME_TURN_DETECTION_MODE_MANUAL
	vad := runtimev1.AiRealtimeTurnDetectionMode_AI_REALTIME_TURN_DETECTION_MODE_SERVER_VAD
	for _, audio := range []bool{false, true} {
		for _, turn := range []runtimev1.AiRealtimeTurnDetectionMode{manual, vad} {
			expected := realtimeTestOpenExpectation(audio, turn)
			raw, _ := json.Marshal(realtimeReadyEcho(t, driver, target, expected))
			probe := readyProbe(raw)
			if err := waitRealtimeProviderReady(context.Background(), probe, realtimeTestProtocol(t, driver, target, expected)); err != nil || probe.closes.Load() != 0 {
				t.Fatalf("matching Open audio=%v turn=%v: %v closes=%d", audio, turn, err, probe.closes.Load())
			}
		}
	}
	cases := []struct {
		name   string
		audio  bool
		turn   runtimev1.AiRealtimeTurnDetectionMode
		mutate func(map[string]any)
	}{
		{"text-became-audio", false, manual, func(s map[string]any) { s["output_modalities"] = []string{"audio"} }},
		{"audio-became-text", true, manual, func(s map[string]any) { s["output_modalities"] = []string{"text"} }},
		{"manual-became-vad", false, manual, func(s map[string]any) {
			s["audio"].(map[string]any)["input"].(map[string]any)["turn_detection"] = map[string]any{"type": "server_vad", "create_response": false, "interrupt_response": false}
		}},
		{"vad-became-manual", true, vad, func(s map[string]any) { s["audio"].(map[string]any)["input"].(map[string]any)["turn_detection"] = nil }},
		{"tools-injected", false, manual, func(s map[string]any) { s["tools"] = []any{map[string]any{"type": "function", "name": "unrequested"}} }},
		{"tools-unconfirmed", false, manual, func(s map[string]any) { delete(s, "tools") }},
		{"autonomous-response", true, vad, func(s map[string]any) {
			s["audio"].(map[string]any)["input"].(map[string]any)["turn_detection"].(map[string]any)["create_response"] = true
		}},
		{"autonomous-interrupt", true, vad, func(s map[string]any) {
			s["audio"].(map[string]any)["input"].(map[string]any)["turn_detection"].(map[string]any)["interrupt_response"] = true
		}},
		{"format-changed", true, manual, func(s map[string]any) {
			s["audio"].(map[string]any)["input"].(map[string]any)["format"].(map[string]any)["rate"] = 16000
		}},
		{"truncation-changed", true, manual, func(s map[string]any) { s["truncation"] = "auto" }},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			expected := realtimeTestOpenExpectation(tc.audio, tc.turn)
			echo := realtimeReadyEcho(t, driver, target, expected)
			tc.mutate(echo["session"].(map[string]any))
			raw, _ := json.Marshal(echo)
			probe := readyProbe(raw)
			err := waitRealtimeProviderReady(context.Background(), probe, realtimeTestProtocol(t, driver, target, expected))
			if err == nil || status.Code(err) != codes.Internal || probe.closes.Load() != 1 {
				t.Fatalf("mismatch not rejected/closed: %v closes=%d", err, probe.closes.Load())
			}
		})
	}
}
func TestRealtimeReadyExpectationsStayIsolatedWithOneSharedProductionDriver(t *testing.T) {
	driver, target := realtimeTestOpenAIDriver(t)
	expectations := []nimillm.RealtimeSessionRequest{realtimeTestOpenExpectation(false, runtimev1.AiRealtimeTurnDetectionMode_AI_REALTIME_TURN_DETECTION_MODE_MANUAL), realtimeTestOpenExpectation(true, runtimev1.AiRealtimeTurnDetectionMode_AI_REALTIME_TURN_DETECTION_MODE_SERVER_VAD)}
	probes := make([]*realtimeReadyProbe, len(expectations))
	// Both Opens are mapped before either acknowledgement, exposing a last-write
	// shared Driver expectation deterministically as well as concurrent waits.
	for i, expected := range expectations {
		raw, _ := json.Marshal(realtimeReadyEcho(t, driver, target, expected))
		probes[i] = readyProbe(raw)
	}
	var wg sync.WaitGroup
	errors := make(chan error, len(expectations))
	start := make(chan struct{})
	for i, expected := range expectations {
		wg.Add(1)
		go func(p *realtimeReadyProbe, e nimillm.RealtimeSessionRequest) {
			defer wg.Done()
			<-start
			errors <- waitRealtimeProviderReady(context.Background(), p, realtimeTestProtocol(t, driver, target, e))
		}(probes[i], expected)
	}
	close(start)
	wg.Wait()
	close(errors)
	for err := range errors {
		if err != nil {
			t.Fatal(err)
		}
	}
	for _, p := range probes {
		if p.closes.Load() != 0 {
			t.Fatal("another Open's expectation closed this provider")
		}
	}
}

func realtimeTestProtocol(t *testing.T, driver nimillm.RealtimeDialect, target nimillm.DialectTarget, open nimillm.RealtimeSessionRequest) nimillm.RealtimeCodec {
	t.Helper()
	if open.InputAudio == nil {
		rate := uint32(24000)
		maxBytes := uint32(960)
		if strings.EqualFold(target.Provider, "dashscope") {
			rate = 16000
			maxBytes = 640
		}
		open.InputAudio = &runtimev1.AiRealtimeAudioFormat{
			Codec:             runtimev1.AiRealtimeAudioCodec_AI_REALTIME_AUDIO_CODEC_PCM_S16LE,
			SampleRateHz:      rate,
			ChannelCount:      1,
			FrameDurationMs:   20,
			MaximumFrameBytes: maxBytes,
		}
	}
	p, err := driver.NewSessionCodec(target, &open)
	if err != nil {
		t.Fatal(err)
	}
	return p
}

type openAILiveFixtureHost struct {
	t            *testing.T
	wsBaseURL    string
	openedTarget remoteexecution.CloudDialectTarget
	openedPath   string
}

func (h *openAILiveFixtureHost) OpenDialect(ctx context.Context, _ string, record connector.ConnectorRecord, secret string, target remoteexecution.CloudDialectTarget, dialect nimillm.RealtimeDialect, req *nimillm.RealtimeSessionRequest) (remoteexecution.RealtimeSession, nimillm.RealtimeCodec, error) {
	planTarget := nimillm.DialectTarget{
		Provider:          target.Provider(),
		ModelID:           target.ProviderModelID(),
		ProviderBindingID: target.ProviderBindingID(),
		Endpoint:          record.Endpoint,
		ConnectorID:       record.ConnectorID,
		Quirks:            connector.DialectQuirksForTarget(target.Provider(), dialect.ID(), target.ProviderModelID()),
	}
	plan, err := dialect.BuildConnectPlan(ctx, planTarget, req)
	if err != nil {
		return nil, nil, err
	}
	codec, err := dialect.NewSessionCodec(planTarget, req)
	if err != nil {
		return nil, nil, err
	}
	h.openedTarget = target
	h.openedPath = plan.Path
	wsURL := strings.Replace(h.wsBaseURL, "http://", "ws://", 1) + plan.Path
	conn, _, err := websocket.DefaultDialer.DialContext(ctx, wsURL, http.Header{"Authorization": []string{"Bearer " + secret}})
	if err != nil {
		codec.Close()
		return nil, nil, err
	}
	s := &xaiRealtimeFixtureSession{conn: conn, events: make(chan []byte, 32), errors: make(chan error, 1), done: make(chan struct{})}
	go func() {
		for {
			_, raw, err := conn.ReadMessage()
			if err != nil {
				select {
				case <-s.done:
					return
				default:
					s.errors <- err
					return
				}
			}
			select {
			case s.events <- raw:
			case <-s.done:
				return
			}
		}
	}()
	return s, codec, nil
}

func TestP22GPTLive1OptionOpensContinuousSessionWithoutUnsupportedError(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/live/sessions" {
			http.NotFound(w, r)
			return
		}
		conn, err := (&websocket.Upgrader{}).Upgrade(w, r, nil)
		if err != nil {
			t.Errorf("upgrade ws: %v", err)
			return
		}
		defer func() { _ = conn.Close() }()
		for {
			_, raw, err := conn.ReadMessage()
			if err != nil {
				return
			}
			var msg map[string]any
			if err := json.Unmarshal(raw, &msg); err != nil {
				t.Errorf("decode live msg: %v", err)
				return
			}
			if msg["type"] == "session.start" {
				eventID, _ := msg["event_id"].(string)
				started := map[string]any{
					"type":            "session.started",
					"client_event_id": eventID,
					"session": map[string]any{
						"id":         "live-sess-p22",
						"model":      "gpt-live-1",
						"status":     "active",
						"expires_at": time.Now().Add(10 * time.Minute).Unix(),
						"store":      false,
						"audio": map[string]any{
							"format": map[string]any{"type": "audio/pcm", "rate": 24000},
							"output": map[string]any{"voice": "marin"},
						},
						"delegation": map[string]any{"type": "client"},
					},
				}
				payload, _ := json.Marshal(started)
				_ = conn.WriteMessage(websocket.TextMessage, payload)
			}
		}
	}))
	defer server.Close()

	f := newManagedCloudScenarioTestFixture(t, "openai", "gpt-live-1", "https://api.openai.com/v1", Config{})
	host := &openAILiveFixtureHost{t: t, wsBaseURL: server.URL}
	f.service.remoteRealtimeHost = host

	// 1. ListAIConfigOptions for openai + realtime.interact MUST return gpt-live-1 with wire_dialect="openai.live_ws".
	options, _, err := connector.ListAIConfigCloudTargetOptions(context.Background(), f.service.connStore, f.service.speechCatalog, "user-001", aicapabilities.RealtimeInteract, f.connectorID, "gpt-live-1", 50)
	if err != nil {
		t.Fatalf("ListAIConfigCloudTargetOptions: %v", err)
	}
	var returnedTarget *runtimev1.CloudModelTarget
	for _, opt := range options {
		if opt.Target.GetModelId() == "gpt-live-1" {
			returnedTarget = opt.Target
			break
		}
	}
	if returnedTarget == nil {
		t.Fatal("gpt-live-1 option not found")
	}
	if returnedTarget.GetWireDialect() != nimillm.DialectOpenAILiveWS {
		t.Fatalf("gpt-live-1 option wire_dialect = %q, want %q", returnedTarget.GetWireDialect(), nimillm.DialectOpenAILiveWS)
	}

	// 2. Save the exact returned option into AIConfig and open a CONTINUOUS session.
	intent := &runtimev1.AIConfigCapabilityIntent{
		CapabilityContract: aicapabilities.RealtimeInteract,
		Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
			ConnectorRef: f.connectorID,
			Target:       returnedTarget,
		}},
	}
	if err := overwriteAIConfigStoreForTest(context.Background(), f.service.aiConfigStore, "user-001", appAIConfig("nimi.desktop", intent)); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(f.context, 10*time.Second)
	defer cancel()
	openResp, err := f.service.OpenRealtimeSession(ctx, &runtimev1.OpenRealtimeSessionRequest{
		InteractionMode: runtimev1.AiRealtimeInteractionMode_AI_REALTIME_INTERACTION_MODE_CONTINUOUS,
		InputAudio: &runtimev1.AiRealtimeAudioFormat{
			Codec:             runtimev1.AiRealtimeAudioCodec_AI_REALTIME_AUDIO_CODEC_PCM_S16LE,
			SampleRateHz:      24000,
			ChannelCount:      1,
			FrameDurationMs:   20,
			MaximumFrameBytes: 960,
		},
		AudioOutputEnabled: true,
		TurnDetection:      runtimev1.AiRealtimeTurnDetectionMode_AI_REALTIME_TURN_DETECTION_MODE_UNSPECIFIED,
		InitialInstruction: "Stay concise.",
	})
	if err != nil {
		t.Fatalf("OpenRealtimeSession(gpt-live-1 continuous) failed: %v", err)
	}
	defer func() {
		_, _ = f.service.CloseRealtimeSession(context.WithoutCancel(f.context), &runtimev1.CloseRealtimeSessionRequest{
			RealtimeSessionId: openResp.GetRealtimeSessionId(),
			Generation:        openResp.GetControl().GetGeneration(),
		})
	}()
	if host.openedTarget.WireDialect() != nimillm.DialectOpenAILiveWS || host.openedPath != "/v1/live/sessions" {
		t.Fatalf("opened realtime host target=%v path=%q, want dialect=%q path=/v1/live/sessions", host.openedTarget, host.openedPath, nimillm.DialectOpenAILiveWS)
	}
	if openResp.GetInteractionMode() != runtimev1.AiRealtimeInteractionMode_AI_REALTIME_INTERACTION_MODE_CONTINUOUS {
		t.Fatalf("opened interaction_mode = %v, want CONTINUOUS", openResp.GetInteractionMode())
	}
}

func TestRealtimeDecodeAndUpstreamErrorFramesEmitSanitizedDialectDiagnostic(t *testing.T) {
	driver, target := realtimeTestOpenAIDriver(t)
	t.Run("decode_error_open_and_mid_session", func(t *testing.T) {
		probe := readyProbe([]byte("{not-json"))
		err := waitRealtimeProviderReady(context.Background(), probe, realtimeTestProtocol(t, driver, target, nimillm.RealtimeSessionRequest{}))
		if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_OUTPUT_INVALID {
			t.Fatalf("expected AI_OUTPUT_INVALID on malformed frame, got %v", err)
		}
		diag, ok := aidiagnostic.Extract(err)
		if !ok || diag.Layer != aidiagnostic.WireDecode || diag.Dialect != nimillm.DialectOpenAIRealtimeWS {
			t.Fatalf("expected wire_decode diagnostic with dialect attribution, got ok=%v diag=%+v", ok, diag)
		}
	})

	t.Run("upstream_error_sanitized_with_dialect", func(t *testing.T) {
		frame := []byte(`{"type":"error","error":{"code":"invalid_api_key","message":"Rejected key sk-proj-supersecret1234567890"}}`)
		probe := readyProbe(frame)
		err := waitRealtimeProviderReady(context.Background(), probe, realtimeTestProtocol(t, driver, target, nimillm.RealtimeSessionRequest{}))
		if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED {
			t.Fatalf("expected AI_PROVIDER_AUTH_FAILED on upstream error, got %v", err)
		}
		diag, ok := aidiagnostic.Extract(err)
		if !ok || diag.Layer != aidiagnostic.UpstreamOrEngine || diag.Dialect != nimillm.DialectOpenAIRealtimeWS ||
			diag.UpstreamCode != "invalid_api_key" || strings.Contains(diag.UpstreamMessage, "sk-proj-") {
			t.Fatalf("expected sanitized upstream diagnostic with dialect attribution, got ok=%v diag=%+v", ok, diag)
		}
	})

	t.Run("response_failed_event_attaches_dialect", func(t *testing.T) {
		stream, err := realtimecore.NewStream[*runtimev1.AiRealtimeEvent](realtimecore.Config{
			RealtimeSessionID: "sess-resp", ChannelID: "ch", AdapterKind: "ai", Generation: 1, Capacity: 8,
		})
		if err != nil {
			t.Fatal(err)
		}
		_ = stream.Transition(1, realtimecore.LifecycleReady)
		record := &realtimeSessionRecord{
			sessionID: "sess-resp", channelID: "ch", generation: 1,
			stream: stream, wireDialect: nimillm.DialectOpenAIRealtimeWS,
			tracksByProvider: make(map[string]*realtimeOutputTrack), tracksByRuntime: make(map[string]*realtimeOutputTrack),
		}
		track := ensureRealtimeOutputTrack(record, "resp-fail")
		svc := &Service{}
		svc.completeRealtimeResponse(record, track, nimillm.RealtimeResponseStatusFailed, nil)
		reader, release, err := stream.ClaimReader()
		if err != nil {
			t.Fatal(err)
		}
		defer release()
		<-reader // OutputTrack FAILED
		ev := <-reader
		fail := ev.GetFailure()
		if fail == nil || fail.GetDiagnostic() == nil || fail.GetDiagnostic().GetDialect() != nimillm.DialectOpenAIRealtimeWS {
			t.Fatalf("expected AiRealtimeFailure with dialect attribution, got %+v", ev)
		}
	})
}

func TestAgentRealtimeCustomEndpointDoesNotLeakOfficialContextWindow(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := (&websocket.Upgrader{}).Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer func() { _ = conn.Close() }()
		for {
			_, raw, err := conn.ReadMessage()
			if err != nil {
				return
			}
			var msg map[string]any
			if json.Unmarshal(raw, &msg) == nil && msg["type"] == "session.update" {
				payload, _ := json.Marshal(map[string]any{
					"type":    "session.updated",
					"session": msg["session"],
				})
				_ = conn.WriteMessage(websocket.TextMessage, payload)
			}
		}
	}))
	defer server.Close()

	for _, tc := range []struct {
		name            string
		model           string
		endpoint        string
		wireDialect     string
		wantPositiveWin bool
	}{
		{name: "official endpoint and audited dialect uses catalog context window", model: "gpt-realtime-2.1", endpoint: "https://api.openai.com/v1", wireDialect: nimillm.DialectOpenAIRealtimeWS, wantPositiveWin: true},
		{name: "unofficial proxy endpoint sets context window 0", model: "gpt-realtime-2.1", endpoint: "https://proxy.example.test/v1", wireDialect: nimillm.DialectOpenAIRealtimeWS, wantPositiveWin: false},
		{name: "official endpoint with unverified dialect sets context window 0", model: "gpt-live-1", endpoint: "https://api.openai.com/v1", wireDialect: nimillm.DialectOpenAIRealtimeWS, wantPositiveWin: false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newManagedCloudScenarioTestFixture(t, "openai", tc.model, tc.endpoint, Config{})
			f.service.remoteRealtimeHost = &openAILiveFixtureHost{t: t, wsBaseURL: server.URL}
			target := cloudModelTargetForDescriptor(f.descriptor, aicapabilities.RealtimeInteract)
			target.WireDialect = tc.wireDialect
			intent := &runtimev1.AIConfigCapabilityIntent{
				CapabilityContract: aicapabilities.RealtimeInteract,
				Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
					ConnectorRef: f.connectorID,
					Target:       target,
				}},
			}
			if err := overwriteAIConfigStoreForTest(context.Background(), f.service.aiConfigStore, "user-001", appAIConfig("nimi.desktop", intent)); err != nil {
				t.Fatal(err)
			}
			agentCtx := agentintent.WithHandler(f.context, func(context.Context, string) (string, error) { return "", nil })
			openCtx, cancel := context.WithTimeout(agentCtx, 5*time.Second)
			defer cancel()
			resp, err := f.service.OpenRealtimeSession(openCtx, &runtimev1.OpenRealtimeSessionRequest{
				InteractionMode: runtimev1.AiRealtimeInteractionMode_AI_REALTIME_INTERACTION_MODE_OWNER_CONTROLLED,
				InputAudio: &runtimev1.AiRealtimeAudioFormat{
					Codec:        runtimev1.AiRealtimeAudioCodec_AI_REALTIME_AUDIO_CODEC_PCM_S16LE,
					SampleRateHz: 24000, ChannelCount: 1, FrameDurationMs: 20, MaximumFrameBytes: 960,
				},
				AudioOutputEnabled: true,
				TurnDetection:      runtimev1.AiRealtimeTurnDetectionMode_AI_REALTIME_TURN_DETECTION_MODE_MANUAL,
			})
			if err != nil {
				t.Fatalf("OpenRealtimeSession(%s): %v", tc.name, err)
			}
			defer func() {
				_, _ = f.service.CloseRealtimeSession(context.WithoutCancel(f.context), &runtimev1.CloseRealtimeSessionRequest{
					RealtimeSessionId: resp.GetRealtimeSessionId(),
					Generation:        resp.GetControl().GetGeneration(),
				})
			}()
			rec, ok := f.service.realtimeSessions.get(resp.GetRealtimeSessionId())
			if !ok {
				t.Fatal("opened session missing from store")
			}
			if tc.wantPositiveWin && rec.contextMetadata.ContextWindowTokens == 0 {
				t.Fatalf("official endpoint lost catalog ContextWindowTokens: %+v", rec.contextMetadata)
			}
			if !tc.wantPositiveWin && rec.contextMetadata.ContextWindowTokens != 0 {
				t.Fatalf("unofficial endpoint leaked official ContextWindowTokens=%d", rec.contextMetadata.ContextWindowTokens)
			}
		})
	}
}
