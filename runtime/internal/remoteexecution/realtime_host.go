package remoteexecution

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"

	"github.com/gorilla/websocket"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	aicatalog "github.com/nimiplatform/nimi/runtime/internal/aicatalog"
	"github.com/nimiplatform/nimi/runtime/internal/endpointsec"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"google.golang.org/grpc/codes"
)

type RealtimeSession interface {
	Send(context.Context, []byte) error
	Events() <-chan []byte
	Errors() <-chan error
	Close() error
}

// RealtimeDial connects one already planned provider handshake. Implementations
// receive the final HTTP headers, never a stored Connector credential payload.
type RealtimeDial func(context.Context, string, http.Header) (RealtimeSession, error)

type OpenedRealtimeSession struct {
	Session    RealtimeSession
	Codec      nimillm.RealtimeCodec
	Resolution connector.CloudTargetResolution
}

// OpenAccountRealtimeSession captures the authorized Connector and its credential in one
// snapshot. Only the transport sees the credential, for the duration of the handshake.
func (h *ProviderRealtimeHost) OpenAccountRealtimeSession(ctx context.Context, catalog *aicatalog.Resolver,
	accountID, connectorRef string, model *runtimev1.CloudModelTarget, req *nimillm.RealtimeSessionRequest,
) (*OpenedRealtimeSession, error) {
	resolution, payload, err := connector.ResolveAccountCloudTargetWithRealtimeCredential(h.connectors, catalog, accountID, aicapabilities.RealtimeInteract, connectorRef, model)
	if err != nil {
		return nil, err
	}
	defer clear(payload)
	providerID, modelID, wireDialect := resolution.Target.GetProvider(), resolution.Target.GetModelId(), resolution.Target.GetWireDialect()
	dialect, err := connector.CloudDialectRegistry().ResolveRealtime(wireDialect)
	if err != nil || dialect == nil {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	}
	target := nimillm.DialectTarget{
		Provider:          providerID,
		ModelID:           modelID,
		ProviderBindingID: resolution.ProviderBindingID(),
		Endpoint:          resolution.Record.Endpoint,
		AllowLoopback:     h.allowLoopback,
		ConnectorID:       resolution.Record.ConnectorID,
		Quirks:            connector.DialectQuirksForTarget(providerID, wireDialect, modelID, resolution.CatalogModel),
	}
	req.InputAudio, err = nimillm.NegotiateRealtimeInputAudio(wireDialect, target, req.InputAudio)
	if err != nil {
		return nil, err
	}
	session, codec, err := h.openDialect(ctx, resolution.Record, payload, target, dialect, req)
	if err != nil {
		return nil, err
	}
	return &OpenedRealtimeSession{Session: session, Codec: codec, Resolution: resolution}, nil
}

// realtimeAllowedAPIKeyHeaders defines the strict host allowlist for non-Bearer
// API key header names constructed by ProviderRealtimeHost (v2.1 §5.6).
var realtimeAllowedAPIKeyHeaders = map[string]string{
	"x-goog-api-key": "x-goog-api-key",
	"api-key":        "api-key",
}

// realtimeAllowedForwardHeaders defines the strict host allowlist of non-secret
// protocol and tenant routing headers permitted on outbound WebSocket handshakes.
// Auth, Cookie, Host, Upgrade, Connection, and Sec-WebSocket-Key/Version are
// never forwarded from untrusted maps.
var realtimeAllowedForwardHeaders = map[string]string{
	"openai-beta":                "OpenAI-Beta",
	"openai-organization":        "OpenAI-Organization",
	"openai-project":             "OpenAI-Project",
	"x-dashscope-workspace":      "X-DashScope-WorkSpace",
	"x-dashscope-datainspection": "X-DashScope-DataInspection",
	"sec-websocket-protocol":     "Sec-WebSocket-Protocol",
	"user-agent":                 "User-Agent",
}

