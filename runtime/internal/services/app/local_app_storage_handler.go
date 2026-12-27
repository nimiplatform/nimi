package app

import (
	"context"
	"errors"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/appstorage"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappkernel"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

func (s *Service) ReadLocalAppStorageJson(ctx context.Context, req *runtimev1.ReadLocalAppStorageJsonRequest) (*runtimev1.ReadLocalAppStorageJsonResponse, error) {
	decision, owner, err := s.localAppStorageDecision(ctx, accountservice.LocalAppOperationStorageJSONRead)
	if err != nil {
		return nil, err
	}
	if req == nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_APP_STORAGE_PATH_INVALID)
	}
	document, readErr := s.localAppJSONStore.Read(ctx, owner, req.GetRelativePath())
	if readErr != nil {
		return nil, localAppStorageFailure(readErr)
	}
	if err := s.commitLocalAppStorage(ctx, localappop.IngressStorageJSONRead, decision, func() error { return nil }); err != nil {
		return nil, localAppStorageCommitFailure(err)
	}
	return &runtimev1.ReadLocalAppStorageJsonResponse{
		JsonValue:  append([]byte(nil), document.JSONValue...),
		SizeBytes:  document.SizeBytes,
		ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED,
	}, nil
}

func (s *Service) WriteLocalAppStorageJson(ctx context.Context, req *runtimev1.WriteLocalAppStorageJsonRequest) (*runtimev1.WriteLocalAppStorageJsonResponse, error) {
	decision, owner, err := s.localAppStorageDecision(ctx, accountservice.LocalAppOperationStorageJSONWrite)
	if err != nil {
		return nil, err
	}
	if req == nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	var commitErr error
	document, writeErr := s.localAppJSONStore.Write(ctx, owner, req.GetRelativePath(), req.GetJsonValue(), func(commit func() error) error {
		commitErr = s.commitLocalAppStorage(ctx, localappop.IngressStorageJSONWrite, decision, commit)
		return commitErr
	})
	if commitErr != nil {
		return nil, localAppStorageCommitFailure(commitErr)
	}
	if writeErr != nil {
		return nil, localAppStorageFailure(writeErr)
	}
	return &runtimev1.WriteLocalAppStorageJsonResponse{
		JsonValue:  append([]byte(nil), document.JSONValue...),
		SizeBytes:  document.SizeBytes,
		ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED,
	}, nil
}

func (s *Service) RemoveLocalAppStorageJson(ctx context.Context, req *runtimev1.RemoveLocalAppStorageJsonRequest) (*runtimev1.RemoveLocalAppStorageJsonResponse, error) {
	decision, owner, err := s.localAppStorageDecision(ctx, accountservice.LocalAppOperationStorageJSONRemove)
	if err != nil {
		return nil, err
	}
	if req == nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_APP_STORAGE_PATH_INVALID)
	}
	var commitErr error
	removed, removeErr := s.localAppJSONStore.Remove(ctx, owner, req.GetRelativePath(), func(commit func() error) error {
		commitErr = s.commitLocalAppStorage(ctx, localappop.IngressStorageJSONRemove, decision, commit)
		return commitErr
	})
	if commitErr != nil {
		return nil, localAppStorageCommitFailure(commitErr)
	}
	if removeErr != nil {
		return nil, localAppStorageFailure(removeErr)
	}
	return &runtimev1.RemoveLocalAppStorageJsonResponse{Removed: removed, ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED}, nil
}

func (s *Service) localAppStorageDecision(ctx context.Context, operation accountservice.LocalAppOperation) (accountservice.LocalAppCallerDecision, appstorage.ManagedOwner, error) {
	if s == nil || strings.TrimSpace(s.appStorageDataRoot) == "" || s.localAppJSONStoreErr != nil || s.localAppJSONStore == nil {
		return accountservice.LocalAppCallerDecision{}, appstorage.ManagedOwner{}, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
	}
	if err := ctx.Err(); err != nil {
		return accountservice.LocalAppCallerDecision{}, appstorage.ManagedOwner{}, status.FromContextError(err).Err()
	}
	decision, ok := accountservice.AuthorizedLocalAppDecisionFromContext(ctx)
	if !ok || decision.Operation != operation || decision.AuthorityClass != localappop.AuthorityClassBase ||
		decision.OperationCapability != appstorage.LocalAppPrivateStorageEntitlement ||
		strings.TrimSpace(decision.AccountID) == "" || decision.AccountID != strings.TrimSpace(decision.AccountID) ||
		strings.TrimSpace(decision.RegisteredAppSubject) == "" || decision.RegisteredAppSubject != strings.TrimSpace(decision.RegisteredAppSubject) ||
		decision.ExpiresAt.IsZero() || !s.now().UTC().Before(decision.ExpiresAt.UTC()) {
		return accountservice.LocalAppCallerDecision{}, appstorage.ManagedOwner{}, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE)
	}
	owner, err := s.resolveSaveOwner(ctx, localAppAssetOwner(decision))
	if err != nil {
		return accountservice.LocalAppCallerDecision{}, appstorage.ManagedOwner{}, localAppStorageFailure(err)
	}
	return decision, owner, nil
}

