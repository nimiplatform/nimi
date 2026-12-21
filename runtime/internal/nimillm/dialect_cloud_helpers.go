package nimillm

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"slices"
	"sort"
	"strings"
	"time"

	jsonschema "github.com/santhosh-tekuri/jsonschema/v6"
	"github.com/santhosh-tekuri/jsonschema/v6/kind"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/endpointsec"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"github.com/nimiplatform/nimi/runtime/internal/mediaimage"
	"github.com/nimiplatform/nimi/runtime/internal/textbehavior"
)

const (
	// Canonical Core Cloud Wire Dialect IDs (D-02).
	DialectOpenAIImages          = "openai.images"
	DialectOpenAIImagesJSON      = "openai.images_json"
	DialectGeminiImages          = "gemini.images"
	DialectOpenAIChatCompletions = "openai.chat_completions"
	DialectOpenAIResponses       = "openai.responses"

	// Shared DialectQuirks.Flags keys used by Cloud dialects.
	QuirkFlagForceStreamOnWire             = "force_stream_on_wire"
	QuirkFlagAllowRemoteHTTPS              = "allow_remote_https"
	QuirkFlagDisableStreamOptions          = "disable_stream_options"
	QuirkFlagUseMaxCompletionToken         = "use_max_completion_tokens"
	QuirkFlagSingleImageString             = "single_image_string"
	QuirkFlagStoreResponse                 = "store"
	QuirkFlagNoRedirects                   = "no_redirects"
	QuirkFlagDisallowGenControls           = "disallow_generation_controls"
	QuirkFlagIncludeEncryptedReasoning     = "include_encrypted_reasoning"
	QuirkFlagChatGPTPlanNamespaceTools     = "chatgpt_plan_namespace_tools"
	QuirkFlagForceParallelToolsTrue        = "force_parallel_tools_true"
	QuirkFlagXAIResponsesToolStrict        = "xai_responses_tool_strict"
	QuirkFlagDefaultThinkingDisabled       = "default_thinking_disabled"
	QuirkFlagClearThinkingFalse            = "clear_thinking_false"
	QuirkFlagToolStream                    = "tool_stream"
	QuirkFlagDashScopePreserveThinking     = "dashscope_preserve_thinking"
	QuirkFlagDisallowToolsWithStrictSchema = "disallow_tools_with_strict_schema"
	QuirkFlagAnthropicBearerAuth           = "anthropic_bearer_auth"
	QuirkFlagAllowVideoInput               = "allow_video_input"
	QuirkFlagDefaultAdaptiveThinking       = "default_adaptive_thinking"
	QuirkFlagPerplexityAgent               = "perplexity_agent"

	// Shared DialectQuirks.Values keys used by Cloud dialects.
	QuirkValueSizeField              = "size_field"
	QuirkValueSizeMode               = "size_mode"
	QuirkValueReferenceImagesField   = "reference_images_field"
	QuirkValueResponseFormat         = "response_format"
	QuirkValueReasoningFormat        = "reasoning_format"
	QuirkValueInputAudioDataPrefix   = "input_audio_data_prefix"
	QuirkValueDefaultReasoningEffort = "default_reasoning_effort"

	maxDialectErrorBodyBytes = 256 << 10
	maxDialectImageRespBytes = 64 << 20
	maxDialectTextRespBytes  = 16 << 20
	maxDialectSSEScanBytes   = 8 << 20
	maxDialectImagePixels    = 20 << 20
)

func dialectConfigError(dialectID, field, msg string, cause error) *aidiagnostic.Error {
	return aidiagnostic.Wrap(
		codes.FailedPrecondition,
		runtimev1.ReasonCode_AI_CONFIG_INVALID,
		aidiagnostic.ExecutionDiagnostic{
			Layer:     aidiagnostic.ConfigOrRouting,
			Dialect:   dialectID,
			Field:     field,
			Retryable: false,
		},
		msg,
		cause,
	)
}

func dialectInputError(dialectID, field, msg string, cause error) *aidiagnostic.Error {
	return aidiagnostic.Wrap(
		codes.InvalidArgument,
		runtimev1.ReasonCode_AI_INPUT_INVALID,
		aidiagnostic.ExecutionDiagnostic{
			Layer:     aidiagnostic.CustodyOrInput,
			Dialect:   dialectID,
			Field:     field,
			Retryable: false,
		},
		msg,
		cause,
	)
}

func dialectSurfaceError(dialectID, field string, reason runtimev1.ReasonCode, msg string) *aidiagnostic.Error {
	if reason == runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED {
		reason = runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED
	}
	return aidiagnostic.New(
		codes.InvalidArgument,
		reason,
		aidiagnostic.ExecutionDiagnostic{
			Layer:     aidiagnostic.DialectSurface,
			Dialect:   dialectID,
			Field:     field,
			Retryable: false,
		},
		msg,
	)
}

