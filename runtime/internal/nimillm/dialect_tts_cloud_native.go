package nimillm

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
)

var (
	_ SpeechDialect = (*AzureSpeechTTSDialect)(nil)
	_ SpeechDialect = (*AWSPollyTTSDialect)(nil)
	_ SpeechDialect = (*GoogleCloudTTSDialect)(nil)
	_ SpeechDialect = (*GeminiTTSDialect)(nil)
	_ SpeechDialect = (*DashScopeTTSDialect)(nil)
)

// ---------------------------------------------------------------------------
// 1. AzureSpeechTTSDialect ("azure_speech.tts")
// ---------------------------------------------------------------------------

// AzureSpeechTTSDialect implements SpeechDialect for Azure Cognitive Services
// Speech API (POST /cognitiveservices/v1 with SSML body and
// Ocp-Apim-Subscription-Key authentication).
type AzureSpeechTTSDialect struct{}

// NewAzureSpeechTTSDialect constructs an AzureSpeechTTSDialect.
func NewAzureSpeechTTSDialect() *AzureSpeechTTSDialect {
	return &AzureSpeechTTSDialect{}
}

func (d *AzureSpeechTTSDialect) ID() string                 { return DialectAzureSpeechTTS }
func (d *AzureSpeechTTSDialect) Capability() string         { return aicapabilities.AudioSynthesize }
func (d *AzureSpeechTTSDialect) SupportsNativeStream() bool { return false }

func (d *AzureSpeechTTSDialect) Surface(_ *DialectQuirks) WireSurface {
	return WireSurface{
		SupportedFields: map[string]bool{
			"text":           true,
			"voice_ref":      true,
			"language":       true,
			"emotion":        true,
			"audio_format":   true,
			"sample_rate_hz": true,
		},
		SupportedOutputFormats: []string{"mp3", "wav", "opus", "pcm"},
	}
}

func (d *AzureSpeechTTSDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *AzureSpeechTTSDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectAzureSpeechTTS, status, body, hdr)
}

func resolveAzureDialectOutputFormat(format string, rate int32) (headerVal string, validateFmt string, effectiveRate int32, err error) {
	norm := strings.ToLower(strings.TrimSpace(format))
	if norm == "" {
		norm = "mp3"
	}
	if rate <= 0 {
		if norm == "ogg" || norm == "opus" || norm == "ogg_opus" {
			rate = 48000
		} else {
			rate = 24000
		}
	}
	ratePart := fmt.Sprintf("%dkhz", rate/1000)
	if rate == 22050 || rate == 44100 {
		ratePart = fmt.Sprintf("%dhz", rate)
	}
	switch norm {
	case "ogg", "opus", "ogg_opus", "audio/ogg":
		return "ogg-48khz-16bit-mono-opus", "ogg_opus", 48000, nil
	case "wav", "audio/wav":
		return "riff-" + ratePart + "-16bit-mono-pcm", "wav", rate, nil
	case "pcm", "audio/pcm":
		return "raw-" + ratePart + "-16bit-mono-pcm", "pcm", rate, nil
	case "mp3", "audio/mpeg":
		bitrate := 160
		switch rate {
		case 16000:
			bitrate = 128
		case 24000:
			bitrate = 160
		case 48000:
			bitrate = 192
		}
		return fmt.Sprintf("audio-%s-%dkbitrate-mono-mp3", ratePart, bitrate), "mp3", rate, nil
	default:
		return "", "", 0, dialectSurfaceError(
			DialectAzureSpeechTTS,
			"audio_format",
			runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
			fmt.Sprintf("azure_speech.tts does not support audio_format %q", format),
		)
	}
}

func (d *AzureSpeechTTSDialect) Synthesize(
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
	outputFmtHeader, validateFmt, effectiveRate, err := resolveAzureDialectOutputFormat(req.AudioFormat, req.SampleRateHz)
	if err != nil {
		return nil, err
	}
	language := strings.TrimSpace(FirstNonEmpty(req.Language, "en-US"))
	voiceRef := strings.TrimSpace(req.VoiceRef)
	ssml := buildAzureSSML(language, voiceRef, text, strings.TrimSpace(req.Emotion))

	targetURL, err := resolveDialectEndpointURL(d.ID(), target, "/cognitiveservices/v1")
	if err != nil {
		return nil, err
	}

	reqTarget := target
	reqTarget.Headers = cloneStringMapWithExtra(target.Headers, "X-Microsoft-OutputFormat", outputFmtHeader)
	resp, err := doDialectHTTPRequest(
		ctx,
		d,
		reqTarget,
		http.MethodPost,
		targetURL,
		"application/ssml+xml",
		"audio/*,application/octet-stream",
		"Ocp-Apim-Subscription-Key",
		strings.NewReader(ssml),
	)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()

	raw, err := readLimitedResponseBody(resp.Body, maxDialectAudioRespBytes)
	if err != nil {
		return nil, dialectWireDecodeError(d.ID(), "audio", "failed reading azure_speech.tts response body", err)
	}
	mimeType, rate, ch, durationMs, err := validateDialectSpeechAudio(ctx, d.ID(), raw, validateFmt, effectiveRate)
	if err != nil {
		return nil, err
	}
	return &SpeechArtifact{
		Bytes:        raw,
		MIMEType:     mimeType,
		SizeBytes:    int64(len(raw)),
		SampleRateHz: rate,
		Channels:     ch,
		DurationMs:   durationMs,
		TraceID:      dialectTraceID(resp.Header),
	}, nil
}

func (d *AzureSpeechTTSDialect) SynthesizeStream(
	ctx context.Context,
	target DialectTarget,
	req *SpeechRequest,
	media mediacustody.ResolvedMedia,
	emit AudioChunkEmitter,
) error {
	return emitSynthesizedSpeechChunks(ctx, d, target, req, media, emit)
}

