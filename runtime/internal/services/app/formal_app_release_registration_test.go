package app

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/nimiplatform/nimi/runtime/internal/localappkernel"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	"github.com/nimiplatform/nimi/runtime/internal/protectedlocal"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
)

type formalAppReleaseResolverFunc func(context.Context, string) (FormalAppRelease, error)

const formalReleaseTestBindingSlot = "formal_release_test_v1"

func (resolve formalAppReleaseResolverFunc) ResolveFormalAppRelease(ctx context.Context, appID string) (FormalAppRelease, error) {
	return resolve(ctx, appID)
}

func TestFormalAppReleaseRegistrationUsesCanonicalDeclarationInput(t *testing.T) {
	ctx := context.Background()
	identity, err := localappkernel.ValidateVerifiedMacOSInteractiveUser(501, 77)
	if err != nil {
		t.Fatal(err)
	}
	dataRoot := t.TempDir()
	databasePath, err := localappkernel.CanonicalRegistrationDatabasePath(dataRoot)
	if err != nil {
		t.Fatal(err)
	}
	kernel, err := localappkernel.OpenSQLite(ctx, databasePath, identity, localappkernel.Options{
		Random: bytes.NewReader(bytes.Repeat([]byte{0x91}, 1024)), HostInstallID: "formal-release-host", DataRoot: dataRoot,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = kernel.Close() })
	release := FormalAppRelease{
		AppID: "nimi.desktop", DisplayName: "Nimi Desktop", SourceRef: "platform-release:nimi.desktop:1",
		InstallRoot: "C:/Program Files/Nimi", ManifestRef: "platform-release-manifest:nimi.desktop:1",
		Declaration:        []string{"runtime.consume", "agent.local", "future.inert"},
		ImmutableLineageID: "lineage:desktop:1", ProvenanceAttestationRefs: []string{"attestation:desktop:1"},
		ProvenanceRevision: 1, ExecutionProfileRef: "execution:desktop", PayloadRootDigest: "release-payload-digest:desktop:1",
	}
	resolverCalls := 0
	account := newLocalAppSessionTestAccount("account-formal-release", "realm-formal-release")
	service := New(nil,
		WithLocalAppKernel(kernel),
		WithRuntimeAccountProjectionProvider(account),
		WithLocalAppSessionRuntime(bytes.NewReader(sessionTestEntropy()), time.Minute),
		WithFormalAppReleaseResolver(formalAppReleaseResolverFunc(func(_ context.Context, appID string) (FormalAppRelease, error) {
			resolverCalls++
			if appID != release.AppID {
				t.Fatalf("resolved app id = %q", appID)
			}
			return release, nil
		})),
	)
	process := protectedlocal.ProcessTuple{
		OS: protectedlocal.OSWindows, PID: 5101, CreationMarker: "formal-release-start",
		OSLoginSession: "interactive-login", SecurityPrincipal: "interactive-user",
		CanonicalExecutableIdentity: "formal-release-executable",
		ExecutableDigest:            localAppSessionTestIdentifier(0x92),
		ExecutableTrustSetID:        "formal-release",
	}
	registration, err := service.registerFormalAppRelease(ctx, release.AppID, formalReleaseTestBindingSlot, process)
	if err != nil {
		t.Fatal(err)
	}
	if resolverCalls != 1 || registration.AppID != release.AppID || registration.SourceRef != release.SourceRef ||
		registration.ImmutableLineageID != release.ImmutableLineageID ||
		!sameStrings(registration.ProvenanceAttestationRefs, release.ProvenanceAttestationRefs) ||
		registration.ProvenanceRevision != release.ProvenanceRevision || registration.ExecutionProfileRef != release.ExecutionProfileRef ||
		registration.PayloadRootDigest != release.PayloadRootDigest ||
		registration.RegisteredAppSubject == "" || registration.DeclarationGeneration != 1 ||
		!containsAll(registration.ActivatedDomains, "runtime.consume", "agent.local") ||
		containsAll(registration.ActivatedDomains, "future.inert") {
		t.Fatalf("formal App registration = %+v calls=%d", registration, resolverCalls)
	}
	if registration.HostExecutableDigest != protectedExecutableDigestRef(process.ExecutableDigest) {
		t.Fatalf("host witness digest = %q", registration.HostExecutableDigest)
	}
	ownerDone := make(chan struct{})
	connection, err := protectedlocal.EstablishInstalledAppConnection(
		registration.RegistrationHandle,
		protectedlocal.LocalAppTrustBuiltIn,
		localAppSessionTestIdentifier(0x95),
		localAppSessionTestIdentifier(0x96),
		process,
		ownerDone,
	)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(connection.Revoke)
	localCtx := protectedlocal.ContextWithLocalAppConnection(ctx, connection)
	if _, err := service.OpenLocalAppSessionProjection(localCtx); err != nil {
		t.Fatal(err)
	}
	authorized, err := service.AuthorizeLocalAppIngress(localCtx, localappop.IngressAgentReferenceList)
	if err != nil {
		t.Fatal(err)
	}
	decision, ok := accountservice.AuthorizedLocalAppDecisionFromContext(authorized)
	if !ok || decision.AppID != release.AppID || decision.RegisteredAppSubject != registration.RegisteredAppSubject ||
		decision.OperationCapability != "agent.local" || decision.SessionID == (protectedlocal.Identifier{}) ||
		strings.HasPrefix(decision.RegisteredAppSubject, "protected-product:") {
		t.Fatalf("formal App authorization = %+v ok=%v", decision, ok)
	}

	release.ImmutableLineageID = "lineage:desktop:2"
	release.ProvenanceAttestationRefs = []string{"attestation:desktop:2"}
	release.ProvenanceRevision = 2
	nextProcess := process
	nextProcess.ExecutableDigest = localAppSessionTestIdentifier(0x97)
	updated, err := service.registerFormalAppRelease(ctx, release.AppID, formalReleaseTestBindingSlot, nextProcess)
	if err != nil {
		t.Fatal(err)
	}
	if updated.RegistrationHandle != registration.RegistrationHandle || updated.SourceGeneration <= registration.SourceGeneration {
		t.Fatalf("updated formal App registration = %+v, prior = %+v", updated, registration)
	}
	if _, err := service.RenewLocalAppSessionProjection(localCtx); err == nil {
		t.Fatal("old installed executable renewed after the canonical release witness changed")
	}
}

