package nimillm

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"github.com/google/uuid"
	"google.golang.org/grpc/codes"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
)

var (
	_ SpeechDialect = (*ElevenLabsTTSDialect)(nil)
	_ SpeechDialect = (*FishAudioTTSDialect)(nil)
	_ SpeechDialect = (*MiniMaxTTSDialect)(nil)
	_ SpeechDialect = (*OpenSpeechTTSDialect)(nil)
	_ SpeechDialect = (*MistralTTSDialect)(nil)
	_ SpeechDialect = (*XAITTSDialect)(nil)
)

// ---------------------------------------------------------------------------
// 1. ElevenLabsTTSDialect ("elevenlabs.tts")
// ---------------------------------------------------------------------------

// ElevenLabsTTSDialect implements SpeechDialect for ElevenLabs TTS
// (POST /v1/text-to-speech/{voice_id} and /stream with xi-api-key header).
type ElevenLabsTTSDialect struct{}

// NewElevenLabsTTSDialect constructs an ElevenLabsTTSDialect.
func NewElevenLabsTTSDialect() *ElevenLabsTTSDialect {
	return &ElevenLabsTTSDialect{}
}

func (d *ElevenLabsTTSDialect) ID() string                 { return DialectElevenLabsTTS }
func (d *ElevenLabsTTSDialect) Capability() string         { return aicapabilities.AudioSynthesize }
func (d *ElevenLabsTTSDialect) SupportsNativeStream() bool { return true }

func (d *ElevenLabsTTSDialect) Surface(_ *DialectQuirks) WireSurface {
	return WireSurface{
		SupportedFields: map[string]bool{
			"text":           true,
			"voice_ref":      true,
			"language":       true,
			"speed":          true,
			"audio_format":   true,
			"sample_rate_hz": true,
		},
		SupportsStreaming:         true,
		SupportsNativeAudioStream: true,
		SupportedOutputFormats:    []string{"mp3", "opus", "pcm", "wav", "mulaw", "alaw"},
	}
}

func (d *ElevenLabsTTSDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *ElevenLabsTTSDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectElevenLabsTTS, status, body, hdr)
}

func resolveElevenLabsDialectOutputFormat(format string, rate int32) (wireFmt string, validateFmt string, effectiveRate int32, err error) {
	norm := strings.ToLower(strings.TrimSpace(format))
	if norm == "" {
		norm = "mp3"
	}
	if rate <= 0 {
		switch norm {
		case "ogg", "opus", "ogg_opus", "audio/ogg":
			rate = 48000
		case "mulaw", "ulaw", "alaw":
			rate = 8000
		default:
			rate = 44100
		}
	}
	switch norm {
	case "mp3", "mpeg", "audio/mpeg":
		switch rate {
		case 22050:
			return "mp3_22050_32", "mp3", 22050, nil
		case 24000:
			return "mp3_24000_48", "mp3", 24000, nil
		case 44100:
			return "mp3_44100_128", "mp3", 44100, nil
		}
	case "ogg", "opus", "ogg_opus", "audio/ogg", "audio/opus":
		if rate == 48000 {
			return "opus_48000_128", "ogg_opus", 48000, nil
		}
	case "pcm", "audio/pcm", "wav", "audio/wav":
		codec := "pcm"
		if norm == "wav" || norm == "audio/wav" {
			codec = "wav"
		}
		switch rate {
		case 8000, 16000, 22050, 24000, 32000, 44100, 48000:
			return fmt.Sprintf("%s_%d", codec, rate), codec, rate, nil
		}
	case "mulaw", "ulaw", "audio/mulaw":
		if rate == 8000 {
			return "ulaw_8000", "mulaw", 8000, nil
		}
	case "alaw", "audio/alaw":
		if rate == 8000 {
			return "alaw_8000", "alaw", 8000, nil
		}
	}
	return "", "", 0, dialectSurfaceError(
		DialectElevenLabsTTS,
		"audio_format",
		runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
		fmt.Sprintf("elevenlabs.tts does not support format %q at sample_rate_hz=%d", format, rate),
	)
}

func (d *ElevenLabsTTSDialect) prepareRequest(
	target DialectTarget,
	req *SpeechRequest,
	media mediacustody.ResolvedMedia,
	stream bool,
) (targetURL string, rawBody []byte, validateFmt string, effectiveRate int32, err error) {
	surface := d.Surface(target.Quirks)
	text, err := validateSpeechDialectInput(d.ID(), target, req, surface, media)
	if err != nil {
		return "", nil, "", 0, err
	}
	if err := rejectUnsupportedSpeechSurfaceFields(d.ID(), surface, req); err != nil {
		return "", nil, "", 0, err
	}
	wireFmt, validateFmt, effectiveRate, err := resolveElevenLabsDialectOutputFormat(req.AudioFormat, req.SampleRateHz)
	if err != nil {
		return "", nil, "", 0, err
	}
	voiceID := strings.TrimSpace(req.VoiceRef)
	if voiceID == "" {
		voiceID = "21m00Tcm4TlvDq8ikWAM"
	}
	voiceSettings := map[string]any{
		"stability":        0.5,
		"similarity_boost": 0.75,
	}
	if req.Speed != nil {
		voiceSettings["speed"] = *req.Speed
	}
	for _, optKey := range []string{"stability", "similarity_boost", "style"} {
		if raw := strings.TrimSpace(req.Options[optKey]); raw != "" {
			if parsed, convErr := strconv.ParseFloat(raw, 64); convErr == nil {
				voiceSettings[optKey] = parsed
			}
		}
	}
	if strings.EqualFold(strings.TrimSpace(req.Options["use_speaker_boost"]), "true") {
		voiceSettings["use_speaker_boost"] = true
	}

	payload := map[string]any{
		"model_id":       wireModelID(target),
		"text":           text,
		"voice_settings": voiceSettings,
	}
	if lang := strings.TrimSpace(req.Language); lang != "" {
		payload["language_code"] = lang
	}
	rawBody, err = json.Marshal(payload)
	if err != nil {
		return "", nil, "", 0, dialectInputError(d.ID(), "request", "marshal elevenlabs.tts request", err)
	}
	path := "/v1/text-to-speech/" + url.PathEscape(voiceID)
	if stream {
		path += "/stream"
	}
	targetURL, err = resolveDialectEndpointURL(d.ID(), target, path)
	if err != nil {
		return "", nil, "", 0, err
	}
	targetURL, err = appendQueryParam(targetURL, "output_format", wireFmt)
	if err != nil {
		return "", nil, "", 0, dialectConfigError(d.ID(), "endpoint", "append elevenlabs output_format query param", err)
	}
	return targetURL, rawBody, validateFmt, effectiveRate, nil
}

