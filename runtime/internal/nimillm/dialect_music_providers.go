package nimillm

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"google.golang.org/grpc/codes"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
)

var (
	_ MusicDialect       = (*GeminiLyriaDialect)(nil)
	_ MusicDialect       = (*ElevenLabsMusicDialect)(nil)
	_ MusicDialect       = (*MiniMaxMusicDialect)(nil)
	_ MusicDialect       = (*StabilityAudioDialect)(nil)
	_ AsyncMusicDialect  = (*StabilityAudioAsyncDialect)(nil)
	_ MusicDialect       = (*LoudlyMusicDialect)(nil)
	_ MusicDialect       = (*MubertMusicDialect)(nil)
	_ AsyncMusicDialect  = (*MubertMusicDialect)(nil)
	_ MusicDialect       = (*SoundverseMusicDialect)(nil)
	_ AsyncMusicDialect  = (*SoundverseMusicDialect)(nil)
	_ SoundEffectDialect = (*ElevenLabsSoundEffectsDialect)(nil)
)

// ---------------------------------------------------------------------------
// 1. GeminiLyriaDialect ("gemini.lyria")
// ---------------------------------------------------------------------------

// GeminiLyriaDialect implements MusicDialect for Google Gemini Lyria native
// music generation (POST /v1beta/models/{model}:generateContent).
type GeminiLyriaDialect struct{}

// NewGeminiLyriaDialect constructs a GeminiLyriaDialect.
func NewGeminiLyriaDialect() *GeminiLyriaDialect {
	return &GeminiLyriaDialect{}
}

func (d *GeminiLyriaDialect) ID() string         { return DialectGeminiLyria }
func (d *GeminiLyriaDialect) Capability() string { return aicapabilities.MusicGenerate }

func (d *GeminiLyriaDialect) Surface(_ *DialectQuirks) WireSurface {
	return WireSurface{
		SupportedFields: map[string]bool{
			"prompt": true,
		},
		SupportedOutputFormats: []string{"mp3"},
		MusicDuration: &MusicDurationPolicy{
			SendsDurationWire:      false,
			MinSeconds:             1,
			MaxSeconds:             300,
			MeasuredCeilingSeconds: 300,
		},
	}
}

func (d *GeminiLyriaDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *GeminiLyriaDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectGeminiLyria, status, body, hdr)
}

func (d *GeminiLyriaDialect) GenerateMusic(
	ctx context.Context,
	target DialectTarget,
	req *MusicRequest,
	media mediacustody.ResolvedMedia,
) (*MediaResult, error) {
	surface := d.Surface(target.Quirks)
	prompt, err := validateMusicDialectInput(d.ID(), target, req, surface, media)
	if err != nil {
		return nil, err
	}
	payload := map[string]any{
		"contents": []map[string]any{
			{"parts": []map[string]any{{"text": prompt}}},
		},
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
		return nil, dialectContentBlockedError(d.ID(), "CONTENT_BLOCKED", "gemini.lyria response blocked by safety filter")
	}

	parts, ok := geminiCompletedCandidateParts(respBody["candidates"])
	if !ok || len(parts) == 0 {
		return nil, dialectWireDecodeError(d.ID(), "candidates", "gemini.lyria response missing completed audio candidate", nil)
	}
	var inline map[string]any
	for _, p := range parts {
		if cand, ok := MapField(p, "inlineData").(map[string]any); ok {
			inline = cand
			break
		}
	}
	if inline == nil {
		return nil, dialectWireDecodeError(d.ID(), "inlineData", "gemini.lyria candidate missing inlineData audio", nil)
	}
	encoded := strings.TrimSpace(ValueAsString(inline["data"]))
	if encoded == "" {
		return nil, dialectWireDecodeError(d.ID(), "inlineData", "gemini.lyria inlineData audio is empty", nil)
	}
	audio, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil || len(audio) == 0 {
		return nil, dialectWireDecodeError(d.ID(), "inlineData", "gemini.lyria inlineData base64 decode failed", err)
	}
	inlineMIME := strings.ToLower(strings.TrimSpace(ValueAsString(inline["mimeType"])))
	format := "mp3"
	if strings.Contains(inlineMIME, "wav") {
		format = "wav"
	}
	return buildVerifiedAudioMediaResult(ctx, d.ID(), audio, format, nil, "", dialectTraceID(hdr))
}

// ---------------------------------------------------------------------------
// 2. ElevenLabsMusicDialect ("elevenlabs.music")
// ---------------------------------------------------------------------------

// ElevenLabsMusicDialect implements MusicDialect for ElevenLabs Music
// (POST /v1/music JSON or POST /v1/music/video-to-music multipart with L1 video).
type ElevenLabsMusicDialect struct{}

// NewElevenLabsMusicDialect constructs an ElevenLabsMusicDialect.
func NewElevenLabsMusicDialect() *ElevenLabsMusicDialect {
	return &ElevenLabsMusicDialect{}
}

func (d *ElevenLabsMusicDialect) ID() string         { return DialectElevenLabsMusic }
func (d *ElevenLabsMusicDialect) Capability() string { return aicapabilities.MusicGenerate }

func (d *ElevenLabsMusicDialect) Surface(_ *DialectQuirks) WireSurface {
	return WireSurface{
		SupportedInputRoles: map[mediacustody.Role]MediaRoleSurface{
			mediacustody.RoleReference: {
				Role:             mediacustody.RoleReference,
				MediaKinds:       []mediacustody.MediaKind{mediacustody.MediaKindVideo},
				MinItems:         0,
				MaxItems:         1,
				MaxBytes:         32 << 20,
				AcceptedMIMEs:    []string{"video/mp4"},
				AllowRemoteHTTPS: false,
			},
		},
		SupportedFields: map[string]bool{
			"prompt":       true,
			"duration_sec": true,
			"instrumental": true,
		},
		SupportedOutputFormats: []string{"mp3"},
		MusicDuration: &MusicDurationPolicy{
			SendsDurationWire:      true,
			MinSeconds:             3,
			DefaultSeconds:         30,
			MaxSeconds:             300,
			MeasuredCeilingSeconds: 600,
		},
	}
}

func (d *ElevenLabsMusicDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), 32<<20)
}

func (d *ElevenLabsMusicDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectElevenLabsMusic, status, body, hdr)
}

