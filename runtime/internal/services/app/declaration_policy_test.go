package app

import (
	"context"
	"crypto/rand"
	"os"
	"path/filepath"
	"slices"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/localappkernel"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
)

func openDeclarationPolicyTestKernel(t *testing.T) *localappkernel.Kernel {
	t.Helper()
	identity, err := localappkernel.ValidateVerifiedMacOSInteractiveUser(501, 88)
	if err != nil {
		t.Fatal(err)
	}
	dataRoot := t.TempDir()
	dbPath, err := localappkernel.CanonicalRegistrationDatabasePath(dataRoot)
	if err != nil {
		t.Fatal(err)
	}
	kernel, err := localappkernel.OpenSQLite(context.Background(), dbPath, identity, localappkernel.Options{
		Random:        rand.Reader,
		HostInstallID: "decl-policy-host",
		DataRoot:      dataRoot,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = kernel.Close() })
	return kernel
}

func TestSlotMinimumRoutePolicyDoesNotFallThroughAcrossInstalls(t *testing.T) {
	ctx := context.Background()
	kernel := openDeclarationPolicyTestKernel(t)
	svc := New(nil, WithLocalAppKernel(kernel))

	const appID = "publisher.multi-install"

	// Install A: declares only "main" (NOT local_only), does NOT declare "private".
	rootA := t.TempDir()
	manifestA := filepath.Join(rootA, "nimi.app.yaml")
	if err := os.WriteFile(manifestA, []byte(
		"schema_version: 2\n"+
			"app_id: "+appID+"\n"+
			"locales:\n  en:\n    display_name: Multi A\n"+
			"app_access: [runtime.consume]\n"+
			"ai_slots:\n"+
			"  - slot_id: main\n"+
			"    capability_contract: text.generate\n"+
			"    allowed_routes: [local, cloud]\n",
	), 0o600); err != nil {
		t.Fatal(err)
	}
	regA, err := kernel.Registrations().RegisterDevelopment(ctx, localappkernel.RegisterDevelopmentInput{
		AppID: appID, DisplayName: "Multi A", SourceRef: "local:a",
		ProjectRoot: rootA, ManifestPath: manifestA, ShellKind: 1,
		RawDeclaration: []string{"runtime.consume"}, HostExecutableDigest: "sha256:aaa",
	})
	if err != nil {
		t.Fatal(err)
	}

	// Install B (same appID): declares "main" and "private" as local_only: true.
	rootB := t.TempDir()
	manifestB := filepath.Join(rootB, "nimi.app.yaml")
	if err := os.WriteFile(manifestB, []byte(
		"schema_version: 2\n"+
			"app_id: "+appID+"\n"+
			"locales:\n  en:\n    display_name: Multi B\n"+
			"app_access: [runtime.consume]\n"+
			"ai_slots:\n"+
			"  - slot_id: main\n"+
			"    capability_contract: text.generate\n"+
			"    local_only: true\n"+
			"    allowed_routes: [local]\n"+
			"  - slot_id: private\n"+
			"    capability_contract: text.generate\n"+
			"    local_only: true\n"+
			"    allowed_routes: [local]\n",
	), 0o600); err != nil {
		t.Fatal(err)
	}
	regB, err := kernel.Registrations().RegisterDevelopment(ctx, localappkernel.RegisterDevelopmentInput{
		AppID: appID, DisplayName: "Multi B", SourceRef: "local:b",
		ProjectRoot: rootB, ManifestPath: manifestB, ShellKind: 1,
		RawDeclaration: []string{"runtime.consume"}, HostExecutableDigest: "sha256:bbb",
	})
	if err != nil {
		t.Fatal(err)
	}

	// Install C (same appID): unreadable/missing manifest on disk.
	rootC := t.TempDir()
	regC, err := kernel.Registrations().RegisterDevelopment(ctx, localappkernel.RegisterDevelopmentInput{
		AppID: appID, DisplayName: "Multi C", SourceRef: "local:c",
		ProjectRoot: rootC, ManifestPath: filepath.Join(rootC, "missing-nimi.app.yaml"), ShellKind: 1,
		RawDeclaration: []string{"runtime.consume"}, HostExecutableDigest: "sha256:ccc",
	})
	if err != nil {
		t.Fatal(err)
	}

	ctxFor := func(subject string) context.Context {
		return accountservice.ContextWithAuthorizedLocalAppDecision(ctx, accountservice.LocalAppCallerDecision{
			AccountID:            "acct-1",
			RealmEnvironmentID:   "realm-1",
			AppID:                appID,
			RegisteredAppSubject: subject,
		})
	}

	// Install A querying undeclared slot "private" MUST NOT inherit LOCAL_ONLY from Install B.
	if got := svc.SlotMinimumRoutePolicy(ctxFor(regA.RegisteredAppSubject), appID, "private"); got != runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_UNSPECIFIED {
		t.Fatalf("install A undeclared slot inherited policy from install B: got %v, want UNSPECIFIED", got)
	}
	// Install A querying its own non-local-only "main" returns UNSPECIFIED.
	if got := svc.SlotMinimumRoutePolicy(ctxFor(regA.RegisteredAppSubject), appID, "main"); got != runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_UNSPECIFIED {
		t.Fatalf("install A main slot policy = %v, want UNSPECIFIED", got)
	}
	// Install C with unreadable manifest MUST NOT fall through to Install B.
	if got := svc.SlotMinimumRoutePolicy(ctxFor(regC.RegisteredAppSubject), appID, "private"); got != runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_UNSPECIFIED {
		t.Fatalf("install C unreadable manifest inherited policy from install B: got %v, want UNSPECIFIED", got)
	}
	// Install B resolves its own LOCAL_ONLY slots strictly.
	if got := svc.SlotMinimumRoutePolicy(ctxFor(regB.RegisteredAppSubject), appID, "private"); got != runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY {
		t.Fatalf("install B private slot policy = %v, want LOCAL_ONLY", got)
	}
	if got := svc.SlotMinimumRoutePolicy(ctxFor(regB.RegisteredAppSubject), appID, "main"); got != runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY {
		t.Fatalf("install B main slot policy = %v, want LOCAL_ONLY", got)
	}
}

