package nimillm

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
)

// Canonical Cloud Wire Dialect IDs (D-02).
// Note: Core OpenAI/Gemini/TypeSafe IDs also live in dialect_cloud_helpers.go
// and dialect_types.go.
const (
	// Text dialects (remaining 4).
	DialectAnthropicMessages     = "anthropic.messages"
	DialectGeminiGenerateContent = "gemini.generate_content"
	DialectGeminiInteractions    = "gemini.interactions"
	DialectBedrockConverse       = "bedrock.converse"

	// Embed dialects (5).
	DialectOpenAIEmbeddings          = "openai.embeddings"
	DialectGeminiEmbed               = "gemini.embed"
	DialectCohereEmbedV2             = "cohere.embed_v2"
	DialectVolcengineMultimodalEmbed = "volcengine.multimodal_embed"
	DialectQianfanEmbedV2            = "qianfan.embed_v2"

	// Rerank dialects (2).
	DialectCohereRerank    = "cohere.rerank"
	DialectDashScopeRerank = "dashscope.rerank"

	// Remaining Image dialects (10; flux.async, luma.agents, kling.async shared with Video).
	DialectOpenAIChatImages   = "openai.chat_images"
	DialectOpenRouterImages   = "openrouter.images"
	DialectXAIImages          = "xai.images"
	DialectDashScopeImages    = "dashscope.images"
	DialectFluxAsync          = "flux.async"
	DialectFluxReferenceVideo = "flux.reference_video"
	DialectIdeogramImages     = "ideogram.images"
	DialectStabilityImages    = "stability.images"
	DialectLumaAgents         = "luma.agents"
	DialectKlingAsync         = "kling.async"
	DialectKlingOmniImage     = "kling.omni_image"
	DialectMiniMaxImages      = "minimax.images"

	// Video dialects (11 dedicated + 3 shared; DialectGeminiOmniVideo is in dialect_types.go).
	DialectOpenAIVideoCompat  = "openai.video_compat"
	DialectDashScopeVideo     = "dashscope.video"
	DialectVolcengineArkVideo = "volcengine.ark_video"
	DialectMiniMaxVideo       = "minimax.video"
	DialectRunwayVideo        = "runway.video"
	DialectPikaVideo          = "pika.video"
	DialectXAIVideo           = "xai.video"
	DialectTogetherVideo      = "together.video"
	DialectOpenRouterVideo    = "openrouter.video"
	DialectGLMAsyncVideo      = "glm.async_video"

	// World dialects (2).
	DialectWorldLabsWorlds = "worldlabs.worlds"
	DialectSpAItialWorlds  = "spaitial.worlds"

	// TTS dialects (14).
	DialectOpenAIAudioSpeech = "openai.audio_speech"
	DialectOpenAIChatAudio   = "openai.chat_audio"
	DialectElevenLabsTTS     = "elevenlabs.tts"
	DialectFishAudioTTS      = "fish_audio.tts"
	DialectAzureSpeechTTS    = "azure_speech.tts"
	DialectAWSPollyTTS       = "aws_polly.tts"
	DialectGoogleCloudTTS    = "google_cloud.tts"
	DialectGeminiTTS         = "gemini.tts"
	DialectDashScopeTTS      = "dashscope.tts"
	DialectDashScopeTTSWS    = "dashscope.tts_ws"
	DialectMiniMaxTTS        = "minimax.tts"
	DialectOpenSpeechTTS     = "openspeech.tts"
	DialectMistralTTS        = "mistral.tts"
	DialectXAITTS            = "xai.tts"

	// STT dialects (7).
	DialectOpenAIAudioTranscriptions = "openai.audio_transcriptions"
	DialectOpenAIChatTranscribe      = "openai.chat_transcribe"
	DialectGeminiTranscribe          = "gemini.transcribe"
	DialectDashScopeASR              = "dashscope.asr"
	DialectDashScopeASRWS            = "dashscope.asr_ws"
	DialectOpenSpeechASR             = "openspeech.asr"
	DialectXAITranscribe             = "xai.transcribe"

	// Voice CRUD dialects (7).
	DialectDashScopeVoice  = "dashscope.voice"
	DialectElevenLabsVoice = "elevenlabs.voice"
	DialectFishAudioVoice  = "fish_audio.voice"
	DialectMistralVoice    = "mistral.voice"
	DialectGeminiVoice     = "gemini.voice"
	DialectStepFunVoice    = "stepfun.voice"
	DialectMiMoVoice       = "mimo.voice"

	// Music & Sound Effects dialects (10).
	DialectOpenAIMusicCompat      = "openai.music_compat"
	DialectGeminiLyria            = "gemini.lyria"
	DialectElevenLabsMusic        = "elevenlabs.music"
	DialectMiniMaxMusic           = "minimax.music"
	DialectStabilityAudio         = "stability.audio"
	DialectStabilityAudioAsync    = "stability.audio_async"
	DialectLoudlyMusic            = "loudly.music"
	DialectMubertMusic            = "mubert.music"
	DialectSoundverseMusic        = "soundverse.music"
	DialectElevenLabsSoundEffects = "elevenlabs.sound_effects"

	// Realtime dialects (4).
	DialectOpenAIRealtimeWS      = "openai.realtime_ws"
	DialectDashScopeRealtime38WS = "dashscope.realtime_38_ws"
	DialectOpenAILiveWS          = "openai.live_ws"
	DialectGeminiBidiWS          = "gemini.bidi_ws"

	// Shared DialectQuirks.Flags / Values keys.
	QuirkFlagCohereRerankV1       = "cohere_rerank_v1"
	QuirkFlagOpenRouterAudioJSON  = "openrouter_audio_json"
	QuirkFlagBedrockClaudeBearer  = "bedrock_claude_bearer"
	QuirkValueAnthropicVersion    = "anthropic_version"
	QuirkValueSpeechPathOverride  = "speech_path"
	QuirkValueTranscribePath      = "transcribe_path"
	QuirkValueRerankPathOverride  = "rerank_path"
	QuirkValueAudioDefaultFormat  = "default_audio_format"
	QuirkValueWSPathOverride      = "ws_path"
	QuirkValueDefaultSampleRateHz = "default_sample_rate_hz"

	maxDialectAudioRespBytes = 64 << 20
	maxDialectVideoRespBytes = 256 << 20
	maxDialectJSONRespBytes  = 16 << 20
)

