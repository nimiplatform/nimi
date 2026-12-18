package nimillm

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"mime/multipart"
	"net/http"
	"strconv"
	"strings"
	"unicode"

	"github.com/google/uuid"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
)

var (
	_ TranscribeDialect = (*GeminiTranscribeDialect)(nil)
	_ TranscribeDialect = (*DashScopeASRDialect)(nil)
	_ TranscribeDialect = (*OpenSpeechASRDialect)(nil)
	_ TranscribeDialect = (*XAITranscribeDialect)(nil)
)

// ---------------------------------------------------------------------------
// 1. GeminiTranscribeDialect ("gemini.transcribe")
// ---------------------------------------------------------------------------

// GeminiTranscribeDialect implements TranscribeDialect for Google Gemini
// stateless native Interactions inline transcription (POST /v1beta/interactions).
type GeminiTranscribeDialect struct{}

// NewGeminiTranscribeDialect constructs a GeminiTranscribeDialect.
func NewGeminiTranscribeDialect() *GeminiTranscribeDialect {
	return &GeminiTranscribeDialect{}
}

func (d *GeminiTranscribeDialect) ID() string         { return DialectGeminiTranscribe }
func (d *GeminiTranscribeDialect) Capability() string { return aicapabilities.AudioTranscribe }

func (d *GeminiTranscribeDialect) Surface(_ *DialectQuirks) WireSurface {
	return WireSurface{
		SupportedInputRoles: map[mediacustody.Role]MediaRoleSurface{
			mediacustody.RoleSource: {
				Role:             mediacustody.RoleSource,
				MediaKinds:       []mediacustody.MediaKind{mediacustody.MediaKindAudio},
				MinItems:         1,
				MaxItems:         1,
				MaxBytes:         20 << 20,
				AcceptedMIMEs:    []string{"audio/wav", "audio/x-wav", "audio/wave", "audio/mpeg", "audio/mp3", "audio/ogg", "audio/flac"},
				AllowRemoteHTTPS: false,
			},
		},
		SupportedFields: map[string]bool{
			"prompt":                  true,
			"timestamp_granularities": true,
		},
		SupportedOutputFormats: []string{"json", "text"},
	}
}

func (d *GeminiTranscribeDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), 20<<20)
}

func (d *GeminiTranscribeDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectGeminiTranscribe, status, body, hdr)
}

func resolveGeminiDialectInteractionsURL(dialectID string, target DialectTarget) (string, error) {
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
	return JoinURL(geminiBase, "/interactions"), nil
}