func TestDeclaredTunnelRoutesMergesSamePathHTTPAndWebSocket(t *testing.T) {
	ctx := context.Background()
	kernel := openDeclarationPolicyTestKernel(t)
	svc := New(nil, WithLocalAppKernel(kernel))

	root := t.TempDir()
	manifest := filepath.Join(root, "nimi.app.yaml")
	if err := os.WriteFile(manifest, []byte(
		"schema_version: 2\n"+
			"app_id: publisher.tunnel-merge\n"+
			"locales:\n  en:\n    display_name: Tunnel Merge\n"+
			"app_access: [runtime.consume, remote.tunnel]\n"+
			"remote_access:\n"+
			"  mode: pc-app-tunnel\n"+
			"  routes:\n"+
			"    - path: /api/events\n"+
			"      methods: [GET]\n"+
			"      kind: http\n"+
			"    - path: /api/events\n"+
			"      kind: websocket\n",
	), 0o600); err != nil {
		t.Fatal(err)
	}
	reg, err := kernel.Registrations().RegisterDevelopment(ctx, localappkernel.RegisterDevelopmentInput{
		AppID: "publisher.tunnel-merge", DisplayName: "Tunnel Merge", SourceRef: "local:tunnel-merge",
		ProjectRoot: root, ManifestPath: manifest, ShellKind: 1,
		RawDeclaration: []string{"runtime.consume", "remote.tunnel"}, HostExecutableDigest: "sha256:ddd",
	})
	if err != nil {
		t.Fatal(err)
	}

	routes, err := svc.DeclaredTunnelRoutes(ctx, reg.RegistrationHandle)
	if err != nil {
		t.Fatalf("DeclaredTunnelRoutes: %v", err)
	}
	if len(routes) != 1 || routes[0].GetPath() != "/api/events" || !slices.Equal(routes[0].GetMethods(), []string{"GET"}) || !routes[0].GetWebsocket() {
		t.Fatalf("merged DeclaredTunnelRoutes = %+v, want single merged GET+WS rule", routes)
	}

	// Mode "direct" returns nil routes cleanly.
	directRoot := t.TempDir()
	directManifest := filepath.Join(directRoot, "nimi.app.yaml")
	if err := os.WriteFile(directManifest, []byte(
		"schema_version: 2\n"+
			"app_id: publisher.direct-only\n"+
			"locales:\n  en:\n    display_name: Direct Only\n"+
			"app_access: [runtime.consume]\n"+
			"remote_access:\n"+
			"  mode: direct\n",
	), 0o600); err != nil {
		t.Fatal(err)
	}
	directReg, err := kernel.Registrations().RegisterDevelopment(ctx, localappkernel.RegisterDevelopmentInput{
		AppID: "publisher.direct-only", DisplayName: "Direct Only", SourceRef: "local:direct-only",
		ProjectRoot: directRoot, ManifestPath: directManifest, ShellKind: 1,
		RawDeclaration: []string{"runtime.consume"}, HostExecutableDigest: "sha256:eee",
	})
	if err != nil {
		t.Fatal(err)
	}
	directRoutes, err := svc.DeclaredTunnelRoutes(ctx, directReg.RegistrationHandle)
	if err != nil || len(directRoutes) != 0 {
		t.Fatalf("direct mode DeclaredTunnelRoutes = %+v, err=%v; want nil", directRoutes, err)
	}
}
