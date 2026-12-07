package nimillm

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strings"

	"github.com/hajimehoshi/go-mp3"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
)

var _ MusicDialect = (*OpenAIMusicCompatDialect)(nil)

// ---------------------------------------------------------------------------
// Shared internal helpers for Cloud MusicDialect implementations
// ---------------------------------------------------------------------------

func validateMusicDialectInput(
	dialectID string,
	target DialectTarget,
	req *MusicRequest,
	surface WireSurface,
	media mediacustody.ResolvedMedia,
) (string, error) {
	if err := validateDialectTarget(dialectID, target); err != nil {
		return "", err
	}
	if req == nil {
		return "", dialectInputError(dialectID, "request", "music request is required", nil)
	}
	prompt := strings.TrimSpace(req.Prompt)
	if prompt == "" {
		return "", dialectInputError(dialectID, "prompt", "music prompt is required", nil)
	}
	if req.Instrumental && !surface.SupportsField("instrumental") {
		return "", dialectSurfaceError(
			dialectID,
			"instrumental",
			runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
			fmt.Sprintf("%s does not support instrumental option", dialectID),
		)
	}
	if req.Instrumental && strings.TrimSpace(req.Lyrics) != "" {
		return "", dialectSurfaceError(
			dialectID,
			"lyrics",
			runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
			fmt.Sprintf("%s rejects lyrics when instrumental is true", dialectID),
		)
	}
	if strings.TrimSpace(req.NegativePrompt) != "" && !surface.SupportsField("negative_prompt") {
		return "", dialectSurfaceError(
			dialectID,
			"negative_prompt",
			runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
			fmt.Sprintf("%s does not support negative_prompt", dialectID),
		)
	}
	if strings.TrimSpace(req.Lyrics) != "" && !surface.SupportsField("lyrics") {
		return "", dialectSurfaceError(
			dialectID,
			"lyrics",
			runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
			fmt.Sprintf("%s does not support lyrics", dialectID),
		)
	}
	if strings.TrimSpace(req.Style) != "" && !surface.SupportsField("style") {
		return "", dialectSurfaceError(
			dialectID,
			"style",
			runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
			fmt.Sprintf("%s does not support style", dialectID),
		)
	}
	if strings.TrimSpace(req.Title) != "" && !surface.SupportsField("title") {
		return "", dialectSurfaceError(
			dialectID,
			"title",
			runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
			fmt.Sprintf("%s does not support title", dialectID),
		)
	}
	if outFmt := strings.ToLower(strings.TrimSpace(req.OutputFormat)); outFmt != "" {
		if surface.SupportsField("output_format") {
			if len(surface.SupportedOutputFormats) > 0 && !slices.Contains(surface.SupportedOutputFormats, outFmt) {
				return "", dialectSurfaceError(
					dialectID,
					"output_format",
					runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
					fmt.Sprintf("%s does not support output_format %q", dialectID, req.OutputFormat),
				)
			}
		} else if !(len(surface.SupportedOutputFormats) == 1 && surface.SupportedOutputFormats[0] == outFmt) {
			return "", dialectSurfaceError(
				dialectID,
				"output_format",
				runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
				fmt.Sprintf("%s does not support selectable output_format %q", dialectID, req.OutputFormat),
			)
		}
	}
	if req.Seed != nil && !surface.SupportsField("seed") {
		return "", dialectSurfaceError(
			dialectID,
			"seed",
			runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
			fmt.Sprintf("%s does not support seed", dialectID),
		)
	}
	if req.DurationSec != nil {
		if *req.DurationSec <= 0 {
			return "", dialectInputError(dialectID, "duration_sec", "duration_sec must be positive", nil)
		}
		if !surface.SupportsField("duration_sec") || (surface.MusicDuration != nil && !surface.MusicDuration.SendsDurationWire) {
			return "", dialectSurfaceError(
				dialectID,
				"duration_sec",
				runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
				fmt.Sprintf("%s does not support duration_sec", dialectID),
			)
		}
		if surface.MusicDuration != nil {
			if _, ok := surface.MusicDuration.ResolveSubmitDuration(*req.DurationSec); !ok {
				return "", dialectSurfaceError(
					dialectID,
					"duration_sec",
					runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
					fmt.Sprintf("%s duration_sec %d is outside supported range [%d, %d]", dialectID, *req.DurationSec, surface.MusicDuration.MinSeconds, surface.MusicDuration.MaxSeconds),
				)
			}
		}
	}
	if err := validateResolvedMediaAgainstSurface(dialectID, surface, media); err != nil {
		return "", err
	}
	return prompt, nil
}