func (d *ElevenLabsMusicDialect) GenerateMusic(
	ctx context.Context,
	target DialectTarget,
	req *MusicRequest,
	media mediacustody.ResolvedMedia,
) (*MediaResult, error) {
	surface := d.Surface(target.Quirks)
	prompt, err := validateMusicDialectInput(d.ID(), target, req, surface, media)
	if err != nil {
		return nil, err
	}

	model := wireModelID(target)
	refs := orderedMediaByRole(media, mediacustody.RoleReference)

	var resp *http.Response
	if len(refs) > 0 {
		videoBytes, _, readErr := readDialectMediaBytes(ctx, d.ID(), media, refs[0])
		if readErr != nil {
			return nil, readErr
		}
		var buf bytes.Buffer
		writer := multipart.NewWriter(&buf)
		if err := writer.WriteField("model_id", model); err != nil {
			return nil, dialectInputError(d.ID(), "model_id", "write multipart model_id", err)
		}
		if err := writer.WriteField("description", prompt); err != nil {
			return nil, dialectInputError(d.ID(), "prompt", "write multipart description", err)
		}
		part, partErr := writer.CreateFormFile("videos[]", "condition.mp4")
		if partErr != nil {
			return nil, dialectInputError(d.ID(), "videos", "create multipart videos part", partErr)
		}
		if _, writeErr := part.Write(videoBytes); writeErr != nil {
			return nil, dialectInputError(d.ID(), "videos", "write multipart video bytes", writeErr)
		}
		if closeErr := writer.Close(); closeErr != nil {
			return nil, dialectInputError(d.ID(), "request", "close multipart writer", closeErr)
		}
		targetURL, urlErr := resolveDialectEndpointURL(d.ID(), target, "/v1/music/video-to-music")
		if urlErr != nil {
			return nil, urlErr
		}
		resp, err = doDialectHTTPRequest(ctx, d, target, http.MethodPost, targetURL, writer.FormDataContentType(), "audio/*,application/octet-stream", "xi-api-key", &buf)
	} else {
		body := map[string]any{
			"model_id":           model,
			"prompt":             prompt,
			"force_instrumental": req.Instrumental,
		}
		if dur, ok := surface.MusicDuration.WireDurationSeconds(req.DurationSec); ok {
			body["music_length_ms"] = int64(dur) * 1000
		}
		rawBody, marshalErr := json.Marshal(body)
		if marshalErr != nil {
			return nil, dialectInputError(d.ID(), "request", "marshal elevenlabs.music request", marshalErr)
		}
		targetURL, urlErr := resolveDialectEndpointURL(d.ID(), target, "/v1/music")
		if urlErr != nil {
			return nil, urlErr
		}
		resp, err = doDialectHTTPRequest(ctx, d, target, http.MethodPost, targetURL, "application/json", "audio/*,application/octet-stream", "xi-api-key", bytes.NewReader(rawBody))
	}
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()

	raw, err := readLimitedResponseBody(resp.Body, maxDialectAudioRespBytes)
	if err != nil {
		return nil, dialectWireDecodeError(d.ID(), "audio", "failed reading elevenlabs.music response", err)
	}
	return buildVerifiedAudioMediaResult(ctx, d.ID(), raw, req.OutputFormat, nil, "", dialectTraceID(resp.Header))
}

// ---------------------------------------------------------------------------
// 3. MiniMaxMusicDialect ("minimax.music")
// ---------------------------------------------------------------------------

// MiniMaxMusicDialect implements MusicDialect for MiniMax native music
// generation (POST /v1/music_generation returning hex-encoded audio).
type MiniMaxMusicDialect struct{}

// NewMiniMaxMusicDialect constructs a MiniMaxMusicDialect.
func NewMiniMaxMusicDialect() *MiniMaxMusicDialect {
	return &MiniMaxMusicDialect{}
}

func (d *MiniMaxMusicDialect) ID() string         { return DialectMiniMaxMusic }
func (d *MiniMaxMusicDialect) Capability() string { return aicapabilities.MusicGenerate }

func (d *MiniMaxMusicDialect) Surface(_ *DialectQuirks) WireSurface {
	return WireSurface{
		SupportedFields: map[string]bool{
			"prompt":        true,
			"lyrics":        true,
			"instrumental":  true,
			"output_format": true,
		},
		SupportedOutputFormats: []string{"mp3", "wav", "pcm"},
		MusicDuration: &MusicDurationPolicy{
			SendsDurationWire:      false,
			MinSeconds:             600,
			MeasuredCeilingSeconds: 600,
		},
	}
}

func (d *MiniMaxMusicDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *MiniMaxMusicDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectMiniMaxMusic, status, body, hdr)
}

func (d *MiniMaxMusicDialect) GenerateMusic(
	ctx context.Context,
	target DialectTarget,
	req *MusicRequest,
	media mediacustody.ResolvedMedia,
) (*MediaResult, error) {
	surface := d.Surface(target.Quirks)
	prompt, err := validateMusicDialectInput(d.ID(), target, req, surface, media)
	if err != nil {
		return nil, err
	}
	format := strings.ToLower(strings.TrimSpace(req.OutputFormat))
	if format == "" {
		format = "mp3"
	}
	switch format {
	case "mp3", "wav", "pcm":
	default:
		return nil, dialectSurfaceError(d.ID(), "output_format", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, fmt.Sprintf("minimax.music does not support output_format %q", req.OutputFormat))
	}

	model := wireModelID(target)
	body := map[string]any{
		"model":            model,
		"prompt":           prompt,
		"is_instrumental":  req.Instrumental,
		"lyrics_optimizer": false,
		"stream":           false,
		"output_format":    "hex",
		"audio_setting": map[string]any{
			"sample_rate": 44100,
			"format":      format,
			"bitrate":     256000,
		},
	}
	if lyrics := strings.TrimSpace(req.Lyrics); lyrics != "" {
		body["lyrics"] = lyrics
	}

	targetURL, err := resolveOpenAIDialectURL(d.ID(), target, "/music_generation")
	if err != nil {
		return nil, err
	}
	var env miniMaxAudioEnvelope
	hdr, rawResp, err := doDialectJSONRequest(ctx, d, target, http.MethodPost, targetURL, "", body, &env)
	if err != nil {
		return nil, err
	}
	if env.Base == nil || env.Base.Code == nil {
		return nil, dialectWireDecodeError(d.ID(), "base_resp", "minimax.music response missing base_resp.status_code", nil)
	}
	if *env.Base.Code != 0 {
		return nil, d.NormalizeError(mapMiniMaxStatusCodeToHTTP(*env.Base.Code), rawResp, hdr)
	}
	if (env.Model != "" && env.Model != model) || env.Data == nil || env.Data.Status == nil || *env.Data.Status != 2 || len(env.Data.Audio) == 0 {
		return nil, dialectWireDecodeError(d.ID(), "audio", "minimax.music response missing completed hex audio payload", nil)
	}
	audio, err := hex.DecodeString(env.Data.Audio)
	if err != nil || len(audio) == 0 || len(audio) > maxDialectAudioRespBytes {
		return nil, dialectWireDecodeError(d.ID(), "audio", "minimax.music hex audio decode failed", err)
	}
	return buildVerifiedAudioMediaResult(ctx, d.ID(), audio, format, nil, "", dialectTraceID(hdr))
}

// ---------------------------------------------------------------------------
// 4. StabilityAudioDialect ("stability.audio") &
//    StabilityAudioAsyncDialect ("stability.audio_async")
// ---------------------------------------------------------------------------

// StabilityAudioDialect implements synchronous MusicDialect for Stability AI
// Stable Audio v2 (/v2beta/audio/stable-audio-2/{text|audio}-to-audio).
type StabilityAudioDialect struct{}

// StabilityAudioAsyncDialect implements AsyncMusicDialect for Stability AI
// Stable Audio v3+ (/v2beta/audio/stable-audio/{text|audio}-to-audio and
// async /v2beta/audio/results/{task_id}).
type StabilityAudioAsyncDialect struct{}

const stabilityAudioQueryPath = "/v2beta/audio/results/{task_id}"

func validStabilityTaskID(id string) bool {
	if len(id) != 64 {
		return false
	}
	for _, ch := range id {
		if !(ch >= 'a' && ch <= 'f' || ch >= '0' && ch <= '9') {
			return false
		}
	}
	return true
}

func stabilityAudioSurface(maxSeconds int32) WireSurface {
	return WireSurface{
		SupportedInputRoles: map[mediacustody.Role]MediaRoleSurface{
			mediacustody.RoleReference: {
				Role:             mediacustody.RoleReference,
				MediaKinds:       []mediacustody.MediaKind{mediacustody.MediaKindAudio},
				MinItems:         0,
				MaxItems:         1,
				MaxBytes:         32 << 20,
				AcceptedMIMEs:    []string{"audio/wav", "audio/x-wav", "audio/wave"},
				AllowRemoteHTTPS: false,
			},
		},
		SupportedFields: map[string]bool{
			"prompt":        true,
			"duration_sec":  true,
			"output_format": true,
			"seed":          true,
		},
		SupportedOutputFormats: []string{"mp3", "wav"},
		MusicDuration: &MusicDurationPolicy{
			SendsDurationWire:      true,
			MinSeconds:             1,
			DefaultSeconds:         30,
			MaxSeconds:             maxSeconds,
			MeasuredCeilingSeconds: maxSeconds,
		},
	}
}

