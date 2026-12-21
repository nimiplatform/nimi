package app

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappkernel"
	"github.com/nimiplatform/nimi/runtime/internal/protectedlocal"
	"github.com/nimiplatform/nimi/runtime/internal/remoteaccess"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/types/known/timestamppb"
)

const localDevelopmentTrustClass = "local_development"

func OpenLocalDevelopmentStore(path string, bootEpoch protectedlocal.Identifier) (*localDevelopmentStore, error) {
	return openLocalDevelopmentStore(path, bootEpoch)
}

func OpenDirectLocalDevelopmentStore(path string) (*localDevelopmentStore, error) {
	return openDirectLocalDevelopmentStore(path)
}

func (s *Service) GetDeveloperModeStatus(ctx context.Context, _ *runtimev1.GetDeveloperModeStatusRequest) (*runtimev1.GetDeveloperModeStatusResponse, error) {
	if err := requireProtectedLocalDevelopmentDesktop(ctx); err != nil {
		return nil, err
	}
	if s == nil || s.localDevelopment == nil {
		return &runtimev1.GetDeveloperModeStatusResponse{State: runtimev1.DeveloperModeState_DEVELOPER_MODE_STATE_UNAVAILABLE, ReasonCode: runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE}, nil
	}
	mode, err := s.localDevelopment.DeveloperMode(ctx)
	if err != nil {
		return nil, localDevelopmentStoreError(err)
	}
	state := runtimev1.DeveloperModeState_DEVELOPER_MODE_STATE_DISABLED
	if mode.Enabled {
		state = runtimev1.DeveloperModeState_DEVELOPER_MODE_STATE_ENABLED
	}
	return &runtimev1.GetDeveloperModeStatusResponse{State: state, Revision: mode.Revision, ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED}, nil
}

func (s *Service) SetDeveloperMode(ctx context.Context, req *runtimev1.SetDeveloperModeRequest) (_ *runtimev1.SetDeveloperModeResponse, err error) {
	defer func() {
		if err != nil {
			s.recordDeveloperModeRefusal(ctx, req, err)
		}
	}()
	if err := requireProtectedLocalDevelopmentDesktop(ctx); err != nil {
		return nil, err
	}
	if s == nil || s.localDevelopment == nil || req == nil {
		return nil, localDevelopmentFailure(codes.FailedPrecondition, runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE)
	}
	// The mode lives in the separate local-development store, so its write runs
	// inside the audit transaction that records it: an unrecordable change
	// never happens. Only when that audit commit fails after the write did
	// commit is the new mode reported truthfully, with the unrecorded result
	// surfaced separately. An unchanged request commits nothing and records
	// nothing.
	s.localDevelopment.admissionMu.Lock()
	defer s.localDevelopment.admissionMu.Unlock()
	mode, changed, commitErr := s.commitDeveloperMode(ctx, req.GetEnabled())
	switch {
	case commitErr == nil:
	case changed:
		s.ownerLogger().Error("developer mode changed without a durable audit record",
			"enabled", mode.Enabled, "revision", mode.Revision, "audit_disposition", "unrecorded", "error", commitErr)
	case isUnrecordedAudit(commitErr):
		return nil, developerModeAuditFailure(commitErr)
	default:
		return nil, localDevelopmentStoreError(commitErr)
	}
	state := runtimev1.DeveloperModeState_DEVELOPER_MODE_STATE_DISABLED
	if mode.Enabled {
		state = runtimev1.DeveloperModeState_DEVELOPER_MODE_STATE_ENABLED
	} else {
		if s.directLocalAppLaunches != nil {
			s.directLocalAppLaunches.RevokeDevelopment()
		}
		if s.localDevelopmentRegistry != nil {
			s.localDevelopmentRegistry.RevokeDevelopment()
		}
		if s.localDevWebPeers != nil {
			s.localDevWebPeers.StopAllLocalDevRuns()
		}
		s.localAppSessionMu.RLock()
		var connections []*protectedlocal.LocalAppConnection
		for connection := range s.localAppSessions {
			if connection.TrustClass() == protectedlocal.LocalAppTrustLocalDevelopment {
				connections = append(connections, connection)
			}
		}
		s.localAppSessionMu.RUnlock()
		for _, connection := range connections {
			connection.Revoke()
		}
	}
	return &runtimev1.SetDeveloperModeResponse{State: state, Revision: mode.Revision, ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED}, nil
}

