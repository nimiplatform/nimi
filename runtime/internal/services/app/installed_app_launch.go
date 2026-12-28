package app

import (
	"context"
	"crypto/rand"
	"errors"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappkernel"
	"github.com/nimiplatform/nimi/runtime/internal/nimiappinstall"
	"github.com/nimiplatform/nimi/runtime/internal/nimiappnative"
	"github.com/nimiplatform/nimi/runtime/internal/nimiapppackage"
	"github.com/nimiplatform/nimi/runtime/internal/protectedlocal"
	"github.com/nimiplatform/nimi/runtime/internal/publicappregistry"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/timestamppb"
)

// Ephemeral launch ownership, not a persisted process or authorization record.
type installedAppLaunch struct {
	mu                sync.Mutex
	id                protectedlocal.Identifier
	owner             *protectedlocal.Connection
	verified          nimiappinstall.InstalledLaunch
	policy            protectedlocal.InstalledAppProcessPolicy
	profileRoot       string
	accountID         string
	accountGeneration uint64
	expires           time.Time
	bound             bool
	closed            bool
	liveness          protectedlocal.DesktopProcessLiveness
	process           protectedlocal.ProcessTuple
	stopped           chan struct{}
}

func requireInstalledAppControl(ctx context.Context) error {
	conn, _ := protectedlocal.DesktopConnectionFromContext(ctx)
	if conn.InstalledSupervisorTransport() {
		return nil
	}
	if process, ok := conn.ClientProcess(); ok && process.OS == protectedlocal.OSMacOS {
		return localDevelopmentFailure(codes.PermissionDenied, runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH)
	}
	return requireProtectedLocalDevelopmentDesktop(ctx)
}

// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-034a
// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-040c
func (s *Service) PrepareInstalledAppLaunch(ctx context.Context, req *runtimev1.PrepareInstalledAppLaunchRequest) (*runtimev1.PrepareInstalledAppLaunchResponse, error) {
	if err := requireInstalledAppControl(ctx); err != nil {
		return nil, err
	}
	if s == nil || s.localAppKernel == nil || req == nil {
		return nil, installedLaunchUnavailable()
	}
	selector := req.GetLaunchSelector()
	if len(selector) == 0 || len(selector) > 160 || !utf8.Valid(selector) {
		return nil, installedLaunchMismatch()
	}
	owner, _ := protectedlocal.DesktopConnectionFromContext(ctx)
	supervisor, ok := owner.ClientProcess()
	if !ok || (supervisor.OS != protectedlocal.OSWindows && supervisor.OS != protectedlocal.OSMacOS) {
		return nil, installedLaunchUnavailable()
	}
	var expectedAccountID string
	var expectedAccountGeneration uint64
	if reg, regErr := s.localAppKernel.Registrations().GetByHandle(ctx, string(selector)); regErr == nil && reg.SourceClass == localappkernel.SourceClassVerified {
		account, generation, accountOK := s.authenticatedRuntimeAccount(ctx)
		if !accountOK {
			return nil, localDevelopmentFailure(codes.Unauthenticated, runtimev1.ReasonCode_AUTH_TOKEN_INVALID)
		}
		expectedAccountID = strings.TrimSpace(account.GetAccountId())
		expectedAccountGeneration = generation
	}
	var lease *installedAppLaunch
	started := time.Now()
	defer func() {
		if s.logger != nil {
			s.logger.Info("installed App prepare completed", "duration_ms", time.Since(started).Milliseconds())
		}
	}()
	err := s.withInstalledLaunch(ctx, string(selector), true, func(verified nimiappinstall.InstalledLaunch) error {
		trustClass, supportedSource := installedPackageTrustClass(verified.Registration.SourceClass)
		if IsHomeHarness(verified.Registration) {
			trustClass = protectedlocal.LocalAppTrustBuiltIn
		}
		if !supportedSource {
			return installedLaunchMismatch()
		}
		if verified.Registration.SourceClass == localappkernel.SourceClassVerified {
			account, generation, accountOK := s.authenticatedRuntimeAccount(ctx)
			if !accountOK {
				return localDevelopmentFailure(codes.Unauthenticated, runtimev1.ReasonCode_AUTH_TOKEN_INVALID)
			}
			accountID := strings.TrimSpace(account.GetAccountId())
			if expectedAccountGeneration != 0 && (generation != expectedAccountGeneration || accountID != expectedAccountID) {
				return localDevelopmentFailure(codes.Unauthenticated, runtimev1.ReasonCode_LOCAL_APP_ACCOUNT_CHANGED)
			}
			expectedAccountID = accountID
			expectedAccountGeneration = generation
		}
		handle, ok := localDevelopmentRegistrationIdentifier(verified.Registration.RegistrationHandle)
		if !ok {
			return installedLaunchMismatch()
		}
		profileRoot, err := s.localAppKernel.AppHostProfileRoot(verified.Registration.RegisteredAppSubject)
		if err != nil {
			return installedLaunchUnavailable()
		}
		var runID protectedlocal.Identifier
		if _, err := rand.Read(runID[:]); err != nil {
			return err
		}
		id := runID
		expires := s.now().UTC().Add(30 * time.Second)
		if s.directLocalAppLaunches != nil {
			peer, direct := owner.InstalledLaunchPeer()
			if !direct {
				return installedLaunchUnavailable()
			}
			prepared, err := s.directLocalAppLaunches.PrepareInstalled(owner, handle, runID, verified.Registration.SourceGeneration,
				verified.Registration.DeclarationGeneration, peer.PID, peer.UID, verified.CarrierExecutablePath, expires)
			if err != nil {
				return err
			}
			id = prepared.LaunchID
		} else if s.localDevelopmentRegistry == nil {
			return installedLaunchUnavailable()
		}
		lease = &installedAppLaunch{id: id, owner: owner, verified: verified, profileRoot: profileRoot,
			accountID: expectedAccountID, accountGeneration: expectedAccountGeneration, expires: expires,
			policy: protectedlocal.InstalledAppProcessPolicy{RegistrationHandle: verified.Registration.RegistrationHandle,
				TrustClass:       trustClass,
				SourceGeneration: verified.Registration.SourceGeneration, DeclarationGeneration: verified.Registration.DeclarationGeneration,
				HostExecutablePath: verified.CarrierExecutablePath, HostExecutableDigest: verified.CarrierExecutableDigest,
				ExecutionProfileRef: verified.Release.ExecutionProfileRef, SupervisorProcess: supervisor}}
		s.installedLaunchMu.Lock()
		if s.installedLaunches == nil {
			s.installedLaunches = make(map[protectedlocal.Identifier]*installedAppLaunch)
		}
		for _, active := range s.installedLaunches {
			if active.policy.RegistrationHandle == lease.policy.RegistrationHandle {
				s.installedLaunchMu.Unlock()
				if s.directLocalAppLaunches != nil {
					s.directLocalAppLaunches.Revoke(id)
				}
				return grpcerr.WithReasonCode(codes.AlreadyExists, runtimev1.ReasonCode_LOCAL_APP_LAUNCH_LEASE_REPLAY)
			}
		}
		s.installedLaunches[id] = lease
		s.installedLaunchMu.Unlock()
		return nil
	})
	if err != nil {
		if s.logger != nil {
			s.logger.Error("installed App launch preparation failed", "error", err)
		}
		return nil, installedLaunchError(err)
	}
	if err := owner.BindRevocationHook(lease.id, func() { s.revokeInstalledLaunch(lease.id) }); err != nil {
		s.revokeInstalledLaunch(lease.id)
		return nil, installedLaunchMismatch()
	}
	if err := ctx.Err(); err != nil {
		s.revokeInstalledLaunch(lease.id)
		return nil, err
	}
	leaseDelay := lease.expires.Sub(s.now().UTC())
	if leaseDelay < 0 {
		leaseDelay = 0
	}
	time.AfterFunc(leaseDelay, func() {
		lease.mu.Lock()
		expired := !lease.bound && !lease.closed && !s.now().UTC().Before(lease.expires)
		if expired {
			lease.closed = true
		}
		lease.mu.Unlock()
		if expired {
			s.revokeInstalledLaunch(lease.id)
		}
	})
	return &runtimev1.PrepareInstalledAppLaunchResponse{LaunchId: append([]byte(nil), lease.id[:]...),
		AppId: lease.verified.Release.AppID, Version: lease.verified.Release.Version, ExecutablePath: lease.verified.CarrierExecutablePath,
		WorkingDirectory: lease.verified.WorkingDirectory, Arguments: append([]string{}, lease.verified.Arguments...), ExecutableSha256: append([]byte(nil), lease.verified.CarrierExecutableDigest[:]...),
		ExecutionProfileRef: lease.policy.ExecutionProfileRef, BindDeadline: timestamppb.New(lease.expires), ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED,
		DeclaredAiSlotIds: lease.verified.DeclaredAISlotIDs,
		HostStorage:       &runtimev1.HostStorageProjection{ProfileRoot: lease.profileRoot}}, nil
}

