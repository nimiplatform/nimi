package nimillm

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"github.com/oklog/ulid/v2"
	"golang.org/x/net/websocket"
	"google.golang.org/grpc/codes"
)

var (
	_ TranscribeDialect = (*DashScopeASRWSDialect)(nil)
	_ SpeechDialect     = (*DashScopeTTSWSDialect)(nil)
)

const (
	dashScopeInferenceWSPath         = "/api-ws/v1/inference"
	dashScopeWSDefaultReadTimeout    = 45 * time.Second
	dashScopeASRMaxAudioBytes        = 32 << 20
	dashScopeASRMaxDurationSec       = 300.0
	dashScopeASRMaxTranscriptBytes   = 1 << 20
	dashScopeASRMaxTranscriptWords   = 16384
	dashScopeASRChunkBytes           = 32 << 10
	dashScopeTTSWSDefaultAudioFormat = "mp3"
)

// ---------------------------------------------------------------------------
// Shared DashScope WebSocket inference helpers (/api-ws/v1/inference)
// ---------------------------------------------------------------------------

// @nimi-authority: definition.nimi.runtime.ai-provider.connector-plane
func resolveDashScopeInferenceWSURL(dialectID string, target DialectTarget) (string, error) {
	parsed, err := url.Parse(strings.TrimSpace(target.Endpoint))
	if err != nil || parsed == nil || strings.TrimSpace(parsed.Host) == "" || parsed.User != nil || parsed.Fragment != "" {
		return "", dialectConfigError(dialectID, "endpoint", "dashscope websocket endpoint is invalid", err)
	}
	out := *parsed
	switch strings.ToLower(strings.TrimSpace(out.Scheme)) {
	case "wss", "https":
		out.Scheme = "wss"
	case "ws", "http":
		if !target.AllowLoopback {
			return "", dialectConfigError(dialectID, "endpoint", "non-TLS dashscope websocket endpoint requires allow_loopback", ErrInvalidDialectTarget)
		}
		out.Scheme = "ws"
	default:
		return "", dialectConfigError(dialectID, "endpoint", fmt.Sprintf("unsupported dashscope websocket scheme %q", out.Scheme), ErrInvalidDialectTarget)
	}
	out.Fragment = ""
	out.RawQuery = ""
	wsPath := dashScopeInferenceWSPath
	if override := dialectQuirkValue(target.Quirks, QuirkValueWSPathOverride); override != "" {
		wsPath = override
	} else if target.Quirks != nil && strings.TrimSpace(target.Quirks.PathOverride) != "" {
		wsPath = strings.TrimSpace(target.Quirks.PathOverride)
	}
	path := strings.TrimSuffix(out.EscapedPath(), "/")
	for _, suffix := range []string{"/compatible-mode/v1", "/compatible-mode", "/v1"} {
		if strings.HasSuffix(path, suffix) {
			path = strings.TrimSuffix(path, suffix)
			break
		}
	}
	out.RawPath = strings.TrimSuffix(path, "/") + wsPath
	unescaped, err := url.PathUnescape(out.RawPath)
	if err != nil {
		return "", dialectConfigError(dialectID, "endpoint", "failed materializing dashscope websocket path", err)
	}
	out.Path = unescaped
	return out.String(), nil
}

func validateDashScopeInferenceWSURL(ctx context.Context, dialectID, targetURL string, allowLoopback bool) error {
	parsed, err := url.Parse(strings.TrimSpace(targetURL))
	if err != nil || parsed == nil || strings.TrimSpace(parsed.Host) == "" {
		return dialectConfigError(dialectID, "endpoint", "dashscope websocket URL could not be parsed", err)
	}
	switch strings.ToLower(strings.TrimSpace(parsed.Scheme)) {
	case "wss":
		parsed.Scheme = "https"
	case "ws":
		parsed.Scheme = "http"
	default:
		return dialectConfigError(dialectID, "endpoint", "dashscope websocket URL scheme must be ws or wss", ErrInvalidDialectTarget)
	}
	return validateProviderEndpointForContext(ctx, parsed.String(), allowLoopback)
}

func buildDashScopeWSConfig(dialectID, targetURL string, target DialectTarget) (*websocket.Config, error) {
	apiKey, err := requireProviderAPIKey(target.APIKey)
	if err != nil {
		return nil, err
	}
	cfg, err := websocket.NewConfig(targetURL, websocketOrigin(targetURL))
	if err != nil {
		return nil, dialectConfigError(dialectID, "endpoint", "dashscope websocket config is invalid", err)
	}
	cfg.Header = http.Header{}
	for k, v := range target.Headers {
		key := strings.TrimSpace(k)
		val := strings.TrimSpace(v)
		if key != "" && val != "" && allowProviderRequestHeader(key) {
			cfg.Header.Set(key, val)
		}
	}
	if target.Quirks != nil {
		for k, v := range target.Quirks.ExtraHeaders {
			key := strings.TrimSpace(k)
			val := strings.TrimSpace(v)
			if key != "" && val != "" && allowProviderRequestHeader(key) && cfg.Header.Get(key) == "" {
				cfg.Header.Set(key, val)
			}
		}
	}
	cfg.Header.Set("Authorization", "Bearer "+apiKey)
	return cfg, nil
}

