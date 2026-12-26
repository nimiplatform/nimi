package nimiappinstall

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/nimiplatform/nimi/runtime/internal/appsafety"
	"log/slog"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"time"

	"github.com/nimiplatform/nimi/runtime/internal/auditlog"
	"github.com/nimiplatform/nimi/runtime/internal/filedownload"
	"github.com/nimiplatform/nimi/runtime/internal/localappkernel"
	"github.com/nimiplatform/nimi/runtime/internal/nimiappnative"
	"github.com/nimiplatform/nimi/runtime/internal/nimiapppackage"
	"github.com/nimiplatform/nimi/runtime/internal/protectedlocal"
	"github.com/nimiplatform/nimi/runtime/internal/publicappregistry"
	"golang.org/x/mod/semver"
)

const (
	packageWorkDirectory     = "work"
	packageReleaseDirectory  = "releases"
	packageStagePrefix       = ".stage-"
	installRecoveryTimeout   = 5 * time.Second
	installCommitTimeout     = 15 * time.Second
	publicRegistrySourceBase = "public-registry-app:v1:"
)

var (
	ErrInvalidCoordinator            = errors.New("invalid public App install coordinator")
	ErrUnsupportedInstallPlatform    = errors.New("public App install is unsupported on this platform")
	ErrInstallTarget                 = errors.New("invalid approved public App install target")
	ErrAppAlreadyInstalled           = localappkernel.ErrAppAlreadyInstalled
	ErrUpdateUnavailable             = errors.New("public App update is unavailable")
	ErrUpdateHostRunning             = errors.New("stop the installed App before updating")
	ErrReleasePublication            = errors.New("public App release publication failed")
	ErrInstallStaging                = errors.New("public App install staging failed")
	ErrInstallRecoveryRequired       = errors.New("public App install requires restart recovery")
	ErrCommitOutcomeUnknown          = errors.New("public App install commit outcome is unknown")
	ErrInstallCommit                 = errors.New("public App install commit failed")
	ErrInstallPersistenceUnavailable = errors.New("public App install persistence is unavailable")
	ErrInstallPaused                 = errors.New("public App download is paused")
	ErrInstallQuiescing              = errors.New("public App package owner is quiescing")
)

// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-014a
// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-040b
// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-040c

type registryResolver interface {
	WithCurrentTarget(context.Context, publicappregistry.ResolvedApprovedTarget, bool, func() error) error
	CheckInstalled(context.Context, publicappregistry.ApprovedTargetSelector) (publicappregistry.KillSwitch, *publicappregistry.Snapshot, error)
	Revalidate(context.Context, publicappregistry.ApprovedTargetSelector) (publicappregistry.ResolvedApprovedTarget, error)
	RevalidateInstalled(context.Context, publicappregistry.ApprovedTargetSelector) (publicappregistry.ResolvedApprovedTarget, error)
}

type targetDownloader interface {
	Download(context.Context, publicappregistry.ResolvedApprovedTarget, *os.Root, DownloadHooks) (DownloadedPackage, error)
}

type Coordinator struct {
	reservedPrograms        map[string]string // guarded by sharedPackagesMu
	logger                  *slog.Logger
	audit                   *auditlog.Store
	operations              sync.RWMutex
	sharedPackagesMu        sync.Mutex
	launchMu                sync.Mutex
	uninstalls              map[string]uninstallReservation
	workersMu               sync.Mutex
	workers                 map[string]*installWorker
	localCandidates         map[string]*localPackageCandidate
	workersWG               sync.WaitGroup
	closing                 bool
	quiescing               bool
	quiesced                bool
	downloadJob             string
	registry                registryResolver
	downloader              targetDownloader
	carrierResolver         protectedlocal.ManagedWebCarrierResolver
	kernel                  *localappkernel.Kernel
	lifecycle               *localappkernel.PackageLifecycleStore
	packagesRoot            *os.Root
	programsRoot            *os.Root
	usageSlot               string
	packagesPath            string
	workRoot                *os.Root
	workPath                string
	clockMu                 sync.RWMutex
	clock                   func() time.Time
	policyPersistMu         sync.Mutex
	policyMu                sync.Mutex
	policyObservedSeq       uint64
	policyDenyBarriers      map[verifiedPolicyKey]verifiedPolicyDenyBarrier
	policyAllowedWatermarks map[verifiedPolicyKey]verifiedPolicyAllowedWatermark
	policyRefreshMu         sync.Mutex
	policyRefreshCtx        context.Context
	policyRefreshCancel     context.CancelFunc
	policyRefreshWG         sync.WaitGroup
	policyRefreshSeq        uint64
	policyRefreshInFlight   map[verifiedPolicyKey]uint64
	policyRefreshLastAt     map[verifiedPolicyKey]time.Time
	policyRefreshStopped    bool
}

func (coordinator *Coordinator) SetClock(now func() time.Time) {
	if coordinator == nil {
		return
	}
	coordinator.clockMu.Lock()
	coordinator.clock = now
	coordinator.clockMu.Unlock()
}

func (coordinator *Coordinator) now() time.Time {
	if coordinator != nil {
		coordinator.clockMu.RLock()
		clock := coordinator.clock
		coordinator.clockMu.RUnlock()
		if clock != nil {
			return clock().UTC()
		}
		if coordinator.kernel != nil {
			return coordinator.kernel.Now()
		}
	}
	return time.Now().UTC()
}

func (coordinator *Coordinator) SetManagedWebCarrierResolver(resolver protectedlocal.ManagedWebCarrierResolver) {
	if coordinator == nil {
		return
	}
	coordinator.launchMu.Lock()
	coordinator.carrierResolver = resolver
	coordinator.launchMu.Unlock()
}

