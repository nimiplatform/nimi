package nimillm

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"log/slog"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/agentintent"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"google.golang.org/grpc/codes"
)

var (
	_ RealtimeDialect              = (*OpenAIRealtimeWSDialect)(nil)
	_ RealtimeDialect              = (*DashScopeRealtime38WSDialect)(nil)
	_ RealtimeDialect              = (*OpenAILiveWSDialect)(nil)
	_ RealtimeSessionInputEncoder  = (*openAIRealtimeWSCodec)(nil)
	_ RealtimeOwnerControlEncoder  = (*openAIRealtimeWSCodec)(nil)
	_ RealtimeStopWaiter           = (*openAIRealtimeWSCodec)(nil)
	_ RealtimeSelfIntentionCodec   = (*openAIRealtimeWSCodec)(nil)
	_ RealtimeAgentContextResetter = (*openAIRealtimeWSCodec)(nil)
	_ RealtimeSessionInputEncoder  = (*openAILiveWSCodec)(nil)
	_ RealtimeOwnerControlEncoder  = (*openAILiveWSCodec)(nil)
)

// ---------------------------------------------------------------------------
// Shared internal helpers for L2 RealtimeDialect implementations
// ---------------------------------------------------------------------------

func realtimeInputError(msg string) error {
	return grpcerr.WithReasonCodeOptions(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, grpcerr.ReasonOptions{Message: msg})
}

func realtimeOutputError(msg string) error {
	return grpcerr.WithReasonCodeOptions(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, grpcerr.ReasonOptions{Message: msg})
}

func continuousRealtimeUnsupported() error {
	return grpcerr.WithReasonCodeOptions(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, grpcerr.ReasonOptions{
		Message:    "The selected Realtime target does not support this interaction mode or control",
		ActionHint: "choose_supported_realtime_mode",
	})
}

// @nimi-authority: rule.nimi.runtime.ai-provider.r113
// NegotiateRealtimeInputAudio returns the canonical PCM tuple required by the
// selected L2 Realtime dialect and provider profile before any microphone
// frames are accepted.
func NegotiateRealtimeInputAudio(dialectID string, target DialectTarget, proposed *runtimev1.AiRealtimeAudioFormat) (*runtimev1.AiRealtimeAudioFormat, error) {
	rate := uint32(24000)
	switch strings.TrimSpace(dialectID) {
	case DialectGeminiBidiWS, DialectDashScopeRealtime38WS:
		rate = 16000
	case DialectOpenAIRealtimeWS:
		if profile := openAIRealtimeProfile(target); profile == "dashscope" || profile == "dashscope_38" {
			rate = 16000
		}
	case DialectOpenAILiveWS:
		rate = 24000
	default:
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	}
	return realtimeInputAudioAtRate(proposed, rate)
}

func realtimeInputAudioAtRate(proposed *runtimev1.AiRealtimeAudioFormat, rate uint32) (*runtimev1.AiRealtimeAudioFormat, error) {
	if proposed == nil || proposed.GetCodec() != runtimev1.AiRealtimeAudioCodec_AI_REALTIME_AUDIO_CODEC_PCM_S16LE || proposed.GetChannelCount() != 1 ||
		(proposed.GetSampleRateHz() != 16000 && proposed.GetSampleRateHz() != 24000) ||
		(proposed.GetFrameDurationMs() != 20 && proposed.GetFrameDurationMs() != 100) ||
		proposed.GetMaximumFrameBytes() != proposed.GetSampleRateHz()*proposed.GetFrameDurationMs()*2/1000 {
		return nil, &RealtimeInputFormatError{ExpectedSampleRateHz: rate}
	}
	return &runtimev1.AiRealtimeAudioFormat{
		Codec:             proposed.Codec,
		SampleRateHz:      rate,
		ChannelCount:      1,
		FrameDurationMs:   proposed.FrameDurationMs,
		MaximumFrameBytes: rate * proposed.FrameDurationMs * 2 / 1000,
	}, nil
}

func isSensitiveAuthHeaderName(name string) bool {
	switch strings.ToLower(strings.TrimSpace(name)) {
	case "authorization",
		"proxy-authorization",
		"x-goog-api-key",
		"x-api-key",
		"api-key",
		"xi-api-key",
		"ocp-apim-subscription-key",
		"cookie",
		"set-cookie",
		"customer-id",
		"access-token":
		return true
	default:
		return false
	}
}

func buildSanitizedWSPlanHeaders(quirks *DialectQuirks) http.Header {
	hdr := make(http.Header)
	if quirks != nil {
		for k, v := range quirks.ExtraHeaders {
			key := strings.TrimSpace(k)
			val := strings.TrimSpace(v)
			if key == "" || val == "" || isSensitiveAuthHeaderName(key) {
				continue
			}
			hdr.Set(key, val)
		}
	}
	if len(hdr) == 0 {
		return nil
	}
	return hdr
}

// buildRealtimeWSConnectPlan builds a sanitized WebSocket handshake plan from
// target.Endpoint without EVER embedding raw credentials into URLs or Headers.
func buildRealtimeWSConnectPlan(
	dialectID string,
	target DialectTarget,
	basePaths []string,
	wsPath string,
	modelQuery bool,
	subprotocols []string,
) (*WSConnectPlan, error) {
	if err := validateDialectTarget(dialectID, target); err != nil {
		return nil, err
	}
	parsed, err := url.Parse(strings.TrimSpace(target.Endpoint))
	if err != nil || parsed.Host == "" || parsed.User != nil || parsed.Fragment != "" {
		return nil, dialectConfigError(dialectID, "endpoint", "invalid realtime target endpoint URL", err)
	}
	switch strings.ToLower(parsed.Scheme) {
	case "https", "wss":
		parsed.Scheme = "wss"
	case "http", "ws":
		if !target.AllowLoopback {
			return nil, dialectConfigError(dialectID, "endpoint", "non-TLS realtime endpoint requires allow_loopback", ErrInvalidDialectTarget)
		}
		parsed.Scheme = "ws"
	default:
		return nil, dialectConfigError(dialectID, "endpoint", fmt.Sprintf("unsupported realtime endpoint scheme %q", parsed.Scheme), ErrInvalidDialectTarget)
	}

	basePath := strings.TrimRight(parsed.EscapedPath(), "/")
	matched := ""
	for _, candidate := range basePaths {
		if len(candidate) > len(matched) && strings.HasSuffix(basePath, candidate) {
			matched = candidate
		}
	}
	basePath = strings.TrimSuffix(basePath, matched)
	parsed.RawPath = basePath + wsPath
	unescaped, err := url.PathUnescape(parsed.RawPath)
	if err != nil {
		return nil, dialectConfigError(dialectID, "endpoint", "failed materializing realtime WebSocket path", err)
	}
	parsed.Path = unescaped
	if modelQuery {
		q := parsed.Query()
		q.Set("model", wireModelID(target))
		parsed.RawQuery = q.Encode()
	} else {
		parsed.RawQuery = ""
	}

	return &WSConnectPlan{
		EndpointURL:  parsed.String(),
		BasePaths:    append([]string(nil), basePaths...),
		Path:         wsPath,
		ModelQuery:   modelQuery,
		Headers:      buildSanitizedWSPlanHeaders(target.Quirks),
		Subprotocols: append([]string(nil), subprotocols...),
	}, nil
}

func validateRealtimeTargetIdentity(dialectID string, target DialectTarget) error {
	if strings.TrimSpace(wireModelID(target)) == "" {
		return dialectConfigError(dialectID, "model_id", "realtime target model_id is required", ErrInvalidDialectTarget)
	}
	if strings.TrimSpace(target.Endpoint) != "" {
		return validateDialectTarget(dialectID, target)
	}
	if strings.TrimSpace(target.Provider) == "" {
		return dialectConfigError(dialectID, "provider", "realtime target provider is required", ErrInvalidDialectTarget)
	}
	return nil
}

func firstExactRealtimeString(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) == value && value != "" {
			return value
		}
	}
	return ""
}

func realtimeConversationText(eventID, role, text string) ([]byte, error) {
	return json.Marshal(map[string]any{
		"event_id": eventID,
		"type":     "conversation.item.create",
		"item": map[string]any{
			"type":    "message",
			"role":    role,
			"content": []map[string]any{{"type": "input_text", "text": text}},
		},
	})
}

func realtimeJSON(value any) []byte {
	out, _ := json.Marshal(value)
	return out
}

type realtimeProviderError struct {
	Code    string `json:"code"`
	Type    string `json:"type"`
	Param   string `json:"param"`
	Message string `json:"message"`
}

type realtimeOutputItem struct {
	Type string `json:"type"`
}

type realtimeServerEvent struct {
	Name       string `json:"name"`
	CallID     string `json:"call_id"`
	Arguments  string `json:"arguments"`
	Type       string `json:"type"`
	ResponseID string `json:"response_id"`
	ItemID     string `json:"item_id"`
	Delta      string `json:"delta"`
	Text       string `json:"text"`
	Stash      string `json:"stash"`
	Transcript string `json:"transcript"`
	Response   struct {
		ID            string `json:"id"`
		Status        string `json:"status"`
		StatusDetails *struct {
			Type   string                 `json:"type"`
			Reason string                 `json:"reason"`
			Error  *realtimeProviderError `json:"error"`
		} `json:"status_details"`
		Output []realtimeOutputItem `json:"output"`
		Usage  *struct {
			InputTokens  *int64 `json:"input_tokens"`
			OutputTokens *int64 `json:"output_tokens"`
		} `json:"usage"`
	} `json:"response"`
	Error *realtimeProviderError `json:"error"`
}

func realtimeOutputTypes(items []realtimeOutputItem) []string {
	if items == nil {
		return nil
	}
	types := make([]string, len(items))
	for i, item := range items {
		types[i] = item.Type
	}
	return types
}

var realtimeProviderCodeRe = regexp.MustCompile(`^[a-z][a-z0-9_]{0,63}$`)

func openAIRealtimeFailure(dialectID string, native *realtimeProviderError) RealtimeCodecEvent {
	var rawCode, rawType, rawParam, rawMsg string
	if native != nil {
		rawCode = strings.TrimSpace(native.Code)
		rawType = strings.TrimSpace(native.Type)
		rawParam = strings.TrimSpace(native.Param)
		rawMsg = native.Message
	}
	sanitizedMsg := aidiagnostic.SanitizeUpstreamText(rawMsg, aidiagnostic.MaxUpstreamMessageBytes)
	if sanitizedMsg == "" {
		sanitizedMsg = "upstream realtime error"
	}
	for _, category := range []string{rawCode, rawType} {
		var reason runtimev1.ReasonCode
		var actionHint string
		retryable := false
		switch category {
		case "invalid_api_key", "expired_secret_key", "authentication_error", "permission_denied", "insufficient_permissions":
			reason = runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED
		case "model_not_found":
			reason = runtimev1.ReasonCode_AI_MODEL_NOT_FOUND
		case "credit_balance_exhausted", "insufficient_quota":
			reason = runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED
			actionHint = "replenish_provider_balance_or_adjust_quota"
		case "rate_limit_exceeded", "rate_limit_error":
			reason = runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED
			retryable = true
		case "invalid_request_error", "invalid_value":
			reason = runtimev1.ReasonCode_AI_INPUT_INVALID
		default:
			continue
		}
		field := ""
		switch rawParam {
		case "model", "session", "session.type", "session.model", "session.audio", "session.audio.input",
			"session.audio.input.transcription.model", "session.audio.input.format", "session.audio.input.turn_detection",
			"session.audio.output.format", "session.audio.output.voice", "session.truncation", "session.output_modalities", "session.tools":
			field = rawParam
		}
		safeCode := ""
		if realtimeProviderCodeRe.MatchString(rawCode) {
			safeCode = rawCode
		}
		slog.Warn("OpenAI realtime session rejected", "dialect", dialectID, "category", category, "code", safeCode, "field", field)
		return RealtimeCodecEvent{
			Kind:              RealtimeEventError,
			FailureReason:     reason,
			FailureActionHint: actionHint,
			Diagnostic: &aidiagnostic.ExecutionDiagnostic{
				Layer:           aidiagnostic.UpstreamOrEngine,
				Dialect:         dialectID,
				UpstreamCode:    aidiagnostic.SanitizeUpstreamText(category, 64),
				UpstreamMessage: sanitizedMsg,
				Retryable:       retryable,
			},
			RawType: "error",
		}
	}
	code := aidiagnostic.SanitizeUpstreamText(FirstNonEmpty(rawCode, rawType, "provider_error"), 64)
	if code == "" {
		code = "provider_error"
	}
	return RealtimeCodecEvent{
		Kind:          RealtimeEventError,
		FailureReason: runtimev1.ReasonCode_AI_PROVIDER_INTERNAL,
		Diagnostic: &aidiagnostic.ExecutionDiagnostic{
			Layer:           aidiagnostic.UpstreamOrEngine,
			Dialect:         dialectID,
			UpstreamCode:    code,
			UpstreamMessage: sanitizedMsg,
		},
		RawType: "error",
	}
}