func (d *GeminiTranscribeDialect) Transcribe(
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
		return nil, dialectSurfaceError(d.ID(), "diarize", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "gemini.transcribe does not support diarization")
	}
	if strings.TrimSpace(req.Language) != "" {
		return nil, dialectSurfaceError(d.ID(), "language", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "gemini.transcribe does not support language hint")
	}
	audioBytes, audioMIME, err := readDialectMediaBytes(ctx, d.ID(), media, source)
	if err != nil {
		return nil, err
	}
	if len(audioBytes) == 0 {
		return nil, dialectInputError(d.ID(), string(mediacustody.RoleSource), "audio source bytes are empty", nil)
	}
	if audioMIME == "" {
		audioMIME = "audio/wav"
	}

	inputs := []map[string]any{
		{
			"type":      "audio",
			"data":      base64.StdEncoding.EncodeToString(audioBytes),
			"mime_type": audioMIME,
		},
	}
	if prompt := strings.TrimSpace(req.Prompt); prompt != "" {
		inputs = append(inputs, map[string]any{
			"type": "text",
			"text": prompt,
		})
	}
	payload := map[string]any{
		"model": wireModelID(target),
		"input": inputs,
		"store": false,
	}
	if len(req.TimestampGranularities) > 0 {
		payload["generation_config"] = map[string]any{
			"transcription_config": map[string]any{
				"mode": map[string]any{
					"type":                    "verbatim",
					"timestamp_granularities": req.TimestampGranularities,
				},
			},
		}
	}

	targetURL, err := resolveGeminiDialectInteractionsURL(d.ID(), target)
	if err != nil {
		return nil, err
	}
	var respBody map[string]any
	hdr, _, err := doDialectJSONRequest(ctx, d, target, http.MethodPost, targetURL, "x-goog-api-key", payload, &respBody)
	if err != nil {
		return nil, err
	}

	if strings.TrimSpace(ValueAsString(respBody["status"])) != "completed" {
		return nil, dialectWireDecodeError(d.ID(), "status", "gemini.transcribe interaction did not complete", nil)
	}
	steps, ok := respBody["steps"].([]any)
	if !ok || len(steps) == 0 || ValueAsString(MapField(steps[0], "type")) != "model_output" {
		return nil, dialectWireDecodeError(d.ID(), "steps", "gemini.transcribe response missing model_output step", nil)
	}
	content, ok := MapField(steps[0], "content").([]any)
	if !ok || len(content) == 0 || ValueAsString(MapField(content[0], "type")) != "text" {
		return nil, dialectWireDecodeError(d.ID(), "content", "gemini.transcribe response missing text content", nil)
	}
	rawText, ok := MapField(content[0], "text").(string)
	if !ok || strings.TrimSpace(rawText) == "" {
		return nil, dialectWireDecodeError(d.ID(), "text", "gemini.transcribe response text is empty", nil)
	}
	out := &TranscribeResponse{
		Text:    strings.TrimSpace(rawText),
		TraceID: dialectTraceID(hdr),
	}

	if rawAnn := MapField(content[0], "annotations"); rawAnn != nil {
		anns, ok := rawAnn.([]any)
		if !ok {
			return nil, dialectWireDecodeError(d.ID(), "annotations", "gemini.transcribe annotations is not an array", nil)
		}
		var words []TranscribeWord
		var startMs, endMs int64
		var mixedLanguages bool
		var previousStart float64
		for _, item := range anns {
			ann, ok := item.(map[string]any)
			if !ok || ann["type"] != "word_info" {
				continue
			}
			wordText, _ := ann["text"].(string)
			if strings.TrimSpace(wordText) == "" {
				return nil, dialectWireDecodeError(d.ID(), "annotations", "gemini.transcribe word_info text is missing", nil)
			}
			if value, reported := ann["language_code"]; reported {
				language, ok := value.(string)
				if !ok || len(language) > 64 || strings.TrimSpace(language) != language || strings.IndexFunc(language, unicode.IsControl) >= 0 {
					return nil, dialectWireDecodeError(d.ID(), "annotations", "gemini.transcribe invalid language code", nil)
				}
				if language != "" {
					mixedLanguages = mixedLanguages || out.Language != "" && out.Language != language
					out.Language = language
				}
			}
			// https://aistudio.google.com/docs/transcribe#word-timestamps
			// Plain verbatim word_info describes an untimed segment. Keep
			// the complete transcript and never manufacture word timings.
			start, hasStart := ann["start_offset"]
			end, hasEnd := ann["end_offset"]
			if !hasStart && !hasEnd && len(req.TimestampGranularities) == 0 {
				continue
			}
			startSec, startErr := geminiTranscriptOffset(start)
			endSec, endErr := geminiTranscriptOffset(end)
			if startErr != nil || endErr != nil || startSec < previousStart || endSec < startSec {
				return nil, dialectWireDecodeError(d.ID(), "annotations", "gemini.transcribe word_info timing is invalid", nil)
			}
			previousStart = startSec
			ws, we := secondsToMilliseconds(startSec), secondsToMilliseconds(endSec)
			if len(words) == 0 {
				startMs = ws
			}
			if we > endMs {
				endMs = we
			}
			words = append(words, TranscribeWord{
				Word:    wordText,
				StartMs: ws,
				EndMs:   we,
			})
		}
		if mixedLanguages {
			out.Language = ""
		}
		if len(words) > 0 {
			out.Segments = []TranscribeSegment{{
				ID:      0,
				StartMs: startMs,
				EndMs:   endMs,
				Text:    out.Text,
				Words:   words,
			}}
		}
	}
	if len(req.TimestampGranularities) > 0 && len(out.Segments) == 0 {
		return nil, dialectWireDecodeError(d.ID(), "annotations", "gemini.transcribe requested word timings are missing", nil)
	}
	if u, uErr := geminiInteractionUsage(respBody["usage"]); uErr == nil && u != nil {
		out.Usage = u
	}
	return out, nil
}

// ---------------------------------------------------------------------------
// 2. DashScopeASRDialect ("dashscope.asr")
// ---------------------------------------------------------------------------