// resolveDialectEndpointURL joins target.Endpoint (after quirk suffix stripping)
// with defaultPath unless quirks.PathOverride is set, and appends api-version if configured.
func resolveDialectEndpointURL(dialectID string, target DialectTarget, defaultPath string) (string, error) {
	base := stripDialectBaseSuffixes(target.Endpoint, target.Quirks)
	if base == "" {
		return "", dialectConfigError(dialectID, "endpoint", "endpoint is required", ErrInvalidDialectTarget)
	}
	return resolveDialectEndpointURLFromBase(dialectID, base, target.Quirks, defaultPath)
}

// resolveDashScopeEndpointURL normalizes DashScope OpenAI-compatible base URLs
// (stripping /compatible-mode/v1, /api/v1, /v1 via alibabaNativeBaseURL) before
// joining a DashScope native API path.
func resolveDashScopeEndpointURL(dialectID string, target DialectTarget, defaultPath string) (string, error) {
	base := alibabaNativeBaseURL(stripDialectBaseSuffixes(target.Endpoint, target.Quirks))
	if base == "" {
		return "", dialectConfigError(dialectID, "endpoint", "DashScope endpoint is invalid", ErrInvalidDialectTarget)
	}
	return resolveDialectEndpointURLFromBase(dialectID, base, target.Quirks, defaultPath)
}

func resolveDialectEndpointURLFromBase(dialectID string, base string, quirks *DialectQuirks, defaultPath string) (string, error) {
	path := strings.TrimSpace(defaultPath)
	if quirks != nil && strings.TrimSpace(quirks.PathOverride) != "" {
		path = strings.TrimSpace(quirks.PathOverride)
	}
	targetURL := JoinURL(base, path)
	if targetURL == "" {
		return "", dialectConfigError(dialectID, "endpoint", "could not build dialect endpoint URL", ErrInvalidDialectTarget)
	}
	if quirks != nil && strings.TrimSpace(quirks.APIVersionQuery) != "" {
		var err error
		targetURL, err = appendQueryParam(targetURL, "api-version", strings.TrimSpace(quirks.APIVersionQuery))
		if err != nil {
			return "", dialectConfigError(dialectID, "endpoint", "invalid api-version query parameter", err)
		}
	}
	return targetURL, nil
}

