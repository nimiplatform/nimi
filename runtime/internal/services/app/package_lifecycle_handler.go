package app

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/appidentity"
	"github.com/nimiplatform/nimi/runtime/internal/appsafety"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappkernel"
	"github.com/nimiplatform/nimi/runtime/internal/nimiappinstall"
	"github.com/nimiplatform/nimi/runtime/internal/protectedlocal"
	"github.com/nimiplatform/nimi/runtime/internal/publicappregistry"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/timestamppb"
)

const approvedAppCatalogRefreshCoalesceWindow = 3 * time.Second

type approvedAppCatalogRefreshFlight struct {
	done     chan struct{}
	response *catalogView
	err      error
}

type ApprovedAppCatalogProvider interface {
	ListCurrentPlatformTargets(context.Context) ([]publicappregistry.BrowseTarget, error)
}

// Share one immutable host view between simultaneous page and update queries.
// Only the caller's requested IDs are ever materialized as RPC messages.
type catalogView struct {
	targets           []publicappregistry.BrowseTarget
	updatedAt         time.Time
	stale, refreshing bool
}

func (s *Service) closeApprovedAppCatalogRefresh() {
	if s == nil {
		return
	}
	s.catalogRefreshMu.Lock()
	s.catalogRefreshClosed = true
	s.catalogRefreshResumePending = false
	cancel := s.catalogRefreshCancel
	done := s.catalogRefreshDrainDone
	if done == nil {
		done = make(chan struct{})
		s.catalogRefreshDrainDone = done
		go func() {
			s.catalogRefreshWG.Wait()
			s.catalogRefreshPersistMu.Lock()
			s.catalogRefreshPersistMu.Unlock()
			s.catalogRefreshMu.Lock()
			close(done)
			s.catalogRefreshMu.Unlock()
		}()
	}
	s.catalogRefreshMu.Unlock()
	if cancel != nil {
		cancel()
	}
	<-done
}

func (s *Service) reopenCatalogRefreshLocked() {
	if s.catalogRefreshCancel != nil {
		s.catalogRefreshCancel()
	}
	s.catalogRefreshCtx, s.catalogRefreshCancel = context.WithCancel(context.Background())
	s.catalogRefreshQuiesced = false
	s.catalogRefreshResumePending = false
	s.catalogRefreshDrainDone = nil
	s.catalogRefreshCompleted = false
	s.catalogLastLiveResponse = nil
	s.catalogLastRefreshErr = nil
	s.catalogLastRefreshAt = time.Time{}
}

// QuiesceDataRootContext cancels and drains background approved App catalog
// refresh work so no post-handoff write can reach the old data root's SQLite.
// @nimi-authority: rule.nimi.platform.product-lifecycle.p-mig-007a
func (s *Service) QuiesceDataRootContext(ctx context.Context) error {
	if s == nil {
		return nil
	}
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	s.catalogRefreshMu.Lock()
	s.catalogRefreshQuiesced = true
	s.catalogRefreshResumePending = false
	cancel := s.catalogRefreshCancel
	if s.catalogRefreshDrainDone == nil {
		done := make(chan struct{})
		s.catalogRefreshDrainDone = done
		go func() {
			s.catalogRefreshWG.Wait()
			s.catalogRefreshPersistMu.Lock()
			s.catalogRefreshPersistMu.Unlock()
			s.catalogRefreshMu.Lock()
			close(done)
			if s.catalogRefreshResumePending && !s.catalogRefreshClosed {
				s.reopenCatalogRefreshLocked()
			}
			s.catalogRefreshMu.Unlock()
		}()
	}
	done := s.catalogRefreshDrainDone
	s.catalogRefreshMu.Unlock()
	if cancel != nil {
		cancel()
	}
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-done:
		return nil
	}
}

// ResumeDataRootAfterAbort restores background approved App catalog refreshes
// on the original root if Product Control aborts a pre-commit handoff.
func (s *Service) ResumeDataRootAfterAbort() {
	if s == nil {
		return
	}
	s.catalogRefreshMu.Lock()
	defer s.catalogRefreshMu.Unlock()
	if s.catalogRefreshClosed || !s.catalogRefreshQuiesced {
		return
	}
	if s.catalogRefreshDrainDone == nil {
		s.reopenCatalogRefreshLocked()
		return
	}
	select {
	case <-s.catalogRefreshDrainDone:
		s.reopenCatalogRefreshLocked()
	default:
		s.catalogRefreshResumePending = true
	}
}

func (s *Service) checkCatalogRefreshPersistAllowed(ctx context.Context) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	s.catalogRefreshMu.Lock()
	stopped := s.catalogRefreshClosed || s.catalogRefreshQuiesced
	s.catalogRefreshMu.Unlock()
	if stopped {
		return context.Canceled
	}
	return nil
}

func (s *Service) startOrJoinApprovedAppCatalogRefreshFlight() (*approvedAppCatalogRefreshFlight, bool) {
	s.catalogRefreshMu.Lock()
	if s.catalogRefreshClosed || s.catalogRefreshQuiesced {
		s.catalogRefreshMu.Unlock()
		return nil, false
	}
	if s.catalogRefreshFlight != nil {
		flight := s.catalogRefreshFlight
		s.catalogRefreshMu.Unlock()
		return flight, true
	}
	flight := &approvedAppCatalogRefreshFlight{done: make(chan struct{})}
	refreshCtx := s.catalogRefreshCtx
	if refreshCtx == nil {
		refreshCtx = context.Background()
	}
	s.catalogRefreshFlight = flight
	s.catalogRefreshWG.Add(1)
	s.catalogRefreshMu.Unlock()
	go s.runApprovedAppCatalogRefreshFlight(flight, refreshCtx)
	return flight, true
}

func (s *Service) runApprovedAppCatalogRefreshFlight(
	flight *approvedAppCatalogRefreshFlight,
	refreshCtx context.Context,
) {
	defer s.catalogRefreshWG.Done()
	resp, err := s.fetchLiveApprovedAppCatalogTargets(refreshCtx)
	completedAt := s.now().UTC()
	s.catalogRefreshMu.Lock()
	flight.response = resp
	flight.err = err
	if !s.catalogRefreshClosed && !s.catalogRefreshQuiesced && refreshCtx.Err() == nil {
		if err == nil && resp != nil {
			s.catalogLastLiveResponse = resp
			s.catalogLastRefreshErr = nil
		} else {
			s.catalogLastLiveResponse = nil
			s.catalogLastRefreshErr = err
		}
		s.catalogRefreshCompleted = true
		s.catalogLastRefreshAt = completedAt
	}
	if s.catalogRefreshFlight == flight {
		s.catalogRefreshFlight = nil
	}
	close(flight.done)
	s.catalogRefreshMu.Unlock()
}