func (s *Service) RegisterLocalDevelopmentProject(ctx context.Context, req *runtimev1.RegisterLocalDevelopmentProjectRequest) (*runtimev1.RegisterLocalDevelopmentProjectResponse, error) {
	if err := requireProtectedLocalDevelopmentDesktop(ctx); err != nil {
		return nil, err
	}
	if s == nil || s.localDevelopment == nil || s.localAppKernel == nil || req == nil {
		return nil, localDevelopmentFailure(codes.FailedPrecondition, runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE)
	}
	runID, ok := localDevelopmentIdentifierFromBytes(req.GetSupervisorRunId())
	if !ok {
		return nil, localDevelopmentFailure(codes.InvalidArgument, runtimev1.ReasonCode_LOCAL_APP_LAUNCH_LEASE_REQUIRED)
	}
	mode, err := s.localDevelopment.enabledDeveloperMode(ctx)
	if err != nil {
		return nil, localDevelopmentFailureFromCause(codes.FailedPrecondition, runtimev1.ReasonCode_LOCAL_APP_DEVELOPER_MODE_DISABLED, err)
	}
	project, err := resolveLocalDevelopmentProject(req.GetProjectRoot(), req.GetExpectedAppId(), req.GetShellKind())
	if err != nil {
		return nil, localDevelopmentProjectAuthorityError(err)
	}
	observation, err := s.observeLocalDevelopmentExecution(ctx, project)
	if err != nil {
		return nil, localDevelopmentStoreError(err)
	}
	s.localDevelopment.admissionMu.RLock()
	defer s.localDevelopment.admissionMu.RUnlock()
	if current, err := s.localDevelopment.DeveloperMode(ctx); err != nil || current != mode {
		return nil, localDevelopmentFailureFromCause(codes.FailedPrecondition, runtimev1.ReasonCode_LOCAL_APP_DEVELOPER_MODE_DISABLED, err)
	}
	registration, err := s.registerLocalDevelopmentProject(ctx, project, observation, "")
	if err != nil {
		return nil, localDevelopmentStoreError(err)
	}
	if project.ShellKind == runtimev1.LocalDevelopmentShellKind_LOCAL_DEVELOPMENT_SHELL_KIND_WEB && s.localDevWebPeers != nil {
		if startErr := s.localDevWebPeers.StartLocalDevRun(registration.RegistrationHandle, runID); startErr != nil {
			return nil, localDevelopmentFailureFromCause(codes.FailedPrecondition, runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE, startErr)
		}
		if desktopConnection, ok := protectedlocal.DesktopConnectionFromContext(ctx); ok && desktopConnection != nil {
			regHandle := registration.RegistrationHandle
			if bindErr := desktopConnection.BindRevocationHook(runID, func() {
				s.localDevWebPeers.StopLocalDevRun(regHandle, runID)
			}); bindErr != nil {
				s.localDevWebPeers.StopLocalDevRun(regHandle, runID)
				return nil, localDevelopmentFailureFromCause(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_LAUNCH_LEASE_REQUIRED, bindErr)
			}
		}
	}
	return &runtimev1.RegisterLocalDevelopmentProjectResponse{
		Registration: localDevelopmentRegistrationToProto(registration),
		ReasonCode:   runtimev1.ReasonCode_ACTION_EXECUTED,
	}, nil
}

func (s *Service) ListLocalDevelopmentRegistrations(ctx context.Context, _ *runtimev1.ListLocalDevelopmentRegistrationsRequest) (*runtimev1.ListLocalDevelopmentRegistrationsResponse, error) {
	if err := requireProtectedLocalDevelopmentDesktop(ctx); err != nil {
		return nil, err
	}
	if s == nil || s.localAppKernel == nil {
		return nil, localDevelopmentFailure(codes.FailedPrecondition, runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE)
	}
	rows, err := s.localAppKernel.Registrations().ListDevelopment(ctx)
	if err != nil {
		return nil, localDevelopmentStoreError(err)
	}
	response := &runtimev1.ListLocalDevelopmentRegistrationsResponse{ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED}
	for _, registration := range rows {
		response.Registrations = append(response.Registrations, localDevelopmentRegistrationToProto(registration))
	}
	return response, nil
}

