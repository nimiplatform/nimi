package app

import (
	"context"
	"encoding/binary"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappkernel"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	"github.com/nimiplatform/nimi/runtime/internal/protectedlocal"
	"github.com/nimiplatform/nimi/runtime/internal/protectedprincipal"
	"github.com/nimiplatform/nimi/runtime/internal/remoteaccess"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/grpc/codes"
)

type remoteAppRuntimeSession struct {
	binding  localappop.SnapshotBinding
	snapshot *localappop.EffectiveAppAccessSnapshot
}

type remoteAppPeerContextKey struct{}

type localDevWebPeerManager interface {
	StartLocalDevRun(registrationHandle string, runID protectedlocal.Identifier) error
	IsLocalDevRunActive(registrationHandle string, runID protectedlocal.Identifier) bool
	ConnectLocalDevPeer(ctx context.Context, req remoteaccess.LocalDevPeerConnectRequest) (remoteaccess.LocalDevPeerConnectResult, error)
	DisconnectLocalDevPeers(registrationHandle string, runID protectedlocal.Identifier, connectionIDs []string) (uint32, error)
	StopLocalDevRun(registrationHandle string, runID protectedlocal.Identifier)
	StopLocalDevRegistration(registrationHandle string, sourceGeneration, declarationGeneration uint64, removed bool)
	StopAllLocalDevRuns()
	LiveLocalDevPeersForSubject(subject string) []*remoteaccess.Peer
}

// @nimi-authority: rule.nimi.runtime.integration.standing-permission
// Integration management can offer a live remote subject without inventing
// native Host binding. The original peer, account and source fences still own it.
func (s *Service) RemoteAppSubjectLive(ctx context.Context, subject string) bool {
	if s == nil {
		return false
	}
	live := false
	s.remoteAppSessions.Range(func(key, value any) bool {
		session := value.(*remoteAppRuntimeSession)
		if session.binding.RegisteredAppSubject != subject {
			return true
		}
		info, _, _, err := s.currentRemotePeer(ctx, key.(remoteAppPeer))
		if err == nil && info.Source.Role == "app" && info.Registration.RegisteredAppSubject == subject {
			live = true
		}
		return !live
	})
	if live || s.localDevWebPeers == nil {
		return live
	}
	for _, peer := range s.localDevWebPeers.LiveLocalDevPeersForSubject(subject) {
		info, _, _, err := s.currentRemotePeer(ctx, peer)
		if err == nil && info.DevLocal && info.Source.Role == "app" && info.Registration.RegisteredAppSubject == subject {
			return true
		}
	}
	return false
}

type remoteAppPeer interface {
	Snapshot() (remoteaccess.PeerInfo, bool)
	Done() <-chan struct{}
	Commit(context.Context, protectedlocal.Identifier, func() error) error
}

func remoteAppPeerFromContext(ctx context.Context) remoteAppPeer {
	peer, _ := ctx.Value(remoteAppPeerContextKey{}).(remoteAppPeer)
	return peer
}

func (s *Service) currentRemotePeer(ctx context.Context, peer remoteAppPeer) (remoteaccess.PeerInfo, *runtimev1.AccountProjection, <-chan struct{}, error) {
	if s == nil || s.localAppKernel == nil || peer == nil {
		return remoteaccess.PeerInfo{}, nil, nil, remoteAdmissionDenied()
	}
	info, live := peer.Snapshot()
	account, generation, invalidated, current := s.bindAuthenticatedRuntimeAccount(ctx)
	if !live || !current || generation != info.AccountGeneration || account.AccountId != info.Scope.AccountID || account.RealmEnvironmentId != info.Scope.RealmEnvironmentID {
		return info, nil, nil, remoteAdmissionDenied()
	}
	if info.DevLocal {
		if s.localDevelopment == nil || s.localDevWebPeers == nil {
			return info, nil, nil, remoteAdmissionDenied()
		}
		if err := s.localDevelopment.RequireDeveloperMode(ctx); err != nil {
			return info, nil, nil, remoteAdmissionDenied()
		}
		runID, ok := localDevelopmentIdentifierFromBytes(info.DevSupervisorRunID)
		if !ok || !s.localDevWebPeers.IsLocalDevRunActive(info.Registration.RegistrationHandle, runID) {
			return info, nil, nil, remoteAdmissionDenied()
		}
		registration, err := s.localAppKernel.Registrations().GetActiveByHandle(ctx, info.Registration.RegistrationHandle)
		if err != nil || registration.SourceClass != localappkernel.SourceClassLocalDevelopment ||
			registration.ShellKind != int32(runtimev1.LocalDevelopmentShellKind_LOCAL_DEVELOPMENT_SHELL_KIND_WEB) ||
			registration.AppID != info.Registration.AppID ||
			registration.RegisteredAppSubject != info.Registration.RegisteredAppSubject ||
			registration.SourceGeneration != info.Registration.SourceGeneration ||
			registration.DeclarationGeneration != info.Registration.DeclarationGeneration {
			return info, nil, nil, remoteAdmissionDenied()
		}
		return info, account, invalidated, nil
	}
	if !s.remoteSourceEnabled(ctx, info) {
		return info, nil, nil, remoteAdmissionDenied()
	}
	registration, err := s.localAppKernel.Registrations().GetActiveByHandle(ctx, info.Registration.RegistrationHandle)
	if err != nil || registration.SourceClass != localappkernel.SourceClassRemote || registration.AppID != info.Registration.AppID ||
		registration.RegisteredAppSubject != info.Registration.RegisteredAppSubject || registration.SourceGeneration != info.Registration.SourceGeneration ||
		registration.DeclarationGeneration != info.Registration.DeclarationGeneration {
		return info, nil, nil, remoteAdmissionDenied()
	}
	return info, account, invalidated, nil
}

