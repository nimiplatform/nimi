package app

import (
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"slices"
	"strings"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/appstorage"
	"github.com/nimiplatform/nimi/runtime/internal/localappkernel"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	"github.com/nimiplatform/nimi/runtime/internal/protectedlocal"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	authservice "github.com/nimiplatform/nimi/runtime/internal/services/auth"
	"google.golang.org/grpc/codes"
)

var (
	errLocalAppAccountRequired               = errors.New("local-app authenticated account required")
	errLocalAppAccountGenerationChanged      = errors.New("local-app account generation changed")
	errLocalAppRegistrationGenerationChanged = errors.New("local-app registration generation changed")
)

type localAppRuntimeSession struct {
	desktopOwner          *protectedlocal.Connection
	runStopped            <-chan struct{}
	supervisorRunID       protectedlocal.Identifier
	handle                protectedlocal.LocalAppSessionHandle
	launchCorrelation     protectedlocal.Identifier
	registrationHandle    string
	registeredAppSubject  string
	appID                 string
	sourceGeneration      uint64
	declarationGeneration uint64
	accountID             string
	realmEnvironmentID    string
	accountGeneration     uint64
	accountInvalidated    <-chan struct{}
	runtimeGeneration     uint64
	snapshot              *localappop.EffectiveAppAccessSnapshot
	currentUser           *runtimev1.CurrentUserDisplayProjection
	currentUserReason     runtimev1.ReasonCode
	trustClass            accountservice.LocalAppTrustClass
	expiresAt             time.Time
}

// Launch ownership is captured from the existing verified launch once. It
// follows session renewal without becoming another authorization lifecycle.
type localAppSessionLaunchBinding struct {
	registrationHandle string
	launchCorrelation  protectedlocal.Identifier
	desktopOwner       *protectedlocal.Connection
	supervisorRunID    protectedlocal.Identifier
}

// @nimi-authority: definition.nimi.runtime.app-surface.auth-service-plane
// @nimi-authority: rule.nimi.runtime.app-surface.r089
// @nimi-authority: definition.nimi.runtime.protected-session.protected-local-session-plane
// @nimi-authority: rule.nimi.runtime.protected-session.r001
func (s *Service) OpenLocalAppSessionProjection(ctx context.Context) (authservice.LocalAppSessionProjection, error) {
	connection, ok := protectedlocal.LocalAppConnectionFromContext(ctx)
	if s == nil || !ok || connection == nil {
		return authservice.LocalAppSessionProjection{}, localDevelopmentFailure(codes.Unauthenticated, runtimev1.ReasonCode_LOCAL_APP_SESSION_REVOKED)
	}
	if formalAppSessionFromContext(ctx) {
		if current, exists, err := s.currentFormalAppSessionProjection(ctx, connection); exists || err != nil {
			return current, err
		}
	}
	if !connection.BootstrapAllowed() {
		return authservice.LocalAppSessionProjection{}, localDevelopmentFailure(codes.Unauthenticated, runtimev1.ReasonCode_LOCAL_APP_SESSION_REVOKED)
	}
	if _, installed := connection.InstalledRegistrationHandle(); installed {
		s.installedAppRegistrationMu.Lock()
		defer s.installedAppRegistrationMu.Unlock()
	}
	launch, err := s.initialLocalAppSessionRegistration(ctx, connection)
	if err != nil {
		return authservice.LocalAppSessionProjection{}, localAppSessionEstablishmentError(err)
	}
	if source, declaration, bound := connection.InstalledLaunchGenerations(); bound {
		registration, err := s.localAppKernel.Registrations().GetByHandle(ctx, launch.registrationHandle)
		if err != nil || source != registration.SourceGeneration || declaration != registration.DeclarationGeneration {
			return authservice.LocalAppSessionProjection{}, localAppSessionEstablishmentError(errLocalAppRegistrationGenerationChanged)
		}
	}
	next, err := s.deriveLocalAppRuntimeSession(ctx, connection, launch)
	if err != nil {
		return authservice.LocalAppSessionProjection{}, localAppSessionEstablishmentError(err)
	}
	if connection.TrustClass() == protectedlocal.LocalAppTrustLocalDevelopment {
		s.localDevelopment.admissionMu.RLock()
		defer s.localDevelopment.admissionMu.RUnlock()
		// Direct launches retain their revocation signal through BindSession.
		// A promoted pipe instead relies on its in-memory launch ticket.
		if _, direct := connection.DirectLaunch(); !direct {
			if _, err := s.localDevelopment.SessionLaunch(ctx, connection.LaunchID(), connection.Process()); err != nil {
				return authservice.LocalAppSessionProjection{}, localAppSessionEstablishmentError(err)
			}
		}
	}
	if err := s.issueLocalAppSession(ctx, connection, next, func() error { return connection.BindSession(next.handle) }); err != nil {
		return authservice.LocalAppSessionProjection{}, localDevelopmentFailureFromCause(codes.Unauthenticated, runtimev1.ReasonCode_LOCAL_APP_SESSION_REVOKED, err)
	}
	s.localAppSessionMu.Lock()
	if _, exists := s.localAppSessions[connection]; exists {
		s.localAppSessionMu.Unlock()
		connection.Revoke()
		return authservice.LocalAppSessionProjection{}, localDevelopmentFailure(codes.Unauthenticated, runtimev1.ReasonCode_LOCAL_APP_SESSION_REVOKED)
	}
	s.localAppSessions[connection] = next
	s.localAppSessionMu.Unlock()
	s.expireLocalAppRuntimeSession(connection, next)
	connection.OnRevoke(func() {
		s.localAppSessionMu.Lock()
		delete(s.localAppSessions, connection)
		s.localAppSessionMu.Unlock()
	})
	return localAppAuthSessionProjection(next), nil
}

func (s *Service) issueLocalAppSession(ctx context.Context, connection *protectedlocal.LocalAppConnection, next localAppRuntimeSession, grant func() error) error {
	if connection.TrustClass() == protectedlocal.LocalAppTrustVerified {
		return s.appInstallCoordinator.WithSessionGrant(ctx, next.appID, next.registrationHandle, grant)
	}
	return grant()
}