func (d *ElevenLabsTTSDialect) Synthesize(
	ctx context.Context,
	target DialectTarget,
	req *SpeechRequest,
	media mediacustody.ResolvedMedia,
) (*SpeechArtifact, error) {
	targetURL, rawBody, validateFmt, effectiveRate, err := d.prepareRequest(target, req, media, false)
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
		"xi-api-key",
		bytes.NewReader(rawBody),
	)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()

	raw, err := readLimitedResponseBody(resp.Body, maxDialectAudioRespBytes)
	if err != nil {
		return nil, dialectWireDecodeError(d.ID(), "audio", "failed reading elevenlabs.tts response body", err)
	}
	expectedRate := req.SampleRateHz
	if expectedRate <= 0 && (validateFmt == "pcm" || validateFmt == "mulaw" || validateFmt == "alaw") {
		expectedRate = effectiveRate
	}
	mimeType, rate, _, durationMs, err := validateDialectSpeechAudio(ctx, d.ID(), raw, validateFmt, expectedRate)
	if err != nil {
		return nil, err
	}
	return &SpeechArtifact{
		Bytes:        raw,
		MIMEType:     mimeType,
		SizeBytes:    int64(len(raw)),
		SampleRateHz: rate,
		DurationMs:   durationMs,
		TraceID:      dialectTraceID(resp.Header),
	}, nil
}

func (d *ElevenLabsTTSDialect) SynthesizeStream(
	ctx context.Context,
	target DialectTarget,
	req *SpeechRequest,
	media mediacustody.ResolvedMedia,
	emit AudioChunkEmitter,
) error {
	if emit == nil {
		return dialectInputError(d.ID(), "emit", "audio chunk emitter is required", nil)
	}
	targetURL, rawBody, validateFmt, effectiveRate, err := d.prepareRequest(target, req, media, true)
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
		"xi-api-key",
		bytes.NewReader(rawBody),
	)
	if err != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()

	return streamDialectHTTPBinaryAudio(ctx, d.ID(), resp, speechMIMETypeForFormat(validateFmt), effectiveRate, emit)
}

// ---------------------------------------------------------------------------
// 2. FishAudioTTSDialect ("fish_audio.tts")
// ---------------------------------------------------------------------------

// FishAudioTTSDialect implements SpeechDialect for Fish Audio TTS
// (POST /v1/tts with model header and reference_id/references support).
type FishAudioTTSDialect struct{}

// NewFishAudioTTSDialect constructs a FishAudioTTSDialect.
func NewFishAudioTTSDialect() *FishAudioTTSDialect {
	return &FishAudioTTSDialect{}
}

func (d *FishAudioTTSDialect) ID() string                 { return DialectFishAudioTTS }
func (d *FishAudioTTSDialect) Capability() string         { return aicapabilities.AudioSynthesize }
func (d *FishAudioTTSDialect) SupportsNativeStream() bool { return false }

func (d *FishAudioTTSDialect) Surface(_ *DialectQuirks) WireSurface {
	return WireSurface{
		SupportedInputRoles: map[mediacustody.Role]MediaRoleSurface{
			mediacustody.RoleReference: {
				Role:             mediacustody.RoleReference,
				MediaKinds:       []mediacustody.MediaKind{mediacustody.MediaKindAudio},
				MaxItems:         -1,
				MaxBytes:         16 << 20,
				AcceptedMIMEs:    []string{"audio/wav", "audio/mpeg", "audio/ogg", "audio/flac"},
				AllowRemoteHTTPS: false,
			},
		},
		SupportedFields: map[string]bool{
			"text":           true,
			"voice_ref":      true,
			"speed":          true,
			"volume":         true,
			"audio_format":   true,
			"sample_rate_hz": true,
		},
		SupportedOutputFormats: []string{"mp3", "wav", "opus", "pcm"},
	}
}

func (d *FishAudioTTSDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), 32<<20)
}

func (d *FishAudioTTSDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectFishAudioTTS, status, body, hdr)
}