func (s *Service) remoteSourceEnabled(ctx context.Context, info remoteaccess.PeerInfo) bool {
	store := s.localAppKernel.RemoteAccess()
	settings, err := store.Settings(ctx, info.Scope.RealmEnvironmentID, info.Scope.AccountID)
	if err != nil || !settings.Enabled || settings.BindingID != info.Scope.BindingID {
		return false
	}
	access, err := store.Source(ctx, info.Scope, info.Source.ClientID)
	return err == nil && !access.Paused && access.ApprovedRevision == info.Source.SourceRevision &&
		access.RegistrationHandle == info.Registration.RegistrationHandle
}

// @nimi-authority: rule.nimi.runtime.remote-access.source-admission
func (s *Service) AuthorizeRemoteAppIngress(ctx context.Context, peer *remoteaccess.Peer, ingress localappop.Ingress) (context.Context, error) {
	if peer == nil {
		return nil, remoteAdmissionDenied()
	}
	return s.authorizeRemoteAppIngress(ctx, peer, ingress)
}

func (s *Service) authorizeRemoteAppIngress(ctx context.Context, peer remoteAppPeer, ingress localappop.Ingress) (context.Context, error) {
	info, _, _, err := s.currentRemotePeer(ctx, peer)
	if err != nil {
		return nil, err
	}
	if info.Source.Role != "app" {
		return nil, remoteAdmissionDenied()
	}
	value, exists := s.remoteAppSessions.Load(peer)
	if !exists {
		binding := remoteSnapshotBinding(info)
		// Fork C / Remote boundary: remote App sessions NEVER activate agent.body.pc,
		// so strip it before constructing the effective snapshot rather than only
		// blocking primary ingress.
		remoteDomains := make([]string, 0, len(info.Registration.ActivatedDomains))
		for _, domain := range info.Registration.ActivatedDomains {
			if strings.TrimSpace(domain) == "agent.body.pc" {
				continue
			}
			remoteDomains = append(remoteDomains, domain)
		}
		snapshot, err := localappop.NewEffectiveAppAccessSnapshot(binding, remoteDomains)
		if err != nil {
			return nil, localAppIngressError(err)
		}
		candidate := &remoteAppRuntimeSession{binding: binding, snapshot: snapshot}
		var loaded bool
		value, loaded = s.remoteAppSessions.LoadOrStore(peer, candidate)
		if !loaded {
			go func() { <-peer.Done(); s.remoteAppSessions.Delete(peer) }()
		}
	}
	session := value.(*remoteAppRuntimeSession)
	admission, err := localappop.Admit(localappop.AdmissionInput{Ingress: ingress, Snapshot: session.snapshot, Current: localappop.CurrentBinding(remoteSnapshotBinding(info))})
	if err != nil {
		return nil, localAppIngressError(err)
	}
	if admission.Domain == localappop.Domain("agent.body.pc") || admission.Domain == "agent.embodiment" || admission.Operation == localappop.OperationAgentDisplayRequest {
		return nil, remoteAdmissionDenied()
	}
	capability, supported := appOperationCapability(admission)
	if !supported {
		return nil, grpcerr.WithReasonCode(codes.Unimplemented, runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNSUPPORTED)
	}
	handle, valid := localDevelopmentRegistrationIdentifier(info.Registration.RegistrationHandle)
	if !valid {
		return nil, remoteAdmissionDenied()
	}
	decision := accountservice.LocalAppCallerDecision{LocalOSUserAnchor: s.localAppKernel.LocalOSUserAnchor(), SessionID: info.SessionID,
		AppID: info.Registration.AppID, AccountID: info.Scope.AccountID, RealmEnvironmentID: info.Scope.RealmEnvironmentID,
		AccountGeneration: info.AccountGeneration, RuntimeBootEpoch: info.RuntimeInstanceID, ExpiresAt: info.Deadline,
		Operation: admission.Operation, AuthorityClass: admission.Class, OperationCapability: capability, ActivatedDomains: session.snapshot.DomainsCSV(), TrustClass: accountservice.LocalAppTrustClassRemote,
		RegistrationHandle: handle, SourceGeneration: info.Registration.SourceGeneration, DeclarationGeneration: info.Registration.DeclarationGeneration,
		RegisteredAppSubject: info.Registration.RegisteredAppSubject, SessionInvalidated: peer.Done()}
	// Conversation observations revalidate repeatedly on the same request.
	// Keep its existing cancellation binding instead of adding a listener per poll.
	if remoteAppPeerFromContext(ctx) != peer {
		ctx = context.WithValue(bindLocalAppSessionInvalidation(ctx, peer.Done()), remoteAppPeerContextKey{}, peer)
	}
	return s.authorizedAppDecisionContext(ctx, decision), nil
}

