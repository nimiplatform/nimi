package localappkernel

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
)

func TestRemoteAccessIsPerOwnerBindingAndSourceWithoutDeviceApproval(t *testing.T) {
	ctx := context.Background()
	kernel := openTestKernel(t, filepath.Join(t.TempDir(), "registered-app.db"), mustWindowsIdentity(t, "S-1-5-21-100-200-300-1001"), "install-one", 0x33)
	defer func() { _ = kernel.Close() }()
	store := kernel.RemoteAccess()
	scope := RemoteAccessScope{RealmEnvironmentID: "realm-one", AccountID: "account-a", BindingID: "binding-one"}
	settings, err := store.Settings(ctx, scope.RealmEnvironmentID, scope.AccountID)
	if err != nil || settings.Enabled || settings.BindingID != "" {
		t.Fatal("remote access was enabled by default", err)
	}
	if err = store.SetEnabled(ctx, scope, true); err != nil {
		t.Fatal(err)
	}
	input := RegisterRemoteInput{AppID: "publisher.editor", DisplayName: "Editor", RealmEnvironmentID: scope.RealmEnvironmentID, ClientID: "publisher.editor.web",
		Origin: "https://editor.test", RedirectURI: "https://editor.test/callback", Role: "app", SourceRevision: 1, RawDeclaration: []string{"runtime.consume"}}
	registration, err := kernel.Registrations().RegisterRemote(ctx, input)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = store.Source(ctx, scope, input.ClientID); !errors.Is(err, ErrNotFound) {
		t.Fatal("registration created source approval", err)
	}
	if err = store.ConfirmSource(ctx, scope, registration.RegistrationHandle); err != nil {
		t.Fatal(err)
	}
	for range 2 { // Another connection uses the same source relation, with no device key.
		access, err := store.Source(ctx, scope, input.ClientID)
		if err != nil || access.Paused || access.ApprovedRevision != 1 || access.RegistrationHandle != registration.RegistrationHandle {
			t.Fatal("confirmed source not reusable", err)
		}
	}
	other := scope
	other.AccountID = "account-b"
	if _, err = store.Source(ctx, other, input.ClientID); !errors.Is(err, ErrNotFound) {
		t.Fatal("another account inherited confirmation", err)
	}
	replacement := scope
	replacement.BindingID = "binding-two"
	if _, err = store.Source(ctx, replacement, input.ClientID); !errors.Is(err, ErrNotFound) {
		t.Fatal("new primary inherited confirmation", err)
	}
	if err = store.SetPaused(ctx, scope, input.ClientID, true); err != nil {
		t.Fatal(err)
	}
	paused, err := store.Source(ctx, scope, input.ClientID)
	if err != nil || !paused.Paused {
		t.Fatal("pause not recorded", err)
	}
	retained, err := kernel.Registrations().GetActiveByHandle(ctx, registration.RegistrationHandle)
	if err != nil || retained.RegisteredAppSubject != registration.RegisteredAppSubject {
		t.Fatal("pause deleted registration", err)
	}
	if err = store.SetPaused(ctx, scope, input.ClientID, false); err != nil {
		t.Fatal(err)
	}
	input.ExistingRegistrationHandle = registration.RegistrationHandle
	input.SourceRevision = 2
	input.RawDeclaration = []string{"runtime.consume", "integration.consume"}
	if _, err = kernel.Registrations().RegisterRemote(ctx, input); err != nil {
		t.Fatal(err)
	}
	old, err := store.Source(ctx, scope, input.ClientID)
	if err != nil || old.ApprovedRevision != 1 {
		t.Fatal("source revision silently enlarged confirmation", err)
	}
	if err = store.ConfirmSource(ctx, scope, registration.RegistrationHandle); err != nil {
		t.Fatal(err)
	}
	current, err := store.Source(ctx, scope, input.ClientID)
	if err != nil || current.ApprovedRevision != 2 {
		t.Fatal("new revision confirmation missing", err)
	}
	input.ExistingRegistrationHandle = ""
	duplicate, err := kernel.Registrations().RegisterRemote(ctx, input)
	if err != nil {
		t.Fatal(err)
	}
	if err = store.ConfirmSource(ctx, scope, duplicate.RegistrationHandle); !errors.Is(err, ErrStateConflict) {
		t.Fatal("identity facts replaced the retained subject", err)
	}
	if err = store.SetEnabled(ctx, scope, false); err != nil {
		t.Fatal(err)
	}
	entries, err := store.Sources(ctx, scope)
	if err != nil || len(entries) != 1 {
		t.Fatal("disabling remote access removed a source relation", err)
	}
}