func (coordinator *Coordinator) resolveManagedWebCarrier(ctx context.Context) (protectedlocal.ManagedWebCarrier, error) {
	if coordinator != nil {
		coordinator.launchMu.Lock()
		resolver := coordinator.carrierResolver
		coordinator.launchMu.Unlock()
		if resolver != nil {
			return resolver.ResolveManagedWebCarrier(ctx)
		}
	}
	return protectedlocal.ResolveManagedWebCarrier(ctx)
}

type InstallResult struct {
	Job          localappkernel.PackageJob
	Release      localappkernel.CommittedRelease
	Registration localappkernel.Registration
}

type installWorker struct {
	cancel context.CancelFunc
	done   chan struct{}
	mu     sync.Mutex
	reason string
	paused bool
}

func NewCoordinator(
	registryClient *publicappregistry.Client,
	kernel *localappkernel.Kernel,
	logger *slog.Logger,
	audit *auditlog.Store,
) (*Coordinator, error) {
	if registryClient == nil || logger == nil || audit == nil {
		return nil, ErrInvalidCoordinator
	}
	coordinator, err := newCoordinator(registryClient, NewCanonicalDownloader(), kernel)
	if err != nil {
		return nil, err
	}
	coordinator.logger = logger
	coordinator.audit = audit
	registryClient.BindLifecycle(coordinator.lifecycle, coordinator)
	return coordinator, nil
}

func newCoordinator(
	registryClient registryResolver,
	downloader targetDownloader,
	kernel *localappkernel.Kernel,
) (*Coordinator, error) {
	if registryClient == nil || downloader == nil {
		return nil, ErrInvalidCoordinator
	}
	coordinator, err := openPackageOwner(kernel)
	if err != nil {
		return nil, err
	}
	coordinator.registry = registryClient
	coordinator.downloader = downloader
	return coordinator, nil
}

func openPackageOwner(kernel *localappkernel.Kernel) (*Coordinator, error) {
	if kernel == nil {
		return nil, ErrInvalidCoordinator
	}
	root := filepath.Clean(strings.TrimSpace(kernel.DataRoot()))
	if kernel.PackageLifecycle() == nil ||
		kernel.Registrations() == nil || root == "." || !filepath.IsAbs(root) || root == filepath.VolumeName(root)+string(filepath.Separator) {
		return nil, ErrInvalidCoordinator
	}
	packagesPath := kernel.PackageRoot()
	workPath := kernel.PackageWorkRoot()
	if err := os.MkdirAll(filepath.Join(workPath, packageWorkDirectory), 0o700); err != nil {
		return nil, fmt.Errorf("create public App package work root: %w", err)
	}
	if err := os.MkdirAll(filepath.Join(packagesPath, packageReleaseDirectory), 0o700); err != nil {
		return nil, fmt.Errorf("create public App package release root: %w", err)
	}
	relative, err := filepath.Rel(root, filepath.Dir(workPath))
	if err != nil {
		return nil, err
	}
	slot := strings.ReplaceAll(filepath.ToSlash(relative), "/", "-")
	switch slot {
	case "core", "dev-local", "dev-official":
	default:
		return nil, ErrInvalidCoordinator
	}
	if err := os.MkdirAll(filepath.Join(packagesPath, "leases"), 0755); err != nil {
		return nil, err
	}
	if err := preparePackageDirectories(packagesPath); err != nil {
		return nil, err
	}
	packagesRoot, err := os.OpenRoot(packagesPath)
	if err != nil {
		return nil, fmt.Errorf("open public App package owner root: %w", err)
	}
	workRoot, err := os.OpenRoot(workPath)
	if err != nil {
		_ = packagesRoot.Close()
		return nil, fmt.Errorf("open private App package work root: %w", err)
	}
	programsRoot, err := packagesRoot.OpenRoot(packageReleaseDirectory)
	if err != nil {
		return nil, errors.Join(err, workRoot.Close(), packagesRoot.Close())
	}
	policyRefreshCtx, policyRefreshCancel := context.WithCancel(context.Background())
	return &Coordinator{
		kernel: kernel, lifecycle: kernel.PackageLifecycle(),
		workRoot: workRoot, workPath: workPath,
		reservedPrograms: make(map[string]string), programsRoot: programsRoot, usageSlot: slot, packagesRoot: packagesRoot, packagesPath: packagesPath, workers: make(map[string]*installWorker), localCandidates: make(map[string]*localPackageCandidate), uninstalls: make(map[string]uninstallReservation),
		policyDenyBarriers: make(map[verifiedPolicyKey]verifiedPolicyDenyBarrier), policyAllowedWatermarks: make(map[verifiedPolicyKey]verifiedPolicyAllowedWatermark),
		policyRefreshCtx: policyRefreshCtx, policyRefreshCancel: policyRefreshCancel,
		policyRefreshInFlight: make(map[verifiedPolicyKey]uint64), policyRefreshLastAt: make(map[verifiedPolicyKey]time.Time),
	}, nil
}

func (coordinator *Coordinator) Close() error {
	if coordinator == nil {
		return nil
	}
	coordinator.workersMu.Lock()
	alreadyQuiesced := coordinator.quiesced
	coordinator.closing = true
	cancelRefresh := coordinator.stopBackgroundPolicyRefreshesLocked()
	coordinator.workersMu.Unlock()
	if cancelRefresh != nil {
		cancelRefresh()
	}
	var stopErr error
	if !alreadyQuiesced {
		stopErr = coordinator.quiesce(context.Background())
	} else {
		coordinator.policyRefreshWG.Wait()
	}
	coordinator.operations.Lock()
	defer coordinator.operations.Unlock()
	if coordinator.packagesRoot == nil {
		return stopErr
	}
	coordinator.RetryPendingDenials(context.Background())
	err := errors.Join(coordinator.packagesRoot.Close(), coordinator.workRoot.Close(), coordinator.programsRoot.Close())
	coordinator.packagesRoot = nil
	return errors.Join(stopErr, err)
}