func TestFormalAppReleaseRegistrationFailsClosedWithoutCanonicalInput(t *testing.T) {
	ctx := context.Background()
	identity, err := localappkernel.ValidateVerifiedMacOSInteractiveUser(501, 78)
	if err != nil {
		t.Fatal(err)
	}
	dataRoot := t.TempDir()
	databasePath, err := localappkernel.CanonicalRegistrationDatabasePath(dataRoot)
	if err != nil {
		t.Fatal(err)
	}
	kernel, err := localappkernel.OpenSQLite(ctx, databasePath, identity, localappkernel.Options{
		Random: bytes.NewReader(bytes.Repeat([]byte{0x93}, 1024)), HostInstallID: "formal-release-missing-host", DataRoot: dataRoot,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = kernel.Close() })
	process := protectedlocal.ProcessTuple{ExecutableDigest: localAppSessionTestIdentifier(0x94)}
	if _, err := New(nil, WithLocalAppKernel(kernel)).registerFormalAppRelease(ctx, "nimi.zhiyu", formalReleaseTestBindingSlot, process); !errors.Is(err, errFormalAppReleaseUnavailable) {
		t.Fatalf("missing resolver error = %v", err)
	}
	service := New(nil,
		WithLocalAppKernel(kernel),
		WithFormalAppReleaseResolver(formalAppReleaseResolverFunc(func(context.Context, string) (FormalAppRelease, error) {
			return FormalAppRelease{AppID: "nimi.desktop"}, nil
		})),
	)
	if _, err := service.registerFormalAppRelease(ctx, "nimi.zhiyu", formalReleaseTestBindingSlot, process); !errors.Is(err, errFormalAppReleaseUnavailable) {
		t.Fatalf("mismatched canonical input error = %v", err)
	}
	if _, err := kernel.Registrations().GetActiveByBindingSlot(ctx, formalReleaseTestBindingSlot); !errors.Is(err, localappkernel.ErrNotFound) {
		t.Fatalf("unexpected registration after failed canonical input: %v", err)
	}
}

