package remoteaccess

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"github.com/nimiplatform/nimi/runtime/internal/tunnelpath"
	"io"
	"net/url"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode"
	"unicode/utf8"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappkernel"
	"github.com/nimiplatform/nimi/runtime/internal/protectedlocal"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"github.com/pion/webrtc/v4"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"
)

const (
	defaultWakeRequestTimeout = 15 * time.Second
	maxTunnelFrameBytes       = 1 << 20
	maxActivePeerStreams      = 128
	maxQueuedTunnelBytes      = maxActivePeerStreams * tunnelMaxBufferedBytes
	maxQueuedTunnelFrames     = maxQueuedTunnelBytes / chunkBytes
	maxTunnelRoutes           = 128
)

type homeSubscriberKey struct {
	realmID   string
	accountID string
}

type tunnelHostKey struct {
	realmID   string
	accountID string
	handle    string
}

type tunnelDataChannel interface {
	ReadyState() webrtc.DataChannelState
	OnOpen(func())
	BufferedAmount() uint64
	Send([]byte) error
	Close() error
	OnBufferedAmountLow(func())
}

type homeWakeSubscriber struct {
	id string
	ch chan *runtimev1.SubscribeRemoteAppWakeRequestsResponse
}

type pendingWakeWaiter struct {
	key            homeSubscriberKey
	launchSelector string
	outcomeCh      chan *runtimev1.ReportRemoteAppWakeResultRequest
}

type tunnelHost struct {
	key          tunnelHostKey
	handle       string
	appID        string
	activeRoutes []*runtimev1.RemoteTunnelRouteRule
	stream       runtimev1.RuntimeRemoteAccessService_ServeLocalAppTunnelServer
	cancel       context.CancelFunc
	sendMu       sync.Mutex
	closed       atomic.Bool
}

func (h *tunnelHost) send(resp *runtimev1.ServeLocalAppTunnelResponse) error {
	if h == nil || h.closed.Load() {
		return errors.New("tunnel host closed")
	}
	h.sendMu.Lock()
	defer h.sendMu.Unlock()
	if h.closed.Load() {
		return errors.New("tunnel host closed")
	}
	return h.stream.Send(resp)
}

func (h *tunnelHost) markClosed() {
	if h == nil {
		return
	}
	h.sendMu.Lock()
	h.closed.Store(true)
	h.sendMu.Unlock()
}

type peerStreamKey struct {
	bridge   *peerTunnelBridge
	streamID uint32
}

type mappedTunnelStream struct {
	hostStreamID uint32
	peerStreamID uint32
	bridge       *peerTunnelBridge
	host         *tunnelHost
}

type peerTunnelBridge struct {
	manager        *tunnelManager
	peer           *Peer
	channel        tunnelDataChannel
	hostKey        tunnelHostKey
	resolveHostKey func(context.Context) (tunnelHostKey, bool)
	launchSelector string
	ctx            context.Context
	cancel         context.CancelFunc
	closeOnce      sync.Once
	mu             sync.Mutex
	lastStreamID   uint32
	controlQueue   []*runtimev1.RemoteTunnelFrame
	dataQueue      []*runtimev1.RemoteTunnelFrame
	queuedBytes    int
	notifyWrite    chan struct{}
	bufferLow      chan struct{}
}

func (b *peerTunnelBridge) resolveTargetHostKey() (tunnelHostKey, bool) {
	if b == nil {
		return tunnelHostKey{}, false
	}
	if b.resolveHostKey != nil {
		return b.resolveHostKey(b.ctx)
	}
	if strings.TrimSpace(b.hostKey.realmID) == "" || strings.TrimSpace(b.hostKey.accountID) == "" || strings.TrimSpace(b.hostKey.handle) == "" {
		return tunnelHostKey{}, false
	}
	return b.hostKey, true
}

func isTunnelControlFrame(frame *runtimev1.RemoteTunnelFrame) bool {
	if frame == nil {
		return false
	}
	switch frame.GetKind() {
	case runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_RESET,
		runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_GOAWAY,
		runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_CREDIT:
		return true
	default:
		return false
	}
}

func newPeerTunnelBridge(manager *tunnelManager, peer *Peer, channel tunnelDataChannel, hostKey tunnelHostKey) *peerTunnelBridge {
	return newPeerTunnelBridgeWithResolver(manager, peer, channel, hostKey, nil)
}

func newPeerTunnelBridgeWithResolver(
	manager *tunnelManager,
	peer *Peer,
	channel tunnelDataChannel,
	hostKey tunnelHostKey,
	resolveHostKey func(context.Context) (tunnelHostKey, bool),
) *peerTunnelBridge {
	parentCtx := context.Background()
	if peer != nil && peer.ctx != nil {
		parentCtx = peer.ctx
	}
	ctx, cancel := context.WithCancel(parentCtx)
	b := &peerTunnelBridge{
		manager:        manager,
		peer:           peer,
		channel:        channel,
		hostKey:        hostKey,
		resolveHostKey: resolveHostKey,
		launchSelector: hostKey.handle,
		ctx:            ctx,
		cancel:         cancel,
		notifyWrite:    make(chan struct{}, 1),
		bufferLow:      make(chan struct{}, 1),
	}
	if channel != nil {
		channel.OnOpen(b.wakeWriter)
		channel.OnBufferedAmountLow(func() {
			select {
			case b.bufferLow <- struct{}{}:
			default:
			}
		})
	}
	go b.writeLoop()
	return b
}

func (b *peerTunnelBridge) enqueue(frame *runtimev1.RemoteTunnelFrame) {
	if b == nil || frame == nil || b.ctx.Err() != nil {
		return
	}
	size := proto.Size(frame)
	b.mu.Lock()
	if size > maxTunnelFrameBytes || b.queuedBytes+size > maxQueuedTunnelBytes ||
		len(b.controlQueue)+len(b.dataQueue) >= maxQueuedTunnelFrames {
		b.mu.Unlock()
		// Never discard a frame and continue the stream as if it were intact.
		b.manager.detachBridge(b, runtimev1.RemoteTunnelResetCode_REMOTE_TUNNEL_RESET_CODE_UNSPECIFIED)
		return
	}
	b.queuedBytes += size
	if isTunnelControlFrame(frame) {
		b.controlQueue = append(b.controlQueue, frame)
	} else {
		b.dataQueue = append(b.dataQueue, frame)
	}
	b.mu.Unlock()
	b.wakeWriter()
}

func (b *peerTunnelBridge) wakeWriter() {
	select {
	case b.notifyWrite <- struct{}{}:
	default:
	}
}

func (b *peerTunnelBridge) nextFrame(allowData bool) (*runtimev1.RemoteTunnelFrame, bool) {
	b.mu.Lock()
	defer b.mu.Unlock()
	// RESET, GOAWAY, and CREDIT strictly preempt queued DATA frames.
	if len(b.controlQueue) > 0 {
		frame := b.controlQueue[0]
		b.controlQueue[0] = nil
		b.controlQueue = b.controlQueue[1:]
		b.queuedBytes -= proto.Size(frame)
		return frame, true
	}
	if allowData && len(b.dataQueue) > 0 {
		frame := b.dataQueue[0]
		b.dataQueue[0] = nil
		b.dataQueue = b.dataQueue[1:]
		b.queuedBytes -= proto.Size(frame)
		return frame, true
	}
	return nil, false
}

func (b *peerTunnelBridge) writeLoop() {
	for {
		if b.ctx.Err() != nil || b.channel == nil {
			return
		}
		if b.channel.ReadyState() != webrtc.DataChannelStateOpen {
			select {
			case <-b.ctx.Done():
				return
			case <-b.notifyWrite:
				continue
			}
		}
		// Controls can preempt stalled DATA, up to one extra frame budget.
		if b.channel.BufferedAmount() > tunnelMaxBufferedBytes+maxTunnelFrameBytes {
			select {
			case <-b.ctx.Done():
				return
			case <-b.bufferLow:
				continue
			}
		}
		// Always drain control frames (RESET, GOAWAY, CREDIT) immediately,
		// even when DATA transmission is backpressured.
		frame, ok := b.nextFrame(false)
		if !ok {
			// Check backpressure BEFORE popping DATA so newly queued control
			// frames preempt immediately instead of stalling behind DATA.
			if b.channel.BufferedAmount() > tunnelMaxBufferedBytes {
				select {
				case <-b.ctx.Done():
					return
				case <-b.notifyWrite:
					continue
				case <-b.bufferLow:
					continue
				}
			}
			frame, ok = b.nextFrame(true)
			if !ok {
				select {
				case <-b.ctx.Done():
					return
				case <-b.notifyWrite:
					continue
				}
			}
		}
		payload, err := proto.Marshal(frame)
		if err != nil || b.channel.Send(payload) != nil {
			b.manager.detachBridge(b, runtimev1.RemoteTunnelResetCode_REMOTE_TUNNEL_RESET_CODE_UNSPECIFIED)
			return
		}
	}
}