// currentFormalAppSessionProjection makes request-empty Open idempotent only
// for a Runtime-bound formal App connection. Ordinary protected Apps retain
// the one-shot bootstrap contract.
func (s *Service) currentFormalAppSessionProjection(
	ctx context.Context,
	connection *protectedlocal.LocalAppConnection,
) (authservice.LocalAppSessionProjection, bool, error) {
	if err := localAppSessionContextError(ctx, connection); err != nil {
		return authservice.LocalAppSessionProjection{}, true, err
	}
	handle, bound := connection.Session()
	if !bound {
		return authservice.LocalAppSessionProjection{}, false, nil
	}
	s.localAppSessionMu.RLock()
	session, exists := s.localAppSessions[connection]
	s.localAppSessionMu.RUnlock()
	if !exists || session.handle != handle {
		return authservice.LocalAppSessionProjection{}, true, localDevelopmentFailure(codes.Unauthenticated, runtimev1.ReasonCode_LOCAL_APP_SESSION_REVOKED)
	}
	if !s.now().UTC().Before(session.expiresAt) {
		connection.InvalidateSession(handle)
		return authservice.LocalAppSessionProjection{}, true, localDevelopmentFailure(codes.Unauthenticated, runtimev1.ReasonCode_LOCAL_APP_SESSION_REVOKED)
	}
	invalidated, live := connection.SessionInvalidated(handle)
	if !live {
		return authservice.LocalAppSessionProjection{}, true, localDevelopmentFailure(codes.Unauthenticated, runtimev1.ReasonCode_LOCAL_APP_SESSION_REVOKED)
	}
	select {
	case <-invalidated:
		return authservice.LocalAppSessionProjection{}, true, localDevelopmentFailure(codes.Unauthenticated, runtimev1.ReasonCode_LOCAL_APP_SESSION_REVOKED)
	default:
	}
	select {
	case <-session.accountInvalidated:
		connection.InvalidateSession(handle)
		return authservice.LocalAppSessionProjection{}, true, localDevelopmentFailure(codes.Unauthenticated, runtimev1.ReasonCode_LOCAL_APP_ACCOUNT_CHANGED)
	default:
	}
	account, generation, _, accountOK := s.bindAuthenticatedRuntimeAccount(ctx)
	if ctx.Err() != nil {
		return authservice.LocalAppSessionProjection{}, true, ctx.Err()
	}
	if !accountOK || generation != session.accountGeneration || strings.TrimSpace(account.GetAccountId()) != session.accountID {
		connection.InvalidateSession(handle)
		return authservice.LocalAppSessionProjection{}, true, localDevelopmentFailure(codes.Unauthenticated, runtimev1.ReasonCode_LOCAL_APP_ACCOUNT_CHANGED)
	}
	registration, err := s.localAppKernel.Registrations().GetByHandle(ctx, session.registrationHandle)
	if ctx.Err() != nil {
		return authservice.LocalAppSessionProjection{}, true, ctx.Err()
	}
	if err != nil || registration.State != localappkernel.RegistrationStateActive ||
		registration.RegisteredAppSubject != session.registeredAppSubject ||
		registration.SourceGeneration != session.sourceGeneration ||
		registration.DeclarationGeneration != session.declarationGeneration {
		connection.InvalidateSession(handle)
		return authservice.LocalAppSessionProjection{}, true, localDevelopmentFailure(codes.Unauthenticated, runtimev1.ReasonCode_LOCAL_APP_SESSION_REVOKED)
	}
	return localAppAuthSessionProjection(session), true, nil
}

// @nimi-authority: rule.nimi.runtime.protected-session.r016
func (s *Service) RenewLocalAppSessionProjection(ctx context.Context) (authservice.LocalAppSessionProjection, error) {
	connection, ok := protectedlocal.LocalAppConnectionFromContext(ctx)
	if s == nil || !ok || connection == nil || !connection.ProtectedOperationAllowed() {
		return authservice.LocalAppSessionProjection{}, localDevelopmentFailure(codes.Unauthenticated, runtimev1.ReasonCode_LOCAL_APP_SESSION_REVOKED)
	}
	if _, installed := connection.InstalledRegistrationHandle(); installed {
		s.installedAppRegistrationMu.Lock()
		defer s.installedAppRegistrationMu.Unlock()
	}
	previousHandle, ok := connection.Session()
	if !ok {
		return authservice.LocalAppSessionProjection{}, localDevelopmentFailure(codes.Unauthenticated, runtimev1.ReasonCode_LOCAL_APP_SESSION_REVOKED)
	}
	s.localAppSessionMu.RLock()
	previous, exists := s.localAppSessions[connection]
	s.localAppSessionMu.RUnlock()
	if !exists || previous.handle != previousHandle {
		return authservice.LocalAppSessionProjection{}, localDevelopmentFailure(codes.Unauthenticated, runtimev1.ReasonCode_LOCAL_APP_SESSION_REVOKED)
	}
	// Renewal extends only the exact still-live scope. A rejected or expired
	// fence needs explicit owner-verified Rebind; this RPC must not silently
	// replace it while a consumer still owns old work.
	if _, current, err := s.currentFormalAppSessionProjection(ctx, connection); err != nil {
		return authservice.LocalAppSessionProjection{}, err
	} else if !current {
		return authservice.LocalAppSessionProjection{}, localDevelopmentFailure(codes.Unauthenticated, runtimev1.ReasonCode_LOCAL_APP_SESSION_REVOKED)
	}
	s.localAppSessionMu.Lock()
	defer s.localAppSessionMu.Unlock()
	live, stillCurrent := s.localAppSessions[connection]
	now := s.now().UTC()
	if !stillCurrent || live.handle != previousHandle || !now.Before(live.expiresAt) {
		return authservice.LocalAppSessionProjection{}, localDevelopmentFailure(codes.Unauthenticated, runtimev1.ReasonCode_LOCAL_APP_SESSION_REVOKED)
	}
	invalidated, current := connection.SessionInvalidated(previousHandle)
	if !current {
		return authservice.LocalAppSessionProjection{}, localDevelopmentFailure(codes.Unauthenticated, runtimev1.ReasonCode_LOCAL_APP_SESSION_REVOKED)
	}
	select {
	case <-invalidated:
		return authservice.LocalAppSessionProjection{}, localDevelopmentFailure(codes.Unauthenticated, runtimev1.ReasonCode_LOCAL_APP_SESSION_REVOKED)
	default:
	}
	live.expiresAt = now.Add(s.localAppSessionTTL)
	s.localAppSessions[connection] = live
	return localAppAuthSessionProjection(live), nil
}

func (s *Service) expireLocalAppRuntimeSession(connection *protectedlocal.LocalAppConnection, session localAppRuntimeSession) {
	if s == nil || connection == nil || session.expiresAt.IsZero() {
		return
	}
	invalidated, ok := connection.SessionInvalidated(session.handle)
	if !ok {
		return
	}
	delay := session.expiresAt.Sub(s.now().UTC())
	if delay <= 0 {
		connection.InvalidateSession(session.handle)
		return
	}
	go func() {
		timer := time.NewTimer(delay)
		defer timer.Stop()
		for {
			select {
			case <-invalidated:
				return
			case <-session.accountInvalidated:
				connection.InvalidateSession(session.handle)
				return
			case <-timer.C:
				s.localAppSessionMu.RLock()
				current, exists := s.localAppSessions[connection]
				s.localAppSessionMu.RUnlock()
				if !exists || current.handle != session.handle {
					return
				}
				// The same live session may have been renewed since this timer
				// was armed. Only its current deadline can expire its resources.
				if remaining := current.expiresAt.Sub(s.now().UTC()); remaining > 0 {
					timer.Reset(remaining)
					continue
				}
				connection.InvalidateSession(session.handle)
				return
			}
		}
	}()
}

func (s *Service) invalidateLocalAppSessionsForRegistration(registration localappkernel.Registration, removed bool) {
	if s == nil || strings.TrimSpace(registration.RegistrationHandle) == "" {
		return
	}
	type binding struct {
		connection *protectedlocal.LocalAppConnection
		handle     protectedlocal.LocalAppSessionHandle
	}
	s.localAppSessionMu.RLock()
	bindings := make([]binding, 0)
	for connection, session := range s.localAppSessions {
		if session.registrationHandle != registration.RegistrationHandle {
			continue
		}
		if removed || session.sourceGeneration != registration.SourceGeneration || session.declarationGeneration != registration.DeclarationGeneration {
			bindings = append(bindings, binding{connection: connection, handle: session.handle})
		}
	}
	s.localAppSessionMu.RUnlock()
	for _, binding := range bindings {
		binding.connection.InvalidateSession(binding.handle)
	}
}