func cloneStringMapWithExtra(src map[string]string, k, v string) map[string]string {
	out := make(map[string]string, len(src)+1)
	for key, val := range src {
		out[key] = val
	}
	if strings.TrimSpace(k) != "" && strings.TrimSpace(v) != "" {
		out[k] = v
	}
	return out
}

// ---------------------------------------------------------------------------
// 2. AWSPollyTTSDialect ("aws_polly.tts")
// ---------------------------------------------------------------------------

// AWSPollyTTSDialect implements SpeechDialect for AWS Polly (/v1/speech).
type AWSPollyTTSDialect struct{}

// NewAWSPollyTTSDialect constructs an AWSPollyTTSDialect.
func NewAWSPollyTTSDialect() *AWSPollyTTSDialect {
	return &AWSPollyTTSDialect{}
}

func (d *AWSPollyTTSDialect) ID() string                 { return DialectAWSPollyTTS }
func (d *AWSPollyTTSDialect) Capability() string         { return aicapabilities.AudioSynthesize }
func (d *AWSPollyTTSDialect) SupportsNativeStream() bool { return false }

func (d *AWSPollyTTSDialect) Surface(_ *DialectQuirks) WireSurface {
	return WireSurface{
		SupportedFields: map[string]bool{
			"text":           true,
			"voice_ref":      true,
			"language":       true,
			"audio_format":   true,
			"sample_rate_hz": true,
		},
		SupportedOutputFormats: []string{"mp3", "ogg_vorbis", "pcm"},
	}
}

func (d *AWSPollyTTSDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *AWSPollyTTSDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectAWSPollyTTS, status, body, hdr)
}

func resolvePollyDialectEngine(target DialectTarget, req *SpeechRequest) string {
	if req != nil && strings.TrimSpace(req.Options["engine"]) != "" {
		return strings.TrimSpace(req.Options["engine"])
	}
	if v := dialectQuirkValue(target.Quirks, "engine"); v != "" {
		return v
	}
	// Map canonical alias tokens without rejecting any arbitrary model ID.
	model := wireModelID(target)
	switch strings.ToLower(strings.TrimSpace(model)) {
	case "polly-standard-tts":
		return "standard"
	case "polly-neural-tts":
		return "neural"
	case "polly-long-form-tts":
		return "long-form"
	case "polly-generative-tts":
		return "generative"
	default:
		return model
	}
}

func (d *AWSPollyTTSDialect) Synthesize(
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

	outputFormat := strings.ToLower(strings.TrimSpace(req.AudioFormat))
	if outputFormat == "" {
		outputFormat = "mp3"
	}
	switch outputFormat {
	case "mp3", "audio/mpeg":
		outputFormat = "mp3"
	case "ogg", "ogg_vorbis", "audio/ogg":
		outputFormat = "ogg_vorbis"
	case "pcm", "audio/pcm":
		outputFormat = "pcm"
	default:
		return nil, dialectSurfaceError(d.ID(), "audio_format", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, fmt.Sprintf("aws_polly.tts does not support audio_format %q", req.AudioFormat))
	}

	payload := map[string]any{
		"Text":         text,
		"TextType":     "text",
		"Engine":       resolvePollyDialectEngine(target, req),
		"OutputFormat": outputFormat,
	}
	if voice := strings.TrimSpace(req.VoiceRef); voice != "" {
		payload["VoiceId"] = voice
	}
	if req.SampleRateHz > 0 {
		payload["SampleRate"] = strconv.FormatInt(int64(req.SampleRateHz), 10)
	}
	if lang := strings.TrimSpace(req.Language); lang != "" {
		payload["LanguageCode"] = lang
	}

	rawBody, err := json.Marshal(payload)
	if err != nil {
		return nil, dialectInputError(d.ID(), "request", "marshal aws_polly.tts request", err)
	}
	targetURL, err := resolveDialectEndpointURL(d.ID(), target, "/v1/speech")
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

	raw, err := readLimitedResponseBody(resp.Body, maxDialectAudioRespBytes)
	if err != nil {
		return nil, dialectWireDecodeError(d.ID(), "audio", "failed reading aws_polly.tts response body", err)
	}
	expectedRate := req.SampleRateHz
	if expectedRate <= 0 && outputFormat == "pcm" {
		expectedRate = 16000
	}
	mimeType, rate, ch, durationMs, err := validateDialectSpeechAudio(ctx, d.ID(), raw, outputFormat, expectedRate)
	if err != nil {
		return nil, err
	}
	return &SpeechArtifact{
		Bytes:        raw,
		MIMEType:     mimeType,
		SizeBytes:    int64(len(raw)),
		SampleRateHz: rate,
		Channels:     ch,
		DurationMs:   durationMs,
		TraceID:      dialectTraceID(resp.Header),
	}, nil
}

func (d *AWSPollyTTSDialect) SynthesizeStream(
	ctx context.Context,
	target DialectTarget,
	req *SpeechRequest,
	media mediacustody.ResolvedMedia,
	emit AudioChunkEmitter,
) error {
	return emitSynthesizedSpeechChunks(ctx, d, target, req, media, emit)
}

// ---------------------------------------------------------------------------
// 3. GoogleCloudTTSDialect ("google_cloud.tts")
// ---------------------------------------------------------------------------

// GoogleCloudTTSDialect implements SpeechDialect for Google Cloud Text-to-Speech
// (POST /v1/text:synthesize with JSON/base64 audioContent).
type GoogleCloudTTSDialect struct{}

// NewGoogleCloudTTSDialect constructs a GoogleCloudTTSDialect.
func NewGoogleCloudTTSDialect() *GoogleCloudTTSDialect {
	return &GoogleCloudTTSDialect{}
}

func (d *GoogleCloudTTSDialect) ID() string                 { return DialectGoogleCloudTTS }
func (d *GoogleCloudTTSDialect) Capability() string         { return aicapabilities.AudioSynthesize }
func (d *GoogleCloudTTSDialect) SupportsNativeStream() bool { return false }