// Install performs one internal synchronous verified-only installation. It is
// intentionally not wired to RPC, SDK, Desktop, or any product profile.
func (coordinator *Coordinator) Install(ctx context.Context, selector publicappregistry.ApprovedTargetSelector) (InstallResult, error) {
	job, err := coordinator.StartInstall(ctx, selector)
	if err != nil {
		return InstallResult{}, err
	}
	ticker := time.NewTicker(10 * time.Millisecond)
	defer ticker.Stop()
	for {
		job, err = coordinator.GetJob(ctx, job.JobID)
		if err != nil {
			return InstallResult{}, err
		}
		switch job.Phase {
		case localappkernel.PackageJobCompleted:
			// Publication precedes cleanup in the asynchronous product path.
			// The internal synchronous helper waits for that worker to finish.
			coordinator.workersMu.Lock()
			worker := coordinator.workers[job.JobID]
			coordinator.workersMu.Unlock()
			if worker != nil {
				select {
				case <-worker.done:
				case <-ctx.Done():
					return InstallResult{}, ctx.Err()
				}
			}
			coordinator.operations.RLock()
			if coordinator.isClosing() {
				coordinator.operations.RUnlock()
				return InstallResult{}, ErrInstallQuiescing
			}
			release, err := coordinator.lifecycle.GetCommittedRelease(ctx, job.AppID, job.SourceClass)
			if err != nil {
				coordinator.operations.RUnlock()
				return InstallResult{}, err
			}
			if release.ReleaseRef != job.TargetRef {
				coordinator.operations.RUnlock()
				return InstallResult{}, ErrCommitOutcomeUnknown
			}
			registration, err := coordinator.kernel.Registrations().GetByHandle(ctx, release.RegistrationHandle)
			coordinator.operations.RUnlock()
			return InstallResult{Job: job, Release: release, Registration: registration}, err
		case localappkernel.PackageJobPaused:
			return InstallResult{}, ErrInstallPaused
		case localappkernel.PackageJobCanceled:
			return InstallResult{}, context.Canceled
		case localappkernel.PackageJobFailed:
			return InstallResult{}, failureForReason(job.ReasonCode)
		}
		select {
		case <-ctx.Done():
			return InstallResult{}, ctx.Err()
		case <-ticker.C:
		}
	}
}

// StartInstall persists the exact approved job before returning and schedules
// it under Coordinator supervision. Startup injects this owner only after
// recovery, and the protected Desktop product profile owns its RPC entry.
func (coordinator *Coordinator) StartInstall(
	ctx context.Context,
	selector publicappregistry.ApprovedTargetSelector,
) (localappkernel.PackageJob, error) {
	return coordinator.startInstall(ctx, selector, "", "", nil)
}

// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-040b
// The Runtime service checks its exact launch reservations while launchMu is
// held. Once Begin returns, the active package job prevents another launch.
func (coordinator *Coordinator) StartUpdate(ctx context.Context, selector publicappregistry.ApprovedTargetSelector, installedHandle, installedVersion string, requireStopped func(string) error) (localappkernel.PackageJob, error) {
	if installedHandle == "" || installedVersion == "" || requireStopped == nil {
		return localappkernel.PackageJob{}, ErrUpdateUnavailable
	}
	return coordinator.startInstall(ctx, selector, installedHandle, installedVersion, requireStopped)
}

func (coordinator *Coordinator) startInstall(ctx context.Context, selector publicappregistry.ApprovedTargetSelector, installedHandle, installedVersion string, requireStopped func(string) error) (localappkernel.PackageJob, error) {
	if ctx == nil || coordinator == nil {
		return localappkernel.PackageJob{}, ErrInvalidCoordinator
	}
	coordinator.operations.RLock()
	defer coordinator.operations.RUnlock()
	if coordinator.isClosing() {
		return localappkernel.PackageJob{}, ErrInstallQuiescing
	}
	_, job, err := coordinator.beginInstall(ctx, selector, installedHandle, installedVersion, requireStopped)
	if err != nil {
		return localappkernel.PackageJob{}, err
	}
	coordinator.workersMu.Lock()
	blocked := coordinator.closing || coordinator.quiescing
	coordinator.workersMu.Unlock()
	if blocked {
		return coordinator.lifecycle.Pause(context.WithoutCancel(ctx), job.JobID, job.Phase, 0, "runtime-interrupted")
	}
	coordinator.scheduleNext()
	return coordinator.lifecycle.GetJob(ctx, job.JobID)
}