// @nimi-authority: rule.nimi.runtime.remote-access.source-admission
// Remote owners reuse the Account and canonical-registration publication gates.
// The actual direct peer replaces only the native technical-session fence.
func (s *Service) commitRemoteAppIngress(ctx context.Context, peer remoteAppPeer, ingress localappop.Ingress, commit func(context.Context) error) error {
	authorized, err := s.authorizeRemoteAppIngress(ctx, peer, ingress)
	if err != nil {
		return err
	}
	decision, ok := accountservice.AuthorizedLocalAppDecisionFromContext(authorized)
	account, accountOK := s.accountSecurity.(runtimeAccountGenerationCommitter)
	classification, classifyErr := localappop.ClassifyIngress(ingress)
	if !ok || !accountOK || classifyErr != nil {
		return remoteAdmissionDenied()
	}
	accepted, err := account.CommitAuthenticatedRuntimeGeneration(ctx, decision.AccountID, decision.RealmEnvironmentID, decision.AccountGeneration, func() error {
		return s.localAppKernel.Registrations().WithRegistrationAuthority(ctx, decision.RegisteredAppSubject, decision.SourceGeneration, decision.DeclarationGeneration, string(classification.Domain), func() error {
			return s.commitRemoteSession(ctx, peer, decision.SessionID, func() error { return commit(authorized) })
		})
	})
	if !accepted && err == nil {
		return remoteAdmissionDenied()
	}
	return err
}

// Pause and disable commit under the same Account generation lock. They
// can win after admission but before we acquire that lock, with peer closure
// still pending. Only the persisted source relation needs a fresh read here.
func (s *Service) commitRemoteSession(ctx context.Context, peer remoteAppPeer, sessionID protectedlocal.Identifier, commit func() error) error {
	info, live := peer.Snapshot()
	if !live {
		return remoteAdmissionDenied()
	}
	return peer.Commit(ctx, sessionID, func() error {
		if !info.DevLocal && !s.remoteSourceEnabled(ctx, info) {
			return remoteAdmissionDenied()
		}
		return commit()
	})
}

func remoteSnapshotBinding(info remoteaccess.PeerInfo) localappop.SnapshotBinding {
	return localappop.SnapshotBinding{LaunchCorrelation: [32]byte(info.SessionID), RegistrationHandle: info.Registration.RegistrationHandle,
		RegisteredAppSubject: info.Registration.RegisteredAppSubject, SourceGeneration: info.Registration.SourceGeneration,
		DeclarationGeneration: info.Registration.DeclarationGeneration, AccountID: info.Scope.AccountID, AccountGeneration: info.AccountGeneration,
		RuntimeGeneration: binary.BigEndian.Uint64(info.RuntimeInstanceID[:8])}
}

// Official qualification, owner identity, source approval and the live peer
// are all required. This never creates a native Desktop process witness.
func (s *Service) AuthorizeRemoteManager(ctx context.Context, peer *remoteaccess.Peer) (context.Context, error) {
	if peer == nil {
		return nil, remoteAdmissionDenied()
	}
	if info, live := peer.Snapshot(); !live || info.DevLocal {
		return nil, remoteAdmissionDenied()
	}
	info, account, invalidated, err := s.currentRemotePeer(ctx, peer)
	if err != nil {
		return nil, err
	}
	if info.DevLocal || info.Source.Role != "official_manager" {
		return nil, remoteAdmissionDenied()
	}
	principal := protectedprincipal.NewDirect(info.Registration.AppID, protectedprincipal.RemoteRuntimeOwnerProfileID, protectedprincipal.RemoteRuntimeOwnerProfileID,
		account, info.AccountGeneration, invalidated, peer.Done())
	return protectedprincipal.With(bindLocalAppSessionInvalidation(ctx, peer.Done()), principal), nil
}

func remoteAdmissionDenied() error {
	return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_APP_SCOPE_FORBIDDEN)
}
