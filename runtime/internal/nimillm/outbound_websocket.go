package nimillm

import (
	"context"
	"net"
	"sync"
	"syscall"

	"github.com/nimiplatform/nimi/runtime/internal/endpointsec"
	"golang.org/x/net/websocket"
)

// A finite WebSocket exchange is one admitted transport invocation, like a
// streamed HTTP request. Guard each socket handoff before connect; never hold
// account/Connector locks through its handshake, frames or response wait.
// The caller owns raw transport closure: websocket.Conn.Close writes a close
// frame and can wait behind a blocked writer even after context cancellation.
// @nimi-authority: rule.nimi.runtime.service-operations.scenario-job-execution-scope
func dialProviderWebSocket(ctx context.Context, config *websocket.Config, allowLoopback bool) (*websocket.Conn, net.Conn, error) {
	var proxyResolver *endpointsec.ProxyResolver
	if outbound := resolvePooledOutboundTransport(ctx, allowLoopback); outbound != nil {
		proxyResolver = outbound.ProxyResolver()
	}
	gate, ok := ctx.Value(outboundGateKey{}).(OutboundGate)
	if !ok || gate == nil {
		return endpointsec.DialWebSocketWithProxy(ctx, config, allowLoopback, proxyResolver)
	}
	copyConfig := *config
	dialer := net.Dialer{}
	if config.Dialer != nil {
		dialer = *config.Dialer
	}
	priorContext, prior := dialer.ControlContext, dialer.Control
	var admissionMu sync.Mutex
	var admissionErr error
	dialer.ControlContext = func(inner context.Context, network, address string, raw syscall.RawConn) error {
		err := gate(inner, func() error {
			if priorContext != nil {
				return priorContext(inner, network, address, raw)
			}
			if prior != nil {
				return prior(network, address, raw)
			}
			return nil
		})
		if err != nil {
			admissionMu.Lock()
			admissionErr = err
			admissionMu.Unlock()
		}
		return err
	}
	copyConfig.Dialer = &dialer
	conn, transport, err := endpointsec.DialWebSocketWithProxy(ctx, &copyConfig, allowLoopback, proxyResolver)
	admissionMu.Lock()
	defer admissionMu.Unlock()
	if err != nil && admissionErr != nil {
		return nil, nil, admissionErr
	}
	return conn, transport, err
}