func dialectToolCallError(dialectID, field, msg string, cause error) *aidiagnostic.Error {
	return aidiagnostic.Wrap(
		codes.Internal,
		runtimev1.ReasonCode_AI_TOOL_CALL_INVALID,
		aidiagnostic.ExecutionDiagnostic{
			Layer:     aidiagnostic.WireDecode,
			Dialect:   dialectID,
			Field:     field,
			Retryable: false,
		},
		msg,
		cause,
	)
}

func dialectWireDecodeError(dialectID, field, msg string, cause error) *aidiagnostic.Error {
	return aidiagnostic.Wrap(
		codes.Internal,
		runtimev1.ReasonCode_AI_OUTPUT_INVALID,
		aidiagnostic.ExecutionDiagnostic{
			Layer:     aidiagnostic.WireDecode,
			Dialect:   dialectID,
			Field:     field,
			Retryable: false,
		},
		msg,
		cause,
	)
}

func dialectContentBlockedError(dialectID, code, msg string) *aidiagnostic.Error {
	return aidiagnostic.New(
		codes.PermissionDenied,
		runtimev1.ReasonCode_AI_CONTENT_FILTER_BLOCKED,
		aidiagnostic.ExecutionDiagnostic{
			Layer:           aidiagnostic.UpstreamOrEngine,
			Dialect:         dialectID,
			UpstreamCode:    code,
			UpstreamMessage: msg,
			Retryable:       false,
		},
		msg,
	).WithActionHint("adjust_prompt_or_media_content")
}

func dialectTransportError(ctx context.Context, dialectID string, err error) *aidiagnostic.Error {
	if err == nil {
		return nil
	}
	if diagErr, ok := aidiagnostic.FromError(err); ok {
		return diagErr
	}
	if reason, ok := grpcerr.ExtractReasonCode(err); ok {
		grpcCode := status.Code(err)
		if grpcCode == codes.OK || grpcCode == codes.Unknown {
			grpcCode = codes.FailedPrecondition
		}
		msg := "provider transport rejected by runtime policy"
		if reason == runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN {
			msg = "provider endpoint is not permitted"
		}
		return aidiagnostic.Wrap(
			grpcCode,
			reason,
			aidiagnostic.ExecutionDiagnostic{
				Layer:     aidiagnostic.Transport,
				Dialect:   dialectID,
				Retryable: false,
			},
			msg,
			err,
		)
	}
	if errors.Is(err, endpointsec.ErrEndpointPolicy) {
		return aidiagnostic.Wrap(
			codes.FailedPrecondition,
			runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN,
			aidiagnostic.ExecutionDiagnostic{
				Layer:     aidiagnostic.Transport,
				Dialect:   dialectID,
				Retryable: false,
			},
			"provider endpoint is not permitted",
			err,
		)
	}
	if errors.Is(err, context.Canceled) || (ctx != nil && errors.Is(ctx.Err(), context.Canceled)) {
		return aidiagnostic.Wrap(
			codes.Canceled,
			runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE,
			aidiagnostic.ExecutionDiagnostic{
				Layer:     aidiagnostic.Transport,
				Dialect:   dialectID,
				Retryable: false,
			},
			"provider request canceled",
			err,
		)
	}
	var netErr net.Error
	if errors.Is(err, context.DeadlineExceeded) || (ctx != nil && errors.Is(ctx.Err(), context.DeadlineExceeded)) ||
		(errors.As(err, &netErr) && netErr.Timeout()) {
		return aidiagnostic.Wrap(
			codes.DeadlineExceeded,
			runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT,
			aidiagnostic.ExecutionDiagnostic{
				Layer:     aidiagnostic.Transport,
				Dialect:   dialectID,
				Retryable: true,
			},
			"provider request timed out",
			err,
		).WithActionHint("retry_or_check_provider_endpoint")
	}
	return aidiagnostic.Wrap(
		codes.Unavailable,
		runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE,
		aidiagnostic.ExecutionDiagnostic{
			Layer:     aidiagnostic.Transport,
			Dialect:   dialectID,
			Retryable: true,
		},
		"provider transport request failed",
		err,
	).WithActionHint("check_provider_endpoint_or_local_runtime_health")
}

func dialectRequestContext(ctx context.Context, target DialectTarget) context.Context {
	if ctx == nil {
		ctx = context.Background()
	}
	if target.AllowLoopback || allowLoopbackProviderEndpointFromContext(ctx) {
		return mediaAdapterEndpointPolicyContext(ctx, MediaAdapterConfig{AllowLoopbackEndpoint: true})
	}
	return ctx
}

