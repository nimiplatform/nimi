package nimiappinstall

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"reflect"

	"github.com/nimiplatform/nimi/runtime/internal/filedownload"
	"github.com/nimiplatform/nimi/runtime/internal/localappkernel"
	"github.com/nimiplatform/nimi/runtime/internal/nimiappnative"
	"github.com/nimiplatform/nimi/runtime/internal/nimiapppackage"
	"github.com/nimiplatform/nimi/runtime/internal/publicappregistry"
)

// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-040a
// Recover reconciles the Runtime package store before a Registry client or
// install coordinator is exposed by the protected product service.
func Recover(ctx context.Context, kernel *localappkernel.Kernel) error {
	if ctx == nil {
		return ErrInvalidCoordinator
	}
	owner, err := openPackageOwner(kernel)
	if err != nil {
		return err
	}
	return errors.Join(owner.Recover(ctx), owner.Close())
}

func (coordinator *Coordinator) failInstall(
	callerContext context.Context,
	job localappkernel.PackageJob,
	cause error,
) error {
	cleanupContext, cancel := context.WithTimeout(context.Background(), installRecoveryTimeout)
	defer cancel()
	paused, pauseReason := coordinator.workerPause(job.JobID)
	invalidContent := errors.Is(cause, filedownload.ErrHashMismatch) || errors.Is(cause, filedownload.ErrSizeMismatch) || errors.Is(cause, filedownload.ErrMaxBodyExceeded) || errors.Is(cause, nimiapppackage.ErrPackageIntegrity) || errors.Is(cause, nimiapppackage.ErrInvalidPackage) || errors.Is(cause, nimiappnative.ErrNativeVerification) || errors.Is(cause, nimiappnative.ErrNativePostureMismatch)
	interrupted := errors.Is(cause, filedownload.ErrTransientAttemptsExhausted) || (job.Phase == localappkernel.PackageJobQueued && transientDownloadError(cause))
	if job.SourceClass == localappkernel.SourceClassVerified && !invalidContent && ((paused && callerContext != nil && callerContext.Err() != nil) || interrupted) {
		current, err := coordinator.lifecycle.GetJob(cleanupContext, job.JobID)
		if err != nil {
			return errors.Join(cause, ErrInstallRecoveryRequired, err)
		}
		if !terminalPackagePhase(current.Phase) && current.Phase != localappkernel.PackageJobCommitting {
			if !paused {
				pauseReason = "download-interrupted"
			}
			retained, err := coordinator.retainedPackageBytes(current)
			if err == nil {
				err = coordinator.cleanupInterruptedArtifacts(current.JobID, retained)
			}
			if err == nil {
				_, err = coordinator.lifecycle.Pause(cleanupContext, current.JobID, current.Phase, retained, pauseReason)
			}
			if err != nil {
				return errors.Join(cause, ErrInstallRecoveryRequired, err)
			}
			return errors.Join(ErrInstallPaused, cause)
		}
	}
	if err := coordinator.cleanupJobArtifacts(job.JobID); err != nil {
		return errors.Join(cause, ErrInstallRecoveryRequired, err)
	}
	current, err := coordinator.lifecycle.GetJob(cleanupContext, job.JobID)
	if err != nil {
		return errors.Join(cause, ErrInstallRecoveryRequired, err)
	}
	if terminalPackagePhase(current.Phase) {
		return cause
	}
	ownerFailure := false
	if paused && job.SourceClass == localappkernel.SourceClassUserImported {
		_, err = coordinator.lifecycle.Fail(cleanupContext, current.JobID, current.Phase, "runtime-interrupted")
	} else if !invalidContent && callerContext != nil && (errors.Is(callerContext.Err(), context.Canceled) || errors.Is(callerContext.Err(), context.DeadlineExceeded)) && current.Cancelable {
		_, err = coordinator.lifecycle.Cancel(cleanupContext, current.JobID, current.Phase, coordinator.workerCancellationReason(current.JobID))
	} else {
		_, err = coordinator.lifecycle.Fail(cleanupContext, current.JobID, current.Phase, installFailureReason(cause))
		ownerFailure = true
	}
	if err != nil {
		return errors.Join(cause, ErrInstallRecoveryRequired, err)
	}
	if ownerFailure {
		// The owner's terminal refusal is recorded once; a cancellation is the
		// requester's decision and changes no installed state.
		coordinator.recordPackageResult(job, cause)
	}
	return cause
}

