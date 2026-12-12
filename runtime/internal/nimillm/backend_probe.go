package nimillm

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"time"

	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
)

// ProbeModel describes a model entry returned by provider model discovery.
type ProbeModel struct {
	ModelID      string
	ModelLabel   string
	Available    bool
	Capabilities []string
	// An explicit declaration may map to no Nimi capabilities. A bare ID has none to filter by.
	CapabilitiesDeclared bool
	ContextWindowTokens  *uint64
	Reasoning            *runtimev1.ReasoningInputCapabilities
}

type openAIModelArchitecture struct {
	InputModalities  []string `json:"input_modalities"`
	Modality         string   `json:"modality"`
	OutputModalities []string `json:"output_modalities"`
}

type openAIModelRecord struct {
	ID            string                   `json:"id"`
	Name          string                   `json:"name"`
	DisplayName   string                   `json:"display_name"`
	ContextLength uint64                   `json:"context_length"`
	Architecture  *openAIModelArchitecture `json:"architecture"`
}

const maxDiscoveryPages = 5

type openAIModelsResponse struct {
	Data    []openAIModelRecord `json:"data"`
	HasMore bool                `json:"has_more"`
	LastID  string              `json:"last_id"`
}

type cohereModelsResponse struct {
	Models []struct {
		Name          string   `json:"name"`
		DisplayName   string   `json:"display_name"`
		ContextLength uint64   `json:"context_length"`
		Endpoints     []string `json:"endpoints"`
	} `json:"models"`
	NextPageToken string `json:"next_page_token"`
}

type geminiModelsResponse struct {
	Models []struct {
		Name            string   `json:"name"`
		DisplayName     string   `json:"displayName"`
		InputTokenLimit uint64   `json:"inputTokenLimit"`
		ContextLength   uint64   `json:"context_length"`
		Supported       []string `json:"supportedGenerationMethods"`
	} `json:"models"`
	NextPageToken      string `json:"next_page_token"`
	NextPageTokenCamel string `json:"nextPageToken"`
}

type anthropicSupport struct {
	Supported bool `json:"supported"`
}

type anthropicModelCapabilities struct {
	Effort *struct {
		Supported bool             `json:"supported"`
		Low       anthropicSupport `json:"low"`
		Medium    anthropicSupport `json:"medium"`
		High      anthropicSupport `json:"high"`
		XHigh     anthropicSupport `json:"xhigh"`
		Max       anthropicSupport `json:"max"`
	} `json:"effort"`
	Thinking *struct {
		Supported bool `json:"supported"`
		Types     struct {
			Adaptive anthropicSupport `json:"adaptive"`
			Disabled anthropicSupport `json:"disabled"`
			Enabled  anthropicSupport `json:"enabled"`
		} `json:"types"`
	} `json:"thinking"`
}

func (c anthropicModelCapabilities) reasoningControls() *runtimev1.ReasoningInputCapabilities {
	if c.Effort == nil && c.Thinking == nil {
		return nil
	}
	r := &runtimev1.ReasoningInputCapabilities{FollowsModelDefault: true}
	if t := c.Thinking; t != nil {
		if !t.Supported {
			return r
		}
		r.SupportsAdaptive = t.Types.Adaptive.Supported
		r.SupportsDisabled = t.Types.Disabled.Supported
		r.SupportsBudget = t.Types.Enabled.Supported
		if r.SupportsAdaptive {
			r.Efforts = append(r.Efforts, "model-default")
		}
	} else {
		r.SupportsAdaptive = c.Effort.Supported
	}
	if e := c.Effort; e != nil && e.Supported && r.SupportsAdaptive {
		for _, option := range []struct {
			name   string
			active bool
		}{
			{"low", e.Low.Supported}, {"medium", e.Medium.Supported}, {"high", e.High.Supported},
			{"xhigh", e.XHigh.Supported}, {"maximum", e.Max.Supported},
		} {
			if option.active {
				r.Efforts = append(r.Efforts, option.name)
			}
		}
	}
	return r
}

type anthropicModelsResponse struct {
	Data []struct {
		ID           string                     `json:"id"`
		DisplayName  string                     `json:"display_name"`
		Capabilities anthropicModelCapabilities `json:"capabilities"`
		Type         string                     `json:"type"`
	} `json:"data"`
	HasMore bool   `json:"has_more"`
	LastID  string `json:"last_id"`
}

type fireworksModelRecord struct {
	Name               string `json:"name"`
	DisplayName        string `json:"displayName"`
	State              string `json:"state"`
	SupportsImageInput bool   `json:"supportsImageInput"`
	Status             struct {
		Code string `json:"code"`
	} `json:"status"`
	BaseModelDetails struct {
		ModelType string `json:"modelType"`
	} `json:"baseModelDetails"`
}