func (s *Service) initialLocalAppSessionRegistration(ctx context.Context, connection *protectedlocal.LocalAppConnection) (localAppSessionLaunchBinding, error) {
	if s == nil || s.localAppKernel == nil || connection == nil {
		return localAppSessionLaunchBinding{}, errLocalDevelopmentSessionRevoked
	}
	if launch, direct := connection.DirectLaunch(); direct {
		if connection.TrustClass() == protectedlocal.LocalAppTrustLocalDevelopment && s.localDevelopment == nil {
			return localAppSessionLaunchBinding{}, errLocalDevelopmentSessionRevoked
		}
		if launch.RegistrationHandle == (protectedlocal.Identifier{}) || launch.LaunchID == (protectedlocal.Identifier{}) {
			return localAppSessionLaunchBinding{}, errLocalDevelopmentLaunchMismatch
		}
		return localAppSessionLaunchBinding{registrationHandle: localDevelopmentRegistrationHandleRef(launch.RegistrationHandle), launchCorrelation: launch.LaunchID, desktopOwner: launch.DesktopOwner, supervisorRunID: launch.SupervisorRunID}, nil
	}
	if registrationHandle, installed := connection.InstalledRegistrationHandle(); installed {
		if _, ok := localDevelopmentRegistrationIdentifier(registrationHandle); !ok {
			return localAppSessionLaunchBinding{}, errLocalDevelopmentSessionRevoked
		}
		result := localAppSessionLaunchBinding{registrationHandle: registrationHandle, launchCorrelation: connection.LaunchID()}
		if lease := s.installedLaunch(result.launchCorrelation[:]); lease != nil {
			result.desktopOwner = lease.owner
		}
		if result.desktopOwner == nil && connection.TrustClass() == protectedlocal.LocalAppTrustBuiltIn {
			s.formalAppMu.Lock()
			for key, binding := range s.formalApps {
				if binding != nil && binding.connection == connection {
					result.desktopOwner = key.desktop
					break
				}
			}
			s.formalAppMu.Unlock()
		}
		return result, nil
	}
	if s.localDevelopment == nil {
		return localAppSessionLaunchBinding{}, errLocalDevelopmentSessionRevoked
	}
	ticket, err := s.localDevelopment.SessionLaunch(ctx, connection.LaunchID(), connection.Process())
	if err != nil || ticket.RegistrationHandle == (protectedlocal.Identifier{}) {
		return localAppSessionLaunchBinding{}, fmt.Errorf("resolve verified local-app launch: %w", err)
	}
	return localAppSessionLaunchBinding{registrationHandle: localDevelopmentRegistrationHandleRef(ticket.RegistrationHandle), launchCorrelation: ticket.LaunchID, desktopOwner: ticket.DesktopOwner, supervisorRunID: ticket.SupervisorRunID}, nil
}

func (s *Service) deriveLocalAppRuntimeSession(ctx context.Context, connection *protectedlocal.LocalAppConnection, launch localAppSessionLaunchBinding) (localAppRuntimeSession, error) {
	registrationHandle, launchCorrelation := launch.registrationHandle, launch.launchCorrelation
	if s == nil || s.localAppKernel == nil || launchCorrelation == (protectedlocal.Identifier{}) {
		return localAppRuntimeSession{}, errLocalDevelopmentSessionRevoked
	}
	registration, err := s.localAppKernel.Registrations().GetByHandle(ctx, registrationHandle)
	if err != nil {
		return localAppRuntimeSession{}, fmt.Errorf("resolve current registered App record: %w", err)
	}
	if registration.State != localappkernel.RegistrationStateActive {
		return localAppRuntimeSession{}, localappkernel.ErrRegistrationTombstoned
	}
	if connection.TrustClass() == protectedlocal.LocalAppTrustLocalDevelopment && registration.SourceClass != localappkernel.SourceClassLocalDevelopment {
		return localAppRuntimeSession{}, errLocalDevelopmentSessionRevoked
	}
	var runStopped <-chan struct{}
	if installedHandle, installed := connection.InstalledRegistrationHandle(); installed {
		expectedSource, sourceOK := installedSourceClass(connection.TrustClass())
		platformSource := s.formalAppSourceDevelopment && connection.TrustClass() == protectedlocal.LocalAppTrustBuiltIn &&
			registration.IsPlatformSourceDevelopment()
		if !sourceOK || installedHandle != registration.RegistrationHandle || registration.SourceClass != expectedSource ||
			(!platformSource && (!registration.ImmutablePackageFactsComplete() || strings.TrimSpace(registration.PayloadRootDigest) == "")) {
			return localAppRuntimeSession{}, errLocalDevelopmentSessionRevoked
		}
		lease := s.installedLaunch(launchCorrelation[:])
		if lease != nil && lease.owner == launch.desktopOwner && lease.policy.RegistrationHandle == installedHandle &&
			lease.policy.TrustClass == connection.TrustClass() && connection.LaunchID() == launchCorrelation {
			lease.mu.Lock()
			if lease.bound && !lease.closed && lease.process == connection.Process() {
				runStopped = lease.stopped
			}
			lease.mu.Unlock()
		}
		if registration.ExecutionProfileRef == protectedlocal.ManagedWebExecutionProfileRef {
			if lease == nil || lease.policy.RegistrationHandle != registration.RegistrationHandle ||
				lease.policy.ExecutionProfileRef != protectedlocal.ManagedWebExecutionProfileRef {
				return localAppRuntimeSession{}, errLocalDevelopmentSessionRevoked
			}
			lease.mu.Lock()
			boundLive := lease.bound && !lease.closed
			lease.mu.Unlock()
			if !boundLive || lease.policy.HostExecutableDigest != connection.Process().ExecutableDigest {
				return localAppRuntimeSession{}, errLocalDevelopmentSessionRevoked
			}
		} else if registration.HostExecutableDigest != protectedExecutableDigestRef(connection.Process().ExecutableDigest) {
			return localAppRuntimeSession{}, errLocalDevelopmentSessionRevoked
		}
	}
	if strings.TrimSpace(registration.RegisteredAppSubject) == "" {
		return localAppRuntimeSession{}, errLocalDevelopmentSessionRevoked
	}
	account, accountGeneration, accountInvalidated, ok := s.bindAuthenticatedRuntimeAccount(ctx)
	if !ok {
		return localAppRuntimeSession{}, errLocalAppAccountRequired
	}
	handle, runtimeGeneration, err := s.newLocalAppSessionMaterial()
	if err != nil {
		return localAppRuntimeSession{}, err
	}
	binding := localappop.SnapshotBinding{
		LaunchCorrelation:     [32]byte(launchCorrelation),
		RegistrationHandle:    registration.RegistrationHandle,
		RegisteredAppSubject:  registration.RegisteredAppSubject,
		SourceGeneration:      registration.SourceGeneration,
		DeclarationGeneration: registration.DeclarationGeneration,
		AccountID:             strings.TrimSpace(account.GetAccountId()),
		AccountGeneration:     accountGeneration,
		RuntimeGeneration:     runtimeGeneration,
	}
	domains := registration.ActivatedDomains
	if slices.Contains(domains, string(localappop.DomainAgentPersonal)) &&
		(connection.TrustClass() != protectedlocal.LocalAppTrustBuiltIn || !accountservice.VerifiedDesktopTransport(ctx)) {
		domains = slices.DeleteFunc(slices.Clone(domains), func(domain string) bool {
			return domain == string(localappop.DomainAgentPersonal)
		})
	}
	snapshot, err := localappop.NewEffectiveAppAccessSnapshot(binding, domains)
	if err != nil {
		return localAppRuntimeSession{}, fmt.Errorf("derive Effective App Access Snapshot: %w", err)
	}
	currentUser, currentUserReason := s.currentUserDisplayProjection(ctx)
	trustClass, trustOK := authorizationTrustClass(connection.TrustClass())
	if !trustOK {
		return localAppRuntimeSession{}, errLocalDevelopmentSessionRevoked
	}
	if connection.TrustClass() == protectedlocal.LocalAppTrustLocalDevelopment &&
		s.localDevelopment != nil && slices.Contains(registration.ActivatedDomains, "agent.embodiment") {
		var observeErr error
		runStopped, observeErr = s.localDevelopment.observeProcess(ctx, launch, connection)
		if observeErr != nil {
			return localAppRuntimeSession{}, observeErr
		}
	}
	return localAppRuntimeSession{
		desktopOwner: launch.desktopOwner, supervisorRunID: launch.supervisorRunID, runStopped: runStopped,
		handle: handle, launchCorrelation: launchCorrelation,
		registrationHandle: registration.RegistrationHandle, registeredAppSubject: registration.RegisteredAppSubject,
		appID: registration.AppID, sourceGeneration: registration.SourceGeneration,
		declarationGeneration: registration.DeclarationGeneration,
		accountID:             binding.AccountID, realmEnvironmentID: strings.TrimSpace(account.GetRealmEnvironmentId()),
		accountGeneration: accountGeneration, accountInvalidated: accountInvalidated,
		runtimeGeneration: runtimeGeneration, snapshot: snapshot,
		currentUser: currentUser, currentUserReason: currentUserReason,
		trustClass: trustClass,
		expiresAt:  s.now().UTC().Add(s.localAppSessionTTL),
	}, nil
}