func waitApprovedAppCatalogRefreshFlight(
	ctx context.Context,
	flight *approvedAppCatalogRefreshFlight,
) (*catalogView, error) {
	if flight == nil {
		return nil, context.Canceled
	}
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-flight.done:
		return flight.response, flight.err
	}
}

func (s *Service) fetchLiveApprovedAppCatalogTargets(
	ctx context.Context,
) (*catalogView, error) {
	targets, err := s.approvedAppCatalog.ListCurrentPlatformTargets(ctx)
	if err != nil {
		return nil, err
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	updatedAt := s.now().UTC()
	s.catalogRefreshPersistMu.Lock()
	if err := s.checkCatalogRefreshPersistAllowed(ctx); err != nil {
		s.catalogRefreshPersistMu.Unlock()
		return nil, err
	}
	persistCtx := context.WithoutCancel(ctx)
	s.saveApprovedAppCatalogBrowseProjection(persistCtx, targets, updatedAt)
	s.catalogRefreshPersistMu.Unlock()
	return &catalogView{targets: targets, updatedAt: updatedAt}, nil
}

// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-013a
// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-018a
// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-040c
func (s *Service) ListApprovedAppCatalogTargets(ctx context.Context, req *runtimev1.ListApprovedAppCatalogTargetsRequest) (*runtimev1.ListApprovedAppCatalogTargetsResponse, error) {
	if req == nil || len(req.AppIds) > 50 {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	ids := make(map[string]bool, len(req.AppIds))
	for _, id := range req.AppIds {
		if ids[id] || !appidentity.Valid(id) {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
		}
		ids[id] = true
	}
	host, _, _, _ := publicappregistry.CurrentPlatformTarget()
	if len(ids) == 0 && s != nil && s.localAppKernel != nil {
		installed, err := s.localAppKernel.PackageLifecycle().ListCommittedReleases(ctx)
		if err != nil {
			return nil, appPackageInventoryReadError(err)
		}
		for _, r := range installed {
			if r.SourceClass == localappkernel.SourceClassVerified {
				ids[r.AppID] = true
			}
		}
	}
	if len(ids) == 0 && s != nil && s.approvedAppCatalog != nil && !req.ForceRefresh && !req.AwaitRefresh {
		return &runtimev1.ListApprovedAppCatalogTargetsResponse{HostTarget: host, ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED}, nil
	}
	raw, err := s.listCatalog(ctx, req)
	if err != nil {
		return nil, err
	}
	out := &runtimev1.ListApprovedAppCatalogTargetsResponse{HostTarget: host, ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED, Stale: raw.stale, UpdatedAt: timestamppb.New(raw.updatedAt), RefreshInProgress: raw.refreshing}
	for _, t := range raw.targets {
		if ids[t.AppID] {
			out.Targets = append(out.Targets, approvedAppCatalogBrowseTargetProjection(t))
		}
	}
	return out, nil
}

func (s *Service) ResolveApprovedAppTarget(ctx context.Context, req *runtimev1.ResolveApprovedAppTargetRequest) (*runtimev1.ResolveApprovedAppTargetResponse, error) {
	if req == nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	resolver, ok := s.approvedAppCatalog.(interface {
		ResolveApproved(context.Context, string, string, string) (publicappregistry.ResolvedApprovedTarget, error)
	})
	if !ok {
		return nil, approvedAppCatalogError(publicappregistry.ErrRegistryUnavailable)
	}
	// Exact resolution can update policy state. Drain it with other catalog
	// work before handing the active data root to a different Runtime.
	s.catalogRefreshMu.Lock()
	if s.catalogRefreshClosed || s.catalogRefreshQuiesced {
		s.catalogRefreshMu.Unlock()
		return nil, approvedAppCatalogError(context.Canceled)
	}
	lifetime := s.catalogRefreshCtx
	s.catalogRefreshWG.Add(1)
	s.catalogRefreshMu.Unlock()
	defer s.catalogRefreshWG.Done()
	ctx, cancel := context.WithCancel(ctx)
	stop := context.AfterFunc(lifetime, cancel)
	defer func() { stop(); cancel() }()
	target, err := resolver.ResolveApproved(ctx, req.AppId, req.TargetId, req.Version)
	if err != nil {
		if errors.Is(err, publicappregistry.ErrCatalogTargetNotFound) {
			err = publicappregistry.ErrStaleSelection
		}
		if errors.Is(err, publicappregistry.ErrRegistryUnavailable) || errors.Is(err, publicappregistry.ErrInvalidRegistrySnapshot) {
			return nil, approvedAppCatalogError(err)
		}
		return nil, appPackageLifecycleError("resolve approved App", err)
	}
	item, err := approvedAppCatalogTargetProjection(target)
	if err != nil {
		return nil, approvedAppCatalogError(err)
	}
	return &runtimev1.ResolveApprovedAppTargetResponse{Target: item, ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED}, nil
}

func (s *Service) listCatalog(
	ctx context.Context,
	req *runtimev1.ListApprovedAppCatalogTargetsRequest,
) (*catalogView, error) {
	if req == nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	if s == nil || s.approvedAppCatalog == nil {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_APP_CATALOG_UNAVAILABLE)
	}
	if err := ctx.Err(); err != nil {
		return nil, approvedAppCatalogError(err)
	}
	resolveFlightResult := func(
		resp *catalogView,
		err error,
	) (*catalogView, error) {
		if err == nil && resp != nil {
			return resp, nil
		}
		if errors.Is(err, publicappregistry.ErrRegistryUnavailable) && ctx.Err() == nil {
			if staleResp, ok := s.loadStaleApprovedAppCatalogBrowseProjection(ctx); ok {
				return staleResp, nil
			}
		}
		return nil, approvedAppCatalogError(err)
	}

	if req.GetForceRefresh() {
		flight, ok := s.startOrJoinApprovedAppCatalogRefreshFlight()
		if !ok {
			return nil, approvedAppCatalogError(context.Canceled)
		}
		resp, err := waitApprovedAppCatalogRefreshFlight(ctx, flight)
		return resolveFlightResult(resp, err)
	}

	if req.GetAwaitRefresh() {
		s.catalogRefreshMu.Lock()
		if s.catalogRefreshClosed || s.catalogRefreshQuiesced {
			s.catalogRefreshMu.Unlock()
			return nil, approvedAppCatalogError(context.Canceled)
		}
		flight := s.catalogRefreshFlight
		completed := s.catalogRefreshCompleted
		lastLive := s.catalogLastLiveResponse
		lastErr := s.catalogLastRefreshErr
		s.catalogRefreshMu.Unlock()
		if flight != nil {
			resp, err := waitApprovedAppCatalogRefreshFlight(ctx, flight)
			return resolveFlightResult(resp, err)
		}
		if completed {
			if lastLive != nil {
				return lastLive, nil
			}
			if lastErr != nil {
				return resolveFlightResult(nil, lastErr)
			}
		}
		flight, ok := s.startOrJoinApprovedAppCatalogRefreshFlight()
		if !ok {
			return nil, approvedAppCatalogError(context.Canceled)
		}
		resp, err := waitApprovedAppCatalogRefreshFlight(ctx, flight)
		return resolveFlightResult(resp, err)
	}

	// A completed view is immutable. Reuse it before decoding the disk
	// projection and never copy another page's full set of RPC messages.
	s.catalogRefreshMu.Lock()
	previous := s.catalogLastLiveResponse
	elapsed := s.now().UTC().Sub(s.catalogLastRefreshAt)
	if previous != nil && s.catalogRefreshFlight == nil && !s.catalogRefreshClosed && !s.catalogRefreshQuiesced && elapsed >= 0 && elapsed < approvedAppCatalogRefreshCoalesceWindow {
		s.catalogRefreshMu.Unlock()
		return previous, nil
	}
	s.catalogRefreshMu.Unlock()
	var staleResp *catalogView
	if previous != nil {
		staleResp = &catalogView{targets: previous.targets, updatedAt: previous.updatedAt, stale: true}
	} else {
		staleResp, _ = s.loadStaleApprovedAppCatalogBrowseProjection(ctx)
	}
	if staleResp != nil {
		s.catalogRefreshMu.Lock()
		if s.catalogRefreshClosed || s.catalogRefreshQuiesced {
			s.catalogRefreshMu.Unlock()
			return staleResp, nil
		}
		if s.catalogRefreshFlight != nil {
			s.catalogRefreshMu.Unlock()
			staleResp.refreshing = true
			return staleResp, nil
		}
		if s.catalogLastLiveResponse != nil && s.catalogLastLiveResponse != previous {
			live := s.catalogLastLiveResponse
			s.catalogRefreshMu.Unlock()
			return live, nil
		}
		flight := &approvedAppCatalogRefreshFlight{done: make(chan struct{})}
		refreshCtx := s.catalogRefreshCtx
		if refreshCtx == nil {
			refreshCtx = context.Background()
		}
		s.catalogRefreshFlight = flight
		s.catalogRefreshWG.Add(1)
		s.catalogRefreshMu.Unlock()
		go s.runApprovedAppCatalogRefreshFlight(flight, refreshCtx)
		staleResp.refreshing = true
		return staleResp, nil
	}

	// Empty DB (no persisted browse projection yet): wait on the singleflight live refresh directly.
	flight, ok := s.startOrJoinApprovedAppCatalogRefreshFlight()
	if !ok {
		return nil, approvedAppCatalogError(context.Canceled)
	}
	resp, err := waitApprovedAppCatalogRefreshFlight(ctx, flight)
	return resolveFlightResult(resp, err)
}

// Persist presentation only. The signed-index observer owns policy decisions.
func (s *Service) saveApprovedAppCatalogBrowseProjection(
	ctx context.Context,
	targets []publicappregistry.BrowseTarget,
	updatedAt time.Time,
) {
	if s == nil || s.localAppKernel == nil || s.localAppKernel.PackageLifecycle() == nil {
		return
	}
	platformTargetID, expectedOS, expectedArch, platformErr := publicappregistry.CurrentPlatformTarget()
	if platformErr != nil {
		return
	}
	raw, revision, err := publicappregistry.EncodeBrowseProjection(targets, expectedOS, expectedArch)
	if err != nil {
		if s.logger != nil {
			s.logger.Warn("failed to encode public App Catalog browse projection", "error", err)
		}
		return
	}
	if err := s.localAppKernel.PackageLifecycle().SavePublicCatalogBrowseSnapshot(ctx, localappkernel.PublicCatalogBrowseSnapshot{
		TargetID:         platformTargetID,
		OS:               expectedOS,
		Arch:             expectedArch,
		RegistryRevision: revision,
		ProjectionJSON:   raw,
		UpdatedAt:        updatedAt,
	}); err != nil && s.logger != nil {
		s.logger.Warn("failed to persist public App Catalog browse projection", "error", err)
	}
}

func (s *Service) loadStaleApprovedAppCatalogBrowseProjection(
	ctx context.Context,
) (*catalogView, bool) {
	if s == nil || s.localAppKernel == nil || s.localAppKernel.PackageLifecycle() == nil {
		return nil, false
	}
	platformTargetID, expectedOS, expectedArch, platformErr := publicappregistry.CurrentPlatformTarget()
	if platformErr != nil {
		return nil, false
	}
	snapshot, err := s.localAppKernel.PackageLifecycle().ReadPublicCatalogBrowseSnapshot(ctx, platformTargetID, expectedOS, expectedArch)
	if err != nil {
		return nil, false
	}
	decoded, err := publicappregistry.DecodeBrowseProjection(snapshot.ProjectionJSON, expectedOS, expectedArch)
	if err != nil {
		return nil, false
	}
	return &catalogView{targets: decoded.Targets, stale: true, updatedAt: snapshot.UpdatedAt}, true
}

// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-040a
// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-040b
// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-040c
// @nimi-authority: definition.nimi.runtime.app-surface.registered-app-subject-record-plane
func (s *Service) ListCommittedAppReleases(
	ctx context.Context,
	req *runtimev1.ListCommittedAppReleasesRequest,
) (*runtimev1.ListCommittedAppReleasesResponse, error) {
	if req == nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	store, err := s.packageLifecycleStore()
	if err != nil {
		return nil, err
	}
	releases, err := store.ListCommittedReleases(ctx)
	if err != nil {
		return nil, appPackageInventoryReadError(err)
	}
	projected := make([]*runtimev1.CommittedAppRelease, 0, len(releases))
	for _, release := range releases {
		value, projectErr := committedAppReleaseProjection(release)
		if projectErr != nil {
			return nil, appPackageInventoryReadError(projectErr)
		}
		registration, err := s.localAppKernel.Registrations().GetByHandle(ctx, release.RegistrationHandle)
		if errors.Is(err, localappkernel.ErrRegistrationUnavailable) {
			// Durable releases survive a root copy or another installation. A
			// launch selector is projected only through this host's exact binding;
			// reading the inventory must neither reopen nor remove foreign records.
			continue
		}
		if err != nil {
			return nil, appPackageInventoryReadError(err)
		}
		value.ProgramFilesMissing, err = nimiappinstall.ProgramFilesMissing(registration)
		if err != nil {
			return nil, appPackageInventoryReadError(err)
		}
		if release.SourceClass == localappkernel.SourceClassVerified {
			if s.appInstallCoordinator != nil {
				var blocked *publicappregistry.PolicyBlockedError
				denial := s.appInstallCoordinator.InstalledDenial(ctx, release)
				switch {
				case errors.As(denial, &blocked):
					value.PolicyDenial = &runtimev1.InstalledAppPolicyDenial{ReasonCode: runtimev1.ReasonCode_APP_PACKAGE_POLICY_BLOCKED, Reason: blocked.Reason, Revision: blocked.Revision}
				case errors.Is(denial, publicappregistry.ErrCatalogAppNotFound):
					value.PolicyDenial = &runtimev1.InstalledAppPolicyDenial{ReasonCode: runtimev1.ReasonCode_APP_CATALOG_ROW_ABSENT}
				case denial != nil:
					return nil, appPackageInventoryReadError(denial)
				}
			}
			config, e := store.ReadLaunchConfig(ctx, release.RegistrationHandle, release.ReleaseRef)
			if e != nil {
				return nil, appPackageInventoryReadError(e)
			}
			origin, upstream, tier, e := nimiappinstall.InstalledAttribution(config)
			if e != nil {
				return nil, appPackageInventoryReadError(e)
			}
			value.ProductOrigin = origin
			value.ProductUpstream = appProductUpstreamProjection(upstream)
			value.AdmissionTrustTier = tier
		}
		value.DisplayName = registration.DisplayName
		value.AppAccess = append([]string(nil), registration.RawDeclaration...)
		projected = append(projected, value)
	}
	return &runtimev1.ListCommittedAppReleasesResponse{
		Releases:   projected,
		ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED,
	}, nil
}

func appPackageInventoryReadError(err error) error {
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return appPackageLifecycleError("read installed App inventory", err)
	}
	return grpcerr.WrapWithReasonCode(codes.Unavailable, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE, err,
		grpcerr.ReasonOptions{Message: "installed App inventory is unavailable"})
}