func dashScopeWSFinishTaskPayload(taskID string) map[string]any {
	return map[string]any{
		"header": map[string]any{
			"action":    "finish-task",
			"task_id":   strings.TrimSpace(taskID),
			"streaming": "duplex",
		},
		"payload": map[string]any{"input": map[string]any{}},
	}
}

func dashScopeWSTaskFailedError(dialectID, rawCode, rawMessage string) error {
	code := aidiagnostic.SanitizeUpstreamText(rawCode, 64)
	msg := aidiagnostic.SanitizeUpstreamText(rawMessage, aidiagnostic.MaxUpstreamMessageBytes)
	if msg == "" {
		msg = "dashscope websocket task failed"
	}
	reason := runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE
	grpcCode := codes.Unavailable
	switch strings.ToLower(strings.TrimSpace(rawCode)) {
	case "invalidapikey", "invalid_api_key", "authenticationerror", "unauthorized", "accessdenied":
		reason = runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED
		grpcCode = codes.Unauthenticated
	case "invalidparameter", "invalid_parameter", "invalidrequest", "invalid_request_error":
		reason = runtimev1.ReasonCode_AI_INPUT_INVALID
		grpcCode = codes.InvalidArgument
	case "throttling", "throttling.ratequota", "rate_limit_exceeded":
		reason = runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED
		grpcCode = codes.ResourceExhausted
	case "modelnotfound", "model_not_found":
		reason = runtimev1.ReasonCode_AI_MODEL_NOT_FOUND
		grpcCode = codes.NotFound
	}
	return aidiagnostic.New(
		grpcCode,
		reason,
		aidiagnostic.ExecutionDiagnostic{
			Layer:           aidiagnostic.UpstreamOrEngine,
			Dialect:         dialectID,
			UpstreamCode:    code,
			UpstreamMessage: msg,
			Retryable:       reason == runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE || reason == runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED,
		},
		msg,
	)
}

func dashScopeWSUUIDv4() (string, error) {
	var uuid [16]byte
	if _, err := rand.Read(uuid[:]); err != nil {
		return "", grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL)
	}
	uuid[6] = uuid[6]&0x0f | 0x40
	uuid[8] = uuid[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", uuid[:4], uuid[4:6], uuid[6:8], uuid[8:10], uuid[10:]), nil
}

// ---------------------------------------------------------------------------
// 1. DashScopeASRWSDialect ("dashscope.asr_ws")
// ---------------------------------------------------------------------------

// @nimi-authority: rule.nimi.runtime.ai-provider.speech-transcription-result
// DashScopeASRWSDialect implements TranscribeDialect over DashScope's duplex
// WebSocket inference protocol (/api-ws/v1/inference) for realtime/streaming
// ASR models (qwen3-asr-flash-realtime, qwen-audio-3.0-asr-flash-streaming,
// fun-asr-realtime). Context cancellation closes the physical transport via
// context.AfterFunc so blocked writes release immediately under backpressure.
type DashScopeASRWSDialect struct{}

// NewDashScopeASRWSDialect constructs a DashScopeASRWSDialect.
func NewDashScopeASRWSDialect() *DashScopeASRWSDialect {
	return &DashScopeASRWSDialect{}
}

func (d *DashScopeASRWSDialect) ID() string         { return DialectDashScopeASRWS }
func (d *DashScopeASRWSDialect) Capability() string { return aicapabilities.AudioTranscribe }

func (d *DashScopeASRWSDialect) Surface(_ *DialectQuirks) WireSurface {
	return WireSurface{
		SupportedInputRoles: map[mediacustody.Role]MediaRoleSurface{
			mediacustody.RoleSource: {
				Role:          mediacustody.RoleSource,
				MediaKinds:    []mediacustody.MediaKind{mediacustody.MediaKindAudio},
				AcceptedMIMEs: []string{"audio/wav", "audio/x-wav", "audio/wave"},
				MinItems:      1,
				MaxItems:      1,
				MaxBytes:      dashScopeASRMaxAudioBytes,
			},
		},
		SupportedFields: map[string]bool{
			"language":                true,
			"timestamp_granularities": true,
		},
	}
}

func (d *DashScopeASRWSDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), dashScopeASRMaxAudioBytes)
}

func (d *DashScopeASRWSDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectDashScopeASRWS, status, body, hdr)
}

type dashScopeASRWSEvent struct {
	Header struct {
		TaskID       string `json:"task_id"`
		Event        string `json:"event"`
		ErrorCode    string `json:"error_code"`
		ErrorMessage string `json:"error_message"`
	} `json:"header"`
	Payload struct {
		Output struct {
			Sentence *struct {
				ID        *int64  `json:"sentence_id"`
				Text      *string `json:"text"`
				Begin     *int64  `json:"begin_time"`
				End       *int64  `json:"end_time"`
				Final     *bool   `json:"sentence_end"`
				Heartbeat bool    `json:"heartbeat"`
				Words     []struct {
					Text        string `json:"text"`
					Punctuation string `json:"punctuation"`
					Begin       *int64 `json:"begin_time"`
					End         *int64 `json:"end_time"`
				} `json:"words"`
			} `json:"sentence"`
		} `json:"output"`
		Usage *struct {
			Duration *int64 `json:"duration"`
		} `json:"usage"`
	} `json:"payload"`
}