func (s *Service) installedLaunch(raw []byte) *installedAppLaunch {
	if s == nil {
		return nil
	}
	id, ok := localDevelopmentIdentifierFromBytes(raw)
	if !ok {
		return nil
	}
	s.installedLaunchMu.Lock()
	defer s.installedLaunchMu.Unlock()
	return s.installedLaunches[id]
}

// Callers either hold the Coordinator's launch fence or have already reserved
// uninstall. Do not take lease.mu: bind takes it before entering the Coordinator.
func (s *Service) hasInstalledLaunch(handle string) bool {
	s.installedLaunchMu.Lock()
	defer s.installedLaunchMu.Unlock()
	for _, lease := range s.installedLaunches {
		if lease.policy.RegistrationHandle == handle {
			return true
		}
	}
	return false
}

// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-040e
func installedPackageTrustClass(source localappkernel.SourceClass) (protectedlocal.LocalAppTrustClass, bool) {
	switch source {
	case localappkernel.SourceClassVerified:
		return protectedlocal.LocalAppTrustVerified, true
	case localappkernel.SourceClassUserImported:
		return protectedlocal.LocalAppTrustUserImported, true
	default:
		return "", false
	}
}

func (s *Service) bindInstalledAppProcess(ctx context.Context, req *runtimev1.BindLocalAppProcessRequest) (*runtimev1.BindLocalAppProcessResponse, error) {
	lease := s.installedLaunch(req.GetLaunchId())
	owner, ok := protectedlocal.DesktopConnectionFromContext(ctx)
	if lease == nil || !ok || lease.owner != owner || req.GetChildProcessId() == 0 {
		return nil, installedLaunchMismatch()
	}
	lease.mu.Lock()
	defer lease.mu.Unlock()
	if lease.closed || lease.bound || !s.now().UTC().Before(lease.expires) {
		return nil, installedLaunchMismatch()
	}
	if lease.verified.Registration.SourceClass == localappkernel.SourceClassVerified {
		account, generation, accountOK := s.authenticatedRuntimeAccount(ctx)
		if !accountOK {
			return nil, localDevelopmentFailure(codes.Unauthenticated, runtimev1.ReasonCode_AUTH_TOKEN_INVALID)
		}
		if generation != lease.accountGeneration || strings.TrimSpace(account.GetAccountId()) != lease.accountID {
			return nil, localDevelopmentFailure(codes.Unauthenticated, runtimev1.ReasonCode_LOCAL_APP_ACCOUNT_CHANGED)
		}
	}
	started := time.Now()
	verifyProcess := s.installedProcessVerifier
	if verifyProcess == nil {
		verifyProcess = protectedlocal.VerifyInstalledAppProcess
	}
	process, liveness, err := verifyProcess(ctx, req.GetChildProcessId(), lease.policy)
	if s.logger != nil {
		s.logger.Info("installed App child image verified", "app_id", lease.verified.Release.AppID, "duration_ms", time.Since(started).Milliseconds(), "error", err)
	}
	if err != nil {
		return nil, installedLaunchMismatch()
	}
	accepted := false
	defer func() {
		if !accepted {
			_ = liveness.Close()
		}
	}()
	var deadline time.Time
	err = s.withInstalledLaunch(ctx, lease.policy.RegistrationHandle, false, func(current nimiappinstall.InstalledLaunch) error {
		if current.Registration.SourceClass == localappkernel.SourceClassVerified {
			account, generation, accountOK := s.authenticatedRuntimeAccount(ctx)
			if !accountOK {
				return localDevelopmentFailure(codes.Unauthenticated, runtimev1.ReasonCode_AUTH_TOKEN_INVALID)
			}
			if generation != lease.accountGeneration || strings.TrimSpace(account.GetAccountId()) != lease.accountID {
				return localDevelopmentFailure(codes.Unauthenticated, runtimev1.ReasonCode_LOCAL_APP_ACCOUNT_CHANGED)
			}
		}
		if current.Registration.SourceClass != lease.verified.Registration.SourceClass ||
			current.Registration.SourceGeneration != lease.policy.SourceGeneration || current.Registration.DeclarationGeneration != lease.policy.DeclarationGeneration ||
			current.Release.ReleaseRef != lease.verified.Release.ReleaseRef || current.Release.PayloadRootDigest != lease.verified.Release.PayloadRootDigest ||
			current.RuntimeEntry != lease.verified.RuntimeEntry || current.ExecutableDigest != lease.verified.ExecutableDigest ||
			current.CarrierExecutableDigest != lease.policy.HostExecutableDigest || current.CarrierExecutablePath != lease.policy.HostExecutablePath || !s.now().UTC().Before(lease.expires) {
			return installedLaunchMismatch()
		}
		deadline = s.now().UTC().Add(10 * time.Second)
		if deadline.After(lease.expires) {
			deadline = lease.expires
		}
		if s.directLocalAppLaunches != nil {
			peer, direct := owner.InstalledLaunchPeer()
			if !direct {
				return installedLaunchMismatch()
			}
			if liveness != nil && liveness.Revoked() != nil {
				select {
				case <-liveness.Revoked():
					return installedLaunchMismatch()
				default:
				}
			}
			if _, err := s.directLocalAppLaunches.BindInstalled(lease.id, lease.policy, process, peer.UID, deadline); err != nil {
				return installedLaunchMismatch()
			}
		} else {
			if err := s.localDevelopmentRegistry.BindInstalled(lease.id, lease.policy, process, liveness, func() { s.invalidateInstalledLaunchAccess(lease.id) }); err != nil {
				return installedLaunchMismatch()
			}
		}
		lease.liveness = liveness
		lease.process = process
		lease.stopped = make(chan struct{})
		lease.bound = true
		accepted = true
		if s.directLocalAppLaunches != nil && liveness != nil && liveness.Revoked() != nil {
			launchID := lease.id
			revoked := liveness.Revoked()
			go func() {
				<-revoked
				s.directLocalAppLaunches.Revoke(launchID)
				s.invalidateInstalledLaunchAccess(launchID)
			}()
		}
		return nil
	})
	if err != nil {
		return nil, installedLaunchError(err)
	}
	return &runtimev1.BindLocalAppProcessResponse{LaunchId: append([]byte(nil), lease.id[:]...), BindDeadline: timestamppb.New(deadline), ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED}, nil
}