func (s *Service) ListAppPackageJobs(
	ctx context.Context,
	req *runtimev1.ListAppPackageJobsRequest,
) (*runtimev1.ListAppPackageJobsResponse, error) {
	if req == nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	store, err := s.packageLifecycleStore()
	if err != nil {
		return nil, err
	}
	var jobs []localappkernel.PackageJob
	if s.appInstallCoordinator != nil {
		jobs, err = s.appInstallCoordinator.ListJobs(ctx)
	} else {
		jobs, err = store.ListJobs(ctx)
	}
	if err != nil {
		return nil, appPackageLifecycleError("list App package jobs", err)
	}
	projected := make([]*runtimev1.AppPackageJob, 0, len(jobs))
	for _, job := range jobs {
		value, projectErr := appPackageJobProjection(job)
		if projectErr != nil {
			return nil, projectErr
		}
		projected = append(projected, value)
	}
	return &runtimev1.ListAppPackageJobsResponse{
		Jobs:       projected,
		ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED,
	}, nil
}

func (s *Service) GetAppPackageJob(
	ctx context.Context,
	req *runtimev1.GetAppPackageJobRequest,
) (*runtimev1.GetAppPackageJobResponse, error) {
	if req == nil || len(req.GetJobId()) == 0 {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	store, err := s.packageLifecycleStore()
	if err != nil {
		return nil, err
	}
	var job localappkernel.PackageJob
	if s.appInstallCoordinator != nil {
		job, err = s.appInstallCoordinator.GetJob(ctx, string(req.GetJobId()))
	} else {
		job, err = store.GetJob(ctx, string(req.GetJobId()))
	}
	if err != nil {
		return nil, appPackageLifecycleError("get App package job", err)
	}
	projected, err := appPackageJobProjection(job)
	if err != nil {
		return nil, err
	}
	return &runtimev1.GetAppPackageJobResponse{
		Job:        projected,
		ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED,
	}, nil
}

// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-014a
// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-040a
func (s *Service) StartAppPackageInstall(
	ctx context.Context,
	req *runtimev1.StartAppPackageInstallRequest,
) (*runtimev1.StartAppPackageInstallResponse, error) {
	if req == nil || len(req.GetApprovedTargetSelector()) == 0 {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	selector, err := publicappregistry.ParseApprovedTargetSelector(string(req.GetApprovedTargetSelector()))
	if err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_APP_PACKAGE_SELECTION_INVALID, err, grpcerr.ReasonOptions{})
	}
	if s == nil || s.appInstallCoordinator == nil {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_APP_PACKAGE_INSTALL_UNAVAILABLE)
	}
	job, err := s.appInstallCoordinator.StartInstall(ctx, selector)
	if err != nil {
		return nil, appPackageInstallStartError(err)
	}
	projected, err := appPackageJobProjection(job)
	if err != nil {
		return nil, err
	}
	return &runtimev1.StartAppPackageInstallResponse{
		Job: projected, ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED,
	}, nil
}