func dashScopeASRWAVInfo(audio []byte) (uint32, float64, error) {
	if len(audio) == 0 || len(audio) > dashScopeASRMaxAudioBytes {
		return 0, 0, dialectInputError(DialectDashScopeASRWS, "audio", "finite transcription requires a nonempty mono PCM WAV of at most 300 seconds and 32 MiB", nil)
	}
	rate, dataSize, align, err := inspectFiniteMonoPCMWAV(audio)
	if err != nil {
		return 0, 0, dialectInputError(DialectDashScopeASRWS, "audio", "finite transcription requires a nonempty mono PCM WAV of at most 300 seconds and 32 MiB", err)
	}
	duration := float64(dataSize) / (float64(rate) * float64(align))
	if duration <= 0 || duration > dashScopeASRMaxDurationSec {
		return 0, 0, dialectInputError(DialectDashScopeASRWS, "audio", "finite transcription requires a nonempty mono PCM WAV of at most 300 seconds and 32 MiB", nil)
	}
	return rate, duration, nil
}

func sendDashScopeASRWSAudio(connection *websocket.Conn, audio []byte, taskID string, finish *atomic.Bool) error {
	for offset := 0; offset < len(audio); offset += dashScopeASRChunkBytes {
		end := min(offset+dashScopeASRChunkBytes, len(audio))
		if err := websocket.Message.Send(connection, audio[offset:end]); err != nil {
			return err
		}
	}
	finish.Store(true)
	return websocket.JSON.Send(connection, dashScopeWSFinishTaskPayload(taskID))
}

func readDashScopeASRWSEvent(ctx context.Context, connection *websocket.Conn, taskID string) (dashScopeASRWSEvent, error) {
	var value dashScopeASRWSEvent
	var raw []byte
	if err := websocket.Message.Receive(connection, &raw); err != nil {
		return value, dashScopeASRTransportError(ctx, err)
	}
	if err := json.Unmarshal(raw, &value); err != nil {
		return value, dialectWireDecodeError(DialectDashScopeASRWS, "frame", "dashscope.asr_ws event JSON decode failed", err)
	}
	if value.Header.TaskID != taskID {
		return value, dialectWireDecodeError(DialectDashScopeASRWS, "task_id", "dashscope.asr_ws event task_id mismatch", nil)
	}
	if value.Header.Event == "task-failed" {
		return value, dashScopeWSTaskFailedError(DialectDashScopeASRWS, value.Header.ErrorCode, value.Header.ErrorMessage)
	}
	return value, nil
}

func dashScopeASRTransportError(ctx context.Context, err error) error {
	if ctx != nil && ctx.Err() != nil {
		return ctx.Err()
	}
	return aidiagnostic.Wrap(
		codes.Unavailable,
		runtimev1.ReasonCode_AI_STREAM_BROKEN,
		aidiagnostic.ExecutionDiagnostic{
			Layer:           aidiagnostic.Transport,
			Dialect:         DialectDashScopeASRWS,
			UpstreamMessage: "finite transcription transport ended before successful completion",
			Retryable:       true,
		},
		"finite transcription transport ended before successful completion",
		err,
	)
}