func installedSourceClass(trustClass protectedlocal.LocalAppTrustClass) (localappkernel.SourceClass, bool) {
	switch trustClass {
	case protectedlocal.LocalAppTrustBuiltIn, protectedlocal.LocalAppTrustVerified:
		return localappkernel.SourceClassVerified, true
	case protectedlocal.LocalAppTrustUserImported:
		return localappkernel.SourceClassUserImported, true
	default:
		return "", false
	}
}

func authorizationTrustClass(trustClass protectedlocal.LocalAppTrustClass) (accountservice.LocalAppTrustClass, bool) {
	switch trustClass {
	case protectedlocal.LocalAppTrustLocalDevelopment:
		return accountservice.LocalAppTrustClassDevelopment, true
	case protectedlocal.LocalAppTrustBuiltIn:
		return accountservice.LocalAppTrustClassBuiltIn, true
	case protectedlocal.LocalAppTrustVerified:
		return accountservice.LocalAppTrustClassVerified, true
	case protectedlocal.LocalAppTrustUserImported:
		return accountservice.LocalAppTrustClassUserImported, true
	default:
		return "", false
	}
}

func (s *Service) currentUserDisplayProjection(ctx context.Context) (*runtimev1.CurrentUserDisplayProjection, runtimev1.ReasonCode) {
	provider, ok := s.accountProjection.(runtimeCurrentUserDisplayProvider)
	if !ok {
		return nil, runtimev1.ReasonCode_CURRENT_USER_DISPLAY_UNAVAILABLE
	}
	display, err := provider.CurrentUserDisplay(ctx)
	if err != nil || display.Handle == "" || display.DisplayName == "" {
		return nil, runtimev1.ReasonCode_CURRENT_USER_DISPLAY_UNAVAILABLE
	}
	return &runtimev1.CurrentUserDisplayProjection{
		Handle: display.Handle, DisplayName: display.DisplayName, AvatarUrl: display.AvatarURL,
	}, runtimev1.ReasonCode_ACTION_EXECUTED
}

func localAppAuthSessionProjection(session localAppRuntimeSession) authservice.LocalAppSessionProjection {
	return authservice.LocalAppSessionProjection{
		Features:    localappop.FeatureAvailability(session.snapshot.Domains()),
		CurrentUser: session.currentUser, CurrentUserReasonCode: session.currentUserReason,
		AppID: session.appID, AccountID: session.accountID,
	}
}

func (s *Service) newLocalAppSessionMaterial() (protectedlocal.LocalAppSessionHandle, uint64, error) {
	if s == nil || s.localAppSessionEntropy == nil {
		return protectedlocal.LocalAppSessionHandle{}, 0, errLocalDevelopmentSessionRevoked
	}
	s.localAppSessionMu.Lock()
	defer s.localAppSessionMu.Unlock()
	if s.localAppRuntimeGeneration == 0 {
		var encoded [8]byte
		if _, err := io.ReadFull(s.localAppSessionEntropy, encoded[:]); err != nil {
			return protectedlocal.LocalAppSessionHandle{}, 0, fmt.Errorf("generate Runtime App-access generation: %w", err)
		}
		s.localAppRuntimeGeneration = binary.BigEndian.Uint64(encoded[:])
		if s.localAppRuntimeGeneration == 0 {
			return protectedlocal.LocalAppSessionHandle{}, 0, fmt.Errorf("generate Runtime App-access generation: zero value")
		}
	}
	handle, err := protectedlocal.NewLocalAppSessionHandle(s.localAppSessionEntropy)
	if err != nil {
		return protectedlocal.LocalAppSessionHandle{}, 0, err
	}
	return handle, s.localAppRuntimeGeneration, nil
}

func (s *Service) AdmitLocalAppIngress(ctx context.Context, ingress localappop.Ingress) error {
	_, err := s.AuthorizeLocalAppIngress(ctx, ingress)
	return err
}

// @nimi-authority: rule.nimi.runtime.protected-session.r018
// AuthorizeLocalAppIngress performs the common admission once and attaches only
// the Runtime-derived owner handoff. Caller-supplied owner, account, subject,
// generation, or capability facts never enter this context.
func (s *Service) AuthorizeLocalAppIngress(ctx context.Context, ingress localappop.Ingress) (context.Context, error) {
	if peer := remoteAppPeerFromContext(ctx); peer != nil {
		return s.authorizeRemoteAppIngress(ctx, peer, ingress)
	}
	admission, session, err := s.admitLocalAppIngress(ctx, ingress)
	if err != nil {
		return nil, localAppIngressError(err)
	}
	return s.authorizedLocalAppContext(ctx, admission, session)
}