// wireModelID returns target.ProviderBindingID when set (e.g. Azure deployment
// override) and otherwise returns target.ModelID verbatim with zero allowlists.
func wireModelID(target DialectTarget) string {
	if binding := strings.TrimSpace(target.ProviderBindingID); binding != "" {
		return binding
	}
	return target.ModelID
}

func isAzureDialectTarget(target DialectTarget) bool {
	if strings.EqualFold(strings.TrimSpace(target.Provider), "azure") {
		return true
	}
	if target.Quirks != nil && strings.EqualFold(strings.TrimSpace(target.Quirks.APIKeyHeader), "api-key") {
		return true
	}
	return false
}

func dialectQuirkFlag(quirks *DialectQuirks, key string) bool {
	if quirks == nil || len(quirks.Flags) == 0 {
		return false
	}
	return quirks.Flags[key]
}

func dialectQuirkValue(quirks *DialectQuirks, key string) string {
	if quirks == nil || len(quirks.Values) == 0 {
		return ""
	}
	return strings.TrimSpace(quirks.Values[key])
}

func validateDialectTarget(dialectID string, target DialectTarget) error {
	if err := target.Validate(); err != nil {
		return dialectConfigError(dialectID, "target", err.Error(), err)
	}
	return nil
}

func stripDialectBaseSuffixes(rawBase string, quirks *DialectQuirks) string {
	base := strings.TrimRight(strings.TrimSpace(rawBase), "/")
	if quirks == nil || len(quirks.StripBasePathSuffixes) == 0 {
		return base
	}
	lower := strings.ToLower(base)
	for _, suffix := range quirks.StripBasePathSuffixes {
		cleanSuffix := strings.TrimRight(strings.TrimSpace(suffix), "/")
		if cleanSuffix == "" {
			continue
		}
		if strings.HasSuffix(lower, strings.ToLower(cleanSuffix)) {
			base = base[:len(base)-len(cleanSuffix)]
			lower = strings.ToLower(base)
		}
	}
	return strings.TrimRight(base, "/")
}

func appendQueryParam(rawURL, key, val string) (string, error) {
	parsed, err := url.Parse(rawURL)
	if err != nil {
		return "", err
	}
	q := parsed.Query()
	if q.Get(key) == "" {
		q.Set(key, val)
		parsed.RawQuery = q.Encode()
	}
	return parsed.String(), nil
}

func resolveOpenAIDialectURL(dialectID string, target DialectTarget, defaultResource string) (string, error) {
	base := stripDialectBaseSuffixes(target.Endpoint, target.Quirks)
	if base == "" {
		return "", dialectConfigError(dialectID, "endpoint", "endpoint is required", ErrInvalidDialectTarget)
	}
	var targetURL string
	if target.Quirks != nil && strings.TrimSpace(target.Quirks.PathOverride) != "" {
		targetURL = JoinURL(base, strings.TrimSpace(target.Quirks.PathOverride))
	} else if isAzureDialectTarget(target) {
		azureBase, err := resolveAzureDialectBase(base)
		if err != nil {
			return "", dialectConfigError(dialectID, "endpoint", "invalid Azure OpenAI endpoint", err)
		}
		targetURL = JoinURL(azureBase, defaultResource)
	} else {
		path := resolveOpenAIDialectResourcePath(base, defaultResource)
		targetURL = JoinURL(base, path)
	}
	if targetURL == "" {
		return "", dialectConfigError(dialectID, "endpoint", "could not build dialect endpoint URL", ErrInvalidDialectTarget)
	}
	if target.Quirks != nil && strings.TrimSpace(target.Quirks.APIVersionQuery) != "" {
		var err error
		targetURL, err = appendQueryParam(targetURL, "api-version", strings.TrimSpace(target.Quirks.APIVersionQuery))
		if err != nil {
			return "", dialectConfigError(dialectID, "endpoint", "invalid api-version query parameter", err)
		}
	}
	return targetURL, nil
}

func resolveAzureDialectBase(rawBase string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(rawBase))
	if err != nil || u.Host == "" || u.User != nil || u.Fragment != "" {
		return "", fmt.Errorf("malformed azure endpoint")
	}
	p := strings.TrimRight(u.Path, "/")
	lower := strings.ToLower(p)
	switch {
	case p == "":
		u.Path = "/openai/v1"
		u.RawPath = ""
	case strings.HasSuffix(lower, "/openai"):
		u.Path = p + "/v1"
		u.RawPath = ""
	case strings.HasSuffix(lower, "/openai/v1"):
		u.Path = p
		u.RawPath = ""
	default:
		// Preserve explicit gateway path (e.g. custom /v1 or proxy prefix).
		if !hasOpenAIVersionedPathSuffix(lower) {
			u.Path = p + "/openai/v1"
			u.RawPath = ""
		}
	}
	return u.String(), nil
}

