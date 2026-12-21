package nimillm

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"mime"
	"net/http"
	"strconv"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
)

var (
	_ SpeechDialect = (*OpenAIAudioSpeechDialect)(nil)
	_ SpeechDialect = (*OpenAIChatAudioDialect)(nil)
)

const dialectSpeechStreamChunkBytes = 32 << 10

// ---------------------------------------------------------------------------
// Shared internal helpers for cloud SpeechDialect implementations
// ---------------------------------------------------------------------------

func validateSpeechDialectInput(
	dialectID string,
	target DialectTarget,
	req *SpeechRequest,
	surface WireSurface,
	media mediacustody.ResolvedMedia,
) (string, error) {
	if err := validateDialectTarget(dialectID, target); err != nil {
		return "", err
	}
	if req == nil {
		return "", dialectInputError(dialectID, "request", "speech request is required", nil)
	}
	if strings.TrimSpace(req.Text) == "" {
		return "", dialectInputError(dialectID, "text", "speech text is required", nil)
	}
	if err := validateResolvedMediaAgainstSurface(dialectID, surface, media); err != nil {
		return "", err
	}
	return req.Text, nil
}

func rejectUnsupportedSpeechSurfaceFields(dialectID string, surface WireSurface, req *SpeechRequest) error {
	if req.Speed != nil && !surface.SupportsField("speed") {
		return dialectSurfaceError(dialectID, "speed", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, fmt.Sprintf("%s does not support speed", dialectID))
	}
	if req.Pitch != nil && !surface.SupportsField("pitch") {
		return dialectSurfaceError(dialectID, "pitch", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, fmt.Sprintf("%s does not support pitch", dialectID))
	}
	if req.Volume != nil && !surface.SupportsField("volume") {
		return dialectSurfaceError(dialectID, "volume", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, fmt.Sprintf("%s does not support volume", dialectID))
	}
	if strings.TrimSpace(req.Emotion) != "" && !surface.SupportsField("emotion") {
		return dialectSurfaceError(dialectID, "emotion", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, fmt.Sprintf("%s does not support emotion", dialectID))
	}
	if strings.TrimSpace(req.Instructions) != "" && !surface.SupportsField("instructions") {
		return dialectSurfaceError(dialectID, "instructions", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, fmt.Sprintf("%s does not support instructions", dialectID))
	}
	if strings.TrimSpace(req.TimingMode) != "" && !surface.SupportsField("timing_mode") {
		return dialectSurfaceError(dialectID, "timing_mode", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, fmt.Sprintf("%s does not support timing_mode", dialectID))
	}
	return nil
}

func speechMIMETypeForFormat(format string) string {
	switch strings.ToLower(strings.TrimSpace(format)) {
	case "mp3", "mpeg", "audio/mpeg":
		return "audio/mpeg"
	case "opus", "ogg", "ogg_opus", "ogg_vorbis", "audio/ogg", "audio/opus":
		return "audio/ogg"
	case "aac", "audio/aac":
		return "audio/aac"
	case "flac", "audio/flac":
		return "audio/flac"
	case "wav", "wav_pcm", "wav_mulaw", "wav_alaw", "audio/wav", "audio/x-wav":
		return "audio/wav"
	case "pcm", "pcm16", "linear16", "audio/pcm":
		return "audio/pcm"
	case "mulaw", "ulaw", "audio/mulaw":
		return "audio/mulaw"
	case "alaw", "audio/alaw":
		return "audio/alaw"
	default:
		return "application/octet-stream"
	}
}