func TestReinstalledHomeUsesCurrentProductDigestWithUnchangedManifest(t *testing.T) {
	ctx := context.Background()
	root, _ := sourcePlatformFixture(t)
	user, err := localappkernel.ValidateVerifiedWindowsInteractiveUserSID("S-1-5-21-100-200-300-1001")
	if err != nil {
		t.Fatal(err)
	}
	data := t.TempDir()
	db, err := localappkernel.CanonicalRegistrationDatabasePath(data)
	if err != nil {
		t.Fatal(err)
	}
	kernel, err := localappkernel.OpenSQLite(ctx, db, user, localappkernel.Options{HostInstallID: "windows-reinstall", DataRoot: data})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = kernel.Close() })
	const slot = protectedlocal.DesktopAccountProductProfileID
	old, next := localAppSessionTestIdentifier(0x81), localAppSessionTestIdentifier(0x82)
	register := func(admitted, observed protectedlocal.Identifier) (localappkernel.Registration, error) {
		t.Helper()
		resolver, err := NewManifestFormalAppReleaseResolver(root, admitted)
		if err != nil {
			t.Fatal(err)
		}
		service := New(nil, WithLocalAppKernel(kernel), WithFormalAppReleaseResolver(resolver))
		process := protectedlocal.ProcessTuple{OS: protectedlocal.OSWindows, ExecutableDigest: observed}
		return service.registerFormalAppRelease(ctx, "nimi.desktop", slot, process)
	}
	// Start with the persisted manifest-only registration from the earlier installation.
	first, err := register(protectedlocal.Identifier{}, old)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := register(protectedlocal.Identifier{}, next); !errors.Is(err, errLocalDevelopmentSessionRevoked) {
		t.Fatalf("changed executable without product evidence: %v", err)
	}
	for _, digest := range []protectedlocal.Identifier{next, localAppSessionTestIdentifier(0x83)} {
		if _, err := register(digest, old); !errors.Is(err, errLocalDevelopmentSessionRevoked) {
			t.Fatalf("stale process registered for a new product: %v", err)
		}
		updated, err := register(digest, digest)
		if err != nil {
			t.Fatal(err)
		}
		if updated.RegisteredAppSubject != first.RegisteredAppSubject || updated.RegistrationHandle != first.RegistrationHandle ||
			updated.DeclarationGeneration != first.DeclarationGeneration || updated.SourceGeneration != first.SourceGeneration+1 ||
			updated.HostExecutableDigest != protectedlocal.ExecutableDigestRef(digest) {
			t.Fatal("reinstall did not rotate just the source on the existing registration")
		}
		if _, err := register(digest, old); !errors.Is(err, errLocalDevelopmentSessionRevoked) {
			t.Fatalf("old process rewrote the new registration: %v", err)
		}
		again, err := register(digest, digest)
		if err != nil || again.SourceGeneration != updated.SourceGeneration {
			t.Fatalf("reconnecting rotated the unchanged installation: %v", err)
		}
		first, old = updated, digest
	}
}