func (s *Service) CancelAppPackageJob(
	ctx context.Context,
	req *runtimev1.CancelAppPackageJobRequest,
) (*runtimev1.CancelAppPackageJobResponse, error) {
	if req == nil || len(req.GetJobId()) == 0 || strings.TrimSpace(req.GetReasonCode()) == "" || strings.TrimSpace(req.GetReasonCode()) != req.GetReasonCode() {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	expected, ok := packageJobPhaseFromProto(req.GetExpectedPhase())
	if !ok {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	store, err := s.packageLifecycleStore()
	if err != nil {
		return nil, err
	}
	job, err := store.GetJob(ctx, string(req.GetJobId()))
	if err != nil {
		return nil, appPackageLifecycleError("cancel App package job", err)
	}
	coordinatorOwned := (job.SourceClass == localappkernel.SourceClassVerified || job.SourceClass == localappkernel.SourceClassUserImported) &&
		(job.Kind == localappkernel.PackageJobInstall || job.Kind == localappkernel.PackageJobUpdate || (job.Kind == localappkernel.PackageJobRepair && job.PreviousRelease != nil) || job.Kind == localappkernel.PackageJobUninstall)
	if coordinatorOwned && s.appInstallCoordinator == nil {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_APP_PACKAGE_INSTALL_UNAVAILABLE)
	}
	if !coordinatorOwned {
		job, err = store.Cancel(ctx, job.JobID, expected, req.GetReasonCode())
	} else if job.Kind == localappkernel.PackageJobUninstall {
		job, err = s.appInstallCoordinator.CancelUninstall(ctx, job.JobID, expected, req.GetReasonCode())
		if err == nil {
			if owner, ok := protectedlocal.DesktopConnectionFromContext(ctx); ok {
				owner.UnbindRevocationHook(uninstallJobHook(job.JobID))
			}
		}
	} else {
		job, err = s.appInstallCoordinator.CancelInstall(ctx, job.JobID, expected, req.GetReasonCode())
	}
	if err != nil {
		return nil, appPackageLifecycleError("cancel App package job", err)
	}
	projected, err := appPackageJobProjection(job)
	if err != nil {
		return nil, err
	}
	return &runtimev1.CancelAppPackageJobResponse{
		Job:        projected,
		ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED,
	}, nil
}

func appPackageInstallStartError(err error) error {
	var blocked *publicappregistry.PolicyBlockedError
	switch {
	case errors.Is(err, context.Canceled):
		return status.Error(codes.Canceled, "public App install start canceled")
	case errors.Is(err, context.DeadlineExceeded):
		return status.Error(codes.DeadlineExceeded, "public App install start deadline exceeded")
	case errors.Is(err, publicappregistry.ErrCatalogAppNotFound):
		return approvedAppCatalogError(err)
	case errors.Is(err, publicappregistry.ErrInvalidSelector), errors.Is(err, nimiappinstall.ErrInstallTarget):
		return grpcerr.WrapWithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_APP_PACKAGE_SELECTION_INVALID, err, grpcerr.ReasonOptions{})
	case errors.Is(err, publicappregistry.ErrStaleSelection):
		return grpcerr.WrapWithReasonCode(codes.Aborted, runtimev1.ReasonCode_APP_PACKAGE_SELECTION_STALE, err, grpcerr.ReasonOptions{})
	case errors.As(err, &blocked):
		return grpcerr.WrapWithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_APP_PACKAGE_POLICY_BLOCKED, err, grpcerr.ReasonOptions{Metadata: map[string]string{
			"policy_reason": blocked.Reason, "policy_revision": strconv.FormatUint(blocked.Revision, 10),
		}})
	case errors.Is(err, nimiappinstall.ErrAppAlreadyInstalled):
		return grpcerr.WrapWithReasonCode(codes.AlreadyExists, runtimev1.ReasonCode_APP_PACKAGE_ALREADY_INSTALLED, err, grpcerr.ReasonOptions{})
	case errors.Is(err, localappkernel.ErrPackageJobActive):
		return grpcerr.WrapWithReasonCode(codes.Aborted, runtimev1.ReasonCode_APP_PACKAGE_JOB_ACTIVE, err, grpcerr.ReasonOptions{})
	case errors.Is(err, nimiappinstall.ErrInvalidCoordinator), errors.Is(err, nimiappinstall.ErrUnsupportedInstallPlatform), errors.Is(err, nimiappinstall.ErrInstallQuiescing):
		return grpcerr.WrapWithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_APP_PACKAGE_INSTALL_UNAVAILABLE, err, grpcerr.ReasonOptions{})
	case errors.Is(err, publicappregistry.ErrRegistryUnavailable), errors.Is(err, publicappregistry.ErrInvalidRegistrySnapshot),
		errors.Is(err, nimiappinstall.ErrInstallPersistenceUnavailable):
		return grpcerr.WrapWithReasonCode(codes.Unavailable, runtimev1.ReasonCode_APP_PACKAGE_INSTALL_UNAVAILABLE, err, grpcerr.ReasonOptions{})
	default:
		return fmt.Errorf("start public App package install: %w", err)
	}
}

