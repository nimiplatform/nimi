package nimillm

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
)

func cloneHeaderMap(headers map[string]string) map[string]string {
	if len(headers) == 0 {
		return nil
	}
	cloned := make(map[string]string, len(headers))
	for key, value := range headers {
		headerName := strings.TrimSpace(key)
		headerValue := strings.TrimSpace(value)
		if headerName == "" || headerValue == "" {
			continue
		}
		cloned[headerName] = headerValue
	}
	if len(cloned) == 0 {
		return nil
	}
	return cloned
}

func mubertHeaders(cfg MediaAdapterConfig) map[string]string {
	headers := cloneHeaderMap(cfg.Headers)
	if headers == nil {
		headers = map[string]string{}
	}
	customer, token := "", ""
	for k, v := range headers {
		switch {
		case strings.EqualFold(k, "customer-id"):
			if customer != "" && customer != v {
				return nil
			}
			customer = v
			delete(headers, k)
		case strings.EqualFold(k, "access-token"):
			if token != "" && token != v {
				return nil
			}
			token = v
			delete(headers, k)
		}
	}
	if customer == "" && token != "" || customer != "" && token == "" {
		return nil
	}
	if raw := strings.TrimSpace(cfg.APIKey); raw != "" {
		pair := strings.SplitN(raw, "::", 2)
		if len(pair) != 2 {
			return nil
		}
		a, b := strings.TrimSpace(pair[0]), strings.TrimSpace(pair[1])
		if customer != "" && (customer != a || token != b) {
			return nil
		}
		customer, token = a, b
	}
	if strings.TrimSpace(customer) == "" || strings.TrimSpace(token) == "" || strings.ContainsAny(customer+token, "\r\n") {
		return nil
	}
	headers["customer-id"], headers["access-token"] = customer, token
	return headers
}

const mubertCredentialFormatMessage = "Mubert requires an end-customer credential pair: enter customer-id::access-token in the API key field"

func mubertAuthError() error {
	return grpcerr.WithReasonCodeOptions(codes.FailedPrecondition, runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED, grpcerr.ReasonOptions{Message: mubertCredentialFormatMessage, ActionHint: "provide_mubert_customer_id_and_access_token"})
}
func mubertBackend(ctx context.Context, cfg MediaAdapterConfig) (*Backend, error) {
	headers := mubertHeaders(cfg)
	if headers == nil {
		return nil, mubertAuthError()
	}
	base := strings.TrimRight(strings.TrimSpace(cfg.BaseURL), "/")
	outbound := resolvePooledOutboundTransport(ctx, cfg.AllowLoopbackEndpoint)
	if err := validateProviderEndpointWithOutbound(ctx, base, cfg.AllowLoopbackEndpoint, outbound); err != nil {
		return nil, err
	}
	origin, err := url.Parse(base)
	if err != nil || origin.Host == "" {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN)
	}
	transport := &securedHTTPTransport{
		origin:        origin,
		allowLoopback: cfg.AllowLoopbackEndpoint,
		outbound:      outbound,
		ownedOutbound: false,
	}
	b := newBackend("cloud-mubert", base, "", headers, defaultHTTPTimeout, transport, true, cfg.AllowLoopbackEndpoint)
	if b == nil {
		return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	b.baseURL = base
	b.client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return b, nil
}
func mubertRequest(ctx context.Context, b *Backend, method, path string, body any) (*http.Response, error) {
	var data []byte
	var err error
	if body != nil {
		data, err = json.Marshal(body)
		if err != nil {
			return nil, err
		}
	}
	req, err := b.newRequest(ctx, method, b.baseURL+path, bytes.NewReader(data))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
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
func validMubertID(id string) bool {
	if len(id) == 0 || len(id) > 256 {
		return false
	}
	for _, c := range id {
		if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '-' || c == '_') {
			return false
		}
	}
	return true
}

type mubertGeneration struct {
	ID     string `json:"session_id"`
	Format string `json:"format"`
	Status string `json:"status"`
	URL    string `json:"url"`
}
type mubertTrackEnvelope struct {
	Data *struct {
		ID          string             `json:"id"`
		Generations []mubertGeneration `json:"generations"`
	} `json:"data"`
}

func mubertOutputError() error {
	return grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
}

func (p *CloudProvider) probeMubertConnector(ctx context.Context, endpoint, key string, headers map[string]string) error {
	b, err := mubertBackend(ctx, MediaAdapterConfig{BaseURL: endpoint, APIKey: key, Headers: headers, AllowLoopbackEndpoint: p.allowLoopbackEndpoint})
	if err != nil {
		return err
	}
	defer b.client.CloseIdleConnections()
	response, err := mubertRequest(ctx, b, http.MethodGet, "/public/playlists", nil)
	if err != nil {
		return err
	}
	defer func(cleanup func() error) { _ = cleanup() }(response.Body.Close)
	var out struct {
		Data *[]json.RawMessage `json:"data"`
	}
	if err := DecodeResponseJSON(response, &out); err != nil {
		return err
	}
	if out.Data == nil {
		return mubertOutputError()
	}
	return nil
}