func (d *DashScopeASRWSDialect) Transcribe(
	ctx context.Context,
	target DialectTarget,
	req *TranscribeRequest,
	media mediacustody.ResolvedMedia,
) (*TranscribeResponse, error) {
	surface := d.Surface(target.Quirks)
	source, err := validateTranscribeDialectInput(d.ID(), target, req, surface, media)
	if err != nil {
		return nil, err
	}
	if req.Diarize {
		return nil, dialectSurfaceError(d.ID(), "diarize", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "dashscope.asr_ws does not support speaker diarization")
	}
	if strings.TrimSpace(req.Prompt) != "" {
		return nil, dialectSurfaceError(d.ID(), "prompt", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "dashscope.asr_ws does not support prompt biasing")
	}
	audio, _, err := readDialectMediaBytes(ctx, d.ID(), media, source)
	if err != nil {
		return nil, err
	}
	sampleRate, duration, err := dashScopeASRWAVInfo(audio)
	if err != nil {
		return nil, err
	}

	targetURL, err := resolveDashScopeInferenceWSURL(d.ID(), target)
	if err != nil {
		return nil, err
	}
	if err := validateDashScopeInferenceWSURL(ctx, d.ID(), targetURL, target.AllowLoopback); err != nil {
		return nil, err
	}
	wsCfg, err := buildDashScopeWSConfig(d.ID(), targetURL, target)
	if err != nil {
		return nil, err
	}

	opCtx, cancel := context.WithTimeout(ctx, time.Duration(duration*float64(time.Second))+90*time.Second)
	defer cancel()

	connection, transport, err := dialProviderWebSocket(opCtx, wsCfg, target.AllowLoopback)
	if err != nil {
		if opCtx.Err() != nil {
			return nil, opCtx.Err()
		}
		return nil, MapProviderRequestError(err)
	}
	defer func() { _ = transport.Close() }()
	connection.MaxPayloadBytes = dashScopeASRMaxTranscriptBytes + 65536
	if deadline, ok := opCtx.Deadline(); ok {
		_ = connection.SetDeadline(deadline)
	}
	// Cancellation must close the physical transport directly so a write blocked
	// on TCP backpressure releases immediately without waiting on peer cooperation.
	stopClose := context.AfterFunc(opCtx, func() { _ = transport.Close() })
	defer stopClose()

	taskID, err := dashScopeWSUUIDv4()
	if err != nil {
		return nil, err
	}
	parameters := map[string]any{"format": "wav", "sample_rate": sampleRate}
	if lang := strings.TrimSpace(req.Language); lang != "" {
		parameters["language_hints"] = []string{lang}
	}
	start := map[string]any{
		"header":  map[string]any{"action": "run-task", "task_id": taskID, "streaming": "duplex"},
		"payload": map[string]any{"task_group": "audio", "task": "asr", "function": "recognition", "model": wireModelID(target), "parameters": parameters, "input": map[string]any{}},
	}
	if observe, _ := ctx.Value(providerDispatchObserverKey{}).(func()); observe != nil {
		observe()
	}
	startedAt := time.Now()
	if err := websocket.JSON.Send(connection, start); err != nil {
		return nil, dashScopeASRTransportError(opCtx, err)
	}
	first, err := readDashScopeASRWSEvent(opCtx, connection, taskID)
	if err != nil {
		return nil, err
	}
	if first.Header.Event != "task-started" {
		return nil, dialectWireDecodeError(d.ID(), "event", "dashscope.asr_ws expected task-started", nil)
	}

	var finishRequested atomic.Bool
	sendResult := make(chan error, 1)
	sendDone := make(chan struct{})
	go func() {
		defer close(sendDone)
		sendErr := sendDashScopeASRWSAudio(connection, audio, taskID, &finishRequested)
		sendResult <- sendErr
		if sendErr != nil {
			_ = transport.Close()
		}
	}()
	defer func() {
		_ = transport.Close()
		<-sendDone
	}()

	wantWordTimestamps := slices.ContainsFunc(req.TimestampGranularities, func(g string) bool {
		return strings.EqualFold(strings.TrimSpace(g), "word")
	})

	var (
		sentences     []string
		segments      []TranscribeSegment
		totalWords    int
		lastWordStart int64 = -1
		textBytes     int
		lastFinalID   int64 = -1
		pending             = map[int64]bool{}
		billedSeconds *int64
	)

	for {
		event, err := readDashScopeASRWSEvent(opCtx, connection, taskID)
		if err != nil {
			return nil, err
		}
		if event.Payload.Usage != nil && event.Payload.Usage.Duration != nil {
			billed := *event.Payload.Usage.Duration
			if billed < 0 {
				return nil, dialectWireDecodeError(d.ID(), "usage", "dashscope.asr_ws invalid billing duration", nil)
			}
			if billedSeconds == nil || billed > *billedSeconds {
				billedSeconds = &billed
			}
		}
		switch event.Header.Event {
		case "result-generated":
			sentence := event.Payload.Output.Sentence
			if sentence == nil {
				return nil, dialectWireDecodeError(d.ID(), "sentence", "dashscope.asr_ws result omitted sentence", nil)
			}
			if sentence.Heartbeat {
				continue
			}
			if sentence.ID == nil || *sentence.ID < 0 || sentence.Final == nil {
				return nil, dialectWireDecodeError(d.ID(), "sentence", "dashscope.asr_ws invalid sentence flags", nil)
			}
			if sentence.Text == nil {
				return nil, dialectWireDecodeError(d.ID(), "sentence", "dashscope.asr_ws sentence omitted text", nil)
			}
			sentenceText := *sentence.Text
			if !*sentence.Final {
				if strings.TrimSpace(sentenceText) != "" {
					pending[*sentence.ID] = true
					if len(pending) > dashScopeASRMaxTranscriptWords {
						return nil, dialectWireDecodeError(d.ID(), "sentence", "dashscope.asr_ws too many unfinished sentences", nil)
					}
				}
				continue
			}
			if *sentence.ID <= lastFinalID {
				return nil, dialectWireDecodeError(d.ID(), "sentence", "dashscope.asr_ws non-increasing final sentence_id", nil)
			}
			if strings.TrimSpace(sentenceText) == "" {
				if len(sentence.Words) != 0 || pending[*sentence.ID] || sentence.Begin == nil || sentence.End == nil || *sentence.Begin < 0 || *sentence.End < *sentence.Begin {
					return nil, dialectWireDecodeError(d.ID(), "sentence", "dashscope.asr_ws empty final sentence invalid", nil)
				}
				lastFinalID = *sentence.ID
				continue
			}
			lastFinalID = *sentence.ID
			delete(pending, *sentence.ID)
			textBytes += len(sentenceText) + 1
			if textBytes > dashScopeASRMaxTranscriptBytes || totalWords+len(sentence.Words) > dashScopeASRMaxTranscriptWords {
				return nil, dialectWireDecodeError(d.ID(), "transcript", "dashscope.asr_ws transcript exceeds output bounds", nil)
			}
			sentences = append(sentences, sentenceText)
			if wantWordTimestamps && len(sentence.Words) == 0 {
				return nil, dialectWireDecodeError(d.ID(), "words", "dashscope.asr_ws final sentence omitted requested word timings", nil)
			}
			seg := TranscribeSegment{
				ID:   int32(*sentence.ID),
				Text: sentenceText,
			}
			if sentence.Begin != nil && *sentence.Begin >= 0 {
				seg.StartMs = *sentence.Begin
			}
			if sentence.End != nil && *sentence.End >= seg.StartMs {
				seg.EndMs = *sentence.End
			}
			for _, word := range sentence.Words {
				wordText := word.Text + word.Punctuation
				if strings.TrimSpace(wordText) == "" {
					continue
				}
				if word.Begin == nil || word.End == nil || *word.Begin < 0 || *word.End < *word.Begin {
					return nil, dialectWireDecodeError(d.ID(), "words", "dashscope.asr_ws word timing invalid", nil)
				}
				if lastWordStart >= 0 && *word.Begin < lastWordStart {
					return nil, dialectWireDecodeError(d.ID(), "words", "dashscope.asr_ws backward word timing", nil)
				}
				lastWordStart = *word.Begin
				totalWords++
				seg.Words = append(seg.Words, TranscribeWord{
					Word:    wordText,
					StartMs: *word.Begin,
					EndMs:   *word.End,
				})
			}
			segments = append(segments, seg)

		case "task-finished":
			if !finishRequested.Load() || len(pending) != 0 {
				return nil, dialectWireDecodeError(d.ID(), "task-finished", "dashscope.asr_ws finished before input completion or with unfinished sentences", nil)
			}
			<-sendDone
			if sendErr := <-sendResult; sendErr != nil {
				return nil, dashScopeASRTransportError(opCtx, sendErr)
			}
			text := strings.TrimSpace(strings.Join(sentences, "\n"))
			if wantWordTimestamps && totalWords == 0 && text != "" {
				return nil, dialectWireDecodeError(d.ID(), "words", "dashscope.asr_ws response omitted requested word timestamps", nil)
			}
			var durationMs int64
			if billedSeconds != nil {
				durationMs = *billedSeconds * 1000
			}
			return &TranscribeResponse{
				Text:       text,
				DurationMs: durationMs,
				Segments:   segments,
				Usage:      &runtimev1.UsageStats{ComputeMs: time.Since(startedAt).Milliseconds()},
			}, nil

		default:
			return nil, dialectWireDecodeError(d.ID(), "event", fmt.Sprintf("dashscope.asr_ws unexpected task event %q", event.Header.Event), nil)
		}
	}
}