func (b *peerTunnelBridge) closeChannelOnly() {
	b.closeOnce.Do(func() {
		b.cancel()
		if b.peer != nil {
			if dc, ok := b.channel.(*webrtc.DataChannel); ok {
				b.peer.clearTunnelChannel(dc)
			}
		}
		if b.channel != nil {
			_ = b.channel.Close()
		}
	})
}

type tunnelManager struct {
	mu              sync.Mutex
	hosts           map[tunnelHostKey]*tunnelHost
	nextHostStream  uint32
	byHostStream    map[uint32]*mappedTunnelStream
	byPeerStream    map[peerStreamKey]*mappedTunnelStream
	peerBridges     map[*Peer]*peerTunnelBridge
	hostReadyNotify map[tunnelHostKey][]chan struct{}
	homeSubscribers map[homeSubscriberKey]map[string]*homeWakeSubscriber
	wakeWaiters     map[string]*pendingWakeWaiter
	closed          bool
}

func newTunnelManager() *tunnelManager {
	return &tunnelManager{
		hosts:           make(map[tunnelHostKey]*tunnelHost),
		byHostStream:    make(map[uint32]*mappedTunnelStream),
		byPeerStream:    make(map[peerStreamKey]*mappedTunnelStream),
		peerBridges:     make(map[*Peer]*peerTunnelBridge),
		hostReadyNotify: make(map[tunnelHostKey][]chan struct{}),
		homeSubscribers: make(map[homeSubscriberKey]map[string]*homeWakeSubscriber),
		wakeWaiters:     make(map[string]*pendingWakeWaiter),
	}
}

func (m *tunnelManager) Close() {
	m.mu.Lock()
	m.closed = true
	hosts := make([]*tunnelHost, 0, len(m.hosts))
	for _, h := range m.hosts {
		hosts = append(hosts, h)
	}
	m.hosts = make(map[tunnelHostKey]*tunnelHost)
	bridges := make([]*peerTunnelBridge, 0, len(m.peerBridges))
	for _, b := range m.peerBridges {
		bridges = append(bridges, b)
	}
	m.peerBridges = make(map[*Peer]*peerTunnelBridge)
	m.byHostStream = make(map[uint32]*mappedTunnelStream)
	m.byPeerStream = make(map[peerStreamKey]*mappedTunnelStream)
	for _, subs := range m.homeSubscribers {
		for _, sub := range subs {
			close(sub.ch)
		}
	}
	m.homeSubscribers = make(map[homeSubscriberKey]map[string]*homeWakeSubscriber)
	m.mu.Unlock()
	for _, h := range hosts {
		h.closed.Store(true)
		h.cancel()
	}
	for _, b := range bridges {
		b.closeChannelOnly()
	}
}

func (m *tunnelManager) registerHost(host *tunnelHost) (*tunnelHost, bool) {
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return nil, false
	}
	prev := m.hosts[host.key]
	m.hosts[host.key] = host
	waiters := m.hostReadyNotify[host.key]
	delete(m.hostReadyNotify, host.key)
	m.mu.Unlock()
	for _, ch := range waiters {
		close(ch)
	}
	return prev, true
}

func (m *tunnelManager) unregisterHost(host *tunnelHost) []*mappedTunnelStream {
	m.mu.Lock()
	defer m.mu.Unlock()
	if current := m.hosts[host.key]; current == host {
		delete(m.hosts, host.key)
	}
	orphaned := make([]*mappedTunnelStream, 0)
	for hostID, mapped := range m.byHostStream {
		if mapped.host == host {
			orphaned = append(orphaned, mapped)
			delete(m.byHostStream, hostID)
			delete(m.byPeerStream, peerStreamKey{bridge: mapped.bridge, streamID: mapped.peerStreamID})
		}
	}
	return orphaned
}

func (m *tunnelManager) hostReady(key tunnelHostKey) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	h := m.hosts[key]
	return h != nil && !h.closed.Load()
}

func (m *tunnelManager) watchHostReady(key tunnelHostKey) (<-chan struct{}, bool, func()) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if h := m.hosts[key]; h != nil && !h.closed.Load() {
		return nil, true, func() {}
	}
	ch := make(chan struct{})
	m.hostReadyNotify[key] = append(m.hostReadyNotify[key], ch)
	cleanup := func() {
		m.mu.Lock()
		defer m.mu.Unlock()
		waiters := m.hostReadyNotify[key]
		for i, w := range waiters {
			if w == ch {
				waiters[i] = waiters[len(waiters)-1]
				waiters[len(waiters)-1] = nil
				waiters = waiters[:len(waiters)-1]
				if len(waiters) == 0 {
					delete(m.hostReadyNotify, key)
				} else {
					m.hostReadyNotify[key] = waiters
				}
				break
			}
		}
	}
	return ch, false, cleanup
}

func (m *tunnelManager) attachPeer(peer *Peer, channel tunnelDataChannel, hostKey tunnelHostKey) *peerTunnelBridge {
	return m.attachPeerBridge(peer, newPeerTunnelBridge(m, peer, channel, hostKey))
}

func (m *tunnelManager) attachPeerWithResolver(
	peer *Peer,
	channel tunnelDataChannel,
	resolveHostKey func(context.Context) (tunnelHostKey, bool),
) *peerTunnelBridge {
	return m.attachPeerBridge(peer, newPeerTunnelBridgeWithResolver(m, peer, channel, tunnelHostKey{}, resolveHostKey))
}

func (m *tunnelManager) attachPeerBridge(peer *Peer, bridge *peerTunnelBridge) *peerTunnelBridge {
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		bridge.closeChannelOnly()
		return nil
	}
	prev := m.peerBridges[peer]
	m.peerBridges[peer] = bridge
	m.mu.Unlock()
	if prev != nil {
		m.detachBridge(prev, runtimev1.RemoteTunnelResetCode_REMOTE_TUNNEL_RESET_CODE_UNSPECIFIED)
	}
	return bridge
}

func (m *tunnelManager) detachBridge(bridge *peerTunnelBridge, reason runtimev1.RemoteTunnelResetCode) {
	if m == nil || bridge == nil {
		return
	}
	m.mu.Lock()
	if bridge.peer != nil && m.peerBridges[bridge.peer] == bridge {
		delete(m.peerBridges, bridge.peer)
	}
	toReset := make([]*mappedTunnelStream, 0)
	for key, mapped := range m.byPeerStream {
		if key.bridge == bridge {
			toReset = append(toReset, mapped)
			delete(m.byPeerStream, key)
			delete(m.byHostStream, mapped.hostStreamID)
		}
	}
	m.mu.Unlock()
	for _, mapped := range toReset {
		if reason != runtimev1.RemoteTunnelResetCode_REMOTE_TUNNEL_RESET_CODE_UNSPECIFIED {
			bridge.enqueue(&runtimev1.RemoteTunnelFrame{
				Kind:      runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_RESET,
				StreamId:  mapped.peerStreamID,
				ResetCode: reason,
			})
		}
		_ = mapped.host.send(&runtimev1.ServeLocalAppTunnelResponse{
			Frame: &runtimev1.ServeLocalAppTunnelResponse_TunnelFrame{
				TunnelFrame: &runtimev1.RemoteTunnelFrame{
					Kind:      runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_RESET,
					StreamId:  mapped.hostStreamID,
					ResetCode: runtimev1.RemoteTunnelResetCode_REMOTE_TUNNEL_RESET_CODE_CANCELLED,
				},
			},
		})
	}
	bridge.closeChannelOnly()
}

// DetachPeer cleans up a peer's DC2 tunnel streams without affecting other peers.
func (m *tunnelManager) DetachPeer(peer *Peer, reason runtimev1.RemoteTunnelResetCode) {
	if m == nil || peer == nil {
		return
	}
	m.mu.Lock()
	bridge := m.peerBridges[peer]
	m.mu.Unlock()
	m.detachBridge(bridge, reason)
}