func (s *Service) authorizedLocalAppContext(ctx context.Context, admission localappop.Admission, session localAppRuntimeSession) (context.Context, error) {
	capability, ownerSupported := appOperationCapability(admission)
	if !ownerSupported {
		return nil, localDevelopmentFailure(codes.Unimplemented, runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNSUPPORTED)
	}
	registrationHandle, registrationOK := localDevelopmentRegistrationIdentifier(session.registrationHandle)
	connection, connectionOK := protectedlocal.LocalAppConnectionFromContext(ctx)
	if !registrationOK || !connectionOK || connection == nil {
		return nil, localDevelopmentFailure(codes.Unauthenticated, runtimev1.ReasonCode_LOCAL_APP_SESSION_REVOKED)
	}
	directPeer, _ := connection.DirectPeer()
	process := connection.Process()
	sessionInvalidated, sessionLive := connection.SessionInvalidated(session.handle)
	if !sessionLive {
		return nil, localDevelopmentFailure(codes.Unauthenticated, runtimev1.ReasonCode_LOCAL_APP_SESSION_REVOKED)
	}
	decision := accountservice.LocalAppCallerDecision{
		LocalOSUserAnchor: s.localAppKernel.LocalOSUserAnchor(), SessionID: session.handle.SessionID,
		AppID: session.appID, HostExecutableDigest: process.ExecutableDigest,
		AccountID: session.accountID, RealmEnvironmentID: session.realmEnvironmentID,
		AccountGeneration: session.accountGeneration, RuntimeBootEpoch: connection.RuntimeBootEpoch(),
		Process: process, DirectPeer: directPeer, ExpiresAt: session.expiresAt,
		Operation: admission.Operation, AuthorityClass: admission.Class, OperationCapability: capability,
		ActivatedDomains: session.snapshot.DomainsCSV(),
		TrustClass:       session.trustClass, RegistrationHandle: registrationHandle,
		SourceGeneration: session.sourceGeneration, DeclarationGeneration: session.declarationGeneration,
		RegisteredAppSubject: session.registeredAppSubject,
		SessionInvalidated:   sessionInvalidated,
		RunStopped:           session.runStopped,
	}
	return s.authorizedAppDecisionContext(bindLocalAppSessionInvalidation(ctx, sessionInvalidated), decision), nil
}

type localAppSessionInvalidationKey struct{}

type localAppSessionInvalidationBinding struct {
	session <-chan struct{}
	done    <-chan struct{}
}

func bindLocalAppSessionInvalidation(ctx context.Context, invalidated <-chan struct{}) context.Context {
	// Stream owners reauthorize on each poll. Reuse the exact cancellation
	// binding without reusing the authorization decision. A detached context
	// inherits values but not Done, and still needs its own binding.
	if bound, ok := ctx.Value(localAppSessionInvalidationKey{}).(localAppSessionInvalidationBinding); ok &&
		bound.session == invalidated && bound.done == ctx.Done() {
		return ctx
	}
	bound, cancel := context.WithCancel(ctx)
	done := bound.Done()
	go func() {
		select {
		case <-invalidated:
			cancel()
		case <-done:
		}
	}()
	return context.WithValue(bound, localAppSessionInvalidationKey{}, localAppSessionInvalidationBinding{session: invalidated, done: done})
}

// @nimi-authority: rule.nimi.runtime.integration.final-publication
// CommitLocalAppIngress retains registration, Account and technical-session fences across a short
// resource-owner commit. Exact operation admission is revalidated first;
// resource permission remains the caller owner's responsibility.
func (s *Service) CommitLocalAppIngress(ctx context.Context, ingress localappop.Ingress, commit func(context.Context) error) error {
	// The admission listener belongs to this short commit, not the potentially
	// long-lived caller context. Release it on every return, including refusal.
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	if commit == nil {
		return localDevelopmentFailure(codes.Unauthenticated, runtimev1.ReasonCode_LOCAL_APP_SESSION_REVOKED)
	}
	if peer := remoteAppPeerFromContext(ctx); peer != nil {
		return s.commitRemoteAppIngress(ctx, peer, ingress, commit)
	}
	scope, err := s.prepareLocalAppCommit(ctx, ingress)
	if err != nil {
		return err
	}
	return s.commitLocalAppScopes(scope, nil, func() error { return commit(scope.authorized) })
}

// @nimi-authority: rule.nimi.runtime.integration.provider-lifetime
// The fixed consumer/provider pair shares Account and canonical-registration
// fences. Both current admissions are returned for the invocation's scope check.
func (s *Service) CommitLocalAppProviderCompletion(ctx, providerCtx context.Context, commit func(context.Context, context.Context) error) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	providerCtx, cancelProvider := context.WithCancel(providerCtx)
	defer cancelProvider()
	if commit == nil {
		return localDevelopmentFailure(codes.Unauthenticated, runtimev1.ReasonCode_LOCAL_APP_SESSION_REVOKED)
	}
	consumer, err := s.prepareLocalAppCommit(ctx, localappop.IngressIntegrationCallInvoke)
	if err != nil {
		return err
	}
	provider, err := s.prepareLocalAppCommit(providerCtx, localappop.IngressIntegrationProviderComplete)
	if err != nil {
		return err
	}
	if consumer.decision.AccountID != provider.decision.AccountID || consumer.decision.RealmEnvironmentID != provider.decision.RealmEnvironmentID || consumer.decision.AccountGeneration != provider.decision.AccountGeneration {
		return localDevelopmentFailure(codes.Unauthenticated, runtimev1.ReasonCode_LOCAL_APP_ACCOUNT_CHANGED)
	}
	return s.commitLocalAppScopes(consumer, &provider, func() error { return commit(consumer.authorized, provider.authorized) })
}

type localAppCommitScope struct {
	authorized context.Context
	decision   accountservice.LocalAppCallerDecision
	connection *protectedlocal.LocalAppConnection
	remotePeer remoteAppPeer
	domain     localappop.Domain
}

func (s *Service) commitAppSession(scope localAppCommitScope, commit func() error) error {
	if scope.remotePeer != nil {
		return s.commitRemoteSession(scope.authorized, scope.remotePeer, scope.decision.SessionID, commit)
	}
	return scope.connection.CommitSession(scope.decision.SessionID, commit)
}

func (s *Service) prepareLocalAppCommit(ctx context.Context, ingress localappop.Ingress) (localAppCommitScope, error) {
	authorized, err := s.AuthorizeLocalAppIngress(ctx, ingress)
	if err != nil {
		return localAppCommitScope{}, err
	}
	decision, ok := accountservice.AuthorizedLocalAppDecisionFromContext(authorized)
	connection, bound := protectedlocal.LocalAppConnectionFromContext(ctx)
	peer := remoteAppPeerFromContext(authorized)
	classification, classifyErr := localappop.ClassifyIngress(ingress)
	if !ok || (peer == nil && (!bound || connection == nil)) || s.localAppKernel == nil || classifyErr != nil {
		return localAppCommitScope{}, localDevelopmentFailure(codes.Unauthenticated, runtimev1.ReasonCode_LOCAL_APP_SESSION_REVOKED)
	}
	if peer != nil {
		connection = nil // A verified remote consumer never acquires native Host proof.
	}
	// OperationCapability is not a declaration domain (notably for Base storage).
	return localAppCommitScope{authorized: authorized, decision: decision, connection: connection, remotePeer: peer, domain: classification.Domain}, nil
}