// DashScopeASRDialect implements TranscribeDialect for Alibaba DashScope native
// ASR (POST /api/v1/services/aigc/multimodal-generation/generation with
// X-DashScope-SSE: disable, or chat-compatible path via DialectQuirks).
type DashScopeASRDialect struct{}

// NewDashScopeASRDialect constructs a DashScopeASRDialect.
func NewDashScopeASRDialect() *DashScopeASRDialect {
	return &DashScopeASRDialect{}
}

func (d *DashScopeASRDialect) ID() string         { return DialectDashScopeASR }
func (d *DashScopeASRDialect) Capability() string { return aicapabilities.AudioTranscribe }

func (d *DashScopeASRDialect) Surface(quirks *DialectQuirks) WireSurface {
	allowHTTPS := dialectQuirkFlag(quirks, QuirkFlagAllowRemoteHTTPS)
	var allowMap map[mediacustody.Role]bool
	if allowHTTPS {
		allowMap = map[mediacustody.Role]bool{
			mediacustody.RoleSource: true,
		}
	}
	return WireSurface{
		SupportedInputRoles: map[mediacustody.Role]MediaRoleSurface{
			mediacustody.RoleSource: {
				Role:             mediacustody.RoleSource,
				MediaKinds:       []mediacustody.MediaKind{mediacustody.MediaKindAudio},
				MinItems:         1,
				MaxItems:         1,
				MaxBytes:         32 << 20,
				AcceptedMIMEs:    []string{"audio/wav", "audio/x-wav", "audio/wave", "audio/mpeg", "audio/mp3", "audio/ogg", "audio/flac"},
				AllowRemoteHTTPS: allowHTTPS,
			},
		},
		SupportedFields: map[string]bool{
			"language": true,
			"prompt":   true,
		},
		AllowRemoteHTTPS:       allowMap,
		SupportedOutputFormats: []string{"json", "text"},
	}
}

func (d *DashScopeASRDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), 32<<20)
}

func (d *DashScopeASRDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectDashScopeASR, status, body, hdr)
}

func (d *DashScopeASRDialect) Transcribe(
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
		return nil, dialectSurfaceError(d.ID(), "diarize", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "dashscope.asr does not support diarization")
	}
	if len(req.TimestampGranularities) > 0 {
		return nil, dialectSurfaceError(d.ID(), "timestamp_granularities", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "dashscope.asr HTTP dialect does not support timestamp_granularities")
	}

	audioData, err := encodeDialectMediaDataURI(ctx, d.ID(), media, source, "audio/wav")
	if err != nil {
		return nil, err
	}
	audioFmt, ok := openAIAudioFormatFromMIME(source.MIMEType)
	if !ok {
		audioFmt = "wav"
	}

	messages := []map[string]any{}
	if prompt := strings.TrimSpace(req.Prompt); prompt != "" {
		messages = append(messages, map[string]any{
			"role":    "system",
			"content": []map[string]any{{"type": "text", "text": prompt}},
		})
	}
	messages = append(messages, map[string]any{
		"role": "user",
		"content": []map[string]any{
			{
				"type": "input_audio",
				"input_audio": map[string]any{
					"data": audioData,
				},
			},
		},
	})

	params := map[string]any{"format": audioFmt}
	if lang := strings.TrimSpace(req.Language); lang != "" {
		params["language"] = lang
	}
	payload := map[string]any{
		"model": wireModelID(target),
		"input": map[string]any{
			"messages": messages,
		},
		"parameters": params,
	}

	defaultPath := FirstNonEmpty(dialectQuirkValue(target.Quirks, QuirkValueTranscribePath), "/api/v1/services/aigc/multimodal-generation/generation")
	targetURL, err := resolveDashScopeEndpointURL(d.ID(), target, defaultPath)
	if err != nil {
		return nil, err
	}

	reqTarget := target
	reqTarget.Headers = cloneStringMapWithExtra(target.Headers, "X-DashScope-SSE", "disable")

	var respBody map[string]any
	hdr, rawResp, err := doDialectJSONRequest(ctx, d, reqTarget, http.MethodPost, targetURL, "", payload, &respBody)
	if err != nil {
		return nil, err
	}
	if code := strings.TrimSpace(ValueAsString(respBody["code"])); code != "" {
		return nil, d.NormalizeError(http.StatusBadRequest, rawResp, hdr)
	}

	text := strings.TrimSpace(ValueAsString(MapField(respBody["output"], "text")))
	if text == "" {
		if outputMap, ok := respBody["output"].(map[string]any); ok {
			text = strings.TrimSpace(extractChatCompletionMessageText(outputMap))
		}
	}
	if text == "" {
		text = strings.TrimSpace(extractChatCompletionMessageText(respBody))
	}
	if text == "" {
		return nil, dialectWireDecodeError(d.ID(), "text", "dashscope.asr response missing transcript text", nil)
	}
	return &TranscribeResponse{
		Text:    text,
		Usage:   reportedChatCompletionUsage(respBody),
		TraceID: FirstNonEmpty(strings.TrimSpace(ValueAsString(respBody["request_id"])), dialectTraceID(hdr)),
	}, nil
}