func (m *tunnelManager) handlePeerFrame(bridge *peerTunnelBridge, frame *runtimev1.RemoteTunnelFrame) {
	if bridge == nil || frame == nil {
		return
	}
	switch frame.GetKind() {
	case runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_GOAWAY:
		// Isolate GOAWAY strictly to this peer's streams; never affect other peers.
		m.mu.Lock()
		toCancel := make([]*mappedTunnelStream, 0)
		for key, mapped := range m.byPeerStream {
			if key.bridge == bridge && key.streamID > frame.GetLastStreamId() {
				toCancel = append(toCancel, mapped)
				delete(m.byPeerStream, key)
				delete(m.byHostStream, mapped.hostStreamID)
			}
		}
		m.mu.Unlock()
		for _, mapped := range toCancel {
			_ = mapped.host.send(&runtimev1.ServeLocalAppTunnelResponse{
				Frame: &runtimev1.ServeLocalAppTunnelResponse_TunnelFrame{
					TunnelFrame: &runtimev1.RemoteTunnelFrame{
						Kind:      runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_RESET,
						StreamId:  mapped.hostStreamID,
						ResetCode: runtimev1.RemoteTunnelResetCode_REMOTE_TUNNEL_RESET_CODE_CANCELLED,
					},
				},
			})
		}
		return

	case runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_OPEN:
		peerStreamID := frame.GetStreamId()
		if peerStreamID == 0 {
			bridge.enqueue(&runtimev1.RemoteTunnelFrame{
				Kind:      runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_RESET,
				StreamId:  peerStreamID,
				ResetCode: runtimev1.RemoteTunnelResetCode_REMOTE_TUNNEL_RESET_CODE_PROTOCOL_ERROR,
			})
			return
		}
		bridge.mu.Lock()
		if peerStreamID <= bridge.lastStreamID {
			bridge.mu.Unlock()
			bridge.enqueue(&runtimev1.RemoteTunnelFrame{
				Kind:      runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_RESET,
				StreamId:  peerStreamID,
				ResetCode: runtimev1.RemoteTunnelResetCode_REMOTE_TUNNEL_RESET_CODE_PROTOCOL_ERROR,
			})
			return
		}
		bridge.lastStreamID = peerStreamID
		bridge.mu.Unlock()

		hostKey, resolved := bridge.resolveTargetHostKey()
		if !resolved {
			bridge.enqueue(&runtimev1.RemoteTunnelFrame{
				Kind:      runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_RESET,
				StreamId:  peerStreamID,
				ResetCode: runtimev1.RemoteTunnelResetCode_REMOTE_TUNNEL_RESET_CODE_BACKEND_UNAVAILABLE,
			})
			return
		}

		m.mu.Lock()
		host := m.hosts[hostKey]
		if host == nil || host.closed.Load() {
			m.mu.Unlock()
			bridge.enqueue(&runtimev1.RemoteTunnelFrame{
				Kind:      runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_RESET,
				StreamId:  peerStreamID,
				ResetCode: runtimev1.RemoteTunnelResetCode_REMOTE_TUNNEL_RESET_CODE_BACKEND_UNAVAILABLE,
			})
			return
		}
		if !tunnelRoutesMatch(host.activeRoutes, frame.GetStreamKind(), frame.GetMethod(), frame.GetPathAndQuery()) {
			m.mu.Unlock()
			bridge.enqueue(&runtimev1.RemoteTunnelFrame{
				Kind:      runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_RESET,
				StreamId:  peerStreamID,
				ResetCode: runtimev1.RemoteTunnelResetCode_REMOTE_TUNNEL_RESET_CODE_ROUTE_FORBIDDEN,
			})
			return
		}
		activeForPeer := 0
		for key := range m.byPeerStream {
			if key.bridge == bridge {
				activeForPeer++
			}
		}
		if activeForPeer >= maxActivePeerStreams {
			m.mu.Unlock()
			bridge.enqueue(&runtimev1.RemoteTunnelFrame{
				Kind:      runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_RESET,
				StreamId:  peerStreamID,
				ResetCode: runtimev1.RemoteTunnelResetCode_REMOTE_TUNNEL_RESET_CODE_FLOW_CONTROL_VIOLATION,
			})
			return
		}
		m.nextHostStream++
		if m.nextHostStream == 0 {
			m.nextHostStream = 1
		}
		hostStreamID := m.nextHostStream
		mapped := &mappedTunnelStream{
			hostStreamID: hostStreamID,
			peerStreamID: peerStreamID,
			bridge:       bridge,
			host:         host,
		}
		m.byHostStream[hostStreamID] = mapped
		m.byPeerStream[peerStreamKey{bridge: bridge, streamID: peerStreamID}] = mapped
		m.mu.Unlock()

		forwarded := sanitizeTunnelOpenFrame(frame, hostStreamID)
		if err := host.send(&runtimev1.ServeLocalAppTunnelResponse{
			Frame: &runtimev1.ServeLocalAppTunnelResponse_TunnelFrame{TunnelFrame: forwarded},
		}); err != nil {
			m.removeMappedStream(mapped)
			bridge.enqueue(&runtimev1.RemoteTunnelFrame{
				Kind:      runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_RESET,
				StreamId:  peerStreamID,
				ResetCode: runtimev1.RemoteTunnelResetCode_REMOTE_TUNNEL_RESET_CODE_HOST_DISCONNECTED,
			})
		}

	case runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_DATA,
		runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_CREDIT,
		runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_RESET:
		m.mu.Lock()
		mapped := m.byPeerStream[peerStreamKey{bridge: bridge, streamID: frame.GetStreamId()}]
		if mapped != nil && frame.GetKind() == runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_RESET {
			delete(m.byPeerStream, peerStreamKey{bridge: bridge, streamID: mapped.peerStreamID})
			delete(m.byHostStream, mapped.hostStreamID)
		}
		m.mu.Unlock()
		if mapped == nil {
			return
		}
		cloned, _ := proto.Clone(frame).(*runtimev1.RemoteTunnelFrame)
		cloned.StreamId = mapped.hostStreamID
		if err := mapped.host.send(&runtimev1.ServeLocalAppTunnelResponse{
			Frame: &runtimev1.ServeLocalAppTunnelResponse_TunnelFrame{TunnelFrame: cloned},
		}); err != nil {
			m.removeMappedStream(mapped)
			bridge.enqueue(&runtimev1.RemoteTunnelFrame{
				Kind:      runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_RESET,
				StreamId:  mapped.peerStreamID,
				ResetCode: runtimev1.RemoteTunnelResetCode_REMOTE_TUNNEL_RESET_CODE_HOST_DISCONNECTED,
			})
		}
	}
}

func (m *tunnelManager) handleHostFrame(host *tunnelHost, frame *runtimev1.RemoteTunnelFrame) {
	if host == nil || frame == nil {
		return
	}
	if frame.GetKind() == runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_GOAWAY {
		orphaned := m.unregisterHost(host)
		for _, mapped := range orphaned {
			mapped.bridge.enqueue(&runtimev1.RemoteTunnelFrame{
				Kind:      runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_RESET,
				StreamId:  mapped.peerStreamID,
				ResetCode: runtimev1.RemoteTunnelResetCode_REMOTE_TUNNEL_RESET_CODE_HOST_DISCONNECTED,
			})
		}
		return
	}
	m.mu.Lock()
	mapped := m.byHostStream[frame.GetStreamId()]
	if mapped != nil && mapped.host != host {
		mapped = nil
	}
	if mapped != nil && (frame.GetKind() == runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_RESET ||
		((frame.GetKind() == runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_DATA ||
			frame.GetKind() == runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_RESPONSE_HEAD) && frame.GetEndOfStream())) {
		delete(m.byHostStream, mapped.hostStreamID)
		delete(m.byPeerStream, peerStreamKey{bridge: mapped.bridge, streamID: mapped.peerStreamID})
	}
	m.mu.Unlock()
	if mapped == nil {
		return
	}
	cloned, _ := proto.Clone(frame).(*runtimev1.RemoteTunnelFrame)
	cloned.StreamId = mapped.peerStreamID
	if cloned.GetKind() == runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_RESPONSE_HEAD {
		cloned.Headers = sanitizeTunnelResponseHeaders(cloned.GetHeaders())
	}
	mapped.bridge.enqueue(cloned)
}

func (m *tunnelManager) removeMappedStream(mapped *mappedTunnelStream) {
	if mapped == nil {
		return
	}
	m.mu.Lock()
	delete(m.byHostStream, mapped.hostStreamID)
	delete(m.byPeerStream, peerStreamKey{bridge: mapped.bridge, streamID: mapped.peerStreamID})
	m.mu.Unlock()
}

func (m *tunnelManager) addHomeSubscriber(key homeSubscriberKey) (*homeWakeSubscriber, func()) {
	sub := &homeWakeSubscriber{
		id: newRandomHexID(12),
		ch: make(chan *runtimev1.SubscribeRemoteAppWakeRequestsResponse, 16),
	}
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return nil, func() {}
	}
	if m.homeSubscribers[key] == nil {
		m.homeSubscribers[key] = make(map[string]*homeWakeSubscriber)
	}
	m.homeSubscribers[key][sub.id] = sub
	m.mu.Unlock()
	return sub, func() {
		m.mu.Lock()
		if subs := m.homeSubscribers[key]; subs != nil {
			delete(subs, sub.id)
			if len(subs) == 0 {
				delete(m.homeSubscribers, key)
			}
		}
		m.mu.Unlock()
	}
}

func (m *tunnelManager) hasHomeSubscriber(key homeSubscriberKey) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return len(m.homeSubscribers[key]) > 0
}

func (m *tunnelManager) dispatchWakeRequest(key homeSubscriberKey, launchSelector string, deadline time.Time) (string, *pendingWakeWaiter, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	subs := m.homeSubscribers[key]
	if len(subs) == 0 {
		return "", nil, false
	}
	wakeID := "wake_" + newRandomHexID(12)
	msg := &runtimev1.SubscribeRemoteAppWakeRequestsResponse{
		WakeId:         wakeID,
		LaunchSelector: []byte(launchSelector),
		DeadlineUnixMs: deadline.UnixMilli(),
	}
	delivered := false
	for _, sub := range subs {
		select {
		case sub.ch <- msg:
			delivered = true
		default:
		}
	}
	if !delivered {
		return "", nil, false
	}
	waiter := &pendingWakeWaiter{
		key:            key,
		launchSelector: launchSelector,
		outcomeCh:      make(chan *runtimev1.ReportRemoteAppWakeResultRequest, 1),
	}
	m.wakeWaiters[wakeID] = waiter
	return wakeID, waiter, true
}