func (d *FishAudioTTSDialect) Synthesize(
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
		format = "mp3"
	}
	switch format {
	case "mp3", "wav", "opus", "pcm":
	case "ogg", "ogg_opus":
		format = "opus"
	default:
		return nil, dialectSurfaceError(d.ID(), "audio_format", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, fmt.Sprintf("fish_audio.tts does not support audio_format %q", req.AudioFormat))
	}

	payload := map[string]any{
		"text":   text,
		"format": format,
	}
	if voiceRef := strings.TrimSpace(req.VoiceRef); voiceRef != "" {
		payload["reference_id"] = voiceRef
	}
	if req.SampleRateHz > 0 {
		payload["sample_rate"] = req.SampleRateHz
	}
	prosody := map[string]any{}
	if req.Speed != nil {
		prosody["speed"] = *req.Speed
	}
	if req.Volume != nil {
		prosody["volume"] = *req.Volume
	}
	if len(prosody) > 0 {
		payload["prosody"] = prosody
	}
	if refs := orderedMediaByRole(media, mediacustody.RoleReference); len(refs) > 0 {
		wireRefs := make([]map[string]any, 0, len(refs))
		for _, item := range refs {
			rawRef, _, readErr := readDialectMediaBytes(ctx, d.ID(), media, item)
			if readErr != nil {
				return nil, readErr
			}
			entry := map[string]any{
				"audio": base64.StdEncoding.EncodeToString(rawRef),
			}
			if refText := strings.TrimSpace(item.Attributes["text"]); refText != "" {
				entry["text"] = refText
			}
			wireRefs = append(wireRefs, entry)
		}
		payload["references"] = wireRefs
	}

	rawBody, err := json.Marshal(payload)
	if err != nil {
		return nil, dialectInputError(d.ID(), "request", "marshal fish_audio.tts request", err)
	}
	targetURL, err := resolveDialectEndpointURL(d.ID(), target, "/v1/tts")
	if err != nil {
		return nil, err
	}
	reqTarget := target
	reqTarget.Headers = cloneStringMapWithExtra(target.Headers, "model", wireModelID(target))

	resp, err := doDialectHTTPRequest(
		ctx,
		d,
		reqTarget,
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
		return nil, dialectWireDecodeError(d.ID(), "audio", "failed reading fish_audio.tts response body", err)
	}
	mimeType, rate, _, durationMs, err := validateDialectSpeechAudio(ctx, d.ID(), raw, format, req.SampleRateHz)
	if err != nil {
		return nil, err
	}
	return &SpeechArtifact{
		Bytes:        raw,
		MIMEType:     mimeType,
		SizeBytes:    int64(len(raw)),
		SampleRateHz: rate,
		DurationMs:   durationMs,
		TraceID:      dialectTraceID(resp.Header),
	}, nil
}

func (d *FishAudioTTSDialect) SynthesizeStream(
	ctx context.Context,
	target DialectTarget,
	req *SpeechRequest,
	media mediacustody.ResolvedMedia,
	emit AudioChunkEmitter,
) error {
	return emitSynthesizedSpeechChunks(ctx, d, target, req, media, emit)
}

// ---------------------------------------------------------------------------
// 3. MiniMaxTTSDialect ("minimax.tts")
// ---------------------------------------------------------------------------

// MiniMaxTTSDialect implements SpeechDialect for MiniMax native TTS
// (POST /v1/t2a_v2 returning hex-encoded audio inside base_resp/data envelope).
type MiniMaxTTSDialect struct{}

// NewMiniMaxTTSDialect constructs a MiniMaxTTSDialect.
func NewMiniMaxTTSDialect() *MiniMaxTTSDialect {
	return &MiniMaxTTSDialect{}
}

func (d *MiniMaxTTSDialect) ID() string                 { return DialectMiniMaxTTS }
func (d *MiniMaxTTSDialect) Capability() string         { return aicapabilities.AudioSynthesize }
func (d *MiniMaxTTSDialect) SupportsNativeStream() bool { return false }

func (d *MiniMaxTTSDialect) Surface(_ *DialectQuirks) WireSurface {
	return WireSurface{
		SupportedFields: map[string]bool{
			"text":           true,
			"voice_ref":      true,
			"language":       true,
			"speed":          true,
			"pitch":          true,
			"volume":         true,
			"emotion":        true,
			"audio_format":   true,
			"sample_rate_hz": true,
		},
		SupportedOutputFormats: []string{"mp3", "wav", "pcm", "flac", "mulaw", "wav_mulaw"},
	}
}

func (d *MiniMaxTTSDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *MiniMaxTTSDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectMiniMaxTTS, status, body, hdr)
}

func mapMiniMaxStatusCodeToHTTP(code int) int {
	switch code {
	case 1001:
		return http.StatusGatewayTimeout
	case 1002, 1039:
		return http.StatusTooManyRequests
	case 1004:
		return http.StatusUnauthorized
	case 1042, 2013:
		return http.StatusBadRequest
	default:
		return http.StatusServiceUnavailable
	}
}