func processObservationDone(live protectedlocal.DesktopProcessLiveness) <-chan struct{} {
	if monitor, ok := live.(interface{ ProcessObservationDone() <-chan struct{} }); ok {
		return monitor.ProcessObservationDone()
	}
	return live.Revoked()
}

func processExited(live protectedlocal.DesktopProcessLiveness) bool {
	witness, observed := live.(interface{ ProcessExited() bool })
	return observed && witness.ProcessExited()
}

func (s *Service) EndInstalledAppRun(ctx context.Context, req *runtimev1.EndInstalledAppRunRequest) (*runtimev1.EndInstalledAppRunResponse, error) {
	if err := requireInstalledAppControl(ctx); err != nil {
		return nil, err
	}
	if req == nil {
		return nil, installedLaunchMismatch()
	}
	lease := s.installedLaunch(req.GetLaunchId())
	owner, _ := protectedlocal.DesktopConnectionFromContext(ctx)
	if lease == nil {
		if _, valid := localDevelopmentIdentifierFromBytes(req.GetLaunchId()); !valid {
			return nil, installedLaunchMismatch()
		}
		return &runtimev1.EndInstalledAppRunResponse{ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED}, nil
	}
	if lease.owner != owner {
		return nil, installedLaunchMismatch()
	}
	lease.mu.Lock()
	liveness := lease.liveness
	bound := lease.bound && !lease.closed
	stopped := lease.stopped
	lease.mu.Unlock()
	if liveness != nil {
		// An exec can invalidate the image while the same child continues to
		// run. Wait for the original monitor to finish, then check its evidence.
		select {
		case <-processObservationDone(liveness):
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(5 * time.Second):
			return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_LOCAL_APP_PROCESS_MISMATCH)
		}
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	// Revocation also covers lost trust, exec and monitor failures. Only
	// this run's live, authenticated owner can pair End with a proven exit.
	confirmed := bound && stopped != nil && processExited(liveness) && owner.HasBoundRevocationHook(lease.id)
	if s.revokeInstalledLaunch(lease.id) == lease && confirmed && ctx.Err() == nil &&
		(owner.InstalledSupervisorTransport() || owner.VerifiedDesktopTransport()) {
		close(stopped)
	}
	return &runtimev1.EndInstalledAppRunResponse{ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED}, nil
}