func (m *tunnelManager) finishWakeWaiter(wakeID string) {
	m.mu.Lock()
	delete(m.wakeWaiters, wakeID)
	m.mu.Unlock()
}

func (m *tunnelManager) reportWakeOutcome(key homeSubscriberKey, req *runtimev1.ReportRemoteAppWakeResultRequest) bool {
	m.mu.Lock()
	waiter := m.wakeWaiters[req.GetWakeId()]
	if waiter == nil || waiter.key != key {
		m.mu.Unlock()
		return false
	}
	delete(m.wakeWaiters, req.GetWakeId())
	m.mu.Unlock()
	select {
	case waiter.outcomeCh <- req:
	default:
	}
	return true
}

func (s *Service) attachPeerTunnelChannel(peer *Peer, channel *webrtc.DataChannel) {
	if s == nil || s.tunnel == nil || peer == nil || channel == nil {
		if channel != nil {
			_ = channel.Close()
		}
		return
	}
	info, live := peer.Snapshot()
	if !live ||
		strings.TrimSpace(info.Scope.RealmEnvironmentID) == "" ||
		strings.TrimSpace(info.Scope.AccountID) == "" {
		peer.clearTunnelChannel(channel)
		_ = channel.Close()
		return
	}
	var bridge *peerTunnelBridge
	if info.DevLocal {
		if s.kernel == nil || !registrationHasTunnelDomain(info.Registration) ||
			strings.TrimSpace(info.Registration.AppID) == "" ||
			strings.TrimSpace(info.Registration.ProjectRoot) == "" {
			peer.clearTunnelChannel(channel)
			_ = channel.Close()
			return
		}
		bridge = s.tunnel.attachPeerWithResolver(peer, channel, func(ctx context.Context) (tunnelHostKey, bool) {
			return s.resolveDevLocalTunnelHostKey(ctx, peer)
		})
	} else {
		if strings.TrimSpace(info.BoundWakeLaunchSelector) == "" {
			peer.clearTunnelChannel(channel)
			_ = channel.Close()
			return
		}
		hostKey := tunnelHostKey{
			realmID:   info.Scope.RealmEnvironmentID,
			accountID: info.Scope.AccountID,
			handle:    info.BoundWakeLaunchSelector,
		}
		bridge = s.tunnel.attachPeer(peer, channel, hostKey)
	}
	if bridge == nil {
		return
	}
	channel.OnClose(func() {
		s.tunnel.detachBridge(bridge, runtimev1.RemoteTunnelResetCode_REMOTE_TUNNEL_RESET_CODE_UNSPECIFIED)
	})
	channel.OnError(func(error) {
		s.tunnel.detachBridge(bridge, runtimev1.RemoteTunnelResetCode_REMOTE_TUNNEL_RESET_CODE_UNSPECIFIED)
	})
	channel.OnMessage(func(message webrtc.DataChannelMessage) {
		if message.IsString || len(message.Data) > maxTunnelFrameBytes || !peer.Live() {
			s.tunnel.detachBridge(bridge, runtimev1.RemoteTunnelResetCode_REMOTE_TUNNEL_RESET_CODE_PROTOCOL_ERROR)
			return
		}
		frame := &runtimev1.RemoteTunnelFrame{}
		if err := proto.Unmarshal(message.Data, frame); err != nil || len(frame.ProtoReflect().GetUnknown()) != 0 {
			s.tunnel.detachBridge(bridge, runtimev1.RemoteTunnelResetCode_REMOTE_TUNNEL_RESET_CODE_PROTOCOL_ERROR)
			return
		}
		s.tunnel.handlePeerFrame(bridge, frame)
	})
}

func (s *Service) localAppTunnelDecisionLive(decision accountservice.LocalAppCallerDecision) bool {
	if s == nil || s.ctx.Err() != nil || decision.SessionInvalidated == nil {
		return false
	}
	select {
	case <-decision.SessionInvalidated:
		return false
	default:
	}
	if !decision.ExpiresAt.IsZero() && !time.Now().Before(decision.ExpiresAt) {
		return false
	}
	return true
}

// ServeLocalAppTunnel binds the reverse bidi tunnel stream from one local App
// Host over localAppGRPCServer. Caller identity and installation handle come
// strictly from the verified local App session, never from request fields.
func (s *Service) ServeLocalAppTunnel(stream runtimev1.RuntimeRemoteAccessService_ServeLocalAppTunnelServer) error {
	if s == nil || s.kernel == nil || s.tunnel == nil {
		return unavailable()
	}
	ctx := stream.Context()
	decision, ok := accountservice.AuthorizedLocalAppDecisionFromContext(ctx)
	if !ok || decision.Operation != accountservice.LocalAppOperationRemoteAppTunnelServe ||
		decision.TrustClass == accountservice.LocalAppTrustClassRemote ||
		strings.TrimSpace(decision.RealmEnvironmentID) == "" ||
		strings.TrimSpace(decision.AccountID) == "" ||
		!s.localAppTunnelDecisionLive(decision) {
		return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE)
	}
	reg, err := s.kernel.Registrations().GetBySubject(ctx, decision.RegisteredAppSubject)
	if err != nil || reg.State != localappkernel.RegistrationStateActive || reg.SourceClass == localappkernel.SourceClassRemote {
		return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE)
	}

	hostCtx, cancelHost := context.WithCancel(ctx)
	defer cancelHost()
	// The session owner signals expiry at the current deadline, including any verified renewal.
	go func() {
		select {
		case <-hostCtx.Done():
		case <-s.ctx.Done():
			cancelHost()
		case <-decision.SessionInvalidated:
			cancelHost()
		}
	}()

	type tunnelRecvResult struct {
		msg *runtimev1.ServeLocalAppTunnelRequest
		err error
	}
	firstCh := make(chan tunnelRecvResult, 1)
	go func() {
		msg, recvErr := stream.Recv()
		firstCh <- tunnelRecvResult{msg: msg, err: recvErr}
	}()
	var first *runtimev1.ServeLocalAppTunnelRequest
	select {
	case <-hostCtx.Done():
		return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE)
	case res := <-firstCh:
		if res.err != nil {
			return res.err
		}
		first = res.msg
	}

	register := first.GetRegister()
	if register == nil {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	s.mu.Lock()
	declaredFn := s.declaredRoutesFn
	s.mu.Unlock()
	var activeRoutes []*runtimev1.RemoteTunnelRouteRule
	if declaredFn != nil {
		declared, declErr := declaredFn(hostCtx, reg.RegistrationHandle)
		if declErr != nil {
			return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_APP_SCOPE_FORBIDDEN)
		}
		activeRoutes = intersectTunnelRoutes(register.GetRoutes(), declared)
	} else {
		activeRoutes = sanitizeProposedTunnelRoutes(register.GetRoutes())
	}

	// Re-verify session liveness right before publishing the host so an
	// invalidated or expired session can never register a live tunnel.
	if hostCtx.Err() != nil || !s.localAppTunnelDecisionLive(decision) {
		return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE)
	}

	host := &tunnelHost{
		key: tunnelHostKey{
			realmID:   decision.RealmEnvironmentID,
			accountID: decision.AccountID,
			handle:    reg.RegistrationHandle,
		},
		handle:       reg.RegistrationHandle,
		appID:        reg.AppID,
		activeRoutes: activeRoutes,
		stream:       stream,
		cancel:       cancelHost,
	}
	// Send LocalAppTunnelReady BEFORE registering the host so no concurrent
	// peer OPEN can write a TunnelFrame ahead of the handshake Ready frame.
	if err := host.send(&runtimev1.ServeLocalAppTunnelResponse{
		Frame: &runtimev1.ServeLocalAppTunnelResponse_Ready{
			Ready: &runtimev1.LocalAppTunnelReady{ActiveRoutes: activeRoutes},
		},
	}); err != nil {
		return err
	}
	if hostCtx.Err() != nil || !s.localAppTunnelDecisionLive(decision) {
		return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE)
	}
	prev, registered := s.tunnel.registerHost(host)
	if !registered {
		return unavailable()
	}
	if prev != nil {
		prev.closed.Store(true)
		prev.cancel()
	}
	defer func() {
		orphaned := s.tunnel.unregisterHost(host)
		// Acquire host.sendMu when marking closed so ServeLocalAppTunnel cannot
		// return while another goroutine is inside host.stream.Send.
		host.markClosed()
		// Host disconnect resets active DC2 tunnel streams ONLY; peer DC1 stays open.
		for _, mapped := range orphaned {
			mapped.bridge.enqueue(&runtimev1.RemoteTunnelFrame{
				Kind:      runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_RESET,
				StreamId:  mapped.peerStreamID,
				ResetCode: runtimev1.RemoteTunnelResetCode_REMOTE_TUNNEL_RESET_CODE_HOST_DISCONNECTED,
			})
		}
	}()

	recvErrCh := make(chan error, 1)
	go func() {
		for {
			msg, recvErr := stream.Recv()
			if recvErr != nil {
				recvErrCh <- recvErr
				return
			}
			if frame := msg.GetTunnelFrame(); frame != nil {
				s.tunnel.handleHostFrame(host, frame)
			} else {
				recvErrCh <- grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
				return
			}
		}
	}()

	select {
	case <-hostCtx.Done():
		return nil
	case recvErr := <-recvErrCh:
		// Recv can observe the canceled stream before the hostCtx case runs.
		if errors.Is(recvErr, io.EOF) || ctx.Err() != nil {
			return nil
		}
		return recvErr
	}
}