// ---------------------------------------------------------------------------
// 3. OpenSpeechASRDialect ("openspeech.asr")
// ---------------------------------------------------------------------------

// OpenSpeechASRDialect implements TranscribeDialect for ByteDance Volcengine
// OpenSpeech flash ASR (POST /api/v3/auc/bigmodel/recognize/flash).
type OpenSpeechASRDialect struct{}

// NewOpenSpeechASRDialect constructs an OpenSpeechASRDialect.
func NewOpenSpeechASRDialect() *OpenSpeechASRDialect {
	return &OpenSpeechASRDialect{}
}

func (d *OpenSpeechASRDialect) ID() string         { return DialectOpenSpeechASR }
func (d *OpenSpeechASRDialect) Capability() string { return aicapabilities.AudioTranscribe }

func (d *OpenSpeechASRDialect) Surface(_ *DialectQuirks) WireSurface {
	return WireSurface{
		SupportedInputRoles: map[mediacustody.Role]MediaRoleSurface{
			mediacustody.RoleSource: {
				Role:             mediacustody.RoleSource,
				MediaKinds:       []mediacustody.MediaKind{mediacustody.MediaKindAudio},
				MinItems:         1,
				MaxItems:         1,
				MaxBytes:         bytedanceOpenSpeechMaxInlineAudioBytes,
				AcceptedMIMEs:    []string{"audio/wav", "audio/x-wav", "audio/wave", "audio/mpeg", "audio/mp3"},
				AllowRemoteHTTPS: false,
			},
		},
		SupportedFields: map[string]bool{
			"language":                true,
			"timestamp_granularities": true,
		},
		SupportedOutputFormats: []string{"json", "text"},
	}
}

func (d *OpenSpeechASRDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), bytedanceOpenSpeechMaxInlineAudioBytes)
}

func (d *OpenSpeechASRDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectOpenSpeechASR, status, body, hdr)
}