func (d *GoogleCloudTTSDialect) Surface(_ *DialectQuirks) WireSurface {
	return WireSurface{
		SupportedFields: map[string]bool{
			"text":           true,
			"voice_ref":      true,
			"language":       true,
			"emotion":        true,
			"speed":          true,
			"pitch":          true,
			"volume":         true,
			"audio_format":   true,
			"sample_rate_hz": true,
		},
		SupportedOutputFormats: []string{"wav", "mp3", "opus", "pcm", "mulaw", "alaw"},
	}
}

func (d *GoogleCloudTTSDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *GoogleCloudTTSDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectGoogleCloudTTS, status, body, hdr)
}

func (d *GoogleCloudTTSDialect) Synthesize(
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

	normFmt := strings.ToLower(strings.TrimSpace(req.AudioFormat))
	if normFmt == "" {
		normFmt = strings.ToLower(strings.TrimSpace(FirstNonEmpty(dialectQuirkValue(target.Quirks, QuirkValueAudioDefaultFormat), "mp3")))
	}
	var wireEncoding, validateFmt string
	switch normFmt {
	case "wav", "audio/wav":
		wireEncoding, validateFmt = "LINEAR16", "wav"
	case "mp3", "audio/mpeg":
		wireEncoding, validateFmt = "MP3", "mp3"
	case "ogg", "opus", "ogg_opus", "audio/ogg":
		wireEncoding, validateFmt = "OGG_OPUS", "ogg_opus"
	case "pcm", "audio/pcm":
		wireEncoding, validateFmt = "PCM", "pcm"
	case "mulaw", "ulaw", "wav_mulaw", "audio/mulaw":
		wireEncoding, validateFmt = "MULAW", "mulaw"
	case "alaw", "wav_alaw", "audio/alaw":
		wireEncoding, validateFmt = "ALAW", "alaw"
	default:
		return nil, dialectSurfaceError(d.ID(), "audio_format", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, fmt.Sprintf("google_cloud.tts does not support audio_format %q", req.AudioFormat))
	}

	input := map[string]any{"text": text}
	if emotion := strings.TrimSpace(req.Emotion); emotion != "" {
		input["prompt"] = emotion
	}
	voice := map[string]any{}
	lang := strings.TrimSpace(req.Language)
	if lang == "" {
		lang = strings.TrimSpace(dialectQuirkValue(target.Quirks, "default_language"))
	}
	if lang != "" {
		voice["languageCode"] = lang
	}
	if v := strings.TrimSpace(req.VoiceRef); v != "" {
		voice["name"] = v
	}
	if !dialectQuirkFlag(target.Quirks, "omit_model_name") {
		voice["modelName"] = wireModelID(target)
	}
	audioConfig := map[string]any{
		"audioEncoding": wireEncoding,
	}
	sampleRate := req.SampleRateHz
	if sampleRate <= 0 {
		sampleRate = defaultDialectSampleRateHz(target.Quirks, 0)
	}
	if sampleRate > 0 {
		audioConfig["sampleRateHertz"] = sampleRate
	}
	if req.Speed != nil {
		audioConfig["speakingRate"] = *req.Speed
	}
	if req.Pitch != nil {
		audioConfig["pitch"] = *req.Pitch
	}
	if req.Volume != nil {
		audioConfig["volumeGainDb"] = *req.Volume
	}

	payload := map[string]any{
		"input":       input,
		"voice":       voice,
		"audioConfig": audioConfig,
	}
	targetURL, err := resolveDialectEndpointURL(d.ID(), target, "/v1/text:synthesize")
	if err != nil {
		return nil, err
	}
	var respBody struct {
		AudioContent string `json:"audioContent"`
	}
	hdr, _, err := doDialectJSONRequest(ctx, d, target, http.MethodPost, targetURL, "", payload, &respBody)
	if err != nil {
		return nil, err
	}
	if respBody.AudioContent == "" || base64.StdEncoding.DecodedLen(len(respBody.AudioContent)) > maxDialectAudioRespBytes {
		return nil, dialectWireDecodeError(d.ID(), "audioContent", "google_cloud.tts response missing valid audioContent", nil)
	}
	audio, err := base64.StdEncoding.Strict().DecodeString(respBody.AudioContent)
	if err != nil {
		return nil, dialectWireDecodeError(d.ID(), "audioContent", "google_cloud.tts audioContent base64 decode failed", err)
	}
	if (validateFmt == "mulaw" || validateFmt == "alaw") && len(audio) >= 12 && string(audio[:4]) == "RIFF" && string(audio[8:12]) == "WAVE" {
		validateFmt = "wav_" + validateFmt
	}
	mimeType, rate, ch, durationMs, err := validateDialectSpeechAudio(ctx, d.ID(), audio, validateFmt, sampleRate)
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
		TraceID:      dialectTraceID(hdr),
	}, nil
}

func (d *GoogleCloudTTSDialect) SynthesizeStream(
	ctx context.Context,
	target DialectTarget,
	req *SpeechRequest,
	media mediacustody.ResolvedMedia,
	emit AudioChunkEmitter,
) error {
	return emitSynthesizedSpeechChunks(ctx, d, target, req, media, emit)
}

// ---------------------------------------------------------------------------
// 4. GeminiTTSDialect ("gemini.tts")
// ---------------------------------------------------------------------------

// GeminiTTSDialect implements SpeechDialect for Google Gemini native TTS
// (POST /models/{model}:generateContent with responseModalities=["AUDIO"]).
type GeminiTTSDialect struct{}

// NewGeminiTTSDialect constructs a GeminiTTSDialect.
func NewGeminiTTSDialect() *GeminiTTSDialect {
	return &GeminiTTSDialect{}
}

func (d *GeminiTTSDialect) ID() string                 { return DialectGeminiTTS }
func (d *GeminiTTSDialect) Capability() string         { return aicapabilities.AudioSynthesize }
func (d *GeminiTTSDialect) SupportsNativeStream() bool { return false }