func (s *Service) RemoveLocalDevelopmentRegistration(ctx context.Context, req *runtimev1.RemoveLocalDevelopmentRegistrationRequest) (*runtimev1.RemoveLocalDevelopmentRegistrationResponse, error) {
	if err := requireProtectedLocalDevelopmentDesktop(ctx); err != nil {
		return nil, err
	}
	if s == nil || s.localAppKernel == nil || req == nil {
		return nil, localDevelopmentFailure(codes.FailedPrecondition, runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE)
	}
	handle, ok := localDevelopmentIdentifierFromBytes(req.GetRegistrationHandle())
	if !ok {
		return nil, localDevelopmentFailure(codes.InvalidArgument, runtimev1.ReasonCode_LOCAL_APP_RECORD_NOT_FOUND)
	}
	registration, err := s.localAppKernel.Registrations().GetByHandle(ctx, localDevelopmentRegistrationHandleRef(handle))
	if err != nil {
		return nil, localDevelopmentStoreError(err)
	}
	if registration.SourceClass != localappkernel.SourceClassLocalDevelopment {
		return nil, localDevelopmentFailure(codes.InvalidArgument, runtimev1.ReasonCode_LOCAL_APP_RECORD_NOT_FOUND)
	}
	if err := s.localAppKernel.Registrations().Tombstone(ctx, registration.RegistrationHandle); err != nil {
		return nil, localDevelopmentStoreError(err)
	}
	s.invalidateLocalAppSessionsForRegistration(registration, true)
	if s.localDevWebPeers != nil {
		s.localDevWebPeers.StopLocalDevRegistration(registration.RegistrationHandle, registration.SourceGeneration, registration.DeclarationGeneration, true)
	}
	if s.localDevelopment != nil {
		s.localDevelopment.RevokeRegistration(handle)
	}
	if s.directLocalAppLaunches != nil {
		s.directLocalAppLaunches.RevokeRegistration(handle)
	}
	return &runtimev1.RemoveLocalDevelopmentRegistrationResponse{ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED}, nil
}

