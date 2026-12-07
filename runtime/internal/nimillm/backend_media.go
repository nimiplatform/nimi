package nimillm

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"mime/multipart"
	"net/http"
	"strconv"
	"strings"
	"unicode/utf8"

	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/encoding/protojson"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
)

func transcriptionUploadFilename(mimeType string) string {
	switch strings.ToLower(strings.TrimSpace(mimeType)) {
	case "audio/wav", "audio/x-wav", "audio/wave":
		return "audio.wav"
	case "audio/aiff", "audio/x-aiff":
		return "audio.aiff"
	case "audio/mpeg", "audio/mp3":
		return "audio.mp3"
	case "audio/mp4", "audio/m4a", "audio/x-m4a":
		return "audio.m4a"
	case "audio/ogg":
		return "audio.ogg"
	case "audio/flac", "audio/x-flac":
		return "audio.flac"
	default:
		return "audio.bin"
	}
}

// Transcribe sends a speech-to-text request to a local SpeechExecutionHost.
// @nimi-authority: rule.nimi.runtime.ai-provider.speech-transcription-result
func (b *Backend) Transcribe(
	ctx context.Context,
	modelID string,
	spec *runtimev1.SpeechTranscribeScenarioSpec,
	audio []byte,
	mimeType string,
	scenarioExtensions map[string]any,
) (*runtimev1.SpeechTranscript, *runtimev1.UsageStats, error) {
	if len(audio) == 0 {
		return nil, nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}

	body := &bytes.Buffer{}
	writer := multipart.NewWriter(body)
	if err := writer.WriteField("model", modelID); err != nil {
		return nil, nil, MapProviderRequestError(err)
	}
	if strings.TrimSpace(mimeType) != "" {
		if err := writer.WriteField("mime_type", strings.TrimSpace(mimeType)); err != nil {
			return nil, nil, MapProviderRequestError(err)
		}
	}
	if spec != nil {
		if language := strings.TrimSpace(spec.GetLanguage()); language != "" {
			if err := writer.WriteField("language", language); err != nil {
				return nil, nil, MapProviderRequestError(err)
			}
		}
		if prompt := spec.GetPrompt(); prompt != "" {
			if err := writer.WriteField("prompt", prompt); err != nil {
				return nil, nil, MapProviderRequestError(err)
			}
		}
		if format := strings.TrimSpace(spec.GetResponseFormat()); format != "" {
			if err := writer.WriteField("response_format", format); err != nil {
				return nil, nil, MapProviderRequestError(err)
			}
		}
		if spec.GetTimestamps() {
			if err := writer.WriteField("timestamps", "true"); err != nil {
				return nil, nil, MapProviderRequestError(err)
			}
		}
		if spec.GetDiarization() {
			if err := writer.WriteField("diarization", "true"); err != nil {
				return nil, nil, MapProviderRequestError(err)
			}
		}
		if spec.GetSpeakerCount() > 0 {
			if err := writer.WriteField("speaker_count", strconv.FormatInt(int64(spec.GetSpeakerCount()), 10)); err != nil {
				return nil, nil, MapProviderRequestError(err)
			}
		}
		if options := scenarioExtensions; len(options) > 0 {
			raw, marshalErr := json.Marshal(options)
			if marshalErr != nil {
				return nil, nil, MapProviderRequestError(marshalErr)
			}
			if err := writer.WriteField("extensions", string(raw)); err != nil {
				return nil, nil, MapProviderRequestError(err)
			}
		}
	}
	fileWriter, err := writer.CreateFormFile("file", transcriptionUploadFilename(mimeType))
	if err != nil {
		return nil, nil, MapProviderRequestError(err)
	}
	if _, err := fileWriter.Write(audio); err != nil {
		return nil, nil, MapProviderRequestError(err)
	}
	if err := writer.Close(); err != nil {
		return nil, nil, MapProviderRequestError(err)
	}

	endpoint := b.baseURL + "/v1/audio/transcriptions"
	request, err := b.newRequest(ctx, http.MethodPost, endpoint, body)
	if err != nil {
		return nil, nil, err
	}
	request.Header.Set("Content-Type", writer.FormDataContentType())

	response, err := b.do(request)
	if err != nil {
		return nil, nil, MapProviderRequestError(err)
	}
	defer func() { _ = response.Body.Close() }()

	type transcriptionResponse struct {
		Text     string `json:"text"`
		Language string `json:"language"`
		Words    []struct {
			Text         string   `json:"text"`
			StartSeconds *float64 `json:"start_seconds"`
			EndSeconds   *float64 `json:"end_seconds"`
		} `json:"words"`
		NoSpeech    bool `json:"no_speech"`
		Diarization *struct {
			Status          string  `json:"status"`
			DurationSeconds float64 `json:"duration_seconds"`
			Intervals       []struct {
				SpeakerID    string  `json:"speaker_id"`
				StartSeconds float64 `json:"start_seconds"`
				EndSeconds   float64 `json:"end_seconds"`
			} `json:"intervals"`
		} `json:"diarization"`
	}
	var out transcriptionResponse
	if err := DecodeResponseJSON(response, &out); err != nil {
		return nil, nil, err
	}
	status := runtimev1.SpeechTranscriptStatus_SPEECH_TRANSCRIPT_STATUS_TRANSCRIBED
	if out.NoSpeech {
		status = runtimev1.SpeechTranscriptStatus_SPEECH_TRANSCRIPT_STATUS_NO_SPEECH
	}
	transcript := &runtimev1.SpeechTranscript{Status: status, Text: strings.TrimSpace(out.Text), Language: strings.TrimSpace(out.Language)}
	if out.Diarization != nil {
		state := runtimev1.SpeechDiarizationStatus_SPEECH_DIARIZATION_STATUS_UNSPECIFIED
		switch out.Diarization.Status {
		case "diarized":
			state = runtimev1.SpeechDiarizationStatus_SPEECH_DIARIZATION_STATUS_DIARIZED
		case "no_speakers":
			state = runtimev1.SpeechDiarizationStatus_SPEECH_DIARIZATION_STATUS_NO_SPEAKERS
		}
		transcript.Diarization = &runtimev1.SpeechDiarization{Status: state, DurationSeconds: out.Diarization.DurationSeconds}
		for _, value := range out.Diarization.Intervals {
			transcript.Diarization.Intervals = append(transcript.Diarization.Intervals, &runtimev1.SpeechSpeakerInterval{SpeakerId: value.SpeakerID, StartSeconds: value.StartSeconds, EndSeconds: value.EndSeconds})
		}
	}
	for _, word := range out.Words {
		if word.StartSeconds == nil || word.EndSeconds == nil {
			return nil, nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
		}
		transcript.Words = append(transcript.Words, &runtimev1.SpeechTranscriptWord{Text: word.Text, StartSeconds: *word.StartSeconds, EndSeconds: *word.EndSeconds})
	}
	if err := validateLocalSpeechTranscript(transcript, spec.GetTimestamps()); err != nil {
		return nil, nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	return transcript, nil, nil
}

const (
	maxLocalSpeechTranscriptBytes = 1 << 20
	maxLocalSpeechTranscriptWords = 16384
)

func validateLocalSpeechTranscript(result *runtimev1.SpeechTranscript, requireTiming bool) error {
	if result == nil || !utf8.ValidString(result.GetText()) || strings.TrimSpace(result.GetText()) != result.GetText() {
		return fmt.Errorf("speech transcription result is missing or invalid")
	}
	if err := validateLocalSpeechDiarization(result.GetDiarization()); err != nil {
		return err
	}
	encoded, err := protojson.Marshal(result)
	if err != nil || len(encoded) > maxLocalSpeechTranscriptBytes {
		return fmt.Errorf("speech transcription result exceeds its limit")
	}
	if result.GetStatus() == runtimev1.SpeechTranscriptStatus_SPEECH_TRANSCRIPT_STATUS_NO_SPEECH {
		if result.GetText() != "" || result.GetLanguage() != "" || len(result.GetWords()) != 0 || (result.GetDiarization() != nil && result.GetDiarization().GetStatus() != runtimev1.SpeechDiarizationStatus_SPEECH_DIARIZATION_STATUS_NO_SPEAKERS) {
			return fmt.Errorf("no-speech result contains transcription data")
		}
		return nil
	}
	if result.GetStatus() != runtimev1.SpeechTranscriptStatus_SPEECH_TRANSCRIPT_STATUS_TRANSCRIBED || result.GetText() == "" {
		return fmt.Errorf("transcribed result requires text")
	}
	if len(result.GetLanguage()) > 64 || !utf8.ValidString(result.GetLanguage()) || strings.TrimSpace(result.GetLanguage()) != result.GetLanguage() {
		return fmt.Errorf("speech transcription language is invalid")
	}
	if len(result.GetWords()) > maxLocalSpeechTranscriptWords || (requireTiming && len(result.GetWords()) == 0) {
		return fmt.Errorf("speech transcription lacks requested alignment or exceeds its limit")
	}
	previousStart := float64(0)
	for _, word := range result.GetWords() {
		if word == nil || strings.TrimSpace(word.GetText()) == "" || !utf8.ValidString(word.GetText()) ||
			math.IsNaN(word.GetStartSeconds()) || math.IsNaN(word.GetEndSeconds()) || math.IsInf(word.GetStartSeconds(), 0) || math.IsInf(word.GetEndSeconds(), 0) ||
			word.GetStartSeconds() < previousStart || word.GetEndSeconds() < word.GetStartSeconds() {
			return fmt.Errorf("speech transcription alignment is invalid")
		}
		previousStart = word.GetStartSeconds()
	}
	return nil
}

func validateLocalSpeechDiarization(result *runtimev1.SpeechDiarization) error {
	if result == nil {
		return nil
	}
	duration := result.GetDurationSeconds()
	if math.IsNaN(duration) || math.IsInf(duration, 0) || duration <= 0 || len(result.GetIntervals()) > 16384 {
		return fmt.Errorf("diarization source duration or interval bound is invalid")
	}
	if result.GetStatus() == runtimev1.SpeechDiarizationStatus_SPEECH_DIARIZATION_STATUS_NO_SPEAKERS {
		if len(result.GetIntervals()) != 0 {
			return fmt.Errorf("no-speakers result contains intervals")
		}
		return nil
	}
	if result.GetStatus() != runtimev1.SpeechDiarizationStatus_SPEECH_DIARIZATION_STATUS_DIARIZED || len(result.GetIntervals()) == 0 {
		return fmt.Errorf("diarized result requires actual intervals")
	}
	previous := float64(0)
	for _, interval := range result.GetIntervals() {
		label := interval.GetSpeakerId()
		start, end := interval.GetStartSeconds(), interval.GetEndSeconds()
		if interval == nil || label == "" || len(label) > 128 || !utf8.ValidString(label) || strings.TrimSpace(label) != label || math.IsNaN(start) || math.IsNaN(end) || math.IsInf(start, 0) || math.IsInf(end, 0) || start < previous || end <= start || end > duration {
			return fmt.Errorf("diarization interval is invalid or outside its source")
		}
		previous = start
	}
	return nil
}

// ManagedMediaImageLoadDiagnostics captures managed image execution diagnostics.
type ManagedMediaImageLoadDiagnostics struct {
	LoadDurationMs    int64
	LoadCacheHit      bool
	ResidentReused    bool
	ResidentRestarted bool
}

type SpeechReferenceAudio struct {
	IdentityAudio    []byte
	PerformanceAudio []byte
	PerformanceText  string
}

type speechSynthesisRequest struct {
	Model            string         `json:"model"`
	Input            string         `json:"input"`
	Voice            string         `json:"voice,omitempty"`
	Language         string         `json:"language,omitempty"`
	AudioFormat      string         `json:"audio_format,omitempty"`
	SampleRateHz     int32          `json:"sample_rate_hz,omitempty"`
	Speed            *float32       `json:"speed,omitempty"`
	IdentityAudio    []byte         `json:"identity_audio_base64,omitempty"`
	PerformanceAudio []byte         `json:"performance_audio_base64,omitempty"`
	PerformanceText  string         `json:"performance_text,omitempty"`
	Pitch            float32        `json:"pitch,omitempty"`
	Volume           float32        `json:"volume,omitempty"`
	Emotion          string         `json:"emotion,omitempty"`
	Extensions       map[string]any `json:"extensions,omitempty"`
}

func buildSpeechSynthesisRequest(modelID string, spec *runtimev1.SpeechSynthesizeScenarioSpec, scenarioExtensions map[string]any) (speechSynthesisRequest, string, error) {
	if spec == nil {
		return speechSynthesisRequest{}, "", grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	text := strings.TrimSpace(spec.GetText())
	requestedVoice := strings.TrimSpace(scenarioVoiceRef(spec))
	return speechSynthesisRequest{
		Model:        modelID,
		Input:        text,
		Voice:        requestedVoice,
		Language:     strings.TrimSpace(spec.GetLanguage()),
		AudioFormat:  strings.TrimSpace(spec.GetAudioFormat()),
		SampleRateHz: spec.GetSampleRateHz(),
		Speed:        spec.Speed,
		Pitch:        spec.GetPitch(),
		Volume:       spec.GetVolume(),
		Emotion:      strings.TrimSpace(spec.GetEmotion()),
		Extensions:   scenarioExtensions,
	}, text, nil
}

// SpeechArtifactBody is one successful speech response body accepted for
// incremental Runtime custody. Body has exactly one consumer and Close owner.
type SpeechArtifactBody struct {
	Body      io.ReadCloser
	MIMEType  string
	SizeBytes int64
}

// SynthesizeSpeechArtifactBody leaves a successful response open so Runtime
// can stream it directly into custody without applying the inline read limit.
func (b *Backend) SynthesizeSpeechArtifactBody(ctx context.Context, modelID string, spec *runtimev1.SpeechSynthesizeScenarioSpec, scenarioExtensions map[string]any, references ...*SpeechReferenceAudio) (*SpeechArtifactBody, *runtimev1.UsageStats, error) {
	request, _, err := buildSpeechSynthesisRequest(modelID, spec, scenarioExtensions)
	if err != nil {
		return nil, nil, err
	}
	if len(references) > 0 && references[0] != nil {
		request.IdentityAudio = references[0].IdentityAudio
		request.PerformanceAudio = references[0].PerformanceAudio
		request.PerformanceText = references[0].PerformanceText
	}
	response, err := b.postRawResponse(ctx, "/v1/audio/speech", request)
	if err != nil {
		return nil, nil, err
	}
	if response.Body == nil || response.ContentLength == 0 {
		if response.Body != nil {
			_ = response.Body.Close()
		}
		return nil, nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	mimeType := strings.TrimSpace(response.Header.Get("Content-Type"))
	if mimeType == "" {
		mimeType = "audio/wav"
	}
	sizeBytes := response.ContentLength
	if sizeBytes < 0 {
		sizeBytes = 0
	}
	return &SpeechArtifactBody{Body: response.Body, MIMEType: mimeType, SizeBytes: sizeBytes}, nil, nil
}
