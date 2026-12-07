package nimillm

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"math"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"strings"

	"google.golang.org/grpc/codes"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
)

var (
	_ TranscribeDialect = (*OpenAIAudioTranscriptionsDialect)(nil)
	_ TranscribeDialect = (*OpenAIChatTranscribeDialect)(nil)
)

// ---------------------------------------------------------------------------
// Shared internal helpers for cloud TranscribeDialect implementations
// ---------------------------------------------------------------------------

func validateTranscribeDialectInput(
	dialectID string,
	target DialectTarget,
	req *TranscribeRequest,
	surface WireSurface,
	media mediacustody.ResolvedMedia,
) (mediacustody.CapturedInput, error) {
	if err := validateDialectTarget(dialectID, target); err != nil {
		return mediacustody.CapturedInput{}, err
	}
	if req == nil {
		return mediacustody.CapturedInput{}, dialectInputError(dialectID, "request", "transcribe request is required", nil)
	}
	if req.LocalOnly {
		return mediacustody.CapturedInput{}, aidiagnostic.New(
			codes.FailedPrecondition,
			runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED,
			aidiagnostic.ExecutionDiagnostic{
				Layer:     aidiagnostic.ConfigOrRouting,
				Dialect:   dialectID,
				Field:     "local_only",
				Retryable: false,
			},
			fmt.Sprintf("cloud dialect %s cannot serve local_only transcription requests", dialectID),
		)
	}
	if err := validateResolvedMediaAgainstSurface(dialectID, surface, media); err != nil {
		return mediacustody.CapturedInput{}, err
	}
	sources := orderedMediaByRole(media, mediacustody.RoleSource)
	if len(sources) == 0 {
		return mediacustody.CapturedInput{}, dialectInputError(dialectID, string(mediacustody.RoleSource), "audio source media input is required", nil)
	}
	return sources[0], nil
}

func secondsToMilliseconds(sec float64) int64 {
	if math.IsNaN(sec) || math.IsInf(sec, 0) || sec <= 0 {
		return 0
	}
	return int64(math.Round(sec * 1000))
}

// ---------------------------------------------------------------------------
// 1. OpenAIAudioTranscriptionsDialect ("openai.audio_transcriptions")
// ---------------------------------------------------------------------------

// OpenAIAudioTranscriptionsDialect implements TranscribeDialect for canonical
// D-02 wire dialect "openai.audio_transcriptions": multipart
// POST /audio/transcriptions across json/text/verbose_json/diarized_json/srt/vtt
// plus QuirkFlagOpenRouterAudioJSON JSON chat-audio transcription.
type OpenAIAudioTranscriptionsDialect struct{}

// NewOpenAIAudioTranscriptionsDialect constructs an OpenAIAudioTranscriptionsDialect.
func NewOpenAIAudioTranscriptionsDialect() *OpenAIAudioTranscriptionsDialect {
	return &OpenAIAudioTranscriptionsDialect{}
}

func (d *OpenAIAudioTranscriptionsDialect) ID() string         { return DialectOpenAIAudioTranscriptions }
func (d *OpenAIAudioTranscriptionsDialect) Capability() string { return aicapabilities.AudioTranscribe }

func (d *OpenAIAudioTranscriptionsDialect) Surface(quirks *DialectQuirks) WireSurface {
	isOpenRouterJSON := dialectQuirkFlag(quirks, QuirkFlagOpenRouterAudioJSON)
	fields := map[string]bool{
		"language":                true,
		"prompt":                  !isOpenRouterJSON,
		"response_format":         true,
		"timestamp_granularities": !isOpenRouterJSON && !dialectQuirkFlag(quirks, "disable_timestamps"),
		"diarize":                 !isOpenRouterJSON && !dialectQuirkFlag(quirks, "disable_diarize"),
	}
	return WireSurface{
		SupportedInputRoles: map[mediacustody.Role]MediaRoleSurface{
			mediacustody.RoleSource: {
				Role:       mediacustody.RoleSource,
				MediaKinds: []mediacustody.MediaKind{mediacustody.MediaKindAudio},
				MinItems:   1,
				MaxItems:   1,
				MaxBytes:   maxOpenAITranscriptionUploadBytes,
				AcceptedMIMEs: []string{
					"audio/wav", "audio/x-wav", "audio/wave",
					"audio/mpeg", "audio/mp3",
					"audio/mp4", "audio/m4a", "audio/x-m4a",
					"audio/webm", "audio/ogg", "audio/flac",
				},
				AllowRemoteHTTPS: false,
			},
		},
		SupportedFields:        fields,
		SupportedOutputFormats: []string{"json", "text", "verbose_json", "diarized_json", "srt", "vtt"},
	}
}

func (d *OpenAIAudioTranscriptionsDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), maxOpenAITranscriptionUploadBytes)
}

func (d *OpenAIAudioTranscriptionsDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectOpenAIAudioTranscriptions, status, body, hdr)
}

func resolveOpenAITranscribeFormat(dialectID string, req *TranscribeRequest) (string, error) {
	rawFmt := strings.ToLower(strings.TrimSpace(req.ResponseFormat))
	for _, g := range req.TimestampGranularities {
		gn := strings.ToLower(strings.TrimSpace(g))
		if gn != "word" && gn != "segment" {
			return "", dialectSurfaceError(dialectID, "timestamp_granularities", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, fmt.Sprintf("unsupported timestamp granularity %q", g))
		}
	}
	if rawFmt == "" {
		if req.Diarize {
			return "diarized_json", nil
		}
		if len(req.TimestampGranularities) > 0 {
			return "verbose_json", nil
		}
		return "json", nil
	}
	switch rawFmt {
	case "json", "text", "verbose_json", "diarized_json", "srt", "vtt":
	default:
		return "", dialectSurfaceError(dialectID, "response_format", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, fmt.Sprintf("openai.audio_transcriptions does not support response_format %q", req.ResponseFormat))
	}
	if len(req.TimestampGranularities) > 0 && rawFmt != "verbose_json" && rawFmt != "diarized_json" {
		return "", dialectSurfaceError(dialectID, "timestamp_granularities", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "timestamp_granularities requires response_format verbose_json or diarized_json")
	}
	return rawFmt, nil
}