// SetInstalledAppRemoteWakePolicy configures the Home-only per-installation
// remote wake opt-in bound to one exact committed installation selector.
func (s *Service) SetInstalledAppRemoteWakePolicy(
	ctx context.Context,
	req *runtimev1.SetInstalledAppRemoteWakePolicyRequest,
) (*runtimev1.SetInstalledAppRemoteWakePolicyResponse, error) {
	p, err := s.caller(ctx, true)
	if err != nil {
		return nil, err
	}
	if req == nil || len(req.GetLaunchSelector()) == 0 || len(req.GetLaunchSelector()) > 160 ||
		!utf8.Valid(req.GetLaunchSelector()) || req.GetExpectedBindingId() == "" {
		return nil, status.Error(codes.InvalidArgument, "valid launch_selector and expected_binding_id are required")
	}
	settings, err := s.kernel.RemoteAccess().Settings(ctx, p.RealmEnvironment, p.AccountID)
	if err != nil || settings.BindingID == "" || settings.BindingID != req.GetExpectedBindingId() {
		return nil, denied()
	}
	launchSelector := string(req.GetLaunchSelector())
	scope := localappkernel.RemoteAccessScope{
		RealmEnvironmentID: p.RealmEnvironment,
		AccountID:          p.AccountID,
		BindingID:          req.GetExpectedBindingId(),
	}
	diagnostic, err := s.commit(ctx, principalActor(p), "remote_wake_policy.set", map[string]any{
		"binding_id":        scope.BindingID,
		"allow_remote_wake": req.GetAllowRemoteWake(),
	}, func() error {
		if setErr := s.kernel.RemoteAccess().SetWakePolicy(ctx, scope, launchSelector, req.GetAllowRemoteWake()); setErr != nil {
			if errors.Is(setErr, localappkernel.ErrStateConflict) {
				return status.Error(codes.FailedPrecondition, "remote wake is only supported for installed App packages")
			}
			return setErr
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	state, err := s.state(ctx, p)
	if err != nil {
		return nil, err
	}
	return &runtimev1.SetInstalledAppRemoteWakePolicyResponse{
		State:           state,
		AuditDiagnostic: diagnostic,
	}, nil
}

// SubscribeRemoteAppWakeRequests registers Desktop Home to receive explicit
// remote wake requests to launch installed Apps.
func (s *Service) SubscribeRemoteAppWakeRequests(
	_ *runtimev1.SubscribeRemoteAppWakeRequestsRequest,
	stream runtimev1.RuntimeRemoteAccessService_SubscribeRemoteAppWakeRequestsServer,
) error {
	ctx := stream.Context()
	p, err := s.caller(ctx, true)
	if err != nil {
		return err
	}
	if s.tunnel == nil {
		return unavailable()
	}
	key := homeSubscriberKey{realmID: p.RealmEnvironment, accountID: p.AccountID}
	sub, remove := s.tunnel.addHomeSubscriber(key)
	if sub == nil {
		return unavailable()
	}
	defer remove()
	for {
		select {
		case <-ctx.Done():
			return nil
		case <-s.ctx.Done():
			return nil
		case msg, ok := <-sub.ch:
			if !ok {
				return nil
			}
			if err := stream.Send(msg); err != nil {
				return err
			}
		}
	}
}

// ReportRemoteAppWakeResult delivers Desktop Home's wake outcome for a pending
// wake_id requested by an authenticated remote peer.
func (s *Service) ReportRemoteAppWakeResult(
	ctx context.Context,
	req *runtimev1.ReportRemoteAppWakeResultRequest,
) (*runtimev1.ReportRemoteAppWakeResultResponse, error) {
	p, err := s.caller(ctx, true)
	if err != nil {
		return nil, err
	}
	if req == nil || strings.TrimSpace(req.GetWakeId()) == "" ||
		req.GetOutcome() == runtimev1.RemoteAppWakeOutcome_REMOTE_APP_WAKE_OUTCOME_UNSPECIFIED {
		return nil, status.Error(codes.InvalidArgument, "wake_id and outcome are required")
	}
	if s.tunnel == nil {
		return nil, unavailable()
	}
	key := homeSubscriberKey{realmID: p.RealmEnvironment, accountID: p.AccountID}
	accepted := s.tunnel.reportWakeOutcome(key, req)
	return &runtimev1.ReportRemoteAppWakeResultResponse{Accepted: accepted}, nil
}

// GetRemoteAppTunnelStatus reports tunnel readiness, wake policy state, and
// Desktop Home availability for the authenticated remote peer's bound App.
// Exposes zero local paths or selectors.
func (s *Service) GetRemoteAppTunnelStatus(
	ctx context.Context,
	_ *runtimev1.GetRemoteAppTunnelStatusRequest,
) (*runtimev1.GetRemoteAppTunnelStatusResponse, error) {
	binding, err := s.resolveRemoteTunnelPeerBinding(ctx, accountservice.LocalAppOperationRemoteAppTunnelStatusGet)
	if err != nil {
		return nil, err
	}
	key := homeSubscriberKey{realmID: binding.scope.RealmEnvironmentID, accountID: binding.scope.AccountID}
	homeAvailable := s.tunnel != nil && s.tunnel.hasHomeSubscriber(key)
	if binding.launchSelector == "" {
		return &runtimev1.GetRemoteAppTunnelStatusResponse{
			DesktopHomeAvailable: homeAvailable,
		}, nil
	}
	hostKey := tunnelHostKey{
		realmID:   binding.scope.RealmEnvironmentID,
		accountID: binding.scope.AccountID,
		handle:    binding.launchSelector,
	}
	ready := s.tunnel != nil && s.tunnel.hostReady(hostKey)
	wakePolicyEnabled := false
	if !binding.devLocal {
		policy, err := s.kernel.RemoteAccess().WakePolicy(ctx, binding.scope, binding.launchSelector)
		if err != nil {
			return nil, unavailable()
		}
		wakePolicyEnabled = policy.AllowRemoteWake
	}
	return &runtimev1.GetRemoteAppTunnelStatusResponse{
		TunnelReady:          ready,
		AppRunning:           ready,
		WakePolicyEnabled:    wakePolicyEnabled,
		DesktopHomeAvailable: homeAvailable,
	}, nil
}

// RequestRemoteAppWake triggers an explicit user-initiated remote wake for the
// authenticated peer's bound installation. Returns DESKTOP_HOME_UNAVAILABLE
// immediately when no Desktop Home wake subscriber is attached.
func (s *Service) RequestRemoteAppWake(
	ctx context.Context,
	_ *runtimev1.RequestRemoteAppWakeRequest,
) (*runtimev1.RequestRemoteAppWakeResponse, error) {
	binding, err := s.resolveRemoteTunnelPeerBinding(ctx, accountservice.LocalAppOperationRemoteAppWakeRequest)
	if err != nil {
		return nil, err
	}
	if binding.devLocal {
		return &runtimev1.RequestRemoteAppWakeResponse{
			Status:     runtimev1.RemoteAppWakeStatus_REMOTE_APP_WAKE_STATUS_WAKE_DISABLED,
			ReasonCode: runtimev1.ReasonCode_APP_SCOPE_FORBIDDEN,
			Detail:     "remote wake is disabled for local development",
		}, nil
	}
	scope := binding.scope
	launchSelector := binding.launchSelector
	if launchSelector == "" {
		return &runtimev1.RequestRemoteAppWakeResponse{
			Status:     runtimev1.RemoteAppWakeStatus_REMOTE_APP_WAKE_STATUS_WAKE_DISABLED,
			ReasonCode: runtimev1.ReasonCode_APP_SCOPE_FORBIDDEN,
			Detail:     "no local installation is bound to this remote source",
		}, nil
	}
	hostKey := tunnelHostKey{
		realmID:   scope.RealmEnvironmentID,
		accountID: scope.AccountID,
		handle:    launchSelector,
	}
	if s.tunnel != nil && s.tunnel.hostReady(hostKey) {
		return &runtimev1.RequestRemoteAppWakeResponse{
			Status:     runtimev1.RemoteAppWakeStatus_REMOTE_APP_WAKE_STATUS_READY,
			ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED,
		}, nil
	}
	policy, err := s.kernel.RemoteAccess().WakePolicy(ctx, scope, launchSelector)
	if err != nil {
		return nil, unavailable()
	}
	if !policy.AllowRemoteWake {
		return &runtimev1.RequestRemoteAppWakeResponse{
			Status:     runtimev1.RemoteAppWakeStatus_REMOTE_APP_WAKE_STATUS_WAKE_DISABLED,
			ReasonCode: runtimev1.ReasonCode_APP_SCOPE_FORBIDDEN,
			Detail:     "remote wake is disabled for this installation",
		}, nil
	}
	key := homeSubscriberKey{realmID: scope.RealmEnvironmentID, accountID: scope.AccountID}
	if s.tunnel == nil || !s.tunnel.hasHomeSubscriber(key) {
		return &runtimev1.RequestRemoteAppWakeResponse{
			Status:     runtimev1.RemoteAppWakeStatus_REMOTE_APP_WAKE_STATUS_DESKTOP_HOME_UNAVAILABLE,
			ReasonCode: runtimev1.ReasonCode_LOCAL_APP_OWNER_UNAVAILABLE,
			Detail:     "Desktop Home is not currently attached to launch local Apps",
		}, nil
	}

	deadline := time.Now().Add(defaultWakeRequestTimeout)
	if ctxDeadline, ok := ctx.Deadline(); ok && ctxDeadline.Before(deadline) {
		deadline = ctxDeadline
	}
	readyCh, alreadyReady, cancelWatch := s.tunnel.watchHostReady(hostKey)
	if alreadyReady {
		return &runtimev1.RequestRemoteAppWakeResponse{
			Status:     runtimev1.RemoteAppWakeStatus_REMOTE_APP_WAKE_STATUS_READY,
			ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED,
		}, nil
	}
	defer cancelWatch()
	wakeID, waiter, dispatched := s.tunnel.dispatchWakeRequest(key, launchSelector, deadline)
	if !dispatched {
		return &runtimev1.RequestRemoteAppWakeResponse{
			Status:     runtimev1.RemoteAppWakeStatus_REMOTE_APP_WAKE_STATUS_DESKTOP_HOME_UNAVAILABLE,
			ReasonCode: runtimev1.ReasonCode_LOCAL_APP_OWNER_UNAVAILABLE,
			Detail:     "Desktop Home is not currently attached to launch local Apps",
		}, nil
	}
	defer s.tunnel.finishWakeWaiter(wakeID)

	timer := time.NewTimer(time.Until(deadline))
	defer timer.Stop()
	for {
		select {
		case <-readyCh:
			return &runtimev1.RequestRemoteAppWakeResponse{
				Status:     runtimev1.RemoteAppWakeStatus_REMOTE_APP_WAKE_STATUS_READY,
				ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED,
			}, nil
		case outcome := <-waiter.outcomeCh:
			switch outcome.GetOutcome() {
			case runtimev1.RemoteAppWakeOutcome_REMOTE_APP_WAKE_OUTCOME_LAUNCH_FAILED,
				runtimev1.RemoteAppWakeOutcome_REMOTE_APP_WAKE_OUTCOME_REJECTED:
				return &runtimev1.RequestRemoteAppWakeResponse{
					Status:     runtimev1.RemoteAppWakeStatus_REMOTE_APP_WAKE_STATUS_LAUNCH_FAILED,
					ReasonCode: runtimev1.ReasonCode_LOCAL_APP_OWNER_UNAVAILABLE,
					Detail:     strings.TrimSpace(outcome.GetErrorMessage()),
				}, nil
			case runtimev1.RemoteAppWakeOutcome_REMOTE_APP_WAKE_OUTCOME_LAUNCHED,
				runtimev1.RemoteAppWakeOutcome_REMOTE_APP_WAKE_OUTCOME_ALREADY_RUNNING:
				if s.tunnel.hostReady(hostKey) {
					return &runtimev1.RequestRemoteAppWakeResponse{
						Status:     runtimev1.RemoteAppWakeStatus_REMOTE_APP_WAKE_STATUS_READY,
						ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED,
					}, nil
				}
				// Continue waiting for ServeLocalAppTunnel to attach until deadline.
				waiter.outcomeCh = nil
			}
		case <-timer.C:
			return &runtimev1.RequestRemoteAppWakeResponse{
				Status:     runtimev1.RemoteAppWakeStatus_REMOTE_APP_WAKE_STATUS_TIMED_OUT,
				ReasonCode: runtimev1.ReasonCode_LOCAL_APP_OWNER_UNAVAILABLE,
				Detail:     "timed out waiting for local App tunnel readiness",
			}, nil
		case <-ctx.Done():
			return nil, status.FromContextError(ctx.Err()).Err()
		}
	}
}

type remoteTunnelPeerBinding struct {
	scope          localappkernel.RemoteAccessScope
	launchSelector string
	devLocal       bool
}

func localDevIdentifierFromBytes(raw []byte) (protectedlocal.Identifier, bool) {
	if len(raw) != protectedlocal.IdentifierBytes {
		return protectedlocal.Identifier{}, false
	}
	var id protectedlocal.Identifier
	copy(id[:], raw)
	return id, id != (protectedlocal.Identifier{})
}

func sameLocalDevProjectRoot(left, right string) bool {
	left = strings.TrimSpace(left)
	right = strings.TrimSpace(right)
	if left == "" || right == "" {
		return false
	}
	left, right = filepath.Clean(left), filepath.Clean(right)
	if filepath.Separator == '\\' {
		return strings.EqualFold(left, right)
	}
	return left == right
}

func (s *Service) validateDevLocalWebRegistration(ctx context.Context, info PeerInfo) (localappkernel.Registration, error) {
	if s == nil || s.kernel == nil || !info.DevLocal {
		return localappkernel.Registration{}, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_APP_SCOPE_FORBIDDEN)
	}
	runID, ok := localDevIdentifierFromBytes(info.DevSupervisorRunID)
	if !ok || !s.IsLocalDevRunActive(info.Registration.RegistrationHandle, runID) {
		return localappkernel.Registration{}, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_APP_SCOPE_FORBIDDEN)
	}
	reg, err := s.kernel.Registrations().GetActiveByHandle(ctx, info.Registration.RegistrationHandle)
	if err != nil || reg.State != localappkernel.RegistrationStateActive ||
		reg.SourceClass != localappkernel.SourceClassLocalDevelopment ||
		reg.ShellKind != int32(runtimev1.LocalDevelopmentShellKind_LOCAL_DEVELOPMENT_SHELL_KIND_WEB) ||
		reg.AppID != info.Registration.AppID ||
		reg.RegisteredAppSubject != info.Registration.RegisteredAppSubject ||
		reg.SourceGeneration != info.Registration.SourceGeneration ||
		reg.DeclarationGeneration != info.Registration.DeclarationGeneration ||
		!sameLocalDevProjectRoot(reg.ProjectRoot, info.Registration.ProjectRoot) ||
		!registrationHasTunnelDomain(reg) {
		return localappkernel.Registration{}, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_APP_SCOPE_FORBIDDEN)
	}
	return reg, nil
}