func (coordinator *Coordinator) beginInstall(
	ctx context.Context,
	selector publicappregistry.ApprovedTargetSelector,
	installedHandle string,
	installedVersion string,
	requireStopped func(string) error,
) (publicappregistry.ResolvedApprovedTarget, localappkernel.PackageJob, error) {
	if coordinator.registry == nil || coordinator.downloader == nil ||
		coordinator.kernel == nil || coordinator.lifecycle == nil || coordinator.packagesRoot == nil {
		return publicappregistry.ResolvedApprovedTarget{}, localappkernel.PackageJob{}, ErrInvalidCoordinator
	}
	resolved, err := coordinator.registry.Revalidate(ctx, selector)
	if err != nil {
		return publicappregistry.ResolvedApprovedTarget{}, localappkernel.PackageJob{}, err
	}
	coordinator.launchMu.Lock()
	defer coordinator.launchMu.Unlock()
	selectorText, err := validateResolvedInstallTarget(resolved)
	if err != nil {
		return publicappregistry.ResolvedApprovedTarget{}, localappkernel.PackageJob{}, err
	}
	kind := localappkernel.PackageJobInstall
	var previous *localappkernel.CommittedRelease
	current, currentErr := coordinator.lifecycle.GetCommittedRelease(ctx, resolved.AppID, localappkernel.SourceClassVerified)
	if currentErr == nil {
		if installedHandle == "" {
			return publicappregistry.ResolvedApprovedTarget{}, localappkernel.PackageJob{}, ErrAppAlreadyInstalled
		}
		if current.RegistrationHandle != installedHandle || current.Version != installedVersion {
			return publicappregistry.ResolvedApprovedTarget{}, localappkernel.PackageJob{}, publicappregistry.ErrStaleSelection
		}
		if !semver.IsValid("v"+resolved.Version) || !semver.IsValid("v"+current.Version) {
			return publicappregistry.ResolvedApprovedTarget{}, localappkernel.PackageJob{}, ErrInstallTarget
		}
		if semver.Compare("v"+resolved.Version, "v"+current.Version) <= 0 {
			return publicappregistry.ResolvedApprovedTarget{}, localappkernel.PackageJob{}, ErrAppAlreadyInstalled
		}
		if err := requireStopped(installedHandle); err != nil {
			return publicappregistry.ResolvedApprovedTarget{}, localappkernel.PackageJob{}, err
		}
		kind = localappkernel.PackageJobUpdate
		previous = &current
	} else if !errors.Is(currentErr, localappkernel.ErrCommittedReleaseNotFound) {
		return publicappregistry.ResolvedApprovedTarget{}, localappkernel.PackageJob{}, fmt.Errorf("read current public App release: %w", errors.Join(ErrInstallPersistenceUnavailable, currentErr))
	} else if installedHandle != "" {
		return publicappregistry.ResolvedApprovedTarget{}, localappkernel.PackageJob{}, ErrUpdateUnavailable
	}
	bytesTotal := uint64(resolved.Target.Size)
	if err := ctx.Err(); err != nil {
		return publicappregistry.ResolvedApprovedTarget{}, localappkernel.PackageJob{}, err
	}
	var job localappkernel.PackageJob
	err = coordinator.registry.WithCurrentTarget(ctx, resolved, false, func() error {
		var e error
		job, e = coordinator.lifecycle.Begin(context.WithoutCancel(ctx), localappkernel.BeginPackageJobInput{
			AppID: resolved.AppID, SourceClass: localappkernel.SourceClassVerified,
			Kind: kind, TargetRef: selectorText,
			ProgressBasis: localappkernel.PackageProgressBytes, BytesTotal: &bytesTotal, Cancelable: true,
			DisplayName: resolved.DisplayName, TargetVersion: resolved.Version, TargetOS: resolved.Target.OS, TargetArch: resolved.Target.Arch, PreviousRelease: previous,
		})
		if e != nil && !errors.Is(e, localappkernel.ErrPackageJobActive) && !errors.Is(e, ErrAppAlreadyInstalled) {
			return fmt.Errorf("begin public App install: %w", errors.Join(ErrInstallPersistenceUnavailable, e))
		}
		return e
	})
	if err != nil {
		return publicappregistry.ResolvedApprovedTarget{}, localappkernel.PackageJob{}, err
	}
	return resolved, job, nil
}

