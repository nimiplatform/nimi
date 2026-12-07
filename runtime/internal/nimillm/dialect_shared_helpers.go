package nimillm

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"math"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"net/url"
	"strconv"
	"strings"

	"github.com/hajimehoshi/go-mp3"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/types/known/durationpb"
)

const (
	TypeSafeSystemOnePath                  = "/v1/systemone"
	maxTypeSafeErrorBodyDrainLen           = 64 << 10
	maxInlineOpenAIMediaBytes              = 20 * 1024 * 1024
	maxOpenAIImageEditInputBytes           = 50 * 1024 * 1024
	maxOpenAITranscriptionUploadBytes      = 25 * 1024 * 1024
	maxGeminiTTSAudioBase64Bytes           = 44 * 1024 * 1024
	bytedanceOpenSpeechMaxInlineAudioBytes = 32 << 20
	worldLabsImageMaxBytes                 = 20_000_000
	mimoVoiceRefPrefix                     = "mimo:"
	AdapterIdeogramNative                  = "ideogram_native_adapter"
	AdapterLumaUniImage                    = "luma_uni_image_adapter"
	AdapterStabilityNative                 = "stability_native_adapter"
)

func resolveGeminiNativeBaseURL(baseURL string) string {
	normalized := strings.TrimSuffix(strings.TrimSpace(baseURL), "/")
	lower := strings.ToLower(normalized)
	if strings.HasSuffix(lower, "/openai") {
		return strings.TrimSuffix(normalized, "/openai")
	}
	return normalized
}

// MediaExecutionResult is the internal carrier for finite/async media executions.
type MediaExecutionResult struct {
	Artifacts      []*runtimev1.ScenarioArtifact
	ArtifactBodies map[string]*MediaArtifactBody
	Usage          *runtimev1.UsageStats
	ProviderJobID  string
}

// MediaArtifactBody holds either bounded bytes or a single-consumer stream.
type MediaArtifactBody struct {
	Bytes  []byte
	Stream io.ReadCloser
}

func cloneMediaHeaders(input map[string]string) map[string]string {
	if len(input) == 0 {
		return nil
	}
	out := make(map[string]string, len(input))
	for key, value := range input {
		out[key] = value
	}
	return out
}

func buildAzureSSML(language, voiceName, text, emotion string) string {
	body := xmlEscapeString(text)
	if emotion != "" {
		body = "<mstts:express-as style='" + xmlEscapeString(emotion) + "'>" + body + "</mstts:express-as>"
	}
	return "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xmlns:mstts='http://www.w3.org/2001/mstts' xml:lang='" + xmlEscapeString(language) + "'>" +
		"<voice name='" + xmlEscapeString(voiceName) + "'>" + body + "</voice></speak>"
}

func xmlEscapeString(value string) string {
	var builder strings.Builder
	_ = xml.EscapeText(&builder, []byte(value))
	return builder.String()
}

func validNativeVideoArtifactURL(raw string) bool {
	u, err := url.Parse(raw)
	return err == nil && raw == strings.TrimSpace(raw) && u.Host != "" && u.User == nil && (u.Scheme == "https" || u.Scheme == "http")
}

func encodeMimoProviderVoiceRef(workflow string, payload string) string {
	normalizedWorkflow := strings.ToLower(strings.TrimSpace(workflow))
	normalizedPayload := strings.TrimSpace(payload)
	if normalizedWorkflow == "" || normalizedPayload == "" {
		return ""
	}
	switch normalizedWorkflow {
	case "text_description":
		return mimoVoiceRefPrefix + normalizedWorkflow + ":" + base64.RawURLEncoding.EncodeToString([]byte(normalizedPayload))
	default:
		return mimoVoiceRefPrefix + normalizedWorkflow + ":" + normalizedPayload
	}
}

func decodeMimoProviderVoiceRef(raw string) (workflow string, payload string, ok bool) {
	value := strings.TrimSpace(raw)
	if !strings.HasPrefix(strings.ToLower(value), mimoVoiceRefPrefix) {
		return "", "", false
	}
	rest := value[len(mimoVoiceRefPrefix):]
	workflowPart, payloadPart, found := strings.Cut(rest, ":")
	if !found {
		return "", "", false
	}
	workflow = strings.ToLower(strings.TrimSpace(workflowPart))
	payload = strings.TrimSpace(payloadPart)
	if workflow == "" || payload == "" {
		return "", "", false
	}
	if workflow == "text_description" {
		decoded, err := base64.RawURLEncoding.DecodeString(payload)
		if err != nil || len(decoded) == 0 {
			return "", "", false
		}
		payload = strings.TrimSpace(string(decoded))
		if payload == "" {
			return "", "", false
		}
	}
	return workflow, payload, true
}