func hasOpenAIVersionedPathSuffix(lowerPath string) bool {
	for _, suffix := range []string{
		"/v1",
		"/v2",
		"/v3",
		"/v4",
		"/openai",
		"/api/v3",
		"/api/v4",
		"/api/paas/v4",
	} {
		if strings.HasSuffix(lowerPath, suffix) {
			return true
		}
	}
	return false
}

func resolveOpenAIDialectResourcePath(rawBase, resource string) string {
	cleanRes := strings.TrimSpace(resource)
	if !strings.HasPrefix(cleanRes, "/") {
		cleanRes = "/" + cleanRes
	}
	parsed, err := url.Parse(rawBase)
	if err == nil {
		lowerPath := strings.ToLower(strings.TrimRight(parsed.Path, "/"))
		if hasOpenAIVersionedPathSuffix(lowerPath) {
			return cleanRes
		}
	}
	return "/v1" + cleanRes
}

func applyDialectHeadersAndAuth(req *http.Request, target DialectTarget, defaultAPIKeyHeader string) {
	if req == nil {
		return
	}
	if len(target.Headers) > 0 {
		applyProviderRequestHeaders(req, target.Headers)
	}
	if target.Quirks != nil && len(target.Quirks.ExtraHeaders) > 0 {
		applyProviderRequestHeaders(req, target.Quirks.ExtraHeaders)
	}

	apiKey := strings.TrimSpace(target.APIKey)
	if apiKey == "" || target.AuthKind == AuthKindNone {
		return
	}

	quirkHeader := ""
	if target.Quirks != nil {
		quirkHeader = strings.TrimSpace(target.Quirks.APIKeyHeader)
	}

	switch target.AuthKind {
	case AuthKindToken:
		req.Header.Set("Authorization", "Token "+apiKey)
	case AuthKindRawKey:
		req.Header.Set("Authorization", apiKey)
	case AuthKindBearer, AuthKindOAuthBearer:
		req.Header.Del("api-key")
		req.Header.Del("x-goog-api-key")
		req.Header.Del("x-api-key")
		req.Header.Set("Authorization", "Bearer "+apiKey)
	case AuthKindAPIKeyHeader:
		hdr := FirstNonEmpty(quirkHeader, defaultAPIKeyHeader, "x-api-key")
		req.Header.Del("Authorization")
		req.Header.Set(hdr, apiKey)
	default:
		if quirkHeader != "" {
			req.Header.Del("Authorization")
			req.Header.Set(quirkHeader, apiKey)
		} else if defaultAPIKeyHeader != "" {
			req.Header.Del("Authorization")
			req.Header.Set(defaultAPIKeyHeader, apiKey)
		} else if isAzureDialectTarget(target) {
			req.Header.Del("Authorization")
			req.Header.Set("api-key", apiKey)
		} else {
			req.Header.Set("Authorization", "Bearer "+apiKey)
		}
	}
}

// DialectRequestTimeout keeps the finite Job and its transport on the same
// budget. OpenAI can render and author an SVG in a single synchronous request.
func DialectRequestTimeout(dialectID, provider string) time.Duration {
	if dialectID == DialectOpenAIImages && provider == "openai" {
		return 10 * time.Minute
	}
	return defaultHTTPTimeout
}

