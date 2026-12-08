package remoteaccess

import (
	"context"
	"crypto/rand"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"net"
	"net/url"
	"strconv"
	"strings"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/localappkernel"
	"github.com/nimiplatform/nimi/runtime/internal/protectedlocal"
	"github.com/pion/ice/v4"
	"github.com/pion/webrtc/v4"
)

const (
	localDevPeerTTL  = 12 * time.Hour
	maxLocalDevPeers = 64
	maxLocalDevOffer = 256 << 10
)

var (
	ErrLocalDevUnavailable      = errors.New("local development web peer service is unavailable")
	ErrLocalDevRunInactive      = errors.New("local development web run is not active")
	ErrLocalDevOriginInvalid    = errors.New("local development web origin must be a loopback http origin")
	ErrLocalDevPeerLimitReached = errors.New("local development web peer limit reached")
)

type localDevWebRun struct {
	registrationHandle string
	ctx                context.Context
	cancel             context.CancelFunc
}

type localDevPeerRecord struct {
	peer                  *Peer
	runID                 protectedlocal.Identifier
	registrationHandle    string
	sourceGeneration      uint64
	declarationGeneration uint64
}

type LocalDevPeerConnectRequest struct {
	Registration       localappkernel.Registration
	SupervisorRunID    protectedlocal.Identifier
	Origin             string
	OfferSDP           string
	AccountID          string
	RealmEnvironmentID string
	AccountGeneration  uint64
	AccountInvalidated <-chan struct{}
}

type LocalDevPeerConnectResult struct {
	ConnectionID string
	AnswerSDP    string
	ExpiresAt    time.Time
}

// @nimi-authority: rule.nimi.platform.remote-clients.local-web-development
func localDevPeerAPI() *webrtc.API {
	var settings webrtc.SettingEngine
	settings.SetIncludeLoopbackCandidate(true)
	settings.SetIPFilter(func(ip net.IP) bool { return ip.IsLoopback() })
	settings.SetICEMulticastDNSMode(ice.MulticastDNSModeDisabled)
	return webrtc.NewAPI(webrtc.WithSettingEngine(settings))
}

func (s *Service) devAvailable() bool {
	return s != nil && s.ctx != nil && s.ctx.Err() == nil && s.dispatch != nil &&
		s.instance != (protectedlocal.Identifier{}) && binary.BigEndian.Uint64(s.instance[:8]) != 0
}

func (s *Service) StartLocalDevRun(registrationHandle string, runID protectedlocal.Identifier) error {
	if s == nil || s.ctx == nil || s.ctx.Err() != nil {
		return ErrLocalDevUnavailable
	}
	if strings.TrimSpace(registrationHandle) == "" || runID == (protectedlocal.Identifier{}) {
		return ErrLocalDevRunInactive
	}
	s.devMu.Lock()
	defer s.devMu.Unlock()
	if s.activeWebDevRuns == nil {
		s.activeWebDevRuns = make(map[protectedlocal.Identifier]*localDevWebRun)
	}
	if s.devPeers == nil {
		s.devPeers = make(map[string]*localDevPeerRecord)
	}
	if existing, ok := s.activeWebDevRuns[runID]; ok {
		if existing.registrationHandle == registrationHandle && existing.ctx.Err() == nil {
			return nil
		}
		return ErrLocalDevRunInactive
	}
	runCtx, runCancel := context.WithCancel(s.ctx)
	s.activeWebDevRuns[runID] = &localDevWebRun{
		registrationHandle: registrationHandle,
		ctx:                runCtx,
		cancel:             runCancel,
	}
	return nil
}

func (s *Service) IsLocalDevRunActive(registrationHandle string, runID protectedlocal.Identifier) bool {
	if s == nil || s.ctx == nil || s.ctx.Err() != nil || strings.TrimSpace(registrationHandle) == "" || runID == (protectedlocal.Identifier{}) {
		return false
	}
	s.devMu.Lock()
	defer s.devMu.Unlock()
	run, ok := s.activeWebDevRuns[runID]
	return ok && run != nil && run.ctx.Err() == nil && run.registrationHandle == registrationHandle
}