func (d *MiniMaxTTSDialect) Synthesize(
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

	validateFmt := strings.ToLower(strings.TrimSpace(req.AudioFormat))
	if validateFmt == "" {
		validateFmt = "mp3"
	}
	wireFmt := validateFmt
	switch validateFmt {
	case "mp3", "wav", "pcm", "flac":
	case "mulaw":
		wireFmt = "pcmu_raw"
	case "wav_mulaw":
		wireFmt = "pcmu_wav"
	default:
		return nil, dialectSurfaceError(d.ID(), "audio_format", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, fmt.Sprintf("minimax.tts does not support audio_format %q", req.AudioFormat))
	}

	voice := map[string]any{}
	if v := strings.TrimSpace(req.VoiceRef); v != "" {
		voice["voice_id"] = v
	}
	if req.Speed != nil {
		voice["speed"] = *req.Speed
	}
	if req.Pitch != nil {
		voice["pitch"] = int32(*req.Pitch)
	}
	if req.Volume != nil {
		voice["vol"] = *req.Volume
	}
	if emo := strings.TrimSpace(req.Emotion); emo != "" {
		voice["emotion"] = emo
	}
	audioSetting := map[string]any{
		"format":  wireFmt,
		"channel": 1,
	}
	if req.SampleRateHz > 0 {
		audioSetting["sample_rate"] = req.SampleRateHz
	}
	model := wireModelID(target)
	body := map[string]any{
		"model":         model,
		"text":          text,
		"stream":        false,
		"output_format": "hex",
		"voice_setting": voice,
		"audio_setting": audioSetting,
	}
	if lang := strings.TrimSpace(req.Language); lang != "" {
		boostMap := map[string]string{
			"zh":  "Chinese",
			"en":  "English",
			"ja":  "Japanese",
			"yue": "Chinese,Yue",
		}
		if mapped, ok := boostMap[strings.ToLower(lang)]; ok {
			body["language_boost"] = mapped
		} else {
			body["language_boost"] = lang
		}
	}

	targetURL, err := resolveOpenAIDialectURL(d.ID(), target, "/t2a_v2")
	if err != nil {
		return nil, err
	}
	var env miniMaxAudioEnvelope
	hdr, rawResp, err := doDialectJSONRequest(ctx, d, target, http.MethodPost, targetURL, "", body, &env)
	if err != nil {
		return nil, err
	}
	if env.Base == nil || env.Base.Code == nil {
		return nil, dialectWireDecodeError(d.ID(), "base_resp", "minimax.tts response missing base_resp.status_code", nil)
	}
	if *env.Base.Code != 0 {
		return nil, d.NormalizeError(mapMiniMaxStatusCodeToHTTP(*env.Base.Code), rawResp, hdr)
	}
	if (env.Model != "" && env.Model != model) || env.Data == nil || env.Data.Status == nil || *env.Data.Status != 2 || len(env.Data.Audio) == 0 {
		return nil, dialectWireDecodeError(d.ID(), "audio", "minimax.tts response missing completed hex audio payload", nil)
	}
	audio, err := hex.DecodeString(env.Data.Audio)
	if err != nil || len(audio) == 0 || len(audio) > maxDialectAudioRespBytes {
		return nil, dialectWireDecodeError(d.ID(), "audio", "minimax.tts hex audio decode failed", err)
	}
	if e := env.Extra; e != nil {
		if (req.SampleRateHz > 0 && e.Rate != nil && *e.Rate != req.SampleRateHz) ||
			(e.Format != "" && !strings.EqualFold(e.Format, wireFmt) && !strings.EqualFold(e.Format, validateFmt)) ||
			(e.Size != nil && *e.Size != int64(len(audio))) ||
			(e.Channels != nil && *e.Channels != 1) {
			return nil, dialectWireDecodeError(d.ID(), "extra_info", "minimax.tts extra_info disagrees with decoded audio", nil)
		}
	}
	mimeType, rate, _, durationMs, err := validateDialectSpeechAudio(ctx, d.ID(), audio, validateFmt, req.SampleRateHz)
	if err != nil {
		return nil, err
	}
	return &SpeechArtifact{
		Bytes:        audio,
		MIMEType:     mimeType,
		SizeBytes:    int64(len(audio)),
		SampleRateHz: rate,
		DurationMs:   durationMs,
		TraceID:      dialectTraceID(hdr),
	}, nil
}

func (d *MiniMaxTTSDialect) SynthesizeStream(
	ctx context.Context,
	target DialectTarget,
	req *SpeechRequest,
	media mediacustody.ResolvedMedia,
	emit AudioChunkEmitter,
) error {
	return emitSynthesizedSpeechChunks(ctx, d, target, req, media, emit)
}

// ---------------------------------------------------------------------------
// 4. OpenSpeechTTSDialect ("openspeech.tts")
// ---------------------------------------------------------------------------

// OpenSpeechTTSDialect implements SpeechDialect for ByteDance Volcengine
// OpenSpeech unidirectional SSE TTS (/api/v3/tts/unidirectional/sse).
type OpenSpeechTTSDialect struct{}

// NewOpenSpeechTTSDialect constructs an OpenSpeechTTSDialect.
func NewOpenSpeechTTSDialect() *OpenSpeechTTSDialect {
	return &OpenSpeechTTSDialect{}
}

func (d *OpenSpeechTTSDialect) ID() string                 { return DialectOpenSpeechTTS }
func (d *OpenSpeechTTSDialect) Capability() string         { return aicapabilities.AudioSynthesize }
func (d *OpenSpeechTTSDialect) SupportsNativeStream() bool { return true }

func (d *OpenSpeechTTSDialect) Surface(_ *DialectQuirks) WireSurface {
	return WireSurface{
		SupportedFields: map[string]bool{
			"text":           true,
			"voice_ref":      true,
			"language":       true,
			"speed":          true,
			"audio_format":   true,
			"sample_rate_hz": true,
		},
		SupportsStreaming:         true,
		SupportsNativeAudioStream: true,
		SupportedOutputFormats:    []string{"mp3", "wav", "ogg_opus", "pcm"},
	}
}

func (d *OpenSpeechTTSDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *OpenSpeechTTSDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectOpenSpeechTTS, status, body, hdr)
}

func resolveOpenSpeechDialectURL(dialectID string, target DialectTarget, defaultPath string) (string, error) {
	if target.Quirks != nil && strings.TrimSpace(target.Quirks.PathOverride) != "" {
		return resolveDialectEndpointURL(dialectID, target, strings.TrimSpace(target.Quirks.PathOverride))
	}
	base := stripDialectBaseSuffixes(target.Endpoint, target.Quirks)
	base = strings.TrimSuffix(strings.TrimRight(base, "/"), "/api/v1")
	if base == "" {
		return "", dialectConfigError(dialectID, "endpoint", "endpoint is required", ErrInvalidDialectTarget)
	}
	return JoinURL(base, defaultPath), nil
}

func mapOpenSpeechStatusToHTTP(code string) int {
	switch strings.TrimSpace(code) {
	case "45000001", "45000002", "45000151", "40402003":
		return http.StatusBadRequest
	default:
		return http.StatusServiceUnavailable
	}
}