func buildAllowlistedRealtimeHeaders(
	dialectID string,
	requestedAPIKeyHeader string,
	credential connector.ResolvedCredential,
	planHeaders http.Header,
) (http.Header, error) {
	apiKey := strings.TrimSpace(credential.APIKey)
	if apiKey == "" {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONNECTOR_CREDENTIAL_MISSING)
	}
	headers := make(http.Header)

	// Select auth header strictly from the host allowlist based on dialect / transport contract.
	keyHdr := strings.ToLower(strings.TrimSpace(requestedAPIKeyHeader))
	if keyHdr == "" && strings.EqualFold(strings.TrimSpace(dialectID), nimillm.DialectGeminiBidiWS) {
		keyHdr = "x-goog-api-key"
	}
	if keyHdr != "" {
		canonical, allowed := realtimeAllowedAPIKeyHeaders[keyHdr]
		if !allowed {
			return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN)
		}
		headers.Set(canonical, apiKey)
	} else {
		headers.Set("Authorization", "Bearer "+apiKey)
	}

	// Copy only explicitly allowlisted non-secret protocol/workspace headers.
	for key, values := range planHeaders {
		canonical, allowed := realtimeAllowedForwardHeaders[strings.ToLower(strings.TrimSpace(key))]
		if !allowed {
			continue
		}
		for _, v := range values {
			if trimmed := strings.TrimSpace(v); trimmed != "" {
				headers.Add(canonical, trimmed)
			}
		}
	}

	return headers, nil
}

type ProviderRealtimeHost struct {
	Dial          RealtimeDial
	connectors    *connector.ConnectorStore
	allowLoopback bool
	proxyResolver *endpointsec.ProxyResolver
}

func NewProviderRealtimeHost(connectors *connector.ConnectorStore, allowLoopback bool) *ProviderRealtimeHost {
	host := &ProviderRealtimeHost{connectors: connectors, allowLoopback: allowLoopback}
	host.Dial = host.dialWebSocket
	return host
}

// WithProxyResolver configures an explicit ProxyResolver for outbound
// Realtime WebSocket dials. When unset, DialServerWebSocketWithProxy falls
// back to the runtime's default proxy configuration.
func (h *ProviderRealtimeHost) WithProxyResolver(resolver *endpointsec.ProxyResolver) *ProviderRealtimeHost {
	if h != nil {
		h.proxyResolver = resolver
	}
	return h
}

// @nimi-authority: rule.nimi.runtime.ai-provider.r114
// openDialect connects an L2 RealtimeDialect (openai.realtime_ws, openai.live_ws,
// dashscope.realtime_38_ws, gemini.bidi_ws) using the captured Connector origin
// and strictly allowlisted host-constructed auth headers. Raw credentials are
// never passed into dialect.BuildConnectPlan or dialect.NewSessionCodec.
func (h *ProviderRealtimeHost) openDialect(
	ctx context.Context,
	record connector.ConnectorRecord,
	secretPayload []byte,
	target nimillm.DialectTarget,
	dialect nimillm.RealtimeDialect,
	req *nimillm.RealtimeSessionRequest,
) (RealtimeSession, nimillm.RealtimeCodec, error) {
	credential, err := connector.ResolveCredential(record, string(secretPayload))
	if err != nil {
		return nil, nil, err
	}
	defer func() { credential.APIKey = "" }()
	if strings.TrimSpace(credential.APIKey) == "" {
		return nil, nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONNECTOR_CREDENTIAL_MISSING)
	}

	plan, err := dialect.BuildConnectPlan(ctx, target, req)
	if err != nil {
		return nil, nil, err
	}
	if plan == nil {
		return nil, nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	apiKeyHdr := ""
	if target.Quirks != nil {
		apiKeyHdr = strings.TrimSpace(target.Quirks.APIKeyHeader)
	}
	transport := nimillm.RealtimeTransport{
		BasePaths:    plan.BasePaths,
		Path:         plan.Path,
		ModelQuery:   plan.ModelQuery,
		APIKeyHeader: apiKeyHdr,
		Headers:      plan.Headers,
		Subprotocols: plan.Subprotocols,
	}
	wireModel := target.ModelID
	if b := target.ProviderBindingID; b != "" {
		wireModel = b
	}
	endpoint, err := materializeRealtimeEndpoint(record.Endpoint, transport, wireModel)
	if err != nil {
		return nil, nil, grpcerr.WrapWithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN, err, grpcerr.ReasonOptions{})
	}
	headers, err := buildAllowlistedRealtimeHeaders(dialect.ID(), apiKeyHdr, credential, plan.Headers)
	if err != nil {
		return nil, nil, err
	}
	defer clear(headers)
	if len(plan.Subprotocols) > 0 && headers.Get("Sec-WebSocket-Protocol") == "" {
		headers.Set("Sec-WebSocket-Protocol", strings.Join(plan.Subprotocols, ", "))
	}
	codec, err := dialect.NewSessionCodec(target, req)
	if err != nil {
		return nil, nil, err
	}

	session, err := h.Dial(ctx, endpoint, headers)
	if err != nil {
		codec.Close()
		var handshake *endpointsec.WebSocketHandshakeError
		if errors.As(err, &handshake) {
			slog.Warn("provider realtime handshake rejected", "provider", target.Provider, "dialect", dialect.ID(), "status", handshake.StatusCode, "via_proxy", handshake.ViaProxy)
		}
		return nil, nil, normalizeRealtimeDialError(err)
	}
	return session, codec, nil
}