func validateDialectMusicAudio(
	ctx context.Context,
	dialectID string,
	raw []byte,
	format string,
) (mimeType string, sampleRate int32, channels int32, durationMs int64, err error) {
	mimeType, sampleRate, channels, durationMs, err = validateDialectSpeechAudio(ctx, dialectID, raw, format, 0)
	if err != nil {
		fmtNorm := strings.ToLower(strings.TrimSpace(format))
		if fmtNorm == "" {
			fmtNorm = sniffAudioFormatToken(raw)
		}
		if fmtNorm == "mp3" || fmtNorm == "mpeg" || fmtNorm == "audio/mpeg" {
			if r, durMs, ok := validateMusicMP3Audio(ctx, raw); ok {
				return "audio/mpeg", r, 2, durMs, nil
			}
		}
	}
	return mimeType, sampleRate, channels, durationMs, err
}

func buildVerifiedAudioMediaResult(
	ctx context.Context,
	dialectID string,
	raw []byte,
	format string,
	usage *runtimev1.UsageStats,
	providerJobID string,
	traceID string,
) (*MediaResult, error) {
	mimeType, sampleRate, channels, durationMs, err := validateDialectMusicAudio(ctx, dialectID, raw, format)
	if err != nil {
		return nil, err
	}
	art := BinaryArtifact(mimeType, raw, map[string]any{"dialect": dialectID})
	art.Bytes = nil
	art.SampleRateHz = sampleRate
	art.Channels = channels
	art.DurationMs = durationMs
	res := buildMediaResultFromArtifact(art, raw, usage, providerJobID)
	res.TraceID = traceID
	return res, nil
}

func validateMusicMP3Audio(ctx context.Context, audio []byte) (sampleRate int32, durationMs int64, valid bool) {
	defer func() {
		if recover() != nil {
			valid = false
		}
	}()
	if len(audio) < 4 || len(audio) > maxDialectAudioRespBytes {
		return 0, 0, false
	}
	if string(audio[:3]) != "ID3" && (audio[0] != 0xFF || audio[1]&0xE0 != 0xE0) {
		return 0, 0, false
	}
	dec, err := mp3.NewDecoder(bytes.NewReader(audio))
	if err != nil || dec.SampleRate() <= 0 {
		return 0, 0, false
	}
	decoded, err := io.Copy(io.Discard, dec)
	if err != nil || decoded <= 0 || (ctx != nil && ctx.Err() != nil) {
		return 0, 0, false
	}
	return int32(dec.SampleRate()), decoded * 1000 / int64(dec.SampleRate()*4), true
}

// ---------------------------------------------------------------------------
// OpenAIMusicCompatDialect ("openai.music_compat")
// ---------------------------------------------------------------------------

// OpenAIMusicCompatDialect implements MusicDialect for OpenAI-compatible
// synchronous music generation endpoints (POST /music/generate).
type OpenAIMusicCompatDialect struct{}

// NewOpenAIMusicCompatDialect constructs an OpenAIMusicCompatDialect.
func NewOpenAIMusicCompatDialect() *OpenAIMusicCompatDialect {
	return &OpenAIMusicCompatDialect{}
}

func (d *OpenAIMusicCompatDialect) ID() string         { return DialectOpenAIMusicCompat }
func (d *OpenAIMusicCompatDialect) Capability() string { return aicapabilities.MusicGenerate }

func (d *OpenAIMusicCompatDialect) Surface(_ *DialectQuirks) WireSurface {
	return WireSurface{
		SupportedFields: map[string]bool{
			"prompt":          true,
			"negative_prompt": true,
			"lyrics":          true,
			"style":           true,
			"title":           true,
			"instrumental":    true,
			"duration_sec":    true,
			"output_format":   true,
			"seed":            true,
		},
		SupportedOutputFormats: []string{"mp3", "wav", "flac", "opus"},
		MusicDuration: &MusicDurationPolicy{
			SendsDurationWire:      true,
			MinSeconds:             1,
			DefaultSeconds:         30,
			MaxSeconds:             600,
			MeasuredCeilingSeconds: 600,
		},
	}
}