func extractMimoChatAudioData(payload map[string]any) string {
	choices, ok := payload["choices"].([]any)
	if !ok || len(choices) == 0 {
		return ""
	}
	firstChoice, ok := choices[0].(map[string]any)
	if !ok {
		return ""
	}
	message, ok := firstChoice["message"].(map[string]any)
	if !ok {
		return ""
	}
	audio := MapField(message, "audio")
	if audioMap, ok := audio.(map[string]any); ok {
		if data := strings.TrimSpace(ValueAsString(audioMap["data"])); data != "" {
			return data
		}
	}
	return strings.TrimSpace(ValueAsString(audio))
}

func extractFishAudioModelID(payload map[string]any) string {
	return strings.TrimSpace(FirstNonEmpty(
		ValueAsString(payload["_id"]),
		ValueAsString(payload["id"]),
		ValueAsString(MapField(payload["data"], "_id")),
		ValueAsString(MapField(payload["data"], "id")),
		ValueAsString(MapField(payload["result"], "_id")),
		ValueAsString(MapField(payload["result"], "id")),
	))
}

func geminiStoredVoiceIDValid(id string) bool {
	if !strings.HasPrefix(id, "voice_") || len(id) <= len("voice_") || len(id) > 256 {
		return false
	}
	for _, c := range id {
		if !((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == '-') {
			return false
		}
	}
	return true
}

func geminiInteractionUsage(raw any) (*runtimev1.UsageStats, error) {
	if raw == nil {
		return nil, nil
	}
	usage, ok := raw.(map[string]any)
	if !ok {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	counts := []int64{0, 0}
	present := 0
	for i, key := range []string{"total_input_tokens", "total_output_tokens"} {
		value, exists := usage[key]
		if !exists {
			continue
		}
		count, valid := value.(float64)
		if !valid || math.IsNaN(count) || math.IsInf(count, 0) || count < 0 || count >= float64(math.MaxInt64) || math.Trunc(count) != count {
			return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
		}
		counts[i] = int64(count)
		present++
	}
	if present == len(counts) {
		return &runtimev1.UsageStats{InputTokens: counts[0], OutputTokens: counts[1]}, nil
	}
	return nil, nil
}

func geminiTranscriptOffset(value any) (float64, error) {
	offset, ok := value.(string)
	if !ok {
		return 0, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	duration := &durationpb.Duration{}
	if err := protojson.Unmarshal([]byte(strconv.Quote(offset)), duration); err != nil {
		return 0, err
	}
	return float64(duration.GetSeconds()) + float64(duration.GetNanos())/1e9, nil
}

func inspectCompleteMP3(ctx context.Context, audio []byte) (rate int, duration float64, valid bool) {
	defer func() {
		if recover() != nil {
			valid = false
		}
	}()
	if len(audio) < 4 || len(audio) > maxJSONOrBinaryResponseBytes {
		return 0, 0, false
	}
	if string(audio[:3]) == "ID3" {
		if len(audio) < 10 {
			return 0, 0, false
		}
		size := 0
		for _, value := range audio[6:10] {
			if value&0x80 != 0 {
				return 0, 0, false
			}
			size = size<<7 | int(value)
		}
		if size > len(audio)-10 {
			return 0, 0, false
		}
	} else if audio[0] != 0xFF || audio[1]&0xE0 != 0xE0 {
		return 0, 0, false
	}
	decoder, err := mp3.NewDecoder(&completeMP3Reader{Reader: bytes.NewReader(audio), ctx: ctx})
	if err != nil || decoder.Length() <= 0 || decoder.SampleRate() <= 0 {
		return 0, 0, false
	}
	decoded, err := io.Copy(io.Discard, decoder)
	return decoder.SampleRate(), float64(decoded) / float64(decoder.SampleRate()*4), err == nil && decoded > 0 && decoded == decoder.Length() && ctx.Err() == nil
}

type completeMP3Reader struct {
	*bytes.Reader
	ctx context.Context
}

func (r *completeMP3Reader) Read(payload []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	remaining := r.Len()
	count, err := r.Reader.Read(payload)
	if remaining > 0 && remaining < len(payload) {
		return count, errors.New("truncated MP3 data")
	}
	return count, err
}

type miniMaxAudioEnvelope struct {
	Model string `json:"model"`
	Data  *struct {
		Audio  string `json:"audio"`
		Status *int   `json:"status"`
	} `json:"data"`
	Base *struct {
		Code *int `json:"status_code"`
	} `json:"base_resp"`
	Extra *struct {
		Rate     *int32 `json:"audio_sample_rate"`
		Format   string `json:"audio_format"`
		Size     *int64 `json:"audio_size"`
		Channels *int32 `json:"audio_channel"`
	} `json:"extra_info"`
}

func miniMaxAudioOutputError() error {
	return grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
}

func miniMaxNativeAudioError(code int) error {
	if code == 0 {
		return nil
	}
	status := http.StatusServiceUnavailable
	switch code {
	case 1001:
		status = http.StatusGatewayTimeout
	case 1002, 1039:
		status = http.StatusTooManyRequests
	case 1004:
		status = http.StatusUnauthorized
	case 1042, 2013:
		status = http.StatusBadRequest
	}
	return MapProviderHTTPError(status, nil)
}

func (p *CloudProvider) probeMiniMaxConnector(ctx context.Context, endpoint, key string, headers map[string]string) error {
	b, err := nativeMediaBackend(ctx, MediaAdapterConfig{BaseURL: endpoint, APIKey: key, Headers: headers, AllowLoopbackEndpoint: p.allowLoopbackEndpoint}, "minimax-audio")
	if err != nil {
		return err
	}
	defer b.client.CloseIdleConnections()
	response, err := nativeMediaJSONRequest(ctx, b, http.MethodPost, "/v1/get_voice", map[string]any{"voice_type": "system"})
	if err != nil {
		return err
	}
	defer func(cleanup func() error) { _ = cleanup() }(response.Body.Close)
	var out struct {
		Voices *[]json.RawMessage `json:"system_voice"`
		Base   *struct {
			Code *int `json:"status_code"`
		} `json:"base_resp"`
	}
	if err := DecodeResponseJSON(response, &out); err != nil {
		return err
	}
	if out.Base == nil || out.Base.Code == nil {
		return miniMaxAudioOutputError()
	}
	if err := miniMaxNativeAudioError(*out.Base.Code); err != nil {
		return err
	}
	if out.Voices == nil {
		return miniMaxAudioOutputError()
	}
	return nil
}

func loudlyOutputError() error {
	return grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
}

func loudlyBackend(ctx context.Context, cfg MediaAdapterConfig) (*Backend, error) {
	b, err := nativeMediaBackend(ctx, cfg, "loudly")
	if err != nil {
		return nil, err
	}
	b.baseURL = strings.TrimRight(strings.TrimSpace(cfg.BaseURL), "/")
	return b, nil
}

func loudlyRequest(ctx context.Context, b *Backend, method, path, contentType string, body *bytes.Buffer) (*http.Response, error) {
	var req *http.Request
	var err error
	if body == nil {
		req, err = b.newRequest(ctx, method, b.baseURL+path, nil)
	} else {
		req, err = b.newRequest(ctx, method, b.baseURL+path, body)
	}
	if err != nil {
		return nil, err
	}
	req.Header.Del("Authorization")
	req.Header.Del("X-Api-Key")
	req.Header.Set("API-KEY", b.apiKey)
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	response, err := b.do(req)
	if err != nil {
		return nil, markNativeCreateResponseUnavailable(ctx, MapProviderRequestError(err))
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		defer func(cleanup func() error) { _ = cleanup() }(response.Body.Close)
		return nil, MapProviderHTTPError(response.StatusCode, nil)
	}
	return response, nil
}

func (p *CloudProvider) probeLoudlyConnector(ctx context.Context, endpoint, key string, headers map[string]string) error {
	b, err := loudlyBackend(ctx, MediaAdapterConfig{BaseURL: endpoint, APIKey: key, Headers: headers, AllowLoopbackEndpoint: p.allowLoopbackEndpoint})
	if err != nil {
		return err
	}
	defer b.client.CloseIdleConnections()
	response, err := loudlyRequest(ctx, b, http.MethodGet, "/api/account/credits", "", nil)
	if err != nil {
		return err
	}
	defer func(cleanup func() error) { _ = cleanup() }(response.Body.Close)
	var balance struct {
		ID           string `json:"id"`
		Payg         *int64 `json:"payg_credits"`
		Subscription *int64 `json:"subscription_credits"`
	}
	if err := DecodeResponseJSON(response, &balance); err != nil {
		return err
	}
	if balance.ID == "" || balance.Payg == nil || balance.Subscription == nil {
		return loudlyOutputError()
	}
	return nil
}

func normalizeDashScopePreferredName(value string) string {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return "nimi_voice"
	}
	var builder strings.Builder
	lastUnderscore := false
	for _, r := range trimmed {
		switch {
		case r >= 'a' && r <= 'z':
			builder.WriteRune(r)
			lastUnderscore = false
		case r >= 'A' && r <= 'Z':
			builder.WriteRune(r + ('a' - 'A'))
			lastUnderscore = false
		case r >= '0' && r <= '9':
			builder.WriteRune(r)
			lastUnderscore = false
		default:
			if lastUnderscore {
				continue
			}
			builder.WriteByte('_')
			lastUnderscore = true
		}
	}
	normalized := strings.Trim(builder.String(), "_")
	if normalized == "" {
		return "nimi_voice"
	}
	first := normalized[0]
	if first >= '0' && first <= '9' {
		normalized = "voice_" + normalized
	}
	if len(normalized) > 16 {
		normalized = strings.Trim(normalized[:16], "_")
	}
	if normalized == "" {
		return "nimi_voice"
	}
	return normalized
}

func normalizeDashScopeCosyVoicePrefix(value string) string {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return "nimivoice"
	}
	if strings.HasPrefix(strings.ToLower(trimmed), "nimi-voice-") {
		var suffix strings.Builder
		for _, r := range trimmed[len("nimi-voice-"):] {
			switch {
			case r >= 'a' && r <= 'z':
				suffix.WriteRune(r)
			case r >= 'A' && r <= 'Z':
				suffix.WriteRune(r + ('a' - 'A'))
			case r >= '0' && r <= '9':
				suffix.WriteRune(r)
			}
			if suffix.Len() >= 7 {
				break
			}
		}
		if suffix.Len() > 0 {
			return "nv" + suffix.String()
		}
	}
	var builder strings.Builder
	for _, r := range trimmed {
		switch {
		case r >= 'a' && r <= 'z':
			builder.WriteRune(r)
		case r >= 'A' && r <= 'Z':
			builder.WriteRune(r + ('a' - 'A'))
		case r >= '0' && r <= '9':
			builder.WriteRune(r)
		}
		if builder.Len() >= 9 {
			break
		}
	}
	normalized := builder.String()
	if normalized == "" {
		return "nimivoice"
	}
	return normalized
}

func writeMediaImagePart(writer *multipart.Writer, field string, filename string, mimeType string, payload []byte) error {
	header := textproto.MIMEHeader{}
	header.Set("Content-Disposition", fmt.Sprintf(`form-data; name="%s"; filename="%s"`, field, filename))
	header.Set("Content-Type", mimeType)
	part, err := writer.CreatePart(header)
	if err != nil {
		return MapProviderRequestError(err)
	}
	if _, err := part.Write(payload); err != nil {
		return MapProviderRequestError(err)
	}
	return nil
}

func extractPreviewIDFromVoiceWorkflowResponse(payload map[string]any) string {
	if payload == nil {
		return ""
	}
	if value := strings.TrimSpace(FirstNonEmpty(
		ValueAsString(payload["preview_id"]),
		ValueAsString(payload["previewId"]),
		ValueAsString(payload["generated_voice_id"]),
		ValueAsString(payload["generatedVoiceId"]),
		ValueAsString(MapField(payload["data"], "preview_id")),
		ValueAsString(MapField(payload["data"], "previewId")),
		ValueAsString(MapField(payload["data"], "generated_voice_id")),
		ValueAsString(MapField(payload["data"], "generatedVoiceId")),
		ValueAsString(MapField(payload["result"], "preview_id")),
		ValueAsString(MapField(payload["result"], "previewId")),
		ValueAsString(MapField(payload["result"], "generated_voice_id")),
		ValueAsString(MapField(payload["result"], "generatedVoiceId")),
	)); value != "" {
		return value
	}
	for _, container := range []any{payload["previews"], MapField(payload["data"], "previews"), MapField(payload["result"], "previews")} {
		items, ok := container.([]any)
		if !ok {
			continue
		}
		for _, item := range items {
			m, ok := item.(map[string]any)
			if !ok {
				continue
			}
			if value := strings.TrimSpace(FirstNonEmpty(
				ValueAsString(m["preview_id"]),
				ValueAsString(m["previewId"]),
				ValueAsString(m["generated_voice_id"]),
				ValueAsString(m["generatedVoiceId"]),
				ValueAsString(m["id"]),
			)); value != "" {
				return value
			}
		}
	}
	return ""
}

func geminiNativeRequest(ctx context.Context, cfg MediaAdapterConfig, method, path string, payload any, response *map[string]any) error {
	ctx = mediaAdapterEndpointPolicyContext(ctx, cfg)
	baseURL := resolveGeminiNativeBaseURL(cfg.BaseURL)
	if baseURL == "" {
		return grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	key, err := requireProviderAPIKey(cfg.APIKey)
	if err != nil {
		return err
	}
	return DoJSONRequestWithHeaders(ctx, method, JoinURL(baseURL, path), "", payload, response, map[string]string{"x-goog-api-key": key})
}