// Only the storage calls receive the retained partition. Session checks and
// authorization of Jobs and source artifacts continue to receive the live subject.
// @nimi-authority: rule.nimi.runtime.app-surface.r040
func (s *Service) resolveSaveOwner(ctx context.Context, caller appstorage.ManagedOwner) (appstorage.ManagedOwner, error) {
	if s.localAppKernel == nil {
		return caller, nil
	}
	key, err := s.localAppKernel.Registrations().ResolveSaveSubject(ctx, caller.AccountID, caller.RegisteredAppSubject, func(prior string) (bool, error) {
		return appstorage.HasCommittedSave(ctx, s.appStorageStateDirectory(), appstorage.ManagedOwner{AccountID: caller.AccountID, RegisteredAppSubject: prior})
	})
	if err != nil {
		return appstorage.ManagedOwner{}, err
	}
	return appstorage.ManagedOwner{AccountID: caller.AccountID, RegisteredAppSubject: key}, nil
}

func (s *Service) authorizedAppDecisionContext(ctx context.Context, decision accountservice.LocalAppCallerDecision) context.Context {
	ctx = accountservice.ContextWithAuthorizedLocalAppDecision(ctx, decision)
	var ingress localappop.Ingress
	switch decision.Operation {
	case localappop.OperationArtifactUpload:
		ingress = localappop.IngressArtifactUpload
	case localappop.OperationArtifactUploadStream:
		ingress = localappop.IngressArtifactUploadStream
	case localappop.OperationAgentSessionAttachmentUpload:
		ingress = localappop.IngressAgentSessionAttachmentUpload
	default:
		return ctx
	}
	return runtimeartifact.WithAppUploadCommit(ctx, func(current context.Context, publish func() error) error {
		return s.commitLocalAppStorage(current, ingress, decision, publish)
	})
}

// The owner was captured before preparation/queueing. Fresh admission must
// authorize that SAME owner and scope, not a rebound connection's new account.
func (s *Service) commitLocalAppStorage(ctx context.Context, ingress localappop.Ingress, expected accountservice.LocalAppCallerDecision, commit func() error) error {
	return s.CommitLocalAppIngress(ctx, ingress, func(authorized context.Context) error {
		current, ok := accountservice.AuthorizedLocalAppDecisionFromContext(authorized)
		if !ok || current.AccountID != expected.AccountID || current.RealmEnvironmentID != expected.RealmEnvironmentID ||
			current.AccountGeneration != expected.AccountGeneration || current.RegisteredAppSubject != expected.RegisteredAppSubject ||
			current.SourceGeneration != expected.SourceGeneration || current.DeclarationGeneration != expected.DeclarationGeneration ||
			current.SessionID != expected.SessionID || !s.now().UTC().Before(expected.ExpiresAt.UTC()) {
			return grpcerr.WithReasonCode(codes.Unauthenticated, runtimev1.ReasonCode_LOCAL_APP_SESSION_REVOKED)
		}
		select {
		case <-expected.SessionInvalidated:
			return grpcerr.WithReasonCode(codes.Unauthenticated, runtimev1.ReasonCode_LOCAL_APP_SESSION_REVOKED)
		default:
		}
		return commit()
	})
}

func localAppStorageFailure(err error) error {
	options := grpcerr.ReasonOptions{Message: "local app storage operation failed"}
	switch {
	case errors.Is(err, context.Canceled), errors.Is(err, context.DeadlineExceeded):
		return status.FromContextError(err).Err()
	case errors.Is(err, appstorage.ErrLocalAppJSONPathInvalid):
		return grpcerr.WrapWithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_APP_STORAGE_PATH_INVALID, err, options)
	case errors.Is(err, appstorage.ErrLocalAppJSONNotFound), errors.Is(err, localappkernel.ErrNotFound), errors.Is(err, localappkernel.ErrRegistrationTombstoned):
		return grpcerr.WrapWithReasonCode(codes.NotFound, runtimev1.ReasonCode_APP_STORAGE_ENTRY_NOT_FOUND, err, options)
	case errors.Is(err, appstorage.ErrLocalAppJSONQuota):
		return grpcerr.WrapWithReasonCode(codes.ResourceExhausted, runtimev1.ReasonCode_APP_STORAGE_QUOTA_EXCEEDED, err, options)
	case errors.Is(err, appstorage.ErrLocalAppJSONValueInvalid):
		return grpcerr.WrapWithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID, err, options)
	default:
		return grpcerr.WrapWithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE, err, options)
	}
}

func localAppStorageCommitFailure(err error) error {
	if _, ok := status.FromError(err); ok {
		return err
	}
	return localAppStorageFailure(err)
}