// @nimi-authority: rule.nimi.platform.remote-clients.local-web-development
func (s *Service) ConnectLocalDevPeer(ctx context.Context, req LocalDevPeerConnectRequest) (LocalDevPeerConnectResult, error) {
	if !s.devAvailable() {
		return LocalDevPeerConnectResult{}, ErrLocalDevUnavailable
	}
	if req.Registration.RegistrationHandle == "" ||
		req.Registration.SourceClass != localappkernel.SourceClassLocalDevelopment ||
		req.Registration.ShellKind != int32(runtimev1.LocalDevelopmentShellKind_LOCAL_DEVELOPMENT_SHELL_KIND_WEB) ||
		req.SupervisorRunID == (protectedlocal.Identifier{}) {
		return LocalDevPeerConnectResult{}, ErrLocalDevRunInactive
	}
	if strings.TrimSpace(req.AccountID) == "" || strings.TrimSpace(req.RealmEnvironmentID) == "" ||
		req.AccountGeneration == 0 || req.AccountInvalidated == nil {
		return LocalDevPeerConnectResult{}, ErrLocalDevUnavailable
	}
	select {
	case <-req.AccountInvalidated:
		return LocalDevPeerConnectResult{}, ErrLocalDevUnavailable
	default:
	}
	origin, err := validateLocalDevOrigin(req.Origin)
	if err != nil {
		return LocalDevPeerConnectResult{}, err
	}
	if strings.TrimSpace(req.OfferSDP) == "" || len(req.OfferSDP) > maxLocalDevOffer {
		return LocalDevPeerConnectResult{}, errors.New("invalid local development offer SDP")
	}

	var idBytes [16]byte
	if _, err := rand.Read(idBytes[:]); err != nil {
		return LocalDevPeerConnectResult{}, fmt.Errorf("create local dev connection id: %w", err)
	}
	connectionID := "dev_peer_" + hex.EncodeToString(idBytes[:])
	record := &localDevPeerRecord{
		runID:                 req.SupervisorRunID,
		registrationHandle:    req.Registration.RegistrationHandle,
		sourceGeneration:      req.Registration.SourceGeneration,
		declarationGeneration: req.Registration.DeclarationGeneration,
	}
	s.devMu.Lock()
	run, ok := s.activeWebDevRuns[req.SupervisorRunID]
	if !ok || run == nil || run.ctx.Err() != nil || run.registrationHandle != req.Registration.RegistrationHandle {
		s.devMu.Unlock()
		return LocalDevPeerConnectResult{}, ErrLocalDevRunInactive
	}
	if len(s.devPeers) >= maxLocalDevPeers {
		s.devMu.Unlock()
		return LocalDevPeerConnectResult{}, ErrLocalDevPeerLimitReached
	}
	// Reserve capacity before negotiating. Registration and run invalidation
	// can revoke this reservation while the answer is being gathered.
	s.devPeers[connectionID] = record
	runCtx := run.ctx
	s.devMu.Unlock()

	expiresAt := time.Now().Add(localDevPeerTTL)

	boundWakeLaunchSelector := ""
	if registrationHasTunnelDomain(req.Registration) {
		boundWakeLaunchSelector = req.Registration.RegistrationHandle
	}
	info := PeerInfo{
		Scope: localappkernel.RemoteAccessScope{
			RealmEnvironmentID: req.RealmEnvironmentID,
			AccountID:          req.AccountID,
		},
		ContextID:               connectionID,
		AccountGeneration:       req.AccountGeneration,
		AccountInvalidated:      req.AccountInvalidated,
		Registration:            req.Registration,
		BoundWakeLaunchSelector: boundWakeLaunchSelector,
		Source: localappkernel.RemoteSource{
			ClientID:       "local-dev-web:" + req.Registration.RegistrationHandle,
			Role:           "app",
			Origin:         origin,
			RedirectURI:    origin + "/",
			SourceRevision: req.Registration.DeclarationGeneration,
		},
		RuntimeInstanceID:  s.instance,
		Deadline:           expiresAt,
		DevLocal:           true,
		DevSupervisorRunID: append([]byte(nil), req.SupervisorRunID[:]...),
	}
	peer, answerSDP, err := newPeer(runCtx, ctx, localDevPeerAPI(), info, req.OfferSDP, nil, s.dispatch)
	if err == nil {
		peer.mu.Lock()
		peer.tunnelAttach = s.attachPeerTunnelChannel
		peer.mu.Unlock()
	}
	s.devMu.Lock()
	if err != nil {
		delete(s.devPeers, connectionID)
		s.devMu.Unlock()
		return LocalDevPeerConnectResult{}, fmt.Errorf("connect local dev web peer: %w", err)
	}
	if s.devPeers[connectionID] != record || !peer.Live() {
		delete(s.devPeers, connectionID)
		s.devMu.Unlock()
		peer.Close()
		return LocalDevPeerConnectResult{}, ErrLocalDevRunInactive
	}
	record.peer = peer
	s.devMu.Unlock()

	go func(id string, p *Peer) {
		<-p.Done()
		if s.tunnel != nil {
			s.tunnel.DetachPeer(p, runtimev1.RemoteTunnelResetCode_REMOTE_TUNNEL_RESET_CODE_UNSPECIFIED)
		}
		s.devMu.Lock()
		if current, exists := s.devPeers[id]; exists && current.peer == p {
			delete(s.devPeers, id)
		}
		s.devMu.Unlock()
	}(connectionID, peer)

	return LocalDevPeerConnectResult{
		ConnectionID: connectionID,
		AnswerSDP:    answerSDP,
		ExpiresAt:    expiresAt.UTC(),
	}, nil
}