func emitSynthesizedSpeechChunks(
	ctx context.Context,
	dialect SpeechDialect,
	target DialectTarget,
	req *SpeechRequest,
	media mediacustody.ResolvedMedia,
	emit AudioChunkEmitter,
) error {
	if emit == nil {
		return dialectInputError(dialect.ID(), "emit", "audio chunk emitter is required", nil)
	}
	artifact, err := dialect.Synthesize(ctx, target, req, media)
	if err != nil {
		return err
	}
	defer func() { _ = artifact.Close() }()

	data := artifact.Bytes
	if len(data) == 0 && artifact.Body != nil {
		raw, readErr := readLimitedResponseBody(artifact.Body, maxDialectAudioRespBytes)
		if readErr != nil {
			return dialectWireDecodeError(dialect.ID(), "audio", "failed reading synthesized speech body", readErr)
		}
		data = raw
	}
	if len(data) == 0 {
		return dialectWireDecodeError(dialect.ID(), "audio", "synthesized speech audio is empty", nil)
	}

	var seq uint64
	for offset := 0; offset < len(data); offset += dialectSpeechStreamChunkBytes {
		if ctx != nil && ctx.Err() != nil {
			return dialectTransportError(ctx, dialect.ID(), ctx.Err())
		}
		end := offset + dialectSpeechStreamChunkBytes
		if end > len(data) {
			end = len(data)
		}
		seq++
		isFinal := end == len(data)
		chunk := SpeechStreamChunk{
			Sequence:     seq,
			MIMEType:     artifact.MIMEType,
			SampleRateHz: artifact.SampleRateHz,
			TraceID:      artifact.TraceID,
			Bytes:        append([]byte(nil), data[offset:end]...),
			Finish:       isFinal,
		}
		if isFinal {
			chunk.Usage = artifact.Usage
		}
		if err := emit.Emit(chunk); err != nil {
			return err
		}
	}
	return nil
}

func streamDialectHTTPBinaryAudio(
	ctx context.Context,
	dialectID string,
	resp *http.Response,
	fallbackMIME string,
	sampleRateHz int32,
	emit AudioChunkEmitter,
) error {
	if emit == nil {
		return dialectInputError(dialectID, "emit", "audio chunk emitter is required", nil)
	}
	contentType := ""
	if rawCT := strings.TrimSpace(resp.Header.Get("Content-Type")); rawCT != "" {
		if parsed, _, err := mime.ParseMediaType(rawCT); err == nil {
			contentType = strings.ToLower(strings.TrimSpace(parsed))
		}
	}
	if contentType == "application/json" || strings.HasPrefix(contentType, "text/") {
		return dialectWireDecodeError(dialectID, "audio", fmt.Sprintf("unexpected non-audio content-type %q on speech stream", contentType), nil)
	}
	mimeType := contentType
	if !strings.HasPrefix(mimeType, "audio/") && mimeType != "application/ogg" {
		mimeType = FirstNonEmpty(fallbackMIME, "application/octet-stream")
	}

	traceID := dialectTraceID(resp.Header)
	buf := make([]byte, dialectSpeechStreamChunkBytes)
	var (
		seq        uint64
		totalBytes int64
	)
	for {
		if ctx != nil && ctx.Err() != nil {
			return dialectTransportError(ctx, dialectID, ctx.Err())
		}
		n, readErr := resp.Body.Read(buf)
		if n > 0 {
			totalBytes += int64(n)
			if totalBytes > maxDialectAudioRespBytes {
				return dialectWireDecodeError(dialectID, "audio", "streamed speech audio exceeded maximum size bound", nil)
			}
			seq++
			if err := emit.Emit(SpeechStreamChunk{
				Sequence:     seq,
				MIMEType:     mimeType,
				SampleRateHz: sampleRateHz,
				TraceID:      traceID,
				Bytes:        append([]byte(nil), buf[:n]...),
				Finish:       false,
			}); err != nil {
				return err
			}
		}
		if readErr == nil {
			continue
		}
		if readErr == io.EOF {
			break
		}
		return dialectTransportError(ctx, dialectID, readErr)
	}
	if seq == 0 {
		return dialectWireDecodeError(dialectID, "audio", "upstream speech stream returned no audio bytes", nil)
	}
	return emit.Emit(SpeechStreamChunk{
		Sequence:     seq + 1,
		MIMEType:     mimeType,
		SampleRateHz: sampleRateHz,
		TraceID:      traceID,
		Finish:       true,
	})
}

