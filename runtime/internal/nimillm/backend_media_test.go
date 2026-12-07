package nimillm

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

type fakeStreamingSpeechProvider struct{}

func (fakeStreamingSpeechProvider) StreamSynthesizeSpeech(
	_ context.Context,
	_ string,
	_ *runtimev1.SpeechSynthesizeScenarioSpec,
	_ map[string]any,
	onChunk func(SpeechStreamChunk) error,
) (*runtimev1.UsageStats, runtimev1.FinishReason, error) {
	if onChunk == nil {
		return nil, runtimev1.FinishReason_FINISH_REASON_UNSPECIFIED, errors.New("missing chunk callback")
	}
	if err := onChunk(SpeechStreamChunk{
		Sequence:     42,
		MIMEType:     "audio/mpeg",
		SampleRateHz: 24000,
		TraceID:      "trace-native-tts",
		Bytes:        []byte("native-audio"),
	}); err != nil {
		return nil, runtimev1.FinishReason_FINISH_REASON_UNSPECIFIED, err
	}
	return &runtimev1.UsageStats{OutputTokens: 7}, runtimev1.FinishReason_FINISH_REASON_STOP, nil
}

var _ StreamingSpeechProvider = fakeStreamingSpeechProvider{}

func TestSpeechStreamChunkContractCarriesNativeMetadata(t *testing.T) {
	var got SpeechStreamChunk
	usage, finish, err := fakeStreamingSpeechProvider{}.StreamSynthesizeSpeech(
		context.Background(),
		"tts-native",
		&runtimev1.SpeechSynthesizeScenarioSpec{Text: "hello"},
		map[string]any{"fixture": true},
		func(chunk SpeechStreamChunk) error {
			got = chunk
			return nil
		},
	)
	if err != nil {
		t.Fatalf("StreamSynthesizeSpeech: %v", err)
	}
	if usage.GetOutputTokens() != 7 || finish != runtimev1.FinishReason_FINISH_REASON_STOP {
		t.Fatalf("unexpected terminal metadata: usage=%v finish=%v", usage, finish)
	}
	if got.Sequence != 42 || got.MIMEType != "audio/mpeg" || got.SampleRateHz != 24000 || got.TraceID != "trace-native-tts" || string(got.Bytes) != "native-audio" {
		t.Fatalf("speech stream chunk metadata mismatch: %#v", got)
	}
}

func TestProviderEndpointPathUsesAdapterOwnedCanonicalPath(t *testing.T) {
	got := firstProviderEndpointPath([]string{"/v1/canonical"})
	if got != "/v1/canonical" {
		t.Fatalf("endpoint path = %q, want adapter-owned canonical path", got)
	}
}

func TestBackendTranscribeForwardsScenarioExtensions(t *testing.T) {
	var capturedExtensions map[string]any
	var capturedFilename string

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/v1/audio/transcriptions" {
			http.NotFound(w, r)
			return
		}
		reader, err := r.MultipartReader()
		if err != nil {
			t.Fatalf("MultipartReader: %v", err)
		}
		for {
			part, err := reader.NextPart()
			if err == io.EOF {
				break
			}
			if err != nil {
				t.Fatalf("NextPart: %v", err)
			}
			payload, err := io.ReadAll(part)
			if err != nil {
				t.Fatalf("ReadAll(%s): %v", part.FormName(), err)
			}
			if part.FormName() == "file" {
				capturedFilename = part.FileName()
				continue
			}
			if part.FormName() == "extensions" {
				if err := json.Unmarshal(payload, &capturedExtensions); err != nil {
					t.Fatalf("json.Unmarshal(extensions): %v", err)
				}
			}
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"text": "transcribed text",
		})
	}))
	defer func() { server.Close() }()

	backend := NewBackend("openai", server.URL, "", time.Second)
	scenarioExtensions := map[string]any{
		"temperature":  0.2,
		"segment_mode": "detailed",
	}

	text, _, err := backend.Transcribe(
		context.Background(),
		"openai/stt",
		&runtimev1.SpeechTranscribeScenarioSpec{
			Language: "en",
			Prompt:   "transcribe cleanly",
		},
		[]byte("audio-bytes"),
		"audio/wav",
		scenarioExtensions,
	)
	if err != nil {
		t.Fatalf("Transcribe failed: %v", err)
	}
	if text.GetText() != "transcribed text" {
		t.Fatalf("unexpected transcription text: %q", text)
	}
	if capturedFilename != "audio.wav" {
		t.Fatalf("expected transcribe upload filename to preserve audio extension, got=%q", capturedFilename)
	}
	if got := strings.TrimSpace(ValueAsString(capturedExtensions["segment_mode"])); got != "detailed" {
		t.Fatalf("expected transcription extension to be forwarded, got=%q", got)
	}
}