// DisconnectLocalDevPeers closes ONLY the named connection_ids belonging to the
// run. It NEVER invalidates the supervisor run in activeWebDevRuns.
func (s *Service) DisconnectLocalDevPeers(registrationHandle string, runID protectedlocal.Identifier, connectionIDs []string) (uint32, error) {
	if s == nil || strings.TrimSpace(registrationHandle) == "" || runID == (protectedlocal.Identifier{}) {
		return 0, ErrLocalDevRunInactive
	}
	var peers []*Peer
	s.devMu.Lock()
	if run, ok := s.activeWebDevRuns[runID]; ok && run != nil && run.registrationHandle != registrationHandle {
		s.devMu.Unlock()
		return 0, ErrLocalDevRunInactive
	}
	seen := make(map[string]struct{}, len(connectionIDs))
	for _, rawID := range connectionIDs {
		id := strings.TrimSpace(rawID)
		if id == "" {
			continue
		}
		if _, dup := seen[id]; dup {
			continue
		}
		seen[id] = struct{}{}
		record, exists := s.devPeers[id]
		if !exists || record == nil || record.runID != runID || record.registrationHandle != registrationHandle {
			continue
		}
		delete(s.devPeers, id)
		if record.peer != nil {
			peers = append(peers, record.peer)
		}
	}
	s.devMu.Unlock()
	for _, peer := range peers {
		peer.Close()
	}
	return uint32(len(peers)), nil
}

// StopLocalDevRun first marks the supervisor run invalid in activeWebDevRuns,
// then synchronously closes all devPeers under that run.
func (s *Service) StopLocalDevRun(registrationHandle string, runID protectedlocal.Identifier) {
	if s == nil || runID == (protectedlocal.Identifier{}) {
		return
	}
	var runCancel context.CancelFunc
	var peers []*Peer
	s.devMu.Lock()
	if run, ok := s.activeWebDevRuns[runID]; ok && run != nil {
		if registrationHandle == "" || run.registrationHandle == registrationHandle {
			delete(s.activeWebDevRuns, runID)
			runCancel = run.cancel
		}
	}
	for id, record := range s.devPeers {
		if record == nil {
			delete(s.devPeers, id)
			continue
		}
		if record.runID == runID && (registrationHandle == "" || record.registrationHandle == registrationHandle) {
			delete(s.devPeers, id)
			if record.peer != nil {
				peers = append(peers, record.peer)
			}
		}
	}
	s.devMu.Unlock()
	if runCancel != nil {
		runCancel()
	}
	for _, peer := range peers {
		peer.Close()
	}
}

