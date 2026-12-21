package remoteaccess

import (
	"context"
	"errors"
	"log/slog"
	"math/rand/v2"
	"net"
	"sort"
	"strconv"
	"sync"
	"time"

	realmv1 "github.com/nimiplatform/nimi/runtime/gen/realm/v1"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/auditlog"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappkernel"
	"github.com/nimiplatform/nimi/runtime/internal/protectedlocal"
	"github.com/nimiplatform/nimi/runtime/internal/protectedprincipal"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"github.com/pion/ice/v4"
	"github.com/pion/webrtc/v4"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/structpb"
	"google.golang.org/protobuf/types/known/timestamppb"
)

const (
	heartbeatInterval           = 5 * time.Second
	presenceWindow              = 20 * time.Second
	activeSyncInterval          = 20 * time.Second
	maxControlBackoff           = 30 * time.Second
	remoteICEMaxBindingRequests = 60
	remoteSTUNGatherTimeout     = 3 * time.Second
)

func remoteCandidateIPAllowed(ip net.IP) bool {
	if ip == nil {
		return false
	}
	if ip.IsLoopback() {
		return true
	}
	return !ip.IsLinkLocalUnicast() && !ip.IsLinkLocalMulticast() && !ip.IsUnspecified() && !ip.IsMulticast()
}

func remotePeerAPI() *webrtc.API {
	var settings webrtc.SettingEngine
	settings.SetIncludeLoopbackCandidate(true)
	settings.SetICEMaxBindingRequests(remoteICEMaxBindingRequests)
	settings.SetSTUNGatherTimeout(remoteSTUNGatherTimeout)
	settings.SetICEMulticastDNSMode(ice.MulticastDNSModeDisabled)
	settings.SetIPFilter(remoteCandidateIPAllowed)
	return webrtc.NewAPI(webrtc.WithSettingEngine(settings))
}

type pendingOffer struct {
	offer    realmv1.RuntimeConnectionOfferDto
	deadline time.Time
	stunURLs []string
}
type peerWork struct {
	cancel              context.CancelFunc
	contextID, clientID string
}
type hostRun struct {
	ctx               context.Context
	cancel            context.CancelFunc
	scope             localappkernel.RemoteAccessScope
	accountGeneration uint64
	primaryHostEpoch  uint64
	control           *accountservice.PrimaryRuntimeControl
	state             runtimev1.RemoteAccessConnectionState
	reason            string
	blocked           bool
	presenceUntil     time.Time
	signalRevision    string
	nextSync          time.Time
	forceSync         bool
	registerRetry     controlRetry
	heartbeatRetry    controlRetry
	syncRetry         controlRetry
	pending           map[string]pendingOffer
	awaitingReported  map[string]struct{}
	working           map[string]peerWork
	peers             map[string]*Peer
}

// The three control operations keep independent retry windows. A successful
// heartbeat does not reset a failed authorization sync.
type controlRetry struct {
	next  time.Time
	delay time.Duration
}

func (r *controlRetry) failed(now time.Time) {
	if r.delay == 0 {
		r.delay = heartbeatInterval
	} else {
		r.delay = min(2*r.delay, maxControlBackoff)
	}
	r.next = now.Add(r.delay)
}

func (r *controlRetry) ready(now time.Time) bool { return !now.Before(r.next) }

func (r *hostRun) syncDue(now time.Time, active, changed bool) bool {
	return r.syncRetry.ready(now) && (changed || active && (r.forceSync || r.syncRetry.delay > 0 || !now.Before(r.nextSync)))
}

type Service struct {
	runtimev1.UnimplementedRuntimeRemoteAccessServiceServer
	account          *accountservice.Service
	kernel           *localappkernel.Kernel
	dispatch         Dispatcher
	logger           *slog.Logger
	audit            *auditlog.Store
	instance         protectedlocal.Identifier
	ctx              context.Context
	cancel           context.CancelFunc
	wake             chan struct{}
	stepDelay        func() time.Duration
	onStep           func(active bool)
	mu               sync.Mutex
	run              *hostRun
	devMu            sync.Mutex
	activeWebDevRuns map[protectedlocal.Identifier]*localDevWebRun
	devPeers         map[string]*localDevPeerRecord
	tunnel           *tunnelManager
	declaredRoutesFn func(context.Context, string) ([]*runtimev1.RemoteTunnelRouteRule, error)
	wg               sync.WaitGroup
	start            sync.Once
	close            sync.Once
}

func New(account *accountservice.Service, kernel *localappkernel.Kernel, instance protectedlocal.Identifier, dispatch Dispatcher, logger *slog.Logger, audit *auditlog.Store) *Service {
	ctx, cancel := context.WithCancel(context.Background())
	return &Service{
		account:          account,
		kernel:           kernel,
		instance:         instance,
		dispatch:         dispatch,
		logger:           logger,
		audit:            audit,
		ctx:              ctx,
		cancel:           cancel,
		wake:             make(chan struct{}, 1),
		activeWebDevRuns: make(map[protectedlocal.Identifier]*localDevWebRun),
		devPeers:         make(map[string]*localDevPeerRecord),
		tunnel:           newTunnelManager(),
	}
}