func (coordinator *Coordinator) runInstallLocked(
	ctx context.Context,
	selector publicappregistry.ApprovedTargetSelector,
	resolved publicappregistry.ResolvedApprovedTarget,
	job localappkernel.PackageJob,
) (InstallResult, error) {
	if !runtimeOwnedChild(job.JobID) {
		return InstallResult{}, coordinator.failInstall(ctx, job, ErrInvalidCoordinator)
	}
	expected := packageExpectation(resolved)
	registrationFor := func(materialized nimiapppackage.Materialized) localappkernel.RegisterInstalledInput {
		return coordinator.registrationInput(resolved, job.TargetRef, materialized)
	}
	revalidateCatalog := func() (*localappkernel.VerifiedPolicyVerification, error) {
		observedAt := coordinator.now()
		current, err := coordinator.revalidatePackageJob(ctx, selector, job.Kind)
		if err != nil {
			return nil, err
		}
		if !sameResolvedInstallTarget(resolved, current) {
			return nil, ErrInstallTarget
		}
		return &localappkernel.VerifiedPolicyVerification{
			AppID:            resolved.AppID,
			ReleaseRef:       job.TargetRef,
			DescriptorID:     selector.DescriptorID(),
			TargetID:         selector.TargetID(),
			Status:           localappkernel.VerifiedPolicyAllowed,
			PolicyRevision:   current.KillSwitch.Revision,
			RegistryRevision: current.RegistryRevision,
			VerifiedAt:       observedAt,
			ObservedAt:       observedAt,
		}, nil
	}
	if digest := resolved.Target.PayloadRootDigest; digest != "" {
		directory := coordinator.sharedReleasePath(digest)
		exists, err := coordinator.reserveSharedProgram(ctx, job.JobID, digest, directory)
		if err != nil {
			return InstallResult{}, coordinator.failInstall(ctx, job, err)
		}
		if exists {
			defer coordinator.releaseReservation(job.JobID)
			advanced, err := coordinator.advanceInstall(ctx, job, localappkernel.PackageJobVerifyingInstalled, 0)
			if err != nil {
				return InstallResult{}, coordinator.failInstall(ctx, job, err)
			}
			job = advanced
			coordinator.releaseDownload(job.JobID)
			return coordinator.finishPackageInstall(ctx, job, "", nil, expected, nimiapppackage.Materialized{Root: directory}, digest, registrationFor, revalidateCatalog, &resolved)
		}
	}
	workRelative := filepath.Join(packageWorkDirectory, job.JobID)
	if err := coordinator.workRoot.Mkdir(workRelative, 0o700); err != nil && !errors.Is(err, os.ErrExist) {
		return InstallResult{}, coordinator.failInstall(ctx, job, fmt.Errorf("create public App install work root: %w", err))
	}
	if info, err := coordinator.workRoot.Lstat(workRelative); err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return InstallResult{}, coordinator.failInstall(ctx, job, errors.Join(ErrDownloadDestination, err))
	}
	jobRoot, err := coordinator.workRoot.OpenRoot(workRelative)
	if err != nil {
		return InstallResult{}, coordinator.failInstall(ctx, job, fmt.Errorf("open public App install work root: %w", err))
	}
	retained, err := coordinator.retainedPackageBytes(job)
	if err != nil {
		if jobRoot != nil {
			_ = jobRoot.Close()
		}
		return InstallResult{}, coordinator.failInstall(ctx, job, err)
	}
	var advanced localappkernel.PackageJob
	err = coordinator.registry.WithCurrentTarget(ctx, resolved, job.Kind == localappkernel.PackageJobRepair, func() error {
		var e error
		advanced, e = coordinator.advanceInstall(ctx, job, localappkernel.PackageJobDownloading, retained)
		return e
	})
	if err != nil {
		if jobRoot != nil {
			_ = jobRoot.Close()
		}
		return InstallResult{}, coordinator.failInstall(ctx, job, fmt.Errorf("start public App package download: %w", err))
	}
	job = advanced
	var tracker filedownload.RateTracker
	var eta int64
	tracker.ObserveProjection(int64(retained), time.Now())
	downloadTarget := resolved
	if job.Kind == localappkernel.PackageJobRepair {
		// As with Revalidate for a normal install, download lineage stays bound
		// to the original selection. Installed policy uses the current revision.
		downloadTarget.RegistryRevision = selector.ObservedRegistryCommit()
	}
	downloaded, err := coordinator.downloader.Download(ctx, downloadTarget, jobRoot, DownloadHooks{
		installedRepair: job.Kind == localappkernel.PackageJobRepair,
		Progress: func(completed, _ int64) {
			now := time.Now()
			speed, known, updated := tracker.ObserveProjection(completed, now)
			if !known {
				speed = 0
			}
			if !known || resolved.Target.Size <= completed {
				eta = 0
			} else if updated {
				eta = filedownload.RemainingSeconds(completed, resolved.Target.Size, speed)
			}
			coordinator.lifecycle.ObserveDownload(job.JobID, uint64(completed), uint64(speed), uint64(eta), now)
		},
		TransferComplete: func() error {
			advanced, err := coordinator.advanceInstall(ctx, job, localappkernel.PackageJobVerifying, uint64(resolved.Target.Size))
			if err != nil {
				return err
			}
			job = advanced
			coordinator.releaseDownload(job.JobID)
			return nil
		},
		PreservePartialOnError: func(cause error) bool { return coordinator.shouldPreserveDownload(job.JobID, cause) },
	})
	if err != nil {
		if jobRoot != nil {
			_ = jobRoot.Close()
		}
		return InstallResult{}, coordinator.failInstall(ctx, job, err)
	}
	return coordinator.finishPackageInstall(ctx, job, downloaded.Path, jobRoot, expected,
		nimiapppackage.Materialized{}, resolved.Target.PayloadRootDigest, registrationFor, revalidateCatalog, &resolved)

}