func (h *ProviderRealtimeHost) dialWebSocket(ctx context.Context, endpoint string, headers http.Header) (RealtimeSession, error) {
	conn, transportConn, err := endpointsec.DialServerWebSocketWithProxy(ctx, endpoint, headers, h.allowLoopback, h.proxyResolver)
	if err != nil {
		return nil, err
	}
	session := &providerRealtimeSession{
		conn: conn, transport: transportConn, events: make(chan []byte, 64), errors: make(chan error, 1), done: make(chan struct{}),
	}
	go session.readLoop()
	return session, nil
}

// @nimi-authority: rule.nimi.runtime.ai-provider.realtime-connection-endpoint
func materializeRealtimeEndpoint(base string, transport nimillm.RealtimeTransport, model string) (string, error) {
	parsed, err := url.Parse(strings.TrimSpace(base))
	if err != nil || parsed.Scheme != "https" || parsed.Host == "" || parsed.User != nil || parsed.Fragment != "" {
		return "", fmt.Errorf("captured Realtime connection endpoint is invalid")
	}
	parsed.Scheme = "wss"
	// Preserve a custom proxy prefix and captured origin, including workspace
	// or region. Replace only a Driver-declared current service base.
	basePath := strings.TrimRight(parsed.EscapedPath(), "/")
	matched := ""
	for _, candidate := range transport.BasePaths {
		if len(candidate) > len(matched) && strings.HasSuffix(basePath, candidate) {
			matched = candidate
		}
	}
	basePath = strings.TrimSuffix(basePath, matched)
	parsed.RawPath = basePath + transport.Path
	parsed.Path, err = url.PathUnescape(parsed.RawPath)
	if err != nil {
		return "", fmt.Errorf("materialize Realtime protocol path: %w", err)
	}
	return realtimeProviderURL(parsed.String(), model, transport.ModelQuery)
}

func realtimeProviderURL(endpoint string, model string, modelQuery bool) (string, error) {
	parsed, err := url.Parse(strings.TrimSpace(endpoint))
	if err != nil || parsed.Scheme != "wss" || parsed.Host == "" || parsed.User != nil || parsed.Fragment != "" || parsed.RawFragment != "" {
		return "", fmt.Errorf("Realtime Driver endpoint is invalid")
	}
	if strings.TrimSpace(model) == "" || strings.TrimSpace(model) != model {
		return "", fmt.Errorf("Realtime Driver model identity is invalid")
	}
	if modelQuery {
		query := parsed.Query()
		query.Set("model", model)
		parsed.RawQuery = query.Encode()
	}
	return parsed.String(), nil
}