func TestRemoteConfirmationCommitsSourceAndApprovalTogether(t *testing.T) {
	ctx := context.Background()
	kernel := openTestKernel(t, filepath.Join(t.TempDir(), "registered-app.db"), mustWindowsIdentity(t, "S-1-5-21-100-200-300-1001"), "install-one", 0x34)
	defer func() { _ = kernel.Close() }()
	scope := RemoteAccessScope{RealmEnvironmentID: "realm-one", AccountID: "account-a", BindingID: "binding-one"}
	input := RegisterRemoteInput{AppID: "publisher.editor", DisplayName: "Editor", RealmEnvironmentID: scope.RealmEnvironmentID,
		ClientID: "publisher.editor.web", Origin: "https://editor.test", RedirectURI: "https://editor.test/callback",
		Role: "app", SourceRevision: 1, RawDeclaration: []string{"runtime.consume"}}
	fail := errors.New("disk commit unavailable")
	kernel.beforeCommit = func() error { return fail }
	if err := kernel.RemoteAccess().ConfirmRegistration(ctx, scope, input); !errors.Is(err, fail) {
		t.Fatal("failed confirmation reported success", err)
	}
	for _, table := range []string{"canonical_registration", "remote_app_source", "remote_source_access"} {
		var rows int
		if err := kernel.db.QueryRow("SELECT count(*) FROM " + table).Scan(&rows); err != nil || rows != 0 {
			t.Fatal("partial confirmation persisted", table, rows, err)
		}
	}
	kernel.beforeCommit = nil
	if err := kernel.RemoteAccess().ConfirmRegistration(ctx, scope, input); err != nil {
		t.Fatal(err)
	}
	first, err := kernel.RemoteAccess().Source(ctx, scope, input.ClientID)
	if err != nil {
		t.Fatal(err)
	}
	input.SourceRevision = 2
	input.RawDeclaration = []string{"runtime.consume", "integration.consume"}
	kernel.beforeCommit = func() error { return fail }
	if err = kernel.RemoteAccess().ConfirmRegistration(ctx, scope, input); !errors.Is(err, fail) {
		t.Fatal(err)
	}
	registration, err := kernel.Registrations().GetActiveByHandle(ctx, first.RegistrationHandle)
	if err != nil || registration.SourceGeneration != 1 || registration.DeclarationGeneration != 1 {
		t.Fatal("failed approval advanced registration generation", err)
	}
	kernel.beforeCommit = nil
	if err = kernel.RemoteAccess().ConfirmRegistration(ctx, scope, input); err != nil {
		t.Fatal(err)
	}
	updated, err := kernel.RemoteAccess().Source(ctx, scope, input.ClientID)
	if err != nil || updated.RegistrationHandle != first.RegistrationHandle || updated.ApprovedRevision != 2 {
		t.Fatal("reconfirmation did not retain the subject and advance approval", err)
	}
}

