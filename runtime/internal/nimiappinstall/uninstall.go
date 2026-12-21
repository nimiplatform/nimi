package nimiappinstall

import (
	"context"
	"errors"

	"github.com/nimiplatform/nimi/runtime/internal/localappkernel"
	"github.com/nimiplatform/nimi/runtime/internal/publicappregistry"
)

var ErrUninstall = errors.New("App uninstall failed")

type uninstallReservation struct {
	registration localappkernel.Registration
	release      localappkernel.CommittedRelease
}

// The existing durable queued job excludes every new package mutation and
// launch/bind. The generation snapshot is needed only by this live operation;
// startup restores any pre-commit detached root and fails interrupted jobs.
// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-040b
func (coordinator *Coordinator) StartUninstall(ctx context.Context, handle string) (localappkernel.PackageJob, error) {
	_, _, _, platformErr := publicappregistry.CurrentPlatformTarget()
	if ctx == nil || coordinator == nil || platformErr != nil {
		return localappkernel.PackageJob{}, ErrInvalidCoordinator
	}
	coordinator.operations.RLock()
	defer coordinator.operations.RUnlock()
	coordinator.launchMu.Lock()
	defer coordinator.launchMu.Unlock()
	if coordinator.isClosing() {
		return localappkernel.PackageJob{}, ErrInvalidCoordinator
	}
	reservation, err := coordinator.resolveUninstall(ctx, handle)
	if err != nil {
		return localappkernel.PackageJob{}, err
	}
	steps := uint64(2)
	job, err := coordinator.lifecycle.Begin(ctx, localappkernel.BeginPackageJobInput{
		AppID: reservation.release.AppID, SourceClass: reservation.release.SourceClass, Kind: localappkernel.PackageJobUninstall,
		DisplayName: reservation.registration.DisplayName, TargetVersion: reservation.release.Version,
		TargetRef: reservation.release.ReleaseRef, PreviousRelease: &reservation.release, ProgressBasis: localappkernel.PackageProgressSteps, StepsTotal: &steps, Cancelable: true,
	})
	if err != nil {
		return localappkernel.PackageJob{}, err
	}
	coordinator.uninstalls[job.JobID] = reservation
	return job, nil
}

func (coordinator *Coordinator) resolveUninstall(ctx context.Context, handle string) (uninstallReservation, error) {
	registration, err := coordinator.kernel.Registrations().GetByHandle(ctx, handle)
	if err != nil || registration.State != localappkernel.RegistrationStateActive || !immutablePackageSource(registration.SourceClass) || registration.SourceGeneration == 0 || registration.DeclarationGeneration == 0 {
		return uninstallReservation{}, errors.Join(ErrUninstall, err)
	}
	release, err := coordinator.lifecycle.GetCommittedRelease(ctx, registration.AppID, registration.SourceClass)
	if err != nil || release.RegistrationHandle != handle || release.ReleaseRef != registration.ImmutableLineageID {
		return uninstallReservation{}, errors.Join(ErrUninstall, err)
	}
	// Detach the verified registration even if its program is missing or was
	// installed in a retired layout. Cleanup only addresses the content digest.
	return uninstallReservation{registration: registration, release: release}, nil
}

func (coordinator *Coordinator) CancelUninstall(ctx context.Context, jobID string, expected localappkernel.PackageJobPhase, reason string) (localappkernel.PackageJob, error) {
	if ctx == nil || coordinator == nil {
		return localappkernel.PackageJob{}, ErrInvalidCoordinator
	}
	coordinator.operations.RLock()
	defer coordinator.operations.RUnlock()
	coordinator.launchMu.Lock()
	defer coordinator.launchMu.Unlock()
	if coordinator.isClosing() {
		return localappkernel.PackageJob{}, ErrInstallQuiescing
	}
	job, err := coordinator.lifecycle.GetJob(ctx, jobID)
	if err != nil {
		return localappkernel.PackageJob{}, err
	}
	if job.Kind != localappkernel.PackageJobUninstall || expected != localappkernel.PackageJobQueued || job.Phase != expected {
		return localappkernel.PackageJob{}, localappkernel.ErrPackageJobNotCancelable
	}
	job, err = coordinator.lifecycle.Cancel(ctx, jobID, expected, reason)
	if err == nil {
		delete(coordinator.uninstalls, jobID)
	}
	return job, err
}