func defaultDialectSampleRateHz(quirks *DialectQuirks, fallback int32) int32 {
	if raw := dialectQuirkValue(quirks, QuirkValueDefaultSampleRateHz); raw != "" {
		if parsed, err := strconv.ParseInt(raw, 10, 32); err == nil && parsed > 0 {
			return int32(parsed)
		}
	}
	return fallback
}

// ---------------------------------------------------------------------------
// 1. OpenAIAudioSpeechDialect ("openai.audio_speech")
// ---------------------------------------------------------------------------

// OpenAIAudioSpeechDialect implements SpeechDialect for canonical D-02 wire
// dialect "openai.audio_speech" (POST /audio/speech) covering OpenAI,
// OpenAI-compatible gateways, Groq, Together, SiliconFlow, OpenRouter,
// StepFun, and GLM via DialectQuirks.
type OpenAIAudioSpeechDialect struct{}

// NewOpenAIAudioSpeechDialect constructs an OpenAIAudioSpeechDialect.
func NewOpenAIAudioSpeechDialect() *OpenAIAudioSpeechDialect {
	return &OpenAIAudioSpeechDialect{}
}

func (d *OpenAIAudioSpeechDialect) ID() string                 { return DialectOpenAIAudioSpeech }
func (d *OpenAIAudioSpeechDialect) Capability() string         { return aicapabilities.AudioSynthesize }
func (d *OpenAIAudioSpeechDialect) SupportsNativeStream() bool { return true }

func (d *OpenAIAudioSpeechDialect) Surface(quirks *DialectQuirks) WireSurface {
	fields := map[string]bool{
		"text":           true,
		"voice_ref":      true,
		"audio_format":   true,
		"speed":          !dialectQuirkFlag(quirks, "disable_speed"),
		"instructions":   true,
		"sample_rate_hz": true,
	}
	if dialectQuirkFlag(quirks, "send_language") {
		fields["language"] = true
	}
	return WireSurface{
		SupportedFields:           fields,
		SupportsStreaming:         true,
		SupportsNativeAudioStream: true,
		SupportedOutputFormats:    []string{"mp3", "opus", "aac", "flac", "wav", "pcm"},
	}
}

func (d *OpenAIAudioSpeechDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *OpenAIAudioSpeechDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectOpenAIAudioSpeech, status, body, hdr)
}

func normalizeOpenAISpeechFormat(raw string, quirks *DialectQuirks) (string, error) {
	chosen := strings.ToLower(strings.TrimSpace(raw))
	if chosen == "" {
		chosen = strings.ToLower(strings.TrimSpace(FirstNonEmpty(
			dialectQuirkValue(quirks, QuirkValueAudioDefaultFormat),
			dialectQuirkValue(quirks, QuirkValueResponseFormat),
			"mp3",
		)))
	}
	switch chosen {
	case "mp3", "mpeg", "audio/mpeg":
		return "mp3", nil
	case "opus", "ogg", "ogg_opus", "audio/ogg", "audio/opus":
		return "opus", nil
	case "aac", "audio/aac":
		return "aac", nil
	case "flac", "audio/flac", "audio/x-flac":
		return "flac", nil
	case "wav", "audio/wav", "audio/x-wav":
		return "wav", nil
	case "pcm", "pcm16", "linear16", "audio/pcm":
		return "pcm", nil
	default:
		return "", dialectSurfaceError(
			DialectOpenAIAudioSpeech,
			"audio_format",
			runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
			fmt.Sprintf("openai.audio_speech does not support audio_format %q", raw),
		)
	}
}