func isRealtimeOutputEventKind(kind RealtimeEventKind) bool {
	switch kind {
	case RealtimeEventOutputStarted,
		RealtimeEventTextDelta,
		RealtimeEventTextFinal,
		RealtimeEventAudioDelta,
		RealtimeEventAudioDone,
		RealtimeEventSelfIntention,
		RealtimeEventTurnCompleted:
		return true
	default:
		return false
	}
}

func isRealtimeInputItemEventKind(kind RealtimeEventKind) bool {
	switch kind {
	case RealtimeEventSpeechStarted,
		RealtimeEventSpeechStopped,
		RealtimeEventInputCommitted,
		RealtimeEventTranscriptDelta,
		RealtimeEventTranscriptFinal,
		RealtimeEventInputTranscriptionFailed:
		return true
	default:
		return false
	}
}

// ---------------------------------------------------------------------------
// 1. OpenAIRealtimeWSDialect ("openai.realtime_ws")
//    Covers OpenAI GA Realtime, xAI Realtime, and DashScope Realtime via DialectQuirks.
// ---------------------------------------------------------------------------

// @nimi-authority: rule.nimi.runtime.ai-provider.r113
// @nimi-authority: rule.nimi.runtime.ai-provider.r114
// OpenAIRealtimeWSDialect implements RealtimeDialect for canonical D-02 wire
// dialect "openai.realtime_ws" (OpenAI GA Realtime, xAI Grok Voice, and
// Alibaba DashScope Omni Realtime via DialectQuirks).
type OpenAIRealtimeWSDialect struct{}

// NewOpenAIRealtimeWSDialect constructs an OpenAIRealtimeWSDialect.
func NewOpenAIRealtimeWSDialect() *OpenAIRealtimeWSDialect {
	return &OpenAIRealtimeWSDialect{}
}

func (d *OpenAIRealtimeWSDialect) ID() string         { return DialectOpenAIRealtimeWS }
func (d *OpenAIRealtimeWSDialect) Capability() string { return aicapabilities.RealtimeInteract }

func (d *OpenAIRealtimeWSDialect) Surface(quirks *DialectQuirks) WireSurface {
	profile := openAIRealtimeProfile(DialectTarget{Quirks: quirks})
	fields := map[string]bool{
		"system_instructions": true,
		"voice_ref":           true,
		"input_codec":         true,
		"output_codec":        true,
		"audio_output":        true,
		"text_input":          true,
		"owner_context_input": true,
		"turn_detection":      true,
		"interaction_mode":    true,
		"temperature":         true,
		"tools":               profile != "xai",
	}
	inputCodecs := []string{"pcm16_24k"}
	turnDetections := []string{"manual", "server_vad"}
	if profile == "dashscope" || profile == "dashscope_38" {
		inputCodecs = []string{"pcm16_16k"}
	} else if profile == "xai" {
		turnDetections = []string{"manual"}
	}
	return WireSurface{
		SupportedFields:           fields,
		SupportedInputCodecs:      inputCodecs,
		SupportedOutputFormats:    []string{"pcm16_24k"},
		SupportedTurnDetections:   turnDetections,
		SupportedInteractionModes: []string{"owner_controlled"},
		SupportsStreaming:         true,
		SupportsNativeAudioStream: true,
		SupportsTools:             profile != "xai",
	}
}

func (d *OpenAIRealtimeWSDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *OpenAIRealtimeWSDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectOpenAIRealtimeWS, status, body, hdr)
}

func openAIRealtimeProfile(target DialectTarget) string {
	if v := strings.ToLower(dialectQuirkValue(target.Quirks, "realtime_profile")); v != "" {
		return v
	}
	switch strings.ToLower(strings.TrimSpace(target.Provider)) {
	case "dashscope":
		return "dashscope"
	case "xai":
		return "xai"
	default:
		return "openai"
	}
}

func (d *OpenAIRealtimeWSDialect) BuildConnectPlan(
	_ context.Context,
	target DialectTarget,
	req *RealtimeSessionRequest,
) (*WSConnectPlan, error) {
	if req != nil && req.InteractionMode == runtimev1.AiRealtimeInteractionMode_AI_REALTIME_INTERACTION_MODE_CONTINUOUS {
		return nil, dialectSurfaceError(d.ID(), "interaction_mode", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "openai.realtime_ws does not support continuous interaction_mode; use openai.live_ws")
	}
	profile := openAIRealtimeProfile(target)
	basePaths := []string{"/v1"}
	wsPath := "/v1/realtime"
	if profile == "dashscope" || profile == "dashscope_38" {
		basePaths = []string{"/compatible-mode/v1", "/v1"}
		wsPath = "/api-ws/v1/realtime"
	}
	if override := dialectQuirkValue(target.Quirks, QuirkValueWSPathOverride); override != "" {
		wsPath = override
	} else if target.Quirks != nil && strings.TrimSpace(target.Quirks.PathOverride) != "" {
		wsPath = strings.TrimSpace(target.Quirks.PathOverride)
	}
	return buildRealtimeWSConnectPlan(d.ID(), target, basePaths, wsPath, true, nil)
}

func (d *OpenAIRealtimeWSDialect) NewSessionCodec(
	target DialectTarget,
	req *RealtimeSessionRequest,
) (RealtimeCodec, error) {
	if err := validateRealtimeTargetIdentity(d.ID(), target); err != nil {
		return nil, err
	}
	reqCopy := RealtimeSessionRequest{}
	if req != nil {
		reqCopy = *req
	}
	if reqCopy.InteractionMode == runtimev1.AiRealtimeInteractionMode_AI_REALTIME_INTERACTION_MODE_CONTINUOUS {
		return nil, continuousRealtimeUnsupported()
	}
	profile := openAIRealtimeProfile(target)
	strict := reqCopy.InputAudio != nil
	if strict {
		switch profile {
		case "xai":
			if reqCopy.SelfIntention || len(reqCopy.Tools) > 0 || !reqCopy.AudioOutputEnabled() || reqCopy.TurnDetection != runtimev1.AiRealtimeTurnDetectionMode_AI_REALTIME_TURN_DETECTION_MODE_MANUAL {
				return nil, realtimeInputError("xAI Realtime requires manual owner-controlled turns and audio output, without Agent tools or automatic VAD")
			}
			if reqCopy.InputAudio.GetCodec() != runtimev1.AiRealtimeAudioCodec_AI_REALTIME_AUDIO_CODEC_PCM_S16LE ||
				reqCopy.InputAudio.GetSampleRateHz() != 24000 || reqCopy.InputAudio.GetChannelCount() != 1 {
				return nil, &RealtimeInputFormatError{ExpectedSampleRateHz: 24000}
			}
		case "dashscope", "dashscope_38":
			if reqCopy.InputAudio.GetCodec() != runtimev1.AiRealtimeAudioCodec_AI_REALTIME_AUDIO_CODEC_PCM_S16LE ||
				reqCopy.InputAudio.GetSampleRateHz() != 16000 || reqCopy.InputAudio.GetChannelCount() != 1 {
				return nil, &RealtimeInputFormatError{ExpectedSampleRateHz: 16000}
			}
		default:
			if reqCopy.InputAudio.GetCodec() != runtimev1.AiRealtimeAudioCodec_AI_REALTIME_AUDIO_CODEC_PCM_S16LE ||
				reqCopy.InputAudio.GetSampleRateHz() != 24000 || reqCopy.InputAudio.GetChannelCount() != 1 {
				return nil, &RealtimeInputFormatError{ExpectedSampleRateHz: 24000}
			}
		}
	}
	return &openAIRealtimeWSCodec{
		dialectID: d.ID(),
		profile:   profile,
		modelID:   wireModelID(target),
		req:       reqCopy,
		strict:    strict,
	}, nil
}

// ---------------------------------------------------------------------------
// 1B. DashScopeRealtime38WSDialect ("dashscope.realtime_38_ws")
//     Structured audio schema for DashScope Qwen 3.8 Realtime (explicit dialect,
//     zero model-name substring heuristics).
// ---------------------------------------------------------------------------

// @nimi-authority: rule.nimi.runtime.ai-provider.r113
// @nimi-authority: rule.nimi.runtime.ai-provider.r115
type DashScopeRealtime38WSDialect struct{}

// NewDashScopeRealtime38WSDialect constructs a DashScopeRealtime38WSDialect.
func NewDashScopeRealtime38WSDialect() *DashScopeRealtime38WSDialect {
	return &DashScopeRealtime38WSDialect{}
}

func (d *DashScopeRealtime38WSDialect) ID() string         { return DialectDashScopeRealtime38WS }
func (d *DashScopeRealtime38WSDialect) Capability() string { return aicapabilities.RealtimeInteract }

func (d *DashScopeRealtime38WSDialect) Surface(_ *DialectQuirks) WireSurface {
	return WireSurface{
		SupportedFields: map[string]bool{
			"system_instructions": true,
			"voice_ref":           true,
			"input_codec":         true,
			"output_codec":        true,
			"audio_output":        true,
			"text_input":          true,
			"owner_context_input": true,
			"turn_detection":      true,
			"interaction_mode":    true,
			"temperature":         true,
			"tools":               true,
		},
		SupportedInputCodecs:      []string{"pcm16_16k"},
		SupportedOutputFormats:    []string{"pcm16_24k"},
		SupportedTurnDetections:   []string{"manual", "server_vad"},
		SupportedInteractionModes: []string{"owner_controlled"},
		SupportsStreaming:         true,
		SupportsNativeAudioStream: true,
		SupportsTools:             true,
	}
}

func (d *DashScopeRealtime38WSDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *DashScopeRealtime38WSDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectDashScopeRealtime38WS, status, body, hdr)
}

func (d *DashScopeRealtime38WSDialect) BuildConnectPlan(
	_ context.Context,
	target DialectTarget,
	req *RealtimeSessionRequest,
) (*WSConnectPlan, error) {
	if req != nil && req.InteractionMode == runtimev1.AiRealtimeInteractionMode_AI_REALTIME_INTERACTION_MODE_CONTINUOUS {
		return nil, dialectSurfaceError(d.ID(), "interaction_mode", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "dashscope.realtime_38_ws does not support continuous interaction_mode")
	}
	basePaths := []string{"/compatible-mode/v1", "/v1"}
	wsPath := "/api-ws/v1/realtime"
	if override := dialectQuirkValue(target.Quirks, QuirkValueWSPathOverride); override != "" {
		wsPath = override
	} else if target.Quirks != nil && strings.TrimSpace(target.Quirks.PathOverride) != "" {
		wsPath = strings.TrimSpace(target.Quirks.PathOverride)
	}
	return buildRealtimeWSConnectPlan(d.ID(), target, basePaths, wsPath, true, nil)
}