func (d *OpenAIMusicCompatDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *OpenAIMusicCompatDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectOpenAIMusicCompat, status, body, hdr)
}

func (d *OpenAIMusicCompatDialect) GenerateMusic(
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

	outFmt := strings.ToLower(strings.TrimSpace(req.OutputFormat))
	if outFmt != "" {
		switch outFmt {
		case "mp3", "wav", "flac", "opus":
		default:
			return nil, dialectSurfaceError(d.ID(), "output_format", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, fmt.Sprintf("openai.music_compat does not support output_format %q", req.OutputFormat))
		}
	}

	payload := map[string]any{
		"model":        wireModelID(target),
		"prompt":       prompt,
		"instrumental": req.Instrumental,
	}
	if neg := strings.TrimSpace(req.NegativePrompt); neg != "" {
		payload["negative_prompt"] = neg
	}
	if lyrics := strings.TrimSpace(req.Lyrics); lyrics != "" {
		payload["lyrics"] = lyrics
	}
	if style := strings.TrimSpace(req.Style); style != "" {
		payload["style"] = style
	}
	if title := strings.TrimSpace(req.Title); title != "" {
		payload["title"] = title
	}
	if dur, ok := surface.MusicDuration.WireDurationSeconds(req.DurationSec); ok {
		payload["duration_seconds"] = dur
	}
	if outFmt != "" {
		payload["output_format"] = outFmt
	}
	if req.Seed != nil {
		payload["seed"] = *req.Seed
	}

	rawBody, err := json.Marshal(payload)
	if err != nil {
		return nil, dialectInputError(d.ID(), "request", "marshal openai.music_compat request", err)
	}
	resource := FirstNonEmpty(dialectQuirkValue(target.Quirks, "music_path"), "/music/generate")
	targetURL, err := resolveOpenAIDialectURL(d.ID(), target, resource)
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
		"audio/*, application/json",
		"",
		bytes.NewReader(rawBody),
	)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()

	raw, err := readLimitedResponseBody(resp.Body, maxDialectAudioRespBytes)
	if err != nil {
		return nil, dialectWireDecodeError(d.ID(), "response", "failed reading openai.music_compat response", err)
	}
	traceID := dialectTraceID(resp.Header)
	ct := strings.ToLower(strings.TrimSpace(resp.Header.Get("Content-Type")))

	var (
		audioBytes    []byte
		providerJobID string
	)
	if strings.Contains(ct, "application/json") || (len(raw) > 0 && bytes.HasPrefix(bytes.TrimSpace(raw), []byte("{"))) {
		var env map[string]any
		if err := json.Unmarshal(raw, &env); err != nil {
			return nil, dialectWireDecodeError(d.ID(), "response", "openai.music_compat returned invalid JSON", err)
		}
		providerJobID = strings.TrimSpace(FirstNonEmpty(ValueAsString(env["id"]), ValueAsString(MapField(env["data"], "id"))))
		b64 := strings.TrimSpace(FirstNonEmpty(
			ValueAsString(env["audio"]),
			ValueAsString(env["audio_base64"]),
			ValueAsString(MapField(env["data"], "audio")),
			ValueAsString(MapField(env["data"], "audio_base64")),
		))
		audioURL := strings.TrimSpace(FirstNonEmpty(
			ValueAsString(env["audio_url"]),
			ValueAsString(env["url"]),
			ValueAsString(MapField(env["data"], "audio_url")),
			ValueAsString(MapField(env["data"], "url")),
		))
		if b64 != "" {
			decoded, ok := DecodeBase64ArtifactPayload(b64)
			if !ok || len(decoded) == 0 {
				return nil, dialectWireDecodeError(d.ID(), "audio", "openai.music_compat base64 audio decode failed", nil)
			}
			audioBytes = decoded
		} else if audioURL != "" {
			downloaded, _, dlErr := downloadDialectBinaryURL(ctx, d, target, audioURL, "audio/*,application/octet-stream", maxDialectAudioRespBytes, false, "")
			if dlErr != nil {
				return nil, dlErr
			}
			audioBytes = downloaded
		} else {
			return nil, dialectWireDecodeError(d.ID(), "audio", "openai.music_compat JSON response missing audio payload or url", nil)
		}
	} else {
		audioBytes = raw
	}

	return buildVerifiedAudioMediaResult(ctx, d.ID(), audioBytes, outFmt, nil, providerJobID, traceID)
}