func buildStabilityMultipartSubmit(
	ctx context.Context,
	d BaseDialect,
	target DialectTarget,
	req *MusicRequest,
	media mediacustody.ResolvedMedia,
	asyncMode bool,
) (string, *bytes.Buffer, string, string, error) {
	surface := d.Surface(target.Quirks)
	prompt, err := validateMusicDialectInput(d.ID(), target, req, surface, media)
	if err != nil {
		return "", nil, "", "", err
	}

	format := strings.ToLower(strings.TrimSpace(req.OutputFormat))
	if format == "" {
		if asyncMode {
			format = "wav"
		} else {
			format = "mp3"
		}
	}
	if format != "mp3" && format != "wav" {
		return "", nil, "", "", dialectSurfaceError(d.ID(), "output_format", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, fmt.Sprintf("%s supports mp3 or wav, got %q", d.ID(), req.OutputFormat))
	}

	basePath := "/v2beta/audio/stable-audio-2"
	if asyncMode {
		basePath = "/v2beta/audio/stable-audio"
	}
	refs := orderedMediaByRole(media, mediacustody.RoleReference)
	var refBytes []byte
	if len(refs) > 0 {
		refBytes, _, err = readDialectMediaBytes(ctx, d.ID(), media, refs[0])
		if err != nil {
			return "", nil, "", "", err
		}
		basePath += "/audio-to-audio"
	} else {
		basePath += "/text-to-audio"
	}

	var buf bytes.Buffer
	writer := multipart.NewWriter(&buf)
	fields := [][2]string{
		{"prompt", prompt},
		{"model", wireModelID(target)},
		{"output_format", format},
	}
	if dur, ok := surface.MusicDuration.WireDurationSeconds(req.DurationSec); ok {
		fields = append(fields, [2]string{"duration", strconv.Itoa(int(dur))})
	}
	if req.Seed != nil {
		fields = append(fields, [2]string{"seed", strconv.FormatInt(*req.Seed, 10)})
	} else {
		fields = append(fields, [2]string{"seed", "0"})
	}
	if len(refBytes) > 0 {
		strength := FirstNonEmpty(strings.TrimSpace(req.Options["strength"]), "0.5")
		fields = append(fields, [2]string{"strength", strength})
	}
	for _, f := range fields {
		if err := writer.WriteField(f[0], f[1]); err != nil {
			return "", nil, "", "", dialectInputError(d.ID(), f[0], "write multipart field", err)
		}
	}
	if len(refBytes) > 0 {
		part, err := writer.CreateFormFile("audio", "reference.wav")
		if err != nil {
			return "", nil, "", "", dialectInputError(d.ID(), "audio", "create multipart audio part", err)
		}
		if _, err := part.Write(refBytes); err != nil {
			return "", nil, "", "", dialectInputError(d.ID(), "audio", "write multipart audio bytes", err)
		}
	}
	if err := writer.Close(); err != nil {
		return "", nil, "", "", dialectInputError(d.ID(), "request", "close multipart writer", err)
	}
	targetURL, err := resolveDialectEndpointURL(d.ID(), target, basePath)
	if err != nil {
		return "", nil, "", "", err
	}
	return targetURL, &buf, writer.FormDataContentType(), format, nil
}

// NewStabilityAudioDialect constructs a synchronous StabilityAudioDialect.
func NewStabilityAudioDialect() *StabilityAudioDialect {
	return &StabilityAudioDialect{}
}

func (d *StabilityAudioDialect) ID() string         { return DialectStabilityAudio }
func (d *StabilityAudioDialect) Capability() string { return aicapabilities.MusicGenerate }

func (d *StabilityAudioDialect) Surface(_ *DialectQuirks) WireSurface {
	return stabilityAudioSurface(190)
}

func (d *StabilityAudioDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), 32<<20)
}

func (d *StabilityAudioDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectStabilityAudio, status, body, hdr)
}

func (d *StabilityAudioDialect) GenerateMusic(
	ctx context.Context,
	target DialectTarget,
	req *MusicRequest,
	media mediacustody.ResolvedMedia,
) (*MediaResult, error) {
	targetURL, buf, ct, format, err := buildStabilityMultipartSubmit(ctx, d, target, req, media, false)
	if err != nil {
		return nil, err
	}
	resp, err := doDialectHTTPRequest(ctx, d, target, http.MethodPost, targetURL, ct, "audio/*, application/json", "", buf)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()

	if strings.EqualFold(strings.TrimSpace(resp.Header.Get("finish-reason")), "CONTENT_FILTERED") {
		return nil, dialectContentBlockedError(d.ID(), "CONTENT_FILTERED", "stability.audio output was blocked by content filter")
	}

	raw, err := readLimitedResponseBody(resp.Body, maxDialectAudioRespBytes)
	if err != nil {
		return nil, dialectWireDecodeError(d.ID(), "audio", "failed reading stability.audio response body", err)
	}
	res, err := buildVerifiedAudioMediaResult(ctx, d.ID(), raw, format, nil, "", dialectTraceID(resp.Header))
	if err != nil {
		return nil, err
	}
	if seedRaw := strings.TrimSpace(resp.Header.Get("seed")); seedRaw != "" {
		seed, parseErr := strconv.ParseUint(seedRaw, 10, 32)
		if parseErr != nil {
			return nil, dialectWireDecodeError(d.ID(), "seed", "stability.audio returned invalid seed header", parseErr)
		}
		if len(res.Artifacts) > 0 && res.Artifacts[0] != nil {
			meta := StructToMap(res.Artifacts[0].GetMetadata())
			if meta == nil {
				meta = map[string]any{}
			}
			meta["actual_seed"] = uint32(seed)
			res.Artifacts[0].Metadata = ToStruct(meta)
		}
	}
	return res, nil
}

// NewStabilityAudioAsyncDialect constructs an asynchronous StabilityAudioAsyncDialect.
func NewStabilityAudioAsyncDialect() *StabilityAudioAsyncDialect {
	return &StabilityAudioAsyncDialect{}
}

func (d *StabilityAudioAsyncDialect) ID() string         { return DialectStabilityAudioAsync }
func (d *StabilityAudioAsyncDialect) Capability() string { return aicapabilities.MusicGenerate }

func (d *StabilityAudioAsyncDialect) Surface(_ *DialectQuirks) WireSurface {
	return stabilityAudioSurface(380)
}

func (d *StabilityAudioAsyncDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), 32<<20)
}

func (d *StabilityAudioAsyncDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectStabilityAudioAsync, status, body, hdr)
}

func (d *StabilityAudioAsyncDialect) expectedQueryPathTemplate(target DialectTarget) string {
	prefix := visualEndpointPrefixPath(stripDialectBaseSuffixes(target.Endpoint, target.Quirks))
	return prefix + stabilityAudioQueryPath
}

func (d *StabilityAudioAsyncDialect) SubmitMusic(
	ctx context.Context,
	target DialectTarget,
	req *MusicRequest,
	media mediacustody.ResolvedMedia,
) (*AsyncTaskReceipt, error) {
	targetURL, buf, ct, format, err := buildStabilityMultipartSubmit(ctx, d, target, req, media, true)
	if err != nil {
		return nil, err
	}
	resp, err := doDialectHTTPRequest(ctx, d, target, http.MethodPost, targetURL, ct, "application/json", "", buf)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	raw, err := readLimitedResponseBody(resp.Body, maxDialectJSONRespBytes)
	if err != nil {
		return nil, dialectWireDecodeError(d.ID(), "response", "failed reading stability.audio_async submit response", err)
	}
	var out struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(raw, &out); err != nil || !validStabilityTaskID(strings.TrimSpace(out.ID)) {
		return nil, dialectWireDecodeError(d.ID(), "id", "stability.audio_async submit response missing valid task id", err)
	}
	return buildDialectAsyncReceipt(d, target, strings.TrimSpace(out.ID), d.expectedQueryPathTemplate(target), speechMIMETypeForFormat(format), maxDialectAudioRespBytes, map[string]string{"format": format})
}