func TestBackendTranscribeRejectsEmptyTextByDefault(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/v1/audio/transcriptions" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"text": ""})
	}))
	defer func() { server.Close() }()

	backend := NewBackend("openai", server.URL, "", time.Second)
	_, _, err := backend.Transcribe(
		context.Background(),
		"openai/stt",
		&runtimev1.SpeechTranscribeScenarioSpec{},
		[]byte("audio-bytes"),
		"audio/wav",
		nil,
	)
	if err == nil {
		t.Fatal("expected empty transcription text to fail closed")
	}
	if status.Code(err) != codes.Internal {
		t.Fatalf("unexpected status code: %v", status.Code(err))
	}
	got, ok := grpcerr.ExtractReasonCode(err)
	if !ok || got != runtimev1.ReasonCode_AI_OUTPUT_INVALID {
		t.Fatalf("unexpected reason code: %s", got)
	}
}

func TestBackendTranscribeProbeFlagsCannotTurnEmptyTextIntoNoSpeech(t *testing.T) {
	var capturedExtensions map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/v1/audio/transcriptions" {
			http.NotFound(w, r)
			return
		}
		reader, err := r.MultipartReader()
		if err != nil {
			t.Fatalf("MultipartReader: %v", err)
		}
		for {
			part, err := reader.NextPart()
			if err == io.EOF {
				break
			}
			if err != nil {
				t.Fatalf("NextPart: %v", err)
			}
			if part.FormName() != "extensions" {
				continue
			}
			payload, err := io.ReadAll(part)
			if err != nil {
				t.Fatalf("ReadAll(extensions): %v", err)
			}
			if err := json.Unmarshal(payload, &capturedExtensions); err != nil {
				t.Fatalf("json.Unmarshal(extensions): %v", err)
			}
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"text": ""})
	}))
	defer func() { server.Close() }()

	backend := NewBackend("openai", server.URL, "", time.Second)
	text, _, err := backend.Transcribe(
		context.Background(),
		"openai/stt",
		&runtimev1.SpeechTranscribeScenarioSpec{},
		[]byte("audio-bytes"),
		"audio/wav",
		map[string]any{
			"nimi_first_run_baseline_probe": true,
			"nimi_allow_empty_transcript":   true,
		},
	)
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_OUTPUT_INVALID || text != nil {
		t.Fatalf("empty output invented no_speech: %+v err=%v", text, err)
	}
	if !ValueAsBool(capturedExtensions["nimi_allow_empty_transcript"]) {
		t.Fatalf("expected first-run allow-empty extension to be forwarded, got %#v", capturedExtensions)
	}
}

func TestGenericTranscriptionPreservesParsedFactsAndAbsentUsage(t *testing.T) {
	for _, tc := range []struct {
		name    string
		payload string
		timing  bool
		valid   bool
	}{
		{"reported language and real zero", `{"text":"  Hello,  世界!\n","language":"zh","words":[{"text":"Hello","start_seconds":0,"end_seconds":0},{"text":"世界","start_seconds":0.2,"end_seconds":0.9}]}`, true, true},
		{"language hint is not report", `{"text":"Hello."}`, false, true},
		{"explicit no speech", `{"text":"","no_speech":true}`, true, true},
		{"requested times missing", `{"text":"Hello."}`, true, false},
		{"missing start is not zero", `{"text":"Hello","words":[{"text":"Hello","end_seconds":0}]}`, true, false},
		{"missing end is not zero", `{"text":"Hello","words":[{"text":"Hello","start_seconds":0}]}`, true, false},
		{"empty is not silence", `{"text":""}`, false, false},
		{"contradictory silence", `{"text":"Hello","no_speech":true}`, false, false},
		{"invalid interval", `{"text":"Hello","words":[{"text":"Hello","start_seconds":0.2,"end_seconds":0.1}]}`, true, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				_, _ = io.WriteString(w, tc.payload)
			}))
			defer server.Close()
			backend := NewBackend("openai", server.URL, "", time.Second)
			timestamps := tc.timing
			transcript, usage, err := backend.Transcribe(
				context.Background(),
				"compat-transcribe",
				&runtimev1.SpeechTranscribeScenarioSpec{Language: "en", Timestamps: &timestamps},
				[]byte("audio-bytes"),
				"audio/wav",
				nil,
			)
			if !tc.valid {
				if err == nil || transcript != nil || usage != nil {
					t.Fatalf("invalid response published: transcript=%+v usage=%+v err=%v", transcript, usage, err)
				}
				return
			}
			if err != nil || usage != nil || transcript == nil {
				t.Fatalf("honest typed result transcript=%+v usage=%+v err=%v", transcript, usage, err)
			}
			switch tc.name {
			case "reported language and real zero":
				if transcript.GetText() != "Hello,  世界!" || transcript.GetLanguage() != "zh" || len(transcript.GetWords()) != 2 || transcript.Words[0].GetEndSeconds() != 0 || transcript.Words[1].GetEndSeconds() != 0.9 {
					t.Fatalf("parsed facts lost: %+v", transcript)
				}
			case "language hint is not report":
				if transcript.GetLanguage() != "" {
					t.Fatalf("language invented from request: %+v", transcript)
				}
			case "explicit no speech":
				if transcript.GetStatus() != runtimev1.SpeechTranscriptStatus_SPEECH_TRANSCRIPT_STATUS_NO_SPEECH || transcript.GetText() != "" || len(transcript.GetWords()) != 0 {
					t.Fatalf("explicit silence lost: %+v", transcript)
				}
			}
		})
	}
}