// ---------------------------------------------------------------------------
// 2. DashScopeTTSWSDialect ("dashscope.tts_ws")
// ---------------------------------------------------------------------------

// DashScopeTTSWSDialect implements SpeechDialect over DashScope's duplex
// WebSocket inference protocol (/api-ws/v1/inference) for CosyVoice
// (cosyvoice-v3-*, cosyvoice-v3.5-*) and realtime TTS models
// (qwen3-tts-flash-realtime).
type DashScopeTTSWSDialect struct{}

// NewDashScopeTTSWSDialect constructs a DashScopeTTSWSDialect.
func NewDashScopeTTSWSDialect() *DashScopeTTSWSDialect {
	return &DashScopeTTSWSDialect{}
}

func (d *DashScopeTTSWSDialect) ID() string                 { return DialectDashScopeTTSWS }
func (d *DashScopeTTSWSDialect) Capability() string         { return aicapabilities.AudioSynthesize }
func (d *DashScopeTTSWSDialect) SupportsNativeStream() bool { return true }

func (d *DashScopeTTSWSDialect) Surface(_ *DialectQuirks) WireSurface {
	return WireSurface{
		SupportedFields: map[string]bool{
			"text":           true,
			"voice_ref":      true,
			"language":       true,
			"instructions":   true,
			"audio_format":   true,
			"sample_rate_hz": true,
			"speed":          true,
			"pitch":          true,
			"volume":         true,
			"timing_mode":    true,
		},
		SupportsStreaming:         true,
		SupportsNativeAudioStream: true,
		SupportedOutputFormats:    []string{"mp3", "wav", "pcm", "opus"},
	}
}

func (d *DashScopeTTSWSDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *DashScopeTTSWSDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectDashScopeTTSWS, status, body, hdr)
}