// resolveDialectOriginURL resolves an already-validated relative path (e.g. from
// AsyncTaskReceipt.ResolveQueryPath) strictly against target.Endpoint's canonical origin.
func resolveDialectOriginURL(dialectID string, target DialectTarget, relPath string) (string, error) {
	origin, err := CanonicalEndpointOrigin(target.Endpoint, target.AllowLoopback)
	if err != nil {
		return "", dialectConfigError(dialectID, "endpoint", "invalid target endpoint origin", err)
	}
	trimmed := strings.TrimSpace(relPath)
	if !strings.HasPrefix(trimmed, "/") || strings.HasPrefix(trimmed, "//") {
		return "", dialectInputError(dialectID, "query_path", "query path must be a single-slash relative path", nil)
	}
	return origin + trimmed, nil
}

// doDialectJSONRequest marshals body (if non-nil), performs a secured HTTP
// request via doDialectHTTPRequest, reads the bounded response body, and
// decodes JSON into out (if non-nil).
func doDialectJSONRequest(
	ctx context.Context,
	dialect BaseDialect,
	target DialectTarget,
	method string,
	targetURL string,
	defaultAPIKeyHeader string,
	body any,
	out any,
) (http.Header, []byte, error) {
	var reader io.Reader
	contentType := ""
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return nil, nil, dialectInputError(dialect.ID(), "request", "marshal dialect JSON request", err)
		}
		reader = bytes.NewReader(raw)
		contentType = "application/json"
	}
	resp, err := doDialectHTTPRequest(ctx, dialect, target, method, targetURL, contentType, "application/json", defaultAPIKeyHeader, reader)
	if err != nil {
		return nil, nil, err
	}
	defer func() { _ = resp.Body.Close() }()

	rawResp, err := readLimitedResponseBody(resp.Body, maxDialectJSONRespBytes)
	if err != nil {
		return resp.Header, nil, dialectWireDecodeError(dialect.ID(), "response", "failed reading JSON response body", err)
	}
	if out != nil {
		if err := json.Unmarshal(rawResp, out); err != nil {
			return resp.Header, rawResp, dialectWireDecodeError(dialect.ID(), "response", "response is not valid JSON", err)
		}
	}
	return resp.Header, rawResp, nil
}

