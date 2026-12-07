package nimillm

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"net/http/httptest"
	"runtime"
	"strings"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"golang.org/x/net/websocket"
)

func dashScopeWSTestWAV(sampleRate uint32, durationSec int) []byte {
	dataLen := int(sampleRate) * 2 * durationSec
	out := make([]byte, 44+dataLen)
	copy(out[0:4], "RIFF")
	binary.LittleEndian.PutUint32(out[4:8], uint32(36+dataLen))
	copy(out[8:12], "WAVE")
	copy(out[12:16], "fmt ")
	binary.LittleEndian.PutUint32(out[16:20], 16)
	binary.LittleEndian.PutUint16(out[20:22], 1)
	binary.LittleEndian.PutUint16(out[22:24], 1)
	binary.LittleEndian.PutUint32(out[24:28], sampleRate)
	binary.LittleEndian.PutUint32(out[28:32], sampleRate*2)
	binary.LittleEndian.PutUint16(out[32:34], 2)
	binary.LittleEndian.PutUint16(out[34:36], 16)
	copy(out[36:40], "data")
	binary.LittleEndian.PutUint32(out[40:44], uint32(dataLen))
	return out
}

func dashScopeWSSendEvent(t *testing.T, conn *websocket.Conn, taskID, event string, payload map[string]any) {
	t.Helper()
	if payload == nil {
		payload = map[string]any{}
	}
	if err := websocket.JSON.Send(conn, map[string]any{
		"header":  map[string]any{"task_id": taskID, "event": event},
		"payload": payload,
	}); err != nil {
		t.Errorf("send ws event %s: %v", event, err)
	}
}