func approvedAppCatalogError(err error) error {
	switch {
	case errors.Is(err, context.Canceled):
		return status.Error(codes.Canceled, "public App Catalog read canceled")
	case errors.Is(err, context.DeadlineExceeded):
		return status.Error(codes.DeadlineExceeded, "public App Catalog read deadline exceeded")
	case errors.Is(err, publicappregistry.ErrCatalogAppNotFound):
		// The Registry was read and confirms no row: not a read failure and not a retirement state.
		return grpcerr.WrapWithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_APP_CATALOG_ROW_ABSENT, err, grpcerr.ReasonOptions{})
	case errors.Is(err, publicappregistry.ErrCatalogTargetNotFound):
		return grpcerr.WrapWithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_APP_CATALOG_UNAVAILABLE, err, grpcerr.ReasonOptions{})
	case errors.Is(err, publicappregistry.ErrRegistryUnavailable), errors.Is(err, publicappregistry.ErrInvalidRegistrySnapshot):
		return grpcerr.WrapWithReasonCode(codes.Unavailable, runtimev1.ReasonCode_APP_CATALOG_UNAVAILABLE, err, grpcerr.ReasonOptions{})
	default:
		return fmt.Errorf("list approved public App Catalog targets: %w", err)
	}
}

func (s *Service) packageLifecycleStore() (*localappkernel.PackageLifecycleStore, error) {
	if s == nil || s.localAppKernel == nil || s.localAppKernel.PackageLifecycle() == nil {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
	}
	return s.localAppKernel.PackageLifecycle(), nil
}

