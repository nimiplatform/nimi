package app

import (
	"context"
	"errors"
	"unicode/utf8"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/nimiappinstall"
	"google.golang.org/grpc/codes"
)

func (s *Service) sharedPackageHandle(ctx context.Context, selector []byte) (string, error) {
	if err := requireProtectedLocalDevelopmentDesktop(ctx); err != nil {
		return "", err
	}
	if len(selector) == 0 || len(selector) > 160 || !utf8.Valid(selector) {
		return "", grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	if s == nil || s.appInstallCoordinator == nil {
		return "", grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_APP_PACKAGE_UPDATE_UNAVAILABLE)
	}
	return string(selector), nil
}

func sharedPackageActionError(err error) error {
	if errors.Is(err, nimiappinstall.ErrUpdateHostRunning) {
		return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_APP_PACKAGE_HOST_RUNNING)
	}
	return appPackageInstallStartError(err)
}

func (s *Service) StartAppPackageRepair(ctx context.Context, req *runtimev1.StartAppPackageRepairRequest) (*runtimev1.StartAppPackageRepairResponse, error) {
	handle, err := s.sharedPackageHandle(ctx, req.GetLaunchSelector())
	if err != nil {
		return nil, err
	}
	job, err := s.appInstallCoordinator.StartRepair(ctx, handle, s.requireInstalledAppStoppedForUpdate)
	if err != nil {
		return nil, sharedPackageActionError(err)
	}
	projected, err := appPackageJobProjection(job)
	if err != nil {
		return nil, err
	}
	return &runtimev1.StartAppPackageRepairResponse{Job: projected, ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED}, nil
}