func installFailureReason(err error) string {
	switch {
	case errors.Is(err, publicappregistry.ErrCatalogAppNotFound):
		return "catalog-row-absent"
	case errors.Is(err, publicappregistry.ErrPolicyBlocked):
		return "policy-blocked"
	case errors.Is(err, publicappregistry.ErrStaleSelection), errors.Is(err, ErrInstallTarget):
		return "stale-selection"
	case errors.Is(err, filedownload.ErrHashMismatch), errors.Is(err, filedownload.ErrSizeMismatch), errors.Is(err, filedownload.ErrMaxBodyExceeded):
		return "verification-failed"
	case errors.Is(err, ErrDownloadedPackage), errors.Is(err, ErrDownloadDestination), errors.Is(err, ErrDownloadRedirect):
		return "download-failed"
	case errors.Is(err, ErrInstallStaging):
		return "staging-failed"
	case errors.Is(err, nimiapppackage.ErrInvalidPackage), errors.Is(err, nimiapppackage.ErrPackageIntegrity),
		errors.Is(err, nimiapppackage.ErrUnsupportedTarget), errors.Is(err, nimiappnative.ErrNativeVerification),
		errors.Is(err, nimiappnative.ErrNativePostureMismatch), errors.Is(err, nimiappnative.ErrInvalidExpectation):
		return "verification-failed"
	case errors.Is(err, ErrReleasePublication):
		return "publication-failed"
	case errors.Is(err, ErrInstallCommit):
		return "commit-failed"
	default:
		return "install-failed"
	}
}

func (coordinator *Coordinator) resolveCommitError(
	callerContext context.Context,
	job localappkernel.PackageJob,
	expected localappkernel.RegisterInstalledInput,
	commitErr error,
) (InstallResult, error) {
	recoveryContext, cancel := context.WithTimeout(context.Background(), installRecoveryTimeout)
	defer cancel()
	result, committed, err := coordinator.observeCommitOutcome(recoveryContext, job, expected)
	if committed {
		_ = coordinator.workRoot.RemoveAll(filepath.Join(packageWorkDirectory, job.JobID))
		return result, nil
	}
	if err != nil {
		return InstallResult{}, errors.Join(commitErr, ErrCommitOutcomeUnknown, err)
	}
	return InstallResult{}, coordinator.failInstall(callerContext, job, commitErr)
}

func (coordinator *Coordinator) observeCommitOutcome(
	ctx context.Context,
	job localappkernel.PackageJob,
	expected localappkernel.RegisterInstalledInput,
) (InstallResult, bool, error) {
	currentJob, err := coordinator.lifecycle.GetJob(ctx, job.JobID)
	if err != nil {
		return InstallResult{}, false, err
	}
	if currentJob.Phase != localappkernel.PackageJobCompleted {
		if currentJob.Phase != localappkernel.PackageJobCommitting && !terminalPackagePhase(currentJob.Phase) {
			return InstallResult{}, false, fmt.Errorf("unexpected App install phase %s", currentJob.Phase)
		}
		if release, releaseErr := coordinator.lifecycle.GetCommittedRelease(ctx, job.AppID, job.SourceClass); releaseErr == nil && release.ReleaseRef == job.TargetRef {
			// An exact repair starts with this release already committed. Its
			// unchanged baseline and unfinished job identify a rolled-back transaction.
			if job.Kind != localappkernel.PackageJobRepair || job.PreviousRelease == nil || !reflect.DeepEqual(release, *job.PreviousRelease) {
				return InstallResult{}, false, ErrCommitOutcomeUnknown
			}
		} else if releaseErr != nil && !errors.Is(releaseErr, localappkernel.ErrCommittedReleaseNotFound) {
			return InstallResult{}, false, releaseErr
		}
		return InstallResult{}, false, nil
	}
	release, err := coordinator.lifecycle.GetCommittedRelease(ctx, job.AppID, job.SourceClass)
	if err != nil {
		return InstallResult{}, false, err
	}
	registration, err := coordinator.kernel.Registrations().GetByHandle(ctx, release.RegistrationHandle)
	if err != nil {
		return InstallResult{}, false, err
	}
	if release.Version != job.TargetVersion || release.ReleaseRef != job.TargetRef ||
		release.ImmutableLineageID != expected.ImmutableLineageID || release.ExecutionProfileRef != expected.ExecutionProfileRef ||
		release.HostExecutableDigest != expected.HostExecutableDigest || release.PayloadRootDigest != expected.PayloadRootDigest ||
		!sameInstalledRegistration(registration, expected) {
		return InstallResult{}, false, ErrCommitOutcomeUnknown
	}
	return InstallResult{Job: currentJob, Release: release, Registration: registration}, true, nil
}