func appPackageLifecycleError(operation string, err error) error {
	switch {
	case errors.Is(err, context.Canceled):
		return status.Error(codes.Canceled, operation+" canceled")
	case errors.Is(err, context.DeadlineExceeded):
		return status.Error(codes.DeadlineExceeded, operation+" deadline exceeded")
	case errors.Is(err, nimiappinstall.ErrInvalidCoordinator), errors.Is(err, nimiappinstall.ErrInstallQuiescing):
		return grpcerr.WrapWithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_APP_PACKAGE_INSTALL_UNAVAILABLE, err, grpcerr.ReasonOptions{})
	case errors.Is(err, nimiappinstall.ErrUpdateUnavailable):
		return grpcerr.WrapWithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_APP_PACKAGE_UPDATE_UNAVAILABLE, err, grpcerr.ReasonOptions{})
	case errors.Is(err, nimiappinstall.ErrUpdateHostRunning):
		return grpcerr.WrapWithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_APP_PACKAGE_HOST_RUNNING, err, grpcerr.ReasonOptions{})
	case errors.Is(err, publicappregistry.ErrCatalogAppNotFound), errors.Is(err, publicappregistry.ErrStaleSelection), errors.Is(err, publicappregistry.ErrPolicyBlocked),
		errors.Is(err, publicappregistry.ErrInvalidSelector), errors.Is(err, nimiappinstall.ErrInstallTarget),
		errors.Is(err, publicappregistry.ErrRegistryUnavailable), errors.Is(err, publicappregistry.ErrInvalidRegistrySnapshot),
		errors.Is(err, nimiappinstall.ErrInstallPersistenceUnavailable):
		return appPackageInstallStartError(err)
	case errors.Is(err, localappkernel.ErrInvalidArgument):
		return grpcerr.WrapWithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID, err, grpcerr.ReasonOptions{})
	case errors.Is(err, localappkernel.ErrPackageJobNotFound):
		return grpcerr.WrapWithReasonCode(codes.NotFound, runtimev1.ReasonCode_APP_PACKAGE_JOB_NOT_FOUND, err, grpcerr.ReasonOptions{})
	case errors.Is(err, localappkernel.ErrPackageJobPhase):
		return grpcerr.WrapWithReasonCode(codes.Aborted, runtimev1.ReasonCode_APP_PACKAGE_JOB_PHASE_CONFLICT, err, grpcerr.ReasonOptions{})
	case errors.Is(err, localappkernel.ErrPackageJobNotCancelable), errors.Is(err, localappkernel.ErrPackageJobTerminal):
		return grpcerr.WrapWithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_APP_PACKAGE_JOB_NOT_CANCELABLE, err, grpcerr.ReasonOptions{})
	default:
		return fmt.Errorf("%s: %w", operation, err)
	}
}

func committedAppReleaseProjection(release localappkernel.CommittedRelease) (*runtimev1.CommittedAppRelease, error) {
	sourceClass, ok := packageSourceClassToProto(release.SourceClass)
	if !ok {
		return nil, fmt.Errorf("project committed App release: unsupported source class %q", release.SourceClass)
	}
	return &runtimev1.CommittedAppRelease{
		AppId:          release.AppID,
		SourceClass:    sourceClass,
		Version:        release.Version,
		ReleaseRef:     release.ReleaseRef,
		LaunchSelector: []byte(release.RegistrationHandle),
		CommittedAt:    timestamppb.New(release.CommittedAt),
	}, nil
}

func approvedAppCatalogTargetProjection(target publicappregistry.ResolvedApprovedTarget) (*runtimev1.ApprovedAppCatalogTarget, error) {
	selector, err := target.Selector.Encode()
	if err != nil || target.DescriptorID != target.Selector.DescriptorID() ||
		target.Target.TargetID != target.Selector.TargetID() ||
		target.RegistryRevision != target.Selector.ObservedRegistryCommit() {
		return nil, fmt.Errorf("project approved App Catalog target: inconsistent selector: %w", publicappregistry.ErrInvalidRegistrySnapshot)
	}
	storage := make([]*runtimev1.ApprovedAppCatalogStorageDisclosure, 0, len(target.StoragePolicy.OSStorageDisclosure))
	for _, disclosure := range target.StoragePolicy.OSStorageDisclosure {
		storage = append(storage, &runtimev1.ApprovedAppCatalogStorageDisclosure{
			PathPattern:      disclosure.PathPattern,
			Purpose:          disclosure.Purpose,
			ExpectedSizeBand: disclosure.ExpectedSizeBand,
		})
	}
	return &runtimev1.ApprovedAppCatalogTarget{
		ApprovedTargetSelector:      []byte(selector),
		ObservedRegistryRevision:    target.RegistryRevision,
		DescriptorId:                target.DescriptorID,
		AppId:                       target.AppID,
		DisplayName:                 target.DisplayName,
		Version:                     target.Version,
		PublisherGithubNamespace:    target.Publisher.GitHubNamespace,
		SourceRepository:            target.Source.Repository,
		SourceLicenseSpdxExpression: target.Source.License.SPDXExpression,
		AppAccess:                   append([]string(nil), target.AppAccess...),
		CapabilityContractRefs:      append([]string(nil), target.CapabilityContractRefs...),
		StoragePolicyKind:           target.StoragePolicy.Kind,
		OsStorageDisclosures:        storage,
		TargetId:                    target.Target.TargetID,
		Os:                          target.Target.OS,
		Arch:                        target.Target.Arch,
		AssetName:                   target.Target.AssetName,
		AssetSize:                   target.Target.Size,
		ExecutionProfileRef:         target.Target.ExecutionProfileRef,
		WindowsCodeSigning:          target.Target.NativeTrust.WindowsCodeSigning,
		ObservedSigningSubject:      cloneStringPointer(target.Target.NativeTrust.ObservedSubject),
		MacosNotarization:           target.Target.NativeTrust.MacOSNotarization,
		MacosDeveloperIdSubject:     cloneStringPointer(target.Target.NativeTrust.MacOSDeveloperIDSubject),
		PolicyBlocked:               target.KillSwitch.Active,
		PolicyReason:                cloneStringPointer(target.KillSwitch.Reason),
		PolicyRevision:              target.KillSwitch.Revision,
		SafetyDeclaration:           appSafetyDeclarationProjection(target.SafetyProfile),
		ProductOrigin:               target.Origin,
		ProductUpstream:             appProductUpstreamProjection(target.Upstream),
		AdmissionTrustTier:          target.Admission.TrustTier,
	}, nil
}

func appProductUpstreamProjection(upstream *publicappregistry.ProductUpstream) *runtimev1.AppProductUpstream {
	if upstream == nil {
		return nil
	}
	return &runtimev1.AppProductUpstream{
		Name: upstream.Name,
		Url:  upstream.URL,
	}
}