func (d *OpenAIAudioTranscriptionsDialect) Transcribe(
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
	audioBytes, audioMIME, err := readDialectMediaBytes(ctx, d.ID(), media, source)
	if err != nil {
		return nil, err
	}
	if len(audioBytes) == 0 {
		return nil, dialectInputError(d.ID(), string(mediacustody.RoleSource), "audio source bytes are empty", nil)
	}
	if dialectQuirkFlag(target.Quirks, QuirkFlagOpenRouterAudioJSON) {
		return d.transcribeOpenRouterAudioJSON(ctx, target, req, audioBytes, audioMIME)
	}

	respFormat, err := resolveOpenAITranscribeFormat(d.ID(), req)
	if err != nil {
		return nil, err
	}

	provider := strings.ToLower(strings.TrimSpace(target.Provider))
	omitResponseFormat := provider == "siliconflow" || dialectQuirkFlag(target.Quirks, "omit_response_format")
	isTogether := provider == "together"

	var buf bytes.Buffer
	writer := multipart.NewWriter(&buf)
	if err := writer.WriteField("model", wireModelID(target)); err != nil {
		return nil, dialectInputError(d.ID(), "model", "write multipart model field", err)
	}
	if !omitResponseFormat {
		if err := writer.WriteField("response_format", respFormat); err != nil {
			return nil, dialectInputError(d.ID(), "response_format", "write multipart response_format field", err)
		}
	}
	lang := strings.TrimSpace(req.Language)
	if lang == "" && (isTogether || dialectQuirkFlag(target.Quirks, "default_language_auto")) {
		lang = "auto"
	}
	if lang != "" {
		fieldName := "language"
		if dialectQuirkFlag(target.Quirks, "use_languages_array") {
			fieldName = "languages[]"
		}
		if err := writer.WriteField(fieldName, lang); err != nil {
			return nil, dialectInputError(d.ID(), "language", "write multipart language field", err)
		}
	}
	if strings.TrimSpace(req.Prompt) != "" {
		if err := writer.WriteField("prompt", req.Prompt); err != nil {
			return nil, dialectInputError(d.ID(), "prompt", "write multipart prompt field", err)
		}
	}
	if req.Diarize && dialectQuirkFlag(target.Quirks, "mistral_diarize") {
		if err := writer.WriteField("diarize", "true"); err != nil {
			return nil, dialectInputError(d.ID(), "diarize", "write multipart diarize field", err)
		}
		if len(req.TimestampGranularities) == 0 {
			if err := writer.WriteField("timestamp_granularities", "segment"); err != nil {
				return nil, dialectInputError(d.ID(), "timestamp_granularities", "write multipart timestamp_granularities field", err)
			}
		}
	}
	if isTogether && len(req.TimestampGranularities) > 0 {
		if err := writer.WriteField("timestamp_granularities", "word"); err != nil {
			return nil, dialectInputError(d.ID(), "timestamp_granularities", "write multipart timestamp_granularities field", err)
		}
	} else {
		for _, g := range req.TimestampGranularities {
			fieldName := "timestamp_granularities[]"
			if dialectQuirkFlag(target.Quirks, "mistral_diarize") {
				fieldName = "timestamp_granularities"
			}
			if err := writer.WriteField(fieldName, strings.ToLower(strings.TrimSpace(g))); err != nil {
				return nil, dialectInputError(d.ID(), "timestamp_granularities", "write multipart timestamp_granularities field", err)
			}
		}
	}
	filename := audioFilenameForMIME("audio", audioMIME)
	partMIME := strings.TrimSpace(audioMIME)
	if partMIME == "" {
		partMIME = "application/octet-stream"
	}
	partHeader := make(textproto.MIMEHeader)
	escapedName := strings.NewReplacer("\\", "\\\\", `"`, `\"`).Replace(filename)
	partHeader.Set("Content-Disposition", fmt.Sprintf(`form-data; name="file"; filename="%s"`, escapedName))
	partHeader.Set("Content-Type", partMIME)
	part, err := writer.CreatePart(partHeader)
	if err != nil {
		return nil, dialectInputError(d.ID(), "file", "create multipart audio file part", err)
	}
	if _, err := part.Write(audioBytes); err != nil {
		return nil, dialectInputError(d.ID(), "file", "write multipart audio file bytes", err)
	}
	if err := writer.Close(); err != nil {
		return nil, dialectInputError(d.ID(), "request", "close multipart form", err)
	}

	resource := FirstNonEmpty(dialectQuirkValue(target.Quirks, QuirkValueTranscribePath), "/audio/transcriptions")
	targetURL, err := resolveOpenAIDialectURL(d.ID(), target, resource)
	if err != nil {
		return nil, err
	}
	accept := "application/json"
	if respFormat == "text" || respFormat == "srt" || respFormat == "vtt" {
		accept = "text/plain, application/json"
	}
	resp, err := doDialectHTTPRequest(ctx, d, target, http.MethodPost, targetURL, writer.FormDataContentType(), accept, "", &buf)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()

	rawResp, err := readLimitedResponseBody(resp.Body, maxDialectJSONRespBytes)
	if err != nil {
		return nil, dialectWireDecodeError(d.ID(), "response", "failed reading transcription response body", err)
	}
	traceID := dialectTraceID(resp.Header)

	switch respFormat {
	case "text", "srt", "vtt":
		text := strings.TrimSpace(string(rawResp))
		if text == "" {
			return nil, dialectWireDecodeError(d.ID(), "text", fmt.Sprintf("openai.audio_transcriptions %s response is empty", respFormat), nil)
		}
		return &TranscribeResponse{
			Text:    text,
			TraceID: traceID,
		}, nil
	case "json", "verbose_json", "diarized_json":
		respOut, decErr := d.decodeStructuredTranscription(rawResp, respFormat, traceID)
		if decErr != nil {
			return nil, decErr
		}
		if respOut.DurationMs == 0 && len(audioBytes) >= 44 {
			if r, size, align, _, wavErr := inspectFiniteWAVEncoding(audioBytes, 1); wavErr == nil && r > 0 && align > 0 {
				respOut.DurationMs = int64(size) * 1000 / int64(uint64(r)*uint64(align))
			}
		}
		return respOut, nil
	default:
		return nil, dialectWireDecodeError(d.ID(), "response_format", fmt.Sprintf("unexpected response_format %q", respFormat), nil)
	}
}