func sameInstalledRegistration(actual localappkernel.Registration, expected localappkernel.RegisterInstalledInput) bool {
	return actual.AppID == expected.AppID && actual.DisplayName == expected.DisplayName && actual.SourceClass == expected.SourceClass &&
		actual.SourceRef == expected.SourceRef && actual.ProjectRoot == expected.ProjectRoot && actual.ManifestPath == expected.ManifestPath &&
		actual.ImmutableLineageID == expected.ImmutableLineageID && actual.ProvenanceRevision == expected.ProvenanceRevision &&
		actual.ExecutionProfileRef == expected.ExecutionProfileRef && actual.HostExecutableDigest == expected.HostExecutableDigest &&
		actual.PayloadRootDigest == expected.PayloadRootDigest && equalTextList(actual.RawDeclaration, expected.RawDeclaration) &&
		equalTextList(actual.ProvenanceAttestationRefs, expected.ProvenanceAttestationRefs)
}

func publicSelector(value string) (publicappregistry.ApprovedTargetSelector, error) {
	return publicappregistry.ParseCommittedReference(value)
}

func (coordinator *Coordinator) cleanupJobArtifacts(jobID string) error {
	if coordinator == nil || coordinator.workRoot == nil || !runtimeOwnedChild(jobID) {
		return ErrInstallRecoveryRequired
	}
	return errors.Join(
		coordinator.workRoot.RemoveAll(filepath.Join(packageWorkDirectory, jobID)),
		coordinator.programsRoot.RemoveAll(packageStagePrefix+jobID),
	)
}

func (coordinator *Coordinator) Recover(ctx context.Context) error {
	if ctx == nil || coordinator == nil {
		return ErrInvalidCoordinator
	}
	coordinator.operations.Lock()
	defer coordinator.operations.Unlock()
	if coordinator.isClosing() {
		return ErrInstallQuiescing
	}
	return coordinator.recoverLocked(ctx)
}

func (coordinator *Coordinator) recoverLocked(ctx context.Context) error {
	if coordinator.packagesRoot == nil || coordinator.lifecycle == nil || coordinator.kernel == nil {
		return ErrInvalidCoordinator
	}
	coordinator.workersMu.Lock()
	for id, candidate := range coordinator.localCandidates {
		candidate.timer.Stop()
		delete(coordinator.localCandidates, id)
	}
	coordinator.workersMu.Unlock()
	jobs, err := coordinator.lifecycle.ListJobs(ctx)
	if err != nil {
		return fmt.Errorf("list App package jobs for recovery: %w", err)
	}
	for _, job := range jobs {
		if !immutablePackageSource(job.SourceClass) {
			continue
		}
		if job.Kind == localappkernel.PackageJobUninstall {
			if err := coordinator.recoverUninstall(ctx, job); err != nil {
				return errors.Join(ErrInstallRecoveryRequired, err)
			}
		}
	}
	var recoveryErr error
	keepWork := make(map[string]struct{})
	for _, job := range jobs {
		if !immutablePackageSource(job.SourceClass) {
			continue
		}
		if job.Kind == localappkernel.PackageJobUninstall {
			continue
		}
		if err := ctx.Err(); err != nil {
			return errors.Join(recoveryErr, err)
		}
		if !runtimeOwnedChild(job.JobID) || (job.Kind != localappkernel.PackageJobInstall && job.Kind != localappkernel.PackageJobUpdate && job.Kind != localappkernel.PackageJobRepair) {
			recoveryErr = errors.Join(recoveryErr, ErrInstallRecoveryRequired)
			continue
		}
		if job.Phase == localappkernel.PackageJobCompleted {
			if err := coordinator.cleanupJobArtifacts(job.JobID); err != nil {
				recoveryErr = errors.Join(recoveryErr, ErrInstallRecoveryRequired, err)
			}
			continue
		}
		if job.SourceClass == localappkernel.SourceClassUserImported {
			if err := coordinator.cleanupJobArtifacts(job.JobID); err != nil {
				recoveryErr = errors.Join(recoveryErr, err)
				continue
			}
			if !terminalPackagePhase(job.Phase) {
				if _, err := coordinator.lifecycle.Fail(ctx, job.JobID, job.Phase, "runtime-interrupted"); err != nil {
					recoveryErr = errors.Join(recoveryErr, err)
				}
			}
			continue
		}
		if !terminalPackagePhase(job.Phase) && job.Phase != localappkernel.PackageJobCommitting {
			retained, err := coordinator.retainedPackageBytes(job)
			if err == nil {
				err = coordinator.cleanupInterruptedArtifacts(job.JobID, retained)
			}
			if err != nil {
				recoveryErr = errors.Join(recoveryErr, ErrInstallRecoveryRequired, err)
				continue
			}
			reason := "runtime-interrupted"
			if job.Phase == localappkernel.PackageJobPaused {
				reason = job.ReasonCode
			}
			if _, err := coordinator.lifecycle.Pause(ctx, job.JobID, job.Phase, retained, reason); err != nil {
				recoveryErr = errors.Join(recoveryErr, ErrInstallRecoveryRequired, err)
				continue
			}
			if retained > 0 {
				keepWork[job.JobID] = struct{}{}
			}
			continue
		}
		if err := coordinator.cleanupJobArtifacts(job.JobID); err != nil {
			recoveryErr = errors.Join(recoveryErr, ErrInstallRecoveryRequired, err)
			continue
		}
		if !terminalPackagePhase(job.Phase) {
			if _, err := coordinator.lifecycle.Fail(ctx, job.JobID, job.Phase, "runtime-restarted"); err != nil {
				recoveryErr = errors.Join(recoveryErr, ErrInstallRecoveryRequired, err)
			}
		}
	}
	if err := coordinator.removeOrphanWork(keepWork); err != nil {
		recoveryErr = errors.Join(recoveryErr, err)
	}
	unlockShared, lockErr := coordinator.lockSharedPackages()
	if lockErr != nil {
		return errors.Join(recoveryErr, lockErr)
	}
	defer unlockShared()
	if recoveryErr != nil {
		// Ensure a newly created slot does not remain on disk without an initial
		// usage lease file even if unrelated job recovery failed.
		if _, statErr := coordinator.packagesRoot.Lstat(filepath.Join("leases", coordinator.usageSlot+".json")); errors.Is(statErr, fs.ErrNotExist) {
			_, _ = coordinator.publishUsage(ctx, "")
		}
		return recoveryErr
	}
	// A busy file or an unreadable foreign slot cannot prevent Home from starting.
	// Always publish this slot's usage lease (including [] when empty) even if
	// recovery cannot settle foreign use yet.
	if err := coordinator.reconcileUnusedPrograms(ctx); err != nil {
		if coordinator.logger != nil {
			coordinator.logger.Warn("App program cleanup pending", "error", err)
		}
		_, err = coordinator.publishUsage(ctx, "")
		return err
	}
	return nil
}