func (s *Service) PrepareLocalAppLaunch(ctx context.Context, req *runtimev1.PrepareLocalAppLaunchRequest) (*runtimev1.PrepareLocalAppLaunchResponse, error) {
	if err := requireProtectedLocalDevelopmentDesktop(ctx); err != nil {
		return nil, err
	}
	if s == nil || s.localDevelopment == nil || s.localAppKernel == nil || req == nil {
		return nil, localDevelopmentFailure(codes.FailedPrecondition, runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE)
	}
	handle, handleOK := localDevelopmentIdentifierFromBytes(req.GetLocalAppHandle())
	runID, runOK := localDevelopmentIdentifierFromBytes(req.GetSupervisorRunId())
	if !handleOK || !runOK {
		return nil, localDevelopmentFailure(codes.InvalidArgument, runtimev1.ReasonCode_LOCAL_APP_LAUNCH_LEASE_REQUIRED)
	}
	mode, err := s.localDevelopment.enabledDeveloperMode(ctx)
	if err != nil {
		return nil, localDevelopmentFailureFromCause(codes.FailedPrecondition, runtimev1.ReasonCode_LOCAL_APP_DEVELOPER_MODE_DISABLED, err)
	}
	registration, err := s.localAppKernel.Registrations().GetByHandle(ctx, localDevelopmentRegistrationHandleRef(handle))
	if err != nil || registration.State != localappkernel.RegistrationStateActive || registration.SourceClass != localappkernel.SourceClassLocalDevelopment {
		return nil, localDevelopmentFailureFromCause(codes.FailedPrecondition, runtimev1.ReasonCode_LOCAL_APP_RECORD_NOT_FOUND, err)
	}
	if runtimev1.LocalDevelopmentShellKind(registration.ShellKind) == runtimev1.LocalDevelopmentShellKind_LOCAL_DEVELOPMENT_SHELL_KIND_WEB {
		return nil, localDevelopmentProjectAuthorityError(errors.New("web local-development does not use native process launch"))
	}
	project, err := resolveLocalDevelopmentProject(registration.ProjectRoot, registration.AppID, runtimev1.LocalDevelopmentShellKind(registration.ShellKind))
	if err != nil {
		return nil, localDevelopmentProjectAuthorityError(err)
	}
	observation, err := s.observeLocalDevelopmentExecution(ctx, project)
	if err != nil {
		return nil, localDevelopmentFailureAtStageFromCause(codes.FailedPrecondition, runtimev1.ReasonCode_LOCAL_APP_PROVENANCE_UNAVAILABLE, "host-executable", err)
	}
	s.localDevelopment.admissionMu.RLock()
	defer s.localDevelopment.admissionMu.RUnlock()
	if current, err := s.localDevelopment.DeveloperMode(ctx); err != nil || current != mode {
		return nil, localDevelopmentFailureFromCause(codes.FailedPrecondition, runtimev1.ReasonCode_LOCAL_APP_DEVELOPER_MODE_DISABLED, err)
	}
	registration, err = s.registerLocalDevelopmentProject(ctx, project, observation, localDevelopmentRegistrationHandleRef(handle))
	if err != nil || registration.RegistrationHandle != localDevelopmentRegistrationHandleRef(handle) {
		return nil, localDevelopmentFailureFromCause(codes.FailedPrecondition, runtimev1.ReasonCode_LOCAL_APP_PROVENANCE_UNAVAILABLE, err)
	}
	profileRoot, err := s.localAppKernel.AppHostProfileRoot(registration.RegisteredAppSubject)
	if err != nil {
		return nil, localDevelopmentFailureAtStageFromCause(codes.FailedPrecondition, runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE, "host-storage", err)
	}
	hostExecutable := observation.HostExecutable
	desktopConnection, ok := protectedlocal.DesktopConnectionFromContext(ctx)
	if !ok || desktopConnection == nil {
		return nil, localDevelopmentFailure(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_LAUNCH_LEASE_REQUIRED)
	}
	var launchID protectedlocal.Identifier
	var bindDeadline time.Time
	var revoke func()
	if s.directLocalAppLaunches != nil {
		desktopPeer, direct := desktopConnection.DirectDesktopPeer()
		if !direct {
			return nil, localDevelopmentFailure(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_LAUNCH_LEASE_REQUIRED)
		}
		prepared, prepareErr := s.directLocalAppLaunches.Prepare(desktopConnection, handle, runID, registration.SourceGeneration, registration.DeclarationGeneration, desktopPeer.PID, desktopPeer.UID, hostExecutable, s.now().UTC().Add(localDevelopmentLaunchTTL))
		if prepareErr != nil {
			return nil, localDevelopmentFailureAtStageFromCause(codes.FailedPrecondition, runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE, "launch-memory", prepareErr)
		}
		launchID, bindDeadline = prepared.LaunchID, prepared.ExpiresAt
		revoke = func() { s.directLocalAppLaunches.Revoke(launchID) }
	} else {
		expectedHostDigest, digestErr := localDevelopmentDigestIdentifier("host", registration.HostExecutableDigest)
		if digestErr != nil {
			return nil, localDevelopmentFailureAtStageFromCause(codes.FailedPrecondition, runtimev1.ReasonCode_LOCAL_APP_PROVENANCE_UNAVAILABLE, "registration", digestErr)
		}
		ticket, prepareErr := s.localDevelopment.PrepareLaunch(ctx, localDevelopmentLaunchRequest{DesktopOwner: desktopConnection, RegistrationHandle: handle, SupervisorRunID: runID, Project: project, HostExecutable: hostExecutable, ExpectedHostDigest: expectedHostDigest})
		if prepareErr != nil {
			return nil, localDevelopmentStoreError(prepareErr)
		}
		launchID, bindDeadline = ticket.LaunchID, ticket.BindDeadline
		revoke = func() { _ = s.localDevelopment.RevokeLaunch(context.Background(), launchID) }
	}
	if err := desktopConnection.BindRevocationHook(runID, func() {
		s.localDevelopment.endProcess(context.Background(), desktopConnection, handle, runID)
		revoke()
		_ = s.localDevelopment.EndRun(context.Background(), handle, runID)
		if s.directLocalAppLaunches != nil {
			s.directLocalAppLaunches.RevokeRun(handle, runID)
		}
	}); err != nil {
		revoke()
		return nil, localDevelopmentFailureFromCause(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_LAUNCH_LEASE_REQUIRED, err)
	}
	return &runtimev1.PrepareLocalAppLaunchResponse{
		LaunchId: append([]byte(nil), launchID[:]...), BindDeadline: timestamppb.New(bindDeadline), ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED,
		HostStorage:       &runtimev1.HostStorageProjection{ProfileRoot: profileRoot},
		DeclaredAiSlotIds: project.DeclaredAISlotIDs,
	}, nil
}

