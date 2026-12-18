package ai

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/agentintent"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aiconfig"
	"github.com/nimiplatform/nimi/runtime/internal/endpointsec"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/remoteexecution"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/proto"
)

// Exercise the shared LocalAgent route, catalog, transport planning and codec.
// Only the WebSocket is replaced. No model probe or external connection is needed.
type agentRealtimeTransport struct {
	*realtimeTestProvider
	dials, closes, writes atomic.Int32
	dialErr, writeErr     error
	logs                  bytes.Buffer
}

func (p *agentRealtimeTransport) Close() error { p.closes.Add(1); return nil }
func (p *agentRealtimeTransport) Send(ctx context.Context, data []byte) error {
	p.writes.Add(1)
	if p.writeErr != nil {
		return grpcerr.WrapWithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE, p.writeErr, grpcerr.ReasonOptions{})
	}
	return p.realtimeTestProvider.Send(ctx, data)
}

func openManualAgentRealtime(t *testing.T, p *agentRealtimeTransport) (*Service, *runtimev1.OpenRealtimeSessionResponse, error) {
	t.Helper()
	f := newManagedConnectorFixture(t, "openai", "https://api.openai.com/v1", Config{})
	f.service.logger = slog.New(slog.NewJSONHandler(&p.logs, nil))
	f.service.SetRemoteRealtimeDial(func(_ context.Context, endpoint string, headers http.Header) (remoteexecution.RealtimeSession, error) {
		p.dials.Add(1)
		if endpoint != "wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1-mini" || headers.Get("OpenAI-Beta") != "" || headers.Get("Origin") != "" {
			t.Fatal("unexpected realtime connection plan")
		}
		if p.dialErr != nil {
			return nil, p.dialErr
		}
		return p, nil
	})
	target := cloudModelTarget("openai", "gpt-realtime-2.1-mini", aicapabilities.RealtimeInteract)
	target.WireDialect = nimillm.DialectOpenAIRealtimeWS
	err := overwriteAIConfigStoreForTest(f.context, f.service.aiConfigStore, "user-001", &runtimev1.AIConfig{
		Owner: aiconfig.LocalAgentSubsystemOwner(),
		Capabilities: []*runtimev1.AIConfigCapabilityIntent{{
			CapabilityContract: aicapabilities.RealtimeInteract,
			Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
				ConnectorRef: f.connectorID, Target: target,
			}},
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(agentintent.WithHandler(f.context, func(context.Context, string) (string, error) { return "", nil }), 3*time.Second)
	defer cancel()
	req := &runtimev1.OpenRealtimeSessionRequest{
		InputAudio: &runtimev1.AiRealtimeAudioFormat{
			Codec:        runtimev1.AiRealtimeAudioCodec_AI_REALTIME_AUDIO_CODEC_PCM_S16LE,
			SampleRateHz: 16000, ChannelCount: 1, FrameDurationMs: 20, MaximumFrameBytes: 640,
		},
		TurnDetection:      runtimev1.AiRealtimeTurnDetectionMode_AI_REALTIME_TURN_DETECTION_MODE_MANUAL,
		AudioOutputEnabled: true, InitialInstruction: "LocalAgent test",
	}
	resp, err := f.service.OpenRuntimeAgentRealtime(ctx, "user-001", req)
	if req.InputAudio.SampleRateHz != 16000 || req.InputAudio.MaximumFrameBytes != 640 {
		t.Fatal("open mutated the caller's proposed PCM format")
	}
	return f.service, resp, err
}

func TestManualAgentRealtimeNegotiatesOpenAIAndCommitsBeforeOwnerResponse(t *testing.T) {
	p := &agentRealtimeTransport{realtimeTestProvider: newRealtimeTestProvider()}
	p.events = make(chan []byte, 2)
	want := realtimeTestOpenExpectation(true, runtimev1.AiRealtimeTurnDetectionMode_AI_REALTIME_TURN_DETECTION_MODE_MANUAL)
	p.events <- []byte(`{"type":"session.created"}`)
	p.events <- []byte(`{"type":"session.updated","session":{
		"type":"realtime","model":"gpt-realtime-2.1-mini","truncation":"disabled","output_modalities":["audio"],
		"tools":[{"type":"function","name":"` + agentintent.FunctionName + `"}],
		"audio":{
			"input":{"format":{"type":"audio/pcm","rate":24000},"turn_detection":null},
			"output":{"format":{"type":"audio/pcm","rate":24000}}
		}
	}}`)
	svc, open, err := openManualAgentRealtime(t, p)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	id, gen := open.GetRealtimeSessionId(), open.GetGeneration()
	closeReq := &runtimev1.CloseRealtimeSessionRequest{RealtimeSessionId: id, Generation: gen}
	defer func() {
		if p.closes.Load() == 0 {
			_, _ = svc.CloseRuntimeAgentRealtime(ctx, "user-001", closeReq)
		}
	}()
	if open.GetInteractionMode() != runtimev1.AiRealtimeInteractionMode_AI_REALTIME_INTERACTION_MODE_OWNER_CONTROLLED ||
		!proto.Equal(open.GetNegotiatedInputAudio(), want.InputAudio) || !proto.Equal(open.GetNegotiatedOutputAudio(), want.InputAudio) {
		t.Fatalf("wrong negotiation: %v", open)
	}
	var update struct {
		Session struct {
			Audio struct {
				Input struct {
					Format        struct{ Rate int }
					TurnDetection json.RawMessage `json:"turn_detection"`
					Transcription struct{ Model string }
				}
			}
		}
	}
	if len(p.sent) != 1 || json.Unmarshal(p.sent[0], &update) != nil {
		t.Fatal("expected a single session update")
	}
	if in := update.Session.Audio.Input; string(in.TurnDetection) != "null" || in.Format.Rate != 24000 || in.Transcription.Model == "" {
		t.Fatal("wire update did not request manual input, 24 kHz and transcription")
	}
	events, release, err := svc.ClaimRuntimeAgentRealtimeEvents(ctx, "user-001", id, gen)
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	next := func() *runtimev1.AiRealtimeEvent {
		t.Helper()
		select {
		case e := <-events:
			return e
		case <-ctx.Done():
			t.Fatal(ctx.Err())
			return nil
		}
	}
	if e := next().GetOpened(); e.GetTurnDetection() != want.TurnDetection || !proto.Equal(e.GetInputAudio(), want.InputAudio) {
		t.Fatalf("opened event: %v", e)
	}
	frame := &runtimev1.AiRealtimeAudioFrameInput{InputTrackId: "track", UtteranceId: "speech", Frame: make([]byte, 960)}
	input := &runtimev1.AppendRealtimeInputRequest{RealtimeSessionId: id, Generation: gen, Input: &runtimev1.AppendRealtimeInputRequest_AudioFrame{AudioFrame: frame}}
	const frames = 6
	for i := uint64(1); i <= frames; i++ {
		frame.FrameSequence = i
		if _, err := svc.AppendRuntimeAgentRealtimeInput(ctx, "user-001", input); err != nil {
			t.Fatal(err)
		}
	}
	if e := next().GetInputAccepted(); e.GetFrameSequence() != 1 || e.GetUtteranceId() != frame.UtteranceId {
		t.Fatalf("first input: %v", e)
	}
	control := &runtimev1.SubmitRealtimeOwnerControlRequest{RealtimeSessionId: id, Generation: gen, RequestId: "speech",
		Control: runtimev1.AiRealtimeOwnerControlKind_AI_REALTIME_OWNER_CONTROL_KIND_COMMIT_INPUT}
	if _, err := svc.SubmitRuntimeAgentRealtimeControl(ctx, "user-001", control); err != nil {
		t.Fatal(err)
	}
	_, duplicate := svc.SubmitRuntimeAgentRealtimeControl(ctx, "user-001", control)
	if reason, _ := grpcerr.ExtractReasonCode(duplicate); reason != runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID {
		t.Fatalf("duplicate commit: %v", duplicate)
	}
	p.events <- []byte(`{"type":"input_audio_buffer.committed","item_id":"item"}`)
	p.events <- []byte(`{"type":"conversation.item.input_audio_transcription.completed","item_id":"item","transcript":"你好"}`)
	if e := next().GetTranscript(); !e.GetFinal() || e.GetText() != "你好" || e.GetInputTrackId() != "track" || e.GetUtteranceId() != "speech" {
		t.Fatalf("transcript: %v", e)
	}
	if len(p.sent) != frames+2 {
		t.Fatalf("unexpected traffic before owner response: %d frames", len(p.sent))
	}
	control.Control = runtimev1.AiRealtimeOwnerControlKind_AI_REALTIME_OWNER_CONTROL_KIND_START_RESPONSE
	if _, err := svc.SubmitRuntimeAgentRealtimeControl(ctx, "user-001", control); err != nil {
		t.Fatal(err)
	}
	if len(p.sent) != frames+3 {
		t.Fatalf("unexpected traffic after owner response: %d frames", len(p.sent))
	}
	for i, raw := range p.sent {
		var msg struct {
			Type  string
			Audio []byte
		}
		wantType := "input_audio_buffer.append"
		switch i {
		case 0:
			wantType = "session.update"
		case frames + 1:
			wantType = "input_audio_buffer.commit"
		case frames + 2:
			wantType = "response.create"
		}
		if json.Unmarshal(raw, &msg) != nil || msg.Type != wantType || msg.Type == "input_audio_buffer.append" && len(msg.Audio) != 960 {
			t.Fatalf("unexpected frame %d: %s %d", i, msg.Type, len(msg.Audio))
		}
	}
	if _, err := svc.CloseRuntimeAgentRealtime(ctx, "user-001", &runtimev1.CloseRealtimeSessionRequest{RealtimeSessionId: id, Generation: gen + 1}); err == nil || p.closes.Load() != 0 {
		t.Fatal("stale generation closed active session")
	}
	for range 2 {
		closed, err := svc.CloseRuntimeAgentRealtime(ctx, "user-001", closeReq)
		if err != nil || !closed.GetClosure().GetLocalResourcesReleased() || closed.GetClosure().GetProviderSessionClosed() || closed.GetUsage() != nil || p.closes.Load() != 1 || p.dials.Load() != 1 {
			t.Fatalf("incorrect local closure: %v %v, closes=%d dials=%d", closed, err, p.closes.Load(), p.dials.Load())
		}
	}
	_, late := svc.AppendRuntimeAgentRealtimeInput(ctx, "user-001", input)
	if reason, _ := grpcerr.ExtractReasonCode(late); reason != runtimev1.ReasonCode_AI_REALTIME_SESSION_NOT_FOUND {
		t.Fatalf("late input: %v", late)
	}
}

func TestManualAgentRealtimeTransportDiagnostics(t *testing.T) {
	for _, tc := range []struct {
		stage, class string
		cause        error
	}{
		{"connect", "dns", &net.DNSError{Name: "private-route.invalid", Err: "private-diagnostic"}},
		{"write_open", "eof", io.ErrUnexpectedEOF},
		{"wait_ready", "websocket-close-1006", &websocket.CloseError{Code: 1006, Text: "private-reason"}},
	} {
		t.Run(tc.stage, func(t *testing.T) {
			p := &agentRealtimeTransport{realtimeTestProvider: newRealtimeTestProvider()}
			switch tc.stage {
			case "connect":
				p.dialErr = tc.cause
			case "write_open":
				p.writeErr = tc.cause
			case "wait_ready":
				p.errors = make(chan error, 1)
				p.errors <- tc.cause
				close(p.events)
				close(p.errors)
			}
			_, open, err := openManualAgentRealtime(t, p)
			if reason, _ := grpcerr.ExtractReasonCode(err); open != nil || reason != runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE || p.dials.Load() != 1 {
				t.Fatalf("unexpected open result: %v %v", open, err)
			}
			var entry struct {
				Stage   string
				Class   string `json:"failure_class"`
				Elapsed *int64 `json:"elapsed_ms"`
			}
			if json.Unmarshal(p.logs.Bytes(), &entry) != nil || entry.Stage != tc.stage || entry.Class != tc.class || entry.Elapsed == nil {
				t.Fatalf("incorrect opening diagnostic: stage=%s class=%s", entry.Stage, entry.Class)
			}
			for _, forbidden := range []string{"private-", "test-key", "user-001", "api.openai.com", "LocalAgent test", "gpt-realtime"} {
				if strings.Contains(p.logs.String(), forbidden) || strings.Contains(err.Error(), forbidden) {
					t.Fatal("transport detail leaked")
				}
			}
		})
	}
}

func TestManualAgentRealtimeOpeningWriteFailsAfterPeerReply(t *testing.T) {
	for _, tc := range []struct {
		name, frame string
		want        runtimev1.ReasonCode
	}{
		{"quota", `{"type":"error","error":{"code":"insufficient_quota"}}`, runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED},
		{"permission", `{"type":"error","error":{"code":"insufficient_permissions"}}`, runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED},
		{"unknown-model", `{"type":"error","error":{"code":"model_not_found"}}`, runtimev1.ReasonCode_AI_MODEL_NOT_FOUND},
		{"close-only", "", runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE},
		{"malformed", "not a frame", runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := &agentRealtimeTransport{realtimeTestProvider: newRealtimeTestProvider(), writeErr: websocket.ErrCloseSent}
			p.events = make(chan []byte, 2)
			p.events <- []byte(`{"type":"session.created"}`)
			if tc.frame != "" {
				p.events <- []byte(tc.frame)
			}
			p.errors = make(chan error, 1)
			p.errors <- &websocket.CloseError{Code: 1008, Text: "private-close-detail"}
			// Channels deliberately stay open. Recovery must not wait for
			// another message or send a second opening frame.
			_, opened, err := openManualAgentRealtime(t, p)
			reason, _ := grpcerr.ExtractReasonCode(err)
			if opened != nil || reason != tc.want || p.dials.Load() != 1 || p.closes.Load() != 1 || p.writes.Load() != 1 {
				t.Fatalf("unexpected result: reason=%v, dials=%d, closes=%d, writes=%d", reason, p.dials.Load(), p.closes.Load(), p.writes.Load())
			}
			if strings.Contains(p.logs.String(), "private-close-detail") || strings.Contains(err.Error(), "private-close-detail") {
				t.Fatal("private close detail leaked")
			}
			wantClass := "provider-rejection"
			if tc.want == runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE {
				wantClass = "websocket-close-1008"
			}
			var entry struct {
				Stage  string
				Class  string `json:"failure_class"`
				Reason string `json:"reason_code"`
			}
			if json.Unmarshal(p.logs.Bytes(), &entry) != nil || entry.Stage != "write_open" || entry.Class != wantClass || entry.Reason != tc.want.String() {
				t.Fatalf("opening failure lost its classification: %+v", entry)
			}
		})
	}
}

func TestManualAgentRealtimeKeepsBufferedRejectionBeforeDisconnect(t *testing.T) {
	driver, target := realtimeTestOpenAIDriver(t)
	want := realtimeTestOpenExpectation(true, runtimev1.AiRealtimeTurnDetectionMode_AI_REALTIME_TURN_DETECTION_MODE_MANUAL)
	ready, err := json.Marshal(realtimeReadyEcho(t, driver, target, want))
	if err != nil {
		t.Fatal(err)
	}
	for range 20 {
		for _, tc := range []struct {
			frame  []byte
			reason runtimev1.ReasonCode
		}{
			{[]byte(`{"type":"error","error":{"code":"insufficient_quota"}}`), runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED},
			{ready, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE},
		} {
			p := readyProbe(tc.frame)
			p.errors = make(chan error, 1)
			p.errors <- io.EOF
			close(p.events)
			close(p.errors)
			codec := realtimeTestProtocol(t, driver, target, want)
			err := waitRealtimeProviderReady(t.Context(), p, codec)
			codec.Close()
			if reason, _ := grpcerr.ExtractReasonCode(err); reason != tc.reason || p.closes.Load() != 1 {
				t.Fatalf("buffered frame before disconnect: got %v, want %s", err, tc.reason)
			}
		}
	}
}

func TestManualAgentRealtimeOpenFailureReleasesWithoutRetry(t *testing.T) {
	for _, tc := range []struct {
		name       string
		httpStatus int
		event      string
		want       runtimev1.ReasonCode
	}{
		{"auth", 401, "", runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED},
		{"limits", 429, "", runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED},
		{"quota", 0, `{"type":"error","error":{"type":"invalid_request_error","code":"insufficient_quota"}}`, runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED},
		{"configuration", 0, `{"type":"error","error":{"type":"invalid_request_error","code":"invalid_value","param":"session.audio.input.transcription.model"}}`, runtimev1.ReasonCode_AI_INPUT_INVALID},
		{"invalid-ready", 0, `{"type":"session.updated","session":{}}`, runtimev1.ReasonCode_AI_OUTPUT_INVALID},
		{"disconnect", 0, "", runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := &agentRealtimeTransport{realtimeTestProvider: newRealtimeTestProvider()}
			wantCloses := int32(1)
			switch {
			case tc.httpStatus != 0:
				p.dialErr = &endpointsec.WebSocketHandshakeError{StatusCode: tc.httpStatus}
				wantCloses = 0
			case tc.event != "":
				p.events = make(chan []byte, 1)
				p.events <- []byte(tc.event)
			default:
				close(p.events)
			}
			_, open, err := openManualAgentRealtime(t, p)
			if reason, _ := grpcerr.ExtractReasonCode(err); reason != tc.want || open != nil || p.dials.Load() != 1 || p.closes.Load() != wantCloses {
				t.Fatalf("open=%v reason=%s err=%v dials=%d closes=%d", open, reason, err, p.dials.Load(), p.closes.Load())
			}
		})
	}
}