func (d *OpenAIAudioSpeechDialect) prepareRequest(
	target DialectTarget,
	req *SpeechRequest,
	media mediacustody.ResolvedMedia,
	stream bool,
) (targetURL string, payload []byte, format string, expectedRate int32, err error) {
	surface := d.Surface(target.Quirks)
	text, err := validateSpeechDialectInput(d.ID(), target, req, surface, media)
	if err != nil {
		return "", nil, "", 0, err
	}
	if err := rejectUnsupportedSpeechSurfaceFields(d.ID(), surface, req); err != nil {
		return "", nil, "", 0, err
	}
	format, err = normalizeOpenAISpeechFormat(req.AudioFormat, target.Quirks)
	if err != nil {
		return "", nil, "", 0, err
	}

	body := map[string]any{
		"model":           wireModelID(target),
		"input":           text,
		"response_format": format,
	}
	voice := strings.TrimSpace(FirstNonEmpty(req.VoiceRef, dialectQuirkValue(target.Quirks, "default_voice")))
	if voice != "" {
		body["voice"] = voice
	}
	if req.Speed != nil {
		body["speed"] = *req.Speed
	}
	if instr := strings.TrimSpace(req.Instructions); instr != "" {
		body["instructions"] = instr
	}
	provider := strings.ToLower(strings.TrimSpace(target.Provider))
	if provider == "siliconflow" || dialectQuirkFlag(target.Quirks, "send_sample_rate") {
		if req.SampleRateHz > 0 {
			body["sample_rate"] = req.SampleRateHz
		}
	}
	if provider == "together" {
		sr := req.SampleRateHz
		if sr <= 0 {
			sr = defaultDialectSampleRateHz(target.Quirks, 24000)
		}
		body["sample_rate"] = sr
		lang := strings.TrimSpace(req.Language)
		if lang == "" {
			lang = "en"
		}
		body["language"] = lang
		body["stream"] = stream
		body["alignment"] = "none"
	} else {
		if lang := strings.TrimSpace(req.Language); lang != "" && dialectQuirkFlag(target.Quirks, "send_language") {
			body["language"] = lang
		}
		if provider == "siliconflow" || dialectQuirkFlag(target.Quirks, "send_stream_flag") {
			body["stream"] = stream
		}
	}

	rawBody, err := json.Marshal(body)
	if err != nil {
		return "", nil, "", 0, dialectInputError(d.ID(), "request", "marshal openai.audio_speech request", err)
	}
	resource := FirstNonEmpty(dialectQuirkValue(target.Quirks, QuirkValueSpeechPathOverride), "/audio/speech")
	targetURL, err = resolveOpenAIDialectURL(d.ID(), target, resource)
	if err != nil {
		return "", nil, "", 0, err
	}

	expectedRate = req.SampleRateHz
	if expectedRate <= 0 && format == "pcm" {
		expectedRate = defaultDialectSampleRateHz(target.Quirks, 24000)
	}
	return targetURL, rawBody, format, expectedRate, nil
}

func (d *OpenAIAudioSpeechDialect) Synthesize(
	ctx context.Context,
	target DialectTarget,
	req *SpeechRequest,
	media mediacustody.ResolvedMedia,
) (*SpeechArtifact, error) {
	targetURL, rawBody, format, expectedRate, err := d.prepareRequest(target, req, media, false)
	if err != nil {
		return nil, err
	}
	resp, err := doDialectHTTPRequest(
		ctx,
		d,
		target,
		http.MethodPost,
		targetURL,
		"application/json",
		"audio/*,application/octet-stream",
		"",
		bytes.NewReader(rawBody),
	)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()

	audio, err := readLimitedResponseBody(resp.Body, maxDialectAudioRespBytes)
	if err != nil {
		return nil, dialectWireDecodeError(d.ID(), "audio", "failed reading openai.audio_speech response body", err)
	}
	if format == "wav" {
		if normalized, ok := normalizeFiniteStreamingWAV(audio); ok {
			audio = normalized
		}
	}
	mimeType, rate, ch, durationMs, err := validateDialectSpeechAudio(ctx, d.ID(), audio, format, expectedRate)
	if err != nil {
		return nil, err
	}
	return &SpeechArtifact{
		Bytes:        audio,
		MIMEType:     mimeType,
		SizeBytes:    int64(len(audio)),
		SampleRateHz: rate,
		Channels:     ch,
		DurationMs:   durationMs,
		TraceID:      dialectTraceID(resp.Header),
	}, nil
}