// approvedAppCatalogBrowseTargetProjection converts a persisted display-only
// browse entry to wire format with an explicitly empty approved_target_selector
// so stale display records never grant install, update, or launch authority.
func approvedAppCatalogBrowseTargetProjection(target publicappregistry.BrowseTarget) *runtimev1.ApprovedAppCatalogTarget {
	return &runtimev1.ApprovedAppCatalogTarget{
		ObservedRegistryRevision: target.ObservedRegistryRevision, DescriptorId: target.DescriptorID,
		AppId: target.AppID, Version: target.Version, TargetId: target.TargetID, Os: target.OS, Arch: target.Arch,
		PolicyBlocked: target.KillSwitch.Active, PolicyReason: cloneStringPointer(target.KillSwitch.Reason), PolicyRevision: target.KillSwitch.Revision,
		ProductOrigin: target.Origin, ProductUpstream: appProductUpstreamProjection(target.Upstream),
	}
}

// Projects the declaration as declared; nil stays nil (undeclared), never an
// empty declaration.
// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-043c
func appSafetyDeclarationProjection(profile *appsafety.Profile) *runtimev1.AppSafetyDeclaration {
	if profile == nil {
		return nil
	}
	outputs := make([]*runtimev1.AppSafetyOutputDeclaration, 0, len(profile.AI.Outputs))
	for _, output := range profile.AI.Outputs {
		outputs = append(outputs, &runtimev1.AppSafetyOutputDeclaration{
			Modality: output.Modality, Exposure: output.Exposure, PublicationControl: output.PublicationControl,
			InProductNotice: output.InProductNotice, ExportVisibleMarking: output.ExportVisibleMarking, MachineReadableMarking: output.MachineReadableMarking,
		})
	}
	return &runtimev1.AppSafetyDeclaration{
		IntendedAudience:               profile.IntendedAudience,
		ContentDescriptors:             append([]string{}, profile.ContentDescriptors...),
		AiDirectInteraction:            profile.AI.DirectInteraction != nil && *profile.AI.DirectInteraction,
		AiInteractionNotice:            profile.AI.InteractionNotice,
		AiRiskFeatures:                 append([]string{}, profile.AI.RiskFeatures...),
		AiSubjectNotice:                profile.AI.SubjectNotice,
		AiOutputs:                      outputs,
		PublisherDirectExternalNetwork: profile.DataPractices.PublisherDirectExternalNetwork != nil && *profile.DataPractices.PublisherDirectExternalNetwork,
		Telemetry:                      append([]string{}, profile.DataPractices.Telemetry...),
		ThirdPartyAccount:              profile.DataPractices.ThirdPartyAccount,
		UserContentSharing:             profile.DataPractices.UserContentSharing,
		CommercialFeatures:             append([]string{}, profile.DataPractices.CommercialFeatures...),
		SensitiveDataCategories:        append([]string{}, profile.DataPractices.SensitiveDataCategories...),
		HighImpactDecisionUses:         append([]string{}, profile.HighImpactDecisionUses...),
	}
}

func cloneStringPointer(value *string) *string {
	if value == nil {
		return nil
	}
	cloned := *value
	return &cloned
}

func appPackageJobProjection(job localappkernel.PackageJob) (*runtimev1.AppPackageJob, error) {
	sourceClass, sourceOK := packageSourceClassToProto(job.SourceClass)
	kind, kindOK := packageJobKindToProto(job.Kind)
	phase, phaseOK := packageJobPhaseToProto(job.Phase)
	basis, basisOK := packageProgressBasisToProto(job.ProgressBasis)
	terminal, terminalOK := packageTerminalResultToProto(job.TerminalResult)
	if !sourceOK || !kindOK || !phaseOK || !basisOK || !terminalOK {
		return nil, fmt.Errorf("project App package job: unsupported stored enum")
	}
	projection := &runtimev1.AppPackageJob{
		JobId:            []byte(job.JobID),
		AppId:            job.AppID,
		SourceClass:      sourceClass,
		Kind:             kind,
		TargetRef:        job.TargetRef,
		Phase:            phase,
		ProgressBasis:    basis,
		BytesCompleted:   job.BytesCompleted,
		BytesTotal:       cloneUint64(job.BytesTotal),
		StepsCompleted:   job.StepsCompleted,
		StepsTotal:       cloneUint64(job.StepsTotal),
		StartedAt:        timestamppb.New(job.StartedAt),
		TerminalResult:   terminal,
		ReasonCode:       job.ReasonCode,
		Cancelable:       job.Cancelable,
		QueuePosition:    job.QueuePosition,
		SpeedBytesPerSec: job.SpeedBytesPerSec,
		EtaSeconds:       job.EtaSeconds,
		UpdatedAt:        timestamppb.New(job.UpdatedAt),
		DisplayName:      job.DisplayName,
		TargetVersion:    job.TargetVersion,
		PreviousVersion:  job.PreviousVersion,
		TargetOs:         job.TargetOS,
		TargetArch:       job.TargetArch,
	}
	if job.ProgressObservedAt != nil {
		projection.ProgressObservedAt = timestamppb.New(*job.ProgressObservedAt)
	}
	if job.CompletedAt != nil {
		projection.CompletedAt = timestamppb.New(*job.CompletedAt)
	}
	return projection, nil
}

func packageSourceClassToProto(value localappkernel.SourceClass) (runtimev1.AppPackageSourceClass, bool) {
	switch value {
	case localappkernel.SourceClassVerified:
		return runtimev1.AppPackageSourceClass_APP_PACKAGE_SOURCE_CLASS_VERIFIED, true
	case localappkernel.SourceClassUserImported:
		return runtimev1.AppPackageSourceClass_APP_PACKAGE_SOURCE_CLASS_USER_IMPORTED, true
	default:
		return runtimev1.AppPackageSourceClass_APP_PACKAGE_SOURCE_CLASS_UNSPECIFIED, false
	}
}

func packageJobKindToProto(value localappkernel.PackageJobKind) (runtimev1.AppPackageJobKind, bool) {
	switch value {
	case localappkernel.PackageJobInstall:
		return runtimev1.AppPackageJobKind_APP_PACKAGE_JOB_KIND_INSTALL, true
	case localappkernel.PackageJobUpdate:
		return runtimev1.AppPackageJobKind_APP_PACKAGE_JOB_KIND_UPDATE, true
	case localappkernel.PackageJobRepair:
		return runtimev1.AppPackageJobKind_APP_PACKAGE_JOB_KIND_REPAIR, true
	case localappkernel.PackageJobUninstall:
		return runtimev1.AppPackageJobKind_APP_PACKAGE_JOB_KIND_UNINSTALL, true
	default:
		return runtimev1.AppPackageJobKind_APP_PACKAGE_JOB_KIND_UNSPECIFIED, false
	}
}