func (d *DashScopeRealtime38WSDialect) NewSessionCodec(
	target DialectTarget,
	req *RealtimeSessionRequest,
) (RealtimeCodec, error) {
	if err := validateRealtimeTargetIdentity(d.ID(), target); err != nil {
		return nil, err
	}
	reqCopy := RealtimeSessionRequest{}
	if req != nil {
		reqCopy = *req
	}
	if reqCopy.InteractionMode == runtimev1.AiRealtimeInteractionMode_AI_REALTIME_INTERACTION_MODE_CONTINUOUS {
		return nil, continuousRealtimeUnsupported()
	}
	strict := reqCopy.InputAudio != nil
	if strict {
		if reqCopy.InputAudio.GetCodec() != runtimev1.AiRealtimeAudioCodec_AI_REALTIME_AUDIO_CODEC_PCM_S16LE ||
			reqCopy.InputAudio.GetSampleRateHz() != 16000 || reqCopy.InputAudio.GetChannelCount() != 1 {
			return nil, &RealtimeInputFormatError{ExpectedSampleRateHz: 16000}
		}
	}
	return &openAIRealtimeWSCodec{
		dialectID: d.ID(),
		profile:   "dashscope_38",
		modelID:   wireModelID(target),
		req:       reqCopy,
		strict:    strict,
	}, nil
}

type realtimeWireStop struct {
	key      string
	ready    chan struct{}
	finished bool
	result   RealtimeStopResult
	err      error
}

type openAIRealtimeWSCodec struct {
	mu            sync.Mutex
	dialectID     string
	profile       string
	modelID       string
	req           RealtimeSessionRequest
	strict        bool
	closed        bool
	ready         bool
	responseKey   string
	stop          *realtimeWireStop
	contextItems  []string
	pendingAudio  string
	contextCursor string
	toolsDisabled bool
	seq           atomic.Uint64
}

func (c *openAIRealtimeWSCodec) nextEventID(sessionID, suffix string) string {
	n := c.seq.Add(1)
	prefix := strings.TrimSpace(sessionID)
	if prefix == "" {
		prefix = "rt"
	}
	return fmt.Sprintf("%s:%s:%d", prefix, suffix, n)
}

func (c *openAIRealtimeWSCodec) buildWireTools(selfIntentionEnabled bool) []any {
	if selfIntentionEnabled {
		switch c.profile {
		case "xai":
			return []any{}
		case "dashscope":
			return dashScopeSelfIntentionTools(true)
		case "dashscope_38":
			return dashScope38SelfIntentionTools(true)
		default:
			return agentintent.NativeTools(true)
		}
	}
	if len(c.req.Tools) > 0 && !(c.profile == "xai" && c.strict) {
		out := make([]any, 0, len(c.req.Tools))
		for _, t := range c.req.Tools {
			name := strings.TrimSpace(t.Name)
			desc := strings.TrimSpace(t.Description)
			var params any
			if len(t.ParametersJSONSchema) > 0 {
				_ = json.Unmarshal(t.ParametersJSONSchema, &params)
			}
			if c.profile == "dashscope" || c.profile == "dashscope_38" {
				fn := map[string]any{
					"name":        name,
					"description": desc,
				}
				if params != nil {
					fn["parameters"] = params
				}
				out = append(out, map[string]any{
					"type":     "function",
					"function": fn,
				})
				continue
			}
			tool := map[string]any{
				"type":        "function",
				"name":        name,
				"description": desc,
			}
			if params != nil {
				tool["parameters"] = params
			}
			out = append(out, tool)
		}
		return out
	}
	return []any{}
}

func dashScopeSelfIntentionTools(enabled bool) []any {
	tools := agentintent.NativeTools(enabled)
	for i, raw := range tools {
		tool := raw.(map[string]any)
		properties := tool["parameters"].(map[string]any)["properties"].(map[string]any)
		properties["experience"].(map[string]any)["description"] = "Required for change/abandon; omit for adopt. JSON object with required action (create, practice, explore, reflect), object (specific own work or subject, at most 80 characters), result (direction_changed for change; abandoned for abandon), and outcome (nonempty description of the concrete change, at most 160 characters). No other fields."
		tools[i] = map[string]any{"type": "function", "function": map[string]any{"name": tool["name"], "description": tool["description"], "parameters": tool["parameters"]}}
	}
	return tools
}

func dashScope38SelfIntentionTools(enabled bool) []any {
	tools := agentintent.NativeTools(enabled)
	for i, raw := range tools {
		tool := raw.(map[string]any)
		tools[i] = map[string]any{"type": "function", "function": map[string]any{"name": tool["name"], "description": tool["description"], "parameters": tool["parameters"]}}
	}
	return tools
}

func dashScope38TurnDetection(mode runtimev1.AiRealtimeTurnDetectionMode, strict bool) (any, error) {
	detection, err := dashScopeRealtimeTurnDetection(mode, strict)
	if config, ok := detection.(map[string]any); ok {
		config["interrupt_response"] = false
	}
	return detection, err
}

func dashScopeRealtimeTurnDetection(mode runtimev1.AiRealtimeTurnDetectionMode, strict bool) (any, error) {
	switch mode {
	case runtimev1.AiRealtimeTurnDetectionMode_AI_REALTIME_TURN_DETECTION_MODE_MANUAL:
		return nil, nil
	case runtimev1.AiRealtimeTurnDetectionMode_AI_REALTIME_TURN_DETECTION_MODE_SERVER_VAD:
		return map[string]any{"type": "server_vad", "threshold": 0.5, "silence_duration_ms": 800, "create_response": false}, nil
	case runtimev1.AiRealtimeTurnDetectionMode_AI_REALTIME_TURN_DETECTION_MODE_UNSPECIFIED:
		if !strict {
			return nil, nil
		}
		return nil, realtimeInputError("DashScope Realtime turn detection mode is unsupported")
	default:
		return nil, realtimeInputError("DashScope Realtime turn detection mode is unsupported")
	}
}

func (c *openAIRealtimeWSCodec) selfIntentionToolsUpdate(eventID string, enabled bool) ([]byte, error) {
	switch c.profile {
	case "xai":
		return nil, realtimeInputError("xAI Agent self-intention is not admitted")
	case "dashscope":
		detection, err := dashScopeRealtimeTurnDetection(c.req.TurnDetection, c.strict)
		if err != nil {
			return nil, err
		}
		return json.Marshal(map[string]any{
			"event_id": eventID,
			"type":     "session.update",
			"session":  map[string]any{"tools": dashScopeSelfIntentionTools(enabled), "turn_detection": detection},
		})
	case "dashscope_38":
		detection, err := dashScope38TurnDetection(c.req.TurnDetection, c.strict)
		if err != nil {
			return nil, err
		}
		return json.Marshal(map[string]any{
			"event_id": eventID,
			"type":     "session.update",
			"session":  map[string]any{"tools": dashScope38SelfIntentionTools(enabled), "turn_detection": detection, "enable_search": false},
		})
	default:
		return json.Marshal(map[string]any{
			"event_id": eventID,
			"type":     "session.update",
			"session":  map[string]any{"type": "realtime", "tools": agentintent.NativeTools(enabled)},
		})
	}
}

func (c *openAIRealtimeWSCodec) OpenFrames(sessionID string) ([][]byte, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return nil, dialectInputError(c.dialectID, "session", "realtime codec is closed", nil)
	}
	eventID := strings.TrimSpace(sessionID)
	if eventID == "" {
		eventID = c.nextEventID(sessionID, "open")
	}

	var session map[string]any
	switch c.profile {
	case "dashscope":
		turnDetection, err := dashScopeRealtimeTurnDetection(c.req.TurnDetection, c.strict)
		if err != nil {
			return nil, err
		}
		modalities := []string{"text"}
		if c.req.AudioOutputEnabled() {
			modalities = []string{"text", "audio"}
		}
		session = map[string]any{
			"tools":                     c.buildWireTools(c.req.SelfIntention),
			"modalities":                modalities,
			"input_audio_format":        "pcm",
			"output_audio_format":       "pcm",
			"input_audio_transcription": map[string]any{"model": "qwen3-asr-flash-realtime"},
			"turn_detection":            turnDetection,
		}
		if voice := strings.TrimSpace(c.req.VoiceRef); voice != "" {
			session["voice"] = voice
		}
		if instr := strings.TrimSpace(c.req.SystemInstructions); instr != "" {
			session["instructions"] = instr
		}
	case "dashscope_38":
		turnDetection, err := dashScope38TurnDetection(c.req.TurnDetection, c.strict)
		if err != nil {
			return nil, err
		}
		modalities := []string{"text"}
		if c.req.AudioOutputEnabled() {
			modalities = []string{"text", "audio"}
		}
		voice := strings.TrimSpace(FirstNonEmpty(c.req.VoiceRef, "Tina"))
		session = map[string]any{
			"modalities":   modalities,
			"instructions": c.req.SystemInstructions,
			"audio": map[string]any{
				"input": map[string]any{
					"format": map[string]any{
						"type":           "pcm",
						"sample_rate":    16000,
						"sample_format":  "s16le",
						"channels":       1,
						"packing":        "interleaved",
						"channel_layout": "mono",
					},
				},
				"output": map[string]any{
					"format": map[string]any{"type": "pcm", "sample_rate": 24000},
					"voice":  voice,
				},
			},
			"input_audio_transcription": map[string]any{"model": "qwen3-asr-flash-realtime"},
			"turn_detection":            turnDetection,
			"tools":                     c.buildWireTools(c.req.SelfIntention),
			"enable_search":             false,
		}
	case "xai":
		voice := strings.TrimSpace(FirstNonEmpty(c.req.VoiceRef, "eve"))
		var xaiTD any = map[string]any{"type": nil}
		if !c.strict && c.req.TurnDetection == runtimev1.AiRealtimeTurnDetectionMode_AI_REALTIME_TURN_DETECTION_MODE_SERVER_VAD {
			xaiTD = map[string]any{"type": "server_vad", "create_response": false, "interrupt_response": false}
		}
		session = map[string]any{
			"model":          c.modelID,
			"voice":          voice,
			"instructions":   c.req.SystemInstructions,
			"turn_detection": xaiTD,
			"resumption":     map[string]any{"enabled": false},
			"tools":          c.buildWireTools(false),
			"audio": map[string]any{
				"input":  map[string]any{"format": map[string]any{"type": "audio/pcm", "rate": 24000}, "transport": "json"},
				"output": map[string]any{"format": map[string]any{"type": "audio/pcm", "rate": 24000}, "transport": "json"},
			},
		}
	default:
		var turnDetection any
		switch c.req.TurnDetection {
		case runtimev1.AiRealtimeTurnDetectionMode_AI_REALTIME_TURN_DETECTION_MODE_MANUAL:
		case runtimev1.AiRealtimeTurnDetectionMode_AI_REALTIME_TURN_DETECTION_MODE_SERVER_VAD:
			turnDetection = map[string]any{"type": "server_vad", "create_response": false, "interrupt_response": false}
		case runtimev1.AiRealtimeTurnDetectionMode_AI_REALTIME_TURN_DETECTION_MODE_UNSPECIFIED:
			if c.strict {
				return nil, realtimeInputError("OpenAI Realtime turn detection mode is unsupported")
			}
		default:
			return nil, realtimeInputError("OpenAI Realtime turn detection mode is unsupported")
		}
		modalities := []string{"text"}
		if c.req.AudioOutputEnabled() {
			modalities = []string{"audio"}
		}
		voice := strings.TrimSpace(FirstNonEmpty(c.req.VoiceRef, "marin"))
		session = map[string]any{
			"type":              "realtime",
			"model":             c.modelID,
			"output_modalities": modalities,
			"tools":             c.buildWireTools(c.req.SelfIntention),
			"truncation":        "disabled",
			"audio": map[string]any{
				"input": map[string]any{
					"format":         map[string]any{"type": "audio/pcm", "rate": 24000},
					"turn_detection": turnDetection,
					"transcription":  map[string]any{"model": "gpt-transcribe"},
				},
				"output": map[string]any{
					"format": map[string]any{"type": "audio/pcm", "rate": 24000},
					"voice":  voice,
				},
			},
		}
		if c.req.SystemInstructions != "" {
			session["instructions"] = c.req.SystemInstructions
		}
	}
	if c.req.Temperature != nil {
		session["temperature"] = *c.req.Temperature
	}

	raw, err := json.Marshal(map[string]any{
		"event_id": eventID,
		"type":     "session.update",
		"session":  session,
	})
	if err != nil {
		return nil, dialectInputError(c.dialectID, "open", "marshal session.update frame", err)
	}
	return [][]byte{raw}, nil
}

