package nimiappinstall

import (
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"reflect"
	"strings"

	"github.com/nimiplatform/nimi/runtime/internal/jsonstrict"
	"github.com/nimiplatform/nimi/runtime/internal/localappkernel"
	"github.com/nimiplatform/nimi/runtime/internal/publicappregistry"
)

const removedSharedProgramPrefix = ".removed-"

// ProgramFilesMissing projects absence independently from the environment's registration.
func ProgramFilesMissing(registration localappkernel.Registration) (bool, error) {
	info, err := os.Lstat(registration.ManifestPath)
	if errors.Is(err, os.ErrNotExist) {
		return true, nil
	}
	if err != nil {
		return false, err
	}
	return !info.Mode().IsRegular(), nil
}

func (coordinator *Coordinator) revalidatePackageJob(ctx context.Context, selector publicappregistry.ApprovedTargetSelector, kind localappkernel.PackageJobKind) (publicappregistry.ResolvedApprovedTarget, error) {
	if kind == localappkernel.PackageJobRepair {
		if selector.NeedsDescriptorPin() {
			appID, _, _ := strings.Cut(selector.DescriptorID(), "@")
			current, err := coordinator.lifecycle.GetCommittedRelease(ctx, appID, localappkernel.SourceClassVerified)
			if err != nil {
				return publicappregistry.ResolvedApprovedTarget{}, err
			}
			ref, _ := selector.Encode()
			if current.ReleaseRef != ref {
				return publicappregistry.ResolvedApprovedTarget{}, publicappregistry.ErrStaleSelection
			}
			raw, err := coordinator.lifecycle.ReadLaunchConfig(ctx, current.RegistrationHandle, ref)
			if err != nil {
				return publicappregistry.ResolvedApprovedTarget{}, err
			}
			var config installedLaunchConfig
			if err := jsonstrict.Decode(raw, &config); err != nil {
				return publicappregistry.ResolvedApprovedTarget{}, err
			}
			if config.DescriptorSHA256 != "" || config.DescriptorBytes != 0 {
				selector, err = selector.WithCommittedPin(config.DescriptorSHA256, config.DescriptorBytes)
				if err != nil {
					return publicappregistry.ResolvedApprovedTarget{}, err
				}
			}
		}
		return coordinator.registry.RevalidateInstalled(ctx, selector)
	}
	return coordinator.registry.Revalidate(ctx, selector)
}

// @nimi-authority: rule.nimi.runtime.app-surface.r008
func (coordinator *Coordinator) StartRepair(ctx context.Context, handle string, requireStopped func(string) error) (localappkernel.PackageJob, error) {
	coordinator.operations.RLock()
	defer coordinator.operations.RUnlock()
	if coordinator.isClosing() {
		return localappkernel.PackageJob{}, ErrInstallQuiescing
	}
	binding, err := coordinator.resolveUninstall(ctx, handle)
	if err != nil {
		return localappkernel.PackageJob{}, err
	}
	release := binding.release
	if release.SourceClass != localappkernel.SourceClassVerified {
		return localappkernel.PackageJob{}, ErrInstallTarget
	}
	missing, err := ProgramFilesMissing(binding.registration)
	if err != nil {
		return localappkernel.PackageJob{}, err
	}
	if !missing {
		return localappkernel.PackageJob{}, ErrAppAlreadyInstalled
	}
	selector, err := publicSelector(release.ReleaseRef)
	if err != nil {
		return localappkernel.PackageJob{}, err
	}
	resolved, err := coordinator.revalidatePackageJob(ctx, selector, localappkernel.PackageJobRepair)
	if err != nil {
		return localappkernel.PackageJob{}, err
	}
	ref, err := validateResolvedPackageTarget(resolved, true)
	if err != nil || ref != release.ReleaseRef || resolved.Version != release.Version || resolved.AppID != release.AppID ||
		(resolved.Target.PayloadRootDigest != "" && resolved.Target.PayloadRootDigest != release.PayloadRootDigest) {
		return localappkernel.PackageJob{}, errors.Join(ErrInstallTarget, err)
	}
	stored, err := coordinator.lifecycle.ReadLaunchConfig(ctx, handle, release.ReleaseRef)
	if err != nil {
		return localappkernel.PackageJob{}, err
	}
	var config installedLaunchConfig
	if err := jsonstrict.Decode(stored, &config); err != nil || !reflect.DeepEqual(config.Expected, packageExpectation(resolved)) {
		return localappkernel.PackageJob{}, errors.Join(ErrInstallTarget, err)
	}
	coordinator.launchMu.Lock()
	defer coordinator.launchMu.Unlock()
	current, err := coordinator.resolveUninstall(ctx, handle)
	if err != nil || !reflect.DeepEqual(current.release, release) {
		return localappkernel.PackageJob{}, errors.Join(ErrInstallTarget, err)
	}
	if err := requireStopped(handle); err != nil {
		return localappkernel.PackageJob{}, err
	}
	total := uint64(resolved.Target.Size)
	var job localappkernel.PackageJob
	err = coordinator.registry.WithCurrentTarget(ctx, resolved, true, func() error {
		var e error
		job, e = coordinator.lifecycle.Begin(ctx, localappkernel.BeginPackageJobInput{
			AppID: release.AppID, SourceClass: release.SourceClass, Kind: localappkernel.PackageJobRepair,
			TargetRef: release.ReleaseRef, PreviousRelease: &release, ProgressBasis: localappkernel.PackageProgressBytes,
			BytesTotal: &total, Cancelable: true, DisplayName: resolved.DisplayName, TargetVersion: release.Version,
			TargetOS: resolved.Target.OS, TargetArch: resolved.Target.Arch,
		})
		return e
	})
	if err != nil {
		return localappkernel.PackageJob{}, err
	}
	coordinator.scheduleNext()
	return job, nil
}

// The rename commits an explicit withdrawal. Finish any interrupted deletion
// without touching published programs, including a reinstalled copy.
func (coordinator *Coordinator) recoverRemovedSharedPrograms(ctx context.Context) error {
	root, err := coordinator.packagesRoot.OpenRoot(packageReleaseDirectory)
	if err != nil {
		return err
	}
	defer func() { _ = root.Close() }()
	entries, err := fs.ReadDir(root.FS(), ".")
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if err := ctx.Err(); err != nil {
			return err
		}
		value, ok := strings.CutPrefix(entry.Name(), removedSharedProgramPrefix+"sha256-")
		if !ok || !entry.IsDir() {
			continue
		}
		if _, err := sharedProgramName("sha256:" + value); err != nil {
			continue
		}
		if err := root.RemoveAll(entry.Name()); err != nil {
			return fmt.Errorf("finish removing shared program: %w", err)
		}
	}
	return nil
}

func sharedProgramName(digest string) (string, error) {
	value, ok := strings.CutPrefix(digest, "sha256:")
	if !ok || len(value) != 64 || value != strings.ToLower(value) {
		return "", ErrInstallTarget
	}
	if _, err := hex.DecodeString(value); err != nil {
		return "", ErrInstallTarget
	}
	return "sha256-" + value, nil
}