func normalizeRealtimeDialError(err error) error {
	if err == nil {
		return nil
	}
	var handshake *endpointsec.WebSocketHandshakeError
	if errors.As(err, &handshake) {
		return nimillm.MapProviderHTTPError(handshake.StatusCode, nil)
	}
	if errors.Is(err, endpointsec.ErrWebSocketEndpoint) {
		return grpcerr.WrapWithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN, err, grpcerr.ReasonOptions{})
	}
	return grpcerr.WrapWithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE, err, grpcerr.ReasonOptions{})
}

// RealtimeTransportFailureClass omits URLs, connection addresses and the
// peer-controlled free text carried by WebSocket close frames.
func RealtimeTransportFailureClass(err error) string {
	if phase := endpointsec.WebSocketFailurePhase(err); phase != "" {
		class := nimillm.ProviderRequestFailureClass(err)
		if class == "other" || class == "tls" && strings.HasSuffix(phase, "tls") {
			return phase
		}
		return phase + "-" + class
	}
	var closed *websocket.CloseError
	switch {
	case errors.As(err, &closed):
		return fmt.Sprintf("websocket-close-%d", closed.Code)
	case errors.Is(err, websocket.ErrBadHandshake):
		return "websocket-handshake"
	case errors.Is(err, websocket.ErrCloseSent):
		return "websocket-close-sent"
	case errors.Is(err, net.ErrClosed):
		return "network-closed"
	case errors.Is(err, io.ErrClosedPipe):
		return "closed-pipe"
	case errors.Is(err, endpointsec.ErrDNSResolution):
		return "dns"
	default:
		return nimillm.ProviderRequestFailureClass(err)
	}
}

type providerRealtimeSession struct {
	conn      *websocket.Conn
	transport net.Conn
	writeMu   sync.Mutex
	closeOnce sync.Once
	events    chan []byte
	errors    chan error
	done      chan struct{}
}

// @nimi-authority: rule.nimi.runtime.ai-provider.r116
func (s *providerRealtimeSession) Send(ctx context.Context, payload []byte) error {
	if s == nil || s.conn == nil || len(payload) == 0 {
		return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_REALTIME_SESSION_CLOSED)
	}
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-s.done:
		return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_REALTIME_SESSION_CLOSED)
	default:
	}
	// Cancellation must close the physical transport, not wait for the frame
	// writer's mutex through websocket.Close.
	stop := context.AfterFunc(ctx, func() { _ = s.Close() })
	defer stop()
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-s.done:
		return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_REALTIME_SESSION_CLOSED)
	default:
	}
	err := s.conn.WriteMessage(websocket.TextMessage, payload)
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if err != nil {
		return grpcerr.WrapWithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE, err, grpcerr.ReasonOptions{})
	}
	return nil
}

func (s *providerRealtimeSession) Events() <-chan []byte { return s.events }
func (s *providerRealtimeSession) Errors() <-chan error  { return s.errors }

func (s *providerRealtimeSession) Close() error {
	if s == nil {
		return nil
	}
	var closeErr error
	s.closeOnce.Do(func() {
		close(s.done)
		if s.transport != nil {
			closeErr = s.transport.Close()
		}
	})
	return closeErr
}

func (s *providerRealtimeSession) readLoop() {
	defer close(s.events)
	defer close(s.errors)
	reported := false
	report := func(cause error) {
		if reported {
			return
		}
		select {
		case <-s.done:
			return
		default:
		}
		select {
		case s.errors <- cause:
			reported = true
		default:
		}
	}
	// The native close acknowledgement can make a concurrent opening write
	// fail before ReadMessage returns. Queue the code after any prior frames
	// and before acknowledging, without retaining the peer's free text.
	acknowledge := s.conn.CloseHandler()
	s.conn.SetCloseHandler(func(code int, text string) error {
		report(&websocket.CloseError{Code: code})
		return acknowledge(code, text)
	})
	for {
		_, payload, err := s.conn.ReadMessage()
		if err != nil {
			report(err)
			_ = s.Close()
			return
		}
		copied := append([]byte(nil), payload...)
		select {
		case s.events <- copied:
		case <-s.done:
			return
		default:
			report(fmt.Errorf("Realtime provider event buffer is full"))
			_ = s.Close()
			return
		}
	}
}