func (d *DashScopeTTSWSDialect) buildRunTaskPayload(taskID string, target DialectTarget, req *SpeechRequest) (map[string]any, string, error) {
	format := strings.ToLower(strings.TrimSpace(req.AudioFormat))
	if format == "" {
		format = dashScopeTTSWSDefaultAudioFormat
	}
	switch format {
	case "mp3", "wav", "pcm", "opus":
	default:
		return nil, "", dialectSurfaceError(d.ID(), "audio_format", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, fmt.Sprintf("dashscope.tts_ws does not support audio_format %q", req.AudioFormat))
	}

	parameters := map[string]any{
		"text_type": "PlainText",
		"voice":     strings.TrimSpace(req.VoiceRef),
		"format":    format,
	}
	if req.SampleRateHz > 0 {
		parameters["sample_rate"] = req.SampleRateHz
	}
	if req.Volume != nil && *req.Volume > 0 {
		parameters["volume"] = *req.Volume
	}
	if req.Speed != nil && *req.Speed > 0 {
		parameters["rate"] = *req.Speed
	}
	if req.Pitch != nil && *req.Pitch > 0 {
		parameters["pitch"] = *req.Pitch
	}
	if instr := strings.TrimSpace(req.Instructions); instr != "" {
		parameters["instruction"] = instr
	}
	if lang := strings.TrimSpace(req.Language); lang != "" {
		parameters["language_hints"] = []string{lang}
	}
	if strings.EqualFold(strings.TrimSpace(req.TimingMode), "word") {
		parameters["word_timestamp_enabled"] = true
	}
	if req.Options != nil {
		if strings.EqualFold(strings.TrimSpace(req.Options["enable_ssml"]), "true") {
			parameters["enable_ssml"] = true
		}
		if rawSeed := strings.TrimSpace(req.Options["seed"]); rawSeed != "" {
			if seed, err := strconv.ParseInt(rawSeed, 10, 64); err == nil && seed > 0 {
				parameters["seed"] = seed
			}
		}
		if rawBitRate := strings.TrimSpace(req.Options["bit_rate"]); rawBitRate != "" {
			if bitRate, err := strconv.ParseInt(rawBitRate, 10, 64); err == nil && bitRate > 0 {
				parameters["bit_rate"] = bitRate
			}
		}
	}

	return map[string]any{
		"header": map[string]any{
			"action":    "run-task",
			"task_id":   taskID,
			"streaming": "duplex",
		},
		"payload": map[string]any{
			"task_group": "audio",
			"task":       "tts",
			"function":   "SpeechSynthesizer",
			"model":      wireModelID(target),
			"parameters": parameters,
			"input":      map[string]any{},
		},
	}, format, nil
}

type dashScopeTTSWSResultEnvelope struct {
	Header struct {
		TaskID       string `json:"task_id"`
		Event        string `json:"event"`
		ErrorCode    string `json:"error_code"`
		ErrorMessage string `json:"error_message"`
		RequestUUID  string `json:"request_uuid"`
	} `json:"header"`
	Payload struct {
		Output struct {
			Sentence *struct {
				Index *int `json:"index"`
				Words []struct {
					Text      string `json:"text"`
					BeginTime *int64 `json:"begin_time"`
					EndTime   *int64 `json:"end_time"`
				} `json:"words"`
			} `json:"sentence"`
		} `json:"output"`
	} `json:"payload"`
}

func dashScopeTTSWSReadTimeout(req *SpeechRequest) time.Duration {
	if req != nil && req.Options != nil {
		for _, k := range []string{"dashscope_ws_read_timeout_ms", "ws_read_timeout_ms"} {
			if raw := strings.TrimSpace(req.Options[k]); raw != "" {
				if ms, err := strconv.ParseInt(raw, 10, 64); err == nil && ms > 0 {
					timeout := time.Duration(ms) * time.Millisecond
					if timeout < time.Second {
						return time.Second
					}
					if timeout > 2*time.Minute {
						return 2 * time.Minute
					}
					return timeout
				}
			}
		}
	}
	return dashScopeWSDefaultReadTimeout
}

func receiveDashScopeTTSWSFrame(
	ctx context.Context,
	connection *websocket.Conn,
	readTimeout time.Duration,
) (*dashScopeTTSWSResultEnvelope, []byte, error) {
	if ctx != nil && ctx.Err() != nil {
		return nil, nil, ctx.Err()
	}
	_ = connection.SetReadDeadline(computeWSReadDeadline(ctx, readTimeout))
	var raw []byte
	if err := websocket.Message.Receive(connection, &raw); err != nil {
		if ctx != nil && ctx.Err() != nil {
			return nil, nil, ctx.Err()
		}
		if errors.Is(err, io.EOF) {
			return nil, nil, aidiagnostic.Wrap(
				codes.Internal,
				runtimev1.ReasonCode_AI_STREAM_BROKEN,
				aidiagnostic.ExecutionDiagnostic{
					Layer:           aidiagnostic.Transport,
					Dialect:         DialectDashScopeTTSWS,
					UpstreamMessage: "provider stream ended unexpectedly",
					Retryable:       true,
				},
				"provider stream ended unexpectedly",
				err,
			)
		}
		if isNetworkTimeout(err) {
			return nil, nil, aidiagnostic.Wrap(
				codes.DeadlineExceeded,
				runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT,
				aidiagnostic.ExecutionDiagnostic{
					Layer:           aidiagnostic.Transport,
					Dialect:         DialectDashScopeTTSWS,
					UpstreamMessage: "provider stream timed out",
					Retryable:       true,
				},
				"provider stream timed out",
				err,
			)
		}
		return nil, nil, MapProviderRequestError(err)
	}
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return nil, nil, nil
	}
	if trimmed[0] != '{' {
		return nil, append([]byte(nil), raw...), nil
	}
	var env dashScopeTTSWSResultEnvelope
	if err := json.Unmarshal(trimmed, &env); err != nil {
		return nil, nil, dialectWireDecodeError(DialectDashScopeTTSWS, "frame", "dashscope.tts_ws JSON frame decode failed", err)
	}
	return &env, nil, nil
}