func packageJobPhaseToProto(value localappkernel.PackageJobPhase) (runtimev1.AppPackageJobPhase, bool) {
	values := map[localappkernel.PackageJobPhase]runtimev1.AppPackageJobPhase{
		localappkernel.PackageJobQueued:             runtimev1.AppPackageJobPhase_APP_PACKAGE_JOB_PHASE_QUEUED,
		localappkernel.PackageJobDownloading:        runtimev1.AppPackageJobPhase_APP_PACKAGE_JOB_PHASE_DOWNLOADING,
		localappkernel.PackageJobPaused:             runtimev1.AppPackageJobPhase_APP_PACKAGE_JOB_PHASE_PAUSED,
		localappkernel.PackageJobReadingLocal:       runtimev1.AppPackageJobPhase_APP_PACKAGE_JOB_PHASE_READING_LOCAL,
		localappkernel.PackageJobVerifying:          runtimev1.AppPackageJobPhase_APP_PACKAGE_JOB_PHASE_VERIFYING,
		localappkernel.PackageJobVerifyingInstalled: runtimev1.AppPackageJobPhase_APP_PACKAGE_JOB_PHASE_VERIFYING_INSTALLED,
		localappkernel.PackageJobAcquiringMissing:   runtimev1.AppPackageJobPhase_APP_PACKAGE_JOB_PHASE_ACQUIRING_MISSING,
		localappkernel.PackageJobStaging:            runtimev1.AppPackageJobPhase_APP_PACKAGE_JOB_PHASE_STAGING,
		localappkernel.PackageJobCommitting:         runtimev1.AppPackageJobPhase_APP_PACKAGE_JOB_PHASE_COMMITTING,
		localappkernel.PackageJobRemovingPackage:    runtimev1.AppPackageJobPhase_APP_PACKAGE_JOB_PHASE_REMOVING_PACKAGE,
		localappkernel.PackageJobUnregistering:      runtimev1.AppPackageJobPhase_APP_PACKAGE_JOB_PHASE_UNREGISTERING,
		localappkernel.PackageJobCompleted:          runtimev1.AppPackageJobPhase_APP_PACKAGE_JOB_PHASE_COMPLETED,
		localappkernel.PackageJobFailed:             runtimev1.AppPackageJobPhase_APP_PACKAGE_JOB_PHASE_FAILED,
		localappkernel.PackageJobCanceled:           runtimev1.AppPackageJobPhase_APP_PACKAGE_JOB_PHASE_CANCELED,
	}
	result, ok := values[value]
	return result, ok
}

func packageJobPhaseFromProto(value runtimev1.AppPackageJobPhase) (localappkernel.PackageJobPhase, bool) {
	values := map[runtimev1.AppPackageJobPhase]localappkernel.PackageJobPhase{
		runtimev1.AppPackageJobPhase_APP_PACKAGE_JOB_PHASE_QUEUED:              localappkernel.PackageJobQueued,
		runtimev1.AppPackageJobPhase_APP_PACKAGE_JOB_PHASE_DOWNLOADING:         localappkernel.PackageJobDownloading,
		runtimev1.AppPackageJobPhase_APP_PACKAGE_JOB_PHASE_PAUSED:              localappkernel.PackageJobPaused,
		runtimev1.AppPackageJobPhase_APP_PACKAGE_JOB_PHASE_READING_LOCAL:       localappkernel.PackageJobReadingLocal,
		runtimev1.AppPackageJobPhase_APP_PACKAGE_JOB_PHASE_VERIFYING:           localappkernel.PackageJobVerifying,
		runtimev1.AppPackageJobPhase_APP_PACKAGE_JOB_PHASE_VERIFYING_INSTALLED: localappkernel.PackageJobVerifyingInstalled,
		runtimev1.AppPackageJobPhase_APP_PACKAGE_JOB_PHASE_ACQUIRING_MISSING:   localappkernel.PackageJobAcquiringMissing,
		runtimev1.AppPackageJobPhase_APP_PACKAGE_JOB_PHASE_STAGING:             localappkernel.PackageJobStaging,
		runtimev1.AppPackageJobPhase_APP_PACKAGE_JOB_PHASE_COMMITTING:          localappkernel.PackageJobCommitting,
		runtimev1.AppPackageJobPhase_APP_PACKAGE_JOB_PHASE_REMOVING_PACKAGE:    localappkernel.PackageJobRemovingPackage,
		runtimev1.AppPackageJobPhase_APP_PACKAGE_JOB_PHASE_UNREGISTERING:       localappkernel.PackageJobUnregistering,
	}
	result, ok := values[value]
	return result, ok
}

func packageProgressBasisToProto(value localappkernel.PackageProgressBasis) (runtimev1.AppPackageProgressBasis, bool) {
	switch value {
	case localappkernel.PackageProgressBytes:
		return runtimev1.AppPackageProgressBasis_APP_PACKAGE_PROGRESS_BASIS_BYTES, true
	case localappkernel.PackageProgressSteps:
		return runtimev1.AppPackageProgressBasis_APP_PACKAGE_PROGRESS_BASIS_STEPS, true
	case localappkernel.PackageProgressIndeterminate:
		return runtimev1.AppPackageProgressBasis_APP_PACKAGE_PROGRESS_BASIS_INDETERMINATE, true
	default:
		return runtimev1.AppPackageProgressBasis_APP_PACKAGE_PROGRESS_BASIS_UNSPECIFIED, false
	}
}

func packageTerminalResultToProto(value string) (runtimev1.AppPackageTerminalResult, bool) {
	switch value {
	case "":
		return runtimev1.AppPackageTerminalResult_APP_PACKAGE_TERMINAL_RESULT_UNSPECIFIED, true
	case "completed":
		return runtimev1.AppPackageTerminalResult_APP_PACKAGE_TERMINAL_RESULT_COMPLETED, true
	case "failed":
		return runtimev1.AppPackageTerminalResult_APP_PACKAGE_TERMINAL_RESULT_FAILED, true
	case "canceled":
		return runtimev1.AppPackageTerminalResult_APP_PACKAGE_TERMINAL_RESULT_CANCELED, true
	default:
		return runtimev1.AppPackageTerminalResult_APP_PACKAGE_TERMINAL_RESULT_UNSPECIFIED, false
	}
}

func cloneUint64(value *uint64) *uint64 {
	if value == nil {
		return nil
	}
	cloned := *value
	return &cloned
}