// CompleteUninstall is redeemed only by Desktop main after its exact process
// scope has stopped. The same selector, queued job and registration generation
// must still agree before Runtime detaches or mutates anything.
// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-040c
func (coordinator *Coordinator) CompleteUninstall(ctx context.Context, jobID, handle string) (localappkernel.PackageJob, error) {
	if ctx == nil || coordinator == nil {
		return localappkernel.PackageJob{}, ErrInvalidCoordinator
	}
	coordinator.operations.RLock()
	defer coordinator.operations.RUnlock()
	coordinator.launchMu.Lock()
	defer coordinator.launchMu.Unlock()
	if coordinator.isClosing() {
		return localappkernel.PackageJob{}, ErrInvalidCoordinator
	}
	expected, ok := coordinator.uninstalls[jobID]
	if !ok || expected.registration.RegistrationHandle != handle {
		return localappkernel.PackageJob{}, ErrUninstall
	}
	job, err := coordinator.lifecycle.GetJob(ctx, jobID)
	if err != nil {
		return localappkernel.PackageJob{}, err
	}
	if job.Kind != localappkernel.PackageJobUninstall || job.Phase != localappkernel.PackageJobQueued || job.TargetRef != expected.release.ReleaseRef {
		return localappkernel.PackageJob{}, localappkernel.ErrPackageJobPhase
	}
	current, err := coordinator.resolveUninstall(ctx, handle)
	if err != nil || current.release.ReleaseRef != expected.release.ReleaseRef ||
		current.registration.SourceGeneration != expected.registration.SourceGeneration || current.registration.DeclarationGeneration != expected.registration.DeclarationGeneration {
		return localappkernel.PackageJob{}, errors.Join(ErrUninstall, err)
	}
	job, err = coordinator.lifecycle.Advance(ctx, jobID, job.Phase, localappkernel.PackageJobRemovingPackage, localappkernel.PackageJobProgress{})
	if err != nil {
		return localappkernel.PackageJob{}, err
	}
	advanced, err := coordinator.lifecycle.Advance(ctx, jobID, job.Phase, localappkernel.PackageJobUnregistering, localappkernel.PackageJobProgress{StepsCompleted: 1})
	if err != nil {
		return localappkernel.PackageJob{}, coordinator.rollbackUninstall(ctx, job, err)
	}
	job = advanced
	commitCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), installCommitTimeout)
	defer cancel()
	unlockShared, err := coordinator.lockSharedPackages()
	if err != nil {
		return localappkernel.PackageJob{}, coordinator.rollbackUninstall(commitCtx, job, err)
	}
	defer unlockShared()
	var completed localappkernel.PackageJob
	committed, commitErr := coordinator.commitRecordedPackage(job, func() error {
		var err error
		completed, err = coordinator.lifecycle.CompleteUninstall(commitCtx, jobID, handle, expected.registration.SourceGeneration, expected.registration.DeclarationGeneration)
		return err
	})
	if !committed {
		observed, readErr := coordinator.lifecycle.GetJob(commitCtx, jobID)
		if readErr != nil {
			return localappkernel.PackageJob{}, errors.Join(ErrInstallRecoveryRequired, commitErr, readErr)
		}
		if observed.Phase != localappkernel.PackageJobCompleted {
			return localappkernel.PackageJob{}, coordinator.rollbackUninstall(commitCtx, observed, commitErr)
		}
		completed = observed
	}
	delete(coordinator.uninstalls, jobID)
	coordinator.clearVerifiedPolicyStateForRelease(expected.release.AppID, expected.release.ReleaseRef)
	reason, cleanupErr := coordinator.finishUsage(commitCtx, expected.release.PayloadRootDigest)
	if cleanupErr != nil && coordinator.logger != nil {
		coordinator.logger.Warn("App unregistered; program cleanup pending", "error", cleanupErr)
	}
	if updated, err := coordinator.lifecycle.SetUninstallCleanup(commitCtx, completed.JobID, reason); err == nil {
		completed = updated
	} else if coordinator.logger != nil {
		coordinator.logger.Warn("App unregistered; cleanup result not recorded", "job_id", completed.JobID, "error", err)
	}
	return coordinator.reportUnrecordedPackage(completed, commitErr), nil
}

func (coordinator *Coordinator) rollbackUninstall(ctx context.Context, job localappkernel.PackageJob, cause error) error {
	cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), installRecoveryTimeout)
	defer cancel()
	current, err := coordinator.lifecycle.GetJob(cleanup, job.JobID)
	if err != nil {
		return errors.Join(cause, ErrInstallRecoveryRequired, err)
	}
	if !terminalPackagePhase(current.Phase) {
		_, err = coordinator.lifecycle.Fail(cleanup, job.JobID, current.Phase, "uninstall-failed")
		if err == nil {
			coordinator.recordPackageResult(job, cause)
		}
	}
	if err == nil {
		delete(coordinator.uninstalls, job.JobID)
	}
	return errors.Join(ErrUninstall, cause, err)
}

func (coordinator *Coordinator) recoverUninstall(ctx context.Context, job localappkernel.PackageJob) error {
	if terminalPackagePhase(job.Phase) {
		return nil
	}
	_, err := coordinator.lifecycle.Fail(ctx, job.JobID, job.Phase, "runtime-restarted")
	return err
}