func (d *GeminiTTSDialect) Surface(_ *DialectQuirks) WireSurface {
	return WireSurface{
		SupportedFields: map[string]bool{
			"text":           true,
			"voice_ref":      true,
			"emotion":        true,
			"instructions":   true,
			"audio_format":   true,
			"sample_rate_hz": true,
		},
		SupportedOutputFormats: []string{"wav", "pcm"},
	}
}

func (d *GeminiTTSDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *GeminiTTSDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectGeminiTTS, status, body, hdr)
}

func resolveGeminiDialectGenerateContentURL(dialectID string, target DialectTarget) (string, error) {
	if target.Quirks != nil && strings.TrimSpace(target.Quirks.PathOverride) != "" {
		return resolveDialectEndpointURL(dialectID, target, strings.TrimSpace(target.Quirks.PathOverride))
	}
	base := stripDialectBaseSuffixes(target.Endpoint, target.Quirks)
	if base == "" {
		return "", dialectConfigError(dialectID, "endpoint", "endpoint is required", ErrInvalidDialectTarget)
	}
	geminiBase := resolveGeminiNativeBaseURL(base)
	if geminiBase == "" {
		geminiBase = base
	}
	model := wireModelID(target)
	return JoinURL(geminiBase, "/models/"+url.PathEscape(model)+":generateContent"), nil
}

func (d *GeminiTTSDialect) Synthesize(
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

	reqFmt := strings.ToLower(strings.TrimSpace(req.AudioFormat))
	if reqFmt != "" && reqFmt != "wav" && reqFmt != "audio/wav" && reqFmt != "pcm" && reqFmt != "audio/pcm" {
		return nil, dialectSurfaceError(d.ID(), "audio_format", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, fmt.Sprintf("gemini.tts supports wav or pcm output, got %q", req.AudioFormat))
	}

	part := map[string]any{"text": text}
	if style := strings.TrimSpace(FirstNonEmpty(req.Emotion, req.Instructions)); style != "" {
		part["speech_metadata"] = map[string]any{"style": style}
	}
	genConfig := map[string]any{
		"responseModalities": []string{"AUDIO"},
	}
	if voice := strings.TrimSpace(req.VoiceRef); voice != "" {
		genConfig["speechConfig"] = map[string]any{
			"voiceConfig": map[string]any{
				"voice": voice,
			},
		}
	}
	payload := map[string]any{
		"contents": []map[string]any{
			{"role": "user", "parts": []map[string]any{part}},
		},
		"generationConfig": genConfig,
	}

	targetURL, err := resolveGeminiDialectGenerateContentURL(d.ID(), target)
	if err != nil {
		return nil, err
	}
	var respBody map[string]any
	hdr, _, err := doDialectJSONRequest(ctx, d, target, http.MethodPost, targetURL, "x-goog-api-key", payload, &respBody)
	if err != nil {
		return nil, err
	}
	if blockErr := geminiMediaBlock(respBody); blockErr != nil {
		return nil, dialectContentBlockedError(d.ID(), "CONTENT_BLOCKED", "gemini.tts response blocked by safety or finish filter")
	}

	parts, ok := geminiCompletedCandidateParts(respBody["candidates"])
	if !ok || len(parts) == 0 {
		return nil, dialectWireDecodeError(d.ID(), "candidates", "gemini.tts response missing completed candidate audio part", nil)
	}
	var inline map[string]any
	for _, p := range parts {
		if candidate := MapField(p, "inlineData"); candidate != nil {
			if m, ok := candidate.(map[string]any); ok {
				inline = m
				break
			}
		}
	}
	if inline == nil {
		return nil, dialectWireDecodeError(d.ID(), "inlineData", "gemini.tts candidate missing inlineData audio", nil)
	}
	inlineMIME := strings.TrimSpace(ValueAsString(inline["mimeType"]))
	encoded := strings.TrimSpace(ValueAsString(inline["data"]))
	if encoded == "" || len(encoded) > maxGeminiTTSAudioBase64Bytes {
		return nil, dialectWireDecodeError(d.ID(), "inlineData", "gemini.tts inline audio data is empty or exceeds bounds", nil)
	}
	audio, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil || len(audio) == 0 {
		return nil, dialectWireDecodeError(d.ID(), "inlineData", "gemini.tts inline audio base64 decode failed", err)
	}

	validateFmt := "wav"
	expectedRate := req.SampleRateHz
	lowerMIME := strings.ToLower(inlineMIME)
	wantsPCM := reqFmt == "pcm" || reqFmt == "audio/pcm"
	if strings.HasPrefix(lowerMIME, "audio/l16") || strings.HasPrefix(lowerMIME, "audio/pcm") {
		pcmRate := expectedRate
		if pcmRate <= 0 {
			pcmRate = parseRateFromMIMEType(inlineMIME, 24000)
		}
		if wantsPCM {
			validateFmt = "pcm"
			expectedRate = pcmRate
		} else {
			if len(audio)%2 != 0 || pcmRate <= 0 {
				return nil, dialectWireDecodeError(d.ID(), "inlineData", "gemini.tts inline PCM16 audio is malformed", nil)
			}
			audio = wrapPCM16MonoAsWAV(audio, pcmRate)
			validateFmt = "wav"
			expectedRate = pcmRate
		}
	} else if lowerMIME != "" && lowerMIME != "audio/wav" && lowerMIME != "audio/x-wav" {
		return nil, dialectWireDecodeError(d.ID(), "inlineData", fmt.Sprintf("gemini.tts returned unsupported audio mime %q", inlineMIME), nil)
	}
	mimeType, rate, ch, durationMs, err := validateDialectSpeechAudio(ctx, d.ID(), audio, validateFmt, expectedRate)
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
		TraceID:      dialectTraceID(hdr),
	}, nil
}