// Both immutable sources share materialization and one atomic release commit.
func (coordinator *Coordinator) finishPackageInstall(ctx context.Context, job localappkernel.PackageJob, archivePath string, jobRoot *os.Root, packageExpected nimiapppackage.Expected, materialized nimiapppackage.Materialized, approvedDigest string, registrationFor func(nimiapppackage.Materialized) localappkernel.RegisterInstalledInput, revalidateCatalog func() (*localappkernel.VerifiedPolicyVerification, error), approved *publicappregistry.ResolvedApprovedTarget) (InstallResult, error) {
	var previous *localappkernel.Registration
	if job.Kind == localappkernel.PackageJobUpdate || job.Kind == localappkernel.PackageJobRepair {
		release, err := coordinator.lifecycle.GetCommittedRelease(ctx, job.AppID, job.SourceClass)
		if err != nil {
			if jobRoot != nil {
				_ = jobRoot.Close()
			}
			return InstallResult{}, coordinator.failInstall(ctx, job, err)
		}
		if job.PreviousRelease == nil || !reflect.DeepEqual(release, *job.PreviousRelease) {
			if jobRoot != nil {
				_ = jobRoot.Close()
			}
			return InstallResult{}, coordinator.failInstall(ctx, job, publicappregistry.ErrStaleSelection)
		}
		registration, err := coordinator.kernel.Registrations().GetByHandle(ctx, release.RegistrationHandle)
		if err != nil {
			if jobRoot != nil {
				_ = jobRoot.Close()
			}
			return InstallResult{}, coordinator.failInstall(ctx, job, err)
		}
		previous = &registration
	}
	var probe nimiapppackage.RuntimeEntryProbe
	managedWeb := nimiapppackage.IsManagedWebTarget(packageExpected)
	if jobRoot != nil {
		var inspectErr error
		if managedWeb {
			_, inspectErr = nimiapppackage.Inspect(ctx, archivePath, packageExpected)
		} else {
			verifier, err := nativeVerifierForExpected(packageExpected)
			if err != nil {
				inspectErr = err
			} else {
				probe, inspectErr = nimiapppackage.ProbeRuntimeEntry(ctx, archivePath, jobRoot, "native-probe", packageExpected, verifier)
			}
		}
		if err := errors.Join(inspectErr, jobRoot.Close()); err != nil {
			return InstallResult{}, coordinator.failInstall(ctx, job, err)
		}
	}
	observedBytes := uint64(0)
	if jobRoot != nil {
		observedBytes = uint64(packageExpected.ArchiveSize)
	}
	advanced, err := coordinator.advanceInstall(ctx, job, localappkernel.PackageJobStaging, observedBytes)
	if err != nil {
		return InstallResult{}, coordinator.failInstall(ctx, job, fmt.Errorf("start public App package staging: %w", err))
	}
	job = advanced
	stageName := packageStagePrefix + job.JobID
	if jobRoot != nil {
		materialized, err = nimiapppackage.Materialize(ctx, archivePath, coordinator.programsRoot, stageName, packageExpected)
		if err != nil {
			return InstallResult{}, coordinator.failInstall(ctx, job, errors.Join(ErrInstallStaging, err))
		}
		if (!managedWeb && materialized.HostExecutableSHA256 != probe.HostExecutableSHA256) ||
			(approvedDigest != "" && nimiapppackage.PayloadRootDigestRef(materialized.PayloadRootSHA256) != approvedDigest) {
			return InstallResult{}, coordinator.failInstall(ctx, job, nimiapppackage.ErrPackageIntegrity)
		}
	}
	var initialPolicy *localappkernel.VerifiedPolicyVerification
	if revalidateCatalog != nil {
		var revalidateErr error
		initialPolicy, revalidateErr = revalidateCatalog()
		if revalidateErr != nil {
			return InstallResult{}, coordinator.failInstall(ctx, job, revalidateErr)
		}
	}
	if job.Kind == localappkernel.PackageJobUpdate || job.Kind == localappkernel.PackageJobRepair {
		baseline, err := coordinator.lifecycle.GetCommittedRelease(ctx, job.AppID, job.SourceClass)
		if err != nil || job.PreviousRelease == nil || !reflect.DeepEqual(baseline, *job.PreviousRelease) {
			return InstallResult{}, coordinator.failInstall(ctx, job, errors.Join(publicappregistry.ErrStaleSelection, err))
		}
	}
	unlockShared, err := coordinator.lockSharedPackages()
	if err != nil {
		return InstallResult{}, coordinator.failInstall(ctx, job, err)
	}
	defer unlockShared()
	reservedDigest := approvedDigest
	if jobRoot != nil {
		reservedDigest = nimiapppackage.PayloadRootDigestRef(materialized.PayloadRootSHA256)
	}
	if _, err := coordinator.publishUsage(ctx, reservedDigest); err != nil {
		return InstallResult{}, coordinator.failInstall(ctx, job, err)
	}
	if jobRoot == nil {
		materialized, err = nimiapppackage.ReadApprovedMaterialized(ctx, materialized.Root, packageExpected, approvedDigest)
		if err == nil && !managedWeb {
			var verifier nimiapppackage.RuntimeEntryVerifier
			verifier, err = nativeVerifierForExpected(packageExpected)
			if err == nil {
				err = verifier.Verify(ctx, materialized.RuntimeEntryPath, materialized.HostExecutableSHA256)
			}
		}
		if err != nil {
			return InstallResult{}, coordinator.failInstall(ctx, job, err)
		}
	}
	advanced, err = coordinator.advanceInstall(ctx, job, localappkernel.PackageJobCommitting, observedBytes)
	if err != nil {
		return InstallResult{}, coordinator.failInstall(ctx, job, err)
	}
	job = advanced
	if jobRoot != nil {
		digest := nimiapppackage.PayloadRootDigestRef(materialized.PayloadRootSHA256)
		final := coordinator.sharedReleasePath(digest)
		if _, err := os.Lstat(final); err == nil {
			if _, err := nimiapppackage.VerifyMaterialized(ctx, final, packageExpected, digest, materialized.HostExecutableSHA256); err != nil {
				return InstallResult{}, coordinator.failInstall(ctx, job, err)
			}
			if err := coordinator.programsRoot.RemoveAll(stageName); err != nil {
				return InstallResult{}, coordinator.failInstall(ctx, job, err)
			}
		} else if errors.Is(err, os.ErrNotExist) {
			if err := publishStagedRelease(coordinator.programsRoot, stageName, filepath.Base(final)); err != nil {
				return InstallResult{}, coordinator.failInstall(ctx, job, err)
			}
		} else {
			return InstallResult{}, coordinator.failInstall(ctx, job, err)
		}
		materialized.Root = final
	}
	registration := registrationFor(materialized)
	config := installedLaunchConfig{Expected: packageExpected, DisplayName: registration.DisplayName}
	if approved != nil {
		if approved.DescriptorSHA256 != "" {
			config.DescriptorSHA256, config.DescriptorBytes = approved.DescriptorSHA256, approved.DescriptorBytes
		}
		config.Origin = approved.Origin
		config.Upstream = approved.Upstream
		config.TrustTier = approved.Admission.TrustTier
	}
	launchConfig, err := json.Marshal(config)
	if err != nil {
		return InstallResult{}, coordinator.failInstall(ctx, job, err)
	}
	if previous != nil {
		registration.ExistingRegistrationHandle = previous.RegistrationHandle
		registration.ProvenanceRevision = previous.ProvenanceRevision
		if job.Kind == localappkernel.PackageJobUpdate {
			registration.ProvenanceRevision++
		}
	}
	commitContext, cancelCommit := context.WithTimeout(context.WithoutCancel(ctx), installCommitTimeout)
	defer cancelCommit()
	var commit localappkernel.CommitPackageReleaseResult
	var committed bool
	commitRelease := func() error {
		var commitErr error
		committed, commitErr = coordinator.commitRecordedPackage(job, func() error {
			var commitErr error
			commit, commitErr = coordinator.lifecycle.CommitPackageRelease(commitContext, localappkernel.CommitPackageReleaseInput{
				JobID: job.JobID, Version: packageExpected.Version, Registration: registration, AppInfoJSON: materialized.AppInfoJSON, LaunchConfigJSON: launchConfig,
				InitialPolicyVerification: initialPolicy,
			})
			return commitErr
		})
		return commitErr
	}
	if approved != nil {
		err = coordinator.registry.WithCurrentTarget(ctx, *approved, job.Kind == localappkernel.PackageJobRepair, commitRelease)
	} else {
		err = commitRelease()
	}

	if !committed {
		result, resolveErr := coordinator.resolveCommitError(ctx, job, registration, errors.Join(ErrInstallCommit, err))
		if resolveErr == nil {
			result.Job = coordinator.recordPackageResult(result.Job, nil)
		}
		return result, resolveErr
	}
	if previous != nil && previous.PayloadRootDigest != commit.Release.PayloadRootDigest {
		if _, cleanupErr := coordinator.finishUsage(commitContext, previous.PayloadRootDigest); cleanupErr != nil && coordinator.logger != nil {
			coordinator.logger.Warn("previous App version cleanup pending", "error", cleanupErr)
		}
	}
	commit.Job = coordinator.reportUnrecordedPackage(commit.Job, err)
	if commit.Release.SourceClass == localappkernel.SourceClassVerified && initialPolicy != nil && initialPolicy.Status == localappkernel.VerifiedPolicyAllowed {
		coordinator.recordCommittedInitialAllowedPolicy(*initialPolicy)
	}
	_ = coordinator.workRoot.RemoveAll(filepath.Join(packageWorkDirectory, job.JobID))
	return InstallResult{Job: commit.Job, Release: commit.Release, Registration: commit.Registration}, nil
}