func (d *DashScopeTTSWSDialect) runWebSocketTTS(
	ctx context.Context,
	target DialectTarget,
	req *SpeechRequest,
	media mediacustody.ResolvedMedia,
	onAudioChunk func(chunk []byte, mimeType string, traceID string) error,
) (string, []*runtimev1.SpeechAlignmentToken, *runtimev1.UsageStats, string, error) {
	surface := d.Surface(target.Quirks)
	text, err := validateSpeechDialectInput(d.ID(), target, req, surface, media)
	if err != nil {
		return "", nil, nil, "", err
	}
	if err := rejectUnsupportedSpeechSurfaceFields(d.ID(), surface, req); err != nil {
		return "", nil, nil, "", err
	}
	taskID := strings.ToLower(ulid.Make().String())
	runPayload, format, err := d.buildRunTaskPayload(taskID, target, req)
	if err != nil {
		return "", nil, nil, "", err
	}
	targetURL, err := resolveDashScopeInferenceWSURL(d.ID(), target)
	if err != nil {
		return "", nil, nil, "", err
	}
	if err := validateDashScopeInferenceWSURL(ctx, d.ID(), targetURL, target.AllowLoopback); err != nil {
		return "", nil, nil, "", err
	}
	wsCfg, err := buildDashScopeWSConfig(d.ID(), targetURL, target)
	if err != nil {
		return "", nil, nil, "", err
	}

	connection, transport, err := dialProviderWebSocket(ctx, wsCfg, target.AllowLoopback)
	if err != nil {
		if ctx != nil && ctx.Err() != nil {
			return "", nil, nil, "", ctx.Err()
		}
		return "", nil, nil, "", MapProviderRequestError(err)
	}
	defer func() { _ = transport.Close() }()
	if deadline, ok := ctx.Deadline(); ok {
		_ = connection.SetDeadline(deadline)
	}
	stopClose := context.AfterFunc(ctx, func() { _ = transport.Close() })
	defer stopClose()

	startedAt := time.Now()
	if observe, _ := ctx.Value(providerDispatchObserverKey{}).(func()); observe != nil {
		observe()
	}
	if err := websocket.JSON.Send(connection, runPayload); err != nil {
		if ctx != nil && ctx.Err() != nil {
			return "", nil, nil, "", ctx.Err()
		}
		return "", nil, nil, "", MapProviderRequestError(err)
	}

	readTimeout := dashScopeTTSWSReadTimeout(req)
	// Wait for task-started before sending continue-task / finish-task.
	for {
		env, binary, err := receiveDashScopeTTSWSFrame(ctx, connection, readTimeout)
		if err != nil {
			return "", nil, nil, "", err
		}
		if len(binary) > 0 {
			return "", nil, nil, "", dialectWireDecodeError(d.ID(), "frame", "dashscope.tts_ws sent binary audio before task-started", nil)
		}
		if env == nil {
			continue
		}
		switch strings.ToLower(strings.TrimSpace(env.Header.Event)) {
		case "task-started":
			goto taskStarted
		case "task-failed":
			return "", nil, nil, "", dashScopeWSTaskFailedError(d.ID(), env.Header.ErrorCode, env.Header.ErrorMessage)
		}
	}

taskStarted:
	continuePayload := map[string]any{
		"header": map[string]any{
			"action":    "continue-task",
			"task_id":   taskID,
			"streaming": "duplex",
		},
		"payload": map[string]any{
			"input": map[string]any{
				"text": strings.TrimSpace(text),
			},
		},
	}
	if err := websocket.JSON.Send(connection, continuePayload); err != nil {
		if ctx != nil && ctx.Err() != nil {
			return "", nil, nil, "", ctx.Err()
		}
		return "", nil, nil, "", MapProviderRequestError(err)
	}
	if err := websocket.JSON.Send(connection, dashScopeWSFinishTaskPayload(taskID)); err != nil {
		if ctx != nil && ctx.Err() != nil {
			return "", nil, nil, "", ctx.Err()
		}
		return "", nil, nil, "", MapProviderRequestError(err)
	}

	mimeType := speechMIMETypeForFormat(format)
	var (
		totalBytes int64
		traceID    string
		tokens     []*runtimev1.SpeechAlignmentToken
		lastStart  int64 = -1
	)
	for {
		env, binary, err := receiveDashScopeTTSWSFrame(ctx, connection, readTimeout)
		if err != nil {
			return "", nil, nil, "", err
		}
		if len(binary) > 0 {
			totalBytes += int64(len(binary))
			if totalBytes > maxDialectAudioRespBytes {
				return "", nil, nil, "", dialectWireDecodeError(d.ID(), "audio", "dashscope.tts_ws audio exceeded maximum size", nil)
			}
			if err := onAudioChunk(binary, mimeType, traceID); err != nil {
				return "", nil, nil, "", err
			}
			continue
		}
		if env == nil {
			continue
		}
		if reqUUID := strings.TrimSpace(env.Header.RequestUUID); reqUUID != "" && traceID == "" {
			traceID = reqUUID
		}
		switch strings.ToLower(strings.TrimSpace(env.Header.Event)) {
		case "result-generated":
			if env.Payload.Output.Sentence != nil && len(env.Payload.Output.Sentence.Words) > 0 {
				for _, w := range env.Payload.Output.Sentence.Words {
					if strings.TrimSpace(w.Text) == "" {
						continue
					}
					if w.BeginTime == nil || w.EndTime == nil || *w.BeginTime < 0 || *w.EndTime < *w.BeginTime {
						return "", nil, nil, "", dialectWireDecodeError(d.ID(), "alignment", "dashscope.tts_ws word timing invalid", nil)
					}
					if lastStart >= 0 && *w.BeginTime < lastStart {
						return "", nil, nil, "", dialectWireDecodeError(d.ID(), "alignment", "dashscope.tts_ws backward word timing", nil)
					}
					lastStart = *w.BeginTime
					tokens = append(tokens, &runtimev1.SpeechAlignmentToken{
						Token:   w.Text,
						StartMs: *w.BeginTime,
						EndMs:   *w.EndTime,
					})
				}
			}
		case "task-finished":
			if totalBytes == 0 {
				return "", nil, nil, "", dialectWireDecodeError(d.ID(), "audio", "dashscope.tts_ws finished with empty audio", nil)
			}
			usage := &runtimev1.UsageStats{ComputeMs: time.Since(startedAt).Milliseconds()}
			return format, tokens, usage, traceID, nil
		case "task-failed":
			return "", nil, nil, "", dashScopeWSTaskFailedError(d.ID(), env.Header.ErrorCode, env.Header.ErrorMessage)
		}
	}
}