func (s *Service) BindLocalAppProcess(ctx context.Context, req *runtimev1.BindLocalAppProcessRequest) (*runtimev1.BindLocalAppProcessResponse, error) {
	if s != nil && req != nil && s.installedLaunch(req.GetLaunchId()) != nil {
		if err := requireInstalledAppControl(ctx); err != nil {
			return nil, err
		}
		return s.bindInstalledAppProcess(ctx, req)
	}
	if err := requireProtectedLocalDevelopmentDesktop(ctx); err != nil {
		return nil, err
	}
	if s == nil || s.localDevelopment == nil || req == nil || (s.directLocalAppLaunches == nil && (s.localDevelopmentRegistry == nil || s.localDevelopmentVerifier == nil)) {
		return nil, localDevelopmentFailure(codes.FailedPrecondition, runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE)
	}
	launchID, ok := localDevelopmentIdentifierFromBytes(req.GetLaunchId())
	if !ok || req.GetChildProcessId() == 0 {
		return nil, localDevelopmentFailure(codes.InvalidArgument, runtimev1.ReasonCode_LOCAL_APP_LAUNCH_LEASE_REQUIRED)
	}
	desktopConnection, ok := protectedlocal.DesktopConnectionFromContext(ctx)
	if !ok || desktopConnection == nil {
		return nil, localDevelopmentFailureAtStage(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_PROCESS_MISMATCH, "bind-supervisor")
	}
	if s.directLocalAppLaunches != nil {
		desktopPeer, direct := desktopConnection.DirectDesktopPeer()
		if !direct {
			return nil, localDevelopmentFailureAtStage(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_PROCESS_MISMATCH, "bind-supervisor")
		}
		deadline, err := protectedlocal.BindPlatformDirectLocalAppLaunch(s.directLocalAppLaunches, launchID, req.GetChildProcessId(), desktopPeer, s.now().UTC().Add(localDevelopmentProcessBindTTL))
		if err != nil {
			return nil, localDevelopmentFailureAtStageFromCause(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_PROCESS_MISMATCH, "bind-direct-peer", err)
		}
		return &runtimev1.BindLocalAppProcessResponse{LaunchId: append([]byte(nil), launchID[:]...), BindDeadline: timestamppb.New(deadline), ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED}, nil
	}
	policy, err := s.localDevelopment.PendingLaunchPolicy(ctx, launchID)
	if err != nil {
		return nil, localDevelopmentStoreError(err)
	}
	if process, ok := desktopConnection.ClientProcess(); ok {
		policy.SupervisorProcess = process
	} else if peer, ok := desktopConnection.DirectDesktopPeer(); ok {
		policy.SupervisorPID = peer.PID
	} else {
		return nil, localDevelopmentFailureAtStage(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_PROCESS_MISMATCH, "bind-supervisor")
	}
	deadline, err := protectedlocal.BindLocalDevelopmentProcess(s.localDevelopmentRegistry, ctx, launchID, req.GetChildProcessId(), s.localDevelopmentVerifier, policy,
		func(process protectedlocal.ProcessTuple) (time.Time, error) {
			return s.localDevelopment.BindLaunch(ctx, launchID, process)
		},
		func() { _ = s.localDevelopment.RevokeLaunch(context.Background(), launchID) })
	if err != nil {
		return nil, localDevelopmentFailureAtStageFromCause(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_PROCESS_MISMATCH, localDevelopmentBindDiagnosticStage(err), err)
	}
	return &runtimev1.BindLocalAppProcessResponse{LaunchId: append([]byte(nil), launchID[:]...), BindDeadline: timestamppb.New(deadline), ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED}, nil
}

func localDevelopmentBindDiagnosticStage(err error) string {
	if stage, ok := protectedlocal.PlatformLocalDevelopmentDiagnosticStage(err); ok {
		return stage
	}
	if stage, ok := protectedlocal.LocalDevelopmentBindStageFromError(err); ok {
		return "bind-registry-" + string(stage)
	}
	return "bind-witness"
}

func (s *Service) RebindLocalAppProcess(ctx context.Context, req *runtimev1.RebindLocalAppProcessRequest) (*runtimev1.RebindLocalAppProcessResponse, error) {
	if err := requireProtectedLocalDevelopmentDesktop(ctx); err != nil {
		return nil, err
	}
	if s == nil || !s.perUserRuntimeRebind || s.directLocalAppLaunches == nil || req == nil {
		return nil, localDevelopmentFailure(codes.FailedPrecondition, runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE)
	}
	launchID, ok := localDevelopmentIdentifierFromBytes(req.GetLaunchId())
	if !ok || req.GetChildProcessId() == 0 {
		return nil, localDevelopmentFailure(codes.InvalidArgument, runtimev1.ReasonCode_LOCAL_APP_LAUNCH_LEASE_REQUIRED)
	}
	desktopConnection, ok := protectedlocal.DesktopConnectionFromContext(ctx)
	if !ok || desktopConnection == nil {
		return nil, localDevelopmentFailureAtStage(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_PROCESS_MISMATCH, "rebind-supervisor")
	}
	desktopPeer, direct := desktopConnection.DirectDesktopPeer()
	if !direct {
		return nil, localDevelopmentFailureAtStage(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_PROCESS_MISMATCH, "rebind-supervisor")
	}
	deadline, err := protectedlocal.RebindPlatformDirectLocalAppLaunch(
		s.directLocalAppLaunches,
		launchID,
		req.GetChildProcessId(),
		desktopPeer,
		s.now().UTC().Add(localDevelopmentProcessBindTTL),
	)
	if err != nil {
		if errors.Is(err, protectedlocal.ErrDirectLocalAppLaunchUnavailable) {
			return nil, localDevelopmentFailureAtStageFromCause(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_LAUNCH_LEASE_REQUIRED, "rebind-launch-unavailable", err)
		}
		return nil, localDevelopmentFailureAtStageFromCause(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_PROCESS_MISMATCH, "rebind-direct-peer", err)
	}
	return &runtimev1.RebindLocalAppProcessResponse{
		LaunchId: append([]byte(nil), launchID[:]...), BindDeadline: timestamppb.New(deadline), ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED,
	}, nil
}