func (d *OpenSpeechTTSDialect) executeSSE(
	ctx context.Context,
	target DialectTarget,
	req *SpeechRequest,
	media mediacustody.ResolvedMedia,
	onChunk func(chunk []byte) error,
) ([]byte, string, string, int32, error) {
	surface := d.Surface(target.Quirks)
	text, err := validateSpeechDialectInput(d.ID(), target, req, surface, media)
	if err != nil {
		return nil, "", "", 0, err
	}
	if err := rejectUnsupportedSpeechSurfaceFields(d.ID(), surface, req); err != nil {
		return nil, "", "", 0, err
	}

	format := strings.ToLower(strings.TrimSpace(req.AudioFormat))
	if format == "" {
		format = "mp3"
	}
	switch format {
	case "mp3", "wav", "ogg_opus", "pcm":
	case "ogg", "opus":
		format = "ogg_opus"
	default:
		return nil, "", "", 0, dialectSurfaceError(d.ID(), "audio_format", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, fmt.Sprintf("openspeech.tts does not support audio_format %q", req.AudioFormat))
	}

	audioParams := map[string]any{"format": format}
	if req.SampleRateHz > 0 {
		audioParams["sample_rate"] = req.SampleRateHz
	}
	if req.Speed != nil {
		audioParams["speech_rate"] = (float64(*req.Speed) - 1) * 100
	}
	reqParams := map[string]any{
		"text":         text,
		"speaker":      strings.TrimSpace(req.VoiceRef),
		"audio_params": audioParams,
	}
	if lang := strings.TrimSpace(req.Language); lang != "" {
		if strings.EqualFold(lang, "zh") {
			lang = "zh-cn"
		}
		if extra, marshalErr := json.Marshal(map[string]string{"explicit_language": lang}); marshalErr == nil {
			reqParams["additions"] = string(extra)
		}
	}
	rawBody, err := json.Marshal(map[string]any{
		"user":       map[string]string{"uid": "nimi-runtime"},
		"req_params": reqParams,
	})
	if err != nil {
		return nil, "", "", 0, dialectInputError(d.ID(), "request", "marshal openspeech.tts request", err)
	}
	targetURL, err := resolveOpenSpeechDialectURL(d.ID(), target, "/api/v3/tts/unidirectional/sse")
	if err != nil {
		return nil, "", "", 0, err
	}

	reqTarget := target
	reqTarget.AuthKind = AuthKindAPIKeyHeader
	hdrs := cloneStringMapWithExtra(target.Headers, "X-Api-Resource-Id", wireModelID(target))
	hdrs["X-Api-Request-Id"] = uuid.NewString()
	reqTarget.Headers = hdrs

	resp, err := doDialectHTTPRequest(
		ctx,
		d,
		reqTarget,
		http.MethodPost,
		targetURL,
		"application/json",
		"text/event-stream",
		"X-Api-Key",
		bytes.NewReader(rawBody),
	)
	if err != nil {
		return nil, "", "", 0, err
	}
	defer func() { _ = resp.Body.Close() }()

	if !strings.HasPrefix(strings.ToLower(strings.TrimSpace(resp.Header.Get("Content-Type"))), "text/event-stream") {
		return nil, "", "", 0, dialectWireDecodeError(d.ID(), "sse", "openspeech.tts response was not text/event-stream", nil)
	}

	limited := &io.LimitedReader{R: resp.Body, N: (64 << 20) + 1}
	scanner := bufio.NewScanner(limited)
	scanner.Buffer(make([]byte, 64<<10), 48<<20)

	var (
		output []byte
		data   strings.Builder
		event  string
		done   bool
	)
	flush := func() error {
		if data.Len() == 0 {
			event = ""
			return nil
		}
		if done {
			return dialectWireDecodeError(d.ID(), "sse", "openspeech.tts emitted events after terminal frame", nil)
		}
		rawPacket := data.String()
		data.Reset()
		ev := event
		event = ""

		var packet struct {
			Code *int64  `json:"code"`
			Data *string `json:"data"`
		}
		if err := json.Unmarshal([]byte(rawPacket), &packet); err != nil || packet.Code == nil {
			return dialectWireDecodeError(d.ID(), "sse", "openspeech.tts SSE packet is invalid JSON", err)
		}
		switch *packet.Code {
		case 0:
			if ev != "352" && ev != "351" {
				return dialectWireDecodeError(d.ID(), "sse", fmt.Sprintf("unexpected openspeech.tts SSE event %q", ev), nil)
			}
			if packet.Data != nil && *packet.Data != "" {
				if ev != "352" {
					return dialectWireDecodeError(d.ID(), "sse", "openspeech.tts audio data appeared outside event 352", nil)
				}
				chunk, decErr := base64.StdEncoding.Strict().DecodeString(*packet.Data)
				if decErr != nil || len(output)+len(chunk) > maxDialectAudioRespBytes {
					return dialectWireDecodeError(d.ID(), "audio", "openspeech.tts SSE base64 audio decode failed", decErr)
				}
				output = append(output, chunk...)
				if onChunk != nil && len(chunk) > 0 {
					if cbErr := onChunk(chunk); cbErr != nil {
						return cbErr
					}
				}
			}
		case 20000000:
			if ev != "152" || (packet.Data != nil && *packet.Data != "") || len(output) == 0 {
				return dialectWireDecodeError(d.ID(), "sse", "openspeech.tts completion frame invalid", nil)
			}
			done = true
		default:
			codeStr := strconv.FormatInt(*packet.Code, 10)
			return d.NormalizeError(mapOpenSpeechStatusToHTTP(codeStr), []byte(rawPacket), resp.Header)
		}
		return nil
	}

	for scanner.Scan() {
		if ctx != nil && ctx.Err() != nil {
			return nil, "", "", 0, dialectTransportError(ctx, d.ID(), ctx.Err())
		}
		line := strings.TrimSuffix(scanner.Text(), "\r")
		if line == "" {
			if err := flush(); err != nil {
				return nil, "", "", 0, err
			}
			continue
		}
		switch {
		case strings.HasPrefix(line, ":"), strings.HasPrefix(line, "id:"):
			continue
		case strings.HasPrefix(line, "event:"):
			event = strings.TrimSpace(strings.TrimPrefix(line, "event:"))
		case strings.HasPrefix(line, "data:"):
			if data.Len() > 0 {
				data.WriteByte('\n')
			}
			data.WriteString(strings.TrimPrefix(strings.TrimPrefix(line, "data:"), " "))
		default:
			return nil, "", "", 0, dialectWireDecodeError(d.ID(), "sse", "unexpected SSE line in openspeech.tts stream", nil)
		}
	}
	if err := scanner.Err(); err != nil {
		return nil, "", "", 0, dialectTransportError(ctx, d.ID(), err)
	}
	if limited.N == 0 {
		return nil, "", "", 0, dialectWireDecodeError(d.ID(), "sse", "openspeech.tts SSE stream exceeded byte limit", nil)
	}
	if err := flush(); err != nil {
		return nil, "", "", 0, err
	}
	if !done {
		return nil, "", "", 0, dialectWireDecodeError(d.ID(), "sse", "openspeech.tts SSE stream ended without completion frame", nil)
	}
	return output, format, dialectTraceID(resp.Header), req.SampleRateHz, nil
}