func (d *GeminiTTSDialect) SynthesizeStream(
	ctx context.Context,
	target DialectTarget,
	req *SpeechRequest,
	media mediacustody.ResolvedMedia,
	emit AudioChunkEmitter,
) error {
	return emitSynthesizedSpeechChunks(ctx, d, target, req, media, emit)
}

func wrapPCM16MonoAsWAV(pcm []byte, sampleRateHz int32) []byte {
	const (
		channels      = uint16(1)
		bitsPerSample = uint16(16)
		blockAlign    = channels * (bitsPerSample / 8)
		headerSize    = 44
	)
	dataSize := uint32(len(pcm))
	byteRate := uint32(sampleRateHz) * uint32(blockAlign)
	out := make([]byte, headerSize+len(pcm))
	copy(out[0:4], "RIFF")
	binary.LittleEndian.PutUint32(out[4:8], 36+dataSize)
	copy(out[8:12], "WAVE")
	copy(out[12:16], "fmt ")
	binary.LittleEndian.PutUint32(out[16:20], 16)
	binary.LittleEndian.PutUint16(out[20:22], 1)
	binary.LittleEndian.PutUint16(out[22:24], channels)
	binary.LittleEndian.PutUint32(out[24:28], uint32(sampleRateHz))
	binary.LittleEndian.PutUint32(out[28:32], byteRate)
	binary.LittleEndian.PutUint16(out[32:34], blockAlign)
	binary.LittleEndian.PutUint16(out[34:36], bitsPerSample)
	copy(out[36:40], "data")
	binary.LittleEndian.PutUint32(out[40:44], dataSize)
	copy(out[44:], pcm)
	return out
}

func parseRateFromMIMEType(rawMIME string, fallback int32) int32 {
	_, params, err := mime.ParseMediaType(rawMIME)
	if err == nil {
		if rawRate := strings.TrimSpace(params["rate"]); rawRate != "" {
			if parsed, convErr := strconv.ParseInt(rawRate, 10, 32); convErr == nil && parsed > 0 {
				return int32(parsed)
			}
		}
	}
	return fallback
}

// ---------------------------------------------------------------------------
// 5. DashScopeTTSDialect ("dashscope.tts")
// ---------------------------------------------------------------------------

// DashScopeTTSDialect implements SpeechDialect for Alibaba DashScope native
// TTS (Qwen multimodal generation & CosyVoice SpeechSynthesizer via
// DialectQuirks), supporting both synchronous JSON/binary and native SSE
// streaming (X-DashScope-SSE: enable).
type DashScopeTTSDialect struct{}

// NewDashScopeTTSDialect constructs a DashScopeTTSDialect.
func NewDashScopeTTSDialect() *DashScopeTTSDialect {
	return &DashScopeTTSDialect{}
}

func (d *DashScopeTTSDialect) ID() string                 { return DialectDashScopeTTS }
func (d *DashScopeTTSDialect) Capability() string         { return aicapabilities.AudioSynthesize }
func (d *DashScopeTTSDialect) SupportsNativeStream() bool { return true }

func (d *DashScopeTTSDialect) Surface(quirks *DialectQuirks) WireSurface {
	return WireSurface{
		SupportedFields: map[string]bool{
			"text":           true,
			"voice_ref":      true,
			"language":       true,
			"emotion":        true,
			"instructions":   true,
			"audio_format":   true,
			"sample_rate_hz": true,
			"speed":          true,
			"pitch":          true,
			"volume":         true,
			"timing_mode":    d.isCosyVoiceContract(quirks),
		},
		SupportsStreaming:         true,
		SupportsNativeAudioStream: true,
		SupportedOutputFormats:    []string{"wav", "mp3", "pcm", "opus"},
	}
}

func (d *DashScopeTTSDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *DashScopeTTSDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectDashScopeTTS, status, body, hdr)
}

func (d *DashScopeTTSDialect) isCosyVoiceContract(quirks *DialectQuirks) bool {
	if strings.EqualFold(dialectQuirkValue(quirks, "tts_contract"), "cosyvoice") || dialectQuirkFlag(quirks, "cosyvoice") {
		return true
	}
	path := FirstNonEmpty(dialectQuirkValue(quirks, QuirkValueSpeechPathOverride), func() string {
		if quirks != nil {
			return quirks.PathOverride
		}
		return ""
	}())
	return strings.Contains(strings.ToLower(path), "speechsynthesizer")
}