func (d *DashScopeTTSWSDialect) Synthesize(
	ctx context.Context,
	target DialectTarget,
	req *SpeechRequest,
	media mediacustody.ResolvedMedia,
) (*SpeechArtifact, error) {
	var audioBuf bytes.Buffer
	format, tokens, usage, traceID, err := d.runWebSocketTTS(ctx, target, req, media, func(chunk []byte, _ string, _ string) error {
		audioBuf.Write(chunk)
		return nil
	})
	if err != nil {
		return nil, err
	}
	audio := audioBuf.Bytes()
	if format == "wav" {
		completed, wavErr := finishCompletedDashScopeWAV(audio)
		if wavErr != nil {
			return nil, dialectWireDecodeError(d.ID(), "audio", "dashscope.tts_ws WAV finalization failed", wavErr)
		}
		audio = completed
	}
	expectedRate := int32(0)
	if req != nil {
		expectedRate = req.SampleRateHz
	}
	mimeType, sampleRate, channels, durationMs, valErr := validateDialectSpeechAudio(ctx, d.ID(), audio, format, expectedRate)
	if valErr != nil {
		return nil, valErr
	}
	wantWordTiming := req != nil && strings.EqualFold(strings.TrimSpace(req.TimingMode), "word")
	var alignment *runtimev1.SpeechAlignment
	if wantWordTiming {
		if len(tokens) == 0 {
			return nil, dialectWireDecodeError(d.ID(), "alignment", "dashscope.tts_ws WORD timing requested but response omitted word timings", nil)
		}
		alignment = &runtimev1.SpeechAlignment{
			Unit:   runtimev1.SpeechAlignmentUnit_SPEECH_ALIGNMENT_UNIT_WORD,
			Tokens: tokens,
		}
	}
	return &SpeechArtifact{
		Bytes:           audio,
		MIMEType:        mimeType,
		SizeBytes:       int64(len(audio)),
		SampleRateHz:    sampleRate,
		Channels:        channels,
		DurationMs:      durationMs,
		SpeechAlignment: alignment,
		Usage:           usage,
		TraceID:         traceID,
	}, nil
}

func (d *DashScopeTTSWSDialect) SynthesizeStream(
	ctx context.Context,
	target DialectTarget,
	req *SpeechRequest,
	media mediacustody.ResolvedMedia,
	emit AudioChunkEmitter,
) error {
	if emit == nil {
		return dialectInputError(d.ID(), "emit", "audio chunk emitter is required", nil)
	}
	var seq uint64
	var lastMIME string
	_, _, usage, traceID, err := d.runWebSocketTTS(ctx, target, req, media, func(chunk []byte, mimeType string, chunkTraceID string) error {
		seq++
		lastMIME = mimeType
		return emit.Emit(SpeechStreamChunk{
			Sequence:     seq,
			MIMEType:     mimeType,
			SampleRateHz: req.SampleRateHz,
			TraceID:      chunkTraceID,
			Bytes:        append([]byte(nil), chunk...),
		})
	})
	if err != nil {
		return err
	}
	return emit.Emit(SpeechStreamChunk{
		Sequence:     seq + 1,
		MIMEType:     lastMIME,
		SampleRateHz: req.SampleRateHz,
		TraceID:      traceID,
		Usage:        usage,
		Finish:       true,
	})
}