// SetDeclaredTunnelRoutesResolver wires verified manifest route lookup so
// ServeLocalAppTunnel always intersects Host-proposed routes against nimi.app.yaml.
func (s *Service) SetDeclaredTunnelRoutesResolver(fn func(context.Context, string) ([]*runtimev1.RemoteTunnelRouteRule, error)) {
	if s == nil {
		return
	}
	s.mu.Lock()
	s.declaredRoutesFn = fn
	s.mu.Unlock()
}
func (s *Service) nextStepDelay() time.Duration {
	if s.stepDelay != nil {
		return s.stepDelay()
	}
	return heartbeatInterval + time.Duration(rand.Int64N(int64(time.Second))) - 500*time.Millisecond
}
func (s *Service) available() bool {
	return s != nil && s.ctx.Err() == nil && s.account != nil && s.kernel != nil && s.dispatch != nil && s.instance != (protectedlocal.Identifier{})
}
func (s *Service) Start() {
	if !s.available() || s.ctx.Err() != nil {
		return
	}
	s.start.Do(func() {
		var accountWake <-chan struct{}
		var unsubscribeAccount func()
		if s.account != nil {
			accountWake, unsubscribeAccount = s.account.SubscribeStateChange()
		}
		s.wg.Add(1)
		go func() {
			defer s.wg.Done()
			if unsubscribeAccount != nil {
				defer unsubscribeAccount()
			}
			var timer *time.Timer
			stopTimer := func() {
				if timer != nil {
					timer.Stop()
					timer = nil
				}
			}
			defer stopTimer()
			for {
				active := s.step()
				if s.onStep != nil {
					s.onStep(active)
				}
				if s.ctx.Err() != nil {
					return
				}
				if !active {
					stopTimer()
					select {
					case <-s.ctx.Done():
						return
					case <-s.wake:
					case <-accountWake:
					}
					continue
				}
				delay := s.nextStepDelay()
				if timer == nil {
					timer = time.NewTimer(delay)
				} else {
					timer.Reset(delay)
				}
				select {
				case <-s.ctx.Done():
					return
				case <-timer.C:
				case <-s.wake:
					stopTimer()
				case <-accountWake:
					stopTimer()
				}
			}
		}()
	})
}
func (s *Service) Close() {
	if s == nil {
		return
	}
	s.close.Do(func() {
		s.cancel()
		if s.tunnel != nil {
			s.tunnel.Close()
		}
		s.stopRun()
		s.StopAllLocalDevRuns()
		s.wg.Wait()
	})
}
func (s *Service) changed() {
	s.mu.Lock()
	if s.run != nil {
		s.run.forceSync = true
	}
	s.mu.Unlock()
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

func (s *Service) hostRunInvalidated(run *hostRun) bool {
	if run == nil {
		return false
	}
	s.mu.Lock()
	control := run.control
	s.mu.Unlock()
	if control == nil {
		return false
	}
	select {
	case <-control.State().Invalidated:
		return true
	default:
		return false
	}
}

// @nimi-authority: rule.nimi.runtime.remote-access.primary-control
// step returns true while remote access requires periodic control ticks and
// false when the loop should sleep until remote access or account state changes.
func (s *Service) step() bool {
	accountID, realmID, selected := s.account.RemoteAccessSettingsOwner()
	if !selected || s.ctx.Err() != nil {
		s.stopRun()
		return false
	}
	settings, err := s.kernel.RemoteAccess().Settings(s.ctx, realmID, accountID)
	if err != nil {
		s.stopRun()
		return true
	}
	if !settings.Enabled {
		s.stopRun()
		return false
	}
	scope := localappkernel.RemoteAccessScope{RealmEnvironmentID: realmID, AccountID: accountID, BindingID: settings.BindingID}
	_, accountGeneration, _, _ := s.account.BindAuthenticatedRuntimeGeneration(s.ctx)
	primaryHostEpoch := s.account.PrimaryHostIdentityEpoch()
	s.mu.Lock()
	current := s.run
	s.mu.Unlock()
	if current != nil && (current.scope != scope ||
		current.accountGeneration != accountGeneration ||
		current.primaryHostEpoch != primaryHostEpoch ||
		s.hostRunInvalidated(current)) {
		s.stopRun()
		current = nil
	}
	if current == nil {
		ctx, cancel := context.WithCancel(s.ctx)
		current = &hostRun{ctx: ctx, cancel: cancel, scope: scope, accountGeneration: accountGeneration, primaryHostEpoch: primaryHostEpoch, state: runtimev1.RemoteAccessConnectionState_REMOTE_ACCESS_CONNECTION_STATE_CONNECTING,
			pending: make(map[string]pendingOffer), awaitingReported: make(map[string]struct{}), working: make(map[string]peerWork), peers: make(map[string]*Peer)}
		s.mu.Lock()
		if s.ctx.Err() != nil {
			s.mu.Unlock()
			cancel()
			return false
		}
		s.run = current
		s.mu.Unlock()
	}
	s.mu.Lock()
	blocked, control := current.blocked, current.control
	s.mu.Unlock()
	if blocked {
		return false
	}
	if control == nil {
		if !current.registerRetry.ready(time.Now()) {
			return true
		}
		control, err = s.account.BindPrimaryRuntimeControl(current.ctx)
		if err != nil {
			// An absent/non-matching host identity needs an explicit owner action.
			// Re-reading it every tick cannot repair custody and exhausts discovery's quota.
			if status.Code(err) == codes.FailedPrecondition {
				s.mu.Lock()
				if s.run == current {
					current.blocked = true
				}
				s.mu.Unlock()
				s.registerFailure(current, err)
				return false
			}
			s.registerFailure(current, err)
			if _, _, selected := s.account.RemoteAccessSettingsOwner(); !selected {
				s.stopRun()
				return false
			}
			return true
		}
		bound := control.State()
		if bound.AccountID != scope.AccountID || bound.RealmEnvironmentID != scope.RealmEnvironmentID || bound.BindingID != scope.BindingID {
			s.mu.Lock()
			if s.run == current {
				current.blocked = true
			}
			s.mu.Unlock()
			s.controlFailure(current, "PRIMARY_RUNTIME_CHANGED", denied())
			return false
		}
		if err := s.account.RegisterPrimaryRuntimeControl(current.ctx, control); err != nil {
			s.registerFailure(current, err)
			if _, _, selected := s.account.RemoteAccessSettingsOwner(); !selected {
				s.stopRun()
				return false
			}
			return true
		}
		s.mu.Lock()
		if s.run != current {
			s.mu.Unlock()
			return true
		}
		current.control = control
		current.registerRetry = controlRetry{}
		current.heartbeatRetry = controlRetry{}
		current.syncRetry = controlRetry{}
		current.signalRevision = ""
		current.nextSync = time.Time{}
		current.pending = make(map[string]pendingOffer)
		current.awaitingReported = make(map[string]struct{})
		for _, work := range current.working {
			work.cancel()
		}
		s.mu.Unlock()
	}
	bound := control.State()
	select {
	case <-bound.Invalidated:
		s.stopRun()
		_, _, selected := s.account.RemoteAccessSettingsOwner()
		return selected
	default:
	}
	sent := time.Now()
	if !current.heartbeatRetry.ready(sent) {
		return true
	}
	heartbeat, err := s.account.HeartbeatPrimaryRuntimeControl(current.ctx, control, current.signalRevision)
	if err != nil {
		current.heartbeatRetry.failed(time.Now())
		s.controlFailure(current, "REALM_UNAVAILABLE", err)
		if _, _, selected := s.account.RemoteAccessSettingsOwner(); !selected {
			s.stopRun()
			return false
		}
		return true
	}
	current.heartbeatRetry = controlRetry{}
	s.mu.Lock()
	if s.run != current || current.ctx.Err() != nil {
		s.mu.Unlock()
		return true
	}
	if heartbeat == "register_required" {
		current.control = nil
		current.pending = make(map[string]pendingOffer)
		current.awaitingReported = make(map[string]struct{})
		for _, work := range current.working {
			work.cancel()
		}
		current.state = runtimev1.RemoteAccessConnectionState_REMOTE_ACCESS_CONNECTION_STATE_CONNECTING
		s.mu.Unlock()
		return true
	}
	current.presenceUntil = sent.Add(presenceWindow)
	current.state = runtimev1.RemoteAccessConnectionState_REMOTE_ACCESS_CONNECTION_STATE_LISTENING
	current.reason = ""
	for id, pending := range current.pending {
		if !accountservice.PrimaryRuntimeDeadlineLive(pending.deadline) {
			delete(current.pending, id)
			delete(current.awaitingReported, id)
		}
	}
	ids := make(map[string]bool)
	for id, peer := range current.peers {
		if info, live := peer.Snapshot(); live {
			ids[info.ContextID] = true
		} else {
			delete(current.peers, id)
			go peer.Close()
		}
	}
	for _, work := range current.working {
		ids[work.contextID] = true
	}
	active := len(ids) > 0 || len(current.pending) > 0
	due := current.syncDue(time.Now(), active, heartbeat == "sync_required")
	if due {
		current.forceSync = false
	}
	s.mu.Unlock()
	if !due {
		return true
	}
	current.nextSync = time.Now().Add(activeSyncInterval)
	contextIDs := make([]string, 0, len(ids))
	for id := range ids {
		contextIDs = append(contextIDs, id)
	}
	sort.Strings(contextIDs)
	sync, err := s.account.SyncPrimaryRuntimeConnections(current.ctx, control, contextIDs)
	if err != nil {
		current.syncRetry.failed(time.Now())
		s.controlFailure(current, "REALM_UNAVAILABLE", err)
		if _, _, selected := s.account.RemoteAccessSettingsOwner(); !selected {
			s.stopRun()
			return false
		}
		return true
	}
	current.syncRetry = controlRetry{}
	s.applySync(current, sync)
	return true
}

func (s *Service) registerFailure(run *hostRun, err error) {
	run.registerRetry.failed(time.Now())
	s.controlFailure(run, "PRIMARY_RUNTIME_UNAVAILABLE", err)
}

func (s *Service) controlFailure(run *hostRun, reason string, cause error) {
	s.mu.Lock()
	var peers []*Peer
	if s.run == run {
		run.state = runtimev1.RemoteAccessConnectionState_REMOTE_ACCESS_CONNECTION_STATE_UNAVAILABLE
		run.reason = reason
		switch status.Code(cause) {
		case codes.PermissionDenied, codes.Unauthenticated, codes.Aborted:
			run.pending = make(map[string]pendingOffer)
			run.awaitingReported = make(map[string]struct{})
			for _, peer := range run.peers {
				peers = append(peers, peer)
			}
			run.peers = make(map[string]*Peer)
			for _, work := range run.working {
				work.cancel()
			}
			run.control = nil
		}
	}
	s.mu.Unlock()
	for _, peer := range peers {
		if s.tunnel != nil {
			s.tunnel.DetachPeer(peer, runtimev1.RemoteTunnelResetCode_REMOTE_TUNNEL_RESET_CODE_SOURCE_PAUSED)
		}
		peer.Close()
	}
}

func (s *Service) applySync(run *hostRun, poll *accountservice.PrimaryRuntimeSync) {
	serverTime, _ := time.Parse(time.RFC3339Nano, poll.Projection.ServerTime)
	live := make(map[string]realmv1.RuntimeClientContextDto)
	for _, item := range poll.Projection.Contexts {
		live[item.ContextId] = item
	}
	s.mu.Lock()
	if s.run != run || run.ctx.Err() != nil {
		s.mu.Unlock()
		return
	}
	run.state = runtimev1.RemoteAccessConnectionState_REMOTE_ACCESS_CONNECTION_STATE_LISTENING
	run.reason = ""
	run.signalRevision = poll.Projection.SignalRevision
	for id, peer := range run.peers {
		info, current := peer.Snapshot()
		item, exists := live[info.ContextID]
		if !current || !exists || !sameSource(info.Source, item.Source) {
			delete(run.peers, id)
			go peer.Close()
			continue
		}
		peer.renew(clientDeadline(poll, &item, serverTime))
	}
	for _, work := range run.working {
		if _, ok := live[work.contextID]; !ok {
			work.cancel()
		}
	}
	run.pending = make(map[string]pendingOffer)
	for _, offer := range poll.Projection.Offers {
		if offer.Context == nil || offer.Context.Source == nil || !isNonTerminalOfferStatus(offer.Status) {
			continue
		}
		expires, _ := time.Parse(time.RFC3339Nano, offer.ExpiresAt)
		deadline := minTime(clientDeadline(poll, offer.Context, serverTime), poll.ObservedAt.Add(expires.Sub(serverTime)))
		run.pending[offer.ConnectionId] = pendingOffer{offer: offer, deadline: deadline, stunURLs: append([]string(nil), poll.Projection.StunUrls...)}
	}
	for id := range run.awaitingReported {
		if _, ok := run.pending[id]; !ok {
			delete(run.awaitingReported, id)
		}
	}
	toTry := make([]pendingOffer, 0, len(run.pending))
	for id, pending := range run.pending {
		if _, busy := run.working[id]; !busy && run.peers[id] == nil {
			toTry = append(toTry, pending)
		}
	}
	s.mu.Unlock()
	for _, pending := range toTry {
		registration, source, boundWakeSelector, err := s.confirmedSource(run.ctx, run.scope, pending.offer.Context)
		if err != nil && pending.offer.Context.OwnerApprovedBindingId != "" {
			if _, autoErr := s.tryAutoConfirmTier1Source(run, pending); autoErr == nil {
				registration, source, boundWakeSelector, err = s.confirmedSource(run.ctx, run.scope, pending.offer.Context)
			}
		}
		if err != nil {
			access, accessErr := s.kernel.RemoteAccess().Source(run.ctx, run.scope, pending.offer.Context.ClientId)
			if accessErr == nil && access.Paused {
				s.mu.Lock()
				control := run.control
				s.mu.Unlock()
				if control != nil && s.account != nil && s.account.AnswerPrimaryRuntimeConnection(run.ctx, control, pending.offer.ConnectionId, "", "SOURCE_NOT_ALLOWED") == nil {
					s.mu.Lock()
					delete(run.pending, pending.offer.ConnectionId)
					delete(run.awaitingReported, pending.offer.ConnectionId)
					s.mu.Unlock()
				}
				continue
			}
			if pending.offer.Status != "awaiting_pc_approval" &&
				pending.offer.Context.AccountId == run.scope.AccountID &&
				pending.offer.Context.RealmEnvironmentId == run.scope.RealmEnvironmentID &&
				accountservice.PrimaryRuntimeDeadlineLive(pending.deadline) {
				s.mu.Lock()
				control := run.control
				_, alreadyReported := run.awaitingReported[pending.offer.ConnectionId]
				activeRun := s.run == run && run.ctx.Err() == nil
				s.mu.Unlock()
				if activeRun && control != nil && !alreadyReported && s.account != nil {
					if s.account.UpdatePrimaryRuntimeConnectionStatus(run.ctx, control, pending.offer.ConnectionId, "awaiting_pc_approval") == nil {
						s.mu.Lock()
						if s.run == run && run.ctx.Err() == nil {
							if run.awaitingReported == nil {
								run.awaitingReported = make(map[string]struct{})
							}
							run.awaitingReported[pending.offer.ConnectionId] = struct{}{}
							if currentPending, ok := run.pending[pending.offer.ConnectionId]; ok {
								currentPending.offer.Status = "awaiting_pc_approval"
								run.pending[pending.offer.ConnectionId] = currentPending
							}
						}
						s.mu.Unlock()
					}
				}
			}
			continue
		}
		s.mu.Lock()
		if s.run != run || run.ctx.Err() != nil || run.peers[pending.offer.ConnectionId] != nil {
			s.mu.Unlock()
			continue
		}
		if _, busy := run.working[pending.offer.ConnectionId]; busy || len(run.peers)+len(run.working) >= 64 {
			s.mu.Unlock()
			continue
		}
		ctx, cancel := context.WithDeadline(run.ctx, pending.deadline)
		run.working[pending.offer.ConnectionId] = peerWork{cancel: cancel, contextID: pending.offer.Context.ContextId, clientID: source.ClientID}
		s.wg.Add(1)
		s.mu.Unlock()
		go s.connect(run, ctx, cancel, pending, registration, source, boundWakeSelector)
	}
}

func (s *Service) connect(run *hostRun, ctx context.Context, cancel context.CancelFunc, pending pendingOffer, registration localappkernel.Registration, source localappkernel.RemoteSource, boundWakeSelector string) {
	defer s.wg.Done()
	defer cancel()
	defer func() { s.mu.Lock(); delete(run.working, pending.offer.ConnectionId); s.mu.Unlock() }()
	s.mu.Lock()
	control := run.control
	s.mu.Unlock()
	if control == nil || !s.account.PrimaryControlOnlineCredentialsLive(control) {
		return
	}
	bound := control.State()
	info := PeerInfo{Scope: run.scope, ContextID: pending.offer.Context.ContextId, AccountGeneration: bound.AccountGeneration, AccountInvalidated: bound.Invalidated,
		Registration: registration, Source: source, BoundWakeLaunchSelector: boundWakeSelector, RuntimeInstanceID: s.instance, Deadline: pending.deadline}
	peer, answer, err := newPeer(run.ctx, ctx, remotePeerAPI(), info, pending.offer.OfferSdp, pending.stunURLs, s.dispatch)
	if err != nil {
		if ctx.Err() == nil {
			_ = s.account.AnswerPrimaryRuntimeConnection(ctx, control, pending.offer.ConnectionId, "", "DIRECT_CONNECTION_UNAVAILABLE")
		}
		return
	}
	peer.mu.Lock()
	peer.tunnelAttach = s.attachPeerTunnelChannel
	peer.mu.Unlock()
	if _, _, _, err = s.confirmedSource(ctx, run.scope, pending.offer.Context); err != nil {
		peer.Close()
		return
	}
	if err = s.account.AnswerPrimaryRuntimeConnection(ctx, control, pending.offer.ConnectionId, answer, ""); err != nil {
		peer.Close()
		return
	}
	s.publishPeer(run, ctx, pending.offer.ConnectionId, peer)
}

// A new peer needs its own current authorization even when the offer was
// approved near expiry. The wake requests validation without extending rights.
func (s *Service) publishPeer(run *hostRun, ctx context.Context, connectionID string, peer *Peer) {
	s.mu.Lock()
	if s.run != run || ctx.Err() != nil {
		s.mu.Unlock()
		peer.Close()
		return
	}
	run.peers[connectionID] = peer
	delete(run.pending, connectionID)
	delete(run.awaitingReported, connectionID)
	s.mu.Unlock()
	s.changed()
}

func clientDeadline(poll *accountservice.PrimaryRuntimeSync, item *realmv1.RuntimeClientContextDto, serverTime time.Time) time.Time {
	expires, _ := time.Parse(time.RFC3339Nano, item.ExpiresAt)
	return minTime(poll.AuthorityDeadline, poll.ObservedAt.Add(expires.Sub(serverTime)))
}
func minTime(a, b time.Time) time.Time {
	if a.Before(b) {
		return a
	}
	return b
}
func sameSource(source localappkernel.RemoteSource, actual *realmv1.RuntimeClientSourceDto) bool {
	return actual != nil && source.ClientID == actual.ClientId && source.SourceRevision == uint64(actual.SourceRevision) && source.Role == actual.Role && source.Origin == actual.Origin && source.RedirectURI == actual.RedirectUri
}

func (s *Service) confirmedSource(ctx context.Context, scope localappkernel.RemoteAccessScope, client *realmv1.RuntimeClientContextDto) (localappkernel.Registration, localappkernel.RemoteSource, string, error) {
	if client == nil || client.Source == nil || client.AccountId != scope.AccountID || client.RealmEnvironmentId != scope.RealmEnvironmentID {
		return localappkernel.Registration{}, localappkernel.RemoteSource{}, "", localappkernel.ErrStateConflict
	}
	access, err := s.kernel.RemoteAccess().Source(ctx, scope, client.ClientId)
	if err != nil || access.Paused || access.ApprovedRevision != uint64(client.Source.SourceRevision) {
		return localappkernel.Registration{}, localappkernel.RemoteSource{}, "", localappkernel.ErrStateConflict
	}
	registration, err := s.kernel.Registrations().GetActiveByHandle(ctx, access.RegistrationHandle)
	if err != nil {
		return registration, localappkernel.RemoteSource{}, "", err
	}
	source, err := s.kernel.Registrations().RemoteSource(ctx, access.RegistrationHandle)
	if err != nil || registration.AppID != client.AppId || !sameSource(source, client.Source) {
		return registration, source, "", localappkernel.ErrStateConflict
	}
	return registration, source, access.BoundWakeLaunchSelector, nil
}

// The synchronized consent belongs to the Realm owner and the exact host run
// that received it. A background poll has no Desktop caller.
func (s *Service) tryAutoConfirmTier1Source(run *hostRun, pending pendingOffer) (*runtimev1.ErrorInfo, error) {
	client := pending.offer.Context
	if client.OwnerApprovedBindingId == "" || client.OwnerApprovedBindingId != run.scope.BindingID ||
		client.Primary == nil || client.Primary.BindingId != run.scope.BindingID ||
		!localappkernel.IsTier1AutoApprovalEligible(client.Source.Role, client.Source.AppAccess) {
		return nil, denied()
	}
	actor := managementActor{accountID: run.scope.AccountID, realmID: run.scope.RealmEnvironmentID,
		generation: run.accountGeneration, role: "realm-owner"}
	return s.confirmSource(run.ctx, actor, run, pending, localappkernel.ConfirmRegistrationOptions{AutoApproved: true, RejectPaused: true})
}

func isNonTerminalOfferStatus(offerStatus string) bool {
	return offerStatus == "" || offerStatus == "pending" || offerStatus == "awaiting_pc_approval"
}

func (s *Service) stopRun() {
	s.mu.Lock()
	run := s.run
	s.run = nil
	s.mu.Unlock()
	if run == nil {
		return
	}
	run.cancel()
	s.mu.Lock()
	peers := make([]*Peer, 0, len(run.peers))
	for _, peer := range run.peers {
		peers = append(peers, peer)
	}
	s.mu.Unlock()
	for _, peer := range peers {
		if s.tunnel != nil {
			s.tunnel.DetachPeer(peer, runtimev1.RemoteTunnelResetCode_REMOTE_TUNNEL_RESET_CODE_SOURCE_PAUSED)
		}
		peer.Close()
	}
}
func (s *Service) invalidateSource(scope localappkernel.RemoteAccessScope, clientID string) {
	s.mu.Lock()
	run := s.run
	if run == nil || run.scope != scope {
		s.mu.Unlock()
		return
	}
	var peers []*Peer
	for id, peer := range run.peers {
		info, _ := peer.Snapshot()
		if info.Source.ClientID == clientID {
			delete(run.peers, id)
			peers = append(peers, peer)
		}
	}
	for _, work := range run.working {
		if work.clientID == clientID {
			work.cancel()
		}
	}
	s.mu.Unlock()
	for _, peer := range peers {
		if s.tunnel != nil {
			s.tunnel.DetachPeer(peer, runtimev1.RemoteTunnelResetCode_REMOTE_TUNNEL_RESET_CODE_SOURCE_PAUSED)
		}
		peer.Close()
	}
}

func (s *Service) caller(ctx context.Context, homeOnly bool) (protectedprincipal.Principal, error) {
	if !s.available() {
		return protectedprincipal.Principal{}, unavailable()
	}
	p, ok := protectedprincipal.FromContext(ctx)
	if !ok || (homeOnly && !p.IsDesktopAccountProduct()) || (!homeOnly && !p.IsRuntimeOwnerManager()) {
		return p, denied()
	}
	current, generation, live := s.account.AuthenticatedRuntimeSecurityContext(ctx)
	if !live || current.AccountId != p.AccountID || current.RealmEnvironmentId != p.RealmEnvironment || generation != p.AccountGeneration {
		return p, denied()
	}
	return p, nil
}

// @nimi-authority: rule.nimi.runtime.remote-access.source-admission
func (s *Service) GetRemoteAccessState(ctx context.Context, _ *runtimev1.GetRemoteAccessStateRequest) (*runtimev1.GetRemoteAccessStateResponse, error) {
	p, err := s.caller(ctx, false)
	if err != nil {
		return nil, err
	}
	return s.state(ctx, p)
}
func (s *Service) state(ctx context.Context, p protectedprincipal.Principal) (*runtimev1.GetRemoteAccessStateResponse, error) {
	settings, err := s.kernel.RemoteAccess().Settings(ctx, p.RealmEnvironment, p.AccountID)
	if err != nil {
		return nil, unavailable()
	}
	result := &runtimev1.GetRemoteAccessStateResponse{Enabled: settings.Enabled, BindingId: settings.BindingID, ConnectionState: runtimev1.RemoteAccessConnectionState_REMOTE_ACCESS_CONNECTION_STATE_DISABLED}
	if settings.BindingID == "" {
		return result, nil
	}
	scope := localappkernel.RemoteAccessScope{RealmEnvironmentID: p.RealmEnvironment, AccountID: p.AccountID, BindingID: settings.BindingID}
	entries, err := s.kernel.RemoteAccess().Sources(ctx, scope)
	if err != nil {
		return nil, unavailable()
	}
	wakePolicies, err := s.kernel.RemoteAccess().WakePolicies(ctx, scope)
	if err != nil {
		return nil, unavailable()
	}
	wakeBySelector := make(map[string]localappkernel.RemoteWakePolicy, len(wakePolicies))
	for _, wp := range wakePolicies {
		wakeBySelector[wp.LaunchSelector] = wp
		if p.IsDesktopAccountProduct() {
			result.WakePolicies = append(result.WakePolicies, &runtimev1.RemoteWakePolicyProjection{
				LaunchSelector:  []byte(wp.LaunchSelector),
				AppId:           wp.AppID,
				AllowRemoteWake: wp.AllowRemoteWake,
			})
		}
	}
	rows := make(map[string]*runtimev1.RemoteAccessSource)
	for _, entry := range entries {
		registration, regErr := s.kernel.Registrations().GetActiveByHandle(ctx, entry.RegistrationHandle)
		source, sourceErr := s.kernel.Registrations().RemoteSource(ctx, entry.RegistrationHandle)
		if regErr != nil || sourceErr != nil {
			return nil, unavailable()
		}
		state := runtimev1.RemoteSourceAccessState_REMOTE_SOURCE_ACCESS_STATE_ALLOWED
		if entry.Paused {
			state = runtimev1.RemoteSourceAccessState_REMOTE_SOURCE_ACCESS_STATE_PAUSED
		}
		if entry.ApprovedRevision != source.SourceRevision {
			state = runtimev1.RemoteSourceAccessState_REMOTE_SOURCE_ACCESS_STATE_CHANGED
		}
		row := &runtimev1.RemoteAccessSource{
			ClientId:               source.ClientID,
			AppId:                  registration.AppID,
			DisplayName:            registration.DisplayName,
			Origin:                 source.Origin,
			OfficialManager:        source.Role == "official_manager",
			SourceRevision:         source.SourceRevision,
			AppAccess:              registration.RawDeclaration,
			CapabilityContractRefs: source.CapabilityContractRefs,
			State:                  state,
			AutoApproved:           entry.AutoApproved,
		}
		if entry.BoundWakeLaunchSelector != "" {
			if wp, ok := wakeBySelector[entry.BoundWakeLaunchSelector]; ok {
				row.RemoteWakeAllowed = wp.AllowRemoteWake
			}
			// Bound launch_selector is strictly Home-only; never expose to remote managers.
			if p.IsDesktopAccountProduct() {
				row.BoundWakeLaunchSelector = []byte(entry.BoundWakeLaunchSelector)
			}
		}
		rows[source.ClientID] = row
	}
	_, _, onlineEligible := s.account.RemoteAccessSettingsOwner()
	s.mu.Lock()
	run := s.run
	var runControl *accountservice.PrimaryRuntimeControl
	if settings.Enabled {
		if onlineEligible {
			result.ConnectionState = runtimev1.RemoteAccessConnectionState_REMOTE_ACCESS_CONNECTION_STATE_CONNECTING
		} else {
			result.ConnectionState = runtimev1.RemoteAccessConnectionState_REMOTE_ACCESS_CONNECTION_STATE_UNAVAILABLE
			result.ReasonCode = "PRIMARY_RUNTIME_UNAVAILABLE"
		}
	}
	if run != nil && run.scope == scope {
		runControl = run.control
		result.ConnectionState, result.ReasonCode = run.state, run.reason
		if result.ConnectionState == runtimev1.RemoteAccessConnectionState_REMOTE_ACCESS_CONNECTION_STATE_LISTENING &&
			(runControl == nil || !onlineEligible || !accountservice.PrimaryRuntimeDeadlineLive(run.presenceUntil)) {
			result.ConnectionState = runtimev1.RemoteAccessConnectionState_REMOTE_ACCESS_CONNECTION_STATE_UNAVAILABLE
			result.ReasonCode = "PRIMARY_RUNTIME_UNAVAILABLE"
		}
		for id, peer := range run.peers {
			if info, connectedAt, live := peer.ConnectionSnapshot(); live {
				result.ConnectedPeers++
				result.Connections = append(result.Connections, &runtimev1.RemoteAccessConnection{
					ConnectionId: id, ClientId: info.Source.ClientID, ConnectedAt: timestamppb.New(connectedAt),
				})
			}
		}
		for id, pending := range run.pending {
			if !accountservice.PrimaryRuntimeDeadlineLive(pending.deadline) {
				continue
			}
			source := pending.offer.Context.Source
			if row := rows[source.ClientId]; row != nil && (row.State == runtimev1.RemoteSourceAccessState_REMOTE_SOURCE_ACCESS_STATE_PAUSED || (row.SourceRevision == uint64(source.SourceRevision) && row.State != runtimev1.RemoteSourceAccessState_REMOTE_SOURCE_ACCESS_STATE_CHANGED)) {
				continue
			}
			rows[source.ClientId] = &runtimev1.RemoteAccessSource{ClientId: source.ClientId, AppId: source.AppId, DisplayName: source.DisplayName, Origin: source.Origin,
				OfficialManager: source.Role == "official_manager", SourceRevision: uint64(source.SourceRevision), AppAccess: source.AppAccess, CapabilityContractRefs: source.CapabilityContractRefs,
				State: runtimev1.RemoteSourceAccessState_REMOTE_SOURCE_ACCESS_STATE_PENDING, PendingRequestId: id, PendingExpiresAt: timestamppb.New(pending.deadline)}
		}
	}
	s.mu.Unlock()
	if result.ConnectionState == runtimev1.RemoteAccessConnectionState_REMOTE_ACCESS_CONNECTION_STATE_LISTENING &&
		(runControl == nil || !s.account.PrimaryControlOnlineCredentialsLive(runControl)) {
		result.ConnectionState = runtimev1.RemoteAccessConnectionState_REMOTE_ACCESS_CONNECTION_STATE_UNAVAILABLE
		result.ReasonCode = "PRIMARY_RUNTIME_UNAVAILABLE"
	}
	for _, row := range rows {
		result.Sources = append(result.Sources, row)
	}
	sort.Slice(result.Sources, func(i, j int) bool { return result.Sources[i].ClientId < result.Sources[j].ClientId })
	sort.Slice(result.Connections, func(i, j int) bool { return result.Connections[i].ConnectionId < result.Connections[j].ConnectionId })
	if !p.Valid() {
		return nil, denied()
	}
	return result, nil
}

// @nimi-authority: rule.nimi.runtime.remote-access.connection-management
func (s *Service) DisconnectRemoteConnection(ctx context.Context, request *runtimev1.DisconnectRemoteConnectionRequest) (*runtimev1.DisconnectRemoteConnectionResponse, error) {
	p, err := s.caller(ctx, true)
	if err != nil {
		return nil, err
	}
	if request == nil || request.ConnectionId == "" || len(request.ConnectionId) > 256 || request.ExpectedBindingId == "" {
		return nil, status.Error(codes.InvalidArgument, "a current connection and primary binding are required")
	}
	scope := localappkernel.RemoteAccessScope{RealmEnvironmentID: p.RealmEnvironment, AccountID: p.AccountID, BindingID: request.ExpectedBindingId}
	var peer *Peer
	accepted, err := s.account.CommitAuthenticatedRuntimeGeneration(ctx, p.AccountID, p.RealmEnvironment, p.AccountGeneration, func() error {
		var takeErr error
		peer, takeErr = s.takeConnection(scope, p.AccountGeneration, request.ConnectionId)
		return takeErr
	})
	if err != nil {
		return nil, err
	}
	if !accepted {
		return nil, denied()
	}
	peer.Close()
	s.changed()
	state, err := s.state(ctx, p)
	if err != nil {
		return nil, err
	}
	return &runtimev1.DisconnectRemoteConnectionResponse{State: state}, nil
}

func (s *Service) takeConnection(scope localappkernel.RemoteAccessScope, generation uint64, id string) (*Peer, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	run := s.run
	if run == nil || run.ctx.Err() != nil || run.scope != scope {
		return nil, denied()
	}
	peer := run.peers[id]
	if peer == nil {
		return nil, status.Error(codes.NotFound, "remote connection is no longer available")
	}
	info, live := peer.Snapshot()
	if !live || info.AccountGeneration != generation {
		return nil, status.Error(codes.NotFound, "remote connection is no longer available")
	}
	delete(run.peers, id)
	delete(run.pending, id)
	delete(run.awaitingReported, id)
	return peer, nil
}

type managementActor struct {
	appID, accountID, realmID, role string
	generation                      uint64
	primaryHostEpoch                *uint64
}

func principalActor(p protectedprincipal.Principal) managementActor {
	role := "remote-manager"
	if p.IsDesktopAccountProduct() {
		role = "host-home"
	}
	return managementActor{appID: p.AppID, accountID: p.AccountID, realmID: p.RealmEnvironment, generation: p.AccountGeneration, role: role}
}

func (s *Service) commit(ctx context.Context, actor managementActor, operation string, fields map[string]any, action func() error) (*runtimev1.ErrorInfo, error) {
	if s.audit == nil {
		return nil, unavailable()
	}
	fields["actor_role"] = actor.role
	fields["realm_environment_id"] = actor.realmID
	fields["account_generation"] = strconv.FormatUint(actor.generation, 10)
	if actor.primaryHostEpoch != nil {
		fields["primary_host_epoch"] = strconv.FormatUint(*actor.primaryHostEpoch, 10)
	}
	payload, err := structpb.NewStruct(fields)
	if err != nil {
		return nil, unavailable()
	}
	event := &runtimev1.AuditEventRecord{AppId: actor.appID, SubjectUserId: actor.accountID, Domain: "runtime.remote-access", Operation: operation,
		ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED, Timestamp: timestamppb.New(time.Now().UTC()), Payload: payload}
	committed, err := s.audit.CommitRecorded(event, func() error {
		var accepted bool
		var effectErr error
		if actor.primaryHostEpoch != nil {
			accepted, effectErr = s.account.CommitAuthenticatedPrimaryHost(ctx, actor.accountID, actor.realmID, actor.generation, *actor.primaryHostEpoch, action)
		} else {
			accepted, effectErr = s.account.CommitAuthenticatedRuntimeGeneration(ctx, actor.accountID, actor.realmID, actor.generation, action)
		}
		if effectErr != nil {
			return effectErr
		}
		if !accepted {
			return denied()
		}
		return nil
	})
	if !committed {
		if err != nil {
			if _, ok := status.FromError(err); ok {
				return nil, err
			}
		}
		return nil, unavailable()
	}
	if err != nil {
		s.audit.ReportUnrecorded(event.Domain, event.Operation, err)
	}
	return auditlog.CommittedDiagnostic(err), nil
}

func (s *Service) SetRemoteAccessEnabled(ctx context.Context, request *runtimev1.SetRemoteAccessEnabledRequest) (*runtimev1.SetRemoteAccessEnabledResponse, error) {
	p, err := s.caller(ctx, true)
	if err != nil {
		return nil, err
	}
	if request == nil || request.ExpectedBindingId == "" {
		return nil, denied()
	}
	scope := localappkernel.RemoteAccessScope{RealmEnvironmentID: p.RealmEnvironment, AccountID: p.AccountID, BindingID: request.ExpectedBindingId}
	if request.Enabled {
		control, err := s.account.BindPrimaryRuntimeControl(ctx)
		if err != nil {
			return nil, err
		}
		current := control.State()
		if current.AccountID != p.AccountID || current.AccountGeneration != p.AccountGeneration || current.BindingID != request.ExpectedBindingId {
			return nil, denied()
		}
	} else {
		settings, err := s.kernel.RemoteAccess().Settings(ctx, p.RealmEnvironment, p.AccountID)
		if err != nil || settings.BindingID != request.ExpectedBindingId {
			return nil, denied()
		}
	}
	diagnostic, err := s.commit(ctx, principalActor(p), "remote_access.set", map[string]any{"binding_id": scope.BindingID, "enabled": request.Enabled}, func() error { return s.kernel.RemoteAccess().SetEnabled(ctx, scope, request.Enabled) })
	if err != nil {
		return nil, err
	}
	s.stopRun()
	s.changed()
	state, err := s.state(ctx, p)
	if err != nil {
		return nil, err
	}
	return &runtimev1.SetRemoteAccessEnabledResponse{State: state, AuditDiagnostic: diagnostic}, nil
}

func (s *Service) pending(p protectedprincipal.Principal, bindingID, id string) (*hostRun, pendingOffer, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	run := s.run
	if run == nil || run.accountGeneration != p.AccountGeneration || run.scope.AccountID != p.AccountID || run.scope.RealmEnvironmentID != p.RealmEnvironment || run.scope.BindingID != bindingID {
		return nil, pendingOffer{}, denied()
	}
	item, exists := run.pending[id]
	if !exists || !accountservice.PrimaryRuntimeDeadlineLive(item.deadline) {
		return nil, pendingOffer{}, unavailable()
	}
	return run, item, nil
}

func (s *Service) ConfirmRemoteSource(ctx context.Context, request *runtimev1.ConfirmRemoteSourceRequest) (*runtimev1.ConfirmRemoteSourceResponse, error) {
	p, err := s.caller(ctx, true)
	if err != nil {
		return nil, err
	}
	if request == nil {
		return nil, denied()
	}
	run, pending, err := s.pending(p, request.ExpectedBindingId, request.PendingRequestId)
	if err != nil {
		return nil, err
	}
	diagnostic, err := s.confirmSource(ctx, principalActor(p), run, pending, localappkernel.ConfirmRegistrationOptions{
		BoundWakeLaunchSelector: request.GetBoundWakeLaunchSelector(),
	})
	if err != nil {
		return nil, err
	}
	s.invalidateSource(run.scope, pending.offer.Context.ClientId)
	s.changed()
	state, err := s.state(ctx, p)
	if err != nil {
		return nil, err
	}
	return &runtimev1.ConfirmRemoteSourceResponse{State: state, AuditDiagnostic: diagnostic}, nil
}

func (s *Service) confirmSource(ctx context.Context, actor managementActor, run *hostRun, pending pendingOffer, options localappkernel.ConfirmRegistrationOptions) (*runtimev1.ErrorInfo, error) {
	client := pending.offer.Context
	source := client.Source
	if client.AccountId != run.scope.AccountID || client.RealmEnvironmentId != run.scope.RealmEnvironmentID ||
		client.ClientId != source.ClientId || client.AppId != source.AppId {
		return nil, denied()
	}
	fields := map[string]any{"binding_id": run.scope.BindingID, "client_id": source.ClientId, "source_app_id": source.AppId,
		"source_revision": source.SourceRevision, "auto_approved": options.AutoApproved}
	actor.primaryHostEpoch = &run.primaryHostEpoch
	return s.commit(ctx, actor, "remote_source.confirm", fields, func() error {
		s.mu.Lock()
		current := s.run == run && run.ctx.Err() == nil && run.pending[pending.offer.ConnectionId].offer.Context == client
		s.mu.Unlock()
		if !current || !accountservice.PrimaryRuntimeDeadlineLive(pending.deadline) {
			return denied()
		}
		settings, err := s.kernel.RemoteAccess().Settings(ctx, actor.realmID, actor.accountID)
		if err != nil || !settings.Enabled || settings.BindingID != run.scope.BindingID {
			return denied()
		}
		confirmErr := s.kernel.RemoteAccess().ConfirmRegistrationWithOptions(ctx, run.scope, localappkernel.RegisterRemoteInput{
			AppID: source.AppId, DisplayName: source.DisplayName, RealmEnvironmentID: actor.realmID, ClientID: source.ClientId, Origin: source.Origin, RedirectURI: source.RedirectUri,
			Role: source.Role, SourceRevision: uint64(source.SourceRevision), RawDeclaration: source.AppAccess, CapabilityContractRefs: source.CapabilityContractRefs,
		}, options)
		if errors.Is(confirmErr, localappkernel.ErrInvalidArgument) {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
		}
		return confirmErr
	})
}

func (s *Service) RejectRemoteSource(ctx context.Context, request *runtimev1.RejectRemoteSourceRequest) (*runtimev1.RejectRemoteSourceResponse, error) {
	p, err := s.caller(ctx, true)
	if err != nil {
		return nil, err
	}
	if request == nil {
		return nil, denied()
	}
	run, pending, err := s.pending(p, request.ExpectedBindingId, request.PendingRequestId)
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	control := run.control
	s.mu.Unlock()
	if control == nil {
		return nil, unavailable()
	}
	if err = s.account.AnswerPrimaryRuntimeConnection(ctx, control, pending.offer.ConnectionId, "", "SOURCE_NOT_ALLOWED"); err != nil {
		return nil, err
	}
	s.mu.Lock()
	delete(run.pending, pending.offer.ConnectionId)
	delete(run.awaitingReported, pending.offer.ConnectionId)
	s.mu.Unlock()
	state, err := s.state(ctx, p)
	if err != nil {
		return nil, err
	}
	return &runtimev1.RejectRemoteSourceResponse{State: state}, nil
}

func (s *Service) SetRemoteSourcePaused(ctx context.Context, request *runtimev1.SetRemoteSourcePausedRequest) (*runtimev1.SetRemoteSourcePausedResponse, error) {
	p, err := s.caller(ctx, false)
	if err != nil {
		return nil, err
	}
	if request == nil {
		return nil, denied()
	}
	scope := localappkernel.RemoteAccessScope{RealmEnvironmentID: p.RealmEnvironment, AccountID: p.AccountID, BindingID: request.ExpectedBindingId}
	diagnostic, err := s.commit(ctx, principalActor(p), "remote_source.pause", map[string]any{"binding_id": scope.BindingID, "client_id": request.ClientId, "paused": request.Paused}, func() error {
		settings, readErr := s.kernel.RemoteAccess().Settings(ctx, scope.RealmEnvironmentID, scope.AccountID)
		if readErr != nil || settings.BindingID != scope.BindingID {
			return denied()
		}
		return s.kernel.RemoteAccess().SetPaused(ctx, scope, request.ClientId, request.Paused)
	})
	if err != nil {
		return nil, err
	}
	if request.Paused {
		s.invalidateSource(scope, request.ClientId)
	}
	s.changed()
	state, err := s.state(ctx, p)
	if err != nil {
		return nil, err
	}
	return &runtimev1.SetRemoteSourcePausedResponse{State: state, AuditDiagnostic: diagnostic}, nil
}

func denied() error {
	return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_PRINCIPAL_UNAUTHORIZED)
}
func unavailable() error {
	return grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_LOCAL_APP_OWNER_UNAVAILABLE)
}