func validateResolvedInstallTarget(resolved publicappregistry.ResolvedApprovedTarget) (string, error) {
	return validateResolvedPackageTarget(resolved, false)
}

func validateResolvedPackageTarget(resolved publicappregistry.ResolvedApprovedTarget, installed bool) (string, error) {
	_, expectedOS, expectedArch, platformErr := publicappregistry.CurrentPlatformTarget()
	if platformErr != nil {
		return "", ErrUnsupportedInstallPlatform
	}
	selectorText, err := resolved.Selector.Encode()
	managedWeb := resolved.Package.RuntimeKind == "managed-web"
	validRuntimeKind := resolved.Package.RuntimeKind == "native" || managedWeb
	targetCompatible := false
	if managedWeb {
		targetCompatible = resolved.Target.TargetID == publicappregistry.ManagedWebTargetID &&
			resolved.Target.OS == "any" && resolved.Target.Arch == "any" &&
			resolved.Target.RuntimeEntry == publicappregistry.ManagedWebRuntimeEntry &&
			resolved.Target.ExecutionProfileRef == publicappregistry.ManagedWebExecutionProfileRef &&
			resolved.StoragePolicy.Kind == "nimi-mediated-default" &&
			publicappregistry.TargetCompatibleWithPlatform(resolved.Target, expectedOS, expectedArch)
	} else {
		targetCompatible = resolved.Target.OS == expectedOS && resolved.Target.Arch == expectedArch
	}
	if err != nil || resolved.Selector.DescriptorID() != resolved.DescriptorID ||
		resolved.Selector.TargetID() != resolved.Target.TargetID ||
		(!installed && resolved.Selector.ObservedRegistryCommit() != resolved.RegistryRevision) || resolved.KillSwitch.Active ||
		(!installed && resolved.Visibility != "public") || resolved.AppID == "" || resolved.DisplayName == "" || resolved.Version == "" ||
		resolved.Package.Kind != "nimiapp" || !validRuntimeKind || resolved.Package.RegistrationMode != "app-managed" ||
		!targetCompatible {
		return "", fmt.Errorf("validate approved public App install target: %w", errors.Join(ErrInstallTarget, err))
	}
	return selectorText, nil
}

func packageExpectation(resolved publicappregistry.ResolvedApprovedTarget) nimiapppackage.Expected {
	storage := nimiapppackage.AppInfoStoragePolicy{Kind: resolved.StoragePolicy.Kind}
	for _, item := range resolved.StoragePolicy.OSStorageDisclosure {
		storage.OSStorageDisclosure = append(storage.OSStorageDisclosure, nimiapppackage.AppInfoStorageDisclosure{PathPattern: item.PathPattern, Purpose: item.Purpose, ExpectedSizeBand: item.ExpectedSizeBand})
	}
	return nimiapppackage.Expected{
		AppInfo:     &nimiapppackage.AppInfoExpectation{SHA256: resolved.Target.AppInfo.SHA256, DisplayName: resolved.DisplayName, LicenseIdentifier: resolved.Source.License.SPDXExpression, CapabilityContractRefs: resolved.CapabilityContractRefs, StoragePolicy: storage, SafetyProfile: appsafety.Clone(resolved.SafetyProfile)},
		ArchiveSize: resolved.Target.Size, ArchiveSHA256: resolved.Target.SHA256,
		AppID: resolved.AppID, Version: resolved.Version, TargetID: resolved.Target.TargetID,
		OS: resolved.Target.OS, Arch: resolved.Target.Arch, RuntimeEntry: resolved.Target.RuntimeEntry,
		AppAccess: append([]string(nil), resolved.AppAccess...), ExecutionProfileRef: resolved.Target.ExecutionProfileRef,
		NativeTrust: nimiapppackage.ExpectedNativeTrust{
			WindowsCodeSigning:      resolved.Target.NativeTrust.WindowsCodeSigning,
			SigningSubject:          cloneString(resolved.Target.NativeTrust.SigningSubject),
			ObservedSubject:         cloneString(resolved.Target.NativeTrust.ObservedSubject),
			MacOSNotarization:       resolved.Target.NativeTrust.MacOSNotarization,
			MacOSDeveloperIDSubject: cloneString(resolved.Target.NativeTrust.MacOSDeveloperIDSubject),
		},
	}
}