func doDialectHTTPRequest(
	ctx context.Context,
	dialect BaseDialect,
	target DialectTarget,
	method string,
	targetURL string,
	contentType string,
	accept string,
	defaultAPIKeyHeader string,
	body io.Reader,
) (*http.Response, error) {
	if (target.AuthKind == AuthKindBearer || target.AuthKind == AuthKindToken || target.AuthKind == AuthKindRawKey || target.AuthKind == AuthKindAPIKeyHeader || target.AuthKind == AuthKindOAuthBearer) && strings.TrimSpace(target.APIKey) == "" {
		return nil, aidiagnostic.New(
			codes.FailedPrecondition,
			runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED,
			aidiagnostic.ExecutionDiagnostic{
				Layer:   aidiagnostic.ConfigOrRouting,
				Dialect: dialect.ID(),
				Field:   "api_key",
			},
			"provider api key is required",
		)
	}
	reqCtx := dialectRequestContext(ctx, target)
	timing := ProviderTextTimingFromContext(reqCtx)
	if timing != nil {
		reqCtx = timing.http.trace(reqCtx)
	}
	client, req, err := newSecuredHTTPRequest(reqCtx, method, targetURL, body)
	if err != nil {
		timing.response(nil, err)
		return nil, dialectTransportError(reqCtx, dialect.ID(), err)
	}
	client.Timeout = DialectRequestTimeout(dialect.ID(), target.Provider)
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	if accept != "" {
		req.Header.Set("Accept", accept)
	}
	applyDialectHeadersAndAuth(req, target, defaultAPIKeyHeader)
	if dialectQuirkFlag(target.Quirks, QuirkFlagNoRedirects) {
		c := *client
		c.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
		client = &c
	}

	resp, err := client.Do(req)
	timing.response(resp, err)
	if err != nil {
		return nil, dialectTransportError(reqCtx, dialect.ID(), err)
	}
	if dialectQuirkFlag(target.Quirks, QuirkFlagNoRedirects) && resp.StatusCode >= 300 && resp.StatusCode < 400 {
		_ = resp.Body.Close()
		return nil, aidiagnostic.New(
			codes.FailedPrecondition,
			runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN,
			aidiagnostic.ExecutionDiagnostic{
				Layer:          aidiagnostic.ConfigOrRouting,
				Dialect:        dialect.ID(),
				UpstreamStatus: aidiagnostic.StatusPtr(resp.StatusCode),
			},
			"provider endpoint redirect is forbidden",
		)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		errBody, _ := readLimitedResponseBody(resp.Body, maxDialectErrorBodyBytes)
		_ = resp.Body.Close()
		return nil, dialect.NormalizeError(resp.StatusCode, errBody, resp.Header)
	}
	return resp, nil
}

// downloadDialectImageURL downloads a provider-returned output image URL over
// securedHTTPTransport without attaching ANY provider authentication headers,
// preventing credential leakage across origins or redirects.
func downloadDialectImageURL(ctx context.Context, dialect BaseDialect, target DialectTarget, rawURL string) ([]byte, error) {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" {
		return nil, dialectWireDecodeError(dialect.ID(), "url", "output image url is empty", nil)
	}
	reqCtx := dialectRequestContext(ctx, target)
	securedURL := upgradeHTTPToHTTPS(trimmed)
	client, req, err := newSecuredHTTPRequest(reqCtx, http.MethodGet, securedURL, nil)
	if err != nil {
		return nil, dialectTransportError(reqCtx, dialect.ID(), err)
	}
	// Never attach target.APIKey, target.Headers, or auth headers on output download.
	req.Header.Set("Accept", "image/*,application/octet-stream")
	resp, err := client.Do(req)
	if err != nil {
		return nil, dialectTransportError(reqCtx, dialect.ID(), err)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		errBody, _ := readLimitedResponseBody(resp.Body, maxDialectErrorBodyBytes)
		return nil, dialect.NormalizeError(resp.StatusCode, errBody, resp.Header)
	}
	raw, err := readLimitedResponseBody(resp.Body, maxDialectImageRespBytes)
	if err != nil {
		return nil, dialectWireDecodeError(dialect.ID(), "url", "failed reading downloaded output image body", err)
	}
	if len(raw) == 0 {
		return nil, dialectWireDecodeError(dialect.ID(), "url", "downloaded output image body is empty", nil)
	}
	return raw, nil
}

// verifyDialectImageBytes validates real image container headers and full
// raster decoding using media_image_integrity.go (PNG/JPEG) and mediaimage.Inspect
// (WebP/SVG), preventing disguised non-image payloads from being published.
func verifyDialectImageBytes(dialectID string, data []byte, expectedFormat string, maxBytes, maxPixels int64) (mimeType string, width int32, height int32, err error) {
	if len(data) == 0 || int64(len(data)) > maxBytes {
		return "", 0, 0, dialectWireDecodeError(dialectID, "image", "image output is empty or exceeds the byte limit", nil)
	}
	if maxPixels <= 0 {
		maxPixels = 16 << 20
	}
	wantFmt := normalizeImageFormatToken(expectedFormat)
	if wantFmt == "svg" {
		w, h, svgErr := mediaimage.InspectStaticSVG(data, 4<<20)
		if svgErr != nil {
			return "", 0, 0, dialectWireDecodeError(dialectID, "image", "invalid static SVG image output", svgErr)
		}
		return "image/svg+xml", w, h, nil
	}

	if cfg, format, ok := decodedMediaImageConfigWithPixelLimit(data, maxPixels); ok {
		if wantFmt != "" && wantFmt != format {
			return "", 0, 0, dialectWireDecodeError(dialectID, "output_format", fmt.Sprintf("decoded image format %q does not match requested %q", format, wantFmt), nil)
		}
		return "image/" + format, int32(cfg.Width), int32(cfg.Height), nil
	}
	info, inspectErr := mediaimage.Inspect(data, int(maxBytes), maxPixels)
	if inspectErr != nil || (info.Format != "png" && info.Format != "jpeg" && info.Format != "webp") {
		return "", 0, 0, dialectWireDecodeError(dialectID, "image", "upstream output failed image container integrity check", inspectErr)
	}
	if wantFmt != "" && wantFmt != info.Format {
		return "", 0, 0, dialectWireDecodeError(dialectID, "output_format", fmt.Sprintf("decoded image format %q does not match requested %q", info.Format, wantFmt), nil)
	}
	return "image/" + info.Format, int32(info.Width), int32(info.Height), nil
}