func (d *DashScopeTTSDialect) buildPayloadAndURL(
	target DialectTarget,
	req *SpeechRequest,
	media mediacustody.ResolvedMedia,
) (string, map[string]any, string, error) {
	surface := d.Surface(target.Quirks)
	text, err := validateSpeechDialectInput(d.ID(), target, req, surface, media)
	if err != nil {
		return "", nil, "", err
	}
	if err := rejectUnsupportedSpeechSurfaceFields(d.ID(), surface, req); err != nil {
		return "", nil, "", err
	}
	format := strings.ToLower(strings.TrimSpace(req.AudioFormat))
	if format == "" {
		format = strings.ToLower(strings.TrimSpace(FirstNonEmpty(dialectQuirkValue(target.Quirks, QuirkValueAudioDefaultFormat), "wav")))
	}
	switch format {
	case "wav", "mp3", "pcm", "opus", "ogg":
	default:
		return "", nil, "", dialectSurfaceError(d.ID(), "audio_format", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, fmt.Sprintf("dashscope.tts does not support audio_format %q", req.AudioFormat))
	}

	voice := strings.TrimSpace(req.VoiceRef)
	model := wireModelID(target)
	cosy := d.isCosyVoiceContract(target.Quirks)
	defaultPath := "/api/v1/services/aigc/multimodal-generation/generation"
	if cosy {
		defaultPath = "/api/v1/services/audio/tts/SpeechSynthesizer"
	}
	if override := dialectQuirkValue(target.Quirks, QuirkValueSpeechPathOverride); override != "" {
		defaultPath = override
	}
	targetURL, err := resolveDashScopeEndpointURL(d.ID(), target, defaultPath)
	if err != nil {
		return "", nil, "", err
	}

	if cosy {
		input := map[string]any{
			"text":   text,
			"format": format,
		}
		if voice != "" {
			input["voice"] = voice
		}
		if req.SampleRateHz > 0 {
			input["sample_rate"] = req.SampleRateHz
		}
		if req.Volume != nil {
			input["volume"] = *req.Volume
		}
		if req.Speed != nil {
			input["rate"] = *req.Speed
		}
		if req.Pitch != nil {
			input["pitch"] = *req.Pitch
		}
		if instr := strings.TrimSpace(req.Instructions); instr != "" {
			input["instruction"] = instr
		}
		if lang := strings.TrimSpace(req.Language); lang != "" {
			input["language_hints"] = []string{lang}
		}
		if strings.EqualFold(strings.TrimSpace(req.TimingMode), "word") {
			input["word_timestamp_enabled"] = true
		}
		return targetURL, map[string]any{
			"model": model,
			"input": input,
		}, format, nil
	}

	params := map[string]any{
		"format": format,
	}
	if voice != "" {
		params["voice"] = voice
	}
	if lang := strings.TrimSpace(req.Language); lang != "" {
		params["language"] = lang
	}
	if emo := strings.TrimSpace(req.Emotion); emo != "" {
		params["emotion"] = emo
	}
	if req.Speed != nil {
		params["speed"] = *req.Speed
	}
	if req.Pitch != nil {
		params["pitch"] = *req.Pitch
	}
	if req.Volume != nil {
		params["volume"] = *req.Volume
	}
	if req.SampleRateHz > 0 {
		params["sample_rate"] = req.SampleRateHz
	}
	if instr := strings.TrimSpace(req.Instructions); instr != "" {
		params["instructions"] = instr
	}
	inputObj := map[string]any{
		"text": text,
	}
	if voice != "" {
		inputObj["voice"] = voice
	}
	payload := map[string]any{
		"model":        model,
		"input":        inputObj,
		"parameters":   params,
		"text":         text,
		"audio_format": format,
	}
	if req.SampleRateHz > 0 {
		payload["sample_rate_hz"] = req.SampleRateHz
	}
	return targetURL, payload, format, nil
}

type dashScopeTTSJSONEnvelope struct {
	RequestID string `json:"request_id"`
	Code      string `json:"code"`
	Message   string `json:"message"`
	Output    struct {
		Type         string `json:"type"`
		FinishReason string `json:"finish_reason"`
		Sentence     *struct {
			Index int `json:"index"`
			Words []struct {
				Text      string `json:"text"`
				BeginTime int64  `json:"begin_time"`
				EndTime   int64  `json:"end_time"`
			} `json:"words"`
		} `json:"sentence"`
		Audio struct {
			Data string `json:"data"`
			URL  string `json:"url"`
		} `json:"audio"`
	} `json:"output"`
	Usage *struct {
		InputTokens  *int64 `json:"input_tokens"`
		OutputTokens *int64 `json:"output_tokens"`
	} `json:"usage"`
}

func (e *dashScopeTTSJSONEnvelope) toUsage() *runtimev1.UsageStats {
	if e == nil || e.Usage == nil || e.Usage.InputTokens == nil || e.Usage.OutputTokens == nil {
		return nil
	}
	if *e.Usage.InputTokens < 0 || *e.Usage.OutputTokens < 0 {
		return nil
	}
	return &runtimev1.UsageStats{
		InputTokens:  *e.Usage.InputTokens,
		OutputTokens: *e.Usage.OutputTokens,
	}
}