func (c *openAIRealtimeWSCodec) EncodeTextInput(sessionID string, text string) (RealtimeCodecEffect, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return RealtimeCodecEffect{}, dialectInputError(c.dialectID, "session", "realtime codec is closed", nil)
	}
	trimmed := strings.TrimSpace(text)
	if trimmed == "" {
		return RealtimeCodecEffect{}, dialectInputError(c.dialectID, "text", "realtime text input is required", nil)
	}
	itemFrame, err := realtimeConversationText(c.nextEventID(sessionID, "item"), "user", trimmed)
	if err != nil {
		return RealtimeCodecEffect{}, dialectInputError(c.dialectID, "text", "marshal conversation.item.create", err)
	}
	respPayload := map[string]any{
		"event_id": c.nextEventID(sessionID, "resp"),
		"type":     "response.create",
	}
	if c.profile == "xai" {
		respPayload["response"] = map[string]any{"modalities": []string{"text", "audio"}}
	}
	respFrame, err := json.Marshal(respPayload)
	if err != nil {
		return RealtimeCodecEffect{}, dialectInputError(c.dialectID, "text", "marshal response.create", err)
	}
	return RealtimeCodecEffect{
		OutboundFrames: [][]byte{itemFrame, respFrame},
	}, nil
}

func (c *openAIRealtimeWSCodec) EncodeAudioInput(sessionID string, pcm []byte, commit bool) (RealtimeCodecEffect, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return RealtimeCodecEffect{}, dialectInputError(c.dialectID, "session", "realtime codec is closed", nil)
	}
	if len(pcm) == 0 && !commit {
		return RealtimeCodecEffect{}, dialectInputError(c.dialectID, "audio", "audio frame or commit is required", nil)
	}
	if len(pcm)%2 != 0 {
		return RealtimeCodecEffect{}, dialectInputError(c.dialectID, "audio", "PCM16 audio frame length must be even", nil)
	}
	var frames [][]byte
	if len(pcm) > 0 {
		appendFrame, err := json.Marshal(map[string]any{
			"event_id": c.nextEventID(sessionID, "audio"),
			"type":     "input_audio_buffer.append",
			"audio":    base64.StdEncoding.EncodeToString(pcm),
		})
		if err != nil {
			return RealtimeCodecEffect{}, dialectInputError(c.dialectID, "audio", "marshal input_audio_buffer.append", err)
		}
		frames = append(frames, appendFrame)
	}
	if commit {
		commitFrame, err := json.Marshal(map[string]any{
			"event_id": c.nextEventID(sessionID, "commit"),
			"type":     "input_audio_buffer.commit",
		})
		if err != nil {
			return RealtimeCodecEffect{}, dialectInputError(c.dialectID, "audio", "marshal input_audio_buffer.commit", err)
		}
		frames = append(frames, commitFrame)
	}
	return RealtimeCodecEffect{OutboundFrames: frames}, nil
}

func (c *openAIRealtimeWSCodec) EncodeRealtimeInput(eventID string, req *runtimev1.AppendRealtimeInputRequest) (RealtimeCodecEffect, error) {
	if req == nil {
		return RealtimeCodecEffect{}, realtimeInputError("Realtime input is required")
	}
	var wire []byte
	var err error
	switch input := req.GetInput().(type) {
	case *runtimev1.AppendRealtimeInputRequest_AudioFrame:
		frame := input.AudioFrame.GetFrame()
		valid := len(frame) > 0 && (c.profile == "dashscope" || c.profile == "dashscope_38" || len(frame)%2 == 0)
		if !valid {
			return RealtimeCodecEffect{}, realtimeInputError("Realtime audio frame is invalid")
		}
		wire, err = json.Marshal(map[string]any{
			"event_id": eventID,
			"type":     "input_audio_buffer.append",
			"audio":    base64.StdEncoding.EncodeToString(frame),
		})
	case *runtimev1.AppendRealtimeInputRequest_Text:
		if input.Text == nil || strings.TrimSpace(input.Text.GetText()) == "" {
			return RealtimeCodecEffect{}, realtimeInputError("Realtime text input is required")
		}
		wire, err = realtimeConversationText(eventID, "user", input.Text.GetText())
	case *runtimev1.AppendRealtimeInputRequest_OwnerContext:
		if input.OwnerContext == nil || strings.TrimSpace(input.OwnerContext.GetText()) == "" ||
			input.OwnerContext.GetKind() == runtimev1.AiRealtimeOwnerContextKind_AI_REALTIME_OWNER_CONTEXT_KIND_UNSPECIFIED {
			return RealtimeCodecEffect{}, realtimeInputError("Realtime owner context is required")
		}
		wire, err = realtimeConversationText(eventID, "system", input.OwnerContext.GetText())
	default:
		return RealtimeCodecEffect{}, realtimeInputError("Realtime input variant is invalid")
	}
	if err != nil {
		return RealtimeCodecEffect{}, err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return RealtimeCodecEffect{}, realtimeInputError("Realtime Session is closed")
	}
	if c.req.SelfIntention && req.GetOwnerContext() != nil && c.contextCursor != "" {
		var event map[string]any
		if err := json.Unmarshal(wire, &event); err != nil {
			return RealtimeCodecEffect{}, err
		}
		item := event["item"].(map[string]any)
		item["id"] = eventID
		event["previous_item_id"] = c.contextCursor
		wire, err = json.Marshal(event)
		if err != nil {
			return RealtimeCodecEffect{}, err
		}
		c.contextCursor = eventID
	}
	return RealtimeCodecEffect{OutboundFrames: [][]byte{wire}}, nil
}

func (c *openAIRealtimeWSCodec) EncodeOwnerControl(eventID string, req *runtimev1.SubmitRealtimeOwnerControlRequest) (RealtimeCodecEffect, error) {
	if req == nil {
		return RealtimeCodecEffect{}, realtimeInputError("Realtime owner control is required")
	}
	if req.GetControl() == runtimev1.AiRealtimeOwnerControlKind_AI_REALTIME_OWNER_CONTROL_KIND_PAUSE_RESPONSE ||
		req.GetControl() == runtimev1.AiRealtimeOwnerControlKind_AI_REALTIME_OWNER_CONTROL_KIND_CANCEL_RESPONSE {
		return c.EncodeInterrupt(eventID, c.CurrentResponseKey())
	}
	c.mu.Lock()
	closed, stopping := c.closed, c.stop != nil
	c.mu.Unlock()
	if closed || stopping {
		return RealtimeCodecEffect{}, realtimeInputError("Realtime Session is closed or stopping")
	}

	var payload map[string]any
	switch req.GetControl() {
	case runtimev1.AiRealtimeOwnerControlKind_AI_REALTIME_OWNER_CONTROL_KIND_COMMIT_INPUT:
		payload = map[string]any{"event_id": eventID, "type": "input_audio_buffer.commit"}
	case runtimev1.AiRealtimeOwnerControlKind_AI_REALTIME_OWNER_CONTROL_KIND_START_RESPONSE,
		runtimev1.AiRealtimeOwnerControlKind_AI_REALTIME_OWNER_CONTROL_KIND_CONTINUE_RESPONSE:
		payload = map[string]any{"event_id": eventID, "type": "response.create"}
		if c.profile == "xai" {
			payload["response"] = map[string]any{"modalities": []string{"text", "audio"}}
		}
	default:
		return RealtimeCodecEffect{}, realtimeInputError("Realtime owner control is unsupported")
	}
	wire, err := json.Marshal(payload)
	if err != nil {
		return RealtimeCodecEffect{}, err
	}
	effect := RealtimeCodecEffect{OutboundFrames: [][]byte{wire}}

	c.mu.Lock()
	restore := c.toolsDisabled && c.req.SelfIntention
	c.toolsDisabled = false
	c.mu.Unlock()
	if restore {
		toolsWire, err := c.selfIntentionToolsUpdate(eventID+"_tools", true)
		if err != nil {
			return RealtimeCodecEffect{}, err
		}
		effect.OutboundFrames = append([][]byte{toolsWire}, effect.OutboundFrames...)
	}
	return effect, nil
}

// @nimi-authority: rule.nimi.runtime.ai-provider.r116
func (c *openAIRealtimeWSCodec) EncodeInterrupt(eventID string, responseKey string) (RealtimeCodecEffect, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return RealtimeCodecEffect{}, realtimeInputError("Realtime Session is closed")
	}
	if c.strict {
		if responseKey == "" || responseKey != c.responseKey || c.stop != nil {
			return RealtimeCodecEffect{}, realtimeInputError("Realtime output track is not current")
		}
		raw, err := json.Marshal(map[string]any{
			"event_id":    eventID,
			"type":        "response.cancel",
			"response_id": responseKey,
		})
		if err != nil {
			return RealtimeCodecEffect{}, err
		}
		c.stop = &realtimeWireStop{key: responseKey, ready: make(chan struct{})}
		return RealtimeCodecEffect{
			OutboundFrames:  [][]byte{raw},
			AwaitNativeStop: true,
			ResponseKey:     responseKey,
		}, nil
	}
	key := strings.TrimSpace(FirstNonEmpty(responseKey, c.responseKey))
	if c.stop != nil {
		return RealtimeCodecEffect{}, realtimeInputError("Realtime output track is already stopping")
	}
	payload := map[string]any{
		"event_id": c.nextEventID(eventID, "cancel"),
		"type":     "response.cancel",
	}
	if key != "" {
		payload["response_id"] = key
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return RealtimeCodecEffect{}, dialectInputError(c.dialectID, "interrupt", "marshal response.cancel", err)
	}
	awaitStop := false
	if key != "" {
		c.stop = &realtimeWireStop{key: key, ready: make(chan struct{})}
		awaitStop = true
	}
	return RealtimeCodecEffect{
		OutboundFrames:  [][]byte{raw},
		AwaitNativeStop: awaitStop,
		ResponseKey:     key,
	}, nil
}

// @nimi-authority: rule.nimi.runtime.ai-provider.r115
func (c *openAIRealtimeWSCodec) EncodeSelfIntentionResult(eventID, callID, result string) (RealtimeCodecEffect, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.req.SelfIntention || c.closed || c.stop != nil || c.responseKey != "" || callID == "" || len(result) > 4096 {
		return RealtimeCodecEffect{}, realtimeInputError("self-intention result is not current")
	}
	output, err := json.Marshal(map[string]any{
		"event_id": eventID + "_result",
		"type":     "conversation.item.create",
		"item":     map[string]any{"type": "function_call_output", "call_id": callID, "output": result},
	})
	if err != nil {
		return RealtimeCodecEffect{}, err
	}
	disable, err := c.selfIntentionToolsUpdate(eventID+"_tools", false)
	if err != nil {
		return RealtimeCodecEffect{}, err
	}
	continuation, _ := json.Marshal(map[string]any{"event_id": eventID, "type": "response.create"})
	c.toolsDisabled = true
	return RealtimeCodecEffect{OutboundFrames: [][]byte{output, disable, continuation}}, nil
}

func (c *openAIRealtimeWSCodec) ResetAgentContext(eventID string) (RealtimeCodecEffect, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.req.SelfIntention || c.closed || c.stop != nil || c.responseKey != "" {
		return RealtimeCodecEffect{}, realtimeInputError("Agent context is not idle")
	}
	effect := RealtimeCodecEffect{}
	keep := []string{}
	for index, itemID := range c.contextItems {
		if itemID == c.pendingAudio {
			keep = append(keep, itemID)
			continue
		}
		wire, err := json.Marshal(map[string]any{
			"event_id": fmt.Sprintf("%s_%d", eventID, index),
			"type":     "conversation.item.delete",
			"item_id":  itemID,
		})
		if err != nil {
			return RealtimeCodecEffect{}, err
		}
		effect.OutboundFrames = append(effect.OutboundFrames, wire)
	}
	c.contextItems = keep
	c.contextCursor = "root"
	return effect, nil
}

func (c *openAIRealtimeWSCodec) CurrentResponseKey() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.responseKey
}