func (d *OpenAIAudioTranscriptionsDialect) decodeStructuredTranscription(raw []byte, respFormat, traceID string) (*TranscribeResponse, error) {
	var payload struct {
		Text      *string `json:"text"`
		Language  *string `json:"language"`
		Languages []struct {
			Code string `json:"code"`
		} `json:"languages"`
		Duration *float64 `json:"duration"`
		Segments []struct {
			ID        int32   `json:"id"`
			Start     float64 `json:"start"`
			End       float64 `json:"end"`
			Text      string  `json:"text"`
			Speaker   string  `json:"speaker"`
			SpeakerID string  `json:"speaker_id"`
			Words     []struct {
				Word    string  `json:"word"`
				Start   float64 `json:"start"`
				End     float64 `json:"end"`
				Speaker string  `json:"speaker"`
			} `json:"words"`
		} `json:"segments"`
		Words []struct {
			Word    string  `json:"word"`
			Start   float64 `json:"start"`
			End     float64 `json:"end"`
			Speaker string  `json:"speaker"`
		} `json:"words"`
		Usage *struct {
			Type         string `json:"type"`
			InputTokens  *int64 `json:"input_tokens"`
			OutputTokens *int64 `json:"output_tokens"`
		} `json:"usage"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return nil, dialectWireDecodeError(d.ID(), "response", "openai.audio_transcriptions response is not valid JSON", err)
	}
	if payload.Text == nil || strings.TrimSpace(*payload.Text) == "" {
		return nil, dialectWireDecodeError(d.ID(), "text", "openai.audio_transcriptions response missing text", nil)
	}

	out := &TranscribeResponse{
		Text:    strings.TrimSpace(*payload.Text),
		TraceID: traceID,
	}
	rawLang := ""
	if payload.Language != nil && strings.TrimSpace(*payload.Language) != "" {
		rawLang = strings.TrimSpace(*payload.Language)
	} else if len(payload.Languages) > 0 && strings.TrimSpace(payload.Languages[0].Code) != "" {
		rawLang = strings.TrimSpace(payload.Languages[0].Code)
	}
	if rawLang != "" {
		if mapped, ok := openAIWhisperReportedLanguageCode(rawLang); ok {
			out.Language = mapped
		} else {
			out.Language = rawLang
		}
	}
	if payload.Duration != nil && *payload.Duration > 0 {
		out.DurationMs = secondsToMilliseconds(*payload.Duration)
	}

	if respFormat == "verbose_json" || respFormat == "diarized_json" {
		for _, seg := range payload.Segments {
			s := TranscribeSegment{
				ID:      seg.ID,
				StartMs: secondsToMilliseconds(seg.Start),
				EndMs:   secondsToMilliseconds(seg.End),
				Text:    strings.TrimSpace(seg.Text),
				Speaker: FirstNonEmpty(strings.TrimSpace(seg.Speaker), strings.TrimSpace(seg.SpeakerID)),
			}
			for _, w := range seg.Words {
				s.Words = append(s.Words, TranscribeWord{
					Word:    w.Word,
					StartMs: secondsToMilliseconds(w.Start),
					EndMs:   secondsToMilliseconds(w.End),
					Speaker: FirstNonEmpty(strings.TrimSpace(w.Speaker), s.Speaker),
				})
			}
			out.Segments = append(out.Segments, s)
		}
		if len(out.Segments) == 0 && len(payload.Words) > 0 {
			words := make([]TranscribeWord, 0, len(payload.Words))
			var startMs, endMs int64
			for i, w := range payload.Words {
				ws := secondsToMilliseconds(w.Start)
				we := secondsToMilliseconds(w.End)
				if i == 0 {
					startMs = ws
				}
				if we > endMs {
					endMs = we
				}
				words = append(words, TranscribeWord{
					Word:    w.Word,
					StartMs: ws,
					EndMs:   we,
					Speaker: strings.TrimSpace(w.Speaker),
				})
			}
			out.Segments = []TranscribeSegment{{
				ID:      0,
				StartMs: startMs,
				EndMs:   endMs,
				Text:    out.Text,
				Words:   words,
			}}
		}
	}

	if payload.Usage != nil && payload.Usage.Type == "tokens" &&
		payload.Usage.InputTokens != nil && payload.Usage.OutputTokens != nil &&
		*payload.Usage.InputTokens >= 0 && *payload.Usage.OutputTokens >= 0 {
		out.Usage = &runtimev1.UsageStats{
			InputTokens:  *payload.Usage.InputTokens,
			OutputTokens: *payload.Usage.OutputTokens,
		}
	}
	return out, nil
}

func (d *OpenAIAudioTranscriptionsDialect) transcribeOpenRouterAudioJSON(
	ctx context.Context,
	target DialectTarget,
	req *TranscribeRequest,
	audioBytes []byte,
	audioMIME string,
) (*TranscribeResponse, error) {
	if req.Diarize {
		return nil, dialectSurfaceError(d.ID(), "diarize", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "openrouter_audio_json does not support diarization")
	}
	if len(req.TimestampGranularities) > 0 {
		return nil, dialectSurfaceError(d.ID(), "timestamp_granularities", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "openrouter_audio_json does not support timestamp_granularities")
	}
	if strings.TrimSpace(req.Prompt) != "" {
		return nil, dialectSurfaceError(d.ID(), "prompt", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "openrouter_audio_json does not support prompt")
	}
	audioFmt, ok := openAIAudioFormatFromMIME(audioMIME)
	if !ok {
		audioFmt = "wav"
	}
	payload := map[string]any{
		"model": wireModelID(target),
		"input_audio": map[string]any{
			"data":   base64.StdEncoding.EncodeToString(audioBytes),
			"format": audioFmt,
		},
		"response_format": "json",
	}
	if lang := strings.TrimSpace(req.Language); lang != "" {
		payload["language"] = lang
	}
	resource := FirstNonEmpty(dialectQuirkValue(target.Quirks, QuirkValueTranscribePath), "/audio/transcriptions")
	targetURL, err := resolveOpenAIDialectURL(d.ID(), target, resource)
	if err != nil {
		return nil, err
	}
	var out struct {
		Text     *string `json:"text"`
		Language *string `json:"language"`
		Words    []struct {
			Word  string   `json:"word"`
			Start *float64 `json:"start"`
			End   *float64 `json:"end"`
		} `json:"words"`
		Usage *struct {
			InputTokens  *int64 `json:"input_tokens"`
			OutputTokens *int64 `json:"output_tokens"`
			PromptTokens *int64 `json:"prompt_tokens"`
			CompTokens   *int64 `json:"completion_tokens"`
		} `json:"usage"`
	}
	hdr, _, err := doDialectJSONRequest(ctx, d, target, http.MethodPost, targetURL, "", payload, &out)
	if err != nil {
		return nil, err
	}
	if out.Text == nil || strings.TrimSpace(*out.Text) == "" {
		return nil, dialectWireDecodeError(d.ID(), "text", "openrouter_audio_json response missing transcript text", nil)
	}
	resp := &TranscribeResponse{
		Text:    strings.TrimSpace(*out.Text),
		TraceID: dialectTraceID(hdr),
	}
	if out.Language != nil && strings.TrimSpace(*out.Language) != "" {
		if mapped, ok := openAIWhisperReportedLanguageCode(strings.TrimSpace(*out.Language)); ok {
			resp.Language = mapped
		} else {
			resp.Language = strings.TrimSpace(*out.Language)
		}
	}
	if out.Usage != nil {
		inTok := out.Usage.InputTokens
		outTok := out.Usage.OutputTokens
		if inTok == nil {
			inTok = out.Usage.PromptTokens
		}
		if outTok == nil {
			outTok = out.Usage.CompTokens
		}
		if inTok != nil && *inTok >= 0 && outTok != nil && *outTok >= 0 {
			resp.Usage = &runtimev1.UsageStats{
				InputTokens:  *inTok,
				OutputTokens: *outTok,
			}
		}
	}
	return resp, nil
}

// ---------------------------------------------------------------------------
// 2. OpenAIChatTranscribeDialect ("openai.chat_transcribe") — MiMo ASR
// ---------------------------------------------------------------------------

// OpenAIChatTranscribeDialect implements TranscribeDialect for MiMo
// /chat/completions audio transcription.
type OpenAIChatTranscribeDialect struct{}

// NewOpenAIChatTranscribeDialect constructs an OpenAIChatTranscribeDialect.
func NewOpenAIChatTranscribeDialect() *OpenAIChatTranscribeDialect {
	return &OpenAIChatTranscribeDialect{}
}

func (d *OpenAIChatTranscribeDialect) ID() string         { return DialectOpenAIChatTranscribe }
func (d *OpenAIChatTranscribeDialect) Capability() string { return aicapabilities.AudioTranscribe }

func (d *OpenAIChatTranscribeDialect) Surface(_ *DialectQuirks) WireSurface {
	return WireSurface{
		SupportedInputRoles: map[mediacustody.Role]MediaRoleSurface{
			mediacustody.RoleSource: {
				Role:             mediacustody.RoleSource,
				MediaKinds:       []mediacustody.MediaKind{mediacustody.MediaKindAudio},
				MinItems:         1,
				MaxItems:         1,
				MaxBytes:         maxOpenAITranscriptionUploadBytes,
				AcceptedMIMEs:    []string{"audio/wav", "audio/x-wav", "audio/wave", "audio/mpeg", "audio/mp3"},
				AllowRemoteHTTPS: false,
			},
		},
		SupportedFields: map[string]bool{
			"language": true,
			"prompt":   true,
		},
		SupportedOutputFormats: []string{"text", "json"},
	}
}

func (d *OpenAIChatTranscribeDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), maxOpenAITranscriptionUploadBytes)
}

func (d *OpenAIChatTranscribeDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectOpenAIChatTranscribe, status, body, hdr)
}

func (d *OpenAIChatTranscribeDialect) Transcribe(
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
		return nil, dialectSurfaceError(d.ID(), "diarize", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "openai.chat_transcribe does not support diarization")
	}
	if len(req.TimestampGranularities) > 0 {
		return nil, dialectSurfaceError(d.ID(), "timestamp_granularities", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "openai.chat_transcribe does not support timestamp_granularities")
	}
	if rf := strings.ToLower(strings.TrimSpace(req.ResponseFormat)); rf != "" && rf != "text" && rf != "json" {
		return nil, dialectSurfaceError(d.ID(), "response_format", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, fmt.Sprintf("openai.chat_transcribe does not support response_format %q", req.ResponseFormat))
	}

	dataURI, err := encodeDialectMediaDataURI(ctx, d.ID(), media, source, "audio/wav")
	if err != nil {
		return nil, err
	}
	lang := strings.ToLower(strings.TrimSpace(req.Language))
	if lang == "" {
		lang = "auto"
	}
	messages := []map[string]any{}
	if prompt := strings.TrimSpace(req.Prompt); prompt != "" {
		messages = append(messages, map[string]any{
			"role":    "system",
			"content": prompt,
		})
	}
	messages = append(messages, map[string]any{
		"role": "user",
		"content": []map[string]any{
			{
				"type": "input_audio",
				"input_audio": map[string]any{
					"data": dataURI,
				},
			},
		},
	})
	payload := map[string]any{
		"model":    wireModelID(target),
		"messages": messages,
		"asr_options": map[string]any{
			"language": lang,
		},
	}

	resource := FirstNonEmpty(dialectQuirkValue(target.Quirks, QuirkValueTranscribePath), "/chat/completions")
	targetURL, err := resolveOpenAIDialectURL(d.ID(), target, resource)
	if err != nil {
		return nil, err
	}
	var respBody map[string]any
	hdr, _, err := doDialectJSONRequest(ctx, d, target, http.MethodPost, targetURL, "", payload, &respBody)
	if err != nil {
		return nil, err
	}
	text := strings.TrimSpace(extractChatCompletionMessageText(respBody))
	if text == "" {
		return nil, dialectWireDecodeError(d.ID(), "text", "openai.chat_transcribe response missing transcript text", nil)
	}
	return &TranscribeResponse{
		Text:    text,
		Usage:   reportedChatCompletionUsage(respBody),
		TraceID: dialectTraceID(hdr),
	}, nil
}

// openAIWhisperReportedLanguageCode maps Whisper verbose_json full language
// names to ISO-639-1 codes. Convert only the actual report; never guess from text.
func openAIWhisperReportedLanguageCode(name string) (string, bool) {
	if name == "" || strings.TrimSpace(name) != name {
		return "", false
	}
	code, ok := map[string]string{
		"english": "en", "chinese": "zh", "german": "de", "spanish": "es",
		"russian": "ru", "korean": "ko", "french": "fr", "japanese": "ja",
		"portuguese": "pt", "turkish": "tr", "polish": "pl", "catalan": "ca",
		"dutch": "nl", "arabic": "ar", "swedish": "sv", "italian": "it",
		"indonesian": "id", "hindi": "hi", "finnish": "fi", "vietnamese": "vi",
		"hebrew": "he", "ukrainian": "uk", "greek": "el", "malay": "ms",
		"czech": "cs", "romanian": "ro", "danish": "da", "hungarian": "hu",
		"tamil": "ta", "norwegian": "no", "thai": "th", "urdu": "ur",
		"croatian": "hr", "bulgarian": "bg", "lithuanian": "lt", "latin": "la",
		"maori": "mi", "malayalam": "ml", "welsh": "cy", "slovak": "sk",
		"telugu": "te", "persian": "fa", "latvian": "lv", "bengali": "bn",
		"serbian": "sr", "azerbaijani": "az", "slovenian": "sl", "kannada": "kn",
		"estonian": "et", "macedonian": "mk", "breton": "br", "basque": "eu",
		"icelandic": "is", "armenian": "hy", "nepali": "ne", "mongolian": "mn",
		"bosnian": "bs", "kazakh": "kk", "albanian": "sq", "swahili": "sw",
		"galician": "gl", "marathi": "mr", "punjabi": "pa", "sinhala": "si",
		"khmer": "km", "shona": "sn", "yoruba": "yo", "somali": "so",
		"afrikaans": "af", "occitan": "oc", "georgian": "ka", "belarusian": "be",
		"tajik": "tg", "sindhi": "sd", "gujarati": "gu", "amharic": "am",
		"yiddish": "yi", "lao": "lo", "uzbek": "uz", "faroese": "fo",
		"haitian creole": "ht", "pashto": "ps", "turkmen": "tk", "nynorsk": "nn",
		"maltese": "mt", "sanskrit": "sa", "luxembourgish": "lb", "myanmar": "my",
		"tibetan": "bo", "tagalog": "tl", "malagasy": "mg", "assamese": "as",
		"tatar": "tt", "hawaiian": "haw", "lingala": "ln", "hausa": "ha",
		"bashkir": "ba", "javanese": "jw", "sundanese": "su", "cantonese": "yue",
		"burmese": "my", "valencian": "ca", "flemish": "nl", "haitian": "ht",
		"letzeburgesch": "lb", "pushto": "ps", "panjabi": "pa", "moldavian": "ro",
		"moldovan": "ro", "sinhalese": "si", "castilian": "es", "mandarin": "zh",
	}[strings.ToLower(name)]
	return code, ok
}