func nativeVerifierForExpected(expected nimiapppackage.Expected) (nimiapppackage.RuntimeEntryVerifier, error) {
	if expected.OS == "macos" {
		return nimiappnative.NewMacOSVerifier(nimiappnative.MacOSExpectation{
			Arch: expected.Arch, ExecutionProfileRef: expected.ExecutionProfileRef,
			SigningSubject:     cloneString(expected.NativeTrust.SigningSubject),
			ObservedSubject:    cloneString(expected.NativeTrust.ObservedSubject),
			DeveloperIDSubject: cloneString(expected.NativeTrust.MacOSDeveloperIDSubject),
			Notarization:       expected.NativeTrust.MacOSNotarization,
		})
	}
	if expected.OS == "windows" {
		return nimiappnative.NewWindowsVerifier(nimiappnative.WindowsExpectation{
			Arch: expected.Arch, ExecutionProfileRef: expected.ExecutionProfileRef,
			WindowsCodeSigning: expected.NativeTrust.WindowsCodeSigning,
			SigningSubject:     cloneString(expected.NativeTrust.SigningSubject),
			ObservedSubject:    cloneString(expected.NativeTrust.ObservedSubject),
		})
	}
	return nil, ErrUnsupportedInstallPlatform
}

func (coordinator *Coordinator) registrationInput(
	resolved publicappregistry.ResolvedApprovedTarget,
	selectorText string,
	materialized nimiapppackage.Materialized,
) localappkernel.RegisterInstalledInput {
	finalRoot := materialized.Root
	var executableDigest protectedlocal.Identifier
	copy(executableDigest[:], materialized.HostExecutableSHA256[:])
	return localappkernel.RegisterInstalledInput{
		AppID: resolved.AppID, DisplayName: resolved.DisplayName,
		SourceRef:   publicRegistrySourceBase + resolved.AppID,
		ProjectRoot: finalRoot, ManifestPath: filepath.Join(finalRoot, "nimi.app.yaml"),
		RawDeclaration: append([]string(nil), materialized.RawDeclaration...), SourceClass: localappkernel.SourceClassVerified,
		ImmutableLineageID:        selectorText,
		ProvenanceAttestationRefs: append([]string(nil), resolved.Target.ProvenanceAttestationRefs...),
		ProvenanceRevision:        1, ExecutionProfileRef: resolved.Target.ExecutionProfileRef,
		HostExecutableDigest: protectedlocal.ExecutableDigestRef(executableDigest),
		PayloadRootDigest:    nimiapppackage.PayloadRootDigestRef(materialized.PayloadRootSHA256),
	}
}

func sameResolvedInstallTarget(left, right publicappregistry.ResolvedApprovedTarget) bool {
	leftSelector, leftErr := left.Selector.Encode()
	rightSelector, rightErr := right.Selector.Encode()
	return leftErr == nil && rightErr == nil && leftSelector == rightSelector &&
		left.DescriptorID == right.DescriptorID && left.DescriptorSHA256 == right.DescriptorSHA256 && left.DescriptorBytes == right.DescriptorBytes && left.AppID == right.AppID && left.DisplayName == right.DisplayName &&
		left.Version == right.Version && reflect.DeepEqual(left.Release, right.Release) &&
		reflect.DeepEqual(left.Package, right.Package) && reflect.DeepEqual(left.AppAccess, right.AppAccess) &&
		reflect.DeepEqual(left.StoragePolicy, right.StoragePolicy) && reflect.DeepEqual(left.Target, right.Target)
}

func (coordinator *Coordinator) sharedReleasePath(payloadDigest string) string {
	return filepath.Join(coordinator.packagesPath, packageReleaseDirectory, "sha256-"+strings.TrimPrefix(payloadDigest, "sha256:"))
}

func runtimeOwnedChild(value string) bool {
	return value != "" && value == strings.TrimSpace(value) && filepath.Base(value) == value &&
		!strings.ContainsAny(value, `/\`) && value != "." && value != ".."
}

func cloneString(value *string) *string {
	if value == nil {
		return nil
	}
	result := *value
	return &result
}

func (coordinator *Coordinator) workerCancellationReason(jobID string) string {
	coordinator.workersMu.Lock()
	worker := coordinator.workers[jobID]
	coordinator.workersMu.Unlock()
	if worker == nil {
		return "install-canceled"
	}
	worker.mu.Lock()
	defer worker.mu.Unlock()
	if worker.reason == "" {
		return "install-canceled"
	}
	return worker.reason
}

func (worker *installWorker) requestCancel(reason string) {
	worker.mu.Lock()
	if worker.reason == "" {
		worker.reason = reason
	}
	cancel := worker.cancel
	worker.mu.Unlock()
	if cancel != nil {
		cancel()
	}
}

func (coordinator *Coordinator) isClosing() bool {
	coordinator.workersMu.Lock()
	defer coordinator.workersMu.Unlock()
	return coordinator.closing || coordinator.quiescing
}