func (c *openAIRealtimeWSCodec) WaitNativeStop(ctx context.Context, key string) (RealtimeStopResult, error) {
	c.mu.Lock()
	stop := c.stop
	if stop == nil || stop.key != key {
		c.mu.Unlock()
		return RealtimeStopResult{}, realtimeInputError("Realtime native stop is not pending")
	}
	c.mu.Unlock()
	select {
	case <-ctx.Done():
		return RealtimeStopResult{}, ctx.Err()
	case <-stop.ready:
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.stop == stop {
		c.stop = nil
		c.responseKey = ""
	}
	return stop.result, stop.err
}

func (c *openAIRealtimeWSCodec) DecodeFrame(frame []byte) ([]RealtimeCodecEvent, error) {
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return nil, nil
	}
	selfIntentionActive := c.req.SelfIntention && !c.toolsDisabled
	selfIntentionConfigured := c.req.SelfIntention
	c.mu.Unlock()

	var header struct {
		Type   string `json:"type"`
		ItemID string `json:"item_id"`
		Item   struct {
			ID string `json:"id"`
		} `json:"item"`
	}
	if err := json.Unmarshal(frame, &header); err == nil {
		c.mu.Lock()
		if c.req.SelfIntention && (header.Type == "conversation.item.created" || header.Type == "conversation.item.added" || header.Type == "response.output_item.added") {
			if header.Item.ID != "" && !slices.Contains(c.contextItems, header.Item.ID) {
				c.contextItems = append(c.contextItems, header.Item.ID)
			}
		}
		if c.req.SelfIntention && header.Type == "input_audio_buffer.committed" {
			c.pendingAudio = header.ItemID
		}
		if header.Type == "response.created" {
			c.pendingAudio = ""
		}
		c.mu.Unlock()
	}

	events, err := c.decodeProfileFrame(frame, selfIntentionActive, selfIntentionConfigured)
	if err != nil {
		return nil, err
	}

	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return nil, nil
	}
	output := make([]RealtimeCodecEvent, 0, len(events))
	for _, event := range events {
		if event.Kind == RealtimeEventSessionOpened {
			c.ready = true
		}
		if stop := c.stop; stop != nil && isRealtimeOutputEventKind(event.Kind) && event.ResponseKey == stop.key {
			if event.Kind == RealtimeEventTurnCompleted && !stop.finished {
				stop.result = RealtimeStopResult{Status: event.ResponseStatus, Usage: event.Usage, Observation: "response.done"}
				stop.finished = true
				close(stop.ready)
			}
			continue
		}
		if event.Kind == RealtimeEventOutputStarted {
			if c.strict && c.responseKey != "" && c.responseKey != event.ResponseKey {
				return nil, realtimeOutputError(fmt.Sprintf("Realtime response overlaps an active output: active=%s incoming=%s", c.responseKey, event.ResponseKey))
			}
			if event.ResponseKey != "" {
				c.responseKey = event.ResponseKey
			}
		}
		if event.Kind == RealtimeEventTurnCompleted && event.ResponseKey != "" && event.ResponseKey == c.responseKey {
			c.responseKey = ""
		}
		output = append(output, event)
	}
	return output, nil
}

func (c *openAIRealtimeWSCodec) decodeProfileFrame(frame []byte, selfIntentionActive, selfIntentionConfigured bool) ([]RealtimeCodecEvent, error) {
	var ev realtimeServerEvent
	invalid := func(msg string) ([]RealtimeCodecEvent, error) {
		return nil, dialectWireDecodeError(c.dialectID, "frame", msg, nil)
	}
	if len(frame) == 0 || json.Unmarshal(frame, &ev) != nil || strings.TrimSpace(ev.Type) == "" {
		return invalid("Realtime server frame is not a valid JSON event")
	}
	respKey := firstExactRealtimeString(ev.ResponseID, ev.Response.ID)
	if !c.strict && respKey == "" {
		respKey = c.CurrentResponseKey()
	}
	out := RealtimeCodecEvent{
		ResponseKey:    respKey,
		ProviderItemID: ev.ItemID,
		RawType:        ev.Type,
	}

	switch c.profile {
	case "dashscope", "dashscope_38":
		switch ev.Type {
		case "session.created":
			return nil, nil
		case "session.updated":
			if c.profile == "dashscope_38" && c.strict {
				if field, ok := validDashScope38RealtimeReady(frame, c.modelID, c.req, selfIntentionActive); !ok {
					slog.Warn("DashScope 3.8 Realtime session echo mismatch", "field", field)
					return nil, realtimeOutputError("DashScope 3.8 Realtime session echo mismatch: " + field)
				}
			}
			out.Kind = RealtimeEventSessionOpened
		case "input_audio_buffer.speech_started":
			out.Kind = RealtimeEventSpeechStarted
		case "input_audio_buffer.speech_stopped":
			out.Kind = RealtimeEventSpeechStopped
		case "input_audio_buffer.committed":
			if strings.TrimSpace(ev.ItemID) == "" {
				return invalid("DashScope Realtime committed input identity is missing")
			}
			out.Kind = RealtimeEventInputCommitted
		case "conversation.item.input_audio_transcription.text", "conversation.item.input_audio_transcription.delta":
			out.Kind = RealtimeEventTranscriptDelta
			out.TextDelta = ev.Text + ev.Stash
		case "conversation.item.input_audio_transcription.completed":
			out.Kind = RealtimeEventTranscriptFinal
			out.TextDelta = ev.Transcript
		case "conversation.item.input_audio_transcription.failed":
			out.Kind = RealtimeEventInputTranscriptionFailed
			out.Diagnostic = &aidiagnostic.ExecutionDiagnostic{
				Layer:           aidiagnostic.UpstreamOrEngine,
				Dialect:         c.dialectID,
				UpstreamCode:    aidiagnostic.SanitizeUpstreamText(realtimeErrCode(ev.Error), 64),
				UpstreamMessage: "realtime input transcription failed",
			}
		case "response.created":
			out.Kind = RealtimeEventOutputStarted
		case "response.audio_transcript.delta", "response.output_audio_transcript.delta", "response.text.delta", "response.output_text.delta":
			out.Kind = RealtimeEventTextDelta
			out.TextDelta = ev.Delta
		case "response.audio_transcript.done", "response.output_audio_transcript.done":
			out.Kind = RealtimeEventTextFinal
			out.TextDelta = ev.Transcript
		case "response.text.done", "response.output_text.done":
			out.Kind = RealtimeEventTextFinal
			out.TextDelta = ev.Text
		case "response.audio.delta", "response.output_audio.delta":
			audio, err := base64.StdEncoding.DecodeString(ev.Delta)
			if err != nil || len(audio) == 0 {
				return invalid("DashScope Realtime audio frame is invalid")
			}
			out.Kind = RealtimeEventAudioDelta
			out.AudioBytes = audio
			out.AudioMIME = "audio/pcm;rate=24000"
		case "response.audio.done", "response.output_audio.done":
			out.Kind = RealtimeEventAudioDone
		case "response.function_call_arguments.done":
			return c.decodeFunctionCallEvent(ev, selfIntentionConfigured)
		case "response.done":
			out.Kind = RealtimeEventTurnCompleted
			out.OutputTypes = realtimeOutputTypes(ev.Response.Output)
			switch strings.TrimSpace(ev.Response.Status) {
			case "completed":
				out.ResponseStatus = RealtimeResponseStatusCompleted
			case "cancelled", "canceled":
				out.ResponseStatus = RealtimeResponseStatusCancelled
			case "failed", "incomplete":
				out.ResponseStatus = RealtimeResponseStatusFailed
				if ev.Response.StatusDetails != nil && ev.Response.StatusDetails.Error != nil {
					projected := openAIRealtimeFailure(c.dialectID, ev.Response.StatusDetails.Error)
					out.FailureReason = projected.FailureReason
					out.Diagnostic = projected.Diagnostic
				}
			default:
				return invalid("DashScope Realtime response terminal status is invalid")
			}
			if ev.Response.Usage != nil {
				if ev.Response.Usage.InputTokens == nil || ev.Response.Usage.OutputTokens == nil || *ev.Response.Usage.InputTokens < 0 || *ev.Response.Usage.OutputTokens < 0 {
					return invalid("Realtime usage is incomplete")
				}
				out.Usage = &runtimev1.UsageStats{InputTokens: *ev.Response.Usage.InputTokens, OutputTokens: *ev.Response.Usage.OutputTokens}
			}
		case "error":
			return []RealtimeCodecEvent{openAIRealtimeFailure(c.dialectID, ev.Error)}, nil
		default:
			return nil, nil
		}
		return []RealtimeCodecEvent{out}, nil

	case "xai":
		switch ev.Type {
		case "session.created", "conversation.created", "conversation.item.added", "conversation.item.deleted",
			"conversation.item.truncated", "input_audio_buffer.cleared", "response.output_item.added",
			"response.output_item.done", "response.content_part.added", "response.content_part.done":
			return nil, nil
		case "session.updated":
			if c.strict && !validXAIRealtimeReady(frame, c.modelID, c.req) {
				return invalid("xAI Realtime event is invalid")
			}
			out.Kind = RealtimeEventSessionOpened
		case "input_audio_buffer.committed":
			out.Kind = RealtimeEventInputCommitted
		case "conversation.item.input_audio_transcription.updated":
			out.Kind = RealtimeEventTranscriptDelta
			out.TextDelta = ev.Transcript
		case "conversation.item.input_audio_transcription.completed":
			out.Kind = RealtimeEventTranscriptFinal
			out.TextDelta = ev.Transcript
		case "response.created":
			if c.strict && ev.Response.Status != "in_progress" {
				return invalid("xAI Realtime event is invalid")
			}
			out.Kind = RealtimeEventOutputStarted
		case "response.output_audio_transcript.delta", "response.text.delta", "response.output_text.delta":
			out.Kind = RealtimeEventTextDelta
			out.TextDelta = ev.Delta
		case "response.output_audio_transcript.done":
			out.Kind = RealtimeEventTextFinal
			out.TextDelta = ev.Transcript
		case "response.output_audio.delta":
			audio, err := base64.StdEncoding.Strict().DecodeString(ev.Delta)
			if err != nil || len(audio) == 0 || len(audio)%2 != 0 {
				return invalid("xAI Realtime event is invalid")
			}
			out.Kind = RealtimeEventAudioDelta
			out.AudioBytes = audio
			out.AudioMIME = "audio/pcm;rate=24000"
		case "response.output_audio.done":
			out.Kind = RealtimeEventAudioDone
		case "response.function_call_arguments.done":
			if !c.strict && len(c.req.Tools) > 0 {
				return c.decodeFunctionCallEvent(ev, false)
			}
			return invalid("xAI Realtime event is invalid")
		case "response.done":
			out.Kind = RealtimeEventTurnCompleted
			out.OutputTypes = realtimeOutputTypes(ev.Response.Output)
			switch ev.Response.Status {
			case "completed":
				out.ResponseStatus = RealtimeResponseStatusCompleted
			case "cancelled":
				out.ResponseStatus = RealtimeResponseStatusCancelled
			case "incomplete":
				out.ResponseStatus = RealtimeResponseStatusFailed
				if ev.Response.StatusDetails != nil && ev.Response.StatusDetails.Error != nil {
					projected := openAIRealtimeFailure(c.dialectID, ev.Response.StatusDetails.Error)
					out.FailureReason = projected.FailureReason
					out.Diagnostic = projected.Diagnostic
				}
			default:
				return invalid("xAI Realtime event is invalid")
			}
			if u := ev.Response.Usage; u != nil {
				if u.InputTokens == nil || u.OutputTokens == nil || *u.InputTokens < 0 || *u.OutputTokens < 0 {
					return invalid("xAI Realtime event is invalid")
				}
				out.Usage = &runtimev1.UsageStats{InputTokens: *u.InputTokens, OutputTokens: *u.OutputTokens}
			}
		case "error":
			return []RealtimeCodecEvent{openAIRealtimeFailure(c.dialectID, ev.Error)}, nil
		default:
			if c.strict {
				return invalid("xAI Realtime event is invalid")
			}
			return nil, nil
		}
		if c.strict && isRealtimeOutputEventKind(out.Kind) && out.ResponseKey == "" {
			return invalid("xAI Realtime event is invalid")
		}
		if c.strict && isRealtimeInputItemEventKind(out.Kind) && out.ProviderItemID == "" {
			return invalid("xAI Realtime event is invalid")
		}
		return []RealtimeCodecEvent{out}, nil

	default: // "openai"
		switch ev.Type {
		case "session.created":
			return nil, nil
		case "session.updated":
			if c.strict && !validOpenAIRealtimeReady(frame, c.modelID, c.req, selfIntentionActive) {
				return invalid("OpenAI Realtime event is invalid")
			}
			out.Kind = RealtimeEventSessionOpened
		case "input_audio_buffer.committed":
			out.Kind = RealtimeEventInputCommitted
		case "input_audio_buffer.speech_started":
			out.Kind = RealtimeEventSpeechStarted
		case "input_audio_buffer.speech_stopped":
			out.Kind = RealtimeEventSpeechStopped
		case "conversation.item.input_audio_transcription.delta":
			out.Kind = RealtimeEventTranscriptDelta
			out.TextDelta = ev.Delta
			out.TranscriptTextDelta = true
		case "conversation.item.input_audio_transcription.completed":
			out.Kind = RealtimeEventTranscriptFinal
			out.TextDelta = ev.Transcript
		case "conversation.item.input_audio_transcription.failed":
			out.Kind = RealtimeEventInputTranscriptionFailed
			out.Diagnostic = &aidiagnostic.ExecutionDiagnostic{
				Layer:           aidiagnostic.UpstreamOrEngine,
				Dialect:         c.dialectID,
				UpstreamCode:    aidiagnostic.SanitizeUpstreamText(realtimeErrCode(ev.Error), 64),
				UpstreamMessage: "realtime input transcription failed",
			}
		case "response.created":
			out.Kind = RealtimeEventOutputStarted
		case "response.output_text.delta", "response.output_audio_transcript.delta", "response.audio_transcript.delta", "response.text.delta":
			out.Kind = RealtimeEventTextDelta
			out.TextDelta = ev.Delta
		case "response.output_text.done":
			out.Kind = RealtimeEventTextFinal
			out.TextDelta = ev.Text
		case "response.output_audio_transcript.done":
			out.Kind = RealtimeEventTextFinal
			out.TextDelta = ev.Transcript
		case "response.output_audio.delta", "response.audio.delta":
			audio, err := base64.StdEncoding.DecodeString(ev.Delta)
			if err != nil || len(audio) == 0 || len(audio)%2 != 0 {
				return invalid("OpenAI Realtime event is invalid")
			}
			out.Kind = RealtimeEventAudioDelta
			out.AudioBytes = audio
			out.AudioMIME = "audio/pcm;rate=24000"
		case "response.output_audio.done", "response.audio.done":
			out.Kind = RealtimeEventAudioDone
		case "response.function_call_arguments.done":
			return c.decodeFunctionCallEvent(ev, selfIntentionConfigured)
		case "response.done":
			out.Kind = RealtimeEventTurnCompleted
			out.OutputTypes = realtimeOutputTypes(ev.Response.Output)
			switch ev.Response.Status {
			case "completed":
				out.ResponseStatus = RealtimeResponseStatusCompleted
			case "cancelled":
				out.ResponseStatus = RealtimeResponseStatusCancelled
			case "failed", "incomplete":
				out.ResponseStatus = RealtimeResponseStatusFailed
				if ev.Response.StatusDetails != nil && ev.Response.StatusDetails.Error != nil {
					projected := openAIRealtimeFailure(c.dialectID, ev.Response.StatusDetails.Error)
					out.FailureReason = projected.FailureReason
					out.Diagnostic = projected.Diagnostic
				}
			default:
				return invalid("OpenAI Realtime event is invalid")
			}
			if ev.Response.Usage != nil {
				if ev.Response.Usage.InputTokens == nil || ev.Response.Usage.OutputTokens == nil || *ev.Response.Usage.InputTokens < 0 || *ev.Response.Usage.OutputTokens < 0 {
					return invalid("OpenAI Realtime event is invalid")
				}
				out.Usage = &runtimev1.UsageStats{InputTokens: *ev.Response.Usage.InputTokens, OutputTokens: *ev.Response.Usage.OutputTokens}
			}
		case "error":
			return []RealtimeCodecEvent{openAIRealtimeFailure(c.dialectID, ev.Error)}, nil
		default:
			return nil, nil
		}
		if c.strict && isRealtimeOutputEventKind(out.Kind) && out.ResponseKey == "" {
			return invalid("OpenAI Realtime event is invalid")
		}
		if c.strict && isRealtimeInputItemEventKind(out.Kind) && out.ProviderItemID == "" {
			return invalid("OpenAI Realtime event is invalid")
		}
		return []RealtimeCodecEvent{out}, nil
	}
}