func (d *StabilityAudioAsyncDialect) ValidateReceipt(target DialectTarget, receipt *AsyncTaskReceipt) error {
	if err := ValidateReceiptForDialect(d, target, receipt); err != nil {
		return err
	}
	if !validStabilityTaskID(receipt.TaskID) {
		return receiptError(d.ID(), aidiagnostic.CustodyOrInput, "stability.audio_async receipt task_id is invalid", ErrReceiptTaskIDInvalid)
	}
	expected := d.expectedQueryPathTemplate(target)
	if receipt.QueryPathTemplate != expected && receipt.QueryPathTemplate != stabilityAudioQueryPath {
		return receiptError(d.ID(), aidiagnostic.CustodyOrInput, "stability.audio_async receipt query_path_template is invalid", ErrReceiptPathInvalid)
	}
	return nil
}

func (d *StabilityAudioAsyncDialect) ObserveTask(
	ctx context.Context,
	target DialectTarget,
	receipt *AsyncTaskReceipt,
) (AsyncTaskState, *AsyncTaskObservation, error) {
	if err := d.ValidateReceipt(target, receipt); err != nil {
		return AsyncTaskStateFailed, nil, err
	}
	relPath, err := receipt.ResolveQueryPath()
	if err != nil {
		return AsyncTaskStateFailed, nil, dialectInputError(d.ID(), "receipt", "invalid receipt query path", err)
	}
	targetURL, err := resolveDialectOriginURL(d.ID(), target, relPath)
	if err != nil {
		return AsyncTaskStateFailed, nil, err
	}
	resp, err := doDialectHTTPRequest(ctx, d, target, http.MethodGet, targetURL, "", "audio/*, application/json", "", nil)
	if err != nil {
		if diagErr, ok := aidiagnostic.FromError(err); ok && diagErr.Diagnostic.UpstreamStatus != nil && *diagErr.Diagnostic.UpstreamStatus == http.StatusNotFound {
			return AsyncTaskStateFailed, nil, aidiagnostic.New(
				codes.NotFound,
				runtimev1.ReasonCode_AI_PROVIDER_TASK_EXPIRED,
				aidiagnostic.ExecutionDiagnostic{
					Layer:          aidiagnostic.UpstreamOrEngine,
					Dialect:        d.ID(),
					UpstreamStatus: aidiagnostic.StatusPtr(http.StatusNotFound),
					Retryable:      false,
				},
				"stability.audio_async async task expired",
			)
		}
		return AsyncTaskStateFailed, nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode == http.StatusAccepted {
		return AsyncTaskStateRunning, &AsyncTaskObservation{
			State:          AsyncTaskStateRunning,
			ProviderStatus: "in-progress",
			NextPollAfter:  defaultAsyncPollInterval,
		}, nil
	}
	if strings.EqualFold(strings.TrimSpace(resp.Header.Get("finish-reason")), "CONTENT_FILTERED") {
		return AsyncTaskStateFailed, nil, dialectContentBlockedError(d.ID(), "CONTENT_FILTERED", "stability.audio_async output blocked by content filter")
	}
	meta := map[string]any{"dialect": d.ID()}
	var obsExtra map[string]string
	if seedRaw := strings.TrimSpace(resp.Header.Get("seed")); seedRaw != "" {
		seed, parseErr := strconv.ParseUint(seedRaw, 10, 32)
		if parseErr != nil {
			return AsyncTaskStateFailed, nil, dialectWireDecodeError(d.ID(), "seed", "stability.audio_async observe returned invalid seed header", parseErr)
		}
		meta["actual_seed"] = uint32(seed)
		obsExtra = map[string]string{"actual_seed": strconv.FormatUint(seed, 10)}
	}
	art := BinaryArtifact(FirstNonEmpty(receipt.ExpectedMIME, "audio/wav"), nil, meta)
	return AsyncTaskStateSucceeded, &AsyncTaskObservation{
		State:          AsyncTaskStateSucceeded,
		ProviderStatus: "complete",
		Artifacts:      []*runtimev1.ScenarioArtifact{art},
		ArtifactURIs:   map[string]string{art.GetArtifactId(): targetURL},
		Extra:          obsExtra,
	}, nil
}

func (d *StabilityAudioAsyncDialect) OpenArtifacts(
	ctx context.Context,
	target DialectTarget,
	receipt *AsyncTaskReceipt,
	obs *AsyncTaskObservation,
) (map[string]*MediaArtifactBody, error) {
	if err := d.ValidateReceipt(target, receipt); err != nil {
		return nil, err
	}
	if obs == nil || len(obs.Artifacts) == 0 {
		return nil, dialectWireDecodeError(d.ID(), "artifacts", "no artifacts in stability.audio_async observation", nil)
	}
	art := obs.Artifacts[0]
	uri := strings.TrimSpace(obs.ArtifactURIs[art.GetArtifactId()])
	raw, _, err := downloadDialectBinaryURL(ctx, d, target, uri, "audio/*", maxDialectAudioRespBytes, true, "")
	if err != nil {
		return nil, err
	}
	format := receipt.Extra["format"]
	mimeType, rate, ch, durMs, err := validateDialectMusicAudio(ctx, d.ID(), raw, format)
	if err != nil {
		return nil, err
	}
	art.MimeType = mimeType
	art.SizeBytes = int64(len(raw))
	art.SampleRateHz = rate
	art.Channels = ch
	art.DurationMs = durMs
	return map[string]*MediaArtifactBody{
		art.GetArtifactId(): {Bytes: raw},
	}, nil
}

// ---------------------------------------------------------------------------
// 5. LoudlyMusicDialect ("loudly.music")
// ---------------------------------------------------------------------------

// LoudlyMusicDialect implements MusicDialect for Loudly AI Music
// (POST /api/ai/prompt/songs multipart with API-KEY header + CDN download).
type LoudlyMusicDialect struct{}

// NewLoudlyMusicDialect constructs a LoudlyMusicDialect.
func NewLoudlyMusicDialect() *LoudlyMusicDialect {
	return &LoudlyMusicDialect{}
}

func (d *LoudlyMusicDialect) ID() string         { return DialectLoudlyMusic }
func (d *LoudlyMusicDialect) Capability() string { return aicapabilities.MusicGenerate }

func (d *LoudlyMusicDialect) Surface(_ *DialectQuirks) WireSurface {
	return WireSurface{
		SupportedFields: map[string]bool{
			"prompt":       true,
			"duration_sec": true,
		},
		SupportedOutputFormats: []string{"mp3"},
		MusicDuration: &MusicDurationPolicy{
			SendsDurationWire:      true,
			MinSeconds:             30,
			DefaultSeconds:         30,
			MaxSeconds:             420,
			MeasuredCeilingSeconds: 420,
		},
	}
}

func (d *LoudlyMusicDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *LoudlyMusicDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectLoudlyMusic, status, body, hdr)
}