func (d *DashScopeTTSDialect) Synthesize(
	ctx context.Context,
	target DialectTarget,
	req *SpeechRequest,
	media mediacustody.ResolvedMedia,
) (*SpeechArtifact, error) {
	targetURL, payload, format, err := d.buildPayloadAndURL(target, req, media)
	if err != nil {
		return nil, err
	}
	rawBody, err := json.Marshal(payload)
	if err != nil {
		return nil, dialectInputError(d.ID(), "request", "marshal dashscope.tts request", err)
	}
	reqTarget := target
	accept := "application/json, audio/*, application/octet-stream"
	wantWordTiming := strings.EqualFold(strings.TrimSpace(req.TimingMode), "word")
	if wantWordTiming {
		reqTarget.Headers = cloneStringMapWithExtra(target.Headers, "X-DashScope-SSE", "enable")
		accept = "text/event-stream, application/json, audio/*, application/octet-stream"
	}
	resp, err := doDialectHTTPRequest(
		ctx,
		d,
		reqTarget,
		http.MethodPost,
		targetURL,
		"application/json",
		accept,
		"",
		bytes.NewReader(rawBody),
	)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()

	traceID := dialectTraceID(resp.Header)
	ct := strings.ToLower(strings.TrimSpace(resp.Header.Get("Content-Type")))

	var (
		audio     []byte
		usage     *runtimev1.UsageStats
		alignment *runtimev1.SpeechAlignment
	)
	if strings.HasPrefix(ct, "text/event-stream") {
		limited := &io.LimitedReader{R: resp.Body, N: maxDialectAudioRespBytes*2 + 1}
		scanner := bufio.NewScanner(limited)
		scanner.Buffer(make([]byte, 8192), maxDialectSSEScanBytes)
		var (
			dataBuf   strings.Builder
			audioBuf  bytes.Buffer
			tokens    []*runtimev1.SpeechAlignmentToken
			finalURL  string
			done      bool
		)
		flushEvent := func() error {
			if dataBuf.Len() == 0 {
				return nil
			}
			rawEvent := strings.TrimSpace(dataBuf.String())
			dataBuf.Reset()
			if rawEvent == "" || rawEvent == "[DONE]" {
				return nil
			}
			var env dashScopeTTSJSONEnvelope
			if err := json.Unmarshal([]byte(rawEvent), &env); err != nil {
				return dialectWireDecodeError(d.ID(), "sse", "dashscope.tts SSE frame is not valid JSON", err)
			}
			if strings.TrimSpace(env.Code) != "" {
				return d.NormalizeError(http.StatusBadRequest, []byte(rawEvent), resp.Header)
			}
			if env.RequestID != "" && traceID == "" {
				traceID = env.RequestID
			}
			if u := env.toUsage(); u != nil {
				usage = u
			}
			if u := strings.TrimSpace(env.Output.Audio.URL); u != "" {
				finalURL = u
			}
			if b64 := strings.TrimSpace(env.Output.Audio.Data); b64 != "" {
				chunk, ok := DecodeBase64ArtifactPayload(b64)
				if !ok || len(chunk) == 0 {
					return dialectWireDecodeError(d.ID(), "audio", "dashscope.tts SSE audio chunk base64 decode failed", nil)
				}
				if audioBuf.Len()+len(chunk) > maxDialectAudioRespBytes {
					return dialectWireDecodeError(d.ID(), "audio", "dashscope.tts SSE audio exceeded maximum size", nil)
				}
				audioBuf.Write(chunk)
			}
			if env.Output.Sentence != nil && len(env.Output.Sentence.Words) > 0 {
				for _, w := range env.Output.Sentence.Words {
					if strings.TrimSpace(w.Text) == "" {
						continue
					}
					tokens = append(tokens, &runtimev1.SpeechAlignmentToken{
						Token:   w.Text,
						StartMs: w.BeginTime,
						EndMs:   w.EndTime,
					})
				}
			}
			if env.Output.FinishReason == "stop" {
				done = true
			}
			return nil
		}
		for scanner.Scan() {
			if ctx != nil && ctx.Err() != nil {
				return nil, dialectTransportError(ctx, d.ID(), ctx.Err())
			}
			line := strings.TrimSuffix(scanner.Text(), "\r")
			if line == "" {
				if err := flushEvent(); err != nil {
					return nil, err
				}
				continue
			}
			if strings.HasPrefix(line, "data:") {
				if dataBuf.Len() > 0 {
					dataBuf.WriteByte('\n')
				}
				dataBuf.WriteString(strings.TrimPrefix(strings.TrimPrefix(line, "data:"), " "))
			}
		}
		if err := scanner.Err(); err != nil {
			return nil, dialectTransportError(ctx, d.ID(), err)
		}
		if err := flushEvent(); err != nil {
			return nil, err
		}
		audio = audioBuf.Bytes()
		if len(audio) == 0 && finalURL != "" {
			downloaded, _, dlErr := downloadDialectBinaryURL(ctx, d, target, finalURL, "audio/*,application/octet-stream", maxDialectAudioRespBytes, false, "")
			if dlErr != nil {
				return nil, dlErr
			}
			audio = downloaded
		}
		if len(audio) == 0 || !done {
			return nil, dialectWireDecodeError(d.ID(), "sse", "dashscope.tts SSE stream ended without complete audio", nil)
		}
		if format == "wav" {
			if completed, wavErr := finishCompletedDashScopeWAV(audio); wavErr == nil {
				audio = completed
			}
		}
		if len(tokens) > 0 {
			alignment = &runtimev1.SpeechAlignment{
				Unit:   runtimev1.SpeechAlignmentUnit_SPEECH_ALIGNMENT_UNIT_WORD,
				Tokens: tokens,
			}
		}
	} else {
		raw, err := readLimitedResponseBody(resp.Body, maxDialectAudioRespBytes)
		if err != nil {
			return nil, dialectWireDecodeError(d.ID(), "audio", "failed reading dashscope.tts response body", err)
		}
		if strings.Contains(ct, "application/json") || (len(raw) > 0 && bytes.HasPrefix(bytes.TrimSpace(raw), []byte("{"))) {
			var env dashScopeTTSJSONEnvelope
			if err := json.Unmarshal(raw, &env); err != nil {
				return nil, dialectWireDecodeError(d.ID(), "response", "dashscope.tts returned invalid JSON response", err)
			}
			if strings.TrimSpace(env.Code) != "" {
				return nil, d.NormalizeError(http.StatusBadRequest, raw, resp.Header)
			}
			if env.RequestID != "" && traceID == "" {
				traceID = env.RequestID
			}
			usage = env.toUsage()
			if data := strings.TrimSpace(env.Output.Audio.Data); data != "" {
				decoded, ok := DecodeBase64ArtifactPayload(data)
				if !ok || len(decoded) == 0 {
					return nil, dialectWireDecodeError(d.ID(), "audio", "dashscope.tts base64 audio decode failed", nil)
				}
				audio = decoded
			} else if audioURL := strings.TrimSpace(env.Output.Audio.URL); audioURL != "" {
				downloaded, _, dlErr := downloadDialectBinaryURL(ctx, d, target, audioURL, "audio/*,application/octet-stream", maxDialectAudioRespBytes, false, "")
				if dlErr != nil {
					return nil, dlErr
				}
				audio = downloaded
			} else {
				return nil, dialectWireDecodeError(d.ID(), "audio", "dashscope.tts JSON response contained neither audio data nor url", nil)
			}
			if format == "wav" && env.Output.FinishReason == "stop" {
				if completed, wavErr := finishCompletedDashScopeWAV(audio); wavErr == nil {
					audio = completed
				}
			}
		} else {
			audio = raw
		}
	}

	mimeType, rate, ch, durationMs, err := validateDialectSpeechAudio(ctx, d.ID(), audio, format, req.SampleRateHz)
	if err != nil {
		return nil, err
	}
	return &SpeechArtifact{
		Bytes:           audio,
		MIMEType:        mimeType,
		SizeBytes:       int64(len(audio)),
		SampleRateHz:    rate,
		Channels:        ch,
		DurationMs:      durationMs,
		SpeechAlignment: alignment,
		Usage:           usage,
		TraceID:         traceID,
	}, nil
}