func (c *openAIRealtimeWSCodec) decodeFunctionCallEvent(ev realtimeServerEvent, selfIntentionConfigured bool) ([]RealtimeCodecEvent, error) {
	if selfIntentionConfigured {
		if ev.Name != agentintent.FunctionName || ev.CallID == "" || len(ev.CallID) > 256 || ev.ResponseID == "" {
			return nil, nil
		}
		return []RealtimeCodecEvent{{
			Kind:           RealtimeEventSelfIntention,
			ResponseKey:    ev.ResponseID,
			ProviderItemID: ev.ItemID,
			TextDelta:      ev.Arguments,
			ToolCall: &TextToolCall{
				ID:            ev.CallID,
				Name:          ev.Name,
				ArgumentsJSON: ev.Arguments,
			},
			RawType: ev.Type,
		}}, nil
	}
	if len(c.req.Tools) > 0 {
		return []RealtimeCodecEvent{{
			Kind:           RealtimeEventToolCall,
			ResponseKey:    firstExactRealtimeString(ev.ResponseID, ev.Response.ID),
			ProviderItemID: ev.ItemID,
			ToolCall: &TextToolCall{
				ID:            strings.TrimSpace(ev.CallID),
				Name:          strings.TrimSpace(ev.Name),
				ArgumentsJSON: strings.TrimSpace(ev.Arguments),
			},
			RawType: ev.Type,
		}}, nil
	}
	return nil, dialectWireDecodeError(c.dialectID, "tool_call", "invalid private self-intention call", nil)
}

func realtimeErrCode(e *realtimeProviderError) string {
	if e == nil {
		return ""
	}
	return strings.TrimSpace(e.Code)
}

func validOpenAIRealtimeReady(raw []byte, expectedModel string, expected RealtimeSessionRequest, selfIntentionEnabled bool) bool {
	var event struct {
		Session struct {
			Type             string          `json:"type"`
			Model            string          `json:"model"`
			Truncation       string          `json:"truncation"`
			OutputModalities []string        `json:"output_modalities"`
			Tools            json.RawMessage `json:"tools"`
			Audio            struct {
				Input struct {
					Format struct {
						Type string `json:"type"`
						Rate uint32 `json:"rate"`
					} `json:"format"`
					TurnDetection json.RawMessage `json:"turn_detection"`
				} `json:"input"`
				Output struct {
					Format struct {
						Type string `json:"type"`
						Rate uint32 `json:"rate"`
					} `json:"format"`
				} `json:"output"`
			} `json:"audio"`
		} `json:"session"`
	}
	if json.Unmarshal(raw, &event) != nil {
		return false
	}
	s := event.Session
	if s.Type != "realtime" || s.Model != expectedModel || s.Truncation != "disabled" || len(s.OutputModalities) != 1 ||
		(s.OutputModalities[0] != "text" && s.OutputModalities[0] != "audio") ||
		s.Audio.Input.Format.Type != "audio/pcm" || s.Audio.Input.Format.Rate != 24000 ||
		s.Audio.Output.Format.Type != "audio/pcm" || s.Audio.Output.Format.Rate != 24000 {
		return false
	}
	expectedToolNames := []string{}
	if selfIntentionEnabled {
		expectedToolNames = []string{agentintent.FunctionName}
	} else if len(expected.Tools) > 0 {
		expectedToolNames = make([]string, 0, len(expected.Tools))
		for _, t := range expected.Tools {
			expectedToolNames = append(expectedToolNames, strings.TrimSpace(t.Name))
		}
	}
	var tools []json.RawMessage
	if len(s.Tools) == 0 || json.Unmarshal(s.Tools, &tools) != nil || tools == nil || len(tools) != len(expectedToolNames) {
		return false
	}
	for i, wantName := range expectedToolNames {
		var tool struct {
			Name string `json:"name"`
		}
		if json.Unmarshal(tools[i], &tool) != nil || tool.Name != wantName {
			return false
		}
	}
	if expected.InputAudio == nil || expected.InputAudio.GetCodec() != runtimev1.AiRealtimeAudioCodec_AI_REALTIME_AUDIO_CODEC_PCM_S16LE || expected.InputAudio.GetSampleRateHz() != 24000 || expected.InputAudio.GetChannelCount() != 1 {
		return false
	}
	modality := "text"
	if expected.AudioOutputEnabled() {
		modality = "audio"
	}
	if s.OutputModalities[0] != modality {
		return false
	}
	if string(s.Audio.Input.TurnDetection) == "null" {
		return expected.TurnDetection == runtimev1.AiRealtimeTurnDetectionMode_AI_REALTIME_TURN_DETECTION_MODE_MANUAL
	}
	if expected.TurnDetection != runtimev1.AiRealtimeTurnDetectionMode_AI_REALTIME_TURN_DETECTION_MODE_SERVER_VAD {
		return false
	}
	var vad struct {
		Type              string `json:"type"`
		CreateResponse    *bool  `json:"create_response"`
		InterruptResponse *bool  `json:"interrupt_response"`
	}
	return json.Unmarshal(s.Audio.Input.TurnDetection, &vad) == nil && vad.Type == "server_vad" &&
		vad.CreateResponse != nil && !*vad.CreateResponse && vad.InterruptResponse != nil && !*vad.InterruptResponse
}

func validXAIRealtimeReady(raw []byte, expectedModel string, expected RealtimeSessionRequest) bool {
	type audioFormat struct {
		Format struct {
			Type string `json:"type"`
			Rate uint32 `json:"rate"`
		} `json:"format"`
		Transport string `json:"transport"`
	}
	var event struct {
		Session struct {
			Model         string `json:"model"`
			Voice         string `json:"voice"`
			Instructions  string `json:"instructions"`
			TurnDetection *struct {
				Type        json.RawMessage `json:"type"`
				IdleTimeout *int64          `json:"idle_timeout_ms"`
			} `json:"turn_detection"`
			Audio *struct {
				Input  audioFormat `json:"input"`
				Output audioFormat `json:"output"`
			} `json:"audio"`
			Tools      []json.RawMessage `json:"tools"`
			Resumption *struct {
				Enabled bool `json:"enabled"`
			} `json:"resumption"`
		} `json:"session"`
	}
	if json.Unmarshal(raw, &event) != nil {
		return false
	}
	s := event.Session
	if s.Audio != nil {
		for _, f := range []audioFormat{s.Audio.Input, s.Audio.Output} {
			if f.Format.Type != "audio/pcm" || f.Format.Rate != 24000 || (f.Transport != "" && f.Transport != "json") {
				return false
			}
		}
	}
	expectedVoice := strings.TrimSpace(FirstNonEmpty(expected.VoiceRef, "eve"))
	return s.Model == expectedModel && strings.EqualFold(s.Voice, expectedVoice) && s.Instructions == expected.SystemInstructions &&
		s.TurnDetection != nil && bytes.Equal(bytes.TrimSpace(s.TurnDetection.Type), []byte("null")) &&
		s.TurnDetection.IdleTimeout == nil && len(s.Tools) == 0 && (s.Resumption == nil || !s.Resumption.Enabled)
}

type dashScope38AudioFormat struct {
	Type         string `json:"type"`
	SampleRate   int    `json:"sample_rate"`
	SampleFormat string `json:"sample_format"`
	Channels     int    `json:"channels"`
	Packing      string `json:"packing"`
	Layout       string `json:"channel_layout"`
}

func realtimeBoolInt(v bool) int {
	if v {
		return 1
	}
	return 0
}