// ValidateImageBackground checks the public image option independently of the selected executor.
func ValidateImageBackground(background, outputFormat string) error {
	switch background {
	case "", "auto", "opaque":
		return nil
	case "transparent":
		if normalizeImageFormatToken(outputFormat) == "jpeg" {
			return dialectSurfaceError("", "background", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "JPEG cannot encode a transparent background")
		}
		return nil
	default:
		return dialectInputError("", "background", "unknown image background", nil)
	}
}

func normalizeImageFormatToken(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "":
		return ""
	case "jpg", "jpeg":
		return "jpeg"
	case "png":
		return "png"
	case "webp":
		return "webp"
	case "svg":
		return "svg"
	case "gif":
		return "gif"
	default:
		return strings.ToLower(strings.TrimSpace(raw))
	}
}

// validateResolvedMediaAgainstSurface enforces L2 WireSurface role, count,
// media-kind, and D-05 https_url pass-through rules strictly pre-send.
func validateResolvedMediaAgainstSurface(dialectID string, surface WireSurface, media mediacustody.ResolvedMedia) error {
	if media == nil {
		return nil
	}
	for _, role := range mediacustody.AllRoles() {
		items := media.ByRole(role)
		if len(items) == 0 {
			continue
		}
		if !surface.SupportsRole(role) {
			return dialectSurfaceError(
				dialectID,
				string(role),
				runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
				fmt.Sprintf("dialect %s does not support media input role %q", dialectID, role),
			)
		}
		roleSurface := surface.SupportedInputRoles[role]
		if roleSurface.MaxItems > 0 && len(items) > roleSurface.MaxItems {
			return dialectSurfaceError(
				dialectID,
				string(role),
				runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
				fmt.Sprintf("dialect %s supports at most %d items for role %q", dialectID, roleSurface.MaxItems, role),
			)
		}
		for _, item := range items {
			if item.SourceKind == mediacustody.SourceKindHTTPSURL && !surface.AllowsRemoteHTTPS(role) {
				return dialectSurfaceError(
					dialectID,
					string(role),
					runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
					fmt.Sprintf("dialect %s does not permit https_url pass-through for role %q", dialectID, role),
				)
			}
			if len(roleSurface.MediaKinds) > 0 && item.MediaKind != "" && !slices.Contains(roleSurface.MediaKinds, item.MediaKind) {
				return dialectSurfaceError(
					dialectID,
					string(role),
					runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
					fmt.Sprintf("dialect %s does not support media kind %q for role %q", dialectID, item.MediaKind, role),
				)
			}
		}
	}
	return nil
}

func orderedMediaByRole(media mediacustody.ResolvedMedia, role mediacustody.Role) []mediacustody.CapturedInput {
	if media == nil {
		return nil
	}
	items := media.ByRole(role)
	if len(items) <= 1 {
		return items
	}
	out := make([]mediacustody.CapturedInput, len(items))
	copy(out, items)
	sort.SliceStable(out, func(i, j int) bool {
		return out[i].Ordinal < out[j].Ordinal
	})
	return out
}

func findResolvedMediaInput(media mediacustody.ResolvedMedia, role mediacustody.Role, ordinal int) (mediacustody.CapturedInput, bool) {
	if media == nil || ordinal < 0 {
		return mediacustody.CapturedInput{}, false
	}
	if role == "" {
		role = mediacustody.RoleReference
	}
	items := media.ByRole(role)
	if len(items) == 0 {
		return mediacustody.CapturedInput{}, false
	}
	singleKind := true
	for i := 1; i < len(items); i++ {
		if items[i].MediaKind != items[0].MediaKind {
			singleKind = false
			break
		}
	}
	if singleKind {
		for _, item := range items {
			if item.Ordinal == ordinal {
				return item, true
			}
		}
	}
	if ordinal < len(items) {
		return items[ordinal], true
	}
	return mediacustody.CapturedInput{}, false
}