func (s *Service) commitLocalAppScopes(consumer localAppCommitScope, provider *localAppCommitScope, commit func() error) error {
	account, available := s.accountSecurity.(runtimeAccountGenerationCommitter)
	if !available {
		return localDevelopmentFailure(codes.Unauthenticated, runtimev1.ReasonCode_LOCAL_APP_ACCOUNT_CHANGED)
	}
	// Owners reserve their persistence writer before these commit fences,
	// matching Account audit mutation order. No callback re-enters admission
	// or performs external network I/O; the actual local commit stays fenced.
	ctx, decision := consumer.authorized, consumer.decision
	requirement := func(scope localAppCommitScope) localappkernel.RegistrationRequirement {
		return localappkernel.RegistrationRequirement{Subject: scope.decision.RegisteredAppSubject, SourceGeneration: scope.decision.SourceGeneration, DeclarationGeneration: scope.decision.DeclarationGeneration, Domain: string(scope.domain)}
	}
	accepted, err := account.CommitAuthenticatedRuntimeGeneration(ctx, decision.AccountID, decision.RealmEnvironmentID, decision.AccountGeneration, func() error {
		// Canonical registration changes serialize here, rather than depending
		// on the later session invalidation notification. The order matches Job
		// publication: Account -> registration -> technical session.
		entered := false
		publish := func() error {
			if ctx.Err() != nil || !s.now().UTC().Before(decision.ExpiresAt) || (provider != nil && (provider.authorized.Err() != nil || !s.now().UTC().Before(provider.decision.ExpiresAt))) {
				return localDevelopmentFailure(codes.Unauthenticated, runtimev1.ReasonCode_LOCAL_APP_SESSION_REVOKED)
			}
			return commit()
		}
		pinSessions := func() error {
			entered = true
			// All App publication pins enter under this same canonical mutex,
			// serializing pairs even when their consumer/provider roles reverse.
			return s.commitAppSession(consumer, func() error {
				if provider != nil {
					if provider.connection != consumer.connection || provider.remotePeer != consumer.remotePeer {
						return s.commitAppSession(*provider, publish)
					}
					if provider.decision.SessionID != decision.SessionID {
						return localDevelopmentFailure(codes.Unauthenticated, runtimev1.ReasonCode_LOCAL_APP_SESSION_REVOKED)
					}
				}
				return publish() // Same connection: never recursively RLock sessionMu.
			})
		}
		var err error
		if provider == nil {
			err = s.localAppKernel.Registrations().WithRegistrationAuthority(ctx, decision.RegisteredAppSubject, decision.SourceGeneration, decision.DeclarationGeneration, string(consumer.domain), pinSessions)
		} else {
			err = s.localAppKernel.Registrations().WithRegistrationAuthorityPair(ctx, requirement(consumer), requirement(*provider), pinSessions)
		}
		if err != nil && !entered {
			return localDevelopmentFailure(codes.Unauthenticated, runtimev1.ReasonCode_LOCAL_APP_SESSION_REVOKED)
		}
		return err
	})
	if !accepted && err == nil {
		return localDevelopmentFailure(codes.Unauthenticated, runtimev1.ReasonCode_LOCAL_APP_ACCOUNT_CHANGED)
	}
	return err
}

func localAppIngressError(err error) error {
	switch {
	case errors.Is(err, errLocalAppAccountGenerationChanged):
		return localDevelopmentFailure(codes.Unauthenticated, runtimev1.ReasonCode_LOCAL_APP_ACCOUNT_CHANGED)
	case errors.Is(err, errLocalDevelopmentSessionRevoked), errors.Is(err, errLocalAppRegistrationGenerationChanged), errors.Is(err, localappop.ErrSessionInvalid), errors.Is(err, localappop.ErrSnapshotStale):
		return localDevelopmentFailure(codes.Unauthenticated, runtimev1.ReasonCode_LOCAL_APP_SESSION_REVOKED)
	case errors.Is(err, localappop.ErrSnapshotMissing):
		return localDevelopmentFailure(codes.FailedPrecondition, runtimev1.ReasonCode_LOCAL_APP_SNAPSHOT_UNAVAILABLE)
	case errors.Is(err, localappop.ErrDomainUncovered):
		return localDevelopmentFailure(codes.FailedPrecondition, runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE)
	case errors.Is(err, localappop.ErrCallerAssertion):
		return localDevelopmentFailure(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED)
	case errors.Is(err, localappop.ErrOperationUnknown), errors.Is(err, localappop.ErrContractInvalid):
		return localDevelopmentFailure(codes.Unimplemented, runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNSUPPORTED)
	default:
		return localDevelopmentFailure(codes.Unavailable, runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE)
	}
}

func (s *Service) admitLocalAppIngress(ctx context.Context, ingress localappop.Ingress) (localappop.Admission, localAppRuntimeSession, error) {
	if err := ctx.Err(); err != nil {
		return localappop.Admission{}, localAppRuntimeSession{}, err
	}
	connection, ok := protectedlocal.LocalAppConnectionFromContext(ctx)
	if !ok || connection == nil || !connection.ProtectedOperationAllowed() {
		return localappop.Admission{}, localAppRuntimeSession{}, errLocalDevelopmentSessionRevoked
	}
	if err := localAppSessionContextError(ctx, connection); err != nil {
		return localappop.Admission{}, localAppRuntimeSession{}, err
	}
	handle, ok := connection.Session()
	if !ok {
		return localappop.Admission{}, localAppRuntimeSession{}, errLocalDevelopmentSessionRevoked
	}
	s.localAppSessionMu.RLock()
	session, exists := s.localAppSessions[connection]
	s.localAppSessionMu.RUnlock()
	if !exists || session.handle != handle {
		return localappop.Admission{}, localAppRuntimeSession{}, errLocalDevelopmentSessionRevoked
	}
	if !s.now().UTC().Before(session.expiresAt) {
		connection.InvalidateSession(handle)
		return localappop.Admission{}, localAppRuntimeSession{}, errLocalDevelopmentSessionRevoked
	}
	invalidated, live := connection.SessionInvalidated(handle)
	if !live {
		return localappop.Admission{}, localAppRuntimeSession{}, errLocalDevelopmentSessionRevoked
	}
	select {
	case <-invalidated:
		return localappop.Admission{}, localAppRuntimeSession{}, errLocalDevelopmentSessionRevoked
	default:
	}
	select {
	case <-session.accountInvalidated:
		connection.InvalidateSession(handle)
		return localappop.Admission{}, localAppRuntimeSession{}, errLocalAppAccountGenerationChanged
	default:
	}
	account, generation, _, accountOK := s.bindAuthenticatedRuntimeAccount(ctx)
	if ctx.Err() != nil {
		return localappop.Admission{}, localAppRuntimeSession{}, ctx.Err()
	}
	if !accountOK || generation != session.accountGeneration || strings.TrimSpace(account.GetAccountId()) != session.accountID {
		connection.InvalidateSession(handle)
		return localappop.Admission{}, localAppRuntimeSession{}, errLocalAppAccountGenerationChanged
	}
	registration, err := s.localAppKernel.Registrations().GetByHandle(ctx, session.registrationHandle)
	if ctx.Err() != nil {
		return localappop.Admission{}, localAppRuntimeSession{}, ctx.Err()
	}
	if err != nil || registration.State != localappkernel.RegistrationStateActive ||
		registration.RegisteredAppSubject != session.registeredAppSubject ||
		registration.SourceGeneration != session.sourceGeneration ||
		registration.DeclarationGeneration != session.declarationGeneration {
		connection.InvalidateSession(handle)
		return localappop.Admission{}, localAppRuntimeSession{}, errLocalAppRegistrationGenerationChanged
	}
	admission, err := localappop.Admit(localappop.AdmissionInput{
		Ingress: ingress, Snapshot: session.snapshot,
		Current: localappop.CurrentBinding{
			LaunchCorrelation: [32]byte(session.launchCorrelation), RegistrationHandle: session.registrationHandle,
			RegisteredAppSubject: session.registeredAppSubject, SourceGeneration: session.sourceGeneration,
			DeclarationGeneration: session.declarationGeneration, AccountID: session.accountID,
			AccountGeneration: session.accountGeneration, RuntimeGeneration: session.runtimeGeneration,
		},
	})
	return admission, session, err
}