func TestManifestFormalAppReleaseResolverUsesManifestDeclarationAndPayload(t *testing.T) {
	root := t.TempDir()
	for _, fixture := range []struct {
		directory string
		manifest  string
	}{
		{directory: "desktop", manifest: "schema_version: 2\napp_id: nimi.desktop\ndisplay_name: Nimi Desktop\napp_access:\n  - runtime.consume\n  - agent.local\n"},
		{directory: "zhiyu", manifest: "schema_version: 2\napp_id: nimi.zhiyu\ndisplay_name: Zhiyu\napp_access:\n  - agent.local\n  - agent.configure\n"},
	} {
		releaseRoot := filepath.Join(root, fixture.directory)
		if err := os.MkdirAll(releaseRoot, 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(releaseRoot, "nimi.app.yaml"), []byte(fixture.manifest), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(releaseRoot, "payload.txt"), []byte(fixture.directory), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	resolver, err := NewManifestFormalAppReleaseResolver(root, protectedlocal.Identifier{})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := resolver.ResolveFormalAppRelease(t.Context(), "nimi.zhiyu"); !errors.Is(err, errFormalAppReleaseUnavailable) {
		t.Fatalf("retired preinstall admitted by Home: %v", err)
	}
	release, err := resolver.ResolveFormalAppRelease(context.Background(), "nimi.desktop")
	if err != nil {
		t.Fatal(err)
	}
	if release.AppID != "nimi.desktop" || release.DisplayName != "Nimi Desktop" ||
		release.SourceRef != "platform-app:nimi.desktop" ||
		!containsAll(release.Declaration, "runtime.consume", "agent.local") ||
		strings.TrimSpace(release.ImmutableLineageID) == "" || len(release.ProvenanceAttestationRefs) == 0 ||
		release.ProvenanceRevision == 0 || strings.TrimSpace(release.ExecutionProfileRef) == "" || strings.TrimSpace(release.PayloadRootDigest) == "" ||
		filepath.Base(release.ManifestRef) != "nimi.app.yaml" || filepath.Base(release.InstallRoot) != "desktop" {
		t.Fatalf("formal manifest release = %+v", release)
	}
	release.Declaration[0] = "mutated"
	again, err := resolver.ResolveFormalAppRelease(context.Background(), "nimi.desktop")
	if err != nil {
		t.Fatal(err)
	}
	if again.Declaration[0] != "runtime.consume" {
		t.Fatalf("resolver leaked mutable declaration: %+v", again.Declaration)
	}
	if _, err := resolver.ResolveFormalAppRelease(context.Background(), "nimi.missing"); !errors.Is(err, errFormalAppReleaseUnavailable) {
		t.Fatalf("missing formal release error = %v", err)
	}
}

func TestManifestFormalAppReleaseResolverAcceptsShippedDesktop(t *testing.T) {
	root := t.TempDir()
	raw, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "apps", "desktop", "nimi.app.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(root, "desktop"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "desktop", "nimi.app.yaml"), raw, 0o600); err != nil {
		t.Fatal(err)
	}
	resolver, err := NewManifestFormalAppReleaseResolver(root, protectedlocal.Identifier{})
	if err != nil {
		t.Fatal(err)
	}
	release, err := resolver.ResolveFormalAppRelease(t.Context(), "nimi.desktop")
	if err != nil || !containsAll(release.Declaration, "agent.local", "agent.configure", "realm.data", "runtime.consume") {
		t.Fatalf("shipped Desktop release = %+v, %v", release, err)
	}
}

func TestManifestFormalAppReleaseResolverRejectsSwappedOrLegacyDeclaration(t *testing.T) {
	for name, manifest := range map[string]string{
		"other_app":      "schema_version: 2\napp_id: nimi.zhiyu\ndisplay_name: Zhiyu\napp_access: [agent.local]\n",
		"legacy":         "schema_version: 2\napp_id: nimi.desktop\ndisplay_name: Desktop\npermissions: [agent.local]\napp_access: [agent.local]\n",
		"missing_schema": "app_id: nimi.desktop\ndisplay_name: Desktop\napp_access: [agent.local]\n",
	} {
		t.Run(name, func(t *testing.T) {
			root, path := sourcePlatformFixture(t)
			if err := os.WriteFile(path, []byte(manifest), 0o600); err != nil {
				t.Fatal(err)
			}
			if _, err := NewManifestFormalAppReleaseResolver(root, protectedlocal.Identifier{}); err == nil {
				t.Fatal("invalid formal release root was admitted")
			}
		})
	}
}