func (d *LoudlyMusicDialect) GenerateMusic(
	ctx context.Context,
	target DialectTarget,
	req *MusicRequest,
	media mediacustody.ResolvedMedia,
) (*MediaResult, error) {
	surface := d.Surface(target.Quirks)
	prompt, err := validateMusicDialectInput(d.ID(), target, req, surface, media)
	if err != nil {
		return nil, err
	}
	duration, _ := surface.MusicDuration.WireDurationSeconds(req.DurationSec)

	var buf bytes.Buffer
	writer := multipart.NewWriter(&buf)
	for _, field := range [][2]string{
		{"model", wireModelID(target)},
		{"prompt", prompt},
		{"duration", strconv.FormatInt(int64(duration), 10)},
	} {
		if err := writer.WriteField(field[0], field[1]); err != nil {
			return nil, dialectInputError(d.ID(), field[0], "write multipart field", err)
		}
	}
	if err := writer.Close(); err != nil {
		return nil, dialectInputError(d.ID(), "request", "close multipart writer", err)
	}

	targetURL, err := resolveDialectEndpointURL(d.ID(), target, "/api/ai/prompt/songs")
	if err != nil {
		return nil, err
	}
	resp, err := doDialectHTTPRequest(ctx, d, target, http.MethodPost, targetURL, writer.FormDataContentType(), "application/json", "API-KEY", &buf)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()

	rawResp, err := readLimitedResponseBody(resp.Body, maxDialectJSONRespBytes)
	if err != nil {
		return nil, dialectWireDecodeError(d.ID(), "response", "failed reading loudly.music response", err)
	}
	var song struct {
		ID       string          `json:"id"`
		Model    string          `json:"model"`
		Duration *int64          `json:"duration"`
		MP3      string          `json:"music_file_path_mp3"`
		Error    json.RawMessage `json:"error"`
	}
	if err := json.Unmarshal(rawResp, &song); err != nil {
		return nil, dialectWireDecodeError(d.ID(), "response", "loudly.music response is not valid JSON", err)
	}
	if strings.TrimSpace(song.ID) == "" || strings.TrimSpace(song.MP3) == "" || (len(song.Error) > 0 && string(song.Error) != "null") {
		return nil, dialectWireDecodeError(d.ID(), "music_file_path_mp3", "loudly.music response missing valid mp3 URL or returned error", nil)
	}
	art := BinaryArtifact("audio/mpeg", nil, map[string]any{"dialect": d.ID(), "song_id": strings.TrimSpace(song.ID)})
	art.Uri = strings.TrimSpace(song.MP3)
	if retained, retainErr := retainFiniteMediaResult(ctx, []*runtimev1.ScenarioArtifact{art}, nil); retained {
		return nil, retainErr
	}
	audio, _, err := downloadDialectBinaryURL(ctx, d, target, song.MP3, "audio/mpeg,audio/*", maxDialectAudioRespBytes, false, "")
	if err != nil {
		return nil, err
	}
	return buildVerifiedAudioMediaResult(ctx, d.ID(), audio, "mp3", nil, song.ID, dialectTraceID(resp.Header))
}

// ---------------------------------------------------------------------------
// 6. MubertMusicDialect ("mubert.music")
// ---------------------------------------------------------------------------

// MubertMusicDialect implements MusicDialect and AsyncMusicDialect for Mubert
// Public API (POST /public/tracks, GET /public/tracks/{id} with
// customer-id + access-token headers).
type MubertMusicDialect struct{}

// NewMubertMusicDialect constructs a MubertMusicDialect.
func NewMubertMusicDialect() *MubertMusicDialect {
	return &MubertMusicDialect{}
}

func (d *MubertMusicDialect) ID() string         { return DialectMubertMusic }
func (d *MubertMusicDialect) Capability() string { return aicapabilities.MusicGenerate }

func (d *MubertMusicDialect) Surface(_ *DialectQuirks) WireSurface {
	return WireSurface{
		SupportedFields: map[string]bool{
			"prompt":       true,
			"duration_sec": true,
		},
		SupportedOutputFormats: []string{"mp3"},
		MusicDuration: &MusicDurationPolicy{
			SendsDurationWire:      true,
			MinSeconds:             1,
			DefaultSeconds:         30,
			MaxSeconds:             300,
			MeasuredCeilingSeconds: 300,
		},
	}
}

func (d *MubertMusicDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *MubertMusicDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectMubertMusic, status, body, hdr)
}

func (d *MubertMusicDialect) prepareMubertTarget(target DialectTarget) (DialectTarget, error) {
	headers := mubertHeaders(MediaAdapterConfig{
		APIKey:  target.APIKey,
		Headers: target.Headers,
	})
	if headers == nil {
		return DialectTarget{}, aidiagnostic.New(
			codes.FailedPrecondition,
			runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED,
			aidiagnostic.ExecutionDiagnostic{
				Layer:   aidiagnostic.ConfigOrRouting,
				Dialect: d.ID(),
				Field:   "api_key",
			},
			mubertCredentialFormatMessage,
		)
	}
	out := target
	out.AuthKind = AuthKindNone
	out.APIKey = ""
	out.Headers = headers
	return out, nil
}

func (d *MubertMusicDialect) SubmitMusic(
	ctx context.Context,
	target DialectTarget,
	req *MusicRequest,
	media mediacustody.ResolvedMedia,
) (*AsyncTaskReceipt, error) {
	surface := d.Surface(target.Quirks)
	prompt, err := validateMusicDialectInput(d.ID(), target, req, surface, media)
	if err != nil {
		return nil, err
	}
	reqTarget, err := d.prepareMubertTarget(target)
	if err != nil {
		return nil, err
	}
	duration, _ := surface.MusicDuration.WireDurationSeconds(req.DurationSec)
	targetURL, err := resolveDialectEndpointURL(d.ID(), reqTarget, "/public/tracks")
	if err != nil {
		return nil, err
	}
	var env mubertTrackEnvelope
	_, _, err = doDialectJSONRequest(ctx, d, reqTarget, http.MethodPost, targetURL, "", map[string]any{
		"prompt":   prompt,
		"duration": duration,
		"format":   "mp3",
		"mode":     "track",
	}, &env)
	if err != nil {
		return nil, err
	}
	if env.Data == nil || !validMubertID(env.Data.ID) {
		return nil, dialectWireDecodeError(d.ID(), "data.id", "mubert.music response missing valid track id", nil)
	}
	var gen *mubertGeneration
	for i := range env.Data.Generations {
		g := &env.Data.Generations[i]
		if g.Format == "mp3" && validMubertID(g.ID) {
			gen = g
			break
		}
	}
	if gen == nil {
		return nil, dialectWireDecodeError(d.ID(), "data.generations", "mubert.music response missing mp3 generation", nil)
	}
	prefix := visualEndpointPrefixPath(stripDialectBaseSuffixes(target.Endpoint, target.Quirks))
	return buildDialectAsyncReceipt(d, target, env.Data.ID, prefix+"/public/tracks/{task_id}", "audio/mpeg", maxDialectAudioRespBytes, map[string]string{
		"generation_id": gen.ID,
	})
}

func (d *MubertMusicDialect) ValidateReceipt(target DialectTarget, receipt *AsyncTaskReceipt) error {
	if err := ValidateReceiptForDialect(d, target, receipt); err != nil {
		return err
	}
	if !validMubertID(receipt.TaskID) || !validMubertID(strings.TrimSpace(receipt.Extra["generation_id"])) {
		return receiptError(d.ID(), aidiagnostic.CustodyOrInput, "mubert.music receipt track or generation id is invalid", ErrReceiptTaskIDInvalid)
	}
	prefix := visualEndpointPrefixPath(stripDialectBaseSuffixes(target.Endpoint, target.Quirks))
	expected := prefix + "/public/tracks/{task_id}"
	if receipt.QueryPathTemplate != expected && receipt.QueryPathTemplate != "/public/tracks/{task_id}" {
		return receiptError(d.ID(), aidiagnostic.CustodyOrInput, "mubert.music receipt query_path_template is invalid", ErrReceiptPathInvalid)
	}
	return nil
}