// downloadDialectBinaryURL downloads a provider-returned binary output URL over
// securedHTTPTransport. When attachAuth is false (the default for cross-origin
// signed/CDN URLs), ZERO provider auth headers or custom headers are attached.
// When attachAuth is true, the URL origin MUST match target.Endpoint's canonical
// origin before credentials are attached.
func downloadDialectBinaryURL(
	ctx context.Context,
	dialect BaseDialect,
	target DialectTarget,
	rawURL string,
	accept string,
	maxBytes int64,
	attachAuth bool,
	defaultAPIKeyHeader string,
) ([]byte, string, error) {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" {
		return nil, "", dialectWireDecodeError(dialect.ID(), "url", "output artifact url is empty", nil)
	}
	if maxBytes <= 0 {
		maxBytes = maxDialectAudioRespBytes
	}
	reqCtx := dialectRequestContext(ctx, target)
	securedURL := upgradeHTTPToHTTPS(trimmed)
	if target.AllowLoopback || allowLoopbackProviderEndpointFromContext(reqCtx) {
		if parsed, err := url.Parse(trimmed); err == nil && strings.EqualFold(parsed.Scheme, "http") && isLoopbackHostName(parsed.Hostname()) {
			securedURL = trimmed
		}
	}
	if attachAuth {
		targetOrigin, err := CanonicalEndpointOrigin(target.Endpoint, target.AllowLoopback)
		if err != nil {
			return nil, "", dialectConfigError(dialect.ID(), "endpoint", "invalid target endpoint origin", err)
		}
		if err := validateSameOriginURL(targetOrigin, target.AllowLoopback, securedURL); err != nil {
			return nil, "", dialectWireDecodeError(dialect.ID(), "url", "credentialed artifact URL does not match authorized provider origin", err)
		}
	}

	client, req, err := newSecuredHTTPRequest(reqCtx, http.MethodGet, securedURL, nil)
	if err != nil {
		return nil, "", dialectTransportError(reqCtx, dialect.ID(), err)
	}
	if accept != "" {
		req.Header.Set("Accept", accept)
	}
	if attachAuth {
		client.CheckRedirect = func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		}
		applyDialectHeadersAndAuth(req, target, defaultAPIKeyHeader)
	}

	resp, err := client.Do(req)
	if err != nil {
		return nil, "", dialectTransportError(reqCtx, dialect.ID(), err)
	}
	defer func() { _ = resp.Body.Close() }()
	if attachAuth && resp.StatusCode >= 300 && resp.StatusCode < 400 {
		return nil, "", wrapSecuredEndpointForbidden(fmt.Errorf("credentialed artifact download refused HTTP %d redirect", resp.StatusCode))
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		errBody, _ := readLimitedResponseBody(resp.Body, maxDialectErrorBodyBytes)
		return nil, "", dialect.NormalizeError(resp.StatusCode, errBody, resp.Header)
	}
	raw, err := readLimitedResponseBody(resp.Body, maxBytes)
	if err != nil {
		return nil, "", dialectWireDecodeError(dialect.ID(), "url", "failed reading downloaded artifact body", err)
	}
	if len(raw) == 0 {
		return nil, "", dialectWireDecodeError(dialect.ID(), "url", "downloaded artifact body is empty", nil)
	}
	return raw, strings.TrimSpace(resp.Header.Get("Content-Type")), nil
}

// buildDialectAsyncReceipt constructs a validated AsyncTaskReceipt bound to
// target.Endpoint's canonical origin without storing model_id or secrets.
func buildDialectAsyncReceipt(
	dialect BaseDialect,
	target DialectTarget,
	taskID string,
	queryPathTemplate string,
	expectedMIME string,
	maxArtifactBytes int64,
	extra map[string]string,
) (*AsyncTaskReceipt, error) {
	origin, err := CanonicalEndpointOrigin(target.Endpoint, target.AllowLoopback)
	if err != nil {
		return nil, dialectConfigError(dialect.ID(), "endpoint", "invalid target endpoint origin for async receipt", err)
	}
	connectorID := strings.TrimSpace(target.ConnectorID)
	owner := connectorID
	if owner == "" {
		owner = strings.TrimSpace(target.Provider)
	}
	if owner == "" {
		owner = "cloud"
	}
	var receiptExtra map[string]string
	if len(extra) > 0 || connectorID != "" {
		receiptExtra = make(map[string]string, len(extra)+1)
		for k, v := range extra {
			receiptExtra[k] = v
		}
		if connectorID != "" {
			receiptExtra[ReceiptExtraConnectorID] = connectorID
		}
	}
	receipt := &AsyncTaskReceipt{
		Version:           AsyncTaskReceiptVersion,
		DialectID:         dialect.ID(),
		Capability:        dialect.Capability(),
		TaskID:            strings.TrimSpace(taskID),
		QueryPathTemplate: strings.TrimSpace(queryPathTemplate),
		EndpointOrigin:    origin,
		BindingOwner:      owner,
		ExpectedMIME:      strings.TrimSpace(expectedMIME),
		MaxArtifactBytes:  maxArtifactBytes,
		Extra:             receiptExtra,
	}
	if err := ValidateReceiptForDialect(dialect, target, receipt); err != nil {
		return nil, err
	}
	return receipt, nil
}