func (s *Service) EndLocalDevelopmentRun(ctx context.Context, req *runtimev1.EndLocalDevelopmentRunRequest) (*runtimev1.EndLocalDevelopmentRunResponse, error) {
	if err := requireProtectedLocalDevelopmentDesktop(ctx); err != nil {
		return nil, err
	}
	if s == nil || s.localDevelopment == nil || req == nil {
		return nil, localDevelopmentFailure(codes.FailedPrecondition, runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE)
	}
	handle, handleOK := localDevelopmentIdentifierFromBytes(req.GetRegistrationHandle())
	runID, runOK := localDevelopmentIdentifierFromBytes(req.GetSupervisorRunId())
	if !handleOK || !runOK {
		return nil, localDevelopmentFailure(codes.InvalidArgument, runtimev1.ReasonCode_LOCAL_APP_LAUNCH_LEASE_REQUIRED)
	}
	if err := s.localDevelopment.EndRun(ctx, handle, runID); err != nil {
		return nil, localDevelopmentStoreError(err)
	}
	if s.directLocalAppLaunches != nil {
		s.directLocalAppLaunches.RevokeRun(handle, runID)
	}
	if s.localDevWebPeers != nil {
		s.localDevWebPeers.StopLocalDevRun(localDevelopmentRegistrationHandleRef(handle), runID)
	}
	if connection, ok := protectedlocal.DesktopConnectionFromContext(ctx); ok {
		s.localDevelopment.endProcess(ctx, connection, handle, runID)
	}
	return &runtimev1.EndLocalDevelopmentRunResponse{ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED}, nil
}