func (d *MubertMusicDialect) ObserveTask(
	ctx context.Context,
	target DialectTarget,
	receipt *AsyncTaskReceipt,
) (AsyncTaskState, *AsyncTaskObservation, error) {
	if err := d.ValidateReceipt(target, receipt); err != nil {
		return AsyncTaskStateFailed, nil, err
	}
	reqTarget, err := d.prepareMubertTarget(target)
	if err != nil {
		return AsyncTaskStateFailed, nil, err
	}
	relPath, err := receipt.ResolveQueryPath()
	if err != nil {
		return AsyncTaskStateFailed, nil, dialectInputError(d.ID(), "receipt", "invalid receipt query path", err)
	}
	targetURL, err := resolveDialectOriginURL(d.ID(), reqTarget, relPath)
	if err != nil {
		return AsyncTaskStateFailed, nil, err
	}
	var env mubertTrackEnvelope
	_, _, err = doDialectJSONRequest(ctx, d, reqTarget, http.MethodGet, targetURL, "", nil, &env)
	if err != nil {
		return AsyncTaskStateFailed, nil, err
	}
	if env.Data == nil || env.Data.ID != receipt.TaskID {
		return AsyncTaskStateFailed, nil, dialectWireDecodeError(d.ID(), "data.id", "mubert.music observe returned mismatched track id", nil)
	}
	wantGenID := strings.TrimSpace(receipt.Extra["generation_id"])
	var gen *mubertGeneration
	for i := range env.Data.Generations {
		g := &env.Data.Generations[i]
		if wantGenID == "" || g.ID == wantGenID {
			gen = g
			break
		}
	}
	if gen == nil {
		return AsyncTaskStateFailed, nil, dialectWireDecodeError(d.ID(), "data.generations", "mubert.music observe missing matching generation", nil)
	}
	switch gen.Status {
	case "processing", "queued":
		return AsyncTaskStateRunning, &AsyncTaskObservation{
			State:          AsyncTaskStateRunning,
			ProviderStatus: gen.Status,
			NextPollAfter:  defaultAsyncPollInterval,
		}, nil
	case "failed", "error":
		diag := aidiagnostic.ExecutionDiagnostic{
			Layer:           aidiagnostic.UpstreamOrEngine,
			Dialect:         d.ID(),
			UpstreamCode:    gen.Status,
			UpstreamMessage: "mubert music generation failed",
			Retryable:       false,
		}
		return AsyncTaskStateFailed, &AsyncTaskObservation{
			State:          AsyncTaskStateFailed,
			ProviderStatus: gen.Status,
			Diagnostic:     &diag,
		}, nil
	case "done":
		if strings.TrimSpace(gen.URL) == "" {
			return AsyncTaskStateFailed, nil, dialectWireDecodeError(d.ID(), "url", "mubert.music done generation missing audio url", nil)
		}
		art := BinaryArtifact("audio/mpeg", nil, map[string]any{"dialect": d.ID()})
		return AsyncTaskStateSucceeded, &AsyncTaskObservation{
			State:          AsyncTaskStateSucceeded,
			ProviderStatus: "done",
			Artifacts:      []*runtimev1.ScenarioArtifact{art},
			ArtifactURIs:   map[string]string{art.GetArtifactId(): gen.URL},
		}, nil
	default:
		return AsyncTaskStateFailed, nil, dialectWireDecodeError(d.ID(), "status", fmt.Sprintf("mubert.music unknown status %q", gen.Status), nil)
	}
}

func (d *MubertMusicDialect) OpenArtifacts(
	ctx context.Context,
	target DialectTarget,
	receipt *AsyncTaskReceipt,
	obs *AsyncTaskObservation,
) (map[string]*MediaArtifactBody, error) {
	if err := d.ValidateReceipt(target, receipt); err != nil {
		return nil, err
	}
	if obs == nil || len(obs.Artifacts) == 0 {
		return nil, dialectWireDecodeError(d.ID(), "artifacts", "no artifacts in mubert.music observation", nil)
	}
	art := obs.Artifacts[0]
	uri := strings.TrimSpace(obs.ArtifactURIs[art.GetArtifactId()])
	raw, _, err := downloadDialectBinaryURL(ctx, d, target, uri, "audio/mpeg,audio/*", maxDialectAudioRespBytes, false, "")
	if err != nil {
		return nil, err
	}
	mimeType, rate, ch, durMs, err := validateDialectMusicAudio(ctx, d.ID(), raw, "mp3")
	if err != nil {
		return nil, err
	}
	art.MimeType = mimeType
	art.SizeBytes = int64(len(raw))
	art.SampleRateHz = rate
	art.Channels = ch
	art.DurationMs = durMs
	return map[string]*MediaArtifactBody{
		art.GetArtifactId(): {Bytes: raw},
	}, nil
}

func (d *MubertMusicDialect) GenerateMusic(
	ctx context.Context,
	target DialectTarget,
	req *MusicRequest,
	media mediacustody.ResolvedMedia,
) (*MediaResult, error) {
	receipt, err := d.SubmitMusic(ctx, target, req, media)
	if err != nil {
		return nil, err
	}
	return pollAsyncMusicToResult(ctx, d, target, receipt)
}

// ---------------------------------------------------------------------------
// 7. SoundverseMusicDialect ("soundverse.music")
// ---------------------------------------------------------------------------

// SoundverseMusicDialect implements MusicDialect and AsyncMusicDialect for
// Soundverse API v2 (POST /{model}/generate/{song|music}, GET /{model}/status,
// GET /v1/files/{file_id}/url + CDN download).
type SoundverseMusicDialect struct{}

// NewSoundverseMusicDialect constructs a SoundverseMusicDialect.
func NewSoundverseMusicDialect() *SoundverseMusicDialect {
	return &SoundverseMusicDialect{}
}

func (d *SoundverseMusicDialect) ID() string         { return DialectSoundverseMusic }
func (d *SoundverseMusicDialect) Capability() string { return aicapabilities.MusicGenerate }

func (d *SoundverseMusicDialect) Surface(_ *DialectQuirks) WireSurface {
	return WireSurface{
		SupportedFields: map[string]bool{
			"prompt":       true,
			"lyrics":       true,
			"instrumental": true,
		},
		SupportedOutputFormats: []string{"mp3", "wav", "flac"},
		MusicDuration: &MusicDurationPolicy{
			SendsDurationWire:      false,
			MinSeconds:             600,
			MeasuredCeilingSeconds: 600,
		},
	}
}

func (d *SoundverseMusicDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *SoundverseMusicDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectSoundverseMusic, status, body, hdr)
}

func (d *SoundverseMusicDialect) validateSoundverseEndpoint(target DialectTarget) error {
	parsed, err := url.Parse(strings.TrimSpace(target.Endpoint))
	if err != nil || strings.EqualFold(parsed.Hostname(), "api.soundverse.ai") {
		return dialectConfigError(d.ID(), "endpoint", "soundverse requires apiv2.soundverse.ai; legacy api.soundverse.ai is rejected", err)
	}
	return nil
}

