package auth

import (
	"context"
	"errors"
	"log/slog"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/auditlog"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/protectedlocal"
	"github.com/nimiplatform/nimi/runtime/internal/protocol/envelope"
	"google.golang.org/grpc/codes"
)

type Option func(*Service)

type runtimeAccountSecurityContextProvider interface {
	AuthenticatedRuntimeSecurityContext(context.Context) (*runtimev1.AccountProjection, uint64, bool)
}

type LocalAppSessionProjection struct {
	Features              *runtimev1.AppFeatureAvailability
	CurrentUser           *runtimev1.CurrentUserDisplayProjection
	CurrentUserReasonCode runtimev1.ReasonCode
	// AppID and AccountID attribute the session's audit record. They never
	// enter the App-facing response.
	AppID     string
	AccountID string
}

type localAppSessionOpener interface {
	OpenLocalAppSessionProjection(context.Context) (LocalAppSessionProjection, error)
	RenewLocalAppSessionProjection(context.Context) (LocalAppSessionProjection, error)
	RebindLocalAppSessionProjection(context.Context) (LocalAppSessionProjection, error)
}

func WithDesktopSessionManager(manager *protectedlocal.DesktopSessionManager) Option {
	return func(service *Service) {
		service.desktopSessions = manager
	}
}

// Service implements RuntimeAuthService for protected Desktop and Local App sessions.
type Service struct {
	runtimev1.UnimplementedRuntimeAuthServiceServer
	logger          *slog.Logger
	auditStore      *auditlog.Store
	desktopSessions *protectedlocal.DesktopSessionManager
	accountSecurity runtimeAccountSecurityContextProvider
	localAppOpener  localAppSessionOpener
}

func New(logger *slog.Logger) *Service {
	return NewWithDependencies(logger, nil, 0, 0)
}

// NewWithDependencies creates a Service with an audit store and optional session managers.
func NewWithDependencies(logger *slog.Logger, auditStore *auditlog.Store, _ int32, _ int32, options ...Option) *Service {
	service := &Service{
		logger:     logger,
		auditStore: auditStore,
	}
	for _, option := range options {
		if option != nil {
			option(service)
		}
	}
	return service
}

func (s *Service) SetRuntimeAccountSecurityContextProvider(provider runtimeAccountSecurityContextProvider) {
	s.accountSecurity = provider
}

func (s *Service) SetLocalAppSessionOpener(opener localAppSessionOpener) {
	s.localAppOpener = opener
}

// OpenDesktopSession establishes non-portable Desktop authority from the
// protected connection attached by the native transport. The empty request and
// response projections never participate in authorization.
func (s *Service) OpenDesktopSession(ctx context.Context, _ *runtimev1.OpenDesktopSessionRequest) (_ *runtimev1.OpenDesktopSessionResponse, err error) {
	const operation = "OpenDesktopSession"
	defer func() {
		if err != nil {
			s.recordSessionRefusal(ctx, operation, envelope.ProtectedDesktopAppID, err, nil)
		}
	}()
	if s.desktopSessions == nil {
		retryable := false
		return nil, grpcerr.WithReasonCodeOptions(codes.Unavailable, runtimev1.ReasonCode_PROTECTED_LOCAL_LEDGER_UNAVAILABLE, grpcerr.ReasonOptions{
			ActionHint: "restart_runtime_service",
			Retryable:  &retryable,
		})
	}
	projection, err := s.desktopSessions.Open(ctx)
	if err != nil {
		return nil, protectedDesktopSessionError(err)
	}
	if len(projection.DesktopSessionID) != protectedlocal.IdentifierBytes || len(projection.RuntimeBootEpoch) != protectedlocal.IdentifierBytes {
		s.desktopSessions.RevokeContextSession(ctx)
		return nil, grpcerr.WithReasonCodeOptions(codes.Internal, runtimev1.ReasonCode_PROTECTED_LOCAL_LEDGER_UNAVAILABLE, grpcerr.ReasonOptions{
			ActionHint: "restart_runtime_service",
		})
	}
	// The session authority is live only in process memory. It is handed out
	// only after its result is durably recorded; otherwise it is revoked and
	// the open fails closed, so no unaudited Desktop session exists.
	if auditErr := s.recordSessionEstablished(ctx, operation, envelope.ProtectedDesktopAppID, "", map[string]any{
		"session_ref": sessionReference("dsr", projection.DesktopSessionID),
	}); auditErr != nil {
		s.desktopSessions.RevokeContextSession(ctx)
		retryable := true
		return nil, grpcerr.WrapWithReasonCode(codes.Unavailable, runtimev1.ReasonCode_PROTECTED_LOCAL_LEDGER_UNAVAILABLE, auditErr, grpcerr.ReasonOptions{
			ActionHint: "restart_runtime_service",
			Retryable:  &retryable,
			Message:    "protected desktop session could not be recorded",
			Metadata:   map[string]string{"audit_disposition": "unrecorded"},
		})
	}
	return &runtimev1.OpenDesktopSessionResponse{
		DesktopSessionId: append([]byte(nil), projection.DesktopSessionID...),
		RuntimeBootEpoch: append([]byte(nil), projection.RuntimeBootEpoch...),
	}, nil
}

func protectedDesktopSessionError(err error) error {
	var failure *protectedlocal.Failure
	if !errors.As(err, &failure) {
		return grpcerr.WrapWithReasonCode(codes.Unavailable, runtimev1.ReasonCode_PROTECTED_LOCAL_LEDGER_UNAVAILABLE, err, grpcerr.ReasonOptions{
			ActionHint: "restart_runtime_service",
			Message:    "protected desktop session could not be opened",
		})
	}
	reasonValue, ok := runtimev1.ReasonCode_value[string(failure.Reason())]
	if !ok {
		return grpcerr.WrapWithReasonCode(codes.Unavailable, runtimev1.ReasonCode_PROTECTED_LOCAL_LEDGER_UNAVAILABLE, err, grpcerr.ReasonOptions{
			ActionHint: "restart_runtime_service",
			Message:    "protected desktop session could not be opened",
		})
	}
	reason := runtimev1.ReasonCode(reasonValue)
	retryable := failure.Retryable()
	return grpcerr.WrapWithReasonCode(protectedDesktopSessionCode(failure.Reason()), reason, err, grpcerr.ReasonOptions{
		ActionHint: failure.ActionHint(),
		Retryable:  &retryable,
		Message:    "protected desktop session could not be opened",
	})
}

func protectedDesktopSessionCode(reason protectedlocal.Reason) codes.Code {
	switch reason {
	case protectedlocal.ReasonDesktopControlTransportRequired,
		protectedlocal.ReasonDesktopExecutableTrustFailed,
		protectedlocal.ReasonProtectedOriginRoleMismatch,
		protectedlocal.ReasonProtectedLocalRuntimePrincipalRequired:
		return codes.PermissionDenied
	case protectedlocal.ReasonDesktopProcessVerificationUnavailable:
		return codes.Unauthenticated
	case protectedlocal.ReasonProtectedLocalBootEpochMismatch:
		return codes.FailedPrecondition
	case protectedlocal.ReasonProtectedLocalLedgerRollbackDetected:
		return codes.DataLoss
	default:
		return codes.Unavailable
	}
}