// @nimi-authority: rule.nimi.platform.remote-clients.local-web-development
func (s *Service) ConnectLocalDevelopmentWebPeer(ctx context.Context, req *runtimev1.ConnectLocalDevelopmentWebPeerRequest) (*runtimev1.ConnectLocalDevelopmentWebPeerResponse, error) {
	if err := requireProtectedLocalDevelopmentDesktop(ctx); err != nil {
		return nil, err
	}
	if s == nil || s.localDevelopment == nil || s.localAppKernel == nil || s.localDevWebPeers == nil || req == nil {
		return nil, localDevelopmentFailure(codes.FailedPrecondition, runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE)
	}
	handle, handleOK := localDevelopmentIdentifierFromBytes(req.GetRegistrationHandle())
	runID, runOK := localDevelopmentIdentifierFromBytes(req.GetSupervisorRunId())
	if !handleOK || !runOK {
		return nil, localDevelopmentFailure(codes.InvalidArgument, runtimev1.ReasonCode_LOCAL_APP_LAUNCH_LEASE_REQUIRED)
	}
	if strings.TrimSpace(req.GetOrigin()) == "" || strings.TrimSpace(req.GetOfferSdp()) == "" {
		return nil, localDevelopmentFailure(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	if err := s.localDevelopment.RequireDeveloperMode(ctx); err != nil {
		return nil, localDevelopmentFailureFromCause(codes.FailedPrecondition, runtimev1.ReasonCode_LOCAL_APP_DEVELOPER_MODE_DISABLED, err)
	}
	account, generation, invalidated, accountOK := s.bindAuthenticatedRuntimeAccount(ctx)
	if !accountOK || account == nil {
		return nil, localDevelopmentFailure(codes.FailedPrecondition, runtimev1.ReasonCode_PRINCIPAL_UNAUTHORIZED)
	}
	regHandle := localDevelopmentRegistrationHandleRef(handle)
	registration, err := s.localAppKernel.Registrations().GetActiveByHandle(ctx, regHandle)
	if err != nil || registration.State != localappkernel.RegistrationStateActive ||
		registration.SourceClass != localappkernel.SourceClassLocalDevelopment ||
		registration.ShellKind != int32(runtimev1.LocalDevelopmentShellKind_LOCAL_DEVELOPMENT_SHELL_KIND_WEB) {
		return nil, localDevelopmentFailureFromCause(codes.FailedPrecondition, runtimev1.ReasonCode_LOCAL_APP_RECORD_NOT_FOUND, err)
	}
	if !s.localDevWebPeers.IsLocalDevRunActive(registration.RegistrationHandle, runID) {
		return nil, localDevelopmentFailure(codes.FailedPrecondition, runtimev1.ReasonCode_LOCAL_APP_SESSION_REVOKED)
	}
	result, err := s.localDevWebPeers.ConnectLocalDevPeer(ctx, remoteaccess.LocalDevPeerConnectRequest{
		Registration:       registration,
		SupervisorRunID:    runID,
		Origin:             req.GetOrigin(),
		OfferSDP:           req.GetOfferSdp(),
		AccountID:          account.GetAccountId(),
		RealmEnvironmentID: account.GetRealmEnvironmentId(),
		AccountGeneration:  generation,
		AccountInvalidated: invalidated,
	})
	if err != nil {
		switch {
		case errors.Is(err, remoteaccess.ErrLocalDevOriginInvalid):
			return nil, localDevelopmentFailureFromCause(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID, err)
		case errors.Is(err, remoteaccess.ErrLocalDevRunInactive):
			return nil, localDevelopmentFailureFromCause(codes.FailedPrecondition, runtimev1.ReasonCode_LOCAL_APP_SESSION_REVOKED, err)
		case errors.Is(err, remoteaccess.ErrLocalDevPeerLimitReached):
			return nil, localDevelopmentFailureFromCause(codes.ResourceExhausted, runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE, err)
		default:
			return nil, localDevelopmentFailureFromCause(codes.FailedPrecondition, runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE, err)
		}
	}
	return &runtimev1.ConnectLocalDevelopmentWebPeerResponse{
		ConnectionId: result.ConnectionID,
		AnswerSdp:    result.AnswerSDP,
		ExpiresAt:    timestamppb.New(result.ExpiresAt.UTC()),
		ReasonCode:   runtimev1.ReasonCode_ACTION_EXECUTED,
	}, nil
}

// @nimi-authority: rule.nimi.platform.remote-clients.local-web-development
func (s *Service) DisconnectLocalDevelopmentWebPeers(ctx context.Context, req *runtimev1.DisconnectLocalDevelopmentWebPeersRequest) (*runtimev1.DisconnectLocalDevelopmentWebPeersResponse, error) {
	if err := requireProtectedLocalDevelopmentDesktop(ctx); err != nil {
		return nil, err
	}
	if s == nil || s.localDevWebPeers == nil || req == nil {
		return nil, localDevelopmentFailure(codes.FailedPrecondition, runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE)
	}
	handle, handleOK := localDevelopmentIdentifierFromBytes(req.GetRegistrationHandle())
	runID, runOK := localDevelopmentIdentifierFromBytes(req.GetSupervisorRunId())
	if !handleOK || !runOK {
		return nil, localDevelopmentFailure(codes.InvalidArgument, runtimev1.ReasonCode_LOCAL_APP_LAUNCH_LEASE_REQUIRED)
	}
	closed, err := s.localDevWebPeers.DisconnectLocalDevPeers(localDevelopmentRegistrationHandleRef(handle), runID, req.GetConnectionIds())
	if err != nil {
		return nil, localDevelopmentFailureFromCause(codes.FailedPrecondition, runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE, err)
	}
	return &runtimev1.DisconnectLocalDevelopmentWebPeersResponse{
		ClosedPeers: closed,
		ReasonCode:  runtimev1.ReasonCode_ACTION_EXECUTED,
	}, nil
}

func localDevelopmentIdentifierFromBytes(value []byte) (protectedlocal.Identifier, bool) {
	if len(value) != protectedlocal.IdentifierBytes {
		return protectedlocal.Identifier{}, false
	}
	var identifier protectedlocal.Identifier
	copy(identifier[:], value)
	return identifier, identifier != (protectedlocal.Identifier{})
}

func requireProtectedLocalDevelopmentDesktop(ctx context.Context) error {
	connection, ok := protectedlocal.DesktopConnectionFromContext(ctx)
	if !ok || connection == nil {
		return localDevelopmentFailure(codes.PermissionDenied, runtimev1.ReasonCode_DESKTOP_CONTROL_TRANSPORT_REQUIRED)
	}
	if !connection.VerifiedDesktopTransport() {
		return localDevelopmentFailure(codes.PermissionDenied, runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH)
	}
	return nil
}

func localDevelopmentRegistrationToProto(registration localappkernel.Registration) *runtimev1.LocalDevelopmentRegistrationProjection {
	handle, ok := localDevelopmentRegistrationIdentifier(registration.RegistrationHandle)
	if !ok {
		return nil
	}
	project := localDevelopmentProjectSnapshot{
		AppID: registration.AppID, DisplayName: registration.DisplayName,
		ProjectRoot: registration.ProjectRoot, ManifestPath: registration.ManifestPath,
		ShellKind: runtimev1.LocalDevelopmentShellKind(registration.ShellKind), RawAppAccess: append([]string(nil), registration.RawDeclaration...),
		ActivatedDomains: append([]string(nil), registration.ActivatedDomains...),
		SourceGeneration: registration.SourceGeneration, DeclarationGeneration: registration.DeclarationGeneration,
	}
	return &runtimev1.LocalDevelopmentRegistrationProjection{
		RegistrationHandle: append([]byte(nil), handle[:]...), Project: localDevelopmentProjectToProto(project),
		RegisteredAt: timestamppb.New(registration.CreatedAt), UpdatedAt: timestamppb.New(registration.UpdatedAt),
		ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED,
	}
}

func localDevelopmentProjectToProto(project localDevelopmentProjectSnapshot) *runtimev1.LocalDevelopmentProjectProjection {
	return &runtimev1.LocalDevelopmentProjectProjection{
		AppId: project.AppID, DisplayName: project.DisplayName,
		CanonicalProjectRoot: project.ProjectRoot, CanonicalManifestPath: project.ManifestPath,
		ShellKind: runtimev1.LocalDevelopmentShellKind(project.ShellKind), AppAccess: append([]string(nil), project.RawAppAccess...),
		TrustClass: localDevelopmentTrustClass, SourceGeneration: project.SourceGeneration,
		DeclarationGeneration: project.DeclarationGeneration,
	}
}

func sameLocalDevelopmentFile(left, right string) bool {
	if sameLocalDevelopmentPath(left, right) {
		return true
	}
	leftInfo, leftErr := os.Stat(left)
	rightInfo, rightErr := os.Stat(right)
	return leftErr == nil && rightErr == nil && leftInfo.Mode().IsRegular() && rightInfo.Mode().IsRegular() && os.SameFile(leftInfo, rightInfo)
}

func sameLocalDevelopmentPath(left, right string) bool {
	left, right = filepath.Clean(left), filepath.Clean(right)
	if filepath.Separator == '\\' {
		return strings.EqualFold(left, right)
	}
	return left == right
}

func localDevelopmentProjectAuthorityError(err error) error {
	return localDevelopmentFailureAtStageFromCause(codes.FailedPrecondition, runtimev1.ReasonCode_LOCAL_APP_PROVENANCE_UNAVAILABLE, "project-authority", err)
}

func localDevelopmentStoreError(err error) error {
	switch {
	case errors.Is(err, localappkernel.ErrNotFound), errors.Is(err, localappkernel.ErrRegistrationTombstoned):
		return localDevelopmentFailureFromCause(codes.NotFound, runtimev1.ReasonCode_LOCAL_APP_RECORD_NOT_FOUND, err)
	case errors.Is(err, errLocalDevelopmentProjectChanged), errors.Is(err, errLocalDevelopmentProjectUnstable), errors.Is(err, localappkernel.ErrRevisionConflict):
		return localDevelopmentFailureFromCause(codes.FailedPrecondition, runtimev1.ReasonCode_LOCAL_APP_PROVENANCE_UNAVAILABLE, err)
	case errors.Is(err, errLocalDevelopmentLaunchExpired), errors.Is(err, errLocalDevelopmentSessionRevoked):
		return localDevelopmentFailureFromCause(codes.Unauthenticated, runtimev1.ReasonCode_LOCAL_APP_SESSION_REVOKED, err)
	case errors.Is(err, errLocalDevelopmentLaunchMismatch), errors.Is(err, errLocalDevelopmentProcessMismatch):
		return localDevelopmentFailureFromCause(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_PROCESS_MISMATCH, err)
	default:
		return localDevelopmentFailureFromCause(codes.FailedPrecondition, runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE, err)
	}
}

func localDevelopmentFailure(code codes.Code, reason runtimev1.ReasonCode) error {
	return grpcerr.WithReasonCode(code, reason)
}

func localDevelopmentFailureFromCause(code codes.Code, reason runtimev1.ReasonCode, cause error) error {
	return grpcerr.WrapWithReasonCode(code, reason, cause, grpcerr.ReasonOptions{Message: "local development operation failed"})
}

func localDevelopmentFailureAtStage(code codes.Code, reason runtimev1.ReasonCode, stage string) error {
	return grpcerr.WithReasonCodeOptions(code, reason, grpcerr.ReasonOptions{Metadata: map[string]string{"diagnostic_stage": stage}})
}

func localDevelopmentFailureAtStageFromCause(code codes.Code, reason runtimev1.ReasonCode, stage string, cause error) error {
	return grpcerr.WrapWithReasonCode(code, reason, cause, grpcerr.ReasonOptions{Message: "local development operation failed", Metadata: map[string]string{"diagnostic_stage": stage}})
}