func (d *SoundverseMusicDialect) SubmitMusic(
	ctx context.Context,
	target DialectTarget,
	req *MusicRequest,
	media mediacustody.ResolvedMedia,
) (*AsyncTaskReceipt, error) {
	surface := d.Surface(target.Quirks)
	prompt, err := validateMusicDialectInput(d.ID(), target, req, surface, media)
	if err != nil {
		return nil, err
	}
	if err := d.validateSoundverseEndpoint(target); err != nil {
		return nil, err
	}

	model := wireModelID(target)
	operation := "song"
	if req.Instrumental {
		operation = "music"
	}
	body := map[string]any{
		"prompt":     prompt,
		"parameters": map[string]any{"versions": 1},
	}
	if strings.TrimSpace(req.Lyrics) != "" {
		body["lyrics"] = req.Lyrics
	}

	targetURL, err := resolveDialectEndpointURL(d.ID(), target, "/"+url.PathEscape(model)+"/generate/"+operation)
	if err != nil {
		return nil, err
	}
	reqTarget := target
	reqTarget.Headers = cloneStringMapWithExtra(target.Headers, "Idempotency-Key", uuid.NewString())

	var out struct {
		ID     string `json:"job_id"`
		Status string `json:"status"`
	}
	_, _, err = doDialectJSONRequest(ctx, d, reqTarget, http.MethodPost, targetURL, "", body, &out)
	if err != nil {
		return nil, err
	}
	if !validSoundverseID(out.ID) {
		return nil, dialectWireDecodeError(d.ID(), "job_id", "soundverse.music submit response missing valid job_id", nil)
	}
	prefix := visualEndpointPrefixPath(stripDialectBaseSuffixes(target.Endpoint, target.Quirks))
	return buildDialectAsyncReceipt(d, target, out.ID, prefix+"/"+url.PathEscape(model)+"/status?job_id={task_id}", "audio/mpeg", maxDialectAudioRespBytes, nil)
}

func (d *SoundverseMusicDialect) ValidateReceipt(target DialectTarget, receipt *AsyncTaskReceipt) error {
	if err := d.validateSoundverseEndpoint(target); err != nil {
		return err
	}
	if err := ValidateReceiptForDialect(d, target, receipt); err != nil {
		return err
	}
	if !validSoundverseID(receipt.TaskID) {
		return receiptError(d.ID(), aidiagnostic.CustodyOrInput, "soundverse.music receipt task_id is invalid", ErrReceiptTaskIDInvalid)
	}
	prefix := visualEndpointPrefixPath(stripDialectBaseSuffixes(target.Endpoint, target.Quirks))
	rel := receipt.QueryPathTemplate
	if prefix != "" && strings.HasPrefix(rel, prefix+"/") {
		rel = strings.TrimPrefix(rel, prefix)
	}
	const suffix = "/status?job_id={task_id}"
	if !strings.HasPrefix(rel, "/") || !strings.HasSuffix(rel, suffix) {
		return receiptError(d.ID(), aidiagnostic.CustodyOrInput, "soundverse.music receipt query_path_template is invalid", ErrReceiptPathInvalid)
	}
	modelSeg := strings.TrimSuffix(strings.TrimPrefix(rel, "/"), suffix)
	if !validSoundverseID(modelSeg) {
		return receiptError(d.ID(), aidiagnostic.CustodyOrInput, "soundverse.music receipt model path segment is invalid", ErrReceiptPathInvalid)
	}
	return nil
}

func (d *SoundverseMusicDialect) ObserveTask(
	ctx context.Context,
	target DialectTarget,
	receipt *AsyncTaskReceipt,
) (AsyncTaskState, *AsyncTaskObservation, error) {
	if err := d.ValidateReceipt(target, receipt); err != nil {
		return AsyncTaskStateFailed, nil, err
	}
	relPath, err := receipt.ResolveQueryPath()
	if err != nil {
		return AsyncTaskStateFailed, nil, dialectInputError(d.ID(), "receipt", "invalid receipt query path", err)
	}
	targetURL, err := resolveDialectOriginURL(d.ID(), target, relPath)
	if err != nil {
		return AsyncTaskStateFailed, nil, err
	}
	var out struct {
		ID     string `json:"job_id"`
		Status string `json:"status"`
		Output *struct {
			Assets []struct {
				FileID string `json:"file_id"`
			} `json:"assets"`
		} `json:"output"`
	}
	_, _, err = doDialectJSONRequest(ctx, d, target, http.MethodGet, targetURL, "", nil, &out)
	if err != nil {
		return AsyncTaskStateFailed, nil, err
	}
	if out.ID != receipt.TaskID {
		return AsyncTaskStateFailed, nil, dialectWireDecodeError(d.ID(), "job_id", "soundverse.music observe returned mismatched job_id", nil)
	}
	switch out.Status {
	case "queued", "processing":
		return AsyncTaskStateRunning, &AsyncTaskObservation{
			State:          AsyncTaskStateRunning,
			ProviderStatus: out.Status,
			NextPollAfter:  defaultAsyncPollInterval,
		}, nil
	case "failed":
		diag := aidiagnostic.ExecutionDiagnostic{
			Layer:           aidiagnostic.UpstreamOrEngine,
			Dialect:         d.ID(),
			UpstreamCode:    "failed",
			UpstreamMessage: "soundverse music generation failed",
			Retryable:       false,
		}
		return AsyncTaskStateFailed, &AsyncTaskObservation{
			State:          AsyncTaskStateFailed,
			ProviderStatus: "failed",
			Diagnostic:     &diag,
		}, nil
	case "completed":
		if out.Output == nil || len(out.Output.Assets) == 0 || !validSoundverseID(out.Output.Assets[0].FileID) {
			return AsyncTaskStateFailed, nil, dialectWireDecodeError(d.ID(), "output.assets", "soundverse.music completed job missing valid file_id", nil)
		}
		fileID := out.Output.Assets[0].FileID
		art := BinaryArtifact("application/octet-stream", nil, map[string]any{"dialect": d.ID()})
		return AsyncTaskStateSucceeded, &AsyncTaskObservation{
			State:          AsyncTaskStateSucceeded,
			ProviderStatus: "completed",
			Artifacts:      []*runtimev1.ScenarioArtifact{art},
			Extra:          map[string]string{"file_id": fileID},
		}, nil
	default:
		return AsyncTaskStateFailed, nil, dialectWireDecodeError(d.ID(), "status", fmt.Sprintf("soundverse.music unknown status %q", out.Status), nil)
	}
}

func (d *SoundverseMusicDialect) OpenArtifacts(
	ctx context.Context,
	target DialectTarget,
	receipt *AsyncTaskReceipt,
	obs *AsyncTaskObservation,
) (map[string]*MediaArtifactBody, error) {
	if err := d.ValidateReceipt(target, receipt); err != nil {
		return nil, err
	}
	if obs == nil || len(obs.Artifacts) == 0 {
		return nil, dialectWireDecodeError(d.ID(), "artifacts", "no artifacts in soundverse.music observation", nil)
	}
	fileID := strings.TrimSpace(obs.Extra["file_id"])
	if !validSoundverseID(fileID) {
		return nil, dialectWireDecodeError(d.ID(), "file_id", "soundverse.music observation missing valid file_id", nil)
	}
	fileURL, err := resolveDialectEndpointURL(d.ID(), target, "/v1/files/"+url.PathEscape(fileID)+"/url")
	if err != nil {
		return nil, err
	}
	var out struct {
		ID      string `json:"file_id"`
		URL     string `json:"url"`
		MIME    string `json:"mime_type"`
		Expires string `json:"expires_at"`
	}
	_, _, err = doDialectJSONRequest(ctx, d, target, http.MethodGet, fileURL, "", nil, &out)
	if err != nil {
		return nil, err
	}
	if out.ID != fileID || strings.TrimSpace(out.URL) == "" {
		return nil, dialectWireDecodeError(d.ID(), "url", "soundverse.music file URL response invalid", nil)
	}
	if strings.TrimSpace(out.Expires) != "" {
		expires, parseErr := time.Parse(time.RFC3339Nano, out.Expires)
		if parseErr != nil || !expires.After(time.Now()) {
			return nil, dialectWireDecodeError(d.ID(), "expires_at", "soundverse.music signed download URL is expired or invalid", parseErr)
		}
	}
	raw, _, err := downloadDialectBinaryURL(ctx, d, target, out.URL, "audio/*", maxDialectAudioRespBytes, false, "")
	if err != nil {
		return nil, err
	}
	mimeType, rate, ch, durMs, err := validateDialectMusicAudio(ctx, d.ID(), raw, out.MIME)
	if err != nil {
		return nil, err
	}
	art := obs.Artifacts[0]
	art.MimeType = mimeType
	art.SizeBytes = int64(len(raw))
	art.SampleRateHz = rate
	art.Channels = ch
	art.DurationMs = durMs
	return map[string]*MediaArtifactBody{
		art.GetArtifactId(): {Bytes: raw},
	}, nil
}