func (s *Service) ResolveLocalAppSession(ctx context.Context, accountGeneration uint64) (accountservice.LocalAppCallerBinding, error) {
	_, session, err := s.admitLocalAppIngress(ctx, localappop.IngressStorageJSONRead)
	if err != nil || accountGeneration == 0 || accountGeneration != session.accountGeneration {
		return accountservice.LocalAppCallerBinding{}, errLocalDevelopmentSessionRevoked
	}
	registrationHandle, ok := localDevelopmentRegistrationIdentifier(session.registrationHandle)
	if !ok {
		return accountservice.LocalAppCallerBinding{}, errLocalDevelopmentSessionRevoked
	}
	connection, ok := protectedlocal.LocalAppConnectionFromContext(ctx)
	if !ok {
		return accountservice.LocalAppCallerBinding{}, errLocalDevelopmentSessionRevoked
	}
	return accountservice.LocalAppCallerBinding{
		LocalOSUserAnchor: s.localAppKernel.LocalOSUserAnchor(), SessionID: session.handle.SessionID,
		AppID: session.appID, AccountGeneration: session.accountGeneration,
		Process: connection.Process(), ExpiresAt: session.expiresAt, TrustClass: session.trustClass,
		RegistrationHandle: registrationHandle, SourceGeneration: session.sourceGeneration,
		DeclarationGeneration: session.declarationGeneration, RegisteredAppSubject: session.registeredAppSubject,
	}, nil
}

func localAppSessionEstablishmentError(err error) error {
	switch {
	case errors.Is(err, errLocalAppAccountRequired):
		return localDevelopmentFailure(codes.Unauthenticated, runtimev1.ReasonCode_AUTH_TOKEN_INVALID)
	case errors.Is(err, errLocalAppAccountGenerationChanged):
		return localDevelopmentFailure(codes.Unauthenticated, runtimev1.ReasonCode_LOCAL_APP_ACCOUNT_CHANGED)
	case errors.Is(err, localappkernel.ErrNotFound), errors.Is(err, localappkernel.ErrRegistrationTombstoned):
		return localDevelopmentFailure(codes.NotFound, runtimev1.ReasonCode_LOCAL_APP_RECORD_NOT_FOUND)
	default:
		return localDevelopmentFailureFromCause(codes.Unavailable, runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE, err)
	}
}