// resolveLocalDevElectronTunnelHandle resolves the unique active local-dev
// Electron registration handle matching the peer's (AppID, canonical ProjectRoot).
// Fails closed (returns "") when 0 or >1 matching Electron registrations exist,
// or when the unique match does not activate remote.tunnel.
func (s *Service) resolveLocalDevElectronTunnelHandle(ctx context.Context, webReg localappkernel.Registration) (string, error) {
	if s == nil || s.kernel == nil || !registrationHasTunnelDomain(webReg) ||
		strings.TrimSpace(webReg.AppID) == "" || strings.TrimSpace(webReg.ProjectRoot) == "" {
		return "", nil
	}
	regs, err := s.kernel.Registrations().ListDevelopment(ctx)
	if err != nil {
		return "", err
	}
	var match localappkernel.Registration
	matches := 0
	for _, candidate := range regs {
		if candidate.State != localappkernel.RegistrationStateActive ||
			candidate.SourceClass != localappkernel.SourceClassLocalDevelopment ||
			candidate.ShellKind != int32(runtimev1.LocalDevelopmentShellKind_LOCAL_DEVELOPMENT_SHELL_KIND_ELECTRON) ||
			candidate.AppID != webReg.AppID ||
			!sameLocalDevProjectRoot(candidate.ProjectRoot, webReg.ProjectRoot) {
			continue
		}
		matches++
		if matches > 1 {
			return "", nil
		}
		match = candidate
	}
	if matches != 1 || !registrationHasTunnelDomain(match) {
		return "", nil
	}
	return match.RegistrationHandle, nil
}

func (s *Service) resolveDevLocalTunnelHostKey(ctx context.Context, peer *Peer) (tunnelHostKey, bool) {
	if s == nil || s.kernel == nil || peer == nil {
		return tunnelHostKey{}, false
	}
	info, live := peer.Snapshot()
	if !live || !info.DevLocal ||
		strings.TrimSpace(info.Scope.RealmEnvironmentID) == "" ||
		strings.TrimSpace(info.Scope.AccountID) == "" {
		return tunnelHostKey{}, false
	}
	webReg, err := s.validateDevLocalWebRegistration(ctx, info)
	if err != nil {
		return tunnelHostKey{}, false
	}
	handle, err := s.resolveLocalDevElectronTunnelHandle(ctx, webReg)
	if err != nil || handle == "" {
		return tunnelHostKey{}, false
	}
	return tunnelHostKey{
		realmID:   info.Scope.RealmEnvironmentID,
		accountID: info.Scope.AccountID,
		handle:    handle,
	}, true
}