// Exercises DashScopeASRWSDialect against a local peer which completes the
// opening exchange, sends task-started, then applies ordinary TCP backpressure.
// Cancellation must release the actual sender and dialect without peer help
// via context.AfterFunc physical transport close.
func TestFiniteASRBackpressureCancellationReleasesTransport(t *testing.T) {
	audio := dashScopeWSTestWAV(24000, 120)
	if _, duration, err := dashScopeASRWAVInfo(audio); err != nil || duration != 120 {
		t.Fatalf("invalid fixture: %v %.2f", err, duration)
	}
	ready, release := make(chan struct{}), make(chan struct{})
	server := httptest.NewServer(websocket.Handler(func(conn *websocket.Conn) {
		defer func() { _ = conn.Close() }()
		var start map[string]any
		if err := websocket.JSON.Receive(conn, &start); err != nil {
			return
		}
		taskID := ValueAsString(MapField(start["header"], "task_id"))
		dashScopeWSSendEvent(t, conn, taskID, "task-started", nil)
		close(ready)
		<-release
	}))
	defer server.Close()
	defer close(release)

	dialect := NewDashScopeASRWSDialect()
	target := DialectTarget{
		Provider:      "dashscope",
		ModelID:       "qwen-audio-3.0-asr-flash-streaming",
		Endpoint:      server.URL,
		APIKey:        "local-fixture",
		AllowLoopback: true,
	}
	media := cloudSingleAudioMedia(mediacustody.RoleSource, "audio/wav", audio)
	ctx, cancel := context.WithCancel(cloudLoopbackCtx())
	defer cancel()

	done := make(chan error, 1)
	go func() {
		_, err := dialect.Transcribe(ctx, target, &TranscribeRequest{}, media)
		done <- err
	}()
	select {
	case <-ready:
	case err := <-done:
		t.Fatalf("never reached transport: %v", err)
	case <-time.After(3 * time.Second):
		t.Fatal("open timeout")
	}
	// Establish the concrete blocked write, not merely an arbitrary timing guess.
	blocked := false
	for until := time.Now().Add(3 * time.Second); time.Now().Before(until); {
		buf := make([]byte, 1<<20)
		stack := string(buf[:runtime.Stack(buf, true)])
		for _, goroutine := range strings.Split(stack, "\n\n") {
			if strings.Contains(goroutine, "sendDashScopeASRWSAudio") && strings.Contains(goroutine, "internal/poll") {
				blocked = true
				break
			}
		}
		if blocked {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if !blocked {
		t.Fatal("fixture did not establish blocked physical send")
	}
	cancel()
	select {
	case err := <-done:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("cancel outcome: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("cancel did not release blocked physical send")
	}
}

func TestDashScopeASRWSDialectTranscribeAndTaskFailedDiagnostic(t *testing.T) {
	audio := dashScopeWSTestWAV(16000, 1)
	media := cloudSingleAudioMedia(mediacustody.RoleSource, "audio/wav", audio)

	t.Run("success_with_words", func(t *testing.T) {
		server := httptest.NewServer(websocket.Handler(func(conn *websocket.Conn) {
			defer func() { _ = conn.Close() }()
			if conn.Request().URL.Path != "/api-ws/v1/inference" {
				t.Errorf("path = %q, want /api-ws/v1/inference", conn.Request().URL.Path)
				return
			}
			var start map[string]any
			if err := websocket.JSON.Receive(conn, &start); err != nil {
				t.Errorf("read start: %v", err)
				return
			}
			taskID := ValueAsString(MapField(start["header"], "task_id"))
			dashScopeWSSendEvent(t, conn, taskID, "task-started", nil)
			for {
				var raw []byte
				if err := websocket.Message.Receive(conn, &raw); err != nil {
					return
				}
				if bytes.HasPrefix(bytes.TrimSpace(raw), []byte("{")) && strings.Contains(string(raw), `"finish-task"`) {
					break
				}
			}
			dashScopeWSSendEvent(t, conn, taskID, "result-generated", map[string]any{
				"output": map[string]any{
					"sentence": map[string]any{
						"sentence_id":  0,
						"text":         "Hello Nimi.",
						"begin_time":   0,
						"end_time":     900,
						"sentence_end": true,
						"words": []map[string]any{
							{"text": "Hello", "begin_time": 0, "end_time": 400},
							{"text": "Nimi", "punctuation": ".", "begin_time": 450, "end_time": 900},
						},
					},
				},
				"usage": map[string]any{"duration": 1},
			})
			dashScopeWSSendEvent(t, conn, taskID, "task-finished", nil)
		}))
		defer server.Close()

		d := NewDashScopeASRWSDialect()
		resp, err := d.Transcribe(cloudLoopbackCtx(), DialectTarget{
			Provider:      "dashscope",
			ModelID:       "qwen3-asr-flash-realtime",
			Endpoint:      server.URL + "/compatible-mode/v1",
			APIKey:        "ds-key",
			AllowLoopback: true,
		}, &TranscribeRequest{
			Language:               "en",
			TimestampGranularities: []string{"word"},
		}, media)
		if err != nil {
			t.Fatalf("Transcribe failed: %v", err)
		}
		if resp.Text != "Hello Nimi." || resp.DurationMs != 1000 || len(resp.Segments) != 1 || len(resp.Segments[0].Words) != 2 {
			t.Fatalf("unexpected transcribe response: %+v", resp)
		}
		if resp.Segments[0].Words[1].Word != "Nimi." || resp.Segments[0].Words[1].EndMs != 900 {
			t.Fatalf("unexpected words: %+v", resp.Segments[0].Words)
		}
	})

	t.Run("task_failed_emits_sanitized_diagnostic", func(t *testing.T) {
		server := httptest.NewServer(websocket.Handler(func(conn *websocket.Conn) {
			defer func() { _ = conn.Close() }()
			var start map[string]any
			if err := websocket.JSON.Receive(conn, &start); err != nil {
				return
			}
			taskID := ValueAsString(MapField(start["header"], "task_id"))
			_ = websocket.JSON.Send(conn, map[string]any{
				"header": map[string]any{
					"task_id":       taskID,
					"event":         "task-failed",
					"error_code":    "InvalidApiKey",
					"error_message": "bad key sk-proj-supersecret999999",
				},
				"payload": map[string]any{},
			})
		}))
		defer server.Close()

		d := NewDashScopeASRWSDialect()
		_, err := d.Transcribe(cloudLoopbackCtx(), DialectTarget{
			Provider:      "dashscope",
			ModelID:       "fun-asr-realtime",
			Endpoint:      server.URL,
			APIKey:        "ds-key",
			AllowLoopback: true,
		}, &TranscribeRequest{}, media)
		diag, ok := aidiagnostic.FromError(err)
		if !ok || diag.ReasonCode != runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED || diag.Diagnostic.Dialect != DialectDashScopeASRWS || strings.Contains(diag.Diagnostic.UpstreamMessage, "sk-proj-") {
			t.Fatalf("expected sanitized auth diagnostic, got err=%v", err)
		}
	})
}

func TestDashScopeTTSWSDialectSynthesizeStreamAndWordAlignment(t *testing.T) {
	wavBytes := dashScopeWSTestWAV(24000, 1)

	makeServer := func(t *testing.T, includeWords bool) *httptest.Server {
		return httptest.NewServer(websocket.Handler(func(conn *websocket.Conn) {
			defer func() { _ = conn.Close() }()
			if conn.Request().URL.Path != "/api-ws/v1/inference" {
				t.Errorf("path = %q, want /api-ws/v1/inference", conn.Request().URL.Path)
				return
			}
			var runTask map[string]any
			if err := websocket.JSON.Receive(conn, &runTask); err != nil {
				t.Errorf("read run-task: %v", err)
				return
			}
			taskID := ValueAsString(MapField(runTask["header"], "task_id"))
			dashScopeWSSendEvent(t, conn, taskID, "task-started", nil)
			var contTask, finTask map[string]any
			if err := websocket.JSON.Receive(conn, &contTask); err != nil {
				t.Errorf("read continue-task: %v", err)
				return
			}
			if err := websocket.JSON.Receive(conn, &finTask); err != nil {
				t.Errorf("read finish-task: %v", err)
				return
			}
			if err := websocket.Message.Send(conn, wavBytes[:len(wavBytes)/2]); err != nil {
				t.Errorf("send audio 1: %v", err)
				return
			}
			if err := websocket.Message.Send(conn, wavBytes[len(wavBytes)/2:]); err != nil {
				t.Errorf("send audio 2: %v", err)
				return
			}
			if includeWords {
				dashScopeWSSendEvent(t, conn, taskID, "result-generated", map[string]any{
					"output": map[string]any{
						"sentence": map[string]any{
							"index": 0,
							"words": []map[string]any{
								{"text": "Hello", "begin_time": 0, "end_time": 400},
								{"text": "Nimi", "begin_time": 650, "end_time": 1050},
							},
						},
					},
				})
			}
			dashScopeWSSendEvent(t, conn, taskID, "task-finished", nil)
		}))
	}

	d := NewDashScopeTTSWSDialect()
	if !d.SupportsNativeStream() {
		t.Fatal("dashscope.tts_ws must report SupportsNativeStream=true")
	}

	srv := makeServer(t, true)
	defer srv.Close()
	target := DialectTarget{
		Provider:      "dashscope",
		ModelID:       "cosyvoice-v3-plus",
		Endpoint:      srv.URL + "/compatible-mode/v1",
		APIKey:        "ds-key",
		AllowLoopback: true,
	}

	art, err := d.Synthesize(cloudLoopbackCtx(), target, &SpeechRequest{
		Text:         "Hello Nimi.",
		VoiceRef:     "longanyang",
		AudioFormat:  "wav",
		SampleRateHz: 24000,
		TimingMode:   "word",
	}, nil)
	if err != nil {
		t.Fatalf("Synthesize WORD failed: %v", err)
	}
	if !bytes.Equal(art.Bytes, wavBytes) || art.SpeechAlignment == nil || len(art.SpeechAlignment.GetTokens()) != 2 {
		t.Fatalf("unexpected Synthesize artifact: len=%d align=%+v", len(art.Bytes), art.SpeechAlignment)
	}

	var streamed []byte
	var sawFinish bool
	if err := d.SynthesizeStream(cloudLoopbackCtx(), target, &SpeechRequest{
		Text:         "Hello Nimi.",
		VoiceRef:     "longanyang",
		AudioFormat:  "wav",
		SampleRateHz: 24000,
	}, nil, AudioChunkEmitterFunc(func(c SpeechStreamChunk) error {
		streamed = append(streamed, c.Bytes...)
		if c.Finish {
			sawFinish = true
		}
		return nil
	})); err != nil || !sawFinish || !bytes.Equal(streamed, wavBytes) {
		t.Fatalf("SynthesizeStream failed: err=%v finish=%v len=%d", err, sawFinish, len(streamed))
	}

	srvNoWords := makeServer(t, false)
	defer srvNoWords.Close()
	targetNoWords := target
	targetNoWords.Endpoint = srvNoWords.URL
	_, err = d.Synthesize(cloudLoopbackCtx(), targetNoWords, &SpeechRequest{
		Text:        "Hello Nimi.",
		VoiceRef:    "longanyang",
		AudioFormat: "wav",
		TimingMode:  "word",
	}, nil)
	if diag, ok := aidiagnostic.FromError(err); !ok || diag.Diagnostic.Layer != aidiagnostic.WireDecode {
		t.Fatalf("expected WireDecode error when WORD timing missing, got %v", err)
	}
}
