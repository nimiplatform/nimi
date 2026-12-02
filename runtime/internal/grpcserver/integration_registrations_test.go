package grpcserver

import (
	"context"
	"errors"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/localappkernel"
)

func TestIntegrationRegistrationDescriptionsDoNotRequireEligibilityOrHostBinding(t *testing.T) {
	ctx := context.Background()
	root := t.TempDir()
	path, err := localappkernel.CanonicalRegistrationDatabasePath(root)
	if err != nil {
		t.Fatal(err)
	}
	identity, err := localappkernel.ValidateVerifiedMacOSInteractiveUser(501, 42)
	if err != nil {
		t.Fatal(err)
	}
	open := func(host string) *localappkernel.Kernel {
		t.Helper()
		kernel, err := localappkernel.OpenSQLite(ctx, path, identity, localappkernel.Options{HostInstallID: host, DataRoot: root})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = kernel.Close() })
		return kernel
	}
	kernel := open("host-one")
	developmentInput := localappkernel.RegisterDevelopmentInput{
		AppID: "example.same", DisplayName: "Same App", SourceRef: "project:development",
		ProjectRoot: "/project/example", ManifestPath: "/project/example/nimi.app.yaml", ShellKind: 1,
		RawDeclaration: []string{"integration.consume"}, HostExecutableDigest: "host:development",
	}
	development, err := kernel.Registrations().RegisterDevelopment(ctx, developmentInput)
	if err != nil {
		t.Fatal(err)
	}
	installed, err := kernel.Registrations().RegisterInstalled(ctx, localappkernel.RegisterInstalledInput{
		AppID: "example.same", DisplayName: "Same App", SourceRef: "package:installed", SourceClass: localappkernel.SourceClassUserImported,
		ProjectRoot: "/installed/example", ManifestPath: "/installed/example/nimi.app.yaml", RawDeclaration: []string{"integration.consume"},
		ImmutableLineageID: "lineage:installed", ProvenanceRevision: 1, ExecutionProfileRef: "execution:installed",
		HostExecutableDigest: "host:installed", PayloadRootDigest: "payload:installed",
	})
	if err != nil {
		t.Fatal(err)
	}
	platform, err := kernel.Registrations().RegisterPlatformSourceDevelopment(ctx, localappkernel.RegisterPlatformSourceInput{
		BindingSlot: "platform:desktop", AppID: "nimi.desktop", DisplayName: "Home", ProjectRoot: "/source/desktop",
		ManifestPath: "/source/desktop/nimi.app.yaml", HostExecutableDigest: "host:desktop", RawDeclaration: []string{"integration.consume"},
	})
	if err != nil {
		t.Fatal(err)
	}
	nonConsumerInput := developmentInput
	nonConsumerInput.RawDeclaration = []string{"agent.work"}
	if _, err := kernel.Registrations().RegisterDevelopment(ctx, nonConsumerInput); err != nil {
		t.Fatal(err)
	}
	registry := integrationRegistrations{store: kernel.Registrations()}
	consumers, err := registry.Consumers(ctx)
	if err != nil || len(consumers) != 3 {
		t.Fatalf("eligible consumers: %v %v", consumers, err)
	}
	kinds := make(map[string]string)
	for _, consumer := range consumers {
		kinds[consumer.Subject] = consumer.SourceKind
	}
	if kinds[development.RegisteredAppSubject] != "development" || kinds[installed.RegisteredAppSubject] != "installed" || kinds[platform.RegisteredAppSubject] != "platform" {
		t.Fatalf("canonical source kinds were not distinguished: %v", kinds)
	}
	developmentInput.ExistingRegistrationHandle = development.RegistrationHandle
	developmentInput.DisplayName = "Renamed Development App"
	if _, err := kernel.Registrations().RegisterDevelopment(ctx, developmentInput); err != nil {
		t.Fatal(err)
	}
	if err := kernel.Registrations().Tombstone(ctx, development.RegistrationHandle); err != nil {
		t.Fatal(err)
	}
	consumers, err = registry.Consumers(ctx)
	if err != nil || len(consumers) != 2 {
		t.Fatalf("tombstone remained eligible: %v %v", consumers, err)
	}
	description, found, err := registry.DescribeConsumer(ctx, development.RegisteredAppSubject)
	if err != nil || !found || description.DisplayName != "Renamed Development App" || description.SourceKind != "development" {
		t.Fatalf("tombstone lost canonical display facts: %v %v %v", description, found, err)
	}
	if err := kernel.Close(); err != nil {
		t.Fatal(err)
	}
	otherHost := open("host-two")
	registry = integrationRegistrations{store: otherHost.Registrations()}
	consumers, err = registry.Consumers(ctx)
	if err != nil || len(consumers) != 0 {
		t.Fatalf("missing binding became eligible: %v %v", consumers, err)
	}
	for subject, kind := range kinds {
		description, found, err := registry.DescribeConsumer(ctx, subject)
		if err != nil || !found || description.SourceKind != kind {
			t.Fatalf("missing host binding hid display facts: %v %v %v", description, found, err)
		}
		if _, err := otherHost.Registrations().GetBySubject(ctx, subject); !errors.Is(err, localappkernel.ErrRegistrationUnavailable) {
			t.Fatalf("display lookup restored an authorizing binding: %v", err)
		}
	}
	if _, found, err := registry.DescribeConsumer(ctx, "missing-canonical-subject"); err != nil || found {
		t.Fatalf("unknown subject produced display metadata: found=%v err=%v", found, err)
	}
}