// encodeDialectMediaDataURI encodes a captured L1 artifact into a data URI or
// passes through an authorized https_url verbatim (D-05).
func encodeDialectMediaDataURI(ctx context.Context, dialectID string, media mediacustody.ResolvedMedia, item mediacustody.CapturedInput, fallbackMIME string) (string, error) {
	if item.SourceKind == mediacustody.SourceKindHTTPSURL {
		return item.RemoteURL, nil
	}
	raw, err := media.Bytes(ctx, item)
	if err != nil {
		if diagErr, ok := aidiagnostic.FromError(err); ok {
			return "", diagErr
		}
		return "", dialectInputError(dialectID, string(item.Role), "read managed media input", err)
	}
	mimeType := FirstNonEmpty(strings.TrimSpace(item.MIMEType), fallbackMIME, "application/octet-stream")
	return "data:" + mimeType + ";base64," + base64.StdEncoding.EncodeToString(raw), nil
}

// readDialectMediaBytes reads raw bytes from an L1 artifact (rejecting https_url).
func readDialectMediaBytes(ctx context.Context, dialectID string, media mediacustody.ResolvedMedia, item mediacustody.CapturedInput) ([]byte, string, error) {
	if item.SourceKind == mediacustody.SourceKindHTTPSURL {
		return nil, "", dialectSurfaceError(dialectID, string(item.Role), runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, fmt.Sprintf("dialect %s requires managed artifact bytes, not https_url", dialectID))
	}
	raw, err := media.Bytes(ctx, item)
	if err != nil {
		if diagErr, ok := aidiagnostic.FromError(err); ok {
			return nil, "", diagErr
		}
		return nil, "", dialectInputError(dialectID, string(item.Role), "read managed media input", err)
	}
	return raw, strings.TrimSpace(item.MIMEType), nil
}

// verifyDialectVideoBytes verifies minimal real video container structure
// (MP4/MOV ISO BMFF ftyp box, WebM/Matroska EBML header, or animated GIF/WebP)
// so disguised HTML/JSON error pages can never be published as video artifacts.
func verifyDialectVideoBytes(dialectID string, data []byte) (string, error) {
	if len(data) < 12 {
		return "", dialectWireDecodeError(dialectID, "video", "video payload is too small to be a valid container", nil)
	}
	// ISO BMFF (MP4 / QuickTime MOV): box size (BE uint32 >= 16) + "ftyp".
	if string(data[4:8]) == "ftyp" {
		boxSize := int(data[0])<<24 | int(data[1])<<16 | int(data[2])<<8 | int(data[3])
		if boxSize >= 16 && boxSize <= len(data) {
			brand := strings.TrimSpace(string(data[8:12]))
			if brand == "qt" {
				return "video/quicktime", nil
			}
			return "video/mp4", nil
		}
	}
	// WebM / Matroska EBML header: 0x1A 0x45 0xDF 0xA3.
	if data[0] == 0x1A && data[1] == 0x45 && data[2] == 0xDF && data[3] == 0xA3 {
		return "video/webm", nil
	}
	return "", dialectWireDecodeError(dialectID, "video", "upstream video output failed container structure validation", nil)
}

func inspectDialectVideoBytes(dialectID string, data []byte) (mimeType string, width int32, height int32, err error) {
	mimeType, err = verifyDialectVideoBytes(dialectID, data)
	if err != nil {
		return "", 0, 0, err
	}
	if mimeType == "video/mp4" || mimeType == "video/quicktime" {
		width, height = inspectMP4VideoDimensions(data)
		if width == 0 || height == 0 {
			return "", 0, 0, dialectWireDecodeError(dialectID, "video", "upstream MP4 output contains no valid video track", nil)
		}
	}
	return mimeType, width, height, nil
}

func forEachMP4Box(data []byte, visit func(kind string, body []byte) bool) {
	for offset := uint64(0); offset+8 <= uint64(len(data)); {
		boxSize := uint64(binary.BigEndian.Uint32(data[offset : offset+4]))
		kind := string(data[offset+4 : offset+8])
		header := uint64(8)
		switch boxSize {
		case 0:
			boxSize = uint64(len(data)) - offset
		case 1:
			if offset+16 > uint64(len(data)) {
				return
			}
			boxSize = binary.BigEndian.Uint64(data[offset+8 : offset+16])
			header = 16
		}
		if boxSize < header || boxSize > uint64(len(data))-offset {
			return
		}
		body := data[offset+header : offset+boxSize]
		if !visit(kind, body) {
			return
		}
		offset += boxSize
	}
}