func (d *DashScopeTTSDialect) SynthesizeStream(
	ctx context.Context,
	target DialectTarget,
	req *SpeechRequest,
	media mediacustody.ResolvedMedia,
	emit AudioChunkEmitter,
) error {
	if emit == nil {
		return dialectInputError(d.ID(), "emit", "audio chunk emitter is required", nil)
	}
	targetURL, payload, format, err := d.buildPayloadAndURL(target, req, media)
	if err != nil {
		return err
	}
	rawBody, err := json.Marshal(payload)
	if err != nil {
		return dialectInputError(d.ID(), "request", "marshal dashscope.tts stream request", err)
	}

	streamTarget := target
	streamTarget.Headers = cloneStringMapWithExtra(target.Headers, "X-DashScope-SSE", "enable")
	resp, err := doDialectHTTPRequest(
		ctx,
		d,
		streamTarget,
		http.MethodPost,
		targetURL,
		"application/json",
		"text/event-stream, audio/*, application/octet-stream",
		"",
		bytes.NewReader(rawBody),
	)
	if err != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()

	ct := strings.ToLower(strings.TrimSpace(resp.Header.Get("Content-Type")))
	if !strings.HasPrefix(ct, "text/event-stream") {
		return streamDialectHTTPBinaryAudio(ctx, d.ID(), resp, speechMIMETypeForFormat(format), req.SampleRateHz, emit)
	}

	limited := &io.LimitedReader{R: resp.Body, N: maxDialectAudioRespBytes*2 + 1}
	scanner := bufio.NewScanner(limited)
	scanner.Buffer(make([]byte, 8192), maxDialectSSEScanBytes)

	var (
		dataBuf    strings.Builder
		seq        uint64
		totalBytes int64
		traceID    = dialectTraceID(resp.Header)
		finalUsage *runtimev1.UsageStats
		finalURL   string
		done       bool
	)
	mimeType := speechMIMETypeForFormat(format)

	flushEvent := func() error {
		if dataBuf.Len() == 0 {
			return nil
		}
		rawEvent := strings.TrimSpace(dataBuf.String())
		dataBuf.Reset()
		if rawEvent == "" || rawEvent == "[DONE]" {
			return nil
		}
		var env dashScopeTTSJSONEnvelope
		if err := json.Unmarshal([]byte(rawEvent), &env); err != nil {
			return dialectWireDecodeError(d.ID(), "sse", "dashscope.tts SSE frame is not valid JSON", err)
		}
		if strings.TrimSpace(env.Code) != "" {
			return d.NormalizeError(http.StatusBadRequest, []byte(rawEvent), resp.Header)
		}
		if env.RequestID != "" && traceID == "" {
			traceID = env.RequestID
		}
		if u := env.toUsage(); u != nil {
			finalUsage = u
		}
		if u := strings.TrimSpace(env.Output.Audio.URL); u != "" {
			finalURL = u
		}
		if b64 := strings.TrimSpace(env.Output.Audio.Data); b64 != "" {
			chunk, ok := DecodeBase64ArtifactPayload(b64)
			if !ok || len(chunk) == 0 {
				return dialectWireDecodeError(d.ID(), "audio", "dashscope.tts SSE audio chunk base64 decode failed", nil)
			}
			totalBytes += int64(len(chunk))
			if totalBytes > maxDialectAudioRespBytes {
				return dialectWireDecodeError(d.ID(), "audio", "dashscope.tts SSE audio exceeded maximum size", nil)
			}
			seq++
			if err := emit.Emit(SpeechStreamChunk{
				Sequence:     seq,
				MIMEType:     mimeType,
				SampleRateHz: req.SampleRateHz,
				TraceID:      traceID,
				Bytes:        chunk,
			}); err != nil {
				return err
			}
		}
		if env.Output.FinishReason == "stop" {
			done = true
		}
		return nil
	}

	for scanner.Scan() {
		if ctx != nil && ctx.Err() != nil {
			return dialectTransportError(ctx, d.ID(), ctx.Err())
		}
		line := strings.TrimSuffix(scanner.Text(), "\r")
		if line == "" {
			if err := flushEvent(); err != nil {
				return err
			}
			continue
		}
		if strings.HasPrefix(line, "data:") {
			if dataBuf.Len() > 0 {
				dataBuf.WriteByte('\n')
			}
			dataBuf.WriteString(strings.TrimPrefix(strings.TrimPrefix(line, "data:"), " "))
		}
	}
	if err := scanner.Err(); err != nil {
		return dialectTransportError(ctx, d.ID(), err)
	}
	if err := flushEvent(); err != nil {
		return err
	}
	if seq == 0 && finalURL != "" {
		downloaded, _, dlErr := downloadDialectBinaryURL(ctx, d, target, finalURL, "audio/*,application/octet-stream", maxDialectAudioRespBytes, false, "")
		if dlErr != nil {
			return dlErr
		}
		seq++
		if err := emit.Emit(SpeechStreamChunk{
			Sequence:     seq,
			MIMEType:     mimeType,
			SampleRateHz: req.SampleRateHz,
			TraceID:      traceID,
			Bytes:        downloaded,
			Finish:       true,
			Usage:        finalUsage,
		}); err != nil {
			return err
		}
		return nil
	}
	if seq == 0 || !done {
		return dialectWireDecodeError(d.ID(), "sse", "dashscope.tts SSE stream ended without complete audio", nil)
	}
	return emit.Emit(SpeechStreamChunk{
		Sequence:     seq + 1,
		MIMEType:     mimeType,
		SampleRateHz: req.SampleRateHz,
		TraceID:      traceID,
		Finish:       true,
		Usage:        finalUsage,
	})
}