func (d *OpenAIAudioSpeechDialect) SynthesizeStream(
	ctx context.Context,
	target DialectTarget,
	req *SpeechRequest,
	media mediacustody.ResolvedMedia,
	emit AudioChunkEmitter,
) error {
	if emit == nil {
		return dialectInputError(d.ID(), "emit", "audio chunk emitter is required", nil)
	}
	targetURL, rawBody, format, expectedRate, err := d.prepareRequest(target, req, media, true)
	if err != nil {
		return err
	}
	resp, err := doDialectHTTPRequest(
		ctx,
		d,
		target,
		http.MethodPost,
		targetURL,
		"application/json",
		"audio/*,application/octet-stream",
		"",
		bytes.NewReader(rawBody),
	)
	if err != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()

	return streamDialectHTTPBinaryAudio(ctx, d.ID(), resp, speechMIMETypeForFormat(format), expectedRate, emit)
}

// ---------------------------------------------------------------------------
// 2. OpenAIChatAudioDialect ("openai.chat_audio") — MiMo /chat/completions TTS
// ---------------------------------------------------------------------------

// OpenAIChatAudioDialect implements SpeechDialect for canonical D-02 wire
// dialect "openai.chat_audio" (MiMo /chat/completions audio output).
type OpenAIChatAudioDialect struct{}

// NewOpenAIChatAudioDialect constructs an OpenAIChatAudioDialect.
func NewOpenAIChatAudioDialect() *OpenAIChatAudioDialect {
	return &OpenAIChatAudioDialect{}
}

func (d *OpenAIChatAudioDialect) ID() string                 { return DialectOpenAIChatAudio }
func (d *OpenAIChatAudioDialect) Capability() string         { return aicapabilities.AudioSynthesize }
func (d *OpenAIChatAudioDialect) SupportsNativeStream() bool { return false }

func (d *OpenAIChatAudioDialect) Surface(_ *DialectQuirks) WireSurface {
	return WireSurface{
		SupportedInputRoles: map[mediacustody.Role]MediaRoleSurface{
			mediacustody.RoleReference: {
				Role:             mediacustody.RoleReference,
				MediaKinds:       []mediacustody.MediaKind{mediacustody.MediaKindAudio},
				MaxItems:         1,
				MaxBytes:         16 << 20,
				AcceptedMIMEs:    []string{"audio/wav", "audio/x-wav", "audio/wave", "audio/mpeg", "audio/mp3"},
				AllowRemoteHTTPS: false,
			},
		},
		SupportedFields: map[string]bool{
			"text":         true,
			"voice_ref":    true,
			"language":     true,
			"emotion":      true,
			"instructions": true,
			"audio_format": true,
		},
		SupportedOutputFormats: []string{"wav", "mp3"},
	}
}

func (d *OpenAIChatAudioDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), 16<<20)
}

func (d *OpenAIChatAudioDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectOpenAIChatAudio, status, body, hdr)
}