func (coordinator *Coordinator) cleanupInterruptedArtifacts(jobID string, retained uint64) error {
	if err := coordinator.programsRoot.RemoveAll(packageStagePrefix + jobID); err != nil {
		return err
	}
	if retained == 0 {
		return coordinator.workRoot.RemoveAll(filepath.Join(packageWorkDirectory, jobID))
	}
	return coordinator.workRoot.RemoveAll(filepath.Join(packageWorkDirectory, jobID, "native-probe"))
}

func (coordinator *Coordinator) removeOrphanWork(keep map[string]struct{}) error {
	root, err := coordinator.workRoot.OpenRoot(packageWorkDirectory)
	if err != nil {
		return errors.Join(ErrInstallRecoveryRequired, err)
	}
	entries, err := fs.ReadDir(root.FS(), ".")
	if err != nil {
		_ = root.Close()
		return errors.Join(ErrInstallRecoveryRequired, err)
	}
	for _, entry := range entries {
		if !runtimeOwnedChild(entry.Name()) {
			_ = root.Close()
			return ErrInstallRecoveryRequired
		}
		info, err := root.Lstat(entry.Name())
		if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
			_ = root.Close()
			return errors.Join(ErrInstallRecoveryRequired, err)
		}
		if _, retained := keep[entry.Name()]; retained {
			continue
		}
		if err := root.RemoveAll(entry.Name()); err != nil {
			_ = root.Close()
			return errors.Join(ErrInstallRecoveryRequired, err)
		}
	}
	if err := root.Close(); err != nil {
		return errors.Join(ErrInstallRecoveryRequired, err)
	}
	return nil
}

func terminalPackagePhase(phase localappkernel.PackageJobPhase) bool {
	return phase == localappkernel.PackageJobCompleted || phase == localappkernel.PackageJobFailed || phase == localappkernel.PackageJobCanceled
}

func equalTextList(left, right []string) bool {
	if len(left) != len(right) {
		return false
	}
	for index := range left {
		if left[index] != right[index] {
			return false
		}
	}
	return true
}
