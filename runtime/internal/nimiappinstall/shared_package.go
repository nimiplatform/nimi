package nimiappinstall

import (
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"reflect"
	"strings"

	"github.com/nimiplatform/nimi/runtime/internal/jsonstrict"
	"github.com/nimiplatform/nimi/runtime/internal/localappkernel"
	"github.com/nimiplatform/nimi/runtime/internal/nimiapppackage"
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
		return coordinator.registry.RevalidateInstalled(ctx, selector)
	}
	return coordinator.registry.Revalidate(ctx, selector)
}

// @nimi-authority: rule.nimi.runtime.app-surface.r008
func (coordinator *Coordinator) StartRepair(ctx context.Context, handle string, requireStopped func(string) error) (localappkernel.PackageJob, error) {
	coordinator.operations.RLock()
	defer coordinator.operations.RUnlock()
	coordinator.launchMu.Lock()
	defer coordinator.launchMu.Unlock()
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
	if err := requireStopped(handle); err != nil {
		return localappkernel.PackageJob{}, err
	}
	selector, err := publicSelector(release.ReleaseRef)
	if err != nil {
		return localappkernel.PackageJob{}, err
	}
	resolved, err := coordinator.registry.RevalidateInstalled(ctx, selector)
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
	total := uint64(resolved.Target.Size)
	job, err := coordinator.lifecycle.Begin(ctx, localappkernel.BeginPackageJobInput{
		AppID: release.AppID, SourceClass: release.SourceClass, Kind: localappkernel.PackageJobRepair,
		TargetRef: release.ReleaseRef, PreviousRelease: &release, ProgressBasis: localappkernel.PackageProgressBytes,
		BytesTotal: &total, Cancelable: true, DisplayName: resolved.DisplayName, TargetVersion: release.Version,
		TargetOS: resolved.Target.OS, TargetArch: resolved.Target.Arch,
	})
	if err != nil {
		return localappkernel.PackageJob{}, err
	}
	coordinator.scheduleNext()
	return job, nil
}

// @nimi-authority: rule.nimi.runtime.app-surface.r045
func (coordinator *Coordinator) RemoveSharedPackage(ctx context.Context, handle, digest string, requireStopped func(string) error) error {
	coordinator.operations.Lock()
	defer coordinator.operations.Unlock()
	coordinator.launchMu.Lock()
	defer coordinator.launchMu.Unlock()
	if coordinator.isClosing() {
		return ErrInstallQuiescing
	}
	if (handle == "") == (digest == "") {
		return ErrInstallTarget
	}
	if handle != "" {
		binding, err := coordinator.resolveUninstall(ctx, handle)
		if err != nil {
			return err
		}
		digest = binding.release.PayloadRootDigest
		if binding.registration.ProjectRoot != coordinator.sharedReleasePath(digest) {
			return ErrInstallTarget
		}
	}
	name, err := sharedProgramName(digest)
	if err != nil {
		return err
	}
	releases, err := coordinator.lifecycle.ListCommittedReleases(ctx)
	if err != nil {
		return err
	}
	for _, release := range releases {
		if release.PayloadRootDigest != digest {
			continue
		}
		if err := requireStopped(release.RegistrationHandle); err != nil {
			return err
		}
		_, err := coordinator.lifecycle.GetActiveJob(ctx, release.AppID, release.SourceClass)
		if err == nil {
			return localappkernel.ErrPackageJobActive
		}
		if !errors.Is(err, localappkernel.ErrPackageJobNotFound) {
			return err
		}
	}
	coordinator.sharedPackagesMu.Lock()
	defer coordinator.sharedPackagesMu.Unlock()
	root, err := coordinator.packagesRoot.OpenRoot(packageReleaseDirectory)
	if err != nil {
		return err
	}
	defer root.Close()
	trash := removedSharedProgramPrefix + name
	if err := root.RemoveAll(trash); err != nil {
		return err
	}
	if err := root.Rename(name, trash); errors.Is(err, os.ErrNotExist) {
		return nil
	} else if err != nil {
		return fmt.Errorf("withdraw shared package: %w", err)
	}
	return root.RemoveAll(trash)
}

// The rename commits an explicit withdrawal. Finish any interrupted deletion
// without touching published programs, including a reinstalled copy.
func (coordinator *Coordinator) recoverRemovedSharedPrograms(ctx context.Context) error {
	root, err := coordinator.packagesRoot.OpenRoot(packageReleaseDirectory)
	if err != nil {
		return err
	}
	defer root.Close()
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

type SharedProgram struct{ Digest, DisplayName, Version, TargetID string }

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

// The directory name identifies bytes. Optional App metadata only labels the
// storage entry and is never used to admit, register, or launch a package.
func (coordinator *Coordinator) ListSharedPrograms(ctx context.Context) ([]SharedProgram, error) {
	coordinator.operations.RLock()
	defer coordinator.operations.RUnlock()
	if coordinator.isClosing() {
		return nil, ErrInstallQuiescing
	}
	root, err := coordinator.packagesRoot.OpenRoot(packageReleaseDirectory)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	entries, err := fs.ReadDir(root.FS(), ".")
	if err != nil {
		return nil, err
	}
	var programs []SharedProgram
	for _, entry := range entries {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		value, ok := strings.CutPrefix(entry.Name(), "sha256-")
		if !ok || !entry.IsDir() {
			continue
		}
		program := SharedProgram{Digest: "sha256:" + value}
		if _, err := sharedProgramName(program.Digest); err != nil {
			continue
		}
		directory, err := root.OpenRoot(entry.Name())
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return nil, err
		}
		info, statErr := directory.Lstat("app-info.json")
		if statErr == nil && info.Mode().IsRegular() && info.Size() <= nimiapppackage.MaxAppInfoBytes {
			if file, err := directory.Open("app-info.json"); err == nil {
				raw, err := io.ReadAll(io.LimitReader(file, nimiapppackage.MaxAppInfoBytes+1))
				file.Close()
				if err == nil && len(raw) <= nimiapppackage.MaxAppInfoBytes {
					if info, err := nimiapppackage.ParseAppInfo(raw); err == nil {
						program.DisplayName, program.Version, program.TargetID = info.DisplayName, info.Version, info.TargetID
					}
				}
			}
		}
		directory.Close()
		programs = append(programs, program)
	}
	return programs, nil
}