func (d *OpenSpeechTTSDialect) Synthesize(
	ctx context.Context,
	target DialectTarget,
	req *SpeechRequest,
	media mediacustody.ResolvedMedia,
) (*SpeechArtifact, error) {
	raw, format, traceID, expectedRate, err := d.executeSSE(ctx, target, req, media, nil)
	if err != nil {
		return nil, err
	}
	mimeType, rate, _, durationMs, err := validateDialectSpeechAudio(ctx, d.ID(), raw, format, expectedRate)
	if err != nil {
		return nil, err
	}
	return &SpeechArtifact{
		Bytes:        raw,
		MIMEType:     mimeType,
		SizeBytes:    int64(len(raw)),
		SampleRateHz: rate,
		DurationMs:   durationMs,
		TraceID:      traceID,
	}, nil
}

func (d *OpenSpeechTTSDialect) SynthesizeStream(
	ctx context.Context,
	target DialectTarget,
	req *SpeechRequest,
	media mediacustody.ResolvedMedia,
	emit AudioChunkEmitter,
) error {
	if emit == nil {
		return dialectInputError(d.ID(), "emit", "audio chunk emitter is required", nil)
	}
	reqFmt := strings.ToLower(strings.TrimSpace(req.AudioFormat))
	if reqFmt == "" {
		reqFmt = "mp3"
	}
	mimeType := speechMIMETypeForFormat(reqFmt)
	var seq uint64
	raw, format, traceID, expectedRate, err := d.executeSSE(ctx, target, req, media, func(chunk []byte) error {
		seq++
		return emit.Emit(SpeechStreamChunk{
			Sequence:     seq,
			MIMEType:     mimeType,
			SampleRateHz: req.SampleRateHz,
			Bytes:        append([]byte(nil), chunk...),
		})
	})
	if err != nil {
		return err
	}
	validMIME, rate, _, _, err := validateDialectSpeechAudio(ctx, d.ID(), raw, format, expectedRate)
	if err != nil {
		return err
	}
	return emit.Emit(SpeechStreamChunk{
		Sequence:     seq + 1,
		MIMEType:     validMIME,
		SampleRateHz: rate,
		TraceID:      traceID,
		Finish:       true,
	})
}

// ---------------------------------------------------------------------------
// 5. MistralTTSDialect ("mistral.tts")
// ---------------------------------------------------------------------------

// MistralTTSDialect implements SpeechDialect for Mistral native audio speech
// (POST /v1/audio/speech returning base64 audio_data JSON or native SSE).
type MistralTTSDialect struct{}

// NewMistralTTSDialect constructs a MistralTTSDialect.
func NewMistralTTSDialect() *MistralTTSDialect {
	return &MistralTTSDialect{}
}

func (d *MistralTTSDialect) ID() string                 { return DialectMistralTTS }
func (d *MistralTTSDialect) Capability() string         { return aicapabilities.AudioSynthesize }
func (d *MistralTTSDialect) SupportsNativeStream() bool { return true }

func (d *MistralTTSDialect) Surface(_ *DialectQuirks) WireSurface {
	return WireSurface{
		SupportedFields: map[string]bool{
			"text":           true,
			"voice_ref":      true,
			"audio_format":   true,
			"sample_rate_hz": true,
		},
		SupportsStreaming:         true,
		SupportsNativeAudioStream: true,
		SupportedOutputFormats:    []string{"wav", "mp3", "pcm", "flac", "opus"},
	}
}

func (d *MistralTTSDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *MistralTTSDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectMistralTTS, status, body, hdr)
}

func (d *MistralTTSDialect) buildPayload(
	target DialectTarget,
	req *SpeechRequest,
	media mediacustody.ResolvedMedia,
	stream bool,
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
		format = "wav"
	}
	switch format {
	case "wav", "mp3", "pcm", "flac", "opus":
	default:
		return "", nil, "", dialectSurfaceError(d.ID(), "audio_format", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, fmt.Sprintf("mistral.tts does not support audio_format %q", req.AudioFormat))
	}
	payload := map[string]any{
		"model":           wireModelID(target),
		"input":           text,
		"response_format": format,
		"stream":          stream,
	}
	if voice := strings.TrimSpace(req.VoiceRef); voice != "" {
		payload["voice_id"] = voice
	}
	targetURL, err := resolveOpenAIDialectURL(d.ID(), target, "/audio/speech")
	if err != nil {
		return "", nil, "", err
	}
	return targetURL, payload, format, nil
}