func TestTier1ClosedWhitelistAndAtomicPausedVeto(t *testing.T) {
	if !IsTier1AutoApprovalEligible("app", []string{"runtime.consume", "realm.data", "app.activity"}) {
		t.Fatal("Tier-1 closed whitelist rejected valid app domains")
	}
	for _, tc := range []struct {
		name   string
		role   string
		access []string
	}{
		{name: "official_manager", role: "official_manager", access: []string{"runtime.consume"}},
		{name: "empty_access", role: "app", access: nil},
		{name: "remote_tunnel", role: "app", access: []string{"runtime.consume", "remote.tunnel"}},
		{name: "agent_body", role: "app", access: []string{"agent.body.pc"}},
		{name: "agent_trigger", role: "app", access: []string{"agent.trigger.delegate"}},
		{name: "integration_manage", role: "app", access: []string{"integration.manage"}},
	} {
		if IsTier1AutoApprovalEligible(tc.role, tc.access) {
			t.Fatalf("Tier-1 closed whitelist admitted %s", tc.name)
		}
	}

	ctx := context.Background()
	kernel := openTestKernel(t, filepath.Join(t.TempDir(), "registered-app.db"), mustWindowsIdentity(t, "S-1-5-21-100-200-300-1001"), "install-one", 0x35)
	defer func() { _ = kernel.Close() }()
	store := kernel.RemoteAccess()
	scope := RemoteAccessScope{RealmEnvironmentID: "realm-one", AccountID: "account-a", BindingID: "binding-one"}
	input := RegisterRemoteInput{
		AppID: "publisher.editor", DisplayName: "Editor", RealmEnvironmentID: scope.RealmEnvironmentID,
		ClientID: "publisher.editor.web", Origin: "https://editor.test", RedirectURI: "https://editor.test/callback",
		Role: "app", SourceRevision: 1, RawDeclaration: []string{"runtime.consume"},
	}
	if err := store.ConfirmRegistrationWithOptions(ctx, scope, input, ConfirmRegistrationOptions{AutoApproved: true, RejectPaused: true}); err != nil {
		t.Fatalf("initial Tier-1 confirm: %v", err)
	}
	initial, err := store.Source(ctx, scope, input.ClientID)
	if err != nil || !initial.AutoApproved || initial.Paused {
		t.Fatalf("initial Tier-1 source = %+v, err=%v", initial, err)
	}
	// Pause the source on PC; a subsequent Tier-1 auto-admit MUST NOT silently clear paused=1.
	if err := store.SetPaused(ctx, scope, input.ClientID, true); err != nil {
		t.Fatal(err)
	}
	input.SourceRevision = 2
	if err := store.ConfirmRegistrationWithOptions(ctx, scope, input, ConfirmRegistrationOptions{AutoApproved: true, RejectPaused: true}); !errors.Is(err, ErrStateConflict) {
		t.Fatalf("Tier-1 auto-admit bypassed paused veto: err=%v", err)
	}
	afterVeto, err := store.Source(ctx, scope, input.ClientID)
	if err != nil || !afterVeto.Paused || afterVeto.ApprovedRevision != 1 {
		t.Fatalf("paused source mutated after veto: %+v, err=%v", afterVeto, err)
	}
	// Explicit PC confirmation (RejectPaused=false) may unpause and update revision.
	if err := store.ConfirmRegistrationWithOptions(ctx, scope, input, ConfirmRegistrationOptions{AutoApproved: false, RejectPaused: false}); err != nil {
		t.Fatalf("explicit PC confirm after pause: %v", err)
	}
	afterExplicit, err := store.Source(ctx, scope, input.ClientID)
	if err != nil || afterExplicit.Paused || afterExplicit.AutoApproved || afterExplicit.ApprovedRevision != 2 {
		t.Fatalf("explicit PC confirm state = %+v, err=%v", afterExplicit, err)
	}
	if err := store.ConfirmRegistrationWithOptions(ctx, scope, input, ConfirmRegistrationOptions{AutoApproved: true, RejectPaused: true}); !errors.Is(err, ErrStateConflict) {
		t.Fatalf("duplicate auto approval replaced an explicit grant: %v", err)
	}
	if afterDuplicate, err := store.Source(ctx, scope, input.ClientID); err != nil || afterDuplicate != afterExplicit {
		t.Fatalf("duplicate poll changed source state = %+v, err=%v", afterDuplicate, err)
	}
}