// @nimi-authority: rule.nimi.runtime.app-surface.run-access-scope-projection
func (s *Service) GetInstalledAppRunAccess(ctx context.Context, req *runtimev1.GetInstalledAppRunAccessRequest) (*runtimev1.GetInstalledAppRunAccessResponse, error) {
	if err := requireInstalledAppControl(ctx); err != nil {
		return nil, err
	}
	if req == nil {
		return nil, installedLaunchMismatch()
	}
	lease := s.installedLaunch(req.GetLaunchId())
	owner, _ := protectedlocal.DesktopConnectionFromContext(ctx)
	if lease == nil || lease.owner != owner {
		return nil, installedLaunchMismatch()
	}
	lease.mu.Lock()
	live := lease.bound && !lease.closed
	lease.mu.Unlock()
	if !live {
		return &runtimev1.GetInstalledAppRunAccessResponse{ReasonCode: runtimev1.ReasonCode_LOCAL_APP_SESSION_REVOKED}, nil
	}
	available, scopeRef, reason := s.localAppRunAccess(ctx, owner, func(session localAppRuntimeSession) bool {
		return session.launchCorrelation == lease.id && session.registrationHandle == lease.policy.RegistrationHandle
	})
	return &runtimev1.GetInstalledAppRunAccessResponse{Available: available, ExecutionScopeRef: scopeRef, ReasonCode: reason}, nil
}

func (s *Service) revokeInstalledLaunch(id protectedlocal.Identifier) *installedAppLaunch {
	s.installedLaunchMu.Lock()
	lease := s.installedLaunches[id]
	delete(s.installedLaunches, id)
	s.installedLaunchMu.Unlock()
	if lease == nil {
		return nil
	}
	lease.owner.UnbindRevocationHook(id)
	lease.mu.Lock()
	lease.closed = true
	liveness := lease.liveness
	lease.mu.Unlock()
	if s.directLocalAppLaunches != nil {
		s.directLocalAppLaunches.Revoke(id)
	}
	if s.localDevelopmentRegistry != nil {
		s.localDevelopmentRegistry.RevokeInstalled(id)
	}
	if liveness != nil {
		_ = liveness.Close()
	}
	s.invalidateInstalledLaunchAccess(id)
	return lease
}

func (s *Service) invalidateInstalledLaunchAccess(id protectedlocal.Identifier) {
	s.localAppSessionMu.RLock()
	var connections []*protectedlocal.LocalAppConnection
	for connection, session := range s.localAppSessions {
		if session.launchCorrelation == id {
			connections = append(connections, connection)
		}
	}
	s.localAppSessionMu.RUnlock()
	for _, connection := range connections {
		connection.Revoke()
	}
}

func installedLaunchMismatch() error {
	return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_LAUNCH_LEASE_MISMATCH)
}
func installedLaunchUnavailable() error {
	return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE)
}
func installedLaunchError(err error) error {
	if _, ok := status.FromError(err); ok {
		return err
	}
	var blocked *publicappregistry.PolicyBlockedError
	if errors.As(err, &blocked) || errors.Is(err, localappkernel.ErrPackageJobActive) {
		return appPackageInstallStartError(err)
	}
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return status.FromContextError(err).Err()
	}
	if errors.Is(err, nimiapppackage.ErrPackageIntegrity) || errors.Is(err, nimiappnative.ErrNativeVerification) || errors.Is(err, nimiappnative.ErrNativePostureMismatch) {
		return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_LOCAL_APP_PROVENANCE_UNAVAILABLE)
	}
	// A confirmed absent Catalog row and a Registry read failure are different
	// facts; neither is a retirement state.
	if errors.Is(err, publicappregistry.ErrCatalogAppNotFound) {
		return grpcerr.WrapWithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_APP_CATALOG_ROW_ABSENT, err, grpcerr.ReasonOptions{})
	}
	if errors.Is(err, publicappregistry.ErrRegistryUnavailable) || errors.Is(err, publicappregistry.ErrInvalidRegistrySnapshot) {
		return grpcerr.WrapWithReasonCode(codes.Unavailable, runtimev1.ReasonCode_APP_CATALOG_UNAVAILABLE, err, grpcerr.ReasonOptions{})
	}
	if errors.Is(err, nimiappinstall.ErrInstalledLaunch) {
		return installedLaunchUnavailable()
	}
	return installedLaunchUnavailable()
}