func (d *MistralTTSDialect) Synthesize(
	ctx context.Context,
	target DialectTarget,
	req *SpeechRequest,
	media mediacustody.ResolvedMedia,
) (*SpeechArtifact, error) {
	targetURL, payload, format, err := d.buildPayload(target, req, media, false)
	if err != nil {
		return nil, err
	}
	var respBody struct {
		AudioData *string `json:"audio_data"`
	}
	hdr, _, err := doDialectJSONRequest(ctx, d, target, http.MethodPost, targetURL, "", payload, &respBody)
	if err != nil {
		return nil, err
	}
	if respBody.AudioData == nil || *respBody.AudioData == "" || base64.StdEncoding.DecodedLen(len(*respBody.AudioData)) > maxDialectAudioRespBytes {
		return nil, dialectWireDecodeError(d.ID(), "audio_data", "mistral.tts response missing valid audio_data", nil)
	}
	audio, err := base64.StdEncoding.Strict().DecodeString(*respBody.AudioData)
	if err != nil {
		return nil, dialectWireDecodeError(d.ID(), "audio_data", "mistral.tts audio_data base64 decode failed", err)
	}
	expectedRate := req.SampleRateHz
	if expectedRate <= 0 && format == "pcm" {
		expectedRate = 24000
	}
	mimeType, rate, _, durationMs, err := validateDialectSpeechAudio(ctx, d.ID(), audio, format, expectedRate)
	if err != nil {
		return nil, err
	}
	return &SpeechArtifact{
		Bytes:        audio,
		MIMEType:     mimeType,
		SizeBytes:    int64(len(audio)),
		SampleRateHz: rate,
		DurationMs:   durationMs,
		TraceID:      dialectTraceID(hdr),
	}, nil
}

func (d *MistralTTSDialect) SynthesizeStream(
	ctx context.Context,
	target DialectTarget,
	req *SpeechRequest,
	media mediacustody.ResolvedMedia,
	emit AudioChunkEmitter,
) error {
	if emit == nil {
		return dialectInputError(d.ID(), "emit", "audio chunk emitter is required", nil)
	}
	targetURL, payload, format, err := d.buildPayload(target, req, media, true)
	if err != nil {
		return err
	}
	rawBody, err := json.Marshal(payload)
	if err != nil {
		return dialectInputError(d.ID(), "request", "marshal mistral.tts stream request", err)
	}
	resp, err := doDialectHTTPRequest(
		ctx,
		d,
		target,
		http.MethodPost,
		targetURL,
		"application/json",
		"text/event-stream",
		"",
		bytes.NewReader(rawBody),
	)
	if err != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()

	ct, _, parseErr := mime.ParseMediaType(resp.Header.Get("Content-Type"))
	if parseErr != nil || !strings.EqualFold(ct, "text/event-stream") {
		return dialectWireDecodeError(d.ID(), "sse", "mistral.tts stream response was not text/event-stream", parseErr)
	}

	limited := &io.LimitedReader{R: resp.Body, N: 2*maxDialectAudioRespBytes + 1}
	scanner := bufio.NewScanner(limited)
	scanner.Buffer(make([]byte, 4096), maxDialectAudioRespBytes)

	var (
		complete  []byte
		data      strings.Builder
		eventName string
		seq       uint64
		usage     *runtimev1.UsageStats
		done      bool
	)
	traceID := dialectTraceID(resp.Header)
	mimeType := speechMIMETypeForFormat(format)
	expectedRate := req.SampleRateHz
	if expectedRate <= 0 {
		expectedRate = 24000
	}

	consume := func() error {
		if data.Len() == 0 {
			eventName = ""
			return nil
		}
		rawEvent := data.String()
		evName := eventName
		data.Reset()
		eventName = ""

		var event struct {
			Type      string             `json:"type"`
			AudioData *string            `json:"audio_data"`
			Usage     *mistralAudioUsage `json:"usage"`
		}
		if err := json.Unmarshal([]byte(rawEvent), &event); err != nil || (evName != "" && evName != event.Type) {
			return dialectWireDecodeError(d.ID(), "sse", "mistral.tts SSE event is invalid JSON or mismatched type", err)
		}
		switch event.Type {
		case "speech.audio.delta":
			if event.AudioData == nil || len(*event.AudioData) == 0 {
				return dialectWireDecodeError(d.ID(), "audio_data", "mistral.tts delta missing audio_data", nil)
			}
			chunk, decErr := base64.StdEncoding.Strict().DecodeString(*event.AudioData)
			if decErr != nil || len(chunk) == 0 || len(complete)+len(chunk) > maxDialectAudioRespBytes {
				return dialectWireDecodeError(d.ID(), "audio_data", "mistral.tts delta audio_data decode failed", decErr)
			}
			complete = append(complete, chunk...)
			seq++
			return emit.Emit(SpeechStreamChunk{
				Sequence:     seq,
				MIMEType:     mimeType,
				SampleRateHz: expectedRate,
				TraceID:      traceID,
				Bytes:        chunk,
			})
		case "speech.audio.done":
			validMIME, rate, _, _, valErr := validateDialectSpeechAudio(ctx, d.ID(), complete, format, req.SampleRateHz)
			if valErr != nil {
				return valErr
			}
			if event.Usage != nil {
				if u, uErr := event.Usage.normalize(); uErr == nil {
					usage = u
				}
			}
			done = true
			seq++
			return emit.Emit(SpeechStreamChunk{
				Sequence:     seq,
				MIMEType:     validMIME,
				SampleRateHz: rate,
				TraceID:      traceID,
				Finish:       true,
				Usage:        usage,
			})
		case "error":
			return d.NormalizeError(http.StatusInternalServerError, []byte(rawEvent), resp.Header)
		default:
			return dialectWireDecodeError(d.ID(), "sse", fmt.Sprintf("unknown mistral.tts SSE event type %q", event.Type), nil)
		}
	}

	for scanner.Scan() {
		if ctx != nil && ctx.Err() != nil {
			return dialectTransportError(ctx, d.ID(), ctx.Err())
		}
		if limited.N <= 0 {
			return dialectWireDecodeError(d.ID(), "sse", "mistral.tts SSE stream exceeded maximum byte limit", nil)
		}
		line := strings.TrimSuffix(scanner.Text(), "\r")
		if line == "" {
			if err := consume(); err != nil {
				return err
			}
			if done {
				return nil
			}
		} else if strings.HasPrefix(line, "data:") {
			if data.Len() > 0 {
				data.WriteByte('\n')
			}
			data.WriteString(strings.TrimPrefix(strings.TrimPrefix(line, "data:"), " "))
		} else if strings.HasPrefix(line, "event:") {
			eventName = strings.TrimSpace(strings.TrimPrefix(line, "event:"))
		}
	}
	if err := scanner.Err(); err != nil {
		return dialectTransportError(ctx, d.ID(), err)
	}
	if err := consume(); err != nil {
		return err
	}
	if !done {
		return dialectWireDecodeError(d.ID(), "sse", "mistral.tts SSE stream ended without speech.audio.done", nil)
	}
	return nil
}