func TestPerInstallationRemoteWakePolicyDefaultsOffAndScopesStrictly(t *testing.T) {
	ctx := context.Background()
	kernel := openTestKernel(t, filepath.Join(t.TempDir(), "registered-app.db"), mustWindowsIdentity(t, "S-1-5-21-100-200-300-1001"), "install-one", 0x36)
	defer func() { _ = kernel.Close() }()
	store := kernel.RemoteAccess()
	scope := RemoteAccessScope{RealmEnvironmentID: "realm-one", AccountID: "account-a", BindingID: "binding-one"}
	reg, err := kernel.Registrations().RegisterInstalled(ctx, RegisterInstalledInput{
		AppID: "publisher.anythingllm", DisplayName: "AnythingLLM", SourceClass: SourceClassUserImported,
		SourceRef: "user:anythingllm@1.0.0", ProjectRoot: "/installed/anythingllm", ManifestPath: "/installed/anythingllm/app-info.yaml",
		RawDeclaration: []string{"runtime.consume", "remote.tunnel"}, ImmutableLineageID: "lineage-anythingllm-1",
		ProvenanceRevision: 1, ExecutionProfileRef: "windows-x86_64", HostExecutableDigest: "sha256:abc", PayloadRootDigest: "sha256:def",
	})
	if err != nil {
		t.Fatalf("register installed app: %v", err)
	}
	devReg, err := kernel.Registrations().RegisterDevelopment(ctx, RegisterDevelopmentInput{
		AppID: "publisher.anythingllm", DisplayName: "AnythingLLM Dev", SourceRef: "local:anythingllm",
		ProjectRoot: "/projects/anythingllm", ManifestPath: "/projects/anythingllm/nimi.app.yaml",
		ShellKind: 1, RawDeclaration: []string{"runtime.consume", "remote.tunnel"}, HostExecutableDigest: "sha256:dev",
	})
	if err != nil {
		t.Fatalf("register local dev app: %v", err)
	}
	// Developer Mode registrations do not support cold remote wake.
	if err := store.SetWakePolicy(ctx, scope, devReg.RegistrationHandle, true); !errors.Is(err, ErrStateConflict) {
		t.Fatalf("SetWakePolicy(local_development) err = %v, want ErrStateConflict", err)
	}
	// Default off.
	pol, err := store.WakePolicy(ctx, scope, reg.RegistrationHandle)
	if err != nil || pol.AllowRemoteWake {
		t.Fatalf("default wake policy = %+v, err=%v", pol, err)
	}
	if err := store.SetWakePolicy(ctx, scope, reg.RegistrationHandle, true); err != nil {
		t.Fatalf("enable wake policy: %v", err)
	}
	pol, err = store.WakePolicy(ctx, scope, reg.RegistrationHandle)
	if err != nil || !pol.AllowRemoteWake || pol.AppID != "publisher.anythingllm" {
		t.Fatalf("enabled wake policy = %+v, err=%v", pol, err)
	}
	list, err := store.WakePolicies(ctx, scope)
	if err != nil || len(list) != 1 || list[0].LaunchSelector != reg.RegistrationHandle || !list[0].AllowRemoteWake {
		t.Fatalf("wake policies = %+v, err=%v", list, err)
	}
}