func validDashScope38RealtimeReady(raw []byte, expectedModel string, expected RealtimeSessionRequest, selfIntentionEnabled bool) (string, bool) {
	var event struct {
		Session *struct {
			Model      string   `json:"model"`
			Modalities []string `json:"modalities"`
			Voice      string   `json:"voice"`
			Audio      struct {
				Input struct {
					Format dashScope38AudioFormat `json:"format"`
				} `json:"input"`
				Output struct {
					Format dashScope38AudioFormat `json:"format"`
					Voice  string                 `json:"voice"`
				} `json:"output"`
			} `json:"audio"`
			Transcription struct {
				Model string `json:"model"`
			} `json:"input_audio_transcription"`
			Detection json.RawMessage `json:"turn_detection"`
			Search    bool            `json:"enable_search"`
			Tools     []struct {
				Type string `json:"type"`
			} `json:"tools"`
		} `json:"session"`
	}
	if json.Unmarshal(raw, &event) != nil {
		return "event", false
	}
	s := event.Session
	if s == nil {
		return "session", false
	}
	if s.Model != expectedModel {
		return "session.model", false
	}
	if s.Search {
		return "session.enable_search", false
	}
	if s.Transcription.Model != "qwen3-asr-flash-realtime" {
		return "session.input_audio_transcription.model", false
	}
	audioOut := expected.AudioOutputEnabled()
	if len(s.Modalities) != 1+realtimeBoolInt(audioOut) || !slices.Contains(s.Modalities, "text") || slices.Contains(s.Modalities, "audio") != audioOut {
		return "modalities", false
	}
	in, out := s.Audio.Input.Format, s.Audio.Output.Format
	if in.Type != "pcm" || in.SampleRate != 16000 || in.SampleFormat != "s16le" || in.Channels != 1 || in.Packing != "interleaved" || in.Layout != "mono" || out.Type != "pcm" || out.SampleRate != 24000 {
		return "audio format", false
	}
	expectedVoice := strings.TrimSpace(FirstNonEmpty(expected.VoiceRef, "Tina"))
	if (s.Voice != "" && !strings.EqualFold(s.Voice, expectedVoice)) ||
		(s.Audio.Output.Voice != "" && !strings.EqualFold(s.Audio.Output.Voice, expectedVoice)) ||
		(s.Voice == "" && s.Audio.Output.Voice == "") {
		return "voice", false
	}
	if !selfIntentionEnabled && len(expected.Tools) == 0 && len(s.Tools) != 0 {
		return "unexpected tools", false
	}
	for _, tool := range s.Tools {
		if tool.Type != "function" {
			return "tool type", false
		}
	}
	if expected.TurnDetection == runtimev1.AiRealtimeTurnDetectionMode_AI_REALTIME_TURN_DETECTION_MODE_MANUAL {
		if len(s.Detection) != 0 && string(s.Detection) != "null" {
			var detector struct {
				Type string `json:"type"`
			}
			if json.Unmarshal(s.Detection, &detector) == nil {
				switch detector.Type {
				case "server_vad", "semantic_vad", "semantic_vad_ec":
					return "manual turn detection echoed active VAD", false
				case "":
					return "manual turn detection echoed an object without a type", false
				}
			}
			return "manual turn detection", false
		}
	} else {
		var detection struct {
			Type      string `json:"type"`
			Create    *bool  `json:"create_response"`
			Interrupt *bool  `json:"interrupt_response"`
		}
		if expected.TurnDetection != runtimev1.AiRealtimeTurnDetectionMode_AI_REALTIME_TURN_DETECTION_MODE_SERVER_VAD ||
			json.Unmarshal(s.Detection, &detection) != nil ||
			detection.Type != "server_vad" ||
			detection.Create == nil || *detection.Create ||
			detection.Interrupt == nil || *detection.Interrupt {
			return "server turn detection", false
		}
	}
	return "", true
}

func (c *openAIRealtimeWSCodec) CloseFrame(_ string) ([]byte, bool, error) {
	return nil, false, nil
}

func (c *openAIRealtimeWSCodec) Close() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.closed = true
	c.responseKey = ""
	if stop := c.stop; stop != nil && !stop.finished {
		stop.err = realtimeOutputError("Realtime Session closed before native stop")
		stop.finished = true
		close(stop.ready)
	}
}

// ---------------------------------------------------------------------------
// 2. OpenAILiveWSDialect ("openai.live_ws")
// ---------------------------------------------------------------------------

// @nimi-authority: rule.nimi.runtime.ai-provider.r113
// OpenAILiveWSDialect implements RealtimeDialect for canonical D-02 wire
// dialect "openai.live_ws" (/v1/live/sessions continuous session protocol).
type OpenAILiveWSDialect struct{}

// NewOpenAILiveWSDialect constructs an OpenAILiveWSDialect.
func NewOpenAILiveWSDialect() *OpenAILiveWSDialect {
	return &OpenAILiveWSDialect{}
}

func (d *OpenAILiveWSDialect) ID() string         { return DialectOpenAILiveWS }
func (d *OpenAILiveWSDialect) Capability() string { return aicapabilities.RealtimeInteract }

func (d *OpenAILiveWSDialect) Surface(_ *DialectQuirks) WireSurface {
	return WireSurface{
		SupportedFields: map[string]bool{
			"system_instructions": true,
			"voice_ref":           true,
			"input_codec":         true,
			"output_codec":        true,
			"audio_output":        true,
			"owner_context_input": true,
			"interaction_mode":    true,
		},
		SupportedInputCodecs:      []string{"pcm16_24k"},
		SupportedOutputFormats:    []string{"pcm16_24k"},
		SupportedInteractionModes: []string{"continuous"},
		SupportsStreaming:         true,
		SupportsNativeAudioStream: true,
	}
}

func (d *OpenAILiveWSDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *OpenAILiveWSDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectOpenAILiveWS, status, body, hdr)
}

func (d *OpenAILiveWSDialect) BuildConnectPlan(
	_ context.Context,
	target DialectTarget,
	_ *RealtimeSessionRequest,
) (*WSConnectPlan, error) {
	wsPath := "/v1/live/sessions"
	if override := dialectQuirkValue(target.Quirks, QuirkValueWSPathOverride); override != "" {
		wsPath = override
	} else if target.Quirks != nil && strings.TrimSpace(target.Quirks.PathOverride) != "" {
		wsPath = strings.TrimSpace(target.Quirks.PathOverride)
	}
	return buildRealtimeWSConnectPlan(d.ID(), target, []string{"/v1"}, wsPath, false, nil)
}

func (d *OpenAILiveWSDialect) NewSessionCodec(
	target DialectTarget,
	req *RealtimeSessionRequest,
) (RealtimeCodec, error) {
	if err := validateRealtimeTargetIdentity(d.ID(), target); err != nil {
		return nil, err
	}
	reqCopy := RealtimeSessionRequest{}
	if req != nil {
		reqCopy = *req
	}
	strict := reqCopy.InputAudio != nil
	if strict {
		if reqCopy.InteractionMode != runtimev1.AiRealtimeInteractionMode_AI_REALTIME_INTERACTION_MODE_CONTINUOUS ||
			reqCopy.SelfIntention || !reqCopy.AudioOutputEnabled() ||
			reqCopy.TurnDetection != runtimev1.AiRealtimeTurnDetectionMode_AI_REALTIME_TURN_DETECTION_MODE_UNSPECIFIED {
			return nil, continuousRealtimeUnsupported()
		}
		if reqCopy.InputAudio.GetCodec() != runtimev1.AiRealtimeAudioCodec_AI_REALTIME_AUDIO_CODEC_PCM_S16LE ||
			reqCopy.InputAudio.GetSampleRateHz() != 24000 || reqCopy.InputAudio.GetChannelCount() != 1 {
			return nil, &RealtimeInputFormatError{ExpectedSampleRateHz: 24000}
		}
	}
	return &openAILiveWSCodec{
		dialectID: d.ID(),
		modelID:   wireModelID(target),
		req:       reqCopy,
		strict:    strict,
	}, nil
}

type openAILiveResource struct {
	ID        string `json:"id"`
	Model     string `json:"model"`
	Status    string `json:"status"`
	ExpiresAt int64  `json:"expires_at"`
	Store     *bool  `json:"store"`
	Audio     struct {
		Format struct {
			Type string `json:"type"`
			Rate int    `json:"rate"`
		} `json:"format"`
		Output struct {
			Voice string `json:"voice"`
		} `json:"output"`
	} `json:"audio"`
	Delegation struct {
		Type string `json:"type"`
	} `json:"delegation"`
}

type openAILiveWSCodec struct {
	mu              sync.Mutex
	dialectID       string
	modelID         string
	req             RealtimeSessionRequest
	strict          bool
	startEventID    string
	nativeSessionID string
	ready           bool
	closed          bool
	closeSent       bool
	usage           *float64
	seq             atomic.Uint64
}

func liveOpaqueID(id string) bool {
	return id != "" && len(id) <= 512 && strings.TrimSpace(id) == id && !strings.ContainsFunc(id, unicode.IsControl)
}

func (c *openAILiveWSCodec) nextEventID(sessionID, suffix string) string {
	n := c.seq.Add(1)
	prefix := strings.TrimSpace(sessionID)
	if prefix == "" {
		prefix = "live"
	}
	return fmt.Sprintf("%s:%s:%d", prefix, suffix, n)
}

func (c *openAILiveWSCodec) OpenFrames(sessionID string) ([][]byte, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.strict {
		if c.closed || c.startEventID != "" || !liveOpaqueID(sessionID) {
			return nil, continuousRealtimeUnsupported()
		}
		c.startEventID = sessionID
	} else {
		if c.closed {
			return nil, dialectInputError(c.dialectID, "session", "realtime live codec is closed", nil)
		}
		sessionID = c.nextEventID(sessionID, "start")
		c.startEventID = sessionID
	}
	voice := strings.TrimSpace(FirstNonEmpty(c.req.VoiceRef, "marin"))
	raw, err := json.Marshal(map[string]any{
		"type":     "session.start",
		"event_id": sessionID,
		"session": map[string]any{
			"model":        c.modelID,
			"instructions": c.req.SystemInstructions,
			"store":        false,
			"audio": map[string]any{
				"format": map[string]any{"type": "audio/pcm", "rate": 24000},
				"output": map[string]any{"voice": voice},
			},
			"delegation": map[string]any{"type": "client"},
		},
	})
	if err != nil {
		return nil, dialectInputError(c.dialectID, "open", "marshal session.start frame", err)
	}
	return [][]byte{raw}, nil
}

func (c *openAILiveWSCodec) EncodeTextInput(sessionID string, text string) (RealtimeCodecEffect, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed || c.closeSent {
		return RealtimeCodecEffect{}, dialectInputError(c.dialectID, "session", "realtime live codec is closed", nil)
	}
	trimmed := strings.TrimSpace(text)
	if trimmed == "" {
		return RealtimeCodecEffect{}, dialectInputError(c.dialectID, "text", "realtime live text input is required", nil)
	}
	raw, err := json.Marshal(map[string]any{
		"type":          "session.instructions.append",
		"event_id":      c.nextEventID(sessionID, "instr"),
		"content":       trimmed,
		"delegation_id": nil,
	})
	if err != nil {
		return RealtimeCodecEffect{}, dialectInputError(c.dialectID, "text", "marshal session.instructions.append", err)
	}
	return RealtimeCodecEffect{OutboundFrames: [][]byte{raw}}, nil
}

func (c *openAILiveWSCodec) EncodeAudioInput(sessionID string, pcm []byte, _ bool) (RealtimeCodecEffect, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed || c.closeSent {
		return RealtimeCodecEffect{}, dialectInputError(c.dialectID, "session", "realtime live codec is closed", nil)
	}
	if len(pcm) == 0 || len(pcm)%2 != 0 {
		return RealtimeCodecEffect{}, dialectInputError(c.dialectID, "audio", "PCM16 audio frame must be non-empty and even length", nil)
	}
	raw, err := json.Marshal(map[string]any{
		"type":     "session.input_audio.append",
		"event_id": c.nextEventID(sessionID, "audio"),
		"audio":    base64.StdEncoding.EncodeToString(pcm),
	})
	if err != nil {
		return RealtimeCodecEffect{}, dialectInputError(c.dialectID, "audio", "marshal session.input_audio.append", err)
	}
	return RealtimeCodecEffect{OutboundFrames: [][]byte{raw}}, nil
}