func appOperationCapability(admission localappop.Admission) (string, bool) {
	capability := ""
	ownerSupported := true
	switch admission.Operation {
	case localappop.OperationStorageJSONRead, localappop.OperationStorageJSONWrite, localappop.OperationStorageJSONRemove:
		capability = appstorage.LocalAppPrivateStorageEntitlement
	case localappop.OperationStorageAssetStat,
		localappop.OperationStorageAssetList,
		localappop.OperationStorageAssetWrite,
		localappop.OperationStorageAssetRead,
		localappop.OperationStorageAssetRemove,
		localappop.OperationStorageAssetMove,
		localappop.OperationStorageAssetReveal:
		capability = appstorage.LocalAppPrivateStorageEntitlement
	case localappop.OperationArtifactAdoptToStorage:
		capability = "runtime.consume"
	case localappop.OperationAppAIConfigGet,
		localappop.OperationAppAIConfigOverwrite,
		localappop.OperationAppAIConfigOptionsList,
		localappop.OperationAppAIConfigSeedFromAccountDefault,
		localappop.OperationAppAIConfigSlotDelete,
		localappop.OperationRemoteAppTunnelServe,
		localappop.OperationRemoteAppTunnelStatusGet,
		localappop.OperationRemoteAppWakeRequest:
		capability = string(admission.Domain)
	case localappop.OperationRealmWorldCoreList:
		capability = "realm.world-core.list"
	case localappop.OperationRealmWorldCoreCreate:
		capability = "realm.world-core.create"
	// @nimi-authority: rule.nimi.platform.core-protocol.world-creator-app-operations
	case localappop.OperationRealmWorldCreationEligibilityGet,
		localappop.OperationRealmWorldCoreGet,
		localappop.OperationRealmWorldCoreReplace,
		localappop.OperationRealmWorldCharacterList,
		localappop.OperationRealmWorldCharacterGet,
		localappop.OperationRealmWorldCharacterCreate,
		localappop.OperationRealmWorldCharacterReplace,
		localappop.OperationRealmWorldEntityList,
		localappop.OperationRealmWorldEntityGet,
		localappop.OperationRealmWorldEntityCreate,
		localappop.OperationRealmWorldRelationshipList,
		localappop.OperationRealmWorldRelationshipGet:
		capability = string(admission.Domain)
	case localappop.OperationRealmPersonaCharacterListOwned:
		capability = localappop.AppOperationIDPersonaListOwned
	case localappop.OperationRealmPersonaCharacterGetOwned:
		capability = localappop.AppOperationIDPersonaGetOwned
	case localappop.OperationRealmPersonaCharacterCreate:
		capability = localappop.AppOperationIDPersonaCreate
	case localappop.OperationRealmPersonaCharacterReplace:
		capability = localappop.AppOperationIDPersonaReplace
	case localappop.OperationPersonaMediaStore:
		capability = localappop.AppOperationIDPersonaMediaStore
	case localappop.OperationPersonaMediaInspect:
		capability = localappop.AppOperationIDPersonaMediaInspect
	case localappop.OperationPersonaMediaAccess:
		capability = localappop.AppOperationIDPersonaMediaAccess
	case localappop.OperationPersonaReadiness:
		capability = localappop.AppOperationIDPersonaReadiness
	case localappop.OperationRealmPersonaCharacterDelete:
		capability = localappop.AppOperationIDPersonaDelete
	case localappop.OperationRealmChatList:
		capability = localappop.AppOperationIDRealmChatList
	case localappop.OperationRealmRealtimeChannelOpen:
		capability = localappop.AppOperationIDRealmRealtimeChannelOpen
	case localappop.OperationRealmRealtimeEventsSubscribe:
		capability = localappop.AppOperationIDRealmRealtimeEventsSubscribe
	case localappop.OperationRealmRealtimeEventsAck:
		capability = localappop.AppOperationIDRealmRealtimeEventsAck
	case localappop.OperationRealmRealtimeSubscriptionClose:
		capability = localappop.AppOperationIDRealmRealtimeSubscriptionClose
	case localappop.OperationRealmRealtimeChannelClose:
		capability = localappop.AppOperationIDRealmRealtimeChannelClose
	case localappop.OperationTextTurnStream:
		capability = localappop.AppOperationIDTextTurnStream
	case localappop.OperationScenarioExecute:
		capability = localappop.AppOperationIDScenarioExecute
	case localappop.OperationScenarioJobSubmit:
		capability = localappop.AppOperationIDScenarioJobSubmit
	case localappop.OperationScenarioJobGet:
		capability = localappop.AppOperationIDScenarioJobGet
	case localappop.OperationScenarioJobSubscribe:
		capability = localappop.AppOperationIDScenarioJobSubscribe
	case localappop.OperationScenarioJobCancel:
		capability = localappop.AppOperationIDScenarioJobCancel
	case localappop.OperationArtifactRead:
		capability = localappop.AppOperationIDArtifactRead
	case localappop.OperationArtifactUpload:
		capability = localappop.AppOperationIDArtifactUpload
	case localappop.OperationArtifactUploadStream:
		capability = localappop.AppOperationIDArtifactUploadStream
	case localappop.OperationVoiceAssetsList:
		capability = localappop.AppOperationIDVoiceAssetsList
	case localappop.OperationVoiceAssetsDelete:
		capability = localappop.AppOperationIDVoiceAssetsDelete
	case localappop.OperationVisualSessionOpen:
		capability = localappop.AppOperationIDVisualSessionOpen
	case localappop.OperationVisualSessionAppend:
		capability = localappop.AppOperationIDVisualSessionAppend
	case localappop.OperationVisualSessionInterrupt:
		capability = localappop.AppOperationIDVisualSessionInterrupt
	case localappop.OperationVisualSessionClose:
		capability = localappop.AppOperationIDVisualSessionClose
	case localappop.OperationVisualSessionEventsRead:
		capability = localappop.AppOperationIDVisualSessionEventsRead
	case localappop.OperationVideoSessionOpen:
		capability = localappop.AppOperationIDVideoSessionOpen
	case localappop.OperationVideoSessionFrameSubmit:
		capability = localappop.AppOperationIDVideoSessionFrameSubmit
	case localappop.OperationVideoSessionResultRead:
		capability = localappop.AppOperationIDVideoSessionResultRead
	case localappop.OperationVideoSessionClose:
		capability = localappop.AppOperationIDVideoSessionClose
	case localappop.OperationAIRealtimeOpen,
		localappop.OperationAIRealtimeInputAppend,
		localappop.OperationAIRealtimeOwnerControlSubmit,
		localappop.OperationAIRealtimeEventsRead,
		localappop.OperationAIRealtimeOutputInterrupt,
		localappop.OperationAIRealtimeClose:
		capability = string(admission.Domain)
	case localappop.OperationAgentWorkReferenceList,
		localappop.OperationAgentWorkStart,
		localappop.OperationAgentWorkGet,
		localappop.OperationAgentWorkStatusGet,
		localappop.OperationAgentWorkToolCallsList,
		localappop.OperationAgentWorkToolResultSubmit,
		localappop.OperationAgentWorkCancel,
		localappop.OperationAgentWorkEventsSubscribe,
		localappop.OperationIntegrationCatalogList,
		localappop.OperationIntegrationConnectionList,
		localappop.OperationIntegrationCallInvoke,
		localappop.OperationIntegrationSnapshotsSubscribe,
		localappop.OperationIntegrationCallGet,
		localappop.OperationIntegrationCallList,
		localappop.OperationIntegrationCallCancel,
		localappop.OperationIntegrationProviderRegister,
		localappop.OperationIntegrationProviderUnregister,
		localappop.OperationIntegrationProviderPoll,
		localappop.OperationIntegrationProviderComplete,
		localappop.OperationIntegrationManagementGet,
		localappop.OperationIntegrationConnectionPut,
		localappop.OperationIntegrationConnectionRemove,
		localappop.OperationIntegrationPermissionSet,
		localappop.OperationIntegrationConnectionSetupStart,
		localappop.OperationIntegrationConnectionSetupGet,
		localappop.OperationIntegrationConnectionSetupSubmit,
		localappop.OperationIntegrationConnectionSetupCancel,
		localappop.OperationAgentIntroductionGet,
		localappop.OperationCharacterSourceList,
		localappop.OperationCharacterSourceConnect,
		localappop.OperationAgentReferenceList,
		localappop.OperationPersonalAgentReadiness,
		localappop.OperationPersonalAgentPin,
		localappop.OperationConversationOpen,
		localappop.OperationConversationTurnSend,
		localappop.OperationConversationTurnInterrupt,
		localappop.OperationConversationEventsSubscribe,
		localappop.OperationConversationSnapshotGet,
		localappop.OperationConversationMessageRead,
		localappop.OperationConversationFollowUpCancel,
		localappop.OperationConversationAttachmentUpload,
		localappop.OperationConversationArtifactRead,
		localappop.OperationConversationVoiceTranscribe,
		localappop.OperationConversationVoiceRender,
		localappop.OperationAgentDisplayRequest,
		localappop.OperationAgentDisplayReceive,
		localappop.OperationAgentEmbodimentSnapshotGet,
		localappop.OperationAgentEmbodimentEventsSubscribe,
		localappop.OperationAgentManagerSnapshotGet,
		localappop.OperationAgentLifeSpaceSnapshotGet,
		localappop.OperationAgentLifeSpaceSettingsUpdate,
		localappop.OperationAgentAIConfigGet,
		localappop.OperationAgentAIConfigOverwrite,
		localappop.OperationAgentAIConfigOptionsList,
		localappop.OperationAgentAutonomySnapshotGet,
		localappop.OperationAgentAutonomyUpdate,
		localappop.OperationAgentConversationContextUpdate,
		localappop.OperationAgentPresentationSnapshotGet,
		localappop.OperationAgentPresentationCommit,
		localappop.OperationAgentMemoryInspect,
		localappop.OperationAgentMemoryCorrect,
		localappop.OperationAgentMemoryForget,
		localappop.OperationAgentMemorySwitch,
		localappop.OperationAgentMemoryDelete,
		localappop.OperationAgentRealtimeOpen,
		localappop.OperationAgentRealtimeInputAppend,
		localappop.OperationAgentRealtimeEventsSubscribe,
		localappop.OperationAgentRealtimeStatusGet,
		localappop.OperationAgentRealtimeOutputInterrupt,
		localappop.OperationAgentRealtimeClose:
		capability = string(admission.Domain)
	// @nimi-authority: rule.nimi.runtime.app-surface.r102
	case localappop.OperationAppActivityPut,
		localappop.OperationAppActivityList,
		localappop.OperationAppActivitySubscribe,
		localappop.OperationAppActivityMarkRead,
		localappop.OperationAppActivityOpen,
		localappop.OperationAppActivityOpenRequestSubscribe,
		localappop.OperationAppActivityOpenRequestComplete:
		capability = string(admission.Domain)
	// @nimi-authority: rule.nimi.platform.core-protocol.agent-session-operations
	case localappop.OperationAgentSessionHandoffReceiverGet,
		localappop.OperationAgentSessionRouteSubmit,
		localappop.OperationAgentSessionSplitRedirect,
		localappop.OperationAgentSessionSubmissionLookup,
		localappop.OperationAgentSessionAttachmentUpload,
		localappop.OperationAgentSessionAttachmentRead,
		localappop.OperationAgentBodyPCAttachmentRead,
		localappop.OperationAgentSessionGet,
		localappop.OperationAgentSessionList,
		localappop.OperationAgentSessionUpdate,
		localappop.OperationAgentSessionDelete,
		localappop.OperationAgentSessionOverviewWatch,
		localappop.OperationAgentSessionBrainEventsSubscribe,
		localappop.OperationAgentSessionBrainTurnStop,
		localappop.OperationAgentBodyPCRegister,
		localappop.OperationAgentBodyPCHeartbeat,
		localappop.OperationAgentBodyPCUnregister,
		localappop.OperationAgentBodyPCOutboxSubscribe,
		localappop.OperationAgentBodyPCOutboxAck,
		localappop.OperationAgentBodyPCSideEffectAuthorize,
		localappop.OperationAgentBodyPCStepStream,
		localappop.OperationAgentBodyPCProjectionReport,
		localappop.OperationAgentBodyAppRegister,
		localappop.OperationAgentBodyAppHeartbeat,
		localappop.OperationAgentBodyAppUnregister,
		localappop.OperationAgentBodyAppOutboxSubscribe,
		localappop.OperationAgentBodyAppOutboxAck,
		localappop.OperationAgentBodyAppSideEffectAuthorize,
		localappop.OperationAgentBodyAppStepStream,
		localappop.OperationAgentBodyAppProjectionReport:
		capability = string(admission.Domain)
	default:
		ownerSupported = false
	}
	return capability, ownerSupported
}