func TestConfirmRegistrationEnforcesTunnelBoundWakeLaunchSelectorAtomically(t *testing.T) {
	ctx := context.Background()
	kernel := openTestKernel(t, filepath.Join(t.TempDir(), "registered-app.db"), mustWindowsIdentity(t, "S-1-5-21-100-200-300-1001"), "install-one", 0x37)
	defer func() { _ = kernel.Close() }()
	store := kernel.RemoteAccess()
	scope := RemoteAccessScope{RealmEnvironmentID: "realm-one", AccountID: "account-a", BindingID: "binding-one"}

	localA, err := kernel.Registrations().RegisterDevelopment(ctx, RegisterDevelopmentInput{
		AppID: "publisher.tunnelapp", DisplayName: "Tunnel App", SourceRef: "local:tunnelapp",
		ProjectRoot: "/projects/tunnelapp", ManifestPath: "/projects/tunnelapp/nimi.app.yaml",
		ShellKind: 1, RawDeclaration: []string{"runtime.consume", "remote.tunnel"}, HostExecutableDigest: "sha256:aaa",
	})
	if err != nil {
		t.Fatal(err)
	}
	localOther, err := kernel.Registrations().RegisterDevelopment(ctx, RegisterDevelopmentInput{
		AppID: "publisher.other", DisplayName: "Other App", SourceRef: "local:other",
		ProjectRoot: "/projects/other", ManifestPath: "/projects/other/nimi.app.yaml",
		ShellKind: 1, RawDeclaration: []string{"runtime.consume", "remote.tunnel"}, HostExecutableDigest: "sha256:bbb",
	})
	if err != nil {
		t.Fatal(err)
	}
	remoteReg, err := kernel.Registrations().RegisterRemote(ctx, RegisterRemoteInput{
		AppID: "publisher.tunnelapp", DisplayName: "Existing Remote", RealmEnvironmentID: scope.RealmEnvironmentID,
		ClientID: "existing.remote.web", Origin: "https://existing.test", RedirectURI: "https://existing.test/cb",
		Role: "app", SourceRevision: 1, RawDeclaration: []string{"runtime.consume"},
	})
	if err != nil {
		t.Fatal(err)
	}

	tunnelInput := RegisterRemoteInput{
		AppID: "publisher.tunnelapp", DisplayName: "Tunnel Web", RealmEnvironmentID: scope.RealmEnvironmentID,
		ClientID: "tunnelapp.web", Origin: "https://tunnelapp.test", RedirectURI: "https://tunnelapp.test/cb",
		Role: "app", SourceRevision: 1, RawDeclaration: []string{"runtime.consume", "remote.tunnel"},
	}
	for name, selector := range map[string]string{
		"empty":         "",
		"unknown":       "rar_v1_missing",
		"wrong_app":     localOther.RegistrationHandle,
		"remote_handle": remoteReg.RegistrationHandle,
	} {
		if err := store.ConfirmRegistrationWithOptions(ctx, scope, tunnelInput, ConfirmRegistrationOptions{
			BoundWakeLaunchSelector: selector,
		}); !errors.Is(err, ErrInvalidArgument) {
			t.Fatalf("tunnel confirm with %s selector err = %v, want ErrInvalidArgument", name, err)
		}
	}

	// Non-tunnel source must reject non-empty bound_wake_launch_selector.
	nonTunnelInput := RegisterRemoteInput{
		AppID: "publisher.tunnelapp", DisplayName: "Plain Web", RealmEnvironmentID: scope.RealmEnvironmentID,
		ClientID: "plain.web", Origin: "https://plain.test", RedirectURI: "https://plain.test/cb",
		Role: "app", SourceRevision: 1, RawDeclaration: []string{"runtime.consume"},
	}
	if err := store.ConfirmRegistrationWithOptions(ctx, scope, nonTunnelInput, ConfirmRegistrationOptions{
		BoundWakeLaunchSelector: localA.RegistrationHandle,
	}); !errors.Is(err, ErrInvalidArgument) {
		t.Fatalf("non-tunnel confirm with selector err = %v, want ErrInvalidArgument", err)
	}

	// Valid tunnel confirmation persists selector atomically.
	if err := store.ConfirmRegistrationWithOptions(ctx, scope, tunnelInput, ConfirmRegistrationOptions{
		BoundWakeLaunchSelector: localA.RegistrationHandle,
	}); err != nil {
		t.Fatalf("valid tunnel confirm: %v", err)
	}
	stored, err := store.Source(ctx, scope, tunnelInput.ClientID)
	if err != nil || stored.BoundWakeLaunchSelector != localA.RegistrationHandle {
		t.Fatalf("stored tunnel source = %+v, err=%v", stored, err)
	}

	// Re-confirming a revision that drops remote.tunnel clears bound_wake_launch_selector.
	tunnelInput.SourceRevision = 2
	tunnelInput.RawDeclaration = []string{"runtime.consume"}
	if err := store.ConfirmRegistrationWithOptions(ctx, scope, tunnelInput, ConfirmRegistrationOptions{}); err != nil {
		t.Fatalf("downgrade non-tunnel reconfirm: %v", err)
	}
	downgraded, err := store.Source(ctx, scope, tunnelInput.ClientID)
	if err != nil || downgraded.BoundWakeLaunchSelector != "" {
		t.Fatalf("downgraded source retained stale selector: %+v, err=%v", downgraded, err)
	}
}