func (s *Service) resolveRemoteTunnelPeerBinding(
	ctx context.Context,
	expectedOp accountservice.LocalAppOperation,
) (remoteTunnelPeerBinding, error) {
	if s == nil || s.kernel == nil {
		return remoteTunnelPeerBinding{}, unavailable()
	}
	decision, ok := accountservice.AuthorizedLocalAppDecisionFromContext(ctx)
	if !ok || decision.Operation != expectedOp || decision.TrustClass != accountservice.LocalAppTrustClassRemote {
		return remoteTunnelPeerBinding{}, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_APP_SCOPE_FORBIDDEN)
	}
	if peer, hasPeer := PeerFromContext(ctx); hasPeer {
		info, live := peer.Snapshot()
		if !live {
			return remoteTunnelPeerBinding{}, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_APP_SCOPE_FORBIDDEN)
		}
		if info.DevLocal {
			if strings.TrimSpace(info.Scope.AccountID) == "" || strings.TrimSpace(info.Scope.RealmEnvironmentID) == "" ||
				info.Scope.AccountID != decision.AccountID ||
				info.Scope.RealmEnvironmentID != decision.RealmEnvironmentID ||
				info.Registration.RegisteredAppSubject != decision.RegisteredAppSubject ||
				info.Registration.AppID != decision.AppID {
				return remoteTunnelPeerBinding{}, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_APP_SCOPE_FORBIDDEN)
			}
			webReg, err := s.validateDevLocalWebRegistration(ctx, info)
			if err != nil {
				return remoteTunnelPeerBinding{}, err
			}
			selector, err := s.resolveLocalDevElectronTunnelHandle(ctx, webReg)
			if err != nil {
				return remoteTunnelPeerBinding{}, unavailable()
			}
			return remoteTunnelPeerBinding{
				scope:          info.Scope,
				launchSelector: selector,
				devLocal:       true,
			}, nil
		}
		access, err := s.kernel.RemoteAccess().Source(ctx, info.Scope, info.Source.ClientID)
		if err != nil || access.Paused {
			return remoteTunnelPeerBinding{}, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_APP_SCOPE_FORBIDDEN)
		}
		return remoteTunnelPeerBinding{
			scope:          info.Scope,
			launchSelector: access.BoundWakeLaunchSelector,
		}, nil
	}
	// Fallback resolution strictly via the authenticated decision's account & subject.
	settings, err := s.kernel.RemoteAccess().Settings(ctx, decision.RealmEnvironmentID, decision.AccountID)
	if err != nil || !settings.Enabled || settings.BindingID == "" {
		return remoteTunnelPeerBinding{}, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_APP_SCOPE_FORBIDDEN)
	}
	scope := localappkernel.RemoteAccessScope{
		RealmEnvironmentID: decision.RealmEnvironmentID,
		AccountID:          decision.AccountID,
		BindingID:          settings.BindingID,
	}
	reg, err := s.kernel.Registrations().GetBySubject(ctx, decision.RegisteredAppSubject)
	if err != nil || reg.State != localappkernel.RegistrationStateActive || reg.SourceClass != localappkernel.SourceClassRemote {
		return remoteTunnelPeerBinding{}, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_APP_SCOPE_FORBIDDEN)
	}
	source, err := s.kernel.Registrations().RemoteSource(ctx, reg.RegistrationHandle)
	if err != nil {
		return remoteTunnelPeerBinding{}, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_APP_SCOPE_FORBIDDEN)
	}
	access, err := s.kernel.RemoteAccess().Source(ctx, scope, source.ClientID)
	if err != nil || access.Paused {
		return remoteTunnelPeerBinding{}, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_APP_SCOPE_FORBIDDEN)
	}
	return remoteTunnelPeerBinding{
		scope:          scope,
		launchSelector: access.BoundWakeLaunchSelector,
	}, nil
}

func mergeTunnelRouteRules(rules []*runtimev1.RemoteTunnelRouteRule) []*runtimev1.RemoteTunnelRouteRule {
	if len(rules) == 0 {
		return nil
	}
	merged := make([]*runtimev1.RemoteTunnelRouteRule, 0, len(rules))
	indexByPath := make(map[string]int, len(rules))
	for _, rule := range rules {
		clean := sanitizeTunnelRouteRule(rule)
		if clean == nil {
			continue
		}
		if idx, exists := indexByPath[clean.Path]; exists {
			existing := merged[idx]
			existing.Websocket = existing.Websocket || clean.Websocket
			if len(clean.Methods) > 0 {
				seen := make(map[string]struct{}, len(existing.Methods)+len(clean.Methods))
				for _, m := range existing.Methods {
					seen[m] = struct{}{}
				}
				for _, m := range clean.Methods {
					if _, dup := seen[m]; !dup {
						seen[m] = struct{}{}
						existing.Methods = append(existing.Methods, m)
					}
				}
			}
			continue
		}
		if len(merged) >= maxTunnelRoutes {
			break
		}
		indexByPath[clean.Path] = len(merged)
		merged = append(merged, clean)
	}
	return merged
}

func intersectTunnelRoutes(proposed, declared []*runtimev1.RemoteTunnelRouteRule) []*runtimev1.RemoteTunnelRouteRule {
	mergedProposed := mergeTunnelRouteRules(proposed)
	mergedDeclared := mergeTunnelRouteRules(declared)
	if len(mergedProposed) == 0 || len(mergedDeclared) == 0 {
		return nil
	}
	declByPath := make(map[string]*runtimev1.RemoteTunnelRouteRule, len(mergedDeclared))
	for _, rule := range mergedDeclared {
		declByPath[rule.Path] = rule
	}
	active := make([]*runtimev1.RemoteTunnelRouteRule, 0, len(mergedProposed))
	for _, clean := range mergedProposed {
		allowed, ok := declByPath[clean.Path]
		if !ok {
			continue
		}
		declMethods := make(map[string]struct{}, len(allowed.Methods))
		for _, m := range allowed.Methods {
			declMethods[m] = struct{}{}
		}
		methods := make([]string, 0, len(clean.Methods))
		for _, m := range clean.Methods {
			if _, ok := declMethods[m]; ok {
				methods = append(methods, m)
			}
		}
		ws := clean.Websocket && allowed.Websocket
		if !ws && len(methods) == 0 {
			continue
		}
		active = append(active, &runtimev1.RemoteTunnelRouteRule{
			Path:      clean.Path,
			Methods:   methods,
			Websocket: ws,
		})
		if len(active) >= maxTunnelRoutes {
			break
		}
	}
	return active
}

func sanitizeProposedTunnelRoutes(proposed []*runtimev1.RemoteTunnelRouteRule) []*runtimev1.RemoteTunnelRouteRule {
	return mergeTunnelRouteRules(proposed)
}

func hasASCIIControlChar(value string) bool {
	for i := 0; i < len(value); i++ {
		if value[i] <= 0x1f || value[i] == 0x7f {
			return true
		}
	}
	return false
}

func hasControlOrWhitespace(value string) bool {
	if !utf8.ValidString(value) {
		return true
	}
	for _, r := range value {
		if r <= 0x1f || r == 0x7f || unicode.IsControl(r) || unicode.IsSpace(r) {
			return true
		}
	}
	return false
}

