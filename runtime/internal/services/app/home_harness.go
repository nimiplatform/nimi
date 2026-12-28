package app

import (
	"context"
	"fmt"
	"path/filepath"
	"slices"

	"github.com/nimiplatform/nimi/runtime/internal/localappkernel"
	"github.com/nimiplatform/nimi/runtime/internal/nimiappinstall"
	"github.com/nimiplatform/nimi/runtime/internal/protectedlocal"
)

const (
	HomeHarnessBindingSlot = "platform:home-harness"
	homeHarnessID          = "nimi.harness"
)

// The host slot is assigned by the product, never by a downloaded package.
func IsHomeHarness(reg localappkernel.Registration) bool {
	return reg.BindingSlot == HomeHarnessBindingSlot && reg.AppID == homeHarnessID &&
		reg.SourceClass == localappkernel.SourceClassVerified && reg.SourceRef == "platform-app:"+homeHarnessID &&
		reg.State == localappkernel.RegistrationStateActive && slices.Contains(reg.ActivatedDomains, "agent.body.pc")
}

// RegisterHomeHarness is called during Runtime composition. The local App Host
// and declaration belong to the same Home installation. Only the engine runs
// separately: it still needs the ordinary supervised launch, account and lease.
func (s *Service) RegisterHomeHarness(ctx context.Context, platformRoot, version string) error {
	carrier, err := s.resolveManagedWebCarrier(ctx)
	if err != nil {
		return fmt.Errorf("resolve Home application host: %w", err)
	}
	if !carrier.Valid() {
		return errFormalAppReleaseUnavailable
	}
	root := filepath.Join(platformRoot, "harness")
	manifest := filepath.Join(root, "nimi.app.yaml")
	var release FormalAppRelease
	if s.formalAppSourceDevelopment {
		release, _, err = readFormalAppManifest(root, manifest)
	} else {
		release, err = loadManifestFormalAppRelease(root, manifest, carrier.ExecutableDigest)
	}
	if err != nil {
		return fmt.Errorf("read Home Harness declaration: %w", err)
	}
	if release.AppID != homeHarnessID || !release.AcceptsPCWorkHandoff || !slices.Contains(release.Declaration, "agent.body.pc") {
		return errFormalAppReleaseUnavailable
	}
	var reg localappkernel.Registration
	if s.formalAppSourceDevelopment {
		s.installedAppRegistrationMu.Lock()
		reg, err = s.registerPlatformSourceLocked(ctx, homeHarnessID, HomeHarnessBindingSlot, release, carrier.ExecutableDigest)
		s.installedAppRegistrationMu.Unlock()
	} else {
		release.ExecutionProfileRef = protectedlocal.HomeHarnessExecutionProfile
		reg, err = s.registerPlatformRelease(ctx, homeHarnessID, HomeHarnessBindingSlot, release, carrier.ExecutableDigest)
	}
	if err != nil {
		return err
	}
	if !IsHomeHarness(reg) {
		return errFormalAppReleaseUnavailable
	}
	s.homeHarness = &nimiappinstall.InstalledLaunch{
		Registration: reg, DeclaredAISlotIDs: release.DeclaredAISlotIDs,
		Release: localappkernel.CommittedRelease{
			AppID: homeHarnessID, Version: version, RegistrationHandle: reg.RegistrationHandle,
			SourceClass: reg.SourceClass, ReleaseRef: reg.ImmutableLineageID, PayloadRootDigest: reg.PayloadRootDigest,
			ExecutionProfileRef: protectedlocal.HomeHarnessExecutionProfile,
		},
		RuntimeEntry: carrier.ExecutablePath, ExecutableDigest: carrier.ExecutableDigest,
		CarrierExecutablePath: carrier.ExecutablePath, CarrierExecutableDigest: carrier.ExecutableDigest,
		WorkingDirectory: filepath.Dir(carrier.ExecutablePath),
		Arguments:        append(slices.Clone(carrier.ArgumentsPrefix), "--nimi-home-harness"),
	}
	return nil
}

// Keep the signed product and the catalog as separate sources of executable
// identity. Both use the same process verifier, launch lease and revocation.
func (s *Service) withInstalledLaunch(ctx context.Context, handle string, prepare bool, use func(nimiappinstall.InstalledLaunch) error) error {
	if h := s.homeHarness; h != nil && handle == h.Registration.RegistrationHandle {
		reg, err := s.localAppKernel.Registrations().GetByHandle(ctx, handle)
		if err != nil || !IsHomeHarness(reg) || reg.RegisteredAppSubject != h.Registration.RegisteredAppSubject ||
			reg.SourceGeneration != h.Registration.SourceGeneration || reg.DeclarationGeneration != h.Registration.DeclarationGeneration {
			return installedLaunchMismatch()
		}
		return use(*h)
	}
	if s.appInstallCoordinator == nil {
		return installedLaunchUnavailable()
	}
	if prepare {
		return s.appInstallCoordinator.PrepareInstalledLaunch(ctx, handle, use)
	}
	return s.appInstallCoordinator.WithInstalledLaunch(ctx, handle, use)
}