func inspectMP4VideoDimensions(data []byte) (width, height int32) {
	forEachMP4Box(data, func(kind string, body []byte) bool {
		if kind != "moov" {
			return true
		}
		forEachMP4Box(body, func(child string, trakBody []byte) bool {
			if child != "trak" {
				return true
			}
			var tkhdW, tkhdH int32
			handler := ""
			forEachMP4Box(trakBody, func(trakChild string, childBody []byte) bool {
				switch trakChild {
				case "tkhd":
					tkhdW, tkhdH = parseMP4TrackHeaderDimensions(childBody)
				case "mdia":
					forEachMP4Box(childBody, func(mdiaChild string, mdiaBody []byte) bool {
						if mdiaChild == "hdlr" && len(mdiaBody) >= 12 {
							handler = string(mdiaBody[8:12])
							return false
						}
						return true
					})
				}
				return true
			})
			if handler == "vide" && tkhdW > 0 && tkhdH > 0 {
				width, height = tkhdW, tkhdH
				return false
			}
			return true
		})
		return width == 0 || height == 0
	})
	return width, height
}

func parseMP4TrackHeaderDimensions(body []byte) (int32, int32) {
	if len(body) < 84 {
		return 0, 0
	}
	var matrixOff, dimOff int
	switch body[0] {
	case 0:
		matrixOff, dimOff = 40, 76
	case 1:
		if len(body) < 96 {
			return 0, 0
		}
		matrixOff, dimOff = 52, 88
	default:
		return 0, 0
	}
	w := binary.BigEndian.Uint32(body[dimOff:dimOff+4]) >> 16
	h := binary.BigEndian.Uint32(body[dimOff+4:dimOff+8]) >> 16
	if w == 0 || h == 0 {
		return 0, 0
	}
	a := binary.BigEndian.Uint32(body[matrixOff : matrixOff+4])
	b := binary.BigEndian.Uint32(body[matrixOff+4 : matrixOff+8])
	c := binary.BigEndian.Uint32(body[matrixOff+12 : matrixOff+16])
	d := binary.BigEndian.Uint32(body[matrixOff+16 : matrixOff+20])
	if a == 0 && d == 0 && b != 0 && c != 0 {
		w, h = h, w
	}
	return int32(w), int32(h)
}

// audioFilenameForMIME builds a deterministic multipart upload filename for audio inputs.
func audioFilenameForMIME(prefix, mimeType string) string {
	ext := ".wav"
	switch strings.ToLower(strings.TrimSpace(mimeType)) {
	case "audio/mpeg", "audio/mp3":
		ext = ".mp3"
	case "audio/ogg", "audio/opus":
		ext = ".ogg"
	case "audio/flac", "audio/x-flac":
		ext = ".flac"
	case "audio/aac":
		ext = ".aac"
	case "audio/mp4", "audio/m4a", "audio/x-m4a":
		ext = ".m4a"
	case "audio/webm":
		ext = ".webm"
	case "audio/wav", "audio/x-wav", "audio/wave":
		ext = ".wav"
	}
	return prefix + ext
}

// buildMediaResultFromArtifact wraps a single verified artifact and body bytes into a MediaResult.
func buildMediaResultFromArtifact(art *runtimev1.ScenarioArtifact, rawBytes []byte, usage *runtimev1.UsageStats, providerJobID string) *MediaResult {
	return &MediaResult{
		Artifacts: []*runtimev1.ScenarioArtifact{art},
		ArtifactBodies: map[string]*MediaArtifactBody{
			art.GetArtifactId(): {Bytes: append([]byte(nil), rawBytes...)},
		},
		Usage:         usage,
		ProviderJobID: providerJobID,
	}
}

// dialectTraceID extracts a safe request/trace header from an upstream HTTP response.
func dialectTraceID(hdr http.Header) string {
	if hdr == nil {
		return ""
	}
	for _, k := range []string{"x-request-id", "request-id", "x-amzn-requestid", "x-goog-request-id", "x-trace-id"} {
		if v := strings.TrimSpace(hdr.Get(k)); v != "" {
			return v
		}
	}
	return ""
}

// defaultAsyncPollInterval returns the standard poll delay hint for pending/running observations.
const defaultAsyncPollInterval = 2 * time.Second