// ---------------------------------------------------------------------------
// 6. XAITTSDialect ("xai.tts")
// ---------------------------------------------------------------------------

// XAITTSDialect implements SpeechDialect for xAI native TTS (POST /v1/tts).
type XAITTSDialect struct{}

// NewXAITTSDialect constructs an XAITTSDialect.
func NewXAITTSDialect() *XAITTSDialect {
	return &XAITTSDialect{}
}

func (d *XAITTSDialect) ID() string                 { return DialectXAITTS }
func (d *XAITTSDialect) Capability() string         { return aicapabilities.AudioSynthesize }
func (d *XAITTSDialect) SupportsNativeStream() bool { return false }

func (d *XAITTSDialect) Surface(_ *DialectQuirks) WireSurface {
	return WireSurface{
		SupportedFields: map[string]bool{
			"text":           true,
			"voice_ref":      true,
			"language":       true,
			"speed":          true,
			"audio_format":   true,
			"sample_rate_hz": true,
		},
		SupportedOutputFormats: []string{"mp3", "wav", "pcm", "mulaw", "alaw"},
	}
}

func (d *XAITTSDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *XAITTSDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectXAITTS, status, body, hdr)
}

func (d *XAITTSDialect) Synthesize(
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
		format = "mp3"
	}
	expectedCT := ""
	switch format {
	case "mp3", "audio/mpeg":
		format, expectedCT = "mp3", "audio/mpeg"
	case "wav", "audio/wav":
		format, expectedCT = "wav", "audio/wav"
	case "pcm", "audio/pcm":
		format, expectedCT = "pcm", "audio/pcm"
	case "mulaw", "ulaw", "audio/mulaw":
		format, expectedCT = "mulaw", "audio/basic"
	case "alaw", "audio/alaw":
		format, expectedCT = "alaw", "audio/alaw"
	default:
		return nil, dialectSurfaceError(d.ID(), "audio_format", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, fmt.Sprintf("xai.tts does not support audio_format %q", req.AudioFormat))
	}

	sampleRate := req.SampleRateHz
	if sampleRate <= 0 {
		sampleRate = 24000
	}
	outputFmt := map[string]any{
		"codec":       format,
		"sample_rate": sampleRate,
	}
	if format == "mp3" {
		outputFmt["bit_rate"] = 128000
	}
	lang := strings.TrimSpace(req.Language)
	if lang == "" {
		lang = "auto"
	}
	body := map[string]any{
		"text":               text,
		"voice_id":           strings.TrimSpace(req.VoiceRef),
		"language":           lang,
		"output_format":      outputFmt,
		"with_timestamps":    false,
		"text_normalization": false,
	}
	if req.Speed != nil {
		body["speed"] = *req.Speed
	}

	rawBody, err := json.Marshal(body)
	if err != nil {
		return nil, dialectInputError(d.ID(), "request", "marshal xai.tts request", err)
	}
	targetURL, err := resolveOpenAIDialectURL(d.ID(), target, "/tts")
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
		expectedCT+", audio/*",
		"",
		bytes.NewReader(rawBody),
	)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()

	if rawCT := strings.TrimSpace(resp.Header.Get("Content-Type")); rawCT != "" {
		parsedCT, _, parseErr := mime.ParseMediaType(rawCT)
		if parseErr != nil || (parsedCT != expectedCT && !(format == "mulaw" && parsedCT == "audio/mulaw")) {
			return nil, dialectWireDecodeError(d.ID(), "audio", fmt.Sprintf("xai.tts returned unexpected content-type %q (expected %q)", rawCT, expectedCT), parseErr)
		}
	}
	raw, err := readLimitedResponseBody(resp.Body, maxDialectAudioRespBytes)
	if err != nil {
		return nil, dialectWireDecodeError(d.ID(), "audio", "failed reading xai.tts response body", err)
	}
	mimeType, rate, _, durationMs, err := validateDialectSpeechAudio(ctx, d.ID(), raw, format, sampleRate)
	if err != nil {
		return nil, err
	}
	return &SpeechArtifact{
		Bytes:        raw,
		MIMEType:     mimeType,
		SizeBytes:    int64(len(raw)),
		SampleRateHz: rate,
		DurationMs:   durationMs,
		TraceID:      dialectTraceID(resp.Header),
	}, nil
}

func (d *XAITTSDialect) SynthesizeStream(
	ctx context.Context,
	target DialectTarget,
	req *SpeechRequest,
	media mediacustody.ResolvedMedia,
	emit AudioChunkEmitter,
) error {
	return emitSynthesizedSpeechChunks(ctx, d, target, req, media, emit)
}

type mistralAudioUsage struct {
	PromptTokens *int64 `json:"prompt_tokens"`
	TotalTokens  *int64 `json:"total_tokens"`
}

func (u *mistralAudioUsage) normalize() (*runtimev1.UsageStats, error) {
	if u == nil {
		return nil, nil
	}
	if u.PromptTokens == nil || u.TotalTokens == nil || *u.PromptTokens < 0 || *u.TotalTokens < *u.PromptTokens {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	return &runtimev1.UsageStats{
		InputTokens:  *u.PromptTokens,
		OutputTokens: *u.TotalTokens - *u.PromptTokens,
	}, nil
}