func (d *SoundverseMusicDialect) GenerateMusic(
	ctx context.Context,
	target DialectTarget,
	req *MusicRequest,
	media mediacustody.ResolvedMedia,
) (*MediaResult, error) {
	receipt, err := d.SubmitMusic(ctx, target, req, media)
	if err != nil {
		return nil, err
	}
	return pollAsyncMusicToResult(ctx, d, target, receipt)
}

func pollAsyncMusicToResult(
	ctx context.Context,
	dialect AsyncMusicDialect,
	target DialectTarget,
	receipt *AsyncTaskReceipt,
) (*MediaResult, error) {
	if HasAsyncTaskPublisher(ctx) {
		_, pubErr := PublishAsyncTaskReceipt(ctx, receipt)
		return nil, pubErr
	}
	const maxPolls = 64
	for attempt := 0; attempt < maxPolls; attempt++ {
		if ctx != nil && ctx.Err() != nil {
			return nil, dialectTransportError(ctx, dialect.ID(), ctx.Err())
		}
		state, obs, err := dialect.ObserveTask(ctx, target, receipt)
		if err != nil {
			return nil, err
		}
		switch state {
		case AsyncTaskStateSucceeded:
			bodies, openErr := dialect.OpenArtifacts(ctx, target, receipt, obs)
			if openErr != nil {
				return nil, openErr
			}
			return &MediaResult{
				Artifacts:      obs.Artifacts,
				ArtifactBodies: bodies,
				Usage:          obs.Usage,
				ProviderJobID:  receipt.TaskID,
			}, nil
		case AsyncTaskStateFailed:
			if obs != nil && obs.Diagnostic != nil {
				return nil, aidiagnostic.New(
					codes.Internal,
					runtimev1.ReasonCode_AI_PROVIDER_INTERNAL,
					*obs.Diagnostic,
					FirstNonEmpty(obs.Diagnostic.UpstreamMessage, "async music task failed"),
				)
			}
			return nil, aidiagnostic.New(
				codes.Internal,
				runtimev1.ReasonCode_AI_PROVIDER_INTERNAL,
				aidiagnostic.ExecutionDiagnostic{
					Layer:     aidiagnostic.UpstreamOrEngine,
					Dialect:   dialect.ID(),
					Retryable: false,
				},
				"async music task failed",
			)
		case AsyncTaskStateCanceled:
			return nil, aidiagnostic.New(
				codes.Canceled,
				runtimev1.ReasonCode_AI_PROVIDER_TASK_CANCELED,
				aidiagnostic.ExecutionDiagnostic{
					Layer:     aidiagnostic.UpstreamOrEngine,
					Dialect:   dialect.ID(),
					Retryable: false,
				},
				"async music task was canceled",
			)
		default:
			wait := defaultAsyncPollInterval
			if obs != nil && obs.NextPollAfter > 0 {
				wait = obs.NextPollAfter
			}
			if waitErr := sleepWithContext(ctx, wait); waitErr != nil {
				return nil, dialectTransportError(ctx, dialect.ID(), waitErr)
			}
		}
	}
	return nil, dialectTransportError(ctx, dialect.ID(), context.DeadlineExceeded)
}

// ---------------------------------------------------------------------------
// 8. ElevenLabsSoundEffectsDialect ("elevenlabs.sound_effects")
// ---------------------------------------------------------------------------

// ElevenLabsSoundEffectsDialect implements SoundEffectDialect for ElevenLabs
// Sound Generation (POST /v1/sound-generation?output_format=mp3_44100_128).
type ElevenLabsSoundEffectsDialect struct{}

// NewElevenLabsSoundEffectsDialect constructs an ElevenLabsSoundEffectsDialect.
func NewElevenLabsSoundEffectsDialect() *ElevenLabsSoundEffectsDialect {
	return &ElevenLabsSoundEffectsDialect{}
}

func (d *ElevenLabsSoundEffectsDialect) ID() string { return DialectElevenLabsSoundEffects }
func (d *ElevenLabsSoundEffectsDialect) Capability() string {
	return aicapabilities.SoundEffectGenerate
}

func (d *ElevenLabsSoundEffectsDialect) Surface(_ *DialectQuirks) WireSurface {
	return WireSurface{
		SupportedFields: map[string]bool{
			"prompt":           true,
			"duration_sec":     true,
			"prompt_influence": true,
			"loop":             true,
			"output_format":    true,
		},
		SupportedOutputFormats: []string{"mp3", "wav", "pcm", "opus"},
	}
}

func (d *ElevenLabsSoundEffectsDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *ElevenLabsSoundEffectsDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectElevenLabsSoundEffects, status, body, hdr)
}

func (d *ElevenLabsSoundEffectsDialect) GenerateSoundEffect(
	ctx context.Context,
	target DialectTarget,
	req *SoundEffectRequest,
) (*MediaResult, error) {
	if err := validateDialectTarget(d.ID(), target); err != nil {
		return nil, err
	}
	if req == nil {
		return nil, dialectInputError(d.ID(), "request", "sound effect request is required", nil)
	}
	prompt := strings.TrimSpace(req.Prompt)
	if prompt == "" {
		return nil, dialectInputError(d.ID(), "prompt", "sound effect prompt is required", nil)
	}
	if req.DurationSec != nil && *req.DurationSec <= 0 {
		return nil, dialectInputError(d.ID(), "duration_sec", "duration_sec must be positive", nil)
	}
	if req.PromptInfluence != nil && (*req.PromptInfluence < 0 || *req.PromptInfluence > 1) {
		return nil, dialectInputError(d.ID(), "prompt_influence", "prompt_influence must be within [0, 1]", nil)
	}

	wireFmt, validateFmt, _, err := resolveElevenLabsDialectOutputFormat(FirstNonEmpty(req.OutputFormat, "mp3"), 0)
	if err != nil {
		return nil, dialectSurfaceError(d.ID(), "output_format", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, fmt.Sprintf("elevenlabs.sound_effects does not support output_format %q", req.OutputFormat))
	}

	body := map[string]any{
		"model_id": wireModelID(target),
		"text":     prompt,
		"loop":     req.Loop,
	}
	if req.DurationSec != nil {
		body["duration_seconds"] = *req.DurationSec
	}
	if req.PromptInfluence != nil {
		body["prompt_influence"] = *req.PromptInfluence
	}

	rawBody, err := json.Marshal(body)
	if err != nil {
		return nil, dialectInputError(d.ID(), "request", "marshal elevenlabs.sound_effects request", err)
	}
	targetURL, err := resolveDialectEndpointURL(d.ID(), target, "/v1/sound-generation")
	if err != nil {
		return nil, err
	}
	targetURL, err = appendQueryParam(targetURL, "output_format", wireFmt)
	if err != nil {
		return nil, dialectConfigError(d.ID(), "endpoint", "append sound-generation output_format query param", err)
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
		return nil, dialectWireDecodeError(d.ID(), "audio", "failed reading elevenlabs.sound_effects response", err)
	}
	return buildVerifiedAudioMediaResult(ctx, d.ID(), raw, validateFmt, nil, "", dialectTraceID(resp.Header))
}