// buildCustodyBudgetFromSurface builds a mediacustody.CustodyBudget with exact
// D-05 AllowRemoteHTTPS parity derived directly from surface.
func buildCustodyBudgetFromSurface(surface WireSurface, maxTotalBytes int64) mediacustody.CustodyBudget {
	budget := mediacustody.CustodyBudget{
		MaxTotalBytes:      maxTotalBytes,
		MaxItemsPerRole:    make(map[mediacustody.Role]int, len(surface.SupportedInputRoles)),
		MaxBytesByRoleKind: make(map[mediacustody.Role]map[mediacustody.MediaKind]int64),
		MaxBytesPerRole:    make(map[mediacustody.Role]int64, len(surface.SupportedInputRoles)),
		AllowedMIMEsByRole: make(map[mediacustody.Role][]string, len(surface.SupportedInputRoles)),
		AllowRemoteHTTPS:   make(map[mediacustody.Role]bool, len(surface.SupportedInputRoles)),
	}
	for role, entry := range surface.SupportedInputRoles {
		budget.MaxItemsPerRole[role] = entry.MaxItems
		if entry.MaxBytesByKind != nil {
			budget.MaxBytesByRoleKind[role] = entry.MaxBytesByKind
		}
		if entry.MaxBytes > 0 {
			budget.MaxBytesPerRole[role] = entry.MaxBytes
		}
		if len(entry.AcceptedMIMEs) > 0 {
			budget.AllowedMIMEsByRole[role] = append([]string(nil), entry.AcceptedMIMEs...)
		}
		if surface.AllowsRemoteHTTPS(role) {
			budget.AllowRemoteHTTPS[role] = true
		}
	}
	return budget
}

// A provider can report usage even when its proposal fails validation.
// Preserve only that measurement alongside the rejection.
func rejectedTextResponse(usage *runtimev1.UsageStats) *TextResponse {
	if usage == nil {
		return nil
	}
	return &TextResponse{Usage: usage}
}

// validateStrictStructuredOutput enforces L2 wire-honesty for json_object and
// json_schema responses, returning REJECTION_LAYER_WIRE_DECODE on malformed
// JSON or schema violations.
func validateStrictStructuredOutput(dialectID string, cfg *TextStructuredOutput, outputText string) error {
	if cfg == nil {
		return nil
	}
	mode := strings.ToLower(strings.TrimSpace(cfg.Mode))
	if mode == "" || mode == "text" {
		return nil
	}
	trimmed := strings.TrimSpace(outputText)
	if trimmed == "" {
		return dialectWireDecodeError(dialectID, "structured_output", "structured output text is empty", nil)
	}
	dec := json.NewDecoder(strings.NewReader(trimmed))
	dec.UseNumber()
	var instance any
	if err := dec.Decode(&instance); err != nil {
		return dialectWireDecodeError(dialectID, "structured_output", "structured output is not valid JSON", err)
	}
	var trailing any
	if err := dec.Decode(&trailing); err != io.EOF {
		return dialectWireDecodeError(dialectID, "structured_output", "structured output contains trailing non-JSON content", nil)
	}
	switch mode {
	case "json_object":
		if _, ok := instance.(map[string]any); !ok {
			return dialectWireDecodeError(dialectID, "structured_output", "structured output must be a JSON object", nil)
		}
		return nil
	case "json_schema":
		schemaMap, err := parseSchemaObject(cfg.JSONSchema)
		if err != nil {
			return dialectInputError(dialectID, "structured_output.json_schema", "structured output schema is invalid JSON object", err)
		}
		compiled, err := textbehavior.CompileJSONSchema(schemaMap)
		if err != nil {
			return dialectInputError(dialectID, "structured_output.json_schema", "structured output JSON Schema failed compilation", err)
		}
		if err := compiled.Validate(instance); err != nil {
			return dialectWireDecodeError(dialectID, "structured_output", "structured output violated requested JSON Schema", err)
		}
		return nil
	default:
		return dialectSurfaceError(dialectID, "structured_output.mode", runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, fmt.Sprintf("unsupported structured output mode %q", cfg.Mode))
	}
}

func parseSchemaObject(raw json.RawMessage) (map[string]any, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return nil, fmt.Errorf("schema is empty")
	}
	var obj map[string]any
	if err := json.Unmarshal(trimmed, &obj); err != nil {
		return nil, err
	}
	if obj == nil {
		return nil, fmt.Errorf("schema must be a JSON object")
	}
	return obj, nil
}

// Only validation groups are transparent. Branch failures (e.g. anyOf) do
// not establish which individual constraint the caller should correct.
func toolParameterConstraint(failure *jsonschema.ValidationError) string {
	switch failure.ErrorKind.(type) {
	case *kind.Schema, *kind.Group:
		var single string
		for _, cause := range failure.Causes {
			key := toolParameterConstraint(cause)
			if key == "" || single != "" && single != key {
				return ""
			}
			single = key
		}
		return single
	case *kind.Type:
		return "type"
	case *kind.Required:
		return "required"
	case *kind.AdditionalProperties:
		return "additionalProperties"
	case *kind.Pattern:
		return "pattern"
	case *kind.MinLength:
		return "minLength"
	case *kind.MaxLength:
		return "maxLength"
	case *kind.MinItems:
		return "minItems"
	case *kind.MaxItems:
		return "maxItems"
	case *kind.Minimum:
		return "minimum"
	case *kind.Maximum:
		return "maximum"
	case *kind.Enum:
		return "enum"
	case *kind.Const:
		return "const"
	}
	return ""
}