func (c *openAILiveWSCodec) EncodeRealtimeInput(eventID string, request *runtimev1.AppendRealtimeInputRequest) (RealtimeCodecEffect, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.ready || c.closed || c.closeSent || request == nil {
		return RealtimeCodecEffect{}, continuousRealtimeUnsupported()
	}
	var payload map[string]any
	switch input := request.GetInput().(type) {
	case *runtimev1.AppendRealtimeInputRequest_AudioFrame:
		if input.AudioFrame == nil || len(input.AudioFrame.GetFrame()) == 0 || len(input.AudioFrame.GetFrame())%2 != 0 {
			return RealtimeCodecEffect{}, continuousRealtimeUnsupported()
		}
		payload = map[string]any{
			"type":     "session.input_audio.append",
			"event_id": eventID,
			"audio":    base64.StdEncoding.EncodeToString(input.AudioFrame.GetFrame()),
		}
	case *runtimev1.AppendRealtimeInputRequest_OwnerContext:
		if input.OwnerContext != nil && len(input.OwnerContext.GetText()) > 500 {
			return RealtimeCodecEffect{}, grpcerr.WithReasonCodeOptions(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_LIMIT_EXCEEDED, grpcerr.ReasonOptions{
				Message:    "Continuous context exceeds 500 UTF-8 bytes",
				ActionHint: "shorten_realtime_owner_context",
			})
		}
		if input.OwnerContext == nil || strings.TrimSpace(input.OwnerContext.GetText()) == "" {
			return RealtimeCodecEffect{}, continuousRealtimeUnsupported()
		}
		kind := ""
		switch input.OwnerContext.GetKind() {
		case runtimev1.AiRealtimeOwnerContextKind_AI_REALTIME_OWNER_CONTEXT_KIND_INSTRUCTION:
			kind = "session.instructions.append"
		case runtimev1.AiRealtimeOwnerContextKind_AI_REALTIME_OWNER_CONTEXT_KIND_CONTEXT:
			kind = "session.thinking.append"
		case runtimev1.AiRealtimeOwnerContextKind_AI_REALTIME_OWNER_CONTEXT_KIND_SANITIZED_RESULT:
			kind = "session.commentary.append"
		default:
			return RealtimeCodecEffect{}, continuousRealtimeUnsupported()
		}
		var delegation any
		if native := input.OwnerContext.GetContextRequestId(); native != "" {
			if !liveOpaqueID(native) {
				return RealtimeCodecEffect{}, continuousRealtimeUnsupported()
			}
			delegation = native
		}
		payload = map[string]any{"type": kind, "event_id": eventID, "content": input.OwnerContext.GetText(), "delegation_id": delegation}
	default:
		return RealtimeCodecEffect{}, continuousRealtimeUnsupported()
	}
	wire, err := json.Marshal(payload)
	if err != nil {
		return RealtimeCodecEffect{}, err
	}
	return RealtimeCodecEffect{OutboundFrames: [][]byte{wire}}, nil
}

func (c *openAILiveWSCodec) EncodeOwnerControl(eventID string, request *runtimev1.SubmitRealtimeOwnerControlRequest) (RealtimeCodecEffect, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.ready || c.closed || c.closeSent || request == nil {
		return RealtimeCodecEffect{}, continuousRealtimeUnsupported()
	}
	kind := ""
	switch request.GetControl() {
	case runtimev1.AiRealtimeOwnerControlKind_AI_REALTIME_OWNER_CONTROL_KIND_MUTE_INPUT:
		kind = "session.input_audio.mute"
	case runtimev1.AiRealtimeOwnerControlKind_AI_REALTIME_OWNER_CONTROL_KIND_UNMUTE_INPUT:
		kind = "session.input_audio.unmute"
	default:
		return RealtimeCodecEffect{}, continuousRealtimeUnsupported()
	}
	wire, err := json.Marshal(map[string]any{"type": kind, "event_id": eventID})
	if err != nil {
		return RealtimeCodecEffect{}, err
	}
	return RealtimeCodecEffect{OutboundFrames: [][]byte{wire}}, nil
}

func (c *openAILiveWSCodec) EncodeInterrupt(_ string, _ string) (RealtimeCodecEffect, error) {
	return RealtimeCodecEffect{}, continuousRealtimeUnsupported()
}

func (c *openAILiveWSCodec) validResource(resource *openAILiveResource, opening bool) bool {
	expectedVoice := strings.TrimSpace(FirstNonEmpty(c.req.VoiceRef, "marin"))
	return resource != nil && liveOpaqueID(resource.ID) && resource.Model == c.modelID &&
		(!opening || (resource.Status == "active" && resource.ExpiresAt > time.Now().Unix())) &&
		(resource.Store == nil || !*resource.Store) && resource.Audio.Format.Type == "audio/pcm" &&
		resource.Audio.Format.Rate == 24000 && strings.EqualFold(resource.Audio.Output.Voice, expectedVoice) && resource.Delegation.Type == "client" &&
		(c.nativeSessionID == "" || c.nativeSessionID == resource.ID)
}

func (c *openAILiveWSCodec) DecodeFrame(frame []byte) ([]RealtimeCodecEvent, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return nil, nil
	}
	invalid := func() ([]RealtimeCodecEvent, error) {
		return nil, dialectWireDecodeError(c.dialectID, "frame", "OpenAI Live event does not match the captured continuous session", nil)
	}
	var event struct {
		Type          string              `json:"type"`
		ClientEventID string              `json:"client_event_id"`
		Session       *openAILiveResource `json:"session"`
		Delta         *string             `json:"delta"`
		StartMS       *int64              `json:"start_ms"`
		EndMS         *int64              `json:"end_ms"`
		OffsetMS      *int64              `json:"offset_ms"`
		Delegation    *struct {
			ID         string `json:"id"`
			Target     string `json:"target"`
			Type       string `json:"type"`
			ResponseID string `json:"response_id"`
		} `json:"delegation"`
		Usage *struct {
			Seconds *float64 `json:"seconds"`
		} `json:"usage"`
		Reason string                 `json:"reason"`
		Error  *realtimeProviderError `json:"error"`
	}
	if len(frame) == 0 || len(frame) > 1<<20 || json.Unmarshal(frame, &event) != nil || strings.TrimSpace(event.Type) == "" {
		return invalid()
	}
	if event.Type == "error" {
		return []RealtimeCodecEvent{openAIRealtimeFailure(c.dialectID, event.Error)}, nil
	}
	if event.Type == "session.started" {
		if c.strict {
			if !c.validResource(event.Session, true) || (event.ClientEventID != "" && event.ClientEventID != c.startEventID) {
				return invalid()
			}
			if c.ready {
				return nil, nil
			}
		}
		if event.Session != nil {
			c.nativeSessionID = strings.TrimSpace(event.Session.ID)
		}
		c.ready = true
		return []RealtimeCodecEvent{{
			Kind:        RealtimeEventSessionOpened,
			ResponseKey: c.nativeSessionID,
			RawType:     event.Type,
		}}, nil
	}
	if c.strict && !c.ready {
		return invalid()
	}
	switch event.Type {
	case "session.updated":
		if c.strict && !c.validResource(event.Session, false) {
			return invalid()
		}
		return nil, nil
	case "session.input_audio.muted", "session.input_audio.unmuted", "session.instructions.appended",
		"session.thinking.appended", "session.commentary.appended", "info":
		return nil, nil
	case "session.output_audio.delta":
		if event.Delta == nil || len(*event.Delta) > base64.StdEncoding.EncodedLen(256<<10) || event.StartMS != nil || event.EndMS != nil {
			return invalid()
		}
		data, err := base64.StdEncoding.DecodeString(*event.Delta)
		if err != nil || len(data)%2 != 0 {
			return invalid()
		}
		if len(data) == 0 {
			return nil, nil
		}
		return []RealtimeCodecEvent{{
			Kind:        RealtimeEventAudioDelta,
			ResponseKey: c.nativeSessionID,
			AudioBytes:  data,
			AudioMIME:   "audio/pcm;rate=24000",
			RawType:     event.Type,
		}}, nil
	case "session.input_transcript.delta", "session.output_transcript.delta":
		if event.Delta == nil || len(*event.Delta) > 32<<10 {
			return invalid()
		}
		if c.strict {
			if event.StartMS == nil || event.EndMS == nil || *event.StartMS < 0 || *event.EndMS < *event.StartMS || *event.EndMS > 86_400_000 {
				return invalid()
			}
		}
		direction := runtimev1.AiRealtimeTranscriptDirection_AI_REALTIME_TRANSCRIPT_DIRECTION_INPUT
		if event.Type == "session.output_transcript.delta" {
			direction = runtimev1.AiRealtimeTranscriptDirection_AI_REALTIME_TRANSCRIPT_DIRECTION_OUTPUT
		}
		return []RealtimeCodecEvent{{
			Kind:                RealtimeEventTranscriptDelta,
			ResponseKey:         c.nativeSessionID,
			TextDelta:           *event.Delta,
			TranscriptDirection: direction,
			StartMS:             event.StartMS,
			EndMS:               event.EndMS,
			RawType:             event.Type,
		}}, nil
	case "session.delegation.created":
		if event.Delegation == nil || !liveOpaqueID(event.Delegation.ID) || event.Delegation.Type != "delegation" || event.Delegation.Target != "client" || event.Delegation.ResponseID != "" || event.OffsetMS == nil || *event.OffsetMS < 0 || *event.OffsetMS > 86_400_000 {
			return invalid()
		}
		return []RealtimeCodecEvent{{
			Kind:              RealtimeEventContextRequest,
			ResponseKey:       c.nativeSessionID,
			ProviderContextID: event.Delegation.ID,
			OffsetMS:          *event.OffsetMS,
			RawType:           event.Type,
		}}, nil
	case "session.usage.updated", "session.closed":
		if !c.strict && event.Type == "session.closed" && event.Usage == nil {
			return []RealtimeCodecEvent{{
				Kind:               RealtimeEventSessionClosed,
				ResponseKey:        c.nativeSessionID,
				SessionCloseReason: event.Reason,
				RawType:            event.Type,
			}}, nil
		}
		if event.Usage == nil || event.Usage.Seconds == nil || math.IsNaN(*event.Usage.Seconds) || math.IsInf(*event.Usage.Seconds, 0) || *event.Usage.Seconds < 0 || *event.Usage.Seconds > 86400 || (c.usage != nil && *event.Usage.Seconds < *c.usage) {
			return invalid()
		}
		seconds := *event.Usage.Seconds
		c.usage = &seconds
		if event.Type == "session.usage.updated" {
			return []RealtimeCodecEvent{{
				Kind:                RealtimeEventSessionUsage,
				ResponseKey:         c.nativeSessionID,
				SessionAudioSeconds: &seconds,
				RawType:             event.Type,
			}}, nil
		}
		if c.strict && !c.validResource(event.Session, false) {
			return invalid()
		}
		switch event.Reason {
		case "close_requested", "expired", "content", "remote_hangup", "connection_lost":
		default:
			return invalid()
		}
		return []RealtimeCodecEvent{{
			Kind:                    RealtimeEventSessionClosed,
			ResponseKey:             c.nativeSessionID,
			SessionAudioSeconds:     &seconds,
			SessionCloseReason:      event.Reason,
			SessionClosureConfirmed: true,
			RawType:                 event.Type,
		}}, nil
	default:
		if c.strict {
			return invalid()
		}
		return nil, nil
	}
}

func (c *openAILiveWSCodec) CloseFrame(sessionID string) ([]byte, bool, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.strict {
		if !c.ready || c.closed || c.closeSent {
			return nil, false, continuousRealtimeUnsupported()
		}
		c.closeSent = true
		raw, err := json.Marshal(map[string]any{"type": "session.close", "event_id": sessionID})
		if err != nil {
			return nil, false, err
		}
		return raw, true, nil
	}
	if c.closed || c.closeSent {
		return nil, false, nil
	}
	c.closeSent = true
	raw, err := json.Marshal(map[string]any{
		"type":     "session.close",
		"event_id": c.nextEventID(sessionID, "close"),
	})
	if err != nil {
		return nil, false, err
	}
	return raw, true, nil
}

func (c *openAILiveWSCodec) Close() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.closed = true
	c.req = RealtimeSessionRequest{}
	c.nativeSessionID = ""
	c.startEventID = ""
	c.usage = nil
}