func TestRemoteIntegrationConsumerRequiresCurrentVerifiedPeer(t *testing.T) {
	ctx := context.Background()
	root := t.TempDir()
	dbPath, err := localappkernel.CanonicalRegistrationDatabasePath(root)
	if err != nil {
		t.Fatal(err)
	}
	identity, err := localappkernel.ValidateVerifiedMacOSInteractiveUser(501, 42)
	if err != nil {
		t.Fatal(err)
	}
	kernel, err := localappkernel.OpenSQLite(ctx, dbPath, identity, localappkernel.Options{HostInstallID: "remote-consumer", DataRoot: root})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := kernel.Close(); err != nil {
			t.Error(err)
		}
	})
	registered, err := kernel.Registrations().RegisterRemote(ctx, localappkernel.RegisterRemoteInput{
		AppID: "example.remote", DisplayName: "Remote search", RealmEnvironmentID: "test", ClientID: "remote.search",
		Origin: "https://search.example", RedirectURI: "https://search.example/", Role: "app", SourceRevision: 1,
		RawDeclaration: []string{"integration.consume"},
	})
	if err != nil {
		t.Fatal(err)
	}
	live := false
	registry := integrationRegistrations{store: kernel.Registrations(), remoteSubjectLive: func(_ context.Context, subject string) bool {
		return live && subject == registered.RegisteredAppSubject
	}}
	for _, expected := range []bool{false, true, false} {
		live = expected
		consumers, err := registry.Consumers(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if !expected && len(consumers) != 0 {
			t.Fatal("unverified remote consumer became eligible")
		}
		if expected && (len(consumers) != 1 || consumers[0].SourceKind != "remote" || consumers[0].Subject != registered.RegisteredAppSubject) {
			t.Fatalf("verified remote subject was lost or presented as native: %v", consumers)
		}
	}
	description, found, err := registry.DescribeConsumer(ctx, registered.RegisteredAppSubject)
	if err != nil || !found || description.SourceKind != "remote" {
		t.Fatalf("offline remote display facts lost: %v %v", description, err)
	}
}