func (d *OpenAIChatAudioDialect) Synthesize(
	ctx context.Context,
	target DialectTarget,
	req *SpeechRequest,
	media mediacustody.ResolvedMedia,
) (*SpeechArtifact, error) {
	surface := d.Surface(target.Quirks)
	text, err := validateSpeechDialectInput(d.ID(), target, req, surface, media)
	if err != nil {
		return nil, err
	}
	if err := rejectUnsupportedSpeechSurfaceFields(d.ID(), surface, req); err != nil {
		return nil, err
	}

	format := strings.ToLower(strings.TrimSpace(req.AudioFormat))
	if format == "" {
		format = "wav"
	}
	switch format {
	case "wav", "audio/wav":
		format = "wav"
	case "mp3", "audio/mpeg":
		format = "mp3"
	default:
		return nil, dialectSurfaceError(d.ID(), "audio_format", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, fmt.Sprintf("openai.chat_audio supports wav or mp3 output, got %q", req.AudioFormat))
	}

	instruction := strings.TrimSpace(req.Instructions)
	if instruction == "" {
		parts := []string{"Speak naturally and clearly."}
		if lang := strings.TrimSpace(req.Language); lang != "" {
			parts = append(parts, "Language: "+lang+".")
		}
		if emo := strings.TrimSpace(req.Emotion); emo != "" {
			parts = append(parts, "Emotion: "+emo+".")
		}
		instruction = strings.Join(parts, " ")
	}

	audioCfg := map[string]any{
		"format": format,
	}
	if refs := orderedMediaByRole(media, mediacustody.RoleReference); len(refs) > 0 {
		dataURI, err := encodeDialectMediaDataURI(ctx, d.ID(), media, refs[0], "audio/wav")
		if err != nil {
			return nil, err
		}
		audioCfg["voice"] = dataURI
	} else if voiceRef := strings.TrimSpace(req.VoiceRef); voiceRef != "" {
		if strings.HasPrefix(strings.ToLower(voiceRef), mimoVoiceRefPrefix) {
			if req.VoiceRefKind != runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_PROVIDER_VOICE_REF {
				return nil, dialectSurfaceError(d.ID(), "voice_ref", runtimev1.ReasonCode_AI_VOICE_INPUT_INVALID, "a preset cannot identify a provider voice")
			}
			workflow, payload, ok := decodeMimoProviderVoiceRef(voiceRef)
			if !ok {
				return nil, dialectSurfaceError(d.ID(), "voice_ref", runtimev1.ReasonCode_AI_VOICE_INPUT_INVALID, "invalid provider voice reference")
			}
			if workflow == "text_description" {
				instruction = payload
			} else {
				audioCfg["voice"] = payload
			}
		} else {
			audioCfg["voice"] = voiceRef
		}
	} else {
		audioCfg["voice"] = "mimo_default"
	}
	if strings.EqualFold(strings.TrimSpace(req.Options["optimize_text_preview"]), "true") {
		audioCfg["optimize_text_preview"] = true
	}

	body := map[string]any{
		"model": wireModelID(target),
		"messages": []map[string]any{
			{"role": "user", "content": instruction},
			{"role": "assistant", "content": text},
		},
		"audio": audioCfg,
	}

	resource := FirstNonEmpty(dialectQuirkValue(target.Quirks, QuirkValueSpeechPathOverride), "/chat/completions")
	targetURL, err := resolveOpenAIDialectURL(d.ID(), target, resource)
	if err != nil {
		return nil, err
	}
	var respBody map[string]any
	hdr, _, err := doDialectJSONRequest(ctx, d, target, http.MethodPost, targetURL, "", body, &respBody)
	if err != nil {
		return nil, err
	}

	audioData := strings.TrimSpace(extractMimoChatAudioData(respBody))
	payload, ok := DecodeBase64ArtifactPayload(audioData)
	if !ok || len(payload) == 0 {
		return nil, dialectWireDecodeError(d.ID(), "audio", "openai.chat_audio response did not contain valid base64 audio data", nil)
	}
	mimeType, rate, ch, durationMs, err := validateDialectSpeechAudio(ctx, d.ID(), payload, format, req.SampleRateHz)
	if err != nil {
		return nil, err
	}
	return &SpeechArtifact{
		Bytes:        payload,
		MIMEType:     mimeType,
		SizeBytes:    int64(len(payload)),
		SampleRateHz: rate,
		Channels:     ch,
		DurationMs:   durationMs,
		Usage:        reportedChatCompletionUsage(respBody),
		TraceID:      dialectTraceID(hdr),
	}, nil
}

func (d *OpenAIChatAudioDialect) SynthesizeStream(
	ctx context.Context,
	target DialectTarget,
	req *SpeechRequest,
	media mediacustody.ResolvedMedia,
	emit AudioChunkEmitter,
) error {
	return emitSynthesizedSpeechChunks(ctx, d, target, req, media, emit)
}