func validateStrictToolCallArguments(dialectID, toolName, argumentsJSON string, declared map[string]TextToolDefinition) error {
	name := strings.TrimSpace(toolName)
	if name == "" {
		return dialectToolCallError(dialectID, "tool_calls", "tool call name is empty", nil)
	}
	if _, ok := declared[name]; !ok {
		return dialectToolCallError(dialectID, "tool_calls.undeclared", "Tool call was not declared for this request", nil)
	}
	args := strings.TrimSpace(argumentsJSON)
	if args == "" {
		return dialectToolCallError(dialectID, "tool_calls", "Tool arguments are empty", nil)
	}
	dec := json.NewDecoder(strings.NewReader(args))
	dec.UseNumber()
	var instance any
	if err := dec.Decode(&instance); err != nil {
		return dialectToolCallError(dialectID, "tool_calls", "Tool arguments are not valid JSON", nil)
	}
	var trailing any
	if err := dec.Decode(&trailing); err != io.EOF {
		return dialectToolCallError(dialectID, "tool_calls", "Tool arguments contain trailing data", nil)
	}
	if _, ok := instance.(map[string]any); !ok {
		return dialectToolCallError(dialectID, "tool_calls", "Tool arguments must be a JSON object", nil)
	}
	if spec, ok := declared[name]; ok && len(bytes.TrimSpace(spec.ParametersJSONSchema)) > 0 {
		schemaMap, err := parseSchemaObject(spec.ParametersJSONSchema)
		if err == nil {
			if compiled, compErr := textbehavior.CompileJSONSchema(schemaMap); compErr == nil {
				if valErr := compiled.Validate(instance); valErr != nil {
					field := "tool_calls.parameters"
					var failure *jsonschema.ValidationError
					if errors.As(valErr, &failure) {
						if key := toolParameterConstraint(failure); key != "" {
							field += "." + key
						}
					}
					// The validator's error contains argument values and schema paths.
					return dialectWireDecodeError(dialectID, field, "Tool arguments violated the declared parameter schema", nil)
				}
			}
		}
	}
	return nil
}

func validateReturnedToolChoice(dialectID string, choice *TextToolChoice, calls []TextToolCall) error {
	if choice == nil {
		return nil
	}
	mode := strings.ToLower(strings.TrimSpace(choice.Mode))
	switch mode {
	case "none":
		if len(calls) > 0 {
			return dialectWireDecodeError(dialectID, "tool_calls", "model returned tool_calls despite tool_choice=\"none\"", nil)
		}
	case "required":
		if len(calls) == 0 {
			return dialectWireDecodeError(dialectID, "tool_calls", "model returned no tool_calls despite tool_choice=\"required\"", nil)
		}
	case "tool":
		wantName := strings.TrimSpace(choice.ToolName)
		if len(calls) == 0 {
			return dialectWireDecodeError(dialectID, "tool_calls", fmt.Sprintf("model returned no tool_calls despite forced tool %q", wantName), nil)
		}
		for _, tc := range calls {
			if strings.TrimSpace(tc.Name) != wantName {
				return dialectWireDecodeError(dialectID, "tool_calls", fmt.Sprintf("model called %q instead of forced tool %q", tc.Name, wantName), nil)
			}
		}
	}
	return nil
}

func openAIAudioFormatFromMIME(mimeType string) (string, bool) {
	switch strings.ToLower(strings.TrimSpace(mimeType)) {
	case "audio/wav", "audio/x-wav", "audio/wave":
		return "wav", true
	case "audio/mpeg", "audio/mp3":
		return "mp3", true
	case "audio/flac", "audio/x-flac":
		return "flac", true
	case "audio/ogg":
		return "ogg", true
	case "audio/mp4", "audio/m4a", "audio/x-m4a":
		return "m4a", true
	default:
		return "", false
	}
}

func imageFilenameForMIME(prefix string, index int, mimeType string) string {
	ext := ".png"
	switch strings.ToLower(strings.TrimSpace(mimeType)) {
	case "image/jpeg", "image/jpg":
		ext = ".jpg"
	case "image/webp":
		ext = ".webp"
	case "image/png":
		ext = ".png"
	}
	if index < 0 {
		return prefix + ext
	}
	return fmt.Sprintf("%s_%d%s", prefix, index, ext)
}