func (d *OpenSpeechASRDialect) Transcribe(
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
		return nil, dialectSurfaceError(d.ID(), "diarize", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "openspeech.asr does not support diarization")
	}
	audioBytes, audioMIME, err := readDialectMediaBytes(ctx, d.ID(), media, source)
	if err != nil {
		return nil, err
	}
	if len(audioBytes) == 0 {
		return nil, dialectInputError(d.ID(), string(mediacustody.RoleSource), "audio source bytes are empty", nil)
	}
	audioFmt, ok := openAIAudioFormatFromMIME(audioMIME)
	if !ok || (audioFmt != "wav" && audioFmt != "mp3") {
		return nil, dialectSurfaceError(d.ID(), "source", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, fmt.Sprintf("openspeech.asr supports wav or mp3 audio, got %q", audioMIME))
	}

	audioObj := map[string]any{
		"data":   base64.StdEncoding.EncodeToString(audioBytes),
		"format": audioFmt,
	}
	if lang := strings.TrimSpace(req.Language); lang != "" {
		audioObj["language"] = lang
	}
	wantTiming := len(req.TimestampGranularities) > 0
	reqObj := map[string]any{
		"model_name": "bigmodel",
	}
	if wantTiming {
		reqObj["show_utterances"] = true
	}
	payload := map[string]any{
		"user":    map[string]string{"uid": "nimi-runtime"},
		"audio":   audioObj,
		"request": reqObj,
	}
	targetURL, err := resolveOpenSpeechDialectURL(d.ID(), target, "/api/v3/auc/bigmodel/recognize/flash")
	if err != nil {
		return nil, err
	}

	reqTarget := target
	reqTarget.AuthKind = AuthKindAPIKeyHeader
	hdrs := cloneStringMapWithExtra(target.Headers, "X-Api-Resource-Id", wireModelID(target))
	hdrs["X-Api-Request-Id"] = uuid.NewString()
	hdrs["X-Api-Sequence"] = "-1"
	reqTarget.Headers = hdrs

	var respBody struct {
		Result *struct {
			Text       *string `json:"text"`
			Utterances []struct {
				Text  string `json:"text"`
				Start *int64 `json:"start_time"`
				End   *int64 `json:"end_time"`
				Words []struct {
					Text  string `json:"text"`
					Start *int64 `json:"start_time"`
					End   *int64 `json:"end_time"`
				} `json:"words"`
			} `json:"utterances"`
		} `json:"result"`
	}
	hdr, rawResp, err := doDialectJSONRequest(ctx, d, reqTarget, http.MethodPost, targetURL, "X-Api-Key", payload, &respBody)
	if err != nil {
		return nil, err
	}
	statusCode := strings.TrimSpace(hdr.Get("X-Api-Status-Code"))
	if statusCode != "" && statusCode != "20000000" && statusCode != "20000003" {
		return nil, d.NormalizeError(mapOpenSpeechStatusToHTTP(statusCode), rawResp, hdr)
	}
	traceID := dialectTraceID(hdr)
	if statusCode == "20000003" {
		return &TranscribeResponse{
			Text:    "",
			TraceID: traceID,
		}, nil
	}
	if respBody.Result == nil || respBody.Result.Text == nil || strings.TrimSpace(*respBody.Result.Text) == "" {
		return nil, dialectWireDecodeError(d.ID(), "result.text", "openspeech.asr response missing transcript text", nil)
	}

	out := &TranscribeResponse{
		Text:    strings.TrimSpace(*respBody.Result.Text),
		TraceID: traceID,
	}
	for i, utt := range respBody.Result.Utterances {
		seg := TranscribeSegment{
			ID:   int32(i),
			Text: strings.TrimSpace(utt.Text),
		}
		if utt.Start != nil && *utt.Start >= 0 {
			seg.StartMs = *utt.Start
		}
		if utt.End != nil && *utt.End >= seg.StartMs {
			seg.EndMs = *utt.End
		}
		for _, w := range utt.Words {
			if w.Start == nil || w.End == nil || *w.Start < 0 || *w.End < *w.Start {
				return nil, dialectWireDecodeError(d.ID(), "result.utterances", "openspeech.asr word timestamps are invalid", nil)
			}
			seg.Words = append(seg.Words, TranscribeWord{
				Word:    w.Text,
				StartMs: *w.Start,
				EndMs:   *w.End,
			})
			if seg.EndMs < *w.End {
				seg.EndMs = *w.End
			}
		}
		out.Segments = append(out.Segments, seg)
	}
	if wantTiming && len(out.Segments) == 0 {
		return nil, dialectWireDecodeError(d.ID(), "result.utterances", "openspeech.asr omitted requested utterance timestamps", nil)
	}
	return out, nil
}

// ---------------------------------------------------------------------------
// 4. XAITranscribeDialect ("xai.transcribe")
// ---------------------------------------------------------------------------

// XAITranscribeDialect implements TranscribeDialect for xAI STT (POST /v1/stt
// multipart with file part sent last).
type XAITranscribeDialect struct{}

// NewXAITranscribeDialect constructs an XAITranscribeDialect.
func NewXAITranscribeDialect() *XAITranscribeDialect {
	return &XAITranscribeDialect{}
}

func (d *XAITranscribeDialect) ID() string         { return DialectXAITranscribe }
func (d *XAITranscribeDialect) Capability() string { return aicapabilities.AudioTranscribe }

func (d *XAITranscribeDialect) Surface(_ *DialectQuirks) WireSurface {
	return WireSurface{
		SupportedInputRoles: map[mediacustody.Role]MediaRoleSurface{
			mediacustody.RoleSource: {
				Role:             mediacustody.RoleSource,
				MediaKinds:       []mediacustody.MediaKind{mediacustody.MediaKindAudio},
				MinItems:         1,
				MaxItems:         1,
				MaxBytes:         32 << 20,
				AcceptedMIMEs:    []string{"audio/wav", "audio/x-wav", "audio/wave", "audio/mpeg", "audio/mp3"},
				AllowRemoteHTTPS: false,
			},
		},
		SupportedFields: map[string]bool{
			"language":                true,
			"timestamp_granularities": true,
			"diarize":                 true,
		},
		SupportedOutputFormats: []string{"json", "text"},
	}
}