func TestLocalDevelopmentWebIntegrationConsumerRequiresLiveDevPeer(t *testing.T) {
	ctx := context.Background()
	root := t.TempDir()
	dbPath, err := localappkernel.CanonicalRegistrationDatabasePath(root)
	if err != nil {
		t.Fatal(err)
	}
	identity, err := localappkernel.ValidateVerifiedMacOSInteractiveUser(501, 42)
	if err != nil {
		t.Fatal(err)
	}
	kernel, err := localappkernel.OpenSQLite(ctx, dbPath, identity, localappkernel.Options{HostInstallID: "web-dev-consumer", DataRoot: root})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := kernel.Close(); err != nil {
			t.Error(err)
		}
	})
	electronDev, err := kernel.Registrations().RegisterDevelopment(ctx, localappkernel.RegisterDevelopmentInput{
		AppID: "example.tier3", DisplayName: "Tier3 App", SourceRef: "project:tier3",
		ProjectRoot: "/project/tier3", ManifestPath: "/project/tier3/nimi.app.yaml",
		ShellKind:      int32(runtimev1.LocalDevelopmentShellKind_LOCAL_DEVELOPMENT_SHELL_KIND_ELECTRON),
		RawDeclaration: []string{"integration.consume"}, HostExecutableDigest: "host:electron",
	})
	if err != nil {
		t.Fatal(err)
	}
	webDev, err := kernel.Registrations().RegisterDevelopment(ctx, localappkernel.RegisterDevelopmentInput{
		AppID: "example.tier3", DisplayName: "Tier3 App", SourceRef: "project:tier3",
		ProjectRoot: "/project/tier3", ManifestPath: "/project/tier3/nimi.app.yaml",
		ShellKind:      int32(runtimev1.LocalDevelopmentShellKind_LOCAL_DEVELOPMENT_SHELL_KIND_WEB),
		RawDeclaration: []string{"integration.consume"}, HostExecutableDigest: "web-dev-manifest:abc123",
	})
	if err != nil {
		t.Fatal(err)
	}
	webPeerLive := false
	registry := integrationRegistrations{
		store: kernel.Registrations(),
		remoteSubjectLive: func(_ context.Context, subject string) bool {
			return webPeerLive && subject == webDev.RegisteredAppSubject
		},
	}

	// Offline Web dev registration must not appear; Electron dev registration remains eligible.
	consumers, err := registry.Consumers(ctx)
	if err != nil || len(consumers) != 1 || consumers[0].Subject != electronDev.RegisteredAppSubject {
		t.Fatalf("expected only electron dev consumer while web peer offline, got %v err=%v", consumers, err)
	}

	// Active DevLocal Web peer includes the Web dev subject alongside Electron.
	webPeerLive = true
	consumers, err = registry.Consumers(ctx)
	if err != nil || len(consumers) != 2 {
		t.Fatalf("expected both electron and live web dev consumers, got %v err=%v", consumers, err)
	}
	for _, c := range consumers {
		switch c.Subject {
		case webDev.RegisteredAppSubject:
			if c.DevelopmentShell != runtimev1.LocalDevelopmentShellKind_LOCAL_DEVELOPMENT_SHELL_KIND_WEB {
				t.Fatal("Web subject lost its registered shell")
			}
		case electronDev.RegisteredAppSubject:
			if c.DevelopmentShell != runtimev1.LocalDevelopmentShellKind_LOCAL_DEVELOPMENT_SHELL_KIND_ELECTRON {
				t.Fatal("Electron subject lost its registered shell")
			}
		default:
			t.Fatal("unexpected consumer subject")
		}
	}
	foundWeb := false
	for _, consumer := range consumers {
		if consumer.Subject == webDev.RegisteredAppSubject {
			if consumer.SourceKind != "development" || consumer.AppID != "example.tier3" {
				t.Fatalf("unexpected web dev consumer metadata: %v", consumer)
			}
			foundWeb = true
		}
	}
	if !foundWeb {
		t.Fatalf("live web dev consumer missing: %v", consumers)
	}

	// Stopping Web peer removes Web consumer while keeping Electron alive.
	webPeerLive = false
	consumers, err = registry.Consumers(ctx)
	if err != nil || len(consumers) != 1 || consumers[0].Subject != electronDev.RegisteredAppSubject {
		t.Fatalf("stopping web peer did not leave only electron consumer: %v err=%v", consumers, err)
	}
}