type fireworksModelsResponse struct {
	Models        []fireworksModelRecord `json:"models"`
	NextPageToken string                 `json:"nextPageToken"`
}

// ProbeConnector checks authenticated provider reachability without hydrating inventory state.
func (b *Backend) ProbeConnector(ctx context.Context) error {
	if b == nil {
		return grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	if normalizeProbeProviderToken(strings.TrimPrefix(strings.TrimSpace(b.Name), "cloud-")) == "kling" {
		return b.probeKlingConnector(ctx)
	}
	if normalizeProbeProviderToken(strings.TrimPrefix(strings.TrimSpace(b.Name), "cloud-")) == "pika" {
		return b.probePikaConnector(ctx)
	}
	if normalizeProbeProviderToken(strings.TrimPrefix(strings.TrimSpace(b.Name), "cloud-")) == "runway" {
		return b.probeRunwayConnector(ctx)
	}
	if normalizeProbeProviderToken(strings.TrimPrefix(strings.TrimSpace(b.Name), "cloud-")) == "qianfan" {
		return b.probeQianfanConnector(ctx)
	}
	if normalizeProbeProviderToken(strings.TrimPrefix(strings.TrimSpace(b.Name), "cloud-")) == "spark_maas" {
		return b.probeGET(ctx, resolveNativeV2Path(b.baseURL, "/models"))
	}
	if provider := normalizeProbeProviderToken(strings.TrimPrefix(strings.TrimSpace(b.Name), "cloud-")); provider == "spark" || provider == "spark_reasoning" {
		path, err := sparkAPIPath(provider, b.baseURL, "/models")
		if err != nil {
			return err
		}
		return b.probeGET(ctx, path)
	}

	if normalizeProbeProviderToken(strings.TrimPrefix(strings.TrimSpace(b.Name), "cloud-")) == "fireworks" {
		modelsBaseURL, err := fireworksModelsBaseURL(b.baseURL)
		if err != nil {
			return fireworksModelDiscoveryError(err)
		}
		endpoint := strings.TrimSuffix(modelsBaseURL, "/") + "/v1/accounts/fireworks/models"
		return b.probeGETAbsolute(ctx, endpoint)
	}
	if b.supportsAnthropicMessages() {
		return b.probeGET(ctx, "/v1/models")
	}
	if b.isGeminiBackend() {
		return b.probeGeminiConnector(ctx)
	}

	paths := []string{"/v1/models", "/models"}
	if b.azureOpenAI {
		paths = []string{b.compatiblePath("/models")}
	}
	var lastErr error
	for _, path := range paths {
		if err := b.probeGET(ctx, path); err != nil {
			lastErr = err
			if !shouldRetryModelListPath(err) {
				return err
			}
			continue
		}
		return nil
	}
	if lastErr != nil {
		return lastErr
	}
	return grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
}

func (b *Backend) probeKlingConnector(ctx context.Context) error {
	client, err := nativeMediaBackend(ctx, MediaAdapterConfig{BaseURL: b.baseURL, APIKey: b.apiKey, Headers: b.headers, AllowLoopbackEndpoint: b.allowLoopbackEndpoint}, "kling")
	if err != nil {
		return err
	}
	defer client.client.CloseIdleConnections()
	now := time.Now().UTC()
	path := fmt.Sprintf("/account/costs?start_time=%d&end_time=%d", now.Add(-24*time.Hour).UnixMilli(), now.UnixMilli())
	response, err := nativeMediaJSONRequest(ctx, client, http.MethodGet, path, nil)
	if err != nil {
		return err
	}
	defer func(cleanup func() error) { _ = cleanup() }(response.Body.Close)
	var out struct {
		Code *int `json:"code"`
		Data struct {
			Code *int `json:"code"`
		} `json:"data"`
	}
	if err := DecodeResponseJSON(response, &out); err != nil {
		return err
	}
	if err := klingServiceError(out.Code); err != nil {
		return err
	}
	return klingServiceError(out.Data.Code)
}

func (b *Backend) probePikaConnector(ctx context.Context) error {
	client, err := nativeMediaBackend(ctx, MediaAdapterConfig{BaseURL: b.baseURL, APIKey: b.apiKey, Headers: b.headers, AllowLoopbackEndpoint: b.allowLoopbackEndpoint}, "pika")
	if err != nil {
		return err
	}
	defer client.client.CloseIdleConnections()
	response, err := nativeMediaJSONRequest(ctx, client, http.MethodGet, "/billing/balance", nil)
	if err != nil {
		return err
	}
	defer func(cleanup func() error) { _ = cleanup() }(response.Body.Close)
	var out struct {
		Unit     string `json:"unit"`
		Currency string `json:"currency"`
		OrgID    string `json:"org_id"`
		Balance  *int64 `json:"balance_micro_usd"`
	}
	if err := DecodeResponseJSON(response, &out); err != nil {
		return err
	}
	if out.Unit != "micro_usd" || out.Currency != "usd" || strings.TrimSpace(out.OrgID) == "" || out.Balance == nil {
		return pikaOutputInvalid()
	}
	return nil
}

func (b *Backend) probeRunwayConnector(ctx context.Context) error {
	client, err := runwayBackend(ctx, MediaAdapterConfig{BaseURL: b.baseURL, APIKey: b.apiKey, Headers: b.headers, AllowLoopbackEndpoint: b.allowLoopbackEndpoint})
	if err != nil {
		return err
	}
	defer client.client.CloseIdleConnections()
	response, err := nativeMediaJSONRequest(ctx, client, http.MethodGet, "/v1/organization", nil)
	if err != nil {
		return err
	}
	defer func(cleanup func() error) { _ = cleanup() }(response.Body.Close)
	var out struct {
		Balance *int64 `json:"creditBalance"`
		Tier    *struct {
			MaxMonthly *int64         `json:"maxMonthlyCreditSpend"`
			Models     map[string]any `json:"models"`
		} `json:"tier"`
		Usage *struct {
			Models map[string]any `json:"models"`
		} `json:"usage"`
	}
	if err := DecodeResponseJSON(response, &out); err != nil {
		return err
	}
	if out.Balance == nil || *out.Balance < 0 || *out.Balance > 9007199254740991 || out.Tier == nil || out.Tier.MaxMonthly == nil || out.Tier.Models == nil || out.Usage == nil || out.Usage.Models == nil {
		return runwayInvalidOutput()
	}
	return nil
}

// DiscoverySpec declares the exact Catalog-owned live model discovery
// transport and path executed by Backend.ListModels.
type DiscoverySpec struct {
	Transport string
	Path      string
}

func (b *Backend) resolveDiscoverySpec() (DiscoverySpec, error) {
	if b == nil {
		return DiscoverySpec{}, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	transport := strings.ToLower(strings.TrimSpace(b.discoveryTransport))
	path := strings.TrimSpace(b.discoveryPath)
	if transport == "" || transport == "none" || path == "" {
		return DiscoverySpec{}, grpcerr.WithReasonCodeOptions(
			codes.Unimplemented,
			runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED,
			grpcerr.ReasonOptions{
				Message:    "provider does not support live model discovery",
				ActionHint: "use_snapshot_catalog_or_direct_model_id",
			},
		)
	}
	return DiscoverySpec{Transport: transport, Path: path}, nil
}

func joinDiscoveryEndpoint(baseURL, discoveryPath string) string {
	base := strings.TrimRight(strings.TrimSpace(baseURL), "/")
	path := strings.TrimSpace(discoveryPath)
	if base == "" {
		return ""
	}
	if path == "" {
		return base
	}
	if !strings.HasPrefix(path, "/") {
		path = "/" + path
	}
	if idx := strings.Index(path[1:], "/"); idx > 0 {
		prefix := path[:idx+1]
		if strings.HasSuffix(strings.ToLower(base), strings.ToLower(prefix)) {
			return base + path[len(prefix):]
		}
	}
	return base + path
}

// ListModels probes provider model discovery endpoints with bounded same-origin
// pagination (up to maxDiscoveryPages pages), strictly honoring the provider's
// Catalog-declared discovery transport and path.
func (b *Backend) ListModels(ctx context.Context) ([]ProbeModel, error) {
	if b == nil {
		return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	spec, err := b.resolveDiscoverySpec()
	if err != nil {
		return nil, err
	}
	switch spec.Transport {
	case "fireworks_models":
		return b.listFireworksModels(ctx, spec.Path)
	case "anthropic_models":
		return b.listAnthropicModelsPaginated(ctx, spec.Path)
	case "gemini_models":
		return b.listGeminiModelsPaginated(ctx, spec.Path)
	case "cohere_models":
		return b.listCohereModelsPaginated(ctx, spec.Path)
	case "openai_models":
		return b.listOpenAIModelsPaginated(ctx, spec.Path)
	default:
		return nil, grpcerr.WithReasonCodeOptions(
			codes.Unimplemented,
			runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED,
			grpcerr.ReasonOptions{
				Message:    "provider does not support live model discovery",
				ActionHint: "use_snapshot_catalog_or_direct_model_id",
			},
		)
	}
}

func appendDiscoveryQueryParam(baseEndpoint, paramName, paramValue string) (string, error) {
	parsed, err := url.Parse(strings.TrimSpace(baseEndpoint))
	if err != nil || parsed.Scheme == "" || parsed.Host == "" {
		return "", fmt.Errorf("invalid discovery endpoint URL")
	}
	q := parsed.Query()
	q.Set(paramName, paramValue)
	parsed.RawQuery = q.Encode()
	return parsed.String(), nil
}

func mergeProbeModels(dst []ProbeModel, seen map[string]struct{}, page []ProbeModel) []ProbeModel {
	for _, item := range page {
		id := strings.TrimSpace(item.ModelID)
		if id == "" {
			continue
		}
		if _, dup := seen[id]; dup {
			continue
		}
		seen[id] = struct{}{}
		dst = append(dst, item)
	}
	return dst
}

func (b *Backend) probeQianfanConnector(ctx context.Context) error {
	response, err := nativeMediaJSONRequest(ctx, b, http.MethodGet, resolveNativeV2Path(b.baseURL, "/models"), nil)
	if err != nil {
		return err
	}
	defer func(cleanup func() error) { _ = cleanup() }(response.Body.Close)
	var out struct {
		Data  *[]json.RawMessage `json:"data"`
		Error json.RawMessage    `json:"error"`
		Code  json.RawMessage    `json:"code"`
	}
	if err := DecodeResponseJSON(response, &out); err != nil {
		return err
	}
	if out.Data == nil || len(out.Error) > 0 && string(out.Error) != "null" || len(out.Code) > 0 && string(out.Code) != "null" {
		return grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	return nil
}

func geminiNativeModelsEndpoint(baseURL string, discoveryPath string) string {
	nativeBase := resolveGeminiNativeBaseURL(baseURL)
	if nativeBase == "" {
		return ""
	}
	path := strings.TrimSpace(discoveryPath)
	if path == "" {
		path = "/v1beta/models"
	}
	return joinDiscoveryEndpoint(nativeBase, path)
}

func (b *Backend) newGeminiNativeRequest(ctx context.Context, endpoint string) (*http.Request, error) {
	request, err := b.newRequest(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	request.Header.Del("Authorization")
	if key := strings.TrimSpace(b.apiKey); key != "" {
		request.Header.Set("x-goog-api-key", key)
	}
	return request, nil
}

func (b *Backend) isGeminiBackend() bool {
	if b == nil {
		return false
	}
	return normalizeProbeProviderToken(strings.TrimPrefix(strings.TrimSpace(b.Name), "cloud-")) == "gemini"
}

func (b *Backend) probeGeminiConnector(ctx context.Context) error {
	endpoint := geminiNativeModelsEndpoint(b.discoveryBaseURL(), "/v1beta/models")
	if endpoint == "" {
		return grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	request, err := b.newGeminiNativeRequest(ctx, endpoint)
	if err != nil {
		return err
	}
	response, err := b.do(request)
	if err != nil {
		return MapProviderRequestError(err)
	}
	defer func() { _ = response.Body.Close() }()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		_, mappedErr := providerHTTPErrorFromResponse(response, endpoint)
		return mappedErr
	}
	_, _ = io.Copy(io.Discard, response.Body)
	return nil
}

func (b *Backend) listGeminiModelsPaginated(ctx context.Context, discoveryPath string) ([]ProbeModel, error) {
	baseEndpoint := geminiNativeModelsEndpoint(b.discoveryBaseURL(), discoveryPath)
	if baseEndpoint == "" {
		return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	var all []ProbeModel
	seen := make(map[string]struct{})
	seenTokens := make(map[string]struct{})
	nextEndpoint := baseEndpoint
	for page := 0; page < maxDiscoveryPages; page++ {
		if err := validateDiscoverySameOriginURL(b.discoveryBaseURL(), nextEndpoint); err != nil {
			return nil, grpcerr.WrapWithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN, err, grpcerr.ReasonOptions{
				ActionHint: "check_provider_endpoint_or_connector_configuration",
				Message:    "live discovery URL must match the configured connector origin",
			})
		}
		request, err := b.newGeminiNativeRequest(ctx, nextEndpoint)
		if err != nil {
			return nil, err
		}
		response, err := b.doDiscovery(request)
		if err != nil {
			return nil, MapProviderRequestError(err)
		}
		if response.StatusCode >= 300 && response.StatusCode < 400 {
			_ = response.Body.Close()
			return nil, grpcerr.WithReasonCodeOptions(codes.PermissionDenied, runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN, grpcerr.ReasonOptions{
				ActionHint: "check_provider_endpoint_or_connector_configuration",
				Message:    "cross-host HTTP redirects are forbidden during live model discovery",
			})
		}
		var payload geminiModelsResponse
		decodeErr := DecodeResponseJSON(response, &payload)
		_ = response.Body.Close()
		if decodeErr != nil {
			return nil, decodeErr
		}
		all = mergeProbeModels(all, seen, mapGeminiProbeModels(payload))
		cursor := strings.TrimSpace(payload.NextPageTokenCamel)
		if cursor == "" {
			cursor = strings.TrimSpace(payload.NextPageToken)
		}
		if cursor == "" {
			break
		}
		if _, dup := seenTokens[cursor]; dup {
			break
		}
		seenTokens[cursor] = struct{}{}
		nextEndpoint, err = appendDiscoveryQueryParam(baseEndpoint, "pageToken", cursor)
		if err != nil {
			break
		}
	}
	return all, nil
}

func (b *Backend) listAnthropicModelsPaginated(ctx context.Context, discoveryPath string) ([]ProbeModel, error) {
	baseEndpoint := joinDiscoveryEndpoint(b.discoveryBaseURL(), discoveryPath)
	var all []ProbeModel
	seen := make(map[string]struct{})
	seenTokens := make(map[string]struct{})
	nextEndpoint := baseEndpoint
	for page := 0; page < maxDiscoveryPages; page++ {
		var payload anthropicModelsResponse
		if err := b.getJSONDiscoveryAbsolute(ctx, nextEndpoint, &payload); err != nil {
			return nil, err
		}
		all = mergeProbeModels(all, seen, mapAnthropicProbeModels(payload))
		cursor := strings.TrimSpace(payload.LastID)
		if !payload.HasMore || cursor == "" {
			break
		}
		if _, dup := seenTokens[cursor]; dup {
			break
		}
		seenTokens[cursor] = struct{}{}
		var err error
		nextEndpoint, err = appendDiscoveryQueryParam(baseEndpoint, "after_id", cursor)
		if err != nil {
			break
		}
	}
	return all, nil
}

func (b *Backend) listOpenAIModelsPaginated(ctx context.Context, discoveryPath string) ([]ProbeModel, error) {
	baseEndpoint := joinDiscoveryEndpoint(b.discoveryBaseURL(), discoveryPath)
	var all []ProbeModel
	seen := make(map[string]struct{})
	seenTokens := make(map[string]struct{})
	nextEndpoint := baseEndpoint
	for page := 0; page < maxDiscoveryPages; page++ {
		var payload openAIModelsResponse
		if err := b.getJSONDiscoveryAbsolute(ctx, nextEndpoint, &payload); err != nil {
			return nil, err
		}
		all = mergeProbeModels(all, seen, mapOpenAIProbeModels(payload))
		cursor := strings.TrimSpace(payload.LastID)
		if !payload.HasMore || cursor == "" {
			break
		}
		if _, dup := seenTokens[cursor]; dup {
			break
		}
		seenTokens[cursor] = struct{}{}
		var err error
		nextEndpoint, err = appendDiscoveryQueryParam(baseEndpoint, "after", cursor)
		if err != nil {
			break
		}
	}
	return all, nil
}

func (b *Backend) listCohereModelsPaginated(ctx context.Context, discoveryPath string) ([]ProbeModel, error) {
	baseEndpoint := joinDiscoveryEndpoint(b.discoveryBaseURL(), discoveryPath)
	var all []ProbeModel
	seen := make(map[string]struct{})
	seenTokens := make(map[string]struct{})
	nextEndpoint := baseEndpoint
	for page := 0; page < maxDiscoveryPages; page++ {
		var payload cohereModelsResponse
		if err := b.getJSONDiscoveryAbsolute(ctx, nextEndpoint, &payload); err != nil {
			return nil, err
		}
		all = mergeProbeModels(all, seen, mapCohereProbeModels(payload))
		cursor := strings.TrimSpace(payload.NextPageToken)
		if cursor == "" {
			break
		}
		if _, dup := seenTokens[cursor]; dup {
			break
		}
		seenTokens[cursor] = struct{}{}
		var err error
		nextEndpoint, err = appendDiscoveryQueryParam(baseEndpoint, "page_token", cursor)
		if err != nil {
			break
		}
	}
	return all, nil
}

func (b *Backend) listFireworksModels(ctx context.Context, discoveryPath string) ([]ProbeModel, error) {
	if b == nil {
		return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	modelsBaseURL, err := fireworksModelsBaseURL(b.discoveryBaseURL())
	if err != nil {
		return nil, fireworksModelDiscoveryError(err)
	}
	baseEndpoint := joinDiscoveryEndpoint(modelsBaseURL, discoveryPath)
	var all []ProbeModel
	seen := make(map[string]struct{})
	seenTokens := make(map[string]struct{})
	nextEndpoint := baseEndpoint
	for page := 0; page < maxDiscoveryPages; page++ {
		var payload fireworksModelsResponse
		if err := b.getJSONDiscoveryAbsolute(ctx, nextEndpoint, &payload); err != nil {
			return nil, err
		}
		all = mergeProbeModels(all, seen, mapFireworksProbeModels(payload))
		token := strings.TrimSpace(payload.NextPageToken)
		if token == "" {
			break
		}
		if _, dup := seenTokens[token]; dup {
			break
		}
		seenTokens[token] = struct{}{}
		nextEndpoint, err = appendDiscoveryQueryParam(baseEndpoint, "pageToken", token)
		if err != nil {
			break
		}
	}
	return all, nil
}

func (b *Backend) getJSONDiscoveryAbsolute(ctx context.Context, endpoint string, responseBody any) error {
	if err := validateDiscoverySameOriginURL(b.discoveryBaseURL(), endpoint); err != nil {
		return grpcerr.WrapWithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN, err, grpcerr.ReasonOptions{
			ActionHint: "check_provider_endpoint_or_connector_configuration",
			Message:    "live discovery URL must match the configured connector origin",
		})
	}
	request, err := b.newRequest(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return err
	}
	response, err := b.doDiscovery(request)
	if err != nil {
		return MapProviderRequestError(err)
	}
	defer func() { _ = response.Body.Close() }()
	if response.StatusCode >= 300 && response.StatusCode < 400 {
		return grpcerr.WithReasonCodeOptions(codes.PermissionDenied, runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN, grpcerr.ReasonOptions{
			ActionHint: "check_provider_endpoint_or_connector_configuration",
			Message:    "cross-host HTTP redirects are forbidden during live model discovery",
		})
	}
	return DecodeResponseJSON(response, responseBody)
}

func (b *Backend) doDiscovery(request *http.Request) (*http.Response, error) {
	if b == nil || b.client == nil {
		return nil, fmt.Errorf("backend http client is unavailable")
	}
	client := httpClientWithOutboundGate(request.Context(), b.client)
	baseCheck := client.CheckRedirect
	client.CheckRedirect = func(next *http.Request, via []*http.Request) error {
		if len(via) > 0 && !sameOriginURL(via[0].URL, next.URL) {
			return http.ErrUseLastResponse
		}
		if len(via) >= 5 {
			return http.ErrUseLastResponse
		}
		if baseCheck != nil {
			return baseCheck(next, via)
		}
		return nil
	}
	return client.Do(request)
}

func validateDiscoverySameOriginURL(baseRaw, candidateRaw string) error {
	baseURL, err := url.Parse(strings.TrimSpace(baseRaw))
	if err != nil || baseURL.Scheme == "" || baseURL.Host == "" {
		return fmt.Errorf("invalid base URL")
	}
	candidateURL, err := url.Parse(strings.TrimSpace(candidateRaw))
	if err != nil || candidateURL.Scheme == "" || candidateURL.Host == "" {
		return fmt.Errorf("invalid candidate URL")
	}
	if !sameOriginURL(baseURL, candidateURL) {
		return fmt.Errorf("origin mismatch: %s vs %s", baseURL.Host, candidateURL.Host)
	}
	return nil
}

func sameOriginURL(a, b *url.URL) bool {
	if a == nil || b == nil {
		return false
	}
	return strings.EqualFold(a.Scheme, b.Scheme) && strings.EqualFold(a.Host, b.Host)
}

func fireworksModelDiscoveryError(err error) error {
	return grpcerr.WrapWithReasonCode(
		codes.Unavailable,
		runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE,
		err,
		grpcerr.ReasonOptions{
			ActionHint: "check_provider_endpoint_or_connector_configuration",
			Message:    "Fireworks model discovery endpoint is invalid",
		},
	)
}

func fireworksModelsBaseURL(baseURL string) (string, error) {
	parsed, err := url.Parse(strings.TrimSpace(baseURL))
	if err != nil {
		return "", fmt.Errorf("parse fireworks base url: %w", err)
	}
	if parsed.Scheme == "" || parsed.Host == "" {
		return "", fmt.Errorf("fireworks base url must include scheme and host")
	}
	return parsed.Scheme + "://" + parsed.Host, nil
}

func mapOpenAIProbeModels(payload openAIModelsResponse) []ProbeModel {
	out := make([]ProbeModel, 0, len(payload.Data))
	seen := make(map[string]struct{}, len(payload.Data))
	for _, item := range payload.Data {
		modelID := strings.TrimSpace(item.ID)
		if modelID == "" {
			continue
		}
		if _, exists := seen[modelID]; exists {
			continue
		}
		seen[modelID] = struct{}{}
		modelLabel := strings.TrimSpace(item.DisplayName)
		if modelLabel == "" {
			modelLabel = strings.TrimSpace(item.Name)
		}
		if modelLabel == "" {
			modelLabel = modelID
		}
		var ctxWindow *uint64
		if item.ContextLength > 0 {
			v := item.ContextLength
			ctxWindow = &v
		}
		out = append(out, ProbeModel{
			ModelID:      modelID,
			ModelLabel:   modelLabel,
			Available:    true,
			Capabilities: inferOpenAICompatibleProbeCapabilities(item),
			CapabilitiesDeclared: item.Architecture != nil && (item.Architecture.InputModalities != nil ||
				item.Architecture.OutputModalities != nil || strings.TrimSpace(item.Architecture.Modality) != ""),
			ContextWindowTokens: ctxWindow,
		})
	}
	return out
}

func mapCohereProbeModels(payload cohereModelsResponse) []ProbeModel {
	out := make([]ProbeModel, 0, len(payload.Models))
	seen := make(map[string]struct{}, len(payload.Models))
	for _, item := range payload.Models {
		modelID := strings.TrimSpace(item.Name)
		if modelID == "" {
			continue
		}
		if _, exists := seen[modelID]; exists {
			continue
		}
		seen[modelID] = struct{}{}
		label := strings.TrimSpace(item.DisplayName)
		if label == "" {
			label = modelID
		}
		var ctxWindow *uint64
		if item.ContextLength > 0 {
			v := item.ContextLength
			ctxWindow = &v
		}
		var caps []string
		for _, endpoint := range item.Endpoints {
			switch endpoint {
			case "chat":
				caps = append(caps, "text.generate")
			case "embed":
				caps = append(caps, "text.embed")
			case "rerank":
				caps = append(caps, "text.rerank")
			}
		}
		out = append(out, ProbeModel{
			ModelID:              modelID,
			ModelLabel:           label,
			Available:            true,
			CapabilitiesDeclared: item.Endpoints != nil,
			Capabilities:         caps,
			ContextWindowTokens:  ctxWindow,
		})
	}
	return out
}

func mapGeminiProbeModels(payload geminiModelsResponse) []ProbeModel {
	out := make([]ProbeModel, 0, len(payload.Models))
	seen := make(map[string]struct{}, len(payload.Models))
	for _, item := range payload.Models {
		modelID := strings.TrimPrefix(strings.TrimSpace(item.Name), "models/")
		if modelID == "" {
			continue
		}
		if _, exists := seen[modelID]; exists {
			continue
		}
		seen[modelID] = struct{}{}
		label := strings.TrimSpace(item.DisplayName)
		if label == "" {
			label = modelID
		}
		var ctxWindow *uint64
		if item.InputTokenLimit > 0 {
			v := item.InputTokenLimit
			ctxWindow = &v
		} else if item.ContextLength > 0 {
			v := item.ContextLength
			ctxWindow = &v
		}
		out = append(out, ProbeModel{
			ModelID:              modelID,
			ModelLabel:           label,
			Available:            true,
			Capabilities:         inferGeminiProbeCapabilities(item.Supported),
			CapabilitiesDeclared: item.Supported != nil,
			ContextWindowTokens:  ctxWindow,
		})
	}
	return out
}

func inferGeminiProbeCapabilities(methods []string) []string {
	if len(methods) == 0 {
		return nil
	}
	capabilities := map[string]struct{}{}
	for _, raw := range methods {
		switch strings.ToLower(strings.TrimSpace(raw)) {
		case "embedcontent", "batchembedcontents", "embedtext":
			capabilities["text.embed"] = struct{}{}
		case "generatecontent", "streamgeneratecontent", "generatemessage", "generatetext":
			capabilities["text.generate"] = struct{}{}
		case "predict":
			capabilities["image.generate"] = struct{}{}
		case "predictlongrunning":
			capabilities["video.generate"] = struct{}{}
		case "bidigeneratecontent":
			capabilities["realtime.interact"] = struct{}{}
		}
	}
	if len(capabilities) == 0 {
		return nil
	}
	out := make([]string, 0, len(capabilities))
	for capability := range capabilities {
		out = append(out, capability)
	}
	sort.Strings(out)
	return out
}

func mapFireworksProbeModels(payload fireworksModelsResponse) []ProbeModel {
	out := make([]ProbeModel, 0, len(payload.Models))
	seen := make(map[string]struct{}, len(payload.Models))
	for _, item := range payload.Models {
		modelID := strings.TrimSpace(item.Name)
		if modelID == "" {
			continue
		}
		if _, exists := seen[modelID]; exists {
			continue
		}
		seen[modelID] = struct{}{}
		label := strings.TrimSpace(item.DisplayName)
		if label == "" {
			label = modelID
		}
		out = append(out, ProbeModel{
			ModelID:              modelID,
			ModelLabel:           label,
			Available:            fireworksModelAvailable(item),
			Capabilities:         inferFireworksProbeCapabilities(item),
			CapabilitiesDeclared: strings.TrimSpace(item.BaseModelDetails.ModelType) != "",
		})
	}
	return out
}

func mapAnthropicProbeModels(payload anthropicModelsResponse) []ProbeModel {
	out := make([]ProbeModel, 0, len(payload.Data))
	seen := make(map[string]struct{}, len(payload.Data))
	for _, item := range payload.Data {
		modelID := strings.TrimSpace(item.ID)
		if modelID == "" {
			continue
		}
		if _, exists := seen[modelID]; exists {
			continue
		}
		seen[modelID] = struct{}{}
		label := strings.TrimSpace(item.DisplayName)
		if label == "" {
			label = modelID
		}
		out = append(out, ProbeModel{
			Reasoning:  item.Capabilities.reasoningControls(),
			ModelID:    modelID,
			ModelLabel: label,
			Available:  true,
		})
	}
	return out
}

func fireworksModelAvailable(item fireworksModelRecord) bool {
	state := strings.TrimSpace(strings.ToUpper(item.State))
	switch state {
	case "", "STATE_UNSPECIFIED", "READY", "ACTIVE":
		return true
	case "DELETING", "DELETED", "FAILED":
		return false
	default:
		return strings.TrimSpace(strings.ToUpper(item.Status.Code)) == "OK"
	}
}

func inferFireworksProbeCapabilities(item fireworksModelRecord) []string {
	modelType := strings.ToLower(strings.TrimSpace(item.BaseModelDetails.ModelType))
	if modelType == "" || strings.Contains(modelType, "embedding") || strings.Contains(modelType, "rerank") {
		return nil
	}
	return []string{"text.generate"}
}

func inferOpenAICompatibleProbeCapabilities(item openAIModelRecord) []string {
	inputs := normalizeProbeModalities(nil)
	outputs := normalizeProbeModalities(nil)
	if item.Architecture != nil {
		inputs = normalizeProbeModalities(item.Architecture.InputModalities)
		outputs = normalizeProbeModalities(item.Architecture.OutputModalities)
		if len(inputs) == 0 || len(outputs) == 0 {
			modalityInputs, modalityOutputs := parseArchitectureModality(item.Architecture.Modality)
			if len(inputs) == 0 {
				inputs = modalityInputs
			}
			if len(outputs) == 0 {
				outputs = modalityOutputs
			}
		}
	}

	capabilities := map[string]struct{}{}
	hasInput := func(target string) bool {
		_, ok := inputs[target]
		return ok
	}
	hasOutput := func(target string) bool {
		_, ok := outputs[target]
		return ok
	}

	if hasOutput("embeddings") {
		capabilities["text.embed"] = struct{}{}
	}
	if hasOutput("image") {
		capabilities["image.generate"] = struct{}{}
	}
	if hasOutput("video") {
		capabilities["video.generate"] = struct{}{}
	}
	if hasOutput("audio") {
		capabilities["audio.synthesize"] = struct{}{}
	}
	if hasOutput("text") {
		if hasInput("audio") && !hasInput("text") && !hasInput("image") && !hasInput("video") {
			capabilities["audio.transcribe"] = struct{}{}
		} else {
			capabilities["text.generate"] = struct{}{}
		}
	}

	out := make([]string, 0, len(capabilities))
	for capability := range capabilities {
		out = append(out, capability)
	}
	sort.Strings(out)
	return out
}

func parseArchitectureModality(value string) (map[string]struct{}, map[string]struct{}) {
	parts := strings.SplitN(strings.TrimSpace(strings.ToLower(value)), "->", 2)
	if len(parts) != 2 {
		return normalizeProbeModalities(nil), normalizeProbeModalities(nil)
	}
	return parseModalitySide(parts[0]), parseModalitySide(parts[1])
}

func parseModalitySide(value string) map[string]struct{} {
	fields := strings.FieldsFunc(strings.TrimSpace(strings.ToLower(value)), func(r rune) bool {
		switch r {
		case '+', ',', '/', ' ':
			return true
		default:
			return false
		}
	})
	return normalizeProbeModalities(fields)
}

func normalizeProbeModalities(values []string) map[string]struct{} {
	out := make(map[string]struct{}, len(values))
	for _, value := range values {
		normalized := strings.TrimSpace(strings.ToLower(value))
		if normalized == "" {
			continue
		}
		switch normalized {
		case "embedding":
			normalized = "embeddings"
		case "speech":
			normalized = "audio"
		}
		out[normalized] = struct{}{}
	}
	return out
}

func shouldRetryModelListPath(err error) bool {
	st, ok := status.FromError(err)
	if !ok {
		return false
	}
	switch st.Code() {
	case codes.NotFound, codes.Unimplemented:
		return true
	default:
		return false
	}
}