func validTunnelPathSegment(seg string) bool {
	if seg == "" || seg == "." || seg == ".." {
		return false
	}
	return !strings.ContainsAny(seg, `/\`)
}

func validTunnelPathSegments(rawPath string, allowRoot bool) bool {
	if rawPath == "" || !strings.HasPrefix(rawPath, "/") {
		return false
	}
	if rawPath == "/" {
		return allowRoot
	}
	var first string
	for index, rawSeg := range strings.Split(rawPath[1:], "/") {
		if !validTunnelPathSegment(rawSeg) {
			return false
		}
		decodedSeg, err := url.PathUnescape(rawSeg)
		if err != nil || !validTunnelPathSegment(decodedSeg) || strings.Contains(decodedSeg, "%") || hasASCIIControlChar(decodedSeg) {
			return false
		}
		if index == 0 {
			first = decodedSeg
		}
		if tunnelpath.ReservedSegment(index, first, decodedSeg) {
			return false
		}
	}
	return true
}

func sanitizeTunnelRouteRule(rule *runtimev1.RemoteTunnelRouteRule) *runtimev1.RemoteTunnelRouteRule {
	if rule == nil {
		return nil
	}
	p := rule.GetPath()
	if !strings.HasPrefix(p, "/") || strings.ContainsAny(p, "*?#\\") || hasControlOrWhitespace(p) || !validTunnelPathSegments(p, false) {
		return nil
	}
	for _, seg := range strings.Split(p[1:], "/") {
		if strings.HasPrefix(seg, ":") && len(seg) <= 1 {
			return nil
		}
	}
	methods := make([]string, 0, len(rule.GetMethods()))
	seenMethod := make(map[string]struct{})
	for _, raw := range rule.GetMethods() {
		m := strings.ToUpper(strings.TrimSpace(raw))
		switch m {
		case "GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS":
		default:
			continue
		}
		if _, dup := seenMethod[m]; dup {
			continue
		}
		seenMethod[m] = struct{}{}
		methods = append(methods, m)
	}
	if !rule.GetWebsocket() && len(methods) == 0 {
		return nil
	}
	return &runtimev1.RemoteTunnelRouteRule{
		Path:      p,
		Methods:   methods,
		Websocket: rule.GetWebsocket(),
	}
}

func tunnelRoutesMatch(routes []*runtimev1.RemoteTunnelRouteRule, kind runtimev1.RemoteTunnelStreamKind, method, pathAndQuery string) bool {
	if len(routes) == 0 || pathAndQuery == "" || !strings.HasPrefix(pathAndQuery, "/") {
		return false
	}
	if strings.ContainsRune(pathAndQuery, '#') || hasControlOrWhitespace(pathAndQuery) {
		return false
	}
	rawPath := pathAndQuery
	if idx := strings.IndexByte(rawPath, '?'); idx >= 0 {
		rawPath = rawPath[:idx]
	}
	if !validTunnelPathSegments(rawPath, true) {
		return false
	}
	upperMethod := strings.ToUpper(strings.TrimSpace(method))
	for _, rule := range routes {
		if !tunnelPathMatches(rule.GetPath(), rawPath) {
			continue
		}
		switch kind {
		case runtimev1.RemoteTunnelStreamKind_REMOTE_TUNNEL_STREAM_KIND_WEBSOCKET:
			if rule.GetWebsocket() {
				return true
			}
		case runtimev1.RemoteTunnelStreamKind_REMOTE_TUNNEL_STREAM_KIND_HTTP:
			for _, allowed := range rule.GetMethods() {
				if allowed == upperMethod {
					return true
				}
			}
		}
	}
	return false
}

func tunnelPathMatches(pattern, actual string) bool {
	if pattern == actual {
		return true
	}
	pSegs := strings.Split(strings.TrimPrefix(pattern, "/"), "/")
	aSegs := strings.Split(strings.TrimPrefix(actual, "/"), "/")
	if len(pSegs) != len(aSegs) {
		return false
	}
	for i := range pSegs {
		if strings.HasPrefix(pSegs[i], ":") && len(pSegs[i]) > 1 {
			if aSegs[i] == "" {
				return false
			}
			continue
		}
		if pSegs[i] != aSegs[i] {
			return false
		}
	}
	return true
}

func sanitizeTunnelOpenFrame(frame *runtimev1.RemoteTunnelFrame, hostStreamID uint32) *runtimev1.RemoteTunnelFrame {
	cloned, _ := proto.Clone(frame).(*runtimev1.RemoteTunnelFrame)
	cloned.StreamId = hostStreamID
	cloned.Method = strings.ToUpper(strings.TrimSpace(cloned.GetMethod()))
	streamKind := cloned.GetStreamKind()
	connectionHopByHop := parseConnectionNominatedHeaders(cloned.GetHeaders())
	// Strip hop-by-hop and sensitive browser/proxy headers at the Go Runtime layer.
	filtered := make([]*runtimev1.RemoteTunnelHeader, 0, len(cloned.GetHeaders()))
	for _, hdr := range cloned.GetHeaders() {
		if hdr == nil {
			continue
		}
		trimmedName := strings.TrimSpace(hdr.GetName())
		if !isValidHTTPHeaderToken(trimmedName) || hasInvalidHeaderValueControlChar(hdr.GetValue()) {
			continue
		}
		name := strings.ToLower(trimmedName)
		if _, hop := connectionHopByHop[name]; hop || isStrippedTunnelRequestHeader(streamKind, name, hdr.GetValue()) {
			continue
		}
		filtered = append(filtered, &runtimev1.RemoteTunnelHeader{Name: name, Value: hdr.GetValue()})
	}
	cloned.Headers = filtered
	return cloned
}

func parseConnectionNominatedHeaders(headers []*runtimev1.RemoteTunnelHeader) map[string]struct{} {
	var nominated map[string]struct{}
	for _, hdr := range headers {
		if hdr == nil || strings.ToLower(strings.TrimSpace(hdr.GetName())) != "connection" {
			continue
		}
		for _, part := range strings.Split(hdr.GetValue(), ",") {
			token := strings.ToLower(strings.Trim(part, " \t"))
			if token == "" {
				continue
			}
			if nominated == nil {
				nominated = make(map[string]struct{})
			}
			nominated[token] = struct{}{}
		}
	}
	return nominated
}

func isValidHTTPHeaderToken(token string) bool {
	if token == "" {
		return false
	}
	for i := 0; i < len(token); i++ {
		if !isHTTPHeaderTokenByte(token[i]) {
			return false
		}
	}
	return true
}

func hasInvalidHeaderValueControlChar(value string) bool {
	for i := 0; i < len(value); i++ {
		if (value[i] <= 0x1f && value[i] != '\t') || value[i] == 0x7f {
			return true
		}
	}
	return false
}

func isStrippedTunnelRequestHeader(streamKind runtimev1.RemoteTunnelStreamKind, lowerName, value string) bool {
	switch lowerName {
	case "host", "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
		"te", "trailer", "transfer-encoding", "upgrade", "content-length", "accept-encoding",
		"cookie", "authorization", "origin", "referer",
		"x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "forwarded":
		return true
	}
	if lowerName == "sec-websocket-protocol" &&
		streamKind == runtimev1.RemoteTunnelStreamKind_REMOTE_TUNNEL_STREAM_KIND_WEBSOCKET &&
		isValidWebSocketSubprotocolHeader(value) {
		return false
	}
	return strings.HasPrefix(lowerName, "sec-") || strings.HasPrefix(lowerName, "x-nimi-")
}

func isValidWebSocketSubprotocolHeader(value string) bool {
	if value == "" || hasASCIIControlChar(value) {
		return false
	}
	parts := strings.Split(value, ",")
	if len(parts) == 0 {
		return false
	}
	for _, part := range parts {
		token := strings.Trim(part, " \t")
		if !isValidHTTPHeaderToken(token) {
			return false
		}
	}
	return true
}

func isHTTPHeaderTokenByte(b byte) bool {
	if (b >= '0' && b <= '9') || (b >= 'A' && b <= 'Z') || (b >= 'a' && b <= 'z') {
		return true
	}
	switch b {
	case '!', '#', '$', '%', '&', '\'', '*', '+', '-', '.', '^', '_', '`', '|', '~':
		return true
	default:
		return false
	}
}

func isSafeSameOriginRelativeLocation(val string) bool {
	if val == "" || val[0] != '/' {
		return false
	}
	if len(val) >= 2 && (val[1] == '/' || val[1] == '\\') {
		return false
	}
	if strings.ContainsRune(val, '\\') || hasASCIIControlChar(val) {
		return false
	}
	return true
}

func sanitizeTunnelLocationValue(raw string) (string, bool) {
	val := strings.TrimSpace(raw)
	if val == "" || strings.ContainsRune(val, '\\') || hasASCIIControlChar(val) {
		return "", false
	}
	if val[0] == '/' {
		if isSafeSameOriginRelativeLocation(val) {
			return val, true
		}
		return "", false
	}
	parsed, err := url.Parse(val)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") {
		return "", false
	}
	host := strings.ToLower(parsed.Hostname())
	if host != "127.0.0.1" && host != "localhost" && host != "::1" {
		return "", false
	}
	rewritten := parsed.Path
	if rewritten == "" {
		rewritten = "/"
	}
	if parsed.RawQuery != "" {
		rewritten += "?" + parsed.RawQuery
	}
	if parsed.Fragment != "" {
		rewritten += "#" + parsed.Fragment
	}
	if !isSafeSameOriginRelativeLocation(rewritten) {
		return "", false
	}
	return rewritten, true
}

func sanitizeTunnelResponseHeaders(headers []*runtimev1.RemoteTunnelHeader) []*runtimev1.RemoteTunnelHeader {
	connectionHopByHop := parseConnectionNominatedHeaders(headers)
	filtered := make([]*runtimev1.RemoteTunnelHeader, 0, len(headers))
	for _, hdr := range headers {
		if hdr == nil {
			continue
		}
		trimmedName := strings.TrimSpace(hdr.GetName())
		if !isValidHTTPHeaderToken(trimmedName) || hasInvalidHeaderValueControlChar(hdr.GetValue()) {
			continue
		}
		name := strings.ToLower(trimmedName)
		if _, hop := connectionHopByHop[name]; hop {
			continue
		}
		switch name {
		case "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
			"te", "trailer", "transfer-encoding", "upgrade", "set-cookie":
			continue
		case "location":
			if rewritten, ok := sanitizeTunnelLocationValue(hdr.GetValue()); ok {
				filtered = append(filtered, &runtimev1.RemoteTunnelHeader{Name: name, Value: rewritten})
			}
			continue
		}
		filtered = append(filtered, &runtimev1.RemoteTunnelHeader{Name: name, Value: hdr.GetValue()})
	}
	return filtered
}

func newRandomHexID(nBytes int) string {
	buf := make([]byte, nBytes)
	_, _ = rand.Read(buf)
	return hex.EncodeToString(buf)
}