func (d *XAITranscribeDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), 32<<20)
}

func (d *XAITranscribeDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectXAITranscribe, status, body, hdr)
}

func (d *XAITranscribeDialect) Transcribe(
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

	var buf bytes.Buffer
	writer := multipart.NewWriter(&buf)
	fields := [][2]string{
		{"model", wireModelID(target)},
		{"diarize", strconv.FormatBool(req.Diarize)},
		{"format", "false"},
		{"multichannel", "false"},
	}
	if lang := strings.TrimSpace(req.Language); lang != "" {
		fields = append(fields, [2]string{"language", lang})
	}
	for _, field := range fields {
		if err := writer.WriteField(field[0], field[1]); err != nil {
			return nil, dialectInputError(d.ID(), field[0], "write multipart field", err)
		}
	}
	// xAI requires the file part last, after every operation parameter.
	part, err := writer.CreateFormFile("file", audioFilenameForMIME("recording", audioMIME))
	if err != nil {
		return nil, dialectInputError(d.ID(), "file", "create multipart file part", err)
	}
	if _, err := part.Write(audioBytes); err != nil {
		return nil, dialectInputError(d.ID(), "file", "write multipart audio bytes", err)
	}
	if err := writer.Close(); err != nil {
		return nil, dialectInputError(d.ID(), "request", "close multipart writer", err)
	}

	targetURL, err := resolveOpenAIDialectURL(d.ID(), target, "/stt")
	if err != nil {
		return nil, err
	}
	resp, err := doDialectHTTPRequest(ctx, d, target, http.MethodPost, targetURL, writer.FormDataContentType(), "application/json", "", &buf)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()

	rawResp, err := readLimitedResponseBody(resp.Body, maxDialectJSONRespBytes)
	if err != nil {
		return nil, dialectWireDecodeError(d.ID(), "response", "failed reading xai.transcribe response body", err)
	}

	var payload struct {
		Text     *string  `json:"text"`
		Language string   `json:"language"`
		Duration *float64 `json:"duration"`
		Words    []struct {
			Text    string   `json:"text"`
			Start   *float64 `json:"start"`
			End     *float64 `json:"end"`
			Speaker *int64   `json:"speaker"`
		} `json:"words"`
	}
	if err := json.Unmarshal(rawResp, &payload); err != nil || payload.Text == nil || payload.Duration == nil || *payload.Duration < 0 {
		return nil, dialectWireDecodeError(d.ID(), "response", "xai.transcribe response failed JSON schema check", err)
	}

	trimmedText := strings.TrimSpace(*payload.Text)
	out := &TranscribeResponse{
		Text:       trimmedText,
		DurationMs: secondsToMilliseconds(*payload.Duration),
		TraceID:    dialectTraceID(resp.Header),
	}
	if trimmedText == "" {
		return out, nil
	}
	out.Language = strings.TrimSpace(payload.Language)
	if len(payload.Words) > 0 {
		var words []TranscribeWord
		var prevStart float64
		for _, w := range payload.Words {
			if w.Start == nil || w.End == nil || *w.Start < prevStart || *w.End < *w.Start {
				return nil, dialectWireDecodeError(d.ID(), "words", "xai.transcribe word timestamps are non-monotonic or invalid", nil)
			}
			prevStart = *w.Start
			speaker := ""
			if w.Speaker != nil {
				if *w.Speaker < 0 {
					return nil, dialectWireDecodeError(d.ID(), "words", "xai.transcribe speaker index must be non-negative", nil)
				}
				speaker = strconv.FormatInt(*w.Speaker, 10)
			} else if req.Diarize {
				return nil, dialectWireDecodeError(d.ID(), "words", "xai.transcribe diarized word missing speaker index", nil)
			}
			words = append(words, TranscribeWord{
				Word:    w.Text,
				StartMs: secondsToMilliseconds(*w.Start),
				EndMs:   secondsToMilliseconds(*w.End),
				Speaker: speaker,
			})
		}
		if len(words) > 0 {
			out.Segments = []TranscribeSegment{{
				ID:      0,
				StartMs: words[0].StartMs,
				EndMs:   words[len(words)-1].EndMs,
				Text:    out.Text,
				Speaker: words[0].Speaker,
				Words:   words,
			}}
		}
	}
	return out, nil
}
