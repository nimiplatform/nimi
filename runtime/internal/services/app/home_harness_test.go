package app

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/protectedlocal"
)

func TestHomeHarnessIsAvailableWithoutPackageInstall(t *testing.T) {
	for _, source := range []bool{false, true} {
		t.Run(map[bool]string{false: "product", true: "source"}[source], func(t *testing.T) {
			ctx, _ := runAccessDesktop(t, 17)
			root := t.TempDir()
			raw, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "apps", "harness", "nimi.app.yaml"))
			if err != nil {
				t.Fatal(err)
			}
			if err = os.Mkdir(filepath.Join(root, "harness"), 0700); err != nil {
				t.Fatal(err)
			}
			if err = os.WriteFile(filepath.Join(root, "harness", "nimi.app.yaml"), raw, 0600); err != nil {
				t.Fatal(err)
			}
			kernel := openDeclarationPolicyTestKernel(t)
			launches, err := protectedlocal.NewLocalAppLaunchRegistry(localAppSessionTestIdentifier(0x81))
			if err != nil {
				t.Fatal(err)
			}
			host := protectedlocal.ManagedWebCarrier{ExecutablePath: filepath.Join(root, "NimiAppHost.exe"), ExecutableDigest: localAppSessionTestIdentifier(0x89)}
			if source {
				host.ArgumentsPrefix = []string{filepath.Join(root, "managed-web-carrier.js")}
			}
			service := New(nil, WithLocalAppKernel(kernel),
				WithLocalDevelopmentAuthority(nil, launches, nil, nil),
				WithRuntimeAccountProjectionProvider(newLocalAppSessionTestAccount("user", "realm")),
				WithManagedWebCarrierResolver(protectedlocal.ManagedWebCarrierResolverFunc(func(context.Context) (protectedlocal.ManagedWebCarrier, error) { return host, nil })))
			service.formalAppSourceDevelopment = source
			if err := service.RegisterHomeHarness(ctx, root, "1.0.0"); err != nil {
				t.Fatal(err)
			}
			reg, err := kernel.Registrations().GetActiveByBindingSlot(ctx, HomeHarnessBindingSlot)
			if err != nil || !IsHomeHarness(reg) || reg.IsPlatformSourceDevelopment() != source {
				t.Fatalf("registration: %v %v", reg, err)
			}
			// Replace the installed host, leaving its declaration untouched.
			if !source {
				host.ExecutableDigest = localAppSessionTestIdentifier(0x90)
			}
			if err := service.RegisterHomeHarness(ctx, root, "1.0.1"); err != nil {
				t.Fatal(err)
			}
			updated, err := kernel.Registrations().GetByHandle(ctx, reg.RegistrationHandle)
			if err != nil || updated.RegisteredAppSubject != reg.RegisteredAppSubject ||
				(!source && updated.SourceGeneration <= reg.SourceGeneration) {
				t.Fatalf("updated host lost recipient or failed to advance: %v %v", updated, err)
			}
			launch, err := service.PrepareInstalledAppLaunch(ctx, &runtimev1.PrepareInstalledAppLaunchRequest{LaunchSelector: []byte(reg.RegistrationHandle)})
			if err != nil {
				t.Fatal(err)
			}
			if launch.AppId != homeHarnessID || launch.ExecutablePath != host.ExecutablePath || launch.WorkingDirectory != root ||
				launch.ExecutionProfileRef != protectedlocal.HomeHarnessExecutionProfile ||
				!slices.Equal(launch.Arguments, append(host.ArgumentsPrefix, "--nimi-home-harness")) ||
				!slices.Equal(launch.DeclaredAiSlotIds, []string{"transcription"}) {
				t.Fatalf("wrong product launch: %v", launch)
			}
			if lease := service.installedLaunch(launch.LaunchId); lease == nil || lease.policy.TrustClass != protectedlocal.LocalAppTrustBuiltIn || lease.verified.Registration.RegisteredAppSubject != reg.RegisteredAppSubject {
				t.Fatal("launch must stay bound to the product registration")
			}
		})
	}
}
