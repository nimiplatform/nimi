package ai

import (
	"context"
	"errors"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	runtimeartifact "github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"google.golang.org/grpc/codes"
)

type localAppArtifactOperation = runtimeartifact.LocalAppArtifactUse

const (
	localAppArtifactOperationInlineRead       = runtimeartifact.LocalAppArtifactUseInlineRead
	localAppArtifactOperationInput            = runtimeartifact.LocalAppArtifactUseScenarioInput
	localAppArtifactOperationAdoption         = runtimeartifact.LocalAppArtifactUseAdoption
	localAppArtifactOperationAudioPreparation = runtimeartifact.LocalAppArtifactUseAudioPreparation
)

// openAuthorizedLocalAppArtifact is the single account-plus-registration
// authorizer for every strengthened Local App artifact consumer. AppID is
// deliberately absent from the comparison and remains producer metadata only.
// Missing, foreign, corrupt, and historical subject-unbound records share the
// same public result so selectors cannot be used as an existence oracle.
func (s *Service) openAuthorizedLocalAppArtifact(
	ctx context.Context,
	decision accountservice.LocalAppCallerDecision,
	artifactID string,
	operation localAppArtifactOperation,
) (*runtimeartifact.ArtifactSource, error) {
	return s.openAuthorizedLocalAppArtifactChecked(ctx, decision, artifactID, operation, nil)
}

func (s *Service) openAuthorizedLocalAppArtifactChecked(
	ctx context.Context,
	decision accountservice.LocalAppCallerDecision,
	artifactID string,
	operation localAppArtifactOperation,
	postAuthCheck func(runtimeartifact.ArtifactRecord) error,
) (*runtimeartifact.ArtifactSource, error) {
	forbidden := func() (*runtimeartifact.ArtifactSource, error) {
		return nil, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_ARTIFACT_FORBIDDEN)
	}
	if s == nil {
		return forbidden()
	}
	var checkErr error
	var wrappedCheck func(runtimeartifact.ArtifactRecord) error
	if postAuthCheck != nil {
		wrappedCheck = func(rec runtimeartifact.ArtifactRecord) error {
			if err := postAuthCheck(rec); err != nil {
				checkErr = err
				return err
			}
			return nil
		}
	}
	source, err := runtimeartifact.OpenAuthorizedLocalAppArtifactChecked(ctx, s.runtimeArtifacts, artifactID, runtimeartifact.LocalAppArtifactOwner{
		AccountID: decision.AccountID, RegisteredAppSubject: decision.RegisteredAppSubject,
	}, operation, wrappedCheck)
	if checkErr != nil {
		return nil, checkErr
	}
	if errors.Is(err, runtimeartifact.ErrArtifactTooLarge) {
		return nil, grpcerr.WithReasonCode(codes.ResourceExhausted, runtimev1.ReasonCode_ARTIFACT_TOO_LARGE)
	}
	if err != nil {
		return forbidden()
	}
	return source, nil
}