// StopLocalDevRegistration stops all runs/peers when a registration is removed,
// or closes stale peers whose generation changed while keeping active runs live.
func (s *Service) StopLocalDevRegistration(registrationHandle string, sourceGeneration, declarationGeneration uint64, removed bool) {
	if s == nil || strings.TrimSpace(registrationHandle) == "" {
		return
	}
	var cancels []context.CancelFunc
	var peers []*Peer
	s.devMu.Lock()
	if removed {
		for runID, run := range s.activeWebDevRuns {
			if run != nil && run.registrationHandle == registrationHandle {
				delete(s.activeWebDevRuns, runID)
				cancels = append(cancels, run.cancel)
			}
		}
	}
	for id, record := range s.devPeers {
		if record == nil || record.registrationHandle != registrationHandle {
			continue
		}
		if removed || record.sourceGeneration != sourceGeneration || record.declarationGeneration != declarationGeneration {
			delete(s.devPeers, id)
			if record.peer != nil {
				peers = append(peers, record.peer)
			}
		}
	}
	s.devMu.Unlock()
	for _, cancel := range cancels {
		cancel()
	}
	for _, peer := range peers {
		peer.Close()
	}
}

// StopAllLocalDevRuns invalidates every active local dev Web run and closes all
// devPeers synchronously (used on Developer Mode off and Runtime shutdown).
func (s *Service) StopAllLocalDevRuns() {
	if s == nil {
		return
	}
	var cancels []context.CancelFunc
	var peers []*Peer
	s.devMu.Lock()
	for runID, run := range s.activeWebDevRuns {
		delete(s.activeWebDevRuns, runID)
		if run != nil && run.cancel != nil {
			cancels = append(cancels, run.cancel)
		}
	}
	for id, record := range s.devPeers {
		delete(s.devPeers, id)
		if record != nil && record.peer != nil {
			peers = append(peers, record.peer)
		}
	}
	s.devMu.Unlock()
	for _, cancel := range cancels {
		cancel()
	}
	for _, peer := range peers {
		peer.Close()
	}
}

func (s *Service) LiveLocalDevPeersForSubject(subject string) []*Peer {
	if s == nil || strings.TrimSpace(subject) == "" {
		return nil
	}
	s.devMu.Lock()
	defer s.devMu.Unlock()
	var live []*Peer
	for _, record := range s.devPeers {
		if record == nil || record.peer == nil {
			continue
		}
		if info, _, ready := record.peer.ConnectionSnapshot(); ready && info.DevLocal && info.Registration.RegisteredAppSubject == subject {
			live = append(live, record.peer)
		}
	}
	return live
}

func (s *Service) LocalDevPeerByID(connectionID string) *Peer {
	if s == nil || strings.TrimSpace(connectionID) == "" {
		return nil
	}
	s.devMu.Lock()
	defer s.devMu.Unlock()
	record := s.devPeers[connectionID]
	if record == nil {
		return nil
	}
	return record.peer
}

func validateLocalDevOrigin(raw string) (string, error) {
	if raw == "" || raw != strings.TrimSpace(raw) {
		return "", ErrLocalDevOriginInvalid
	}
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Scheme != "http" || parsed.User != nil || parsed.Host == "" ||
		parsed.Path != "" || parsed.RawPath != "" || parsed.RawQuery != "" || parsed.Fragment != "" || parsed.Opaque != "" {
		return "", ErrLocalDevOriginInvalid
	}
	host := strings.ToLower(parsed.Hostname())
	if !isLoopbackDevHost(host) {
		return "", ErrLocalDevOriginInvalid
	}
	if port := parsed.Port(); port != "" {
		portNum, convErr := strconv.Atoi(port)
		if convErr != nil || portNum <= 0 || portNum > 65535 {
			return "", ErrLocalDevOriginInvalid
		}
	}
	return "http://" + parsed.Host, nil
}

func isLoopbackDevHost(host string) bool {
	if host == "127.0.0.1" || host == "localhost" || host == "::1" {
		return true
	}
	if !strings.HasSuffix(host, ".localhost") {
		return false
	}
	prefix := strings.TrimSuffix(host, ".localhost")
	if prefix == "" {
		return false
	}
	for _, label := range strings.Split(prefix, ".") {
		if len(label) == 0 || len(label) > 63 || label[0] == '-' || label[len(label)-1] == '-' {
			return false
		}
		for i := 0; i < len(label); i++ {
			c := label[i]
			if !((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-') {
				return false
			}
		}
	}
	return true
}
